// The DB page: the MySQL/MariaDB containers running in Docker. Lists their databases and tables,
// browses a table (data with sort / filter / pages, and its structure), runs read-only SQL with
// history and suggestions, and exports a database to ~/db-dumps. Everything goes through
// `docker exec`, with the root password read inside the container, so no credential is stored here.
import { div, PathBuilder } from 'gpui-kit'
import { h_flex, v_flex, Input, Textarea, Scrollbar } from 'gpui-base'
import { exec, hc, focused, home, writeTextFile, checking, layout, layoutOptions, machines, run, settings, shared, openOverlay, window as win } from 'herdr'
import { palette, MONO, label, mono, note, tr, Field, load, save, iconButton, icon } from './ui.js'
import { activePanel, findNode, here, rightMax } from './nav.js'
import { shellQuote, myCnf } from './lib/sshhost.js'
import { remote, pollRemote, sshOpts } from './remote.js'
import { buildInsert, buildUpdate, buildDelete, whereRow, statementKind, buildChangeColumn, buildAddColumn, buildDropColumn, buildRenameTable, buildMoveTables } from './lib/sqlbuild.js'

const SYSTEM_SCHEMAS = "'mysql','sys','performance_schema','information_schema'"
const MAX_ROWS = 500 // the most rows a query may bring back
const SHOWN_ROWS = 200 // the rows drawn (a frame can't lay out thousands of cells)
/** Rows per page: Settings › DB (a valid choice, else 50). */
const pageSize = () => {
  const n = Number(layoutOptions().db_page_size)
  return [25, 50, 100, 200].includes(n) ? n : 50
}
const SCHEMA_CAP = 30000 // lines of the columns query used for suggestions
const HISTORY_KEY = 'deck.db.history'
const HISTORY_MAX = 30
const WRAP_KEY = 'deck.db.wrap'
const ZOOM_PX = 1200 // the width of the panel when zoomed
const CSV_ROWS = 100000
const WIDE_PX = 860 // from this width the databases and the tables sit side by side

/** What the page may run: one SELECT / SHOW / DESCRIBE / EXPLAIN statement, never a file write. */
export function checkReadOnly(sql) {
  const q = String(sql).trim().replace(/;+\s*$/, '')
  if (!q) return { error: tr('Type a query first.') }
  if (!/^(select|show|describe|desc|explain|with)\b/i.test(q)) return { error: tr('Read-only: only SELECT, SHOW, DESCRIBE and EXPLAIN.') }
  if (q.includes(';')) return { error: tr('One statement at a time.') }
  if (/\binto\s+(outfile|dumpfile)\b/i.test(q)) return { error: tr('Writing files is not allowed.') }
  return { sql: q }
}

/** `mysql -B` output (header + tab-separated rows) as { cols, rows }, or { error } when mysql said ERROR. */
export function parseTable(out) {
  const text = String(out).replace(/\r/g, '')
  const err = text.match(/^ERROR\s+\d+.*$/m)
  if (err) return { error: err[0] }
  const lines = text.split('\n').filter((l) => l !== '' && !l.startsWith('mysql: [Warning]'))
  if (!lines.length) return { cols: [], rows: [] }
  const [head, ...body] = lines
  return { cols: head.split('\t'), rows: body.map((l) => l.split('\t')) }
}

/** The columns of a parsed table reordered to `names` (the ones it lacks are dropped). */
export function pickColumns(t, names) {
  const idx = names.map((n) => t.cols.indexOf(n)).filter((i) => i >= 0)
  return { cols: idx.map((i) => t.cols[i]), rows: t.rows.map((r) => idx.map((i) => r[i] ?? '')) }
}

/** Text for searching: no case, no accents, and spaces, `_`, `-` and `.` all count as one separator. */
export const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s_.-]+/g, ' ').trim()

/** Whether `text` has every word of `query` (any order); an empty query matches everything. */
export function matches(text, query) {
  const q = norm(query)
  if (!q) return true
  const h = norm(text)
  return q.split(' ').every((w) => h.includes(w))
}

/** The word being typed ending at `pos` (letters, digits, `_`, `.`, backticks). */
export function wordBefore(text, pos) {
  const m = String(text).slice(0, pos).match(/[\w.`]*$/)
  return m ? m[0] : ''
}

/** Up to `max` completions for `word`: columns of the tables the query mentions, then table names. */
export function suggest(word, text, schema, max = 8) {
  const w = String(word).replace(/`/g, '')
  if (w.length < 2 || !schema) return []
  const lower = w.toLowerCase()
  const dot = lower.indexOf('.')
  if (dot >= 0) {
    const tb = lower.slice(0, dot)
    const part = lower.slice(dot + 1)
    const name = schema.tables.find((n) => n.toLowerCase() === tb)
    return name ? (schema.cols[name] ?? []).filter((c) => c.toLowerCase().startsWith(part)).slice(0, max).map((c) => `${name}.${c}`) : []
  }
  const mentioned = schema.tables.filter((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text))
  const out = []
  const add = (s) => { if (!out.includes(s) && s.toLowerCase() !== lower) out.push(s) }
  for (const n of mentioned) for (const c of schema.cols[n] ?? []) if (c.toLowerCase().startsWith(lower)) add(c)
  for (const n of schema.tables) if (n.toLowerCase().startsWith(lower)) add(n)
  return out.slice(0, max)
}

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
/**
 * `WHERE …` for the row search: every word of `q` appears somewhere in the row (any column, any order).
 * Case and accents are ignored (utf8mb4_general_ci, forced on each column so columns of different
 * collations don't clash); NULLs are skipped; `%` and `_` in the text are literal.
 */
export function searchWhere(cols, q) {
  const words = String(q).trim().split(/\s+/).filter(Boolean)
  if (!words.length || !cols?.length) return ''
  const row = `CONCAT_WS(' ', ${cols.map((c) => `CONVERT(${ident(c)} USING utf8mb4) COLLATE utf8mb4_general_ci`).join(', ')})`
  const like = (w) => `${row} LIKE '%${esc(w.replace(/[\\%_]/g, '\\$&'))}%' COLLATE utf8mb4_general_ci`
  return ` WHERE ${words.map(like).join(' AND ')}`
}
const ident = (s) => `\`${String(s).replace(/`/g, '``')}\``

const DB_LIST_SQL = `SELECT s.schema_name, ROUND(COALESCE(SUM(t.data_length + t.index_length), 0) / 1048576, 1), COUNT(t.table_name)
  FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name
  WHERE s.schema_name NOT IN (${SYSTEM_SCHEMAS}) GROUP BY s.schema_name ORDER BY s.schema_name`

const tablesSql = (db) => `SELECT table_name, table_rows, ROUND((data_length + index_length) / 1024, 0)
  FROM information_schema.tables WHERE table_schema = '${esc(db)}' ORDER BY table_name`

const columnsSql = (db) => `SELECT table_name, column_name FROM information_schema.columns
  WHERE table_schema = '${esc(db)}' ORDER BY table_name, ordinal_position`

// The SQL travels as an argument (never spliced into the shell text), and the session is read-only.
const MYSQL_SH = 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -B --default-character-set=utf8mb4 -D "$0" -e "$1" 2>&1 | head -n '

// On a server (the focused terminal runs `ssh <host>`): the same query through ssh. The login comes from
// the server's own ~/.my.cnf, so no database password is stored here; the session is read-only too.
const serverMysql = (db, sql, cap) => `mysql -B --default-character-set=utf8mb4 -D ${shellQuote(db)} -e ${shellQuote(sql)} 2>&1 | head -n ${cap}`
// The database last opened on each server, so connecting opens it again.
const SERVER_DB_KEY = 'db.serverDb'
const FOLDER_KEY = 'db.byFolder' // { '<where>|<folder>': { container, db, table } }: what was open in each folder
const FOLDER_MAX = 200

/** The remembered entry for `folder` or its nearest parent folder, or null. */
export function folderMemory(mem, where, folder) {
  for (let f = String(folder || ''); f; f = f.slice(0, Math.max(0, f.lastIndexOf('/')))) {
    if (mem[`${where}|${f}`]) return mem[`${where}|${f}`]
    if (f === '/') break
  }
  return null
}
// Runs on the server with the new ~/.my.cnf on stdin: keeps the old one as ~/.my.cnf.bak, only the user can read it.
const SAVE_CNF_SH = 'umask 077; [ -f ~/.my.cnf ] && cp -p ~/.my.cnf ~/.my.cnf.bak; cat > ~/.my.cnf.new && mv -f ~/.my.cnf.new ~/.my.cnf && chmod 600 ~/.my.cnf'

const DUMP_SH = [
  'mkdir -p "$HOME/db-dumps"',
  'f="$HOME/db-dumps/$2-$(date +%Y%m%d-%H%M%S).sql.gz"',
  'docker exec "$1" sh -c \'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot --single-transaction --routines "$0"\' "$2" | gzip > "$f"',
  'if [ "${PIPESTATUS[0]}" -eq 0 ]; then echo "$f"; else rm -f "$f"; echo "mysqldump failed" >&2; exit 1; fi',
].join('; ')

// A result as CSV in ~/db-dumps: the query runs again, without the page limit, and the tab-separated
// output of `mysql -B` is quoted into CSV. $1 container, $2 database, $3 file name, $4 the SELECT.
const CSV_SH = String.raw`mkdir -p "$HOME/db-dumps"; f="$HOME/db-dumps/$3-$(date +%Y%m%d-%H%M%S).csv"; docker exec -i "$1" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -B --default-character-set=utf8mb4 -D "$0" -e "$1"' "$2" "SET SESSION TRANSACTION READ ONLY; $4" | head -n ${CSV_ROWS + 1} | awk -F'\t' 'BEGIN{OFS=","} {for(i=1;i<=NF;i++){gsub(/"/,"\"\"",$i);$i="\""$i"\""} print}' > "$f"; if [ "$PIPESTATUS" -eq 0 ]; then echo "$f"; else rm -f "$f"; echo "export failed" >&2; exit 1; fi`

// A write: no READ ONLY session. The statement runs, then ROW_COUNT() says how many rows it changed.
const WRITE_SH = 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -B --default-character-set=utf8mb4 -D "$0" -e "$1" 2>&1 | head -n 50'

// One table to ~/db-dumps. $1 container, $2 database, $3 table.
const TABLE_DUMP_SH = [
  'mkdir -p "$HOME/db-dumps"',
  'f="$HOME/db-dumps/$2-$3-$(date +%Y%m%d-%H%M%S).sql.gz"',
  'docker exec "$1" sh -c \'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot --single-transaction "$0" "$1"\' "$2" "$3" | gzip > "$f"',
  'if [ "$PIPESTATUS" -eq 0 ]; then echo "$f"; else rm -f "$f"; echo "mysqldump failed" >&2; exit 1; fi',
].join('; ')

const NEW_TABLE_SQL = 'CREATE TABLE `new_table` (\n  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,\n  `name` VARCHAR(255) NOT NULL,\n  `created_at` TIMESTAMP NULL\n)'

const kb = (n) => {
  const v = Number(n)
  if (!Number.isFinite(v)) return '—'
  return v >= 1024 ? `${(v / 1024).toFixed(1)} MB` : `${v} KB`
}

// The container picked in the worktree menu (the popup hands it over through this shared key).
const DB_SEL = 'deck.db.container'
// The machine picked in the machine menu: null = this computer, else a name from `hc machine add` (reached over ssh by herdr-core).
const DB_MACH = 'deck.db.machine'
// docker ps -a: name | compose project | folder it was started from | state. The folder tells which worktree owns the database.
const PS_FORMAT = '{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.working_dir"}}|{{.State}}'
/** «arquitectura-estandares» for …/.worktree/arquitectura-estandares, the folder's name otherwise. */
const worktreeName = (dir) => String(dir || '').split('/').filter(Boolean).pop() || ''
const shortName = (c) => String(c).replace(/-?(mysql|mariadb)-?\d*$/i, '') || String(c)

