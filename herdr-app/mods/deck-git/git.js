// The Git page: the repository of the focused terminal's folder. Changes grouped Fork-style
// (staged, unstaged, untracked) with their diffs; history as a lane graph with commit details.
import { div, uniform_list, PathBuilder } from 'gpui-kit'
import { h_flex, v_flex, Input, Scrollbar } from 'gpui-base'
import { exec, readTextFile, watchFolder, openOverlay, shared, settings, home, notify, window as win, checking, layoutOptions } from 'herdr'
import { palette, MONO, icon, iconButton, label, mono, emptyBox, machineTag, load, save, tr, Field } from './ui.js'
import { here, hasFiles, shownRemote } from './nav.js'
import { diffRows, diffView } from './diffview.js'
import { parseDiff } from './lib/diff.js'
import { logArgs, parseStatusZ, parseNumstatZ, parseLog, groupChanges, parseRefs, checkoutArgs } from './lib/gitparse.js'
import { layoutGraph, WIP } from './lib/graph.js'
import { treeRows } from './lib/tree.js'
import { ago, basename, parentDir, joinPath, tildify } from './lib/format.js'

const DARK_LANES = ['#c8f25a', '#5ab0ff', '#f2a65a', '#c792ea', '#4fd1c5', '#ff7b72', '#e9d35b', '#7fd6e8']
const LIGHT_LANES = ['#4d7c0f', '#1d6fd8', '#c96a14', '#8238b8', '#0d8a7e', '#cf2d2a', '#a37b00', '#0e7490']
const H = 26
const W = 12
const X0 = 10
/** Commits History loads: Settings › Git (a valid choice, else 500). */
const logLimit = () => {
  const n = Number(layoutOptions().git_log_limit)
  return [100, 200, 500, 1000].includes(n) ? n : 500
}
const READ = ['--no-optional-locks', '-c', 'core.quotepath=false']
// History filters, picked from the filter menu (a popup, so they travel through shared).
const LOG_OPTS = 'deck.git.log'
// Compare view: the branch the current one is compared with (picked from a popup menu, so shared).
const CMP_BASE = 'deck.git.cmpBase'
// The menu hands it over as { branch, at } (it spreads the value into an object and stamps `at`).
const cmpBase = () => {
  const v = shared(CMP_BASE)
  return typeof v?.branch === 'string' && v.branch ? v.branch : 'master'
}

// The compare tree is built once per comparison (sorting thousands of paths is too slow for a frame);
// a frame only walks the open folders. Same rows and keys as lib/tree.js (single-child chains joined).
function cmpTree(files) {
  const root = { dirs: new Map(), files: [] }
  for (const f of files) {
    const parts = f.path.split('/')
    let node = root
    for (let i = 0; i < parts.length - 1; i++) {
      let next = node.dirs.get(parts[i])
      if (!next) node.dirs.set(parts[i], (next = { dirs: new Map(), files: [] }))
      node = next
    }
    node.files.push(f)
  }
  const keys = []
  const seal = (node, prefix) => {
    let count = node.files.length
    // left: something of this folder exists in the current branch (not only deletions); right: in the base.
    let left = node.files.some((f) => f.st !== 'D')
    let right = node.files.some((f) => f.st !== 'A')
    const dirs = []
    for (const name of [...node.dirs.keys()].sort()) {
      let child = node.dirs.get(name)
      let label = name
      let path = prefix ? `${prefix}/${name}` : name
      while (child.files.length === 0 && child.dirs.size === 1) {
        const [next, inner] = child.dirs.entries().next().value
        label += `/${next}`
        path += `/${next}`
        child = inner
      }
      const key = `compare:${path}`
      keys.push(key)
      const sealed = seal(child, path)
      count += sealed.count
      left = left || sealed.left
      right = right || sealed.right
      dirs.push({ key, label, node: sealed })
    }
    return { dirs, files: node.files.sort((a, b) => (a.path < b.path ? -1 : 1)), count, left, right }
  }
  return { root: seal(root, ''), keys }
}

function cmpRows(tree, folded) {
  const out = []
  const walk = (node, depth) => {
    for (const d of node.dirs) {
      const open = !folded.has(d.key)
      out.push({ dir: true, key: d.key, label: d.label, depth, count: d.node.count, open, left: d.node.left, right: d.node.right })
      if (open) walk(d.node, depth + 1)
    }
    for (const f of node.files) out.push({ file: f, depth })
  }
  walk(tree.root, 0)
  return out
}
const logOpts = () => {
  const o = shared(LOG_OPTS) ?? {}
  return { firstParent: Boolean(o.firstParent), branch: o.branch ?? true } // active branch only unless turned off in the menu
}


// ---- graph cell

const x = (j) => X0 + j * W
function curve(b, x1, y1, x2, y2) {
  b.move_to(x1, y1)
  if (x1 === x2) b.line_to(x2, y2)
  else b.cubic_bezier_to(x2, y2, x1, (y1 + y2) / 2, x2, (y1 + y2) / 2)
  return b
}
function circle(b, cx, cy, r) {
  return b.move_to(cx + r, cy).arc_to(r, r, 0, false, true, cx - r, cy).arc_to(r, r, 0, false, true, cx + r, cy).close()
}
const layer = (path, color) => window.paint_path(path, color).absolute().top(0).left(0).size_full()

// Built paths are immutable GPUI geometry: cache them per row so scrolling the
// virtual list doesn't rebuild every curve on every frame.
let cellCache = { key: null, map: new Map() }

function graphCell(t, r, width, isHead) {
  const key = `${t.light}|${t.accent}|${t.chrome}|${t.dim}`
  if (cellCache.key !== key) cellCache = { key, map: new Map() }
  const id = `${r.c.hash}|${isHead}|${r.col}|${r.before.join(',')}|${r.beforeColors.join(',')}|${r.parentCols.join(',')}|${r.afterColors.join(',')}|${r.color}`
  let specs = cellCache.map.get(id)
  if (!specs) {
    specs = graphSpecs(t, r, isHead)
    if (cellCache.map.size > 4000) cellCache.map.clear()
    cellCache.map.set(id, specs)
  }
  return div().w(width).h(H).flex_none().relative().children(specs.map(([path, color]) => layer(path, color)))
}

