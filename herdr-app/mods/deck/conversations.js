// Card «Conversations»: the Claude Code sessions saved for this agent's folder
// (~/.claude/projects/<folder>/<id>.jsonl), with their title, size and age, and a delete button.
// Delete asks twice (the button turns red «Confirm?» for 4 s). The running session can't be deleted.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { exec, checking } from 'herdr'
import { MONO, mono, note, tr } from './ui.js'
import { ago } from './lib/format.js'
import { sessionIdFromPath } from './lib/usage.js'

// Prints one line per session: id \t size \t mtime \t title (custom title, else AI title, else first prompt).
const LIST_SH = `cd "$1" 2>/dev/null || exit 0
for f in *.jsonl; do
  [ -f "$f" ] || continue
  t=$(grep -ao '"type":"custom-title","customTitle":"[^"]*' "$f" | tail -1 | cut -d'"' -f8)
  [ -n "$t" ] || t=$(grep -ao '"type":"ai-title","aiTitle":"[^"]*' "$f" | tail -1 | cut -d'"' -f8)
  [ -n "$t" ] || t=$(grep -am1 -o '"role":"user","content":"[^"]\\{1,90\\}' "$f" | cut -d'"' -f8)
  set -- "$1" $(stat -c '%s %Y' "$f")
  printf '%s\\t%s\\t%s\\t%s\\n' "\${f%.jsonl}" "$2" "$3" "$t"
done`

// Removes one session: its log and its folder (subagents, tool results). Only UUID ids.
const DELETE_SH = `case "$2" in *[!0-9a-f-]*|'') echo "bad id" >&2; exit 2;; esac
rm -f -- "$1/$2.jsonl" && rm -rf -- "$1/$2"`

const fmtSize = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`)

export class ConversationsCard {
  constructor() {
    this.dir = null // project folder listed
    this.list = null // [{ id, size, mtime, title }] or 'loading' or { error }
    this.armed = null // { id, until } waiting for the second click
    this.busy = null // id being deleted
  }

  load(dir, machine, cx) {
    this.dir = dir
    this.list = 'loading'
    cx.spawn(async (cx) => {
      const r = await exec('sh', ['-c', LIST_SH, 'deck', dir], { on: machine, timeout: 20_000 }).catch((e) => ({ code: 1, stderr: String(e) }))
      this.list = r.code !== 0
        ? { error: (r.stderr || '').trim() || tr("Can't list the conversations") }
        : r.stdout.split('\n').filter(Boolean).map((l) => {
          const [id, size, mtime, ...rest] = l.split('\t')
          return { id, size: Number(size), mtime: Number(mtime) * 1000, title: rest.join('\t').trim() }
        }).sort((x, y) => y.mtime - x.mtime)
      cx.notify()
    })
  }

  remove(c, machine, cx) {
    const now = Date.now()
    if (this.armed?.id !== c.id || this.armed.until < now) {
      this.armed = { id: c.id, until: now + 4000 }
      cx.notify()
      return
    }
    this.armed = null
    this.busy = c.id
    cx.notify()
    cx.spawn(async (cx) => {
      const r = await exec('sh', ['-c', DELETE_SH, 'deck', this.dir, c.id], { on: machine, timeout: 20_000 }).catch((e) => ({ code: 1, stderr: String(e) }))
      this.busy = null
      if (r.code === 0 && Array.isArray(this.list)) this.list = this.list.filter((x) => x.id !== c.id)
      else this.list = { error: (r.stderr || '').trim() || tr('Delete failed') }
      cx.notify()
    })
  }

  render(t, n, a, entry, now, cx) {
    const file = entry?.file
    if (a.kind !== 'claude' || !file) return null
    const dir = file.slice(0, file.lastIndexOf('/'))
    const current = sessionIdFromPath(file)
    if (dir !== this.dir && !checking()) this.load(dir, a.machine, cx)
    const list = Array.isArray(this.list) ? this.list : []
    const total = list.reduce((s, c) => s + c.size, 0)
    const refresh = div().id('conv-refresh').px(6).rounded(5).font_family(MONO).text_size(11).text_color(t.muted)
      .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(tr('Reload the list'))
      .on_click((_e, cx) => this.load(dir, a.machine, cx)).child('↻')
    const right = h_flex().gap(8).items_center()
      .when(list.length > 0, (el) => el.child(mono(t, `${list.length} · ${fmtSize(total)}`, 11)))
      .child(refresh)
    const row = (c) => {
      const isCurrent = c.id === current
      const armed = this.armed?.id === c.id && this.armed.until > now
      const busy = this.busy === c.id
      return h_flex().id(`conv-${c.id}`).gap(8).py(6).items_center().border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(12.5).text_color(isCurrent ? t.accent : t.foreground)
            .tooltip(`${c.title || c.id}\n${c.id}`).child(c.title || tr('(untitled)')))
          .child(mono(t, [isCurrent ? tr('this conversation') : null, ago(c.mtime, now), fmtSize(c.size), c.id.slice(0, 8)].filter(Boolean).join(' · '), 10.5)))
        .when(!isCurrent, (el) => el.child(h_flex().id(`conv-del-${c.id}`).h(24).px(8).flex_none().items_center().rounded(6).border_1()
          .border_color(armed ? t.blocked : t.line2).bg(armed ? t.blocked + '30' : '#00000000')
          .font_family(MONO).text_size(10.5).text_color(armed ? t.blocked : t.muted)
          .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
          .tooltip(armed ? tr('Click again to delete it for good') : tr('Delete this conversation'))
          .on_click((_e, cx) => { if (!busy) this.remove(c, a.machine, cx) })
          .child(busy ? tr('Deleting…') : armed ? tr('Confirm?') : tr('Delete'))))
    }
    const body = this.list === 'loading' || this.list === null
      ? note(t, tr('Reading the conversations…'))
      : this.list.error
        ? note(t, this.list.error)
        : !list.length
          ? note(t, tr('No saved conversations for this folder.'))
          : v_flex().id('conv-list').max_h(320).overflow_y_scrollbar().children(list.map(row))
    return { n, title: tr('Conversations'), right, body }
  }
}