function button(t, id, text, onClick, { on = false, disabled = false, danger = false } = {}) {
  return h_flex().id(id).h(24).px(10).flex_none().items_center().rounded(6).border_1().border_color(t.line2)
    .font_family(MONO).text_size(11).font_medium()
    .text_color(disabled ? t.dim : danger ? t.blocked : on ? t.accent : t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { if (!disabled) onClick(cx) })
    .child(text)
}

function card(t, n, title, right, body) {
  return v_flex().flex_none().rounded(10).border_1().border_color(t.border).bg(t.panel2).overflow_hidden()
    .child(h_flex().px(12).py(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(label(t, title, n)).child(div().flex_1()).when(Boolean(right), (el) => el.child(right)))
    .child(div().p(12).child(body))
}

/** A bordered single-line text field around a Field. */
function inputBox(t, field) {
  return div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.line2).bg(t.chrome)
    .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
    .child(Input.new(field.state()).h_full().font_family(MONO).text_size(11.5).text_color(t.foreground))
}

/** A scrollable box with its bar always drawn (the themed one hides itself until you scroll). */
function scrollBox(id, body, { maxH, both = false, fixed = false } = {}) {
  const area = fixed ? body.id(id).h(maxH) : body.id(id).max_h(maxH)
  const bar = both ? Scrollbar.new(id) : Scrollbar.vertical(id)
  return v_flex().relative()
    .child(both ? area.overflow_x_scroll().overflow_y_scroll() : area.overflow_y_scroll())
    .child(bar.absolute().inset_0().mode('always'))
}

/** A text field that sits inside a row or a list line (the cell being edited, a name being changed). */
function inputCell(t, field, { w = null, h = 26 } = {}) {
  const box = div().h(h).px(6).flex().items_center().rounded(4).border_1().border_color(t.accent).bg(t.chrome)
    .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
    .child(Input.new(field.state()).h_full().font_family(MONO).text_size(11).text_color(t.foreground))
  return w === null ? box : div().w(w).flex_none().px(3).child(box)
}

/** A table of values: header row (clickable when `onSort`), rows, scrolls both ways. */
function grid(t, id, cols, rows, { onSort, sort, maxH = 380, fixedH = null, wrap = false, actions = null, onRow = null, edit = null } = {}) {
  const widths = cols.map((c, i) => Math.min(260, Math.max(60, 22 + 7 * Math.max(c.length, ...rows.slice(0, 40).map((row) => String(row[i] ?? '').length)))))
  const cell = (text, i, color) => (wrap
    ? div().w(widths[i]).flex_none().px(6).py(3).whitespace_normal().font_family(MONO).text_size(11).text_color(color).child(String(text))
    : div().w(widths[i]).flex_none().px(6).truncate().font_family(MONO).text_size(11).text_color(color).child(String(text)))
  const head = (c, i) => {
    const mark = sort?.col === c ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''
    const el = h_flex().id(`${id}-h-${i}`).w(widths[i]).h_full().flex_none().items_center().px(6).truncate()
      .font_family(MONO).text_size(11).text_color(sort?.col === c ? t.accent : t.fg2).child(`${c}${mark}`)
    return onSort ? el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onSort(cx, c)) : el
  }
  // The content has the width of its columns, so a table wider than the card scrolls sideways.
  const total = widths.reduce((a, b) => a + b, 0) + (actions?.w ?? 0)
  const header = h_flex().h(24).flex_none().items_center().bg(t.chrome).border_b(1).border_color(t.border)
    .when(Boolean(actions), (el) => el.child(div().w(actions.w).flex_none()))
    .children(cols.map(head))
  const body = rows.map((row, ri) => (edit?.ri === ri ? h_flex().h(34).flex_none().items_center().bg(t.hover) : wrap ? h_flex().min_h(22).flex_none().items_start() : h_flex().h(22).flex_none().items_center())
    .when(Boolean(onRow) && edit?.ri !== ri, (el) => el.id(`${id}-r-${ri}`).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onRow(cx, ri, row)))
    .when(Boolean(actions), (el) => el.child(div().w(actions.w).flex_none().px(2).child(actions.render(ri, row))))
    .children(cols.map((c, i) => ((edit?.ri === ri ? edit.cell(c, i, widths[i]) : null) ?? cell(row[i] ?? '', i, row[i] === 'NULL' ? t.dim : t.foreground)))))
  // The header stays put while the rows scroll down; both move together sideways (one horizontal scroller around them).
  // The vertical bar is placed beside the rows only, so it never covers the header.
  return v_flex().relative()
    .child(v_flex().id(`${id}-x`).overflow_x_scroll()
      .child(v_flex().min_w(total + 2).rounded(6).border_1().border_color(t.border)
        .child(header)
        .child((fixedH ? v_flex().id(id).h(fixedH) : v_flex().id(id).max_h(maxH)).overflow_y_scroll().children(body))))
    .child(Scrollbar.horizontal(`${id}-x`).absolute().inset_0().mode('always'))
    .child(div().absolute().top(26).right(0).bottom(10).w(10)
      .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0().mode('always')))
}

export class Db {
  constructor(cx) {
    this.containers = null // running MySQL/MariaDB container names; null until asked
    this.all = [] // every MySQL/MariaDB container, running or not: { name, project, dir, running }
    this.stopped = null // the terminal folder's own container when it is not running: { name, project, dir }
    this.seenSel = 0
    this.machine = null // where `docker` runs: null = this computer
    this.server = null // ssh host of the focused terminal: its MySQL replaces the containers (read-only)
    this.fgBusy = false
    this.loginNeeded = false // the server's MySQL refused us: show the login form
    this.loginOpen = false // the form opened from the header to change the login
    this.loginBusy = false
    this.loginError = null
    this.loginUser = new Field('u123456789_user')
    this.loginPass = new Field('Password').on('submit', (_e, cx) => this.saveServerLogin(cx))
    this.loginHost = new Field('localhost')
    this.maskedState = null
    this.seenMach = 0
    this.heights = load('db.heights', {}) // fixed height per table once dragged from its corner grip; missing = automatic (up to its max)
    const oldH = load('db.tableH', null) // the first version kept only the rows table's height
    if (oldH && this.heights.data === undefined) this.heights = { ...this.heights, data: oldH }
    this.dragH = null
    this.container = null
    this.dbs = null
    this.db = null
    this.tables = null
    this.schema = null // { tables: [name], cols: { table: [column] } } for suggestions
    this.table = null // the table open in the browser
    this.tab = 'data' // 'data' | 'structure'
    this.page = 0
    this.sort = null // { col, dir }
    this.tdata = null // { cols, rows, total } | { error }
    this.tstruct = null // { columns, indexes } | { error }
    this.custom = null // the SQL box's result, shown in the table card: { sql, cols, rows, truncated } | { sql, error }
    this.history = load(HISTORY_KEY, [])
    this.showHistory = false
    this.wrap = load(WRAP_KEY, false)
    this.folder = null // '<where>|<folder>' the panel last followed (local machine or ssh server + the terminal's folder)
    this.pending = null // { db, table } to open once the folder's container lists its databases
    this.serverEdit = false // edits allowed (Allow editing), here or on the connected server: off at start and on every change of server
    this.writeAsk = null // { sql, host, resolve, reject }: a server write waiting for the person to confirm it
    this.editMode = false // writes are off; the header pencil that turned them on was removed (user), so the DB tab is read-only
    this.prompt = null // a question above a card: { scope, title, message, field?, check?, run, danger, error, busy }
    this.form = null // the row being created
    this.inline = null // the row being edited in place: { ri, row, dcols, meta, fields }
    this.renameT = null // the table whose name is being edited in the list: { name, field }
    this.renameD = null // the same for a database
    this.colEdit = null // the column being edited (or added) in the Structure tab
    this.meta = null // the open table's columns and primary key
    this.schemaStale = false
    this.zoomed = false
    this.suggestions = []
    this.msg = null
    this.busy = null
    this.appliedQ = '' // the row search the table card is showing
    this.searchTick = 0
    this.rowFilter = new Field('Search rows…').on('change', (_e, cx) => this.onSearch(cx))
    this.historyFilter = new Field('Search history…').on('change', (_e, cx) => cx.notify())
    this.dbFilter = new Field('Search databases…').on('change', (_e, cx) => cx.notify())
    this.tableFilter = new Field('Search tables…').on('change', (_e, cx) => cx.notify())
    this.sqlInput = new Field('SELECT * FROM products LIMIT 50', { area: true, rows: 5 })
      .on('submit', (_e, cx) => this.runSql(cx))
      .on('change', (_e, cx) => this.updateSuggestions(cx))
    if (checking()) return
    cx.timer.every(30_000, (cx) => {
      if (win()?.visible !== false && activePanel() === 'db') this.refresh(cx)
    })
    cx.timer.every(3_000, (cx) => {
      if (win()?.visible !== false) { pollRemote(); this.syncRemote(cx) }
    })
  }

  close() {}

  /** A query on the chosen container, as a parsed table. Rejects with the error text. */
  async query(db, sql, cap = MAX_ROWS + 1) {
    if (this.server) return this.serverQuery(db, sql, cap)
    const r = await exec('docker', ['exec', '-i', this.container, 'sh', '-c', MYSQL_SH + cap, db, `SET SESSION TRANSACTION READ ONLY; ${sql}`], { timeout: 30_000, on: this.machine })
    const t = parseTable(`${r.stdout}${r.stderr ?? ''}`)
    if (t.error) throw new Error(t.error)
    return t
  }

  /** The query on the server of the focused terminal, through ssh. */
  async serverQuery(db, sql, cap) {
    const r = await exec('ssh', [...sshOpts(), this.server, serverMysql(db, `SET SESSION TRANSACTION READ ONLY; ${sql}`, cap)], { timeout: 30_000 })
    if (r.code === 255) throw new Error(tr('ssh {host}: {error}', { host: this.server, error: (r.stderr ?? '').trim() || tr('cannot connect') }))
    const t = parseTable(`${r.stdout}${r.stderr ?? ''}`)
    if (t.error && /Access denied/i.test(t.error)) this.loginNeeded = true
    if (t.error) throw new Error(/Access denied|command not found/i.test(t.error) ? `${t.error}  ·  ${tr('Put the database login in ~/.my.cnf on the server.')}` : t.error)
    return t
  }

  /** The server of the ssh terminal Deck is connected to (deck/remote.js): its MySQL replaces the containers. */
  syncRemote(cx) {
    const host = remote()?.host ?? null
    if (host !== this.server) this.useServer(cx, host)
    this.followFolder(cx)
  }

  /** Where the panel is: the ssh server or this machine, plus the terminal's folder. */
  where() {
    if (this.server) return { where: `ssh:${this.server}`, folder: remote()?.cwd ?? '' }
    return { where: `local:${this.machine ?? ''}`, folder: here()?.cwd ?? '' }
  }