function graphSpecs(t, r, isHead) {
  const lanes = t.light ? LIGHT_LANES : DARK_LANES
  const lane = (i) => (i === WIP ? t.dim : i % lanes.length === 0 ? t.accent : lanes[i % lanes.length])
  const yc = H / 2
  const node = x(r.col)
  const layers = []
  r.before.forEach((h, j) => {
    if (!h) return
    const b = PathBuilder.stroke(1.6)
    if (r.beforeColors[j] === WIP) b.dash_array([3, 3])
    layers.push([(h === r.c.hash ? curve(b, x(j), 0, node, yc) : curve(b, x(j), 0, x(j), H)).build(), lane(r.beforeColors[j])])
  })
  r.parentCols.forEach((k, i) => layers.push([curve(PathBuilder.stroke(1.6), node, yc, x(k), H).build(), lane(i === 0 ? r.color : r.afterColors[k])]))
  if (isHead) layers.push([circle(PathBuilder.stroke(1.4), node, yc, 7).build(), t.accent])
  if (r.c.parents.length > 1) {
    layers.push([circle(PathBuilder.fill(), node, yc, 3.6).build(), t.chrome])
    layers.push([circle(PathBuilder.stroke(1.8), node, yc, 3.6).build(), lane(r.color)])
  } else layers.push([circle(PathBuilder.fill(), node, yc, 4).build(), lane(r.color)])
  return layers
}

function wipCell(t, width) {
  return div().w(width).h(H).flex_none().relative()
    .child(layer(PathBuilder.stroke(1.6).dash_array([3, 3]).move_to(x(0), H / 2).line_to(x(0), H).build(), t.dim))
    .child(layer(circle(PathBuilder.fill(), x(0), H / 2, 4).build(), t.chrome))
    .child(layer(circle(PathBuilder.stroke(1.4).dash_array([2, 2]), x(0), H / 2, 4).build(), t.muted))
}

function refBadges(t, refs) {
  const tone = { head: [t.accent_foreground, t.accent, t.accent], branch: [t.accent, t.accent + '24', t.accent + '5a'], remote: [t.done, t.done + '14', t.done + '5a'], tag: [t.warn, t.warn + '14', t.warn + '5a'], stash: [t.muted, '#00000000', t.line2] }
  return parseRefs(refs).map((r) => {
    const [fg, bg, line] = tone[r.kind] ?? tone.branch
    return h_flex().h(18).px(6).mr(5).flex_none().items_center().rounded(4).border_1().border_color(line).bg(bg)
      .font_family(MONO).text_size(10.5).font_medium().text_color(fg)
      .child(`${r.kind === 'tag' ? '◆ ' : r.kind === 'head' ? '● ' : ''}${r.name}`)
  })
}

const ST_COLOR = (t, st) => ({ M: t.warn, A: t.add, D: t.del, R: t.done, C: t.done, U: t.del, '?': t.add }[st] ?? t.muted)

function statBar(t, add, del) {
  if (add === null || add === undefined || del === null) return mono(t, tr('bin'), 11)
  const total = add + del
  const a = total ? Math.round((add / total) * 5) : 0
  return h_flex().gap(6).flex_none().items_center().font_family(MONO).text_size(11)
    .when(add > 0, (el) => el.child(div().text_color(t.add).child(`+${add}`)))
    .when(del > 0, (el) => el.child(div().text_color(t.del).child(`−${del}`)))
    .child(h_flex().gap(1).children([0, 1, 2, 3, 4].map((i) => div().size(6).rounded(1).bg(!total ? t.line2 : i < a ? t.add : t.del))))
}

const COMMIT_FILES = 300 // files listed per commit

export class Git {
  constructor(cx) {
    this.view = load('git.view', 'changes')
    this.split = load('git.split', false)
    this.wrap = load('git.wrap', false)
    this.tree = load('git.tree', false) // the file lists as a folder tree instead of a flat list
    this.folded = new Set() // the folders the person closed in the tree (keys from lib/tree.js)
    this.bottomH = load('git.bottomH', 380)
    this.headH = load('git.headH', 260)
    this.info = null
    this.commits = []
    this.sel = null // { path, mode: staged | unstaged | untracked | commit, sha }
    this.commit = null // selected commit hash
    this.detail = null
    this.rows = []
    this.q = ''
    this.cmp = null // compare view: { key, base, files, ahead, behind, branches, error }
    this.filterInput = new Field('Filter commits').on('change', (_e, cx) => { this.q = this.filterInput.value(); cx.notify() })
    if (checking()) return
    cx.timer.every(10_000, (cx) => {
      if (win()?.visible !== false && (this.on || !this.watch)) this.reload(cx)
    })
  }

  close() {
    this.watch?.cancel()
    this.filterInput.release()
  }

  sync(cx) {
    // The folder Files has open in the active space (when the person moved it), else the focused
    // terminal's folder: Git shows the repository of whatever Files is browsing.
    const h = here()
    const cwd = (h.space && shared('deck.files.roots')?.[h.space]) || h.cwd
    const key = JSON.stringify([h.on, cwd])
    if (key === this.key) return
    this.key = key
    this.on = h.on
    this.cwd = cwd
    this.info = null
    this.commits = []
    this.sel = null
    this.commit = null
    this.detail = null
    this.rows = []
    this.error = null
    this.cmp = null
    this.watch?.cancel()
    this.watch = null
    this.watchKey = null
    this.reload(cx)
  }

  git(args, cwd) {
    return exec('git', [...READ, ...args], { cwd: cwd ?? this.info?.root ?? this.cwd, on: this.on })
  }

  reload(cx) {
    // One load per folder at a time; a load for a folder left behind doesn't hold up the new one.
    if (!this.cwd || this.loading === this.key) return
    const key = this.key
    const opts = logOpts()
    this.loading = key
    this.logKey = JSON.stringify(opts)
    cx.spawn(async (cx) => {
      try {
        // Rejects when the machine can't be reached: that is not "no repository" (see catch).
        const top = await this.git(['rev-parse', '--show-toplevel'], this.cwd)
        if (this.key !== key) return
        this.error = null
        if (top.code !== 0) {
          this.info = { repo: false }
          return
        }
        const root = top.stdout.trim()
        const run = (args) => exec('git', [...READ, ...args], { cwd: root, on: this.on })
        const [st, staged, unstaged, branch, up, ab, head, log] = await Promise.all([
          run(['status', '--porcelain=v1', '-z', '--untracked-files=all']),
          run(['diff', '--cached', '--numstat', '-z', '-M']),
          run(['diff', '--numstat', '-z']),
          run(['rev-parse', '--abbrev-ref', 'HEAD']),
          run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
          run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']),
          run(['rev-parse', 'HEAD']),
          run(logArgs(opts, logLimit())),
        ])
        if (this.key !== key) return
        const files = st.code === 0 ? parseStatusZ(st.stdout) : []
        const [ahead, behind] = ab.code === 0 ? ab.stdout.trim().split(/\s+/).map(Number) : [0, 0]
        this.info = {
          repo: true, root, files,
          groups: groupChanges(files, parseNumstatZ(staged.stdout), parseNumstatZ(unstaged.stdout)),
          branch: branch.stdout.trim() || 'HEAD',
          upstream: up.code === 0 ? up.stdout.trim() : null, ahead, behind,
        }
        this.head = head.code === 0 ? head.stdout.trim() : null
        this.commits = log.code === 0 ? parseLog(log.stdout) : []
        this.firstParent = opts.firstParent
        this.startWatch(cx, root)
        // A diff on show follows the file as it changes.
        if (this.sel && this.sel.mode !== 'commit') this.loadDiff(cx, this.sel, true)
      } catch (e) {
        if (this.key === key) this.error = String(e?.message ?? e)
      } finally {
        if (this.loading === key) this.loading = null
        cx.notify()
      }
    })
  }

  startWatch(cx, root) {
    const key = this.key
    if (this.on || (this.watchKey === key && this.watchRoot === root)) return
    this.watch?.cancel()
    this.watchKey = key
    this.watchRoot = root
    cx.spawn(async (cx) => {
      const mine = () => this.watchKey === key && this.watchRoot === root
      try {
        while (mine()) {
          const w = (this.watch = watchFolder(root))
          const paths = await w
          if (!paths.length || !mine()) continue
          await cx.sleep(800)
          this.reload(cx)
        }
      } catch {
        // Cancelled or unwatchable: the 10 s refresh takes over.
      }
      if (mine()) this.watch = null
    })
  }

  pick(cx, sel) {
    this.sel = sel
    this.rows = []
    this.diffNote = null
    this.loadDiff(cx, sel)
    cx.notify()
  }

  loadDiff(cx, sel, quiet = false) {
    const key = this.key
    const root = this.info.root
    cx.spawn(async (cx) => {
      let text = ''
      try {
        if (sel.mode === 'untracked') {
          const body = await readTextFile(joinPath(root, sel.path), { on: this.on })
          if (body === null) text = ''
          else if (body.includes('\0')) this.diffNote = tr('Binary file')
          else {
            const lines = body.replace(/\n$/, '').split('\n').slice(0, 5000)
            text = `--- /dev/null\n+++ b/${sel.path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}`
          }
        } else {
          const args = sel.mode === 'staged' ? ['diff', '--cached', '-M', '--no-color', '--no-ext-diff', '--', sel.path]
            : sel.mode === 'unstaged' ? ['diff', '--no-color', '--no-ext-diff', '--', sel.path]
              : sel.mode === 'compare' ? ['diff', '-M', '--no-color', '--no-ext-diff', `${sel.base}...HEAD`, '--', ...(sel.orig ? [sel.orig] : []), sel.path]
              : ['show', '--format=', '-M', '--first-parent', '--no-color', '--no-ext-diff', sel.sha, '--', sel.path]
          const r = await exec('git', [...READ, ...args], { cwd: root, on: this.on })
          text = r.stdout
          if (r.code !== 0) this.diffNote = r.stderr.trim()
        }
      } catch (e) {
        this.diffNote = String(e?.message ?? e)
      }
      if (this.key !== key || this.sel !== sel) return
      this.files = parseDiff(text)
      this.rows = diffRows(this.files, this.split)
      if (!this.rows.length && !this.diffNote && !quiet) this.diffNote = tr('No text changes')
      cx.notify()
    })
  }