  /** The terminal went to another folder: open what was open there last time (or the folder's own container). */
  followFolder(cx) {
    if (this.busy || this.prompt || this.writeAsk || this.inline || this.form || this.colEdit || this.renameT || this.renameD) return
    const { where, folder } = this.where()
    if (!folder) return
    const key = `${where}|${folder}`
    if (key === this.folder) return
    if (!this.server && !this.containers) return // the containers are not listed yet
    this.folder = key
    const m = folderMemory(load(FOLDER_KEY, {}), where, folder)
    let container = this.container
    let fromMemory = Boolean(m)
    if (!this.server) {
      // The folder's own container (its compose folder holds the terminal's; the deepest wins: a worktree over its repo), running or not.
      const own = this.all.filter((c) => c.dir && (folder === c.dir || folder.startsWith(`${c.dir}/`)))
        .sort((a, b) => b.dir.length - a.dir.length)[0] ?? null
      if (own && !own.running) {
        // Never another folder's databases in its place: say it is stopped.
        if (this.stopped?.name !== own.name) { this.stopped = own; this.container = null; this.closeDb(); this.dbs = []; cx.notify() }
        return
      }
      this.stopped = null
      if (own) { container = own.name; fromMemory = m?.container === own.name } // a remembered choice counts only for this folder's container
      else if (m?.container && this.containers.includes(m.container)) container = m.container
    }
    const want = fromMemory ? { db: m?.db ?? null, table: m?.table ?? null } : { db: null, table: null }
    if (this.dbs === null || (this.dbs?.length === 0 && container)) { this.container = container; this.closeDb(); this.pending = want; return this.refresh(cx) }
    if (container === this.container && (!want.db || (want.db === this.db && want.table === this.table))) return
    if (container !== this.container) { this.container = container; this.dbs = null }
    if (want.db && want.db === this.db && this.tables) { // same database: only the table changes
      if (want.table !== this.table) { if (want.table && this.tables.some((x) => x.name === want.table)) this.pickTable(cx, want.table, false); else { this.closeTable(); cx.notify() } }
      return
    }
    this.closeDb()
    this.pending = want
    this.refresh(cx)
  }

  /** Writes what is open now as this folder's choice. */
  rememberFolder() {
    const { where, folder } = this.where()
    if (!folder) return
    const mem = load(FOLDER_KEY, {})
    const key = `${where}|${folder}`
    delete mem[key]
    mem[key] = { container: this.server ? null : this.container, db: this.db, table: this.table }
    const keys = Object.keys(mem)
    for (const k of keys.slice(0, Math.max(0, keys.length - FOLDER_MAX))) delete mem[k]
    save(FOLDER_KEY, mem)
    this.folder = key
  }

  useServer(cx, host) {
    host = host || null
    if (host === this.server) return
    this.server = host
    this.serverEdit = false
    if (this.writeAsk) { this.writeAsk.reject(new Error(tr('Cancelled.'))); this.writeAsk = null }
    this.loginNeeded = false
    this.loginOpen = false
    this.loginError = null
    this.containers = null
    this.all = []
    this.container = null
    this.dbs = null
    this.msg = null
    this.closeDb()
    this.refresh(cx)
    cx.notify()
  }

  /** Writes the login form to ~/.my.cnf on the server. The password goes through ssh's stdin, never its command line:
   *  a temporary file in a private folder here, removed right after. */
  saveServerLogin(cx) {
    const host = this.server
    if (!host || this.loginBusy) return
    const cnf = myCnf({ user: this.loginUser.value(), password: this.loginPass.value(), host: this.loginHost.value() })
    if (cnf.error) { this.loginError = tr(cnf.error); cx.notify(); return }
    this.loginBusy = true
    this.loginError = null
    cx.notify()
    cx.spawn(async (cx) => {
      const dir = `${home()}/.cache/herdr-deck`
      const file = `${dir}/mycnf-${Date.now()}`
      try {
        await exec('mkdir', ['-p', '-m', '700', dir])
        await exec('chmod', ['700', dir])
        await writeTextFile(file, cnf.text, null)
        const r = await exec('bash', ['-c', 'ssh "$@" < "$0"; c=$?; rm -f "$0"; exit $c', file, ...sshOpts(), host, SAVE_CNF_SH], { timeout: 30_000 })
        if (r.code !== 0) throw new Error((r.stderr ?? '').trim() || `exit ${r.code}`)
        this.loginNeeded = false
        this.loginOpen = false
        this.loginPass.set_value('')
        this.msg = tr('Saved ~/.my.cnf on {host}.', { host })
        this.keepMsg = true
        this.dbs = null
        this.refresh(cx)
      } catch (e) {
        this.loginError = String(e?.message ?? e)
        exec('rm', ['-f', file]).catch(() => {})
      } finally {
        this.loginBusy = false
        cx.notify()
      }
    })
  }

  /** «Server · ssh host · read-only», and the button that opens the login form. */
  /** Allow editing / Stop editing: rows, tables and databases can be changed only while it is on. */
  editToggle(t) {
    return button(t, 'db-edit-toggle', this.serverEdit ? tr('Stop editing') : tr('Allow editing'), (cx) => {
      this.serverEdit = !this.serverEdit
      if (!this.serverEdit) {
        this.inline = null; this.form = null; this.colEdit = null; this.renameT = null; this.renameD = null
        if (this.writeAsk) { this.writeAsk.reject(new Error(tr('Cancelled.'))); this.writeAsk = null }
      }
      cx.notify()
    }, { danger: !this.serverEdit, on: this.serverEdit })
  }