  pickCommit(cx, hash) {
    this.commit = hash
    this.sel = null
    this.detail = null
    const key = this.key
    cx.spawn(async (cx) => {
      const [meta, num, names] = await Promise.all([
        this.git(['show', '-s', '--decorate=full', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%B', hash]),
        this.git(['diff-tree', '--no-commit-id', '-r', '--root', '-M', '-m', '--first-parent', '--numstat', '-z', hash]),
        this.git(['diff-tree', '--no-commit-id', '-r', '--root', '-M', '-m', '--first-parent', '--name-status', '-z', hash]),
      ]).catch(() => [null, null, null])
      if (this.key !== key || this.commit !== hash || meta?.code !== 0) return
      const [h, parents, author, email, at, refs, message] = meta.stdout.split('\x1f')
      const status = new Map()
      const tok = names.stdout.split('\0').filter((x, i, a) => x || i < a.length - 1)
      for (let i = 0; i < tok.length; i++) {
        const st = tok[i]
        if (!st) continue
        if (st[0] === 'R' || st[0] === 'C') { status.set(tok[i + 2], st[0]); i += 2 } else { status.set(tok[i + 1], st[0]); i++ }
      }
      // A shallow clone's first commit lists the whole tree (vendor included): drawing thousands of rows
      // takes longer than herdr allows a render, so only the first COMMIT_FILES are listed.
      const files = parseNumstatZ(num.stdout).map((f) => ({ ...f, st: status.get(f.path) ?? 'M' }))
      this.detail = {
        total: files.length,
        add: files.reduce((n, f) => n + (f.add ?? 0), 0),
        del: files.reduce((n, f) => n + (f.del ?? 0), 0),
        hash: h, parents: parents ? parents.split(' ') : [], author, email, time: Number(at) * 1000,
        refs: refs ? refs.split(', ').filter(Boolean) : [], message: (message ?? '').trim(),
        files: files.slice(0, COMMIT_FILES),
      }
      cx.notify()
    })
    cx.notify()
  }

  /** Loads what the current branch changed since it left `base` (git diff base...HEAD). */
  loadCompare(cx) {
    const base = cmpBase()
    const key = JSON.stringify([this.key, this.info.root, this.head, base])
    if (this.cmp?.key === key) return
    this.cmp = { key, base, files: null }
    const root = this.info.root
    cx.spawn(async (cx) => {
      const run = (args) => exec('git', [...READ, '-c', 'diff.renameLimit=20000', ...args], { cwd: root, on: this.on })
      const range = `${base}...HEAD`
      const [num, names, counts, heads] = await Promise.all([
        run(['diff', '--numstat', '-z', '-M', range]),
        run(['diff', '--name-status', '-z', '-M', range]),
        run(['rev-list', '--left-right', '--count', range]),
        run(['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', 'refs/heads']),
      ]).catch((e) => [{ code: 1, stderr: String(e) }, {}, {}, {}])
      if (this.cmp?.key !== key) return
      // The main branch (master or main) first, as the first candidate; then the rest, newest commit first.
      const MAIN = ['master', 'main']
      const branches = (heads.code === 0 ? heads.stdout.split('\n').filter(Boolean) : [])
        .sort((a, b) => (MAIN.includes(a) ? MAIN.indexOf(a) : 99) - (MAIN.includes(b) ? MAIN.indexOf(b) : 99))
      if (num.code !== 0) {
        this.cmp = { key, base, files: [], branches, error: (num.stderr || '').trim().split('\n').pop() || tr('Compare failed') }
        return cx.notify()
      }
      const status = new Map()
      const tok = (names.stdout ?? '').split('\0')
      for (let i = 0; i < tok.length; i++) {
        const st = tok[i]
        if (!st) continue
        if (st[0] === 'R' || st[0] === 'C') { status.set(tok[i + 2], st[0]); i += 2 } else { status.set(tok[i + 1], st[0]); i++ }
      }
      const [behind, ahead] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0]
      const files = parseNumstatZ(num.stdout).map((f) => ({ ...f, st: status.get(f.path) ?? 'M' }))
      const tree = cmpTree(files)
      // Every comparison opens with all its folders expanded; ⊟ closes them all.
      for (const k of tree.keys) this.folded.delete(k)
      this.cmp = { key, base, files, ahead, behind, branches, tree }
      cx.notify()
    })
  }

  /** The branches to compare with, most recently used first; the current branch is always offered. */
  baseMenu() {
    const base = cmpBase()
    const list = (this.cmp?.branches ?? []).slice(0, 14)
    if (this.info.branch && !list.includes(this.info.branch)) list.push(this.info.branch)
    this.openMenu([
      { header: tr('Compare {branch} with', { branch: this.info.branch }) },
      ...list.map((b) => ({ label: b, check: b === base, do: { shared: CMP_BASE, value: { branch: b } } })),
    ], 280)
  }

  compare(t, cx) {
    this.loadCompare(cx)
    const c = this.cmp
    // Two lines, so a narrow panel shows everything: the branches compared, then the counts.
    // Laid on the same grid as the columns: this branch over the left one, the base picker at the right end of the right one.
    let fold = null // the expand/collapse-all button, once the tree is known
    const mkHead = () => v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(30).flex_none().pr(12).items_center()
        .child(h_flex().flex_1().min_w(0).pl(10).pr(8).gap(8).items_center().font_family(MONO).text_size(11.5)
          .child(div().min_w(0).truncate().text_color(t.fg2).child(this.info.branch)))
        // «vs» centred on the line between the columns.
        .child(div().w(1).h_full().flex_none().relative()
          .child(h_flex().absolute().top_0().bottom_0().left(-12).w(25).items_center().justify_center().font_family(MONO).text_size(11.5).text_color(t.dim).child(tr('vs'))))
        .child(h_flex().flex_1().min_w(0).pl(10).pr(8).items_center().font_family(MONO).text_size(11.5)
          .child(div().flex_1())
          .child(h_flex().id('g-cmp-base').h(22).px(8).gap(5).items_center().rounded(6).border_1().border_color(t.line2).bg(t.raised).cursor_pointer()
        .hover((st) => st.bg(t.hover)).tooltip(tr('Pick the branch to compare with'))
        .on_click(() => this.baseMenu())
        .child(icon('branch', 12).text_color(t.accent)).child(div().max_w(180).truncate().text_color(t.fg2).child(c?.base ?? cmpBase())).child(div().text_color(t.dim).child('▾'))))
        .child(h_flex().w(44).flex_none().pr(4).justify_end().when(Boolean(fold), (el) => el.child(fold))))
    if (!c?.files) return v_flex().size_full().child(mkHead()).child(div().p(20).child(mono(t, tr('Comparing…'), 12)))
    if (c.error) return v_flex().size_full().child(mkHead()).child(div().p(20).child(mono(t, c.error, 12)))
    // Building the tree of thousands of files costs ~20 ms: rebuilt only when files, filter, view or folds change.
    const q = this.q.trim().toLowerCase()
    if (this.cmpQ?.files !== c.files || this.cmpQ.q !== q) {
      // The filter builds its own (smaller) tree once per text typed.
      const list = q ? c.files.filter((f) => f.path.toLowerCase().includes(q)) : c.files
      this.cmpQ = {
        files: c.files, q, list, tree: q ? cmpTree(list) : c.tree,
        add: list.reduce((n, f) => n + (f.add ?? 0), 0),
        del: list.reduce((n, f) => n + (f.del ?? 0), 0),
      }
    }
    const sig = `${this.tree}|${this.foldRev ?? 0}|${this.folded.size}`
    if (this.cmpView?.from !== this.cmpQ || this.cmpView.sig !== sig) {
      const { list, tree, add, del } = this.cmpQ
      this.cmpView = {
        from: this.cmpQ, sig, list, add, del,
        keys: this.tree ? tree.keys : [],
        rows: this.tree ? cmpRows(tree, this.folded) : list.map((f) => ({ file: f })),
      }
    }
    const { list: files, add, del, keys, rows } = this.cmpView
    const allShut = keys.length > 0 && keys.every((k) => this.folded.has(k))
    if (keys.length > 0) fold = div().id('g-cmp-fold').px(4).text_color(t.accent).cursor_pointer().hover((st) => st.bg(t.hover))
        .tooltip(allShut ? tr('Expand all') : tr('Collapse all'))
        .on_click((_e, cx) => { if (allShut) for (const k of keys) this.folded.delete(k); else for (const k of keys) this.folded.add(k); this.foldRev = (this.foldRev ?? 0) + 1; cx.notify() })
        .child(allShut ? '⊞' : '⊟')
    if (!files.length) return v_flex().size_full().child(mkHead()).child(div().p(20).child(mono(t, q ? tr('No file matches.') : tr('No differences with {base}.', { base: c.base }), 12)))
    // Thousands of files: a virtual list, which takes the clicks (its rows can't register handlers).
    const keyOf = (r) => (r.dir ? `d:${r.key}` : `f:${r.file.path}`)
    const titles = h_flex().relative().h(26).flex_none().pr(12).border_b(1).border_color(t.border).font_family(MONO).text_size(11).text_color(t.muted)
      // Each side carries its own number: the lines it adds (green) or takes away (red).
      .child(h_flex().flex_1().min_w(0).pl(10).pr(8).gap(6).items_center().child(icon('branch', 11).flex_none().text_color(t.accent)).child(div().min_w(0).truncate().child(this.info.branch))
        .child(div().flex_1()).child(div().flex_none().text_color(t.add).child(`+${add}`)))
      .child(div().w(1).h_full().bg(t.border))
      .child(h_flex().flex_1().min_w(0).pl(10).pr(8).gap(6).items_center().child(icon('branch', 11).flex_none().text_color(t.accent)).child(div().min_w(0).truncate().child(c.base))
        )
      .child(div().w(44).flex_none())
      // master's total on the right edge, over the counts column (12px scrollbar gutter + 8px padding).
      .child(div().absolute().right(20).top_0().bottom_0().flex().items_center().text_color(t.del).child(`−${del}`))
    return v_flex().size_full().min_h(0).child(mkHead()).child(titles)
      .child(v_flex().flex_1().min_h(0).relative()
        .child(uniform_list('g-cmp', rows.length, (i) => keyOf(rows[i]), (range) => rows.slice(range.start, range.end)
          .map((r) => this.compareRow(t, r, this.tree)))
          .flex_1().min_h(0).w_full().pr(12)
          .on_item_click((k, cx) => {
            if (k.startsWith('d:')) {
              const key = k.slice(2)
              if (this.folded.has(key)) this.folded.delete(key); else this.folded.add(key)
              this.foldRev = (this.foldRev ?? 0) + 1
              return cx.notify()
            }
            const f = c.files.find((x) => x.path === k.slice(2))
            if (f) this.pick(cx, { path: f.path, orig: f.orig, mode: 'compare', base: c.base })
          })
          .on_item_secondary_click((k) => { if (k.startsWith('f:')) this.menuFor(k.slice(2)) }))
        .child(Scrollbar.vertical('g-cmp').absolute().inset_0()))
  }

  /** One aligned row of the side-by-side compare: current branch on the left, base on the right. */
  compareRow(t, r, tree) {
    const pad = (depth) => (tree ? 10 + depth * 14 : 10)
    const empty = () => div().flex_1().min_w(0).h_full().bg(t.line2 + '22')
    const half = (el) => el.flex_1().min_w(0).h_full().items_center().gap(6)
    if (r.dir) {
      const side = (here) => !here ? empty()
        : half(h_flex()).pl(pad(r.depth)).pr(8)
          .child(div().w(12).flex_none().text_center().text_size(10).text_color(t.dim).child(r.open ? '▾' : '▸'))
          .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(12).text_color(t.muted).child(r.label))
      return h_flex().id(`gcmp-${r.key}`).h(26).flex_none().cursor_pointer().hover((s) => s.bg(t.hover))
        .child(side(r.left))
        .child(div().w(1).h_full().flex_none().bg(t.border))
        .child(side(r.right))
        .child(div().w(44).flex_none().pr(8).text_right().font_family(MONO).text_size(11).text_color(t.dim).child(String(r.count)))
    }
    const f = r.file
    const on = this.sel?.mode === 'compare' && this.sel.path === f.path
    const name = (path) => (tree ? basename(path) : path)
    const color = f.st === 'A' ? t.add : f.st === 'D' ? t.del : f.st === 'R' ? t.accent : t.warn
    const left = f.st === 'D' ? empty()
      : half(h_flex()).pl(pad(r.depth) + 12).pr(8)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(color).child(name(f.path)))
        .when(f.add > 0, (el) => el.child(div().flex_none().font_family(MONO).text_size(11).text_color(t.add).child(`+${f.add}`)))
    const right = f.st === 'A' ? empty()
      : half(h_flex()).pl(pad(r.depth) + 12).pr(8)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(color).child(name(f.orig ?? f.path)))
        .when(f.del > 0, (el) => el.child(div().flex_none().font_family(MONO).text_size(11).text_color(t.del).child(`−${f.del}`)))
    return h_flex().id(`gcmp-f-${f.path}`).h(26).flex_none().cursor_pointer()
      .bg(on ? t.selected : '#00000000').hover((s) => s.bg(on ? t.selected : t.hover))
      .tooltip(f.orig ? `${f.orig} → ${f.path}` : f.path)
      .child(left)
      .child(div().w(1).h_full().flex_none().bg(t.border))
      .child(right)
      .child(div().w(44).flex_none().pr(8).text_right().font_family(MONO).text_size(10.5).font_bold().text_color(color).child(f.add === null ? 'bin' : f.st))
  }

  setSplit(v, cx) {
    this.split = v
    save('git.split', v)
    if (this.files) this.rows = diffRows(this.files, v)
    cx.notify()
  }

  menuFor(path) {
    const abs = joinPath(this.info.root, path)
    // Open in Files needs Deck's Files page; on its own the mod offers copy and insert only.
    const items = [
      { header: basename(path) },
      ...(hasFiles() ? [{ label: tr('Open in Files'), icon: 'open', do: { file: abs, on: this.on } }, { sep: true }] : []),
      { label: tr('Copy path'), icon: 'copy', do: { copy: abs } },
      { label: tr('Copy relative path'), icon: 'copy', do: { copy: path } },
      { label: tr('Insert path into terminal'), icon: 'terminal', do: { insert: path } },
    ]
    this.openMenu(items)
  }

  commitMenu(c) {
    this.openMenu([
      { header: c.hash.slice(0, 10) },
      { label: tr('Copy commit hash'), icon: 'copy', do: { copy: c.hash } },
      { label: tr('Copy subject'), icon: 'copy', do: { copy: c.subject } },
    ])
  }

  /** Double-clicking a commit: `git switch` to its local branch, else a detached HEAD there. Git refuses what would lose changes. */
  checkout(cx, hash) {
    const c = this.commits.find((x) => x.hash === hash)
    if (!c || !this.info?.repo) return
    const plan = checkoutArgs(c, this.head)
    if (!plan) return notify({ title: tr('Already on {branch}', { branch: this.info.branch }), level: 'info', timeout: 2000 })
    const key = this.key
    cx.spawn(async (cx) => {
      const r = await exec('git', plan.args, { cwd: this.info.root, on: this.on }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }))
      if (r.code === 0) {
        notify({ title: plan.branch ? tr('Switched to branch {branch}', { branch: plan.branch }) : tr('Checked out {hash} · detached HEAD', { hash: hash.slice(0, 7) }), level: 'success', timeout: 2500 })
      } else {
        const why = String(r.stderr ?? '').trim().split('\n').filter((l) => l && !l.startsWith('hint:')).slice(0, 3).join('\n')
        notify({ title: tr("Couldn't check out {hash}", { hash: hash.slice(0, 7) }), body: why, level: 'error' })
      }
      if (this.key === key) this.reload(cx)
    })
  }

  /** A click on a history row; the second of two quick clicks on one row checks it out. */
  clickCommit(cx, hash) {
    const now = Date.now()
    const twice = this.lastClick?.hash === hash && now - this.lastClick.at < 400
    this.lastClick = twice ? null : { hash, at: now }
    if (twice) this.checkout(cx, hash)
    else this.pickCommit(cx, hash)
  }

  filterMenu() {
    const o = logOpts()
    this.openMenu([
      { label: tr('Collapse All Merges (First Parent only)'), check: o.firstParent, do: { shared: LOG_OPTS, value: { ...o, firstParent: !o.firstParent } } },
      { label: tr('Filter by Active Branch'), check: o.branch, do: { shared: LOG_OPTS, value: { ...o, branch: !o.branch } } },
    ], 300)
  }

  openMenu(items, width = 240) {
    const h = items.reduce((n, i) => n + (i.sep ? 9 : i.header ? 24 : 28), 12)
    openOverlay({ mod: 'deck-git', kind: 'popup', width, height: h, props: { menu: 'items', items } })
  }

  // ---- view

  /** depth: the file's level in the tree view (the folder shows the path, so the row has none); null in the flat list. */
  fileRow(t, f, mode, cx, depth = null, virtual = false) {
    const dir = parentDir(f.path)
    const on = this.sel?.path === f.path && this.sel?.mode === mode
    const inTree = depth !== null
    return h_flex().id(`gf-${mode}-${f.path}`).h(26).flex_none().pl(inTree ? 16 + depth * 14 : 12).pr(10).gap(8).items_center()
      .bg(on ? t.selected : '#00000000').hover((s) => s.bg(on ? t.selected : t.hover))
      .when(on, (el) => el.border_l(2).border_color(t.accent))
      .tooltip(f.orig ? `${f.orig} → ${f.path}` : f.path)
      // Rows of a virtual list can't register handlers: the list takes the clicks.
      .when(!virtual, (el) => el
        .on_click((_e, cx) => this.pick(cx, { path: f.path, mode, sha: f.sha }))
        .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); this.menuFor(f.path) }))
      .child(div().w(14).flex_none().text_center().font_family(MONO).text_size(10.5).font_bold().text_color(ST_COLOR(t, f.st)).child(f.st === '?' ? 'U' : f.st))
      .child(inTree
        ? div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.fg2).child(basename(f.path))
        : div().flex_none().max_w(220).truncate().text_size(12.5).text_color(t.fg2).child(basename(f.path)))
      .when(!inTree, (el) => el.child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(dir === '.' || dir === '/' || !f.path.includes('/') ? '' : dir)))
      .child(f.n ? statBar(t, f.n.add, f.n.del) : f.add !== undefined ? statBar(t, f.add, f.del) : div())
  }

  /** A folder row of the tree view: click to fold or unfold it. */
  folderRow(t, r, virtual = false) {
    return h_flex().id(`gdir-${r.key}`).h(26).flex_none().pl(12 + r.depth * 14).pr(10).gap(6).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(!virtual, (el) => el.on_click((_e, cx) => {
        if (this.folded.has(r.key)) this.folded.delete(r.key)
        else this.folded.add(r.key)
        cx.notify()
      }))
      .child(div().w(12).flex_none().text_center().text_size(10).text_color(t.dim).child(r.open ? '▾' : '▸'))
      .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(12).text_color(t.muted).child(r.label))
      .child(div().flex_none().font_family(MONO).text_size(11).text_color(t.dim).child(String(r.count)))
  }

  /** The rows of a list of files: flat, or as the folder tree. `extra` is merged into each file (a commit's sha). */
  fileList(t, list, mode, cx, extra = {}) {
    if (!this.tree) return list.map((f) => this.fileRow(t, { ...f, ...extra }, mode, cx))
    return treeRows(list, this.folded, mode).map((r) => (r.dir ? this.folderRow(t, r) : this.fileRow(t, { ...r.file, ...extra }, mode, cx, r.depth)))
  }

  section(t, title, list, mode, cx) {
    if (!list.length) return []
    return [
      h_flex().px(12).pt(10).pb(4).gap(8).items_center().child(label(t, title)).child(label(t, String(list.length), undefined, t.dim)),
      ...this.fileList(t, list, mode, cx),
    ]
  }

  changes(t, cx) {
    const g = this.info.groups
    const i = this.info
    if (!i.files.length) return emptyBox(t, tr('Working tree clean'), i.upstream ? `${i.branch} · ${tr('tracking {upstream}', { upstream: i.upstream })}` : i.branch)
    return v_flex().id('g-changes').size_full().pb(8).pr(12).overflow_y_scrollbar()
      .children([...this.section(t, tr('Staged'), g.staged, 'staged', cx), ...this.section(t, tr('Changes'), g.unstaged, 'unstaged', cx), ...this.section(t, tr('Untracked'), g.untracked, 'untracked', cx)])
  }

  history(t, cx) {
    const q = this.q.trim().toLowerCase()
    if (q) {
      const list = this.commits.filter((c) => c.subject.toLowerCase().includes(q) || c.author.toLowerCase().includes(q) || c.hash.startsWith(q) || c.refs.some((r) => r.toLowerCase().includes(q)))
      return v_flex().id('g-found').size_full().pr(12).overflow_y_scrollbar()
        .children(list.map((c) => this.commitRow(t, c, null, 0, cx)))
        .when(!list.length, (el) => el.child(div().p(20).child(mono(t, tr('No commit matches.'), 12))))
    }
    const wip = this.info.files.length > 0
    const graph = layoutGraph(this.commits, this.head, wip, { firstParent: this.firstParent })
    const width = X0 * 2 + Math.max(0, graph.lanes - 1) * W
    const rows = wip ? [null, ...graph.rows] : graph.rows
    if (!rows.length) return div().p(20).child(mono(t, tr('No commits yet.'), 12))
    // A virtual list's rows can't register handlers (they're rebuilt every frame): the list takes the clicks.
    return div().size_full().relative()
      .child(uniform_list('g-graph', rows.length, (i) => rows[i]?.c.hash ?? 'wip', (range) => rows.slice(range.start, range.end).map((r) => r
        ? this.commitRow(t, r.c, r, width, cx)
        : h_flex().id('g-wip').h(H).pr(10).items_center().cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(tr('Uncommitted changes'))
          .child(wipCell(t, width))
          .child(div().flex_1().min_w(0).truncate().italic().text_size(12.5).text_color(t.muted).child(tr('Uncommitted changes ({n})', { n: this.info.files.length })))))
        .size_full()
        .on_item_click((key, cx) => {
          if (key !== 'wip') return this.clickCommit(cx, key)
          this.view = 'changes'
          save('git.view', 'changes')
          cx.notify()
        })
        .on_item_secondary_click((key) => {
          const c = key !== 'wip' && this.commits.find((x) => x.hash === key)
          if (c) this.commitMenu(c)
        }))
      .child(Scrollbar.vertical('g-graph').absolute().inset_0())
  }

  /** r: the commit's graph row, when it sits in the virtual graph list (whose list handles its clicks). */
  commitRow(t, c, r, width, cx) {
    const sel = this.commit === c.hash
    return h_flex().id(`c-${c.hash}`).h(H).flex_none().pr(10).items_center().cursor_pointer()
      .when(!r, (el) => el.pl(12))
      .bg(sel ? t.selected : '#00000000').hover((s) => s.bg(sel ? t.selected : t.hover))
      .tooltip(`${c.hash.slice(0, 10)} · ${c.author} · ${new Date(c.time).toISOString().replace('T', ' ').slice(0, 16)}\n${tr('Double-click to check out')}`)
      .when(!r, (el) => el
        .on_click((e, cx) => (e.click_count === 2 ? this.checkout(cx, c.hash) : this.pickCommit(cx, c.hash)))
        .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); this.commitMenu(c) }))
      .when(Boolean(r), (el) => el.child(graphCell(t, r, width, c.hash === this.head)))
      .when(!r, (el) => el.child(div().w(56).mr(8).flex_none().font_family(MONO).text_size(11).text_color(t.dim).child(c.hash.slice(0, 7))))
      .children(refBadges(t, c.refs))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(c.parents.length > 1 ? t.muted : t.fg2).child(c.subject))
      .child(div().w(64).ml(10).flex_none().truncate().text_right().font_family(MONO).text_size(11).text_color(t.dim).child(c.author))
      .child(div().w(34).flex_none().text_right().font_family(MONO).text_size(11).text_color(t.dim).child(ago(c.time)))
  }

  diffPanel(t, cx) {
    const sel = this.sel
    return v_flex().size_full().min_h(0).bg(t.surface)
      .child(h_flex().h(34).flex_none().px(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(iconButton(t, 'g-back', 'back', this.detail ? tr('Back to commit') : tr('Close'), (_e, cx) => { this.sel = null; cx.notify() }, { size: 24, glyph: 13 }))
        .child(div().flex_none().max_w(200).truncate().text_size(12.5).font_semibold().child(basename(sel.path)))
        .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim)
          .child(sel.mode === 'commit' ? `${sel.sha.slice(0, 7)} · ${sel.path}` : sel.mode === 'compare' ? `${sel.base}...HEAD · ${sel.path}` : `${{ staged: tr('staged'), unstaged: tr('unstaged'), untracked: tr('untracked') }[sel.mode]} · ${sel.path}`))
        .child(this.ghost(t, 'g-split', 'split', tr('Split'), this.split, (cx) => this.setSplit(!this.split, cx)))
        .child(this.ghost(t, 'g-wrap', 'wrap', tr('Wrap'), this.wrap, (cx) => { this.wrap = !this.wrap; save('git.wrap', this.wrap); cx.notify() }))
        .child(iconButton(t, 'g-close', 'x', tr('Close'), (_e, cx) => { this.sel = null; this.commit = sel.mode === 'commit' ? this.commit : null; cx.notify() }, { size: 24, glyph: 12 })))
      .child(div().flex_1().min_h(0).relative()
        .child(this.rows.length ? diffView(t, 'gd', this.rows, { split: this.split, wrap: this.wrap }) : div().p(16).child(mono(t, this.diffNote ?? tr('Loading diff…'), 12))))
  }

  ghost(t, id, name, text, on, onClick) {
    return h_flex().id(id).h(26).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .font_family(MONO).text_size(11).font_medium().text_color(on ? t.accent : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx))
      .child(icon(name, 13)).child(text.toUpperCase())
  }

  commitPanel(t, cx) {
    const d = this.detail
    if (!d) return div().p(16).child(mono(t, tr('Loading commit…'), 12))
    const [subject, ...rest] = d.message.split('\n')
    const body = rest.join('\n').trim()
    const add = d.add
    const del = d.del
    const kv = (k, v) => h_flex().gap(10).items_center().child(div().w(66).flex_none().text_color(t.dim).child(k)).child(v)
    // Each newly opened commit starts with every folder expanded; ⊟ collapses them all.
    if (this.foldedFor !== d.hash) {
      this.foldedFor = d.hash
      for (const r of treeRows(d.files, new Set(), 'commit')) if (r.dir) this.folded.delete(r.key)
    }
    return v_flex().size_full().min_h(0).bg(t.surface)
      .child(v_flex().flex_none().max_h(this.headH).px(14).py(12).gap(8).overflow_y_scrollbar()
        .child(h_flex().gap(8).items_start()
          .child(div().flex_1().min_w(0).text_size(13).font_medium().text_color(t.foreground).child(subject))
          .child(iconButton(t, 'g-dclose', 'x', tr('Close'), (_e, cx) => { this.commit = null; this.detail = null; cx.notify() }, { size: 22, glyph: 12 })))
        .when(Boolean(body), (el) => el.child(div().text_size(12.5).text_color(t.muted).whitespace_normal().child(body)))
        .when(d.refs.length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).children(refBadges(t, d.refs))))
        .child(v_flex().gap(4).font_family(MONO).text_size(11.5).text_color(t.fg2)
          .children([
            kv(tr('commit'), div().id('g-hash').text_color(t.accent).cursor_pointer().tooltip(tr('Copy')).on_click((_e, cx) => cx.write_to_clipboard(d.hash)).child(d.hash.slice(0, 12))),
            kv(tr('author'), div().truncate().child(`${d.author} <${d.email}>`)),
            kv(tr('date'), div().child(`${new Date(d.time).toISOString().replace('T', ' ').slice(0, 16)} · ${tr('{time} ago', { time: ago(d.time) })}`)),
            kv(tr('parents'), h_flex().gap(8).children(d.parents.map((p) => div().id(`g-p-${p}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.pickCommit(cx, p)).child(p.slice(0, 7))))),
            kv(tr('changes'), div().child(`${tr('{n} files', { n: d.total })} · +${add} −${del}`)),
          ])))
      .child(div().id('g-split-head').h(5).flex_none().cursor_row_resize().border_t(1).border_color(t.border).hover((st) => st.border_color(t.accent))
        .on_mouse_down('left', (e, cx) => { cx.stop_propagation(); this.drag = { kind: 'head', y: e.position.y, h: this.headH } }))
      .child(h_flex().px(12).pt(10).pb(4).gap(8).items_center().child(label(t, tr('Files'))).child(label(t, String(d.files.length), undefined, t.dim))
        .child(div().flex_1())
        // One toggle, like VS Code's explorer: ⊞ opens every folder, ⊟ closes them all.
        // Only in tree view: in the flat list there are no folders to fold.
        .child((() => {
          if (!this.tree) return div()
          const keys = treeRows(d.files, new Set(), 'commit').filter((r) => r.dir).map((r) => r.key)
          const allShut = keys.length > 0 && keys.every((k) => this.folded.has(k))
          return div().id('g-fold-toggle').px(4).text_color(t.accent).cursor_pointer().hover((st) => st.bg(t.hover))
            .tooltip(allShut ? tr('Expand all') : tr('Collapse all'))
            .on_click((_e, cx) => { if (allShut) this.folded.clear(); else for (const k of keys) this.folded.add(k); cx.notify() })
            .child(allShut ? '⊞' : '⊟')
        })()))
      .child(v_flex().id('g-dfiles').flex_1().min_h(0).pr(12).overflow_y_scrollbar()
        .children(this.fileList(t, d.files, 'commit', cx, { sha: d.hash }))
        .when(d.total > d.files.length, (el) => el.child(div().px(12).py(8).font_family(MONO).text_size(11).text_color(t.dim)
          .child(tr('{n} more files not listed', { n: d.total - d.files.length })))))
  }

  render(cx) {
    this.sync(cx)
    this.filterInput.sync(cx)
    const opts = logOpts()
    if (this.info?.repo && this.logKey !== JSON.stringify(opts)) this.reload(cx)
    const t = palette()
    const zoom = settings().zoom ?? 1
    const rm = shownRemote()
    if (rm && !rm.enabled) return v_flex().size_full().bg(t.chrome).child(emptyBox(t, `ssh ${rm.host}`, tr('Enable it in FILES to see its repository here.')))
    if (!this.cwd) return v_flex().size_full().bg(t.chrome).child(emptyBox(t, tr('No folder'), tr('Focus a terminal in a repository')))
    if (this.error && !this.info?.repo) return v_flex().size_full().bg(t.chrome).child(emptyBox(t, this.on ? tr("Can't reach {machine}", { machine: this.on }) : tr('Git failed'), this.error))
    if (!this.info) return v_flex().size_full().bg(t.chrome).child(emptyBox(t, tr('Loading repository…')))
    if (!this.info.repo) return v_flex().size_full().bg(t.chrome).child(emptyBox(t, tr('Not a git repository'), this.on ? this.cwd : tildify(this.cwd, home())))
    const i = this.info
    const bottom = this.sel ? this.diffPanel(t, cx) : this.commit && this.view === 'history' ? this.commitPanel(t, cx) : null
    const tab = (id, text, n) => h_flex().id(`g-tab-${id}`).h(26).px(10).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .font_family(MONO).text_size(11).font_medium().bg(this.view === id ? t.selected : '#00000000')
      .text_color(this.view === id ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.view = id; save('git.view', id); cx.notify() })
      .child(text.toUpperCase())
      .when(n !== undefined && !(id === 'changes' && n > 0), (el) => el.child(div().text_color(t.dim).child(String(n))))
      // Pending changes: the count in green.
      .when(id === 'changes' && n > 0, (el) => el.child(div().text_color(t.accent).child(String(n))))
    return v_flex().id('deck-git').size_full().min_h(0).bg(t.chrome).rounded(10).border_1().border_color(t.border).p(6).text_color(t.foreground)
      .on_size_change((size, cx) => { this.height = size.height / zoom; cx.notify() })
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return
        if (e.pressed_button !== 'left') { this.drag = null; return }
        const dy = (e.position.y - this.drag.y) / zoom
        if (this.drag.kind === 'head') this.headH = Math.max(60, Math.min(Math.max(60, this.bottomH - 80), this.drag.h + dy))
        else this.bottomH = Math.max(160, Math.min(Math.max(160, (this.height ?? 800) - 200), this.drag.h - dy))
        cx.notify()
      })
      .on_window_mouse_up('left', () => {
        if (!this.drag) return
        save(this.drag.kind === 'head' ? 'git.headH' : 'git.bottomH', this.drag.kind === 'head' ? this.headH : this.bottomH)
        this.drag = null
      })
      .child(h_flex().h(40).flex_none().pl(12).pr(8).gap(8).items_center()
        .child(div().flex_none().max_w(160).truncate().text_size(13).font_semibold().child(basename(i.root)))
        .child(h_flex().id('g-branch').h(22).px(8).gap(5).min_w(0).items_center().rounded(6).border_1().border_color(t.line2).bg(t.raised)
          .font_family(MONO).text_size(11).text_color(t.fg2).tooltip(i.upstream ? tr('tracking {upstream}', { upstream: i.upstream }) : tr('no upstream'))
          .child(icon('branch', 12).flex_none().text_color(t.accent)).child(div().min_w(0).truncate().child(i.branch)))
        .when(Boolean(this.on), (el) => el.child(machineTag(t, this.on)))
        .child(div().flex_1())
        .child(iconButton(t, 'g-refresh', 'refresh', tr('Refresh'), (_e, cx) => this.reload(cx))))
      // Second line: ahead/behind and the folder, with the whole width to be read.
      .child(h_flex().h(34).flex_none().pl(12).pr(8).gap(8).items_center().mt(-6).border_b(1).border_color(t.border)
        .when(Boolean(i.upstream) && (i.ahead > 0 || i.behind > 0), (el) => el.child(div().id('g-ab').font_family(MONO).text_size(11).text_color(t.muted)
          .tooltip(tr('ahead {ahead}, behind {behind}', { ahead: i.ahead, behind: i.behind })).child(`↑${i.ahead} ↓${i.behind}`)))
        // A long folder (a server path) scrolls sideways instead of being cut.
        // (as in Files: the text has its measured width, the bar its own strip below and always shown)
        .child(v_flex().relative().flex_1().min_w(0).h(34).justify_center()
          .child(h_flex().id('g-root').w_full().h(28).items_center().overflow_x_scroll()
            .on_size_change((size, cx) => { const w = size.width / (settings().zoom ?? 1); if (w !== this.rootW) { this.rootW = w; cx.notify() } })
            .child(div().flex_none().min_w([...i.root].length * 11 * 0.6 + 4).whitespace_nowrap().font_family(MONO).text_size(11).text_color(t.dim).child(i.root)))
          .when([...i.root].length * 11 * 0.6 + 4 > (this.rootW ?? Infinity), (el) => el.child(div().absolute().left_0().right_0().bottom_0().h(10)
            .child(Scrollbar.horizontal('g-root').viewport_from_layout().absolute().inset_0().mode('always'))))))
      .child(h_flex().h(40).flex_none().px(8).gap(2).items_center().border_b(1).border_color(t.border)
        .child(tab('changes', tr('Changes'), i.files.length))
        .child(tab('history', tr('History'), this.commits.length >= logLimit() ? `${logLimit()}+` : this.commits.length))
        .child(tab('compare', tr('Compare'), this.cmp?.files?.length || undefined))
        .child(div().flex_1())
        .child(this.ghost(t, 'g-tree', 'tree', tr('Tree'), this.tree, (cx) => { this.tree = !this.tree; if (this.tree) { this.folded.clear(); this.foldRev = (this.foldRev ?? 0) + 1 } save('git.tree', this.tree); cx.notify() }))
        .when(this.view === 'history' || this.view === 'compare', (el) => el.child(h_flex().w(170).h(28).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.line2).bg(t.panel2)
          .child(icon('search', 13).text_color(t.dim))
          .child(div().flex_1().min_w(0).h_full().on_mouse_down('left', (_e, cx) => cx.stop_propagation()).child(Input.new(this.filterInput.state()).h_full().text_size(12).text_color(t.foreground))))
          .when(this.view === 'history', (el) => el.child(iconButton(t, 'g-filter', 'filter', tr('History filters'), () => this.filterMenu(), { on: opts.firstParent || opts.branch })))))
      .child(div().flex_1().min_h(80).relative()
        .child(this.view === 'changes' ? this.changes(t, cx) : this.view === 'compare' ? div().absolute().inset_0().child(this.compare(t, cx)) : this.history(t, cx)))
      .when(Boolean(bottom), (el) => el
        .child(div().id('g-split-h').h(5).flex_none().cursor_row_resize().border_t(1).border_color(t.border).hover((s) => s.border_color(t.accent))
          .on_mouse_down('left', (e, cx) => { cx.stop_propagation(); this.drag = { y: e.position.y, h: this.bottomH } }))
        .child(div().h(this.bottomH).flex_none().min_h(0).child(bottom)))
  }
}