  /** A chip like Git's branch: icon, text cut with … when narrow, a click that opens its picker. */
  chip(t, id, glyph, text, onClick, { color, disabled = false, tip } = {}) {
    return h_flex().id(id).h(22).px(8).gap(5).min_w(0).items_center().rounded(6).border_1().border_color(t.line2).bg(t.raised)
      .font_family(MONO).text_size(11).text_color(color ?? t.fg2)
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => onClick()))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .child(icon(glyph, 12).text_color(color ?? t.accent)).child(div().min_w(0).truncate().child(text))
  }

  /** The header, laid out like Git's: chips and buttons on the first line, the folder on the second. */
  headCard(t, { info, many, where } = {}) {
    const folder = this.server ? (remote()?.cwd ?? '') : (this.stopped?.dir ?? info?.dir ?? here()?.cwd ?? '')
    const withDbs = Boolean(this.dbs) && !this.stopped
    return v_flex().flex_none().px(12).pt(12).child(v_flex().rounded(10).border_1().border_color(t.border).bg(t.panel2)
      .child(h_flex().h(40).flex_none().pl(12).pr(8).gap(8).items_center()
        .when(Boolean(this.server), (el) => el.child(this.chip(t, 'db-server', 'server', `ssh ${this.server}  ·  ${this.serverEdit ? tr('EDITING PRODUCTION') : tr('read-only')}`, () => {}, { color: this.serverEdit ? t.blocked : t.warn, disabled: true, tip: tr('Server') })))
        .when(!this.server && Boolean(this.stopped), (el) => el.child(this.chip(t, 'db-stopped', 'database', `${worktreeName(this.stopped.dir) || shortName(this.stopped.name)}  ·  ${tr('stopped')}`, () => {}, { color: t.warn, disabled: true, tip: this.stopped.name })))
        .when(!this.server && !this.stopped && withDbs && Boolean(this.container), (el) => el.child(this.chip(t, 'db-container', 'database', where || shortName(this.container), () => {}, { disabled: true, tip: info?.project ? `${tr('Worktree')} · ${info.project}` : tr('Worktree') })))
        .child(div().flex_1())
        .when(withDbs || Boolean(this.server), (el) => el.child(this.editToggle(t)))
        .when(Boolean(this.server) && !this.loginNeeded, (el) => el.child(button(t, 'db-server-login', tr('Login'), (cx) => { this.loginOpen = !this.loginOpen; this.loginError = null; cx.notify() }, { on: this.loginOpen })))
        .when(withDbs, (el) => el.child(iconButton(t, 'db-zoom', this.zoomed ? 'min' : 'max', this.zoomed ? tr('Unzoom') : tr('Zoom'), (_e, cx) => this.toggleZoom(cx), { on: this.zoomed })))
        .child(iconButton(t, 'db-refresh', 'refresh', this.busy === 'refresh' ? tr('Reading…') : tr('Refresh'), (_e, cx) => this.refresh(cx), { disabled: this.busy === 'refresh' })))
      .when(Boolean(folder), (el) => el.child(h_flex().h(28).flex_none().pl(12).pr(8).mt(-6).pb(4).items_center()
        .child(div().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(folder)))))
  }

  serverChip(t) {
    return h_flex().flex_none().gap(8).items_center()
      .child(div().font_family(MONO).text_size(11).text_color(t.warn).child(tr('Server')))
      .child(div().px(8).py(2).rounded(6).border_1().border_color(this.serverEdit ? t.blocked : t.warn).font_family(MONO).text_size(11)
        .text_color(this.serverEdit ? t.blocked : t.warn).child(`ssh ${this.server}  ·  ${this.serverEdit ? tr('EDITING PRODUCTION') : tr('read-only')}`))
      .child(this.editToggle(t))
      .when(!this.loginNeeded, (el) => el.child(button(t, 'db-server-login', tr('Login'), (cx) => { this.loginOpen = !this.loginOpen; this.loginError = null; cx.notify() }, { on: this.loginOpen })))
  }

  serverLoginCard(t) {
    const row = (name, field) => v_flex().gap(4).child(div().font_family(MONO).text_size(11).text_color(t.muted).child(name)).child(inputBox(t, field))
    return card(t, '00', tr('Database login on {host}', { host: this.server }), null, v_flex().gap(10)
      .child(note(t, tr('Saved on the server in ~/.my.cnf, readable only by your user. Nothing is stored on this computer.')))
      .child(row(tr('User'), this.loginUser))
      .child(row(tr('Password'), this.loginPass))
      .child(row(tr('Host'), this.loginHost))
      .when(Boolean(this.loginError), (el) => el.child(div().font_family(MONO).text_size(11).text_color(t.blocked).child(this.loginError)))
      .child(h_flex().gap(8).child(div().flex_1())
        .when(!this.loginNeeded, (el) => el.child(button(t, 'db-login-cancel', tr('Cancel'), (cx) => { this.loginOpen = false; cx.notify() })))
        .child(button(t, 'db-login-save', this.loginBusy ? tr('Saving…') : tr('Save and connect'), (cx) => this.saveServerLogin(cx), { on: true, disabled: this.loginBusy }))))
  }

  refresh(cx) {
    if (this.busy === 'refresh') return
    this.busy = 'refresh'
    cx.spawn(async (cx) => {
      try {
        if (this.server) {
          this.all = [{ name: this.server, project: 'ssh', dir: null, running: true }]
        } else {
          const ps = await exec('docker', ['ps', '-a', '--format', PS_FORMAT], { timeout: 8_000, on: this.machine })
          this.all = ps.stdout.split('\n').map((l) => l.trim().split('|')).filter((f) => f[0] && /mysql|mariadb/i.test(f[0]))
            .map(([name, project, dir, state]) => ({ name, project, dir, running: state === 'running' }))
        }
        this.containers = this.all.filter((c) => c.running).map((c) => c.name)
        if (this.stopped) { // the folder's container was started meanwhile: read it
          if (this.containers.includes(this.stopped.name)) { this.container = this.stopped.name; this.stopped = null } else this.container = null
        } else if (!this.containers.includes(this.container)) this.container = this.containers[0] ?? null
        if (this.container) {
          const t = await this.query('information_schema', DB_LIST_SQL)
          this.dbs = t.rows.map((r) => ({ name: r[0], mb: r[1], tables: r[2] }))
          if (this.db && !this.dbs.some((d) => d.name === this.db)) this.closeDb()
          const pend = this.pending
          this.pending = null
          if (pend?.db && !this.db && this.dbs.some((d) => d.name === pend.db)) { this.db = pend.db; this.schemaStale = true }
          if (this.server && !this.db) { // on a server: open the one used last there, or the only one
            const last = load(SERVER_DB_KEY, {})[this.server]
            const pick = this.dbs.find((d) => d.name === last)?.name ?? (this.dbs.length === 1 ? this.dbs[0].name : null)
            if (pick) { this.db = pick; this.schemaStale = true }
          }
          if (this.db) await this.loadTables()
          if (this.db && this.schemaStale) { this.schemaStale = false; await this.loadSchema() }
          if (pend?.table && this.db === pend.db && !this.table && this.tables?.some((x) => x.name === pend.table)) this.pickTable(cx, pend.table, false)
        } else {
          this.dbs = []
        }
        if (!this.keepMsg) this.msg = null // a write's message ("Updated 1 row") survives the reload it triggers
        this.keepMsg = false
      } catch (e) {
        this.msg = String(e?.message ?? e)
      } finally {
        this.busy = null
        cx.notify()
      }
    })
  }

  closeDb() {
    this.db = null
    this.tables = null
    this.schema = null
    this.tableFilter.set_value('')
    this.resetSearch()
    this.prompt = null
    this.closeTable()
    this.custom = null
    this.suggestions = []
  }

  closeTable() {
    this.table = null
    this.inline = null
    this.colEdit = null
    this.form = null
    this.meta = null
    this.tdata = null
    this.tstruct = null
    this.sort = null
    this.page = 0
  }

  async loadTables() {
    const t = await this.query('information_schema', tablesSql(this.db))
    this.tables = t.rows.map((r) => ({ name: r[0], rows: r[1], kb: r[2] }))
  }

  /** Table and column names of the open database, for the suggestions (one query per pick). */
  async loadSchema() {
    const db = this.db
    const t = await this.query('information_schema', columnsSql(db), SCHEMA_CAP)
    if (this.db !== db) return
    const cols = {}
    for (const [tb, c] of t.rows) (cols[tb] ??= []).push(c)
    this.schema = { tables: Object.keys(cols), cols }
  }

  /** A table with its height grip underneath (right end): Structure columns/indexes and the SQL result. */
  gridBox(t, id, cols, rows, opts = {}) {
    const est = Math.min(opts.maxH ?? 380, rows.length * 22 + 2)
    return v_flex().gap(4)
      .child(grid(t, id, cols, rows, { ...opts, fixedH: this.heights[id] }))
      .child(h_flex().child(div().flex_1()).child(this.resizeGrip(t, id, est)))
  }

  /** Two little diagonal strokes in the table's bottom-right corner, like a text area's: drag up/down to change the table height. */
  resizeGrip(t, id, shownH) {
    const stroke = (x1, y1, x2, y2) => window.paint_path(PathBuilder.stroke(1.4).move_to(x1, y1).line_to(x2, y2).build(), this.dragH?.id === id ? t.accent : t.muted).absolute().top(0).left(0).size_full()
    return div().id(`db-grip-${id}`).relative().size(22).flex_none().rounded(5).border_1().border_color(this.dragH?.id === id ? t.accent : t.line2).cursor_row_resize()
      .hover((st) => st.border_color(t.accent)).tooltip(tr('Drag to change the table height'))
      .on_mouse_down('left', (e, cx) => { cx.stop_propagation(); this.dragH = { id, y: e.position.y, h: this.heights[id] ?? shownH } })
      .child(stroke(16, 6, 6, 16)).child(stroke(16, 11, 11, 16))
  }

  /** The machines: this computer plus every server added with `hc machine add`. */
  pickMachine() {
    const items = [{ header: tr('Run on') }, { label: tr('This computer'), check: this.machine === null, do: { shared: DB_MACH, value: { machine: null } } }]
    for (const m of machines().filter((x) => x.name !== null)) {
      items.push({ label: `${m.name}${m.layout === 'unavailable' ? `  (${tr('unreachable')})` : ''}`, check: this.machine === m.name, do: { shared: DB_MACH, value: { machine: m.name } } })
    }
    openOverlay({ mod: 'deck', kind: 'popup', width: 320, height: items.reduce((n, i) => n + (i.header ? 24 : 28), 12), props: { menu: 'items', items } })
  }

  /** The machine menu's choice arrived: look for the containers there. */
  useMachine(cx, name) {
    if (name === this.machine) return
    this.machine = name
    this.containers = null
    this.all = []
    this.container = null
    this.dbs = null
    this.closeDb()
    cx.notify()
  }

  /** The databases by worktree: a menu with every container and the worktree it was started from. */
  pickContainer() {
    const items = [{ header: tr('Databases by worktree') }]
    for (const c of [...this.all].sort((a, b) => Number(b.running) - Number(a.running) || worktreeName(a.dir).localeCompare(worktreeName(b.dir)))) {
      const where = worktreeName(c.dir) || c.name
      items.push({
        label: `${where}  ·  ${c.project || shortName(c.name)}${c.running ? '' : `  (${tr('stopped')})`}`,
        check: c.name === this.container,
        ...(c.running ? { do: { shared: DB_SEL, value: { container: c.name } } } : {}),
      })
    }
    if (this.all.some((c) => !c.running)) items.push({ sep: true }, { header: tr('Stopped ones can’t be read: start them first') })
    openOverlay({ mod: 'deck', kind: 'popup', width: 380, height: items.reduce((n, i) => n + (i.sep ? 9 : i.header ? 24 : 28), 12), props: { menu: 'items', items } })
  }

  /** The menu's choice arrived (shared key): switch to that container. */
  useContainer(cx, name) {
    if (!name || name === this.container || !this.containers?.includes(name)) return
    this.container = name
    this.dbs = null
    this.closeDb()
    this.rememberFolder()
    this.refresh(cx)
  }

  pickDb(cx, name) {
    this.closeDb()
    this.db = name
    if (this.server) save(SERVER_DB_KEY, { ...load(SERVER_DB_KEY, {}), [this.server]: name })
    this.rememberFolder()
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        await this.loadTables()
        await this.loadSchema()
      } catch (e) {
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  pickTable(cx, name, remember = true) {
    this.closeTable()
    this.custom = null
    this.resetSearch()
    this.table = name
    this.tab = 'data'
    if (remember) this.rememberFolder()
    this.loadData(cx)
  }

  setTab(cx, tab) {
    this.custom = null
    this.tab = tab
    if (tab === 'structure' && !this.tstruct) this.loadStructure(cx)
    cx.notify()
  }

  loadData(cx) {
    this.inline = null
    const table = this.table
    this.busy = 'data'
    cx.notify()
    const order = this.sort ? ` ORDER BY ${ident(this.sort.col)} ${this.sort.dir === 'desc' ? 'DESC' : 'ASC'}` : ''
    const where = searchWhere(this.searchCols(), this.appliedQ)
    cx.spawn(async (cx) => {
      try {
        const count = await this.query(this.db, `SELECT COUNT(*) FROM ${ident(table)}${where}`)
        const t = await this.query(this.db, `SELECT * FROM ${ident(table)}${where}${order} LIMIT ${pageSize()} OFFSET ${this.page * pageSize()}`, pageSize() + 1)
        if (this.table === table) this.tdata = { cols: t.cols, rows: t.rows, total: Number(count.rows[0]?.[0] ?? 0) }
      } catch (e) {
        if (this.table === table) this.tdata = { error: String(e?.message ?? e) }
      } finally {
        this.busy = null
        cx.notify()
      }
    })
  }

  loadStructure(cx) {
    const table = this.table
    cx.spawn(async (cx) => {
      try {
        const cols = await this.query(this.db, `SHOW FULL COLUMNS FROM ${ident(table)}`)
        const idx = await this.query(this.db, `SHOW INDEX FROM ${ident(table)}`)
        if (this.table === table) {
          this.tstruct = {
            columns: pickColumns(cols, ['Field', 'Type', 'Null', 'Key', 'Default', 'Extra', 'Comment']),
            indexes: pickColumns(idx, ['Key_name', 'Seq_in_index', 'Column_name', 'Non_unique', 'Index_type']),
          }
        }
      } catch (e) {
        if (this.table === table) this.tstruct = { error: String(e?.message ?? e) }
      }
      cx.notify()
    })
  }

  sortBy(cx, col) {
    if (this.sort?.col !== col) this.sort = { col, dir: 'asc' }
    else if (this.sort.dir === 'asc') this.sort = { col, dir: 'desc' }
    else this.sort = null
    this.page = 0
    this.loadData(cx)
  }

  goPage(cx, delta) {
    const last = Math.max(0, Math.ceil((this.tdata?.total ?? 0) / pageSize()) - 1)
    const next = Math.min(last, Math.max(0, this.page + delta))
    if (next === this.page) return
    this.page = next
    this.loadData(cx)
  }

  updateSuggestions(cx) {
    const s = this.sqlInput.state()
    const pos = s.selected_range()?.end ?? 0
    this.suggestions = suggest(wordBefore(s.value(), pos), s.value(), this.schema)
    cx.notify()
  }

  applySuggestion(cx, item) {
    const s = this.sqlInput.state()
    const text = s.value()
    const pos = s.selected_range()?.end ?? text.length
    const start = pos - wordBefore(text, pos).length
    s.set_value(text.slice(0, start) + item + text.slice(pos))
    const at = start + item.length
    s.set_selected_range({ start: at, end: at })
    this.suggestions = []
    s.focus()
    cx.notify()
  }

  remember(sql) {
    this.history = [sql, ...this.history.filter((h) => h !== sql)].slice(0, HISTORY_MAX)
    save(HISTORY_KEY, this.history)
  }

  runSql(cx) {
    if (!this.container || !this.db) { this.custom = { sql: '', error: tr('Pick a database first.') }; cx.notify(); return }
    const raw = this.sqlInput.value().trim()
    const kind = this.editMode ? statementKind(raw) : 'read'
    if (this.editMode && kind === null) { this.custom = { sql: raw, error: raw ? tr('One statement at a time.') : tr('Type a query first.') }; cx.notify(); return }
    if (kind === 'write') { this.runWrite(cx, raw.replace(/;+\s*$/, '')); return }
    if (kind === 'danger') {
      const sql = raw.replace(/;+\s*$/, '')
      this.openPrompt(cx, {
        scope: 'sql', danger: true, title: tr('Run this statement?'), label: tr('Run'), message: sql,
        run: async (_v, cx2) => { this.runWrite(cx2, sql) },
      })
      return
    }
    const check = checkReadOnly(raw)
    if (check.error) { this.custom = { sql: this.sqlInput.value(), error: check.error }; cx.notify(); return }
    this.remember(check.sql)
    this.resetSearch()
    this.suggestions = []
    this.busy = 'sql'
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const t = await this.query(this.db, check.sql)
        this.custom = { sql: check.sql, cols: t.cols, rows: t.rows.slice(0, SHOWN_ROWS), truncated: t.rows.length > SHOWN_ROWS }
      } catch (e) {
        this.custom = { sql: check.sql, error: String(e?.message ?? e) }
      } finally {
        this.busy = null
        cx.notify()
      }
    })
  }

  dump(cx, name, table = null) {
    if (this.busy) return
    if (this.server) { this.msg = tr('Exports are for this computer only.'); cx.notify(); return }
    this.busy = 'dump'
    this.msg = tr('Exporting {db}…', { db: table ? `${name}.${table}` : name })
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const r = await exec('bash', table ? ['-c', TABLE_DUMP_SH, '_', this.container, name, table] : ['-c', DUMP_SH, '_', this.container, name], { timeout: 900_000, on: this.machine })
        this.msg = r.code === 0 ? tr('Saved {file}', { file: r.stdout.trim() }) : tr('Export failed: {error}', { error: r.stderr.trim() })
      } catch (e) {
        this.msg = tr('Export failed: {error}', { error: String(e?.message ?? e) })
      } finally {
        this.busy = null
        cx.notify()
      }
    })
  }

  resetSearch() {
    this.appliedQ = ''
    this.searchTick++
    this.rowFilter.set_value('')
  }

  /** The table's rows are searched on the server (all pages) after a short pause; a query result is filtered as typed. */
  onSearch(cx) {
    const q = this.rowFilter.value().trim()
    if (this.custom) { cx.notify(); return }
    if (!this.table || q === this.appliedQ) return
    const tick = ++this.searchTick
    cx.spawn(async (cx) => {
      await cx.sleep(350)
      if (tick !== this.searchTick || !this.table) return
      this.appliedQ = this.rowFilter.value().trim()
      this.page = 0
      this.loadData(cx)
    })
  }

  /** The columns of the open table, for the search. */
  searchCols() {
    return this.tdata?.cols?.length ? this.tdata.cols : (this.schema?.cols[this.table] ?? [])
  }

  // ---- writing -------------------------------------------------------------------------

  toggleEdit(cx) {
    this.editMode = !this.editMode
    if (!this.editMode) { this.prompt = null; this.form = null; this.colEdit = null; this.renameT = null; this.renameD = null }
    cx.notify()
  }

  /** A write on `db`: resolves with the rows it changed, rejects with MySQL's error. */
  async write(db, sql, cx = null) {
    if (this.server) return this.serverWrite(db, sql, cx)
    if (!this.serverEdit) throw new Error(tr('Turn on Allow editing first.'))
    const r = await exec('docker', ['exec', '-i', this.container, 'sh', '-c', WRITE_SH, db, `${String(sql).replace(/;+\s*$/, '')}; SELECT ROW_COUNT() AS affected`], { timeout: 60_000, on: this.machine })
    const t = parseTable(`${r.stdout}${r.stderr ?? ''}`)
    if (t.error) throw new Error(t.error)
    return Number(t.rows[0]?.[0] ?? 0)
  }

  /** A write on the server: only with editing on, and only after the person confirms the exact SQL. */
  async serverWrite(db, sql, cx) {
    if (!this.serverEdit || !cx) throw new Error(tr('A server is read-only here.'))
    const host = this.server
    const stmt = String(sql).replace(/;+\s*$/, '')
    await new Promise((resolve, reject) => {
      if (this.writeAsk) this.writeAsk.reject(new Error(tr('Cancelled.')))
      this.writeAsk = { sql: stmt, host, db, resolve, reject }
      cx.notify()
    })
    if (this.server !== host || !this.serverEdit) throw new Error(tr('Cancelled.'))
    const r = await exec('ssh', [...sshOpts(), host, serverMysql(db, `${stmt}; SELECT ROW_COUNT() AS affected`, 50)], { timeout: 60_000 })
    if (r.code === 255) throw new Error(tr('ssh {host}: {error}', { host, error: (r.stderr ?? '').trim() || tr('cannot connect') }))
    const t = parseTable(`${r.stdout}${r.stderr ?? ''}`)
    if (t.error) throw new Error(t.error)
    return Number(t.rows[0]?.[0] ?? 0)
  }

  answerWrite(cx, ok) {
    const a = this.writeAsk
    if (!a) return
    this.writeAsk = null
    if (ok) a.resolve()
    else a.reject(new Error(tr('Cancelled.')))
    cx.notify()
  }

  /** The SQL about to run on the server, to confirm or cancel. */
  writeAskCard(t) {
    const a = this.writeAsk
    return v_flex().flex_none().gap(10).p(12).rounded(10).border_1().border_color(t.blocked).bg(t.panel2)
      .child(div().font_family(MONO).text_size(11.5).font_medium().text_color(t.blocked).child(tr('Run this on {host} · {db}? It cannot be undone.', { host: a.host, db: a.db })))
      .child(div().p(10).rounded(6).border_1().border_color(t.border).bg(t.chrome).font_family(MONO).text_size(11.5).text_color(t.foreground).child(a.sql))
      .child(h_flex().gap(8)
        .child(button(t, 'db-write-ok', tr('Run on {host}', { host: a.host }), (cx) => this.answerWrite(cx, true), { danger: true }))
        .child(button(t, 'db-write-no', tr('Cancel'), (cx) => this.answerWrite(cx, false))))
  }

  /** A question above a card. `check(value)` returns an error text or null; `run(value, cx)` does the work. */
  openPrompt(cx, p) {
    const field = p.placeholder === undefined ? null : new Field(p.placeholder).on('submit', (_e, cx2) => this.confirmPrompt(cx2))
    if (field && p.value) field.set_value(p.value)
    this.prompt = { error: null, busy: false, ...p, field }
    cx.notify()
  }

  confirmPrompt(cx) {
    const p = this.prompt
    if (!p || p.busy) return
    const value = p.field ? p.field.value().trim() : ''
    const err = p.check ? p.check(value) : null
    if (err) { p.error = err; cx.notify(); return }
    p.busy = true
    p.error = null
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        await p.run(value, cx)
        if (this.prompt === p) this.prompt = null
      } catch (e) {
        p.error = String(e?.message ?? e)
        p.busy = false
      }
      cx.notify()
    })
  }

  closePrompt(cx) {
    this.prompt = null
    cx.notify()
  }

  /** Reloads what a write may have changed: lists, suggestions and the open table. */
  afterWrite(cx, { structure = false } = {}) {
    if (structure) this.schemaStale = true
    this.keepMsg = true
    this.busy = null
    this.refresh(cx)
    if (this.table && !this.custom) this.loadData(cx)
  }

  newDatabase(cx) {
    this.openPrompt(cx, {
      scope: 'top', title: tr('New database'), message: tr('Name of the new database (utf8mb4).'), placeholder: 'name', label: tr('Create'),
      check: (v) => (/^[A-Za-z0-9_$]{1,64}$/.test(v) ? null : tr('Use letters, numbers and _ (up to 64).')),
      run: async (v, cx2) => {
        await this.write('information_schema', `CREATE DATABASE ${ident(v)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`, cx2)
        this.msg = tr('Created {name}', { name: v })
        this.afterWrite(cx2)
      },
    })
  }

  dropDatabase(cx, name) {
    this.openPrompt(cx, {
      scope: 'top', danger: true, title: tr('Drop database {name}', { name }), label: tr('Drop'), placeholder: name,
      message: tr('This deletes the database with all its tables and rows, and it cannot be undone. Type its name to confirm.'),
      check: (v) => (v === name ? null : tr('The name does not match.')),
      run: async (_v, cx2) => {
        await this.write('information_schema', `DROP DATABASE ${ident(name)}`, cx2)
        if (this.db === name) this.closeDb()
        this.msg = tr('Dropped {name}', { name })
        this.afterWrite(cx2)
      },
    })
  }

  newTable(cx) {
    this.sqlInput.set_value(NEW_TABLE_SQL)
    this.showHistory = false
    this.sqlInput.focus()
    this.msg = tr('Edit the CREATE TABLE and press Run.')
    cx.notify()
  }

  /** The table's name becomes a field in the list. */
  startRenameTable(cx, name) {
    const field = new Field('name').on('submit', (_e, cx2) => this.saveRenameTable(cx2))
    field.set_value(name)
    this.renameT = { name, field }
    field.focus()
    cx.notify()
  }

  saveRenameTable(cx) {
    const r = this.renameT
    if (!r || r.busy) return
    const v = r.field.value().trim()
    if (v === r.name) { this.renameT = null; cx.notify(); return }
    if (!/^[^`\\/.\0]{1,64}$/.test(v)) { this.msg = tr('Not a valid table name.'); cx.notify(); return }
    r.busy = true
    cx.spawn(async (cx) => {
      try {
        await this.write(this.db, buildRenameTable(this.db, r.name, v), cx)
        if (this.table === r.name) this.table = v
        this.renameT = null
        this.msg = tr('Renamed to {name}', { name: v })
        this.afterWrite(cx, { structure: true })
      } catch (e) {
        r.busy = false
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  /** The database's name becomes a field in the list. */
  startRenameDb(cx, name) {
    const field = new Field('name').on('submit', (_e, cx2) => this.saveRenameDb(cx2))
    field.set_value(name)
    this.renameD = { name, field }
    field.focus()
    cx.notify()
  }

  /**
   * MySQL can't rename a database, so: create the new one with the same charset, move every table in
   * one atomic RENAME TABLE, and drop the old one only when nothing else (routines, events) is left in it.
   */
  saveRenameDb(cx) {
    const r = this.renameD
    if (!r || r.busy) return
    const v = r.field.value().trim()
    if (v === r.name) { this.renameD = null; cx.notify(); return }
    if (!/^[A-Za-z0-9_$]{1,64}$/.test(v)) { this.msg = tr('Use letters, numbers and _ (up to 64).'); cx.notify(); return }
    if (this.dbs.some((d) => d.name === v)) { this.msg = tr('A database with that name already exists.'); cx.notify(); return }
    r.busy = true
    this.msg = tr('Renaming {name}…', { name: r.name })
    cx.notify()
    cx.spawn(async (cx) => {
      let created = false
      let moved = false
      try {
        const old = r.name
        const tables = (await this.query('information_schema', `SELECT table_name FROM information_schema.tables WHERE table_schema = '${esc(old)}'`)).rows.map((x) => x[0])
        const cs = (await this.query('information_schema', `SELECT default_character_set_name, default_collation_name FROM information_schema.schemata WHERE schema_name = '${esc(old)}'`)).rows[0] ?? ['utf8mb4', 'utf8mb4_unicode_ci']
        await this.write('information_schema', `CREATE DATABASE ${ident(v)} CHARACTER SET ${cs[0]} COLLATE ${cs[1]}`, cx)
        created = true
        if (tables.length) await this.write('information_schema', buildMoveTables(old, v, tables), cx)
        moved = true
        const left = Number((await this.query('information_schema', `SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '${esc(old)}') + (SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema = '${esc(old)}') + (SELECT COUNT(*) FROM information_schema.events WHERE event_schema = '${esc(old)}')`)).rows[0]?.[0] ?? 1)
        if (left === 0) {
          await this.write('information_schema', `DROP DATABASE ${ident(old)}`, cx)
          this.msg = tr('Renamed {old} to {name}.', { old, name: v })
        } else {
          this.msg = tr('Tables moved to {name}; {old} was kept because it still has routines or events.', { old, name: v })
        }
        if (this.db === old) { this.db = v; this.closeTable() }
        this.renameD = null
        this.afterWrite(cx, { structure: true })
      } catch (e) {
        if (created && !moved) { try { await this.write('information_schema', `DROP DATABASE ${ident(v)}`, cx) } catch { /* nothing to undo */ } }
        r.busy = false
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  // ---- columns (Structure tab) ---------------------------------------------------------

  /** Click a column (editing on): its Field, Type, Null, Default and Comment become fields in the row. */
  startColEdit(cx, ri) {
    if (this.colEdit?.ri === ri || this.prompt) return
    const table = this.table
    cx.spawn(async (cx) => {
      try {
        const meta = await this.tableMeta()
        if (this.table !== table) return
        const orig = meta.cols[ri]
        if (!orig) return
        if (/(VIRTUAL|STORED) GENERATED/i.test(orig.extra)) { this.msg = tr('Generated columns are changed with SQL.'); cx.notify(); return }
        this.colEdit = this.makeColEdit(ri, orig)
      } catch (e) {
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  /** A blank row at the end of the columns, to add one. */
  startColAdd(cx) {
    const n = this.tstruct?.columns?.rows?.length
    if (n === undefined) return
    this.colEdit = this.makeColEdit(n, null)
    cx.notify()
  }

  makeColEdit(ri, orig) {
    const mk = (ph, v) => { const f = new Field(ph).on('submit', (_e, cx2) => this.saveColEdit(cx2)); if (v) f.set_value(v); return f }
    return {
      ri, orig, nullable: orig ? orig.nullable : true,
      fields: {
        Field: mk('name', orig?.name), Type: mk('varchar(255)', orig?.type),
        Default: mk('NULL', orig && orig.def !== 'NULL' ? orig.def : ''), Comment: mk('', orig?.comment),
      },
    }
  }

  saveColEdit(cx) {
    const e = this.colEdit
    if (!e || e.busy) return
    const f = e.fields
    const name = f.Field.value().trim()
    const type = f.Type.value().trim()
    if (!name || !type) { this.msg = tr('A column needs a name and a type.'); cx.notify(); return }
    const def = f.Default.value()
    const o = e.orig
    const col = {
      name, type, nullable: e.nullable, comment: f.Comment.value(),
      def: def === '' ? 'NULL' : def,
      // the collation and the extras (auto_increment, ON UPDATE…) stay; an expression default stays an expression only while it is not retyped
      collation: o && /char|text|enum|set/i.test(type) ? o.collation : null,
      extra: o ? (def === (o.def === 'NULL' ? '' : o.def) ? o.extra : o.extra.replace(/DEFAULT_GENERATED/gi, '').trim()) : '',
    }
    const table = this.table
    const sql = o ? buildChangeColumn(table, o.name, col) : buildAddColumn(table, col)
    e.busy = true
    this.msg = null
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        await this.write(this.db, sql, cx)
        this.colEdit = null
        this.meta = null
        this.tstruct = null
        this.msg = o ? tr('Column {name} updated.', { name }) : tr('Column {name} added.', { name })
        this.loadStructure(cx)
        this.afterWrite(cx, { structure: true })
      } catch (err) {
        e.busy = false
        this.msg = String(err?.message ?? err)
      }
      cx.notify()
    })
  }

  dropColumn(cx, name) {
    const table = this.table
    this.openPrompt(cx, {
      scope: 'rows', danger: true, title: tr('Drop column {name}?', { name }), label: tr('Drop'),
      message: tr('The column and its data are deleted, and it cannot be undone.'),
      run: async (_v, cx2) => {
        await this.write(this.db, buildDropColumn(table, name), cx2)
        this.colEdit = null
        this.meta = null
        this.tstruct = null
        this.msg = tr('Dropped column {name}.', { name })
        this.loadStructure(cx2)
        this.afterWrite(cx2, { structure: true })
      },
    })
  }

  dropTable(cx, name) {
    this.openPrompt(cx, {
      scope: 'top', danger: true, title: tr('Drop table {name}', { name }), label: tr('Drop'),
      message: tr('This deletes the table and all its rows, and it cannot be undone.'),
      run: async (_v, cx2) => {
        await this.write(this.db, `DROP TABLE ${ident(name)}`, cx2)
        if (this.table === name) this.closeTable()
        this.msg = tr('Dropped {name}', { name })
        this.afterWrite(cx2, { structure: true })
      },
    })
  }

  /** The open table's columns (name, type, null, key, default, extra) and primary key, read once. */
  async tableMeta() {
    const table = this.table
    if (this.meta?.table === table) return this.meta
    const t = await this.query(this.db, `SHOW FULL COLUMNS FROM ${ident(table)}`)
    const at = (n) => t.cols.indexOf(n)
    const cols = t.rows.map((r) => ({ name: r[at('Field')], type: r[at('Type')], collation: r[at('Collation')], nullable: r[at('Null')] === 'YES', key: r[at('Key')], def: r[at('Default')], extra: r[at('Extra')] ?? '', comment: r[at('Comment')] ?? '' }))
    this.meta = { table, cols, pk: cols.filter((c) => c.key === 'PRI').map((c) => c.name) }
    return this.meta
  }

  /** Opens the form to create a row, or to edit `row` (the values of the shown page, in `tdata.cols` order). */
  openRowForm(cx, mode, row = null) {
    const table = this.table
    const dcols = this.tdata?.cols ?? []
    cx.spawn(async (cx) => {
      try {
        const meta = await this.tableMeta()
        if (this.table !== table) return
        const fields = new Map()
        const nulls = new Set()
        for (const c of meta.cols) {
          const hint = mode === 'insert' ? (c.extra.includes('auto_increment') ? tr('automatic') : c.def && c.def !== 'NULL' ? `${tr('default')}: ${c.def}` : '') : ''
          const f = new Field(hint)
          if (mode === 'edit') {
            const v = row[dcols.indexOf(c.name)]
            if (v === 'NULL') nulls.add(c.name)
            else f.set_value(v ?? '')
          }
          fields.set(c.name, f)
        }
        this.form = { mode, table, meta, fields, nulls, row, dcols, error: null, busy: false }
      } catch (e) {
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  toggleNull(cx, name) {
    const n = this.form.nulls
    if (n.has(name)) n.delete(name)
    else n.add(name)
    cx.notify()
  }

  saveRowForm(cx) {
    const f = this.form
    if (!f || f.busy) return
    let sql
    if (f.mode === 'edit') {
      const changes = []
      for (const c of f.meta.cols) {
        const orig = f.row[f.dcols.indexOf(c.name)]
        const val = f.fields.get(c.name).value()
        if (f.nulls.has(c.name)) { if (orig !== 'NULL') changes.push({ col: c.name, value: null }) } else if (orig === 'NULL' || val !== orig) changes.push({ col: c.name, value: val })
      }
      if (!changes.length) { f.error = tr('Nothing changed.'); cx.notify(); return }
      sql = buildUpdate(f.table, changes, whereRow(f.dcols, f.row, f.meta.pk))
    } else {
      const values = []
      for (const c of f.meta.cols) {
        const val = f.fields.get(c.name).value()
        if (f.nulls.has(c.name)) values.push({ col: c.name, value: null })
        else if (val !== '') values.push({ col: c.name, value: val })
      }
      sql = buildInsert(f.table, values)
    }
    f.busy = true
    f.error = null
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const n = await this.write(this.db, sql, cx)
        this.form = null
        this.msg = f.mode === 'edit' ? tr('Updated {n} row(s).', { n }) : tr('Row created.')
        this.afterWrite(cx)
      } catch (e) {
        f.error = String(e?.message ?? e)
        f.busy = false
      }
      cx.notify()
    })
  }

  /** A click on a row: its cells become fields, in the row itself. Only one row is edited at a time. */
  startInline(cx, ri, row) {
    if (this.inline?.ri === ri || this.prompt) return
    const dcols = this.tdata?.cols ?? []
    const table = this.table
    cx.spawn(async (cx) => {
      try {
        const meta = await this.tableMeta()
        if (this.table !== table) return
        const fields = new Map()
        dcols.forEach((c, k) => {
          const m = meta.cols.find((x) => x.name === c)
          const f = new Field(m?.nullable ? 'NULL' : '').on('submit', (_e, cx2) => this.saveInline(cx2))
          if (row[k] !== 'NULL') f.set_value(row[k] ?? '')
          fields.set(c, f)
        })
        this.inline = { ri, row, dcols, meta, fields }
      } catch (e) {
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  cancelInline(cx) {
    this.inline = null
    cx.notify()
  }

  /** What the edited row changes: a nullable column left empty is NULL. */
  inlineChanges() {
    const i = this.inline
    const out = []
    i.dcols.forEach((c, k) => {
      const m = i.meta.cols.find((x) => x.name === c)
      const orig = i.row[k]
      const val = i.fields.get(c).value()
      const origNull = orig === 'NULL'
      const newNull = Boolean(m?.nullable) && val === ''
      if (newNull !== origNull || (!newNull && val !== orig)) out.push({ col: c, from: orig, to: newNull ? null : val })
    })
    return out
  }

  /** ✓ on the edited row: writes the changes right away. */
  saveInline(cx) {
    const i = this.inline
    if (!i || i.busy || this.prompt) return
    const changes = this.inlineChanges()
    if (!changes.length) { this.inline = null; this.msg = tr('Nothing changed.'); cx.notify(); return }
    i.busy = true
    this.msg = null
    cx.notify()
    const table = this.table
    const where = whereRow(i.dcols, i.row, i.meta.pk)
    cx.spawn(async (cx) => {
      try {
        const n = await this.write(this.db, buildUpdate(table, changes.map((c) => ({ col: c.col, value: c.to })), where), cx)
        this.inline = null
        this.msg = tr('Updated {n} row(s).', { n })
        this.afterWrite(cx)
      } catch (e) {
        i.busy = false
        this.msg = String(e?.message ?? e)
      }
      cx.notify()
    })
  }

  deleteRow(cx, row) {
    const table = this.table
    const dcols = this.tdata?.cols ?? []
    cx.spawn(async (cx) => {
      let meta
      try { meta = await this.tableMeta() } catch (e) { this.msg = String(e?.message ?? e); cx.notify(); return }
      const where = whereRow(dcols, row, meta.pk)
      this.openPrompt(cx, {
        scope: 'rows', danger: true, title: tr('Delete this row?'), label: tr('Delete'),
        message: `${row.slice(0, 5).join(' · ')}${meta.pk.length ? '' : `\n${tr('The table has no primary key: the row is matched by all its values.')}`}`,
        run: async (_v, cx2) => {
          const n = await this.write(this.db, buildDelete(table, where), cx2)
          this.msg = tr('Deleted {n} row(s).', { n })
          this.afterWrite(cx2)
        },
      })
    })
  }

  toggleWrap(cx) {
    this.wrap = !this.wrap
    save(WRAP_KEY, this.wrap)
    cx.notify()
  }

  /** Widens the panel (or gives it back its width): the Deck's right column. */
  toggleZoom(cx) {
    if (!this.zoomed) {
      this.prevPx = findNode(layout(), 'deck-right')?.size?.px ?? null
      run('layout.resize', { id: 'deck-right', px: Math.min(ZOOM_PX, rightMax()) })
    } else {
      run('layout.resize', { id: 'deck-right', px: this.prevPx && this.prevPx < ZOOM_PX ? this.prevPx : 543 })
    }
    this.zoomed = !this.zoomed
    cx.notify()
  }

  /** A write typed in the SQL box (editing on): runs it and says how many rows it changed. */
  runWrite(cx, sql) {
    this.remember(sql)
    this.busy = 'sql'
    this.suggestions = []
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const n = await this.write(this.db, sql, cx)
        this.custom = null
        this.msg = tr('Done · {n} row(s) changed.', { n })
        this.afterWrite(cx, { structure: true })
      } catch (e) {
        this.custom = { sql, error: String(e?.message ?? e) }
      } finally {
        this.busy = null
        cx.notify()
      }
    })
  }

  /** What the table card shows, as a SELECT: the SQL box's query, or the open table in its sort order. */
  shownSql() {
    if (this.custom) return this.custom.error ? null : { sql: this.custom.sql, name: 'query' }
    if (!this.table) return null
    const order = this.sort ? ` ORDER BY ${ident(this.sort.col)} ${this.sort.dir === 'desc' ? 'DESC' : 'ASC'}` : ''
    return { sql: `SELECT * FROM ${ident(this.table)}${searchWhere(this.searchCols(), this.appliedQ)}${order}`, name: this.table }
  }

  exportCsv(cx) {
    const shown = this.shownSql()
    if (!shown || this.busy) return
    if (this.server) { this.msg = tr('Exports are for this computer only.'); cx.notify(); return }
    this.busy = 'csv'
    this.msg = tr('Exporting…')
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const r = await exec('bash', ['-c', CSV_SH, '_', this.container, this.db, `${this.db}-${shown.name}`, shown.sql], { timeout: 300_000, on: this.machine })
        this.msg = r.code === 0 ? tr('Saved {file}', { file: r.stdout.trim() }) : tr('Export failed: {error}', { error: r.stderr.trim() })
      } catch (e) {
        this.msg = tr('Export failed: {error}', { error: String(e?.message ?? e) })
      } finally {
        this.busy = null
        cx.notify()
      }
    })
  }

  /** The question open above a card (confirm / type a name). */
  promptCard(t) {
    const p = this.prompt
    return v_flex().flex_none().gap(8).p(12).rounded(10).border_1().border_color(p.danger ? t.blocked : t.accent).bg(t.panel2)
      .child(div().font_family(MONO).text_size(12).font_medium().text_color(p.danger ? t.blocked : t.foreground).child(p.title))
      .child(div().font_family(MONO).text_size(11).line_height('16px').text_color(t.muted).whitespace_normal().child(p.message))
      .when(Boolean(p.field), (el) => el.child(inputBox(t, p.field)))
      .when(Boolean(p.error), (el) => el.child(this.errorLine(t, p.error)))
      .child(h_flex().gap(8)
        .child(div().flex_1())
        .child(button(t, 'db-prompt-cancel', tr('Cancel'), (cx) => this.closePrompt(cx)))
        .children((p.actions ?? []).map((a, i) => button(t, `db-prompt-act-${i}`, a.label, (cx) => a.run(cx), { danger: Boolean(a.danger), on: !a.danger })))
        .when(!p.actions, (el) => el.child(button(t, 'db-prompt-ok', p.busy ? tr('Working…') : p.label, (cx) => this.confirmPrompt(cx), { danger: Boolean(p.danger), on: !p.danger, disabled: p.busy }))))
  }

  /** The form to create or edit one row: a field per column, a NULL switch where the column allows it. */
  formCard(t) {
    const f = this.form
    const rows = f.meta.cols.map((c, i) => h_flex().gap(8).items_center()
      .child(v_flex().w(170).flex_none().min_w(0)
        .child(div().truncate().font_family(MONO).text_size(11).text_color(t.foreground).child(`${c.name}${f.meta.pk.includes(c.name) ? '  ·  PK' : ''}`))
        .child(mono(t, `${c.type}${c.nullable ? '' : ' · NOT NULL'}`, 9.5)))
      .child(div().flex_1().min_w(0).child(f.nulls.has(c.name)
        ? div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.line2).font_family(MONO).text_size(11.5).text_color(t.dim).child('NULL')
        : inputBox(t, f.fields.get(c.name))))
      .child(c.nullable ? button(t, `db-null-${i}`, 'NULL', (cx) => this.toggleNull(cx, c.name), { on: f.nulls.has(c.name) }) : div().w(0)))
    const right = h_flex().gap(6)
      .child(button(t, 'db-form-cancel', tr('Cancel'), (cx) => { this.form = null; cx.notify() }))
      .child(button(t, 'db-form-save', f.busy ? tr('Saving…') : tr('Save'), (cx) => this.saveRowForm(cx), { on: true, disabled: f.busy }))
    return card(t, '··', `${f.mode === 'edit' ? tr('Edit row') : tr('New row')} · ${f.table}`, right, v_flex().gap(8)
      .child(scrollBox('db-form-scroll', v_flex().gap(8).children(rows), { maxH: 420 }))
      .when(Boolean(f.error), (el) => el.child(this.errorLine(t, f.error))))
  }

  errorLine(t, text) {
    return div().font_family(MONO).text_size(11).text_color(t.blocked).child(text)
  }

  tableCard(t) {
    const tab = (id, text) => button(t, `db-tab-${id}`, text, (cx) => this.setTab(cx, id), { on: !this.custom && this.tab === id })
    const right = h_flex().gap(6).items_center()
      .when(Boolean(this.table), (el) => el.child(tab('data', tr('Data'))).child(tab('structure', tr('Structure'))))
      .when(this.serverEdit && Boolean(this.table) && !this.custom && this.tab === 'data', (el) => el.child(button(t, 'db-row-new', `+ ${tr('Row')}`, (cx) => this.openRowForm(cx, 'insert'), { on: true })))
      .when(this.serverEdit && Boolean(this.table) && !this.custom && this.tab === 'structure', (el) => el.child(button(t, 'db-col-new', `+ ${tr('Column')}`, (cx) => this.startColAdd(cx), { on: true, disabled: !this.tstruct?.columns })))
      .child(iconButton(t, 'db-wrap', 'wrap', tr('Wrap cells'), (_e, cx) => this.toggleWrap(cx), { on: this.wrap, size: 24, glyph: 14 }))
      .child(iconButton(t, 'db-csv', 'save', tr('Save as CSV'), (_e, cx) => this.exportCsv(cx), { disabled: !this.shownSql() || Boolean(this.busy), size: 24, glyph: 14 }))
      .child(button(t, 'db-table-close', '✕', (cx) => { if (this.custom) this.custom = null; else { this.closeTable(); this.rememberFolder() } cx.notify() }))
    if (this.custom) return card(t, '03', `${this.db} · ${tr('Result')}`, right, v_flex().gap(8).child(inputBox(t, this.rowFilter)).child(this.resultView(t)))
    let body
    if (this.tab === 'structure') {
      const s = this.tstruct
      body = !s ? note(t, tr('Reading the structure…'))
        : s.error ? this.errorLine(t, s.error)
          : v_flex().gap(10)
            .child(this.gridBox(t, 'db-struct-cols', s.columns.cols, this.colEdit && !this.colEdit.orig ? [...s.columns.rows, s.columns.cols.map(() => '')] : s.columns.rows,
              { maxH: 320, wrap: this.wrap, actions: this.colEdit && this.serverEdit ? this.colActions(t) : null, onRow: !this.serverEdit ? null : (cx, ri) => this.startColEdit(cx, ri), edit: this.colEditView(t) }))
            .child(label(t, tr('Indexes')))
            .child(this.gridBox(t, 'db-struct-idx', s.indexes.cols, s.indexes.rows, { maxH: 200, wrap: this.wrap }))
    } else {
      const d = this.tdata
      const total = d?.total ?? 0
      const pages = Math.max(1, Math.ceil(total / pageSize()))
      const from = total ? this.page * pageSize() + 1 : 0
      const to = Math.min(total, (this.page + 1) * pageSize())
      body = v_flex().gap(8)
        .child(inputBox(t, this.rowFilter))
        .child(!d ? note(t, tr('Reading the rows…'))
          : d.error ? this.errorLine(t, d.error)
            : v_flex().gap(8)
              .child(d.cols.length ? grid(t, 'db-data', d.cols, d.rows, { onSort: (cx, c) => this.sortBy(cx, c), sort: this.sort, maxH: 420, fixedH: this.heights.data, wrap: this.wrap, actions: (this.editMode || this.inline) && this.serverEdit ? this.rowActions(t) : null, onRow: layoutOptions().db_row_click === false || !this.serverEdit ? null : (cx, ri, row) => this.startInline(cx, ri, row), edit: this.inlineEdit(t) }) : note(t, tr('No rows.')))
              .child(h_flex().gap(6).items_center()
                .child(button(t, 'db-prev', '‹', (cx) => this.goPage(cx, -1), { disabled: this.page === 0 }))
                .child(button(t, 'db-next', '›', (cx) => this.goPage(cx, 1), { disabled: this.page >= pages - 1 }))
                .child(mono(t, total ? `${from}–${to} ${tr('of')} ${total} · ${tr('page')} ${this.page + 1}/${pages}` : tr('No rows.'), 10.5))
                .child(div().flex_1())
                .when(Boolean(d.cols.length), (el) => el.child(this.resizeGrip(t, 'data', Math.min(420, d.rows.length * 22 + 2))))))
    }
    return card(t, '03', `${this.db}.${this.table}`, right, body)
  }

  /** The buttons at the start of each row: save / cancel / delete on the row being edited, edit / delete on the others while editing is on. */
  rowActions(t) {
    const small = { size: 20, glyph: 12 }
    return {
      w: 76,
      render: (ri, row) => {
        if (this.inline?.ri === ri) {
          return h_flex().gap(2).items_center()
            .child(iconButton(t, 'db-ri-ok', 'check', tr('Save'), (_e, cx) => this.saveInline(cx), { ...small, on: true }))
            .child(iconButton(t, 'db-ri-x', 'x', tr('Cancel'), (_e, cx) => this.cancelInline(cx), small))
            .child(iconButton(t, 'db-ri-del', 'trash', tr('Delete row'), (_e, cx) => this.deleteRow(cx, row), small))
        }
        if (!this.editMode) return div()
        return h_flex().gap(2).items_center()
          .child(iconButton(t, `db-re-${ri}`, 'edit', tr('Edit row'), (_e, cx) => this.startInline(cx, ri, row), small))
          .child(iconButton(t, `db-rd-${ri}`, 'trash', tr('Delete row'), (_e, cx) => this.deleteRow(cx, row), small))
      },
    }
  }

  /** The buttons at the start of each column row of the Structure tab. */
  colActions(t) {
    const small = { size: 20, glyph: 12 }
    return {
      w: 76,
      render: (ri, row) => {
        const e = this.colEdit
        if (e?.ri === ri) {
          return h_flex().gap(2).items_center()
            .child(iconButton(t, 'db-ce-ok', 'check', tr('Save'), (_ev, cx) => this.saveColEdit(cx), { ...small, on: true }))
            .child(iconButton(t, 'db-ce-x', 'x', tr('Cancel'), (_ev, cx) => { this.colEdit = null; cx.notify() }, small))
            .when(Boolean(e.orig), (el) => el.child(iconButton(t, 'db-ce-del', 'trash', tr('Drop column'), (_ev, cx) => this.dropColumn(cx, e.orig.name), small)))
        }
        return div()
      },
    }
  }

  /** The column being edited: Field, Type, Default and Comment are fields; Null is a switch. */
  colEditView(t) {
    const e = this.colEdit
    if (!e) return null
    return {
      ri: e.ri,
      cell: (c, _k, w) => {
        if (c === 'Null') return div().w(w).flex_none().px(3).child(button(t, 'db-ce-null', e.nullable ? 'YES' : 'NO', (cx) => { e.nullable = !e.nullable; cx.notify() }, { on: e.nullable }))
        return e.fields[c] ? inputCell(t, e.fields[c], { w }) : null
      },
    }
  }

  /** The row being edited in place: its cells become text fields. */
  inlineEdit(t) {
    const i = this.inline
    if (!i) return null
    return {
      ri: i.ri,
      cell: (c, k, w) => inputCell(t, i.fields.get(c), { w }),
    }
  }

  /** The SQL box's result: error, empty, or the rows (it takes the table card's place). */
  resultView(t) {
    const r = this.custom
    const q = this.rowFilter.value().trim()
    if (r.error) return v_flex().gap(6).child(mono(t, r.sql, 11)).child(this.errorLine(t, r.error))
    if (!r.cols.length) return v_flex().gap(6).child(mono(t, r.sql, 11)).child(note(t, tr('No rows.')))
    const rows = q ? r.rows.filter((row) => matches(row.join(' '), q)) : r.rows
    return v_flex().gap(6)
      .child(mono(t, `${rows.length}${q ? `/${r.rows.length}` : ''}${r.truncated ? '+' : ''} ${tr('rows')} · ${r.sql.replace(/\s+/g, ' ')}`, 10.5))
      .child(this.gridBox(t, 'db-result', r.cols, rows, { maxH: 420, wrap: this.wrap }))
      .when(r.truncated, (el) => el.child(note(t, tr('Showing the first {n} rows.', { n: SHOWN_ROWS }))))
  }

  sqlCard(t) {
    const right = h_flex().gap(6)
      .child(button(t, 'db-history', `${tr('History')} (${this.history.length})`, (cx) => { this.showHistory = !this.showHistory; cx.notify() }, { on: this.showHistory }))
      .child(button(t, 'db-run', this.busy === 'sql' ? tr('Running…') : tr('Run'), (cx) => this.runSql(cx), { on: true, disabled: this.busy === 'sql' }))
    return card(t, '04', this.editMode ? tr('SQL (editing)') : tr('SQL (read-only)'), right, v_flex().gap(10)
      .child(div().px(8).py(6).rounded(6).border_1().border_color(t.line2).bg(t.chrome)
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(this.sqlInput.state()).w_full().font_family(MONO).text_size(11.5).text_color(t.foreground)))
      .when(this.suggestions.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6)
        .children(this.suggestions.map((s, i) => button(t, `db-sug-${i}`, s, (cx) => this.applySuggestion(cx, s))))))
      .when(this.showHistory, (el) => {
        const items = this.history.filter((h) => matches(h, this.historyFilter.value()))
        return el.child(v_flex().gap(8)
          .child(inputBox(t, this.historyFilter))
          .child(scrollBox('db-history-list', v_flex().rounded(6).border_1().border_color(t.border)
            .children(items.length
              ? items.map((h) => div().id(`db-hist-${this.history.indexOf(h)}`).px(8).py(4).truncate().font_family(MONO).text_size(11).text_color(t.muted)
                .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => { this.sqlInput.set_value(h); this.showHistory = false; cx.notify() })
                .child(h.replace(/\s+/g, ' ')))
              : [div().p(8).child(note(t, this.history.length ? tr('No query matches.') : tr('No queries yet.')))]), { maxH: 180 })))
      }))
  }

  render(cx) {
    this.sqlInput.sync(cx)
    this.tableFilter.sync(cx)
    this.dbFilter.sync(cx)
    this.historyFilter.sync(cx)
    this.rowFilter.sync(cx)
    this.loginUser.sync(cx)
    this.loginPass.sync(cx)
    this.loginHost.sync(cx)
    if (this.loginPass.state() !== this.maskedState) { this.maskedState = this.loginPass.state(); this.maskedState.set_masked(true) }
    const t = palette()
    // A change of server is applied right after this render (changing state and notifying inside render is refused).
    if (!checking() && !this.syncQueued && (remote()?.host ?? null) !== this.server) {
      this.syncQueued = true
      cx.timer.after(0, (cx) => { this.syncQueued = false; this.syncRemote(cx) })
    }
    if (this.containers === null && !checking() && !this.busy) this.refresh(cx)
    const sel = shared(DB_SEL)
    if (sel && sel.at !== this.seenSel) { this.seenSel = sel.at; this.useContainer(cx, sel.container) }
    const mach = shared(DB_MACH)
    if (mach && mach.at !== this.seenMach) { this.seenMach = mach.at; this.useMachine(cx, mach.machine ?? null) }
    const body = []
    let header = null

    // Without databases to show there is no header, but the machine chip stays so one can go back to this computer.
    const machineBar = () => this.headCard(t)
    if (this.stopped && !this.server) {
      header = this.headCard(t)
      body.push(note(t, tr('{name} is stopped: start it (make up) to read its databases.', { name: this.stopped.name })))
    } else if (this.containers && !this.containers.length) {
      // Nothing to connect to: only a message, no machine bar.
      body.push(note(t, tr('No databases available.')))
    } else if (!this.dbs) {
      header = machineBar()
      if (this.server && (this.loginNeeded || this.loginOpen)) {
        if (this.msg) body.push(note(t, this.msg))
        body.push(this.serverLoginCard(t))
      } else {
        body.push(note(t, this.msg ?? tr('Reading the databases…')))
      }
    } else {
      const many = this.all.length > 1
      const info = this.all.find((c) => c.name === this.container)
      const where = worktreeName(info?.dir)
      header = this.headCard(t, { info, many, where }).gap(8)
      if (this.editMode) header = header.child(div().px(10).py(6).rounded(6).border_1().border_color(t.warn).font_family(MONO).text_size(11).text_color(t.warn).child(tr('Editing is on: changes are written to the database.')))
      if (this.prompt?.scope === 'top') body.push(this.promptCard(t))
      if (this.writeAsk) body.push(this.writeAskCard(t))
      if (this.server && this.loginOpen) body.push(this.serverLoginCard(t))

      const wide = (this.width ?? 0) >= WIDE_PX // side by side: both lists get the same fixed height
      const dq = this.dbFilter.value().trim()
      const dbs = this.dbs.filter((d) => matches(d.name, dq))
      const dbsCard = card(t, '01', tr('Databases'), h_flex().gap(8).items_center().child(mono(t, dq ? `${dbs.length}/${this.dbs.length}` : String(this.dbs.length), 11))
        .when(this.editMode, (el) => el.child(iconButton(t, 'db-new', 'plus', tr('New database'), (_e, cx) => this.newDatabase(cx), { size: 22, glyph: 13 }))), v_flex().gap(8)
        .child(inputBox(t, this.dbFilter))
        .child(scrollBox('db-dbs', v_flex().gap(2)
          .children(dbs.map((d) => (this.renameD?.name === d.name
            ? h_flex().id(`db-row-${d.name}`).h(34).px(8).gap(6).items_center().rounded(6).bg(t.hover)
              .child(div().flex_1().min_w(0).child(inputCell(t, this.renameD.field, { h: 26 })))
              .child(iconButton(t, 'db-drn-ok', 'check', tr('Save'), (_e, cx) => this.saveRenameDb(cx), { size: 22, glyph: 13, on: true }))
              .child(iconButton(t, 'db-drn-x', 'x', tr('Cancel'), (_e, cx) => { this.renameD = null; cx.notify() }, { size: 22, glyph: 13 }))
            : h_flex().id(`db-row-${d.name}`).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
              .when(this.db === d.name, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.pickDb(cx, d.name))
              .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11.5).text_color(this.db === d.name ? t.accent : t.foreground).child(d.name))
              .child(mono(t, `${d.tables} ${tr('tables')}`, 10.5))
              .child(div().w(64).flex_none().text_right().child(mono(t, `${d.mb} MB`, 10.5)))
              .when(this.serverEdit, (el) => el // only with Allow editing on
                .child(iconButton(t, `db-dr-${d.name}`, 'edit', tr('Rename database'), (_e, cx) => this.startRenameDb(cx, d.name), { size: 22, glyph: 13 }))
                .child(iconButton(t, `db-drop-${d.name}`, 'trash', tr('Drop database'), (_e, cx) => this.dropDatabase(cx, d.name), { size: 22, glyph: 13 }))))))
          .when(!this.dbs.length, (el) => el.child(note(t, tr('No databases.'))))
          .when(this.dbs.length > 0 && !dbs.length, (el) => el.child(note(t, tr('No database matches.')))), { maxH: this.heights['db-dbs'] ?? (wide ? 300 : 280), fixed: wide || this.heights['db-dbs'] !== undefined }))
        .child(h_flex().child(div().flex_1()).child(this.resizeGrip(t, 'db-dbs', wide ? 300 : 280))))

      if (!this.db) body.push(dbsCard)
      if (this.db) {
        const q = this.tableFilter.value().trim()
        const shown = (this.tables ?? []).filter((tb) => matches(tb.name, q))
        const tablesCard = card(t, '02', `${tr('Tables')} · ${this.db}`, h_flex().gap(8).items_center()
          .child(this.tables ? mono(t, q ? `${shown.length}/${this.tables.length}` : String(this.tables.length), 11) : div())
          .when(this.editMode, (el) => el.child(iconButton(t, 'db-new-table', 'plus', tr('New table'), (_e, cx) => this.newTable(cx), { size: 22, glyph: 13 }))),
          v_flex().gap(8)
            .child(inputBox(t, this.tableFilter))
            .child(scrollBox('db-tables', v_flex().gap(2)
              .children(shown.map((tb) => (this.renameT?.name === tb.name
                ? h_flex().id(`db-table-${tb.name}`).h(32).px(8).gap(6).items_center().rounded(6).bg(t.hover)
                  .child(div().flex_1().min_w(0).child(inputCell(t, this.renameT.field, { h: 24 })))
                  .child(iconButton(t, 'db-trn-ok', 'check', tr('Save'), (_e, cx) => this.saveRenameTable(cx), { size: 22, glyph: 13, on: true }))
                  .child(iconButton(t, 'db-trn-x', 'x', tr('Cancel'), (_e, cx) => { this.renameT = null; cx.notify() }, { size: 22, glyph: 13 }))
                : h_flex().id(`db-table-${tb.name}`).h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer()
                  .when(this.table === tb.name, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.pickTable(cx, tb.name))
                  .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11.5).text_color(this.table === tb.name ? t.accent : t.foreground).child(tb.name))
                  .child(mono(t, `~${tb.rows ?? 0} ${tr('rows')}`, 10.5))
                  .child(div().w(64).flex_none().text_right().child(mono(t, kb(tb.kb), 10.5)))
                  .when(this.serverEdit, (el) => el // only with Allow editing on
                    .child(iconButton(t, `db-tr-${tb.name}`, 'edit', tr('Rename table'), (_e, cx) => this.startRenameTable(cx, tb.name), { size: 22, glyph: 13 }))
                    .child(iconButton(t, `db-td-${tb.name}`, 'trash', tr('Drop table'), (_e, cx) => this.dropTable(cx, tb.name), { size: 22, glyph: 13 }))))))
              .when(!this.tables, (el) => el.child(note(t, tr('Reading the tables…'))))
              .when(Boolean(this.tables) && !shown.length, (el) => el.child(note(t, tr('No table matches.')))), { maxH: this.heights['db-tables'] ?? (wide ? 300 : 260), fixed: wide || this.heights['db-tables'] !== undefined }))
            .child(h_flex().child(div().flex_1()).child(this.resizeGrip(t, 'db-tables', wide ? 300 : 260))))
        if (wide) body.push(h_flex().gap(12).items_start().child(div().flex_1().min_w(0).child(dbsCard)).child(div().flex_1().min_w(0).child(tablesCard)))
        else body.push(dbsCard, tablesCard)
        if (this.prompt?.scope === 'rows') body.push(this.promptCard(t))
        if (this.table || this.custom) body.push(this.tableCard(t))
        if (this.form) body.push(this.formCard(t))
        if (this.prompt?.scope === 'sql') body.push(this.promptCard(t))
        body.push(this.sqlCard(t))
      }

      if (this.msg) body.push(note(t, this.msg))
    }
    return v_flex().id('deck-db').size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .on_window_mouse_move((e, cx) => {
        if (!this.dragH) return
        if (e.pressed_button !== 'left') { this.dragH = null; return }
        this.heights = { ...this.heights, [this.dragH.id]: Math.max(60, Math.min(2400, this.dragH.h + (e.position.y - this.dragH.y) / (settings().zoom ?? 1))) }
        cx.notify()
      })
      .on_window_mouse_up('left', () => { if (this.dragH) { this.dragH = null; save('db.heights', this.heights) } })
      .on_size_change((size, cx) => {
        const w = size.width / (settings().zoom ?? 1)
        if (Math.abs(w - (this.width ?? 0)) > 2) { this.width = w; cx.notify() }
      })
      .when(Boolean(header), (el) => el.child(header))
      .child(v_flex().id('db-scroll').flex_1().min_h(0).p(12).gap(12).overflow_y_scrollbar().children(body))
  }
}
