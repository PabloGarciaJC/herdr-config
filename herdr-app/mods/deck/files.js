// The Files page: a lazy tree of the focused terminal's folder (or one picked), git marks,
// a filter, keyboard moves, file/folder creation, rename and delete, a context menu, and an
// editable preview below (or in a tab of its own). Works on this computer and remote machines.
import { div } from 'gpui-kit'
import { h_flex, v_flex, Input, ScrollHandle } from 'gpui-base'
import { exec, watchFolder, home, shared, setShared, openOverlay, settings, window, checking, notify } from 'herdr'
import { palette, MONO, icon, iconButton, mono, machineTag, load, save, tr, Field } from './ui.js'
import { openUnsavedDialog } from './confirm.js'
import { Preview, openFileTab, syncFileTabPaths } from './preview.js'
import { here, pickedRoot, pickRoot, activePanel } from './nav.js'
import { remote, pollRemote, enableRemote, disconnectRemote, disconnectedHere, reconnectRemote } from './remote.js'
import { DOWNLOAD_SH } from './lib/download.js'
import { parseStatusZ } from './lib/gitparse.js'
import { basename, parentDir, joinPath, relative, tildify, fileBadge, natural, pathCrumbs, foldCrumbs } from './lib/format.js'
import {
  validateEntryName,
  stemEndOffset,
  remapPath,
  remapDirEntries,
  isPathOrDescendant,
  targetCreateDir,
  canMoveEntry,
  CREATE_ENTRY_SH,
  RENAME_ENTRY_SH,
  DELETE_ENTRY_SH,
} from './lib/fileops.js'

const PER_FOLDER = 2000
const FILES_CONFIRM = 'deck.files.confirm'
const FILES_EVENT = 'deck.files.event'

const LIST_SH = [
  'n=0',
  'for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
  '  [ -e "$p" ] || [ -L "$p" ] || continue',
  '  name=${p##*/}',
  '  [ "$name" = .git ] && continue',
  '  if [ -L "$p" ]; then if [ -d "$p" ]; then k=D; else k=F; fi',
  '  elif [ -d "$p" ]; then k=d; else k=f; fi',
  "  printf '%s\\0%s\\0' \"$k\" \"$name\"",
  `  n=$((n+1)); [ "$n" -ge ${PER_FOLDER} ] && break`,
  'done',
  'test -d "$1"',
].join('\n')

async function list(dir, on) {
  const r = await exec('sh', ['-c', LIST_SH, 'deck', dir], { on })
  if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Cannot list this folder'))
  const f = r.stdout.split('\0')
  const out = []
  for (let i = 0; i + 1 < f.length; i += 2) {
    const k = f[i]
    const name = f[i + 1]
    out.push({ name, path: joinPath(dir, name), dir: k === 'd' || k === 'D', link: k === 'D' || k === 'F', hidden: name.startsWith('.') })
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || natural(a.name, b.name))
}

function opReason(reason) {
  return ({
    'Invalid name': tr('Invalid name'),
    'Name cannot contain "/"': tr('Name cannot contain "/"'),
    'Already exists': tr('Already exists'),
    'Cannot move a folder into itself': tr('Cannot move a folder into itself'),
  })[reason] ?? reason
}

function entryLeading(t, isDir, isOpen, name) {
  const badge = fileBadge(name, t.light)
  return [
    isDir ? icon(isOpen ? 'chevron-down' : 'chevron', 12).text_color(t.dim) : div().w(12).flex_none(),
    isDir
      ? icon(isOpen ? 'folder-open' : 'folder', 14).text_color(t.muted)
      : div().w(18).flex_none().font_family(MONO).text_size(8.5).font_bold().text_center().text_color(badge.color).child(badge.label),
  ]
}

export class Files {
  constructor(cx) {
    this.dirs = new Map()
    this.expanded = new Set(load('files.expanded', []))
    this.showHidden = load('files.hidden', false)
    this.previewH = load('files.previewH', 360)
    this.sel = null
    this.filter = ''
    this.marks = { files: new Map(), dirs: new Set() }
    this.git = null
    this.preview = new Preview()
    this.homes = {}
    this.scroll = ScrollHandle.new()
    this.keys = cx.focus_handle()
    this.op = null
    this.fileDrag = null
    this.dropped = false
    this.hoverExpandDir = null
    this.hoverExpandToken = 0
    this.pendingConfirm = null
    this.filterInput = new Field('Filter loaded files…').on('change', (_e, cx) => { this.filter = this.filterInput.value(); cx.notify() })
    this.pathInput = new Field('A folder, ~ for home')
      .on('submit', (_e, cx) => this.submitPath(cx))
      .on('blur', (_e, cx) => { this.editing = false; cx.notify() })
    this.opInput = new Field('Name…')
      .on('change', (_e, cx) => {
        if (!this.op) return
        this.op.val = this.opInput.value()
        this.op.error = null
        cx.notify()
      })
      .on('submit', (_e, cx) => this.submitTreeOp(cx))
      .on('blur', (_e, cx) => {
        if (this.op && !this.op.busy && Date.now() - this.op.startedAt >= 180) this.cancelTreeOp(cx)
      })
    this.cmdAt = shared('deck.files.cmd')?.at ?? 0
    this.requestAt = shared('deck.files.request')?.at ?? 0
    this.confirmAt = shared(FILES_CONFIRM)?.at ?? 0
    if (checking()) return
    cx.timer.every(3_000, () => { if (window()?.visible !== false) pollRemote() }) // an ssh terminal's server
    cx.timer.every(10_000, (cx) => {
      // Another machine can't be watched: look again while shown.
      if (this.on && window()?.visible !== false) this.refresh(cx)
    })
  }

  close() {
    this.cancelFileDrag()
    this.watch?.cancel()
    this.preview.close()
    this.filterInput.release()
    this.pathInput.release()
    this.opInput.release()
  }

  // ---- where

  sync(cx) {
    const h = here()
    const root = pickedRoot(h.space) ?? h.cwd
    const key = JSON.stringify([h.on, root])
    this.space = h.space
    if (key === this.key) return
    this.key = key
    this.root = root
    this.on = h.on
    this.dirs = new Map()
    this.sel = null
    this.op = null
    this.cancelFileDrag()
    this.git = null
    this.marks = { files: new Map(), dirs: new Set() }
    if (h.on && !(h.on in this.homes)) {
      // Another machine's home, for its path from ~.
      this.homes[h.on] = null
      cx.spawn(async (cx) => {
        const r = await exec('sh', ['-c', 'cd && pwd'], { on: h.on }).catch(() => null)
        if (r?.code === 0) { this.homes[h.on] = r.stdout.trim(); cx.notify() }
      })
    }
    if (!root) return
    this.load(root, cx)
    for (const d of this.expanded) if (d.startsWith(root + '/')) this.load(d, cx)
    this.loadGit(cx)
    this.startWatch(cx)
  }

  goRoot(path, cx) {
    const space = here().space ?? this.space
    this.space = space
    pickRoot(space, path)
    this.editing = false
    this.filter = ''
    this.filterInput.set_value('')
    this.op = null
    this.cancelFileDrag()
    this.sync(cx)
    cx.notify()
  }

  submitPath(cx) {
    const raw = this.pathInput.value().trim()
    const p = (raw.replace(/^~(?=\/|$)/, this.on ? '~' : home()).replace(/\/+$/, '') || '/')
    const key = this.key
    cx.spawn(async (cx) => {
      const r = await exec('sh', ['-c', 'cd "$1" 2>/dev/null && pwd', 'deck', p.startsWith('~') ? p.replace(/^~/, '$HOME') : p], { on: this.on }).catch(() => null)
      if (this.key !== key) return
      if (r?.code === 0 && r.stdout.trim()) {
        this.editing = false
        this.goRoot(r.stdout.trim(), cx)
      } else {
        this.pathError = tr("Can't open {path}", { path: p })
        cx.notify()
      }
    })
  }

  startWatch(cx) {
    this.watch?.cancel()
    this.watch = null
    if (this.on || !this.root) return
    const key = this.key
    cx.spawn(async (cx) => {
      try {
        while (this.key === key) {
          const w = (this.watch = watchFolder(this.root))
          const changed = await w
          if (this.key !== key || !changed.length) continue
          await cx.sleep(300)
          this.refresh(cx)
        }
      } catch {
        // Too many folders watched: the timer still refreshes remote ones; local ones on demand.
      }
    })
  }

  // ---- data

  load(dir, cx, force = false) {
    if (!force && this.dirs.has(dir) && this.dirs.get(dir) !== 'error') return
    if (!this.dirs.has(dir)) this.dirs.set(dir, 'loading')
    const key = this.key
    cx.spawn(async (cx) => {
      try {
        const entries = await list(dir, this.on)
        if (this.key === key) this.dirs.set(dir, entries)
      } catch (e) {
        if (this.key === key) this.dirs.set(dir, { error: String(e?.message ?? e) })
      }
      cx.notify()
    })
  }

  loadGit(cx) {
    const key = this.key
    const root = this.root
    if (!root) return
    cx.spawn(async (cx) => {
      const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: root, on: this.on }).catch(() => null)
      if (this.key !== key) return
      if (top?.code !== 0) {
        this.git = { repo: false }
        this.marks = { files: new Map(), dirs: new Set() }
        return cx.notify()
      }
      const repo = top.stdout.trim()
      const [st, br] = await Promise.all([
        exec('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repo, on: this.on }),
        exec('git', ['branch', '--show-current'], { cwd: repo, on: this.on }),
      ]).catch(() => [null, null])
      if (this.key !== key) return
      const files = new Map()
      const dirs = new Set()
      for (const f of st?.code === 0 ? parseStatusZ(st.stdout).slice(0, 10_000) : []) {
        const abs = joinPath(repo, f.path)
        files.set(abs, f.x === '?' ? 'U' : f.y !== ' ' ? f.y : f.x)
        for (let d = parentDir(abs); d.length > repo.length; d = parentDir(d)) dirs.add(d)
      }
      this.git = { repo: true, root: repo, branch: br?.stdout.trim() || 'HEAD' }
      this.marks = { files, dirs }
      cx.notify()
    })
  }

  refresh(cx) {
    if (!this.root) return
    this.load(this.root, cx, true)
    for (const d of this.expanded) if (d.startsWith(this.root + '/') && this.dirs.has(d)) this.load(d, cx, true)
    this.loadGit(cx)
  }

  toggle(path, cx, want) {
    const open = this.expanded.has(path)
    if ((want ?? !open) === open) return
    if (open) for (const d of [...this.expanded]) { if (d === path || d.startsWith(path + '/')) this.expanded.delete(d) }
    else {
      this.expanded.add(path)
      this.load(path, cx)
    }
    save('files.expanded', [...this.expanded].slice(-300))
    cx.notify()
  }

  previewMatches(path, on) {
    return Boolean(this.preview.path) && (this.preview.on ?? null) === (on ?? null) && isPathOrDescendant(this.preview.path, path)
  }

  guardDirty(cx, action) {
    if (!this.preview.isDirty()) return action(cx)
    const token = `unsaved-${Date.now().toString(36)}`
    this.pendingConfirm = { kind: 'unsaved', token, action }
    openUnsavedDialog({
      path: this.preview.path,
      on: this.preview.on ?? null,
      body: tr('Save your changes before leaving this file?'),
      replyKey: FILES_CONFIRM,
      token,
    })
  }

  openFile(path, cx, { focus = false } = {}) {
    if (this.preview.path === path && (this.preview.on ?? null) === (this.on ?? null)) {
      this.sel = path
      if (focus) this.preview.open(cx, path, this.on, { focus: true })
      cx.notify()
      return
    }
    this.guardDirty(cx, (cx) => {
      this.sel = path
      this.preview.open(cx, path, this.on, { focus })
      cx.notify()
    })
  }

  closePreview(cx) {
    this.guardDirty(cx, (cx) => {
      this.preview.close()
      cx.notify()
    })
  }

  /** A path asked for elsewhere (Git's Open in Files): show its folder and open it. */
  reveal(path, on, cx) {
    if ((on ?? null) !== (this.on ?? null)) {
      return this.say(tr('{name} is on {there}; Files shows {here}', { name: basename(path), there: on ?? tr('this computer'), here: this.on ?? tr('this computer') }), cx)
    }
    if (!this.root || !path.startsWith(this.root + '/')) this.goRoot(parentDir(path), cx)
    for (let d = parentDir(path); d.length > this.root.length; d = parentDir(d)) {
      this.expanded.add(d)
      this.load(d, cx)
    }
    this.openFile(path, cx)
  }

  rows() {
    const q = this.filter.trim().toLowerCase()
    const walk = (dir, depth) => {
      const st = this.dirs.get(dir)
      if (!Array.isArray(st)) return []
      const out = []
      for (const e of st) {
        if (!this.showHidden && e.hidden) continue
        const open = this.expanded.has(e.path)
        const kids = e.dir && (open || q) ? walk(e.path, depth + 1) : []
        if (q && !e.name.toLowerCase().includes(q) && !kids.length) continue
        out.push({ e, depth, open: open || Boolean(q && kids.length) })
        if (e.dir && (open || (q && kids.length))) out.push(...kids)
      }
      return out
    }
    return this.root ? walk(this.root, 0) : []
  }

  // ---- file / folder create, rename, delete

  scrollOpIntoView(op) {
    if (!op) return
    if (op.kind !== 'rename' && op.parent === this.root) return this.scroll.scroll_to_item(0)
    const rows = this.rows()
    const target = op.kind === 'rename' ? op.entry.path : op.parent
    const i = rows.findIndex((r) => r.e.path === target)
    if (i >= 0) this.scroll.scroll_to_item(op.kind === 'rename' ? i : i + 1)
  }

  startCreate(parent, dir, cx) {
    if (!parent) return
    if (this.filter) {
      this.filter = ''
      this.filterInput.set_value('')
    }
    if (parent !== this.root) this.toggle(parent, cx, true)
    this.op = { kind: dir ? 'new-folder' : 'new-file', parent, val: '', error: null, busy: false, startedAt: Date.now() }
    this.opInput.set_value('')
    this.opInput.focus()
    this.scrollOpIntoView(this.op)
    cx.timer.after(30, () => {
      if (this.op && !this.op.busy) {
        this.opInput.focus()
        this.scrollOpIntoView(this.op)
      }
    })
    cx.notify()
  }

  startRename(entry, cx) {
    this.sel = entry.path
    this.op = { kind: 'rename', entry, val: entry.name, error: null, busy: false, startedAt: Date.now() }
    this.opInput.set_value(entry.name)
    this.opInput.focus()
    this.opInput.state().set_selected_range({ start: 0, end: stemEndOffset(entry.name, entry.dir) })
    this.scrollOpIntoView(this.op)
    cx.timer.after(30, () => {
      if (this.op?.kind === 'rename' && !this.op.busy) {
        this.opInput.focus()
        this.opInput.state().set_selected_range({ start: 0, end: stemEndOffset(entry.name, entry.dir) })
      }
    })
    cx.notify()
  }

  cancelTreeOp(cx) {
    this.op = null
    this.keys.focus()
    cx.notify()
  }

  applyMovedPath(oldPath, target, isDir, on, cx, extraExpanded = null) {
    this.expanded = new Set([...this.expanded].map((p) => remapPath(p, oldPath, target)))
    if (extraExpanded && extraExpanded !== this.root) this.expanded.add(extraExpanded)
    save('files.expanded', [...this.expanded].slice(-300))
    const nextDirs = new Map()
    for (const [k, val] of this.dirs) {
      nextDirs.set(remapPath(k, oldPath, target), remapDirEntries(val, oldPath, target))
    }
    this.dirs = nextDirs
    if (this.sel) this.sel = remapPath(this.sel, oldPath, target)
    if (this.previewMatches(oldPath, on)) this.preview.renamePath(oldPath, target, cx)
    syncFileTabPaths('renamed', oldPath, on, target)
    setShared(FILES_EVENT, { op: 'renamed', path: oldPath, newPath: target, on: on ?? null, at: Date.now() })
    if (isDir) {
      for (const d of this.expanded) if (isPathOrDescendant(d, target)) this.load(d, cx, true)
    }
  }

  // ---- drag-and-drop move

  clearHoverExpand() {
    this.hoverExpandDir = null
    this.hoverExpandToken++
  }

  scheduleHoverExpand(dir, cx) {
    if (!dir || dir === this.root || this.expanded.has(dir)) {
      this.clearHoverExpand()
      return
    }
    if (this.hoverExpandDir === dir) return
    this.hoverExpandDir = dir
    const token = ++this.hoverExpandToken
    cx.timer.after(600, (cx) => {
      if (this.hoverExpandToken !== token || !this.fileDrag?.started) return
      this.hoverExpandDir = null
      this.toggle(dir, cx, true)
    })
  }

  clearDropTarget() {
    this.clearHoverExpand()
    if (this.fileDrag) this.fileDrag.dropDir = null
  }

  cancelFileDrag() {
    this.clearHoverExpand()
    this.fileDrag = null
  }

  pressRow(entry, e) {
    if (this.op) return
    this.fileDrag = { entry, at: e.position, x: 0, y: 0, started: false, dropDir: null }
    this.dropped = false
  }

  dragMoveWindow(e, zoom, cx) {
    const d = this.fileDrag
    if (!d) return
    if (e.pressed_button !== 'left') {
      this.cancelFileDrag()
      cx.notify()
      return
    }
    if (!d.started) {
      if (Math.hypot(e.position.x - d.at.x, e.position.y - d.at.y) < 5) return
      d.started = true
      this.sel = d.entry.path
      this.keys.focus()
    }
    if (e.local_position && e.bounds) {
      d.x = e.local_position.x / zoom
      d.y = e.local_position.y / zoom
      if (e.local_position.x < 0 || e.local_position.y < 0 || e.local_position.x > e.bounds.width || e.local_position.y > e.bounds.height) {
        this.clearDropTarget()
      }
    }
    cx.notify()
  }

  dragOverRow(entry, cx) {
    const d = this.fileDrag
    if (!d?.started) return
    const target = entry.dir ? entry.path : parentDir(entry.path)
    if (entry.dir && !this.expanded.has(entry.path) && canMoveEntry(d.entry.path, d.entry.dir, entry.path)) {
      this.scheduleHoverExpand(entry.path, cx)
    } else {
      this.clearHoverExpand()
    }
    const next = canMoveEntry(d.entry.path, d.entry.dir, target) ? target : null
    if (d.dropDir !== next) {
      d.dropDir = next
      cx.notify()
    }
  }

  dragOverRoot(cx) {
    const d = this.fileDrag
    if (!d?.started || !this.root) return
    this.clearHoverExpand()
    const next = canMoveEntry(d.entry.path, d.entry.dir, this.root) ? this.root : null
    if (d.dropDir !== next) {
      d.dropDir = next
      cx.notify()
    }
  }

  finishFileDrag(cx) {
    const d = this.fileDrag
    if (!d) return
    this.cancelFileDrag()
    this.dropped = d.started
    if (d.started && d.dropDir && canMoveEntry(d.entry.path, d.entry.dir, d.dropDir)) {
      this.moveEntry(d.entry, d.dropDir, cx)
    }
    cx.notify()
  }

  moveEntry(entry, destDir, cx) {
    if (!canMoveEntry(entry.path, entry.dir, destDir)) return
    const srcParent = parentDir(entry.path)
    const target = joinPath(destDir, entry.name)
    const destLabel = destDir === this.root ? `${basename(this.root)}/` : `${relative(this.root, destDir)}/`
    const destEntries = this.dirs.get(destDir)
    if (Array.isArray(destEntries) && destEntries.some((s) => s.name === entry.name)) {
      this.say(tr('Cannot move: "{name}" already exists in {dest}', { name: entry.name, dest: destLabel }), cx)
      return
    }
    const key = this.key
    const on = this.on
    cx.spawn(async (cx) => {
      const r = await exec('sh', ['-c', RENAME_ENTRY_SH, 'deck', entry.path, target], { on })
        .catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }))
      if (r.code !== 0) {
        notify({ title: tr('Move failed'), body: opReason(r.stderr.trim() || tr('Move failed')), level: 'error' })
        return
      }
      if (this.key !== key) return
      this.applyMovedPath(entry.path, target, entry.dir, on, cx, destDir)
      this.sel = target
      this.load(srcParent, cx, true)
      this.load(destDir, cx, true)
      this.loadGit(cx)
      const label = entry.dir ? `${entry.name}/` : entry.name
      this.say(
        on
          ? tr('Moved {name} to {dest} on {machine}', { name: label, dest: destLabel, machine: on })
          : tr('Moved {name} to {dest}', { name: label, dest: destLabel }),
        cx,
      )
    })
  }

  submitTreeOp(cx) {
    const op = this.op
    if (!op || op.busy) return
    const parent = op.kind === 'rename' ? parentDir(op.entry.path) : op.parent
    const currentName = op.kind === 'rename' ? op.entry.name : null
    const siblings = this.dirs.get(parent)
    const v = validateEntryName(this.opInput.value(), Array.isArray(siblings) ? siblings : [], currentName)
    if (v.empty || v.unchanged) return this.cancelTreeOp(cx)
    if (!v.ok) {
      op.error = opReason(v.reason)
      cx.notify()
      return
    }
    op.busy = true
    op.error = null
    const target = joinPath(parent, v.name)
    const key = this.key
    const on = this.on
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        if (op.kind === 'rename') {
          const r = await exec('sh', ['-c', RENAME_ENTRY_SH, 'deck', op.entry.path, target], { on })
          if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Rename failed'))
          if (this.key !== key) return
          this.op = null
          if (v.name.startsWith('.') && !this.showHidden) {
            this.showHidden = true
            save('files.hidden', true)
          }
          this.applyMovedPath(op.entry.path, target, op.entry.dir, on, cx)
          this.load(parent, cx, true)
          this.loadGit(cx)
          this.say(on ? tr('Renamed to {name} on {machine}', { name: v.name, machine: on }) : tr('Renamed to {name}', { name: v.name }), cx)
        } else {
          const isDir = op.kind === 'new-folder'
          const r = await exec('sh', ['-c', CREATE_ENTRY_SH, 'deck', target, isDir ? '1' : '0'], { on })
          if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Create failed'))
          if (this.key !== key) return
          this.op = null
          if (v.name.startsWith('.') && !this.showHidden) {
            this.showHidden = true
            save('files.hidden', true)
          }
          this.sel = target
          this.load(parent, cx, true)
          this.loadGit(cx)
          const label = isDir ? `${v.name}/` : v.name
          this.say(on ? tr('Created {name} on {machine}', { name: label, machine: on }) : tr('Created {name}', { name: label }), cx)
          if (!isDir && !this.preview.isDirty()) this.preview.open(cx, target, on, { focus: true })
        }
      } catch (e) {
        if (this.key !== key || this.op !== op) return
        op.busy = false
        op.error = opReason(String(e?.message ?? e))
        this.opInput.focus()
        cx.notify()
      }
    })
  }

  requestDelete(entry) {
    const token = `del-${Date.now().toString(36)}`
    this.pendingConfirm = { kind: 'delete', token, entry }
    const rel = relative(this.root ?? '', entry.path) + (entry.dir ? '/' : '')
    openOverlay({
      mod: 'deck',
      kind: 'dialog',
      width: 400,
      height: 184,
      props: {
        part: 'confirm',
        title: entry.dir ? tr('Delete folder?') : tr('Delete file?'),
        target: rel,
        machine: this.on ?? null,
        body: entry.dir
          ? tr('This permanently deletes the folder and everything inside it.')
          : tr('This permanently deletes the file and cannot be undone.'),
        replyKey: FILES_CONFIRM,
        token,
        actions: [
          { label: tr('Cancel'), value: 'cancel' },
          { label: tr('Delete'), value: 'delete', tone: 'danger', default: true },
        ],
      },
    })
  }

  performDelete(entry, cx) {
    const parent = parentDir(entry.path)
    const key = this.key
    const on = this.on
    cx.spawn(async (cx) => {
      const r = await exec('sh', ['-c', DELETE_ENTRY_SH, 'deck', entry.path], { on }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }))
      if (r.code !== 0) {
        notify({ title: tr("Couldn't delete {name}", { name: entry.name }), body: r.stderr.trim() || tr('Delete failed'), level: 'error' })
        return
      }
      if (this.key !== key) return
      for (const d of [...this.expanded]) if (isPathOrDescendant(d, entry.path)) this.expanded.delete(d)
      save('files.expanded', [...this.expanded].slice(-300))
      for (const k of [...this.dirs.keys()]) if (isPathOrDescendant(k, entry.path)) this.dirs.delete(k)
      if (this.sel && isPathOrDescendant(this.sel, entry.path)) this.sel = null
      if (this.previewMatches(entry.path, on)) this.preview.close()
      syncFileTabPaths('deleted', entry.path, on)
      setShared(FILES_EVENT, { op: 'deleted', path: entry.path, on: on ?? null, at: Date.now() })
      this.load(parent, cx, true)
      this.loadGit(cx)
      const label = entry.dir ? `${entry.name}/` : entry.name
      this.say(on ? tr('Deleted {name} on {machine}', { name: label, machine: on }) : tr('Deleted {name}', { name: label }), cx)
    })
  }

  // ---- actions

  copy(text, cx) {
    cx.write_to_clipboard(text)
    this.say(tr('Copied {text}', { text }), cx)
  }

  say(text, cx) {
    this.toast = text
    this.toastAt = Date.now()
    cx.timer.after(2100, (cx) => cx.notify())
    cx.notify()
  }

  /** Finder for this machine's paths; another machine's download to this computer instead. */
  machineItems(path, dir) {
    return this.on
      ? [{ label: tr('Download'), icon: 'download', do: { shared: 'deck.files.cmd', value: { op: 'download', path, dir, on: this.on } } }]
      : [{ label: tr('Reveal in Finder'), icon: 'reveal', do: { reveal: path } }]
  }

  menu(e) {
    const rel = relative(this.root, e.path)
    const items = [
      { header: e.dir ? `${e.name}/` : e.name },
      ...(e.dir
        ? [
            { label: tr('New file'), icon: 'file-plus', do: { shared: 'deck.files.cmd', value: { op: 'new-file', parent: e.path } } },
            { label: tr('New folder'), icon: 'folder-plus', do: { shared: 'deck.files.cmd', value: { op: 'new-folder', parent: e.path } } },
            { sep: true },
          ]
        : [
            { label: tr('Open preview'), icon: 'open', shortcut: '⏎', do: { shared: 'deck.files.cmd', value: { op: 'open', path: e.path } } },
            { sep: true },
          ]),
      { label: tr('Rename'), icon: 'edit', shortcut: 'F2', do: { shared: 'deck.files.cmd', value: { op: 'rename', path: e.path, name: e.name, dir: e.dir } } },
      { label: tr('Delete'), icon: 'trash', danger: true, do: { shared: 'deck.files.cmd', value: { op: 'delete', path: e.path, name: e.name, dir: e.dir } } },
      { sep: true },
      { label: tr('Copy path'), icon: 'copy', shortcut: '⌘C', do: { copy: e.path } },
      { label: tr('Copy relative path'), icon: 'copy', shortcut: '⌥⌘C', do: { copy: rel } },
      { label: tr('Copy name'), icon: 'copy', do: { copy: e.name } },
      { sep: true },
      ...(e.dir ? [{ label: tr('Open terminal here'), icon: 'terminal', do: { run: 'tab.new', args: { folder: e.path } } }] : []),
      ...this.machineItems(e.path, e.dir),
    ]
    this.openMenu(items)
  }

  rootMenu() {
    this.openMenu([
      { header: `${basename(this.root)}/` },
      { label: tr('New file'), icon: 'file-plus', do: { shared: 'deck.files.cmd', value: { op: 'new-file', parent: this.root } } },
      { label: tr('New folder'), icon: 'folder-plus', do: { shared: 'deck.files.cmd', value: { op: 'new-folder', parent: this.root } } },
      { sep: true },
      { label: tr('Copy folder path'), icon: 'copy', do: { copy: this.root } },
      { label: tr('Open terminal here'), icon: 'terminal', do: { run: 'tab.new', args: { folder: this.root } } },
      ...this.machineItems(this.root, true),
      { label: tr('Refresh'), icon: 'refresh', do: { shared: 'deck.files.cmd', value: { op: 'refresh' } } },
    ])
  }

  openMenu(items) {
    const h = items.reduce((n, i) => n + (i.sep ? 9 : i.header ? 24 : 28), 12)
    openOverlay({ mod: 'deck', kind: 'popup', width: 250, height: h, props: { menu: 'items', items } })
  }

  /** Copies `path` from machine `on` to this computer's Downloads. The menu hands it here: its popup closes first. */
  download(path, dir, on, cx) {
    const name = `${basename(path)}${dir ? '/' : ''}`
    this.say(tr('Downloading {name}…', { name }), cx)
    cx.spawn(async () => {
      const r = await exec('sh', ['-c', DOWNLOAD_SH, 'deck', on, path, dir ? '1' : '0', `${home()}/Downloads`], { timeout: 620_000 })
        .catch((e) => ({ code: 1, stdout: '', stderr: String(e?.message ?? e) }))
      if (r.code === 0) {
        notify({ title: tr('Downloaded {name}', { name }), body: tildify(r.stdout.trim(), home()), level: 'success', timeout: 4000 })
      } else {
        const why = r.stderr.trim().split('\n').pop() || tr('Copying from {machine} failed.', { machine: on })
        notify({ title: tr("Couldn't download {name}", { name }), body: why, level: 'error' })
      }
    })
  }

  /** Moves the preview to a tab of its own in the work area (the file's tab, when one is open). */
  openInTab(path, cx) {
    const on = this.preview.on ?? null
    this.guardDirty(cx, (cx) => {
      openFileTab(path, on, this.root)
      this.preview.close()
      cx.notify()
    })
  }

  onFileSaved(path, cx) {
    const name = basename(path)
    const on = this.preview.on ?? null
    if ((on ?? null) === (this.on ?? null)) this.loadGit(cx)
    this.say(on ? tr('Saved {name} on {machine}', { name, machine: on }) : tr('Saved {name}', { name }), cx)
  }

  /**
   * render() picks up commands from other parts and carries them out from a timer right after it:
   * they redraw, which render() may not do, and work started from a task's `cx` ends with that task.
   */
  handleShared(cx) {
    const cmd = shared('deck.files.cmd')
    if (cmd?.at > this.cmdAt) {
      this.cmdAt = cmd.at
      cx.timer.after(0, (cx) => {
        if (cmd.op === 'open') this.openFile(cmd.path, cx)
        else if (cmd.op === 'root') this.goRoot(cmd.path, cx)
        else if (cmd.op === 'refresh') this.refresh(cx)
        else if (cmd.op === 'refresh-git') this.loadGit(cx)
        else if (cmd.op === 'download') this.download(cmd.path, cmd.dir, cmd.on, cx)
        else if (cmd.op === 'new-file') this.startCreate(cmd.parent, false, cx)
        else if (cmd.op === 'new-folder') this.startCreate(cmd.parent, true, cx)
        else if (cmd.op === 'rename') this.startRename({ path: cmd.path, name: cmd.name, dir: cmd.dir }, cx)
        else if (cmd.op === 'delete') this.requestDelete({ path: cmd.path, name: cmd.name, dir: cmd.dir })
      })
    }
    const req = shared('deck.files.request')
    if (req?.at > this.requestAt) {
      this.requestAt = req.at
      cx.timer.after(0, (cx) => this.reveal(req.path, req.on, cx))
    }
    const rep = shared(FILES_CONFIRM)
    if (rep?.at > this.confirmAt) {
      this.confirmAt = rep.at
      const pending = this.pendingConfirm
      if (pending && rep.token === pending.token) {
        this.pendingConfirm = null
        cx.timer.after(0, (cx) => {
          if (pending.kind === 'delete' && rep.value === 'delete') this.performDelete(pending.entry, cx)
          else if (pending.kind === 'unsaved') {
            if (rep.value === 'discard') pending.action(cx)
            else if (rep.value === 'save') {
              cx.spawn(async (cx) => {
                const ok = await this.preview.save(cx, (p, cx) => this.onFileSaved(p, cx))
                if (ok) pending.action(cx)
              })
            }
          }
        })
      }
    }
  }

  onKey(e, rows, cx) {
    if (this.fileDrag?.started && e.key === 'escape') {
      this.cancelFileDrag()
      cx.stop_propagation()
      cx.notify()
      return
    }
    if (this.op) return
    const i = rows.findIndex((r) => r.e.path === this.sel)
    const cur = rows[i]
    const mod = e.modifiers.platform || e.modifiers.control
    const move = (n) => {
      const r = rows[n]
      if (!r) return
      this.sel = r.e.path
      if (!r.e.dir && this.preview.path && !this.preview.isDirty() && (this.preview.on ?? null) === (this.on ?? null)) {
        this.preview.open(cx, r.e.path, this.on)
      }
      this.scroll.scroll_to_item(n)
    }
    if (e.key === 'down') move(i < 0 ? 0 : Math.min(rows.length - 1, i + 1))
    else if (e.key === 'up') move(Math.max(0, i - 1))
    else if (!cur) return
    else if (e.key === 'right' && cur.e.dir) {
      if (!this.expanded.has(cur.e.path)) this.toggle(cur.e.path, cx, true)
      else if (rows[i + 1]?.depth > cur.depth) move(i + 1)
    } else if (e.key === 'left') {
      if (cur.e.dir && this.expanded.has(cur.e.path)) this.toggle(cur.e.path, cx, false)
      else {
        const up = rows.findIndex((r) => r.e.path === parentDir(cur.e.path))
        if (up >= 0) move(up)
      }
    } else if (e.key === 'enter') cur.e.dir ? this.toggle(cur.e.path, cx) : this.openFile(cur.e.path, cx)
    else if (e.key === 'f2') this.startRename(cur.e, cx)
    else if (e.key === 'c' && mod) this.copy(e.modifiers.alt ? relative(this.root, cur.e.path) : cur.e.path, cx)
    else if (e.key === 'escape' && this.preview.path) this.closePreview(cx)
    else return
    cx.stop_propagation()
    cx.notify()
  }

  // ---- view

  toolbar(t, rows, cx) {
    const root = this.root ?? '/'
    const homeDir = this.on ? this.homes[this.on] : home()
    const createDir = targetCreateDir(this.root, this.sel, rows)
    const createRel = createDir && createDir !== this.root ? `${relative(this.root, createDir)}/` : null
    // The crumbs are mono: each character is 0.6em wide, so what fits is known before drawing.
    const ch = 11.5 * 0.6
    const fixed = 8 + (this.on ? [...this.on].length * 10.5 * 0.6 + 33 : 0)
    // No "/" after the root crumb.
    const sepBefore = (list, i) => i > 0 && list[i - 1]?.path !== '/'
    const measure = (list) => list.reduce((w, c, i) => w + (i ? 2 : 0) + ([...(c?.text ?? '…')].length * ch + 6)
      + (sepBefore(list, i) ? ch + 2 : 0), fixed)
    // Every crumb is shown; a long path scrolls sideways instead of folding into «…».
    const { shown, hidden, tight } = foldCrumbs(pathCrumbs(root, homeDir), Infinity, measure)
    const crumbs = this.editing
      ? div().flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.panel2)
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.pathInput.state()).h_full().font_family(MONO).text_size(11.5).text_color(t.foreground))
      : h_flex().id('crumbs').flex_1().min_w(0).h(28).px(4).gap(2).items_center().rounded(6).overflow_x_scrollbar()
        .font_family(MONO).text_size(11.5).text_color(t.muted).cursor_text().hover((s) => s.bg(t.panel2))
        .tooltip(`${tildify(root, homeDir)}\n${tr('Click to type a path')}`)
        .on_size_change((size, cx) => {
          const w = size.width / (settings().zoom ?? 1)
          if (w !== this.crumbsW) { this.crumbsW = w; cx.notify() }
        })
        .on_click((_e, cx) => {
          this.editing = true
          this.pathError = null
          this.pathInput.set_value(tildify(this.root ?? '', homeDir))
          this.pathInput.focus()
          cx.notify()
        })
        .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); if (this.root) this.rootMenu() })
        .when(Boolean(this.on), (el) => el.child(machineTag(t, this.on).mr(4)))
        .children(shown.flatMap((c, i) => {
          const last = i === shown.length - 1
          const crumb = c
            ? this.crumb(t, `crumb-${c.path}`, c.text, last, tight && last, (cx) => this.goRoot(c.path, cx))
            : this.crumb(t, 'crumb-more', '…', false, false, () => this.openMenu(hidden.map((h) => ({ label: h.text, icon: 'folder', do: { shared: 'deck.files.cmd', value: { op: 'root', path: h.path } } }))))
              .tooltip(hidden.map((h) => h.text).join('/'))
          return [...(sepBefore(shown, i) ? [div().flex_none().text_color(t.dim).child('/')] : []), crumb]
        }))
    return h_flex().h(40).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
      .child(iconButton(t, 'f-up', 'up', tr('Parent folder'), (_e, cx) => this.root && this.root !== '/' && this.goRoot(parentDir(this.root), cx)))
      .child(crumbs)
      .child(iconButton(t, 'f-new-file', 'file-plus', createRel ? tr('New file in {dir}', { dir: createRel }) : tr('New file'),
        (_e, cx) => createDir && this.startCreate(createDir, false, cx), { disabled: !createDir }))
      .child(iconButton(t, 'f-new-folder', 'folder-plus', createRel ? tr('New folder in {dir}', { dir: createRel }) : tr('New folder'),
        (_e, cx) => createDir && this.startCreate(createDir, true, cx), { disabled: !createDir }))
      .child(iconButton(t, 'f-hidden', this.showHidden ? 'eye' : 'eye-off', this.showHidden ? tr('Hide dotfiles') : tr('Show dotfiles'),
        (_e, cx) => { this.showHidden = !this.showHidden; save('files.hidden', this.showHidden); cx.notify() }, { on: this.showHidden }))
      .child(iconButton(t, 'f-refresh', 'refresh', tr('Refresh'), (_e, cx) => this.refresh(cx)))
  }

  /** `shrink`: the current folder's name, truncating once nothing is left to fold. */
  crumb(t, id, text, last, shrink, onPick) {
    return div().id(id).px(3).py(4).rounded(4).cursor_pointer()
      .when(shrink, (el) => el.min_w(0).truncate()).when(!shrink, (el) => el.flex_none())
      .text_color(last ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onPick(cx) })
      .child(text)
  }

  inlineRow(t, depth, isDir, isOpen) {
    const val = this.op?.val ?? ''
    const err = this.op?.error ?? null
    return v_flex().id('f-inline-op').flex_none()
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_mouse_down('right', (_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => {
        if (e.key === 'escape') { cx.stop_propagation(); this.cancelTreeOp(cx) }
      })
      .child(h_flex().h(26).pl(8 + depth * 14).pr(10).gap(6).items_center().bg(t.selected)
        .children(entryLeading(t, isDir, isOpen, val.trim() || 'file'))
        .child(div().flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).border_1()
          .border_color(err ? t.del : t.accent).bg(t.well)
          .child(Input.new(this.opInput.state()).h_full().text_size(12.5).text_color(t.foreground))))
      .when(Boolean(err), (el) => el.child(div().pl(44 + depth * 14).pr(10).py(2).child(mono(t, err, 10.5, t.del))))
  }

  dragBubble(t) {
    const d = this.fileDrag
    if (!d?.started) return null
    const w = this.width ?? 480
    const h = this.height ?? 800
    const ready = Boolean(d.dropDir)
    const flipX = d.x > w - 210
    const flipY = d.y > h - 44
    const badge = fileBadge(d.entry.name, t.light)
    return h_flex().id('f-drag-bubble').absolute().h(26).max_w(220).px(10).gap(6).items_center()
      .rounded_full().bg(t.popover).border_1().border_color(ready ? t.accent : t.line2).shadow_lg()
      .when(flipX, (el) => el.right(Math.max(8, Math.round(w - d.x + 12))))
      .when(!flipX, (el) => el.left(Math.max(8, Math.round(d.x + 14))))
      .when(flipY, (el) => el.top(Math.max(8, Math.round(d.y - 34))))
      .when(!flipY, (el) => el.top(Math.max(8, Math.round(d.y + 12))))
      .child(d.entry.dir
        ? icon('folder', 13).text_color(ready ? t.accent : t.muted)
        : div().font_family(MONO).text_size(8.5).font_bold().text_color(badge.color).child(badge.label))
      .child(div().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(d.entry.name))
  }

  row(t, { e, depth, open }, cx) {
    const mark = this.marks.files.get(e.path)
    const markColor = mark === 'M' ? t.warn : mark === 'A' || mark === 'U' ? t.add : mark === 'D' ? t.del : mark === 'R' ? t.done : t.muted
    const st = e.dir ? this.dirs.get(e.path) : null
    const sel = this.sel === e.path
    const fd = this.fileDrag
    const isDragged = Boolean(fd?.started && (e.path === fd.entry.path || (fd.entry.dir && isPathOrDescendant(e.path, fd.entry.path))))
    const isDropTarget = Boolean(fd?.started && fd.dropDir && fd.dropDir !== this.root && e.path === fd.dropDir)
    const isDropScope = Boolean(fd?.started && fd.dropDir && fd.dropDir !== this.root && e.path.startsWith(fd.dropDir + '/'))
    const bg = isDropTarget ? t.accent + '24' : isDropScope ? t.accent + '10' : sel ? t.selected : '#00000000'
    return h_flex().id(`f-${e.path}`).h(24).flex_none().pl(8 + depth * 14).pr(10).gap(6).items_center()
      .bg(bg).when(!isDropTarget && !isDropScope, (el) => el.hover((s) => s.bg(sel ? t.selected : t.hover)))
      .when(isDropTarget, (el) => el.border_1().border_color(t.accent))
      .when(!isDropTarget && sel && this.keys.is_focused(), (el) => el.border_l(2).border_color(t.accent))
      .when(isDragged, (el) => el.opacity(0.4))
      .on_mouse_down('left', (ev) => { if (!this.op) this.pressRow(e, ev) })
      .on_mouse_move((_ev, cx) => {
        if (this.fileDrag?.started) {
          cx.stop_propagation()
          this.dragOverRow(e, cx)
        }
      })
      .on_click((ev, cx) => {
        cx.stop_propagation()
        if (this.dropped || this.fileDrag?.started) { this.dropped = false; return }
        this.keys.focus()
        this.sel = e.path
        if (e.dir && ev.click_count === 2) this.goRoot(e.path, cx)
        else if (e.dir) this.toggle(e.path, cx)
        else this.openFile(e.path, cx)
        cx.notify()
      })
      .on_mouse_down('right', (_ev, cx) => { cx.stop_propagation(); this.cancelFileDrag(); this.sel = e.path; this.menu(e); cx.notify() })
      .children(entryLeading(t, e.dir, open, e.name))
      .child(div().min_w(0).truncate().text_size(12.5)
        .text_color(isDropTarget ? t.accent : mark === 'M' ? t.warn : mark === 'A' || mark === 'U' ? t.add : mark === 'D' ? t.del : e.hidden ? t.dim : t.fg2)
        .when(mark === 'D', (el) => el.line_through())
        .child(e.name))
      .when(e.link, (el) => el.child(mono(t, '↪', 10)))
      .when(st === 'loading', (el) => el.child(mono(t, '…', 11)))
      .child(div().flex_1())
      .when(isDropTarget, (el) => el.child(mono(t, tr('Move here'), 10, t.accent)))
      .when(!isDropTarget && Boolean(mark), (el) => el.child(div().font_family(MONO).text_size(10.5).font_semibold().text_color(markColor).child(mark)))
      .when(!isDropTarget && !mark && e.dir && this.marks.dirs.has(e.path), (el) => el.child(div().size(6).rounded_full().bg(t.warn).opacity(0.8)))
  }

  /** An ssh terminal's server that herdr can't reach yet: ask before copying hc there. */
  remoteConsent(t, rm) {
    const btn = (id, text, onClick, accent) => h_flex().id(id).h(26).px(12).flex_none().items_center().rounded(6).border_1()
      .border_color(accent ? t.accent : t.line2).font_family(MONO).text_size(11).text_color(accent ? t.accent : t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).child(text)
    return v_flex().size_full().bg(t.chrome).p(16).gap(12)
      .child(div().font_family(MONO).text_size(12).text_color(t.warn).child(`ssh ${rm.host}`))
      .child(div().font_family(MONO).text_size(11).line_height('16px').text_color(t.muted)
        .child(tr('To show the files and git of {host} here, herdr copies its helper (hc, about 8 MB) to your home folder on that server, once. Nothing else changes there.', { host: rm.host })))
      .when(Boolean(this.remoteError), (el) => el.child(div().font_family(MONO).text_size(11).text_color(t.blocked).child(this.remoteError)))
      .child(h_flex().gap(8)
        .child(btn('f-remote-enable', this.remoteBusy ? tr('Enabling…') : tr('Enable {host}', { host: rm.host }), (cx) => this.enableRemote(cx), true))
        .child(btn('f-remote-disconnect', tr('Disconnect'), (cx) => { disconnectRemote(); cx.notify() }, false)))
  }

  enableRemote(cx) {
    if (this.remoteBusy) return
    this.remoteBusy = true
    this.remoteError = null
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        await enableRemote()
      } catch (e) {
        this.remoteError = String(e?.message ?? e)
      } finally {
        this.remoteBusy = false
        cx.notify()
      }
    })
  }

  render(cx) {
    this.sync(cx)
    this.handleShared(cx)
    this.filterInput.sync(cx)
    this.pathInput.sync(cx)
    this.opInput.sync(cx)
    const t = palette()
    const rm = remote()
    if (rm && !rm.enabled) return this.remoteConsent(t, rm)
    const back = rm ? null : disconnectedHere()
    if (back) return v_flex().size_full().bg(t.chrome).p(16).gap(12)
      .child(div().font_family(MONO).text_size(12).text_color(t.warn).child(`ssh ${back}`))
      .child(div().font_family(MONO).text_size(11).text_color(t.muted).child(tr('Disconnected from Deck.')))
      .child(h_flex().child(h_flex().id('f-remote-reconnect').h(26).px(12).flex_none().items_center().rounded(6).border_1()
        .border_color(t.accent).font_family(MONO).text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { reconnectRemote(); cx.notify() }).child(tr('Connect {host}', { host: back }))))
    const rows = this.rows()
    const rootSt = this.root ? this.dirs.get(this.root) : null
    const zoom = settings().zoom ?? 1
    const toastOn = this.toast && Date.now() - this.toastAt < 2000
    const fd = this.fileDrag
    const dropRoot = Boolean(fd?.started && fd.dropDir === this.root)
    const bubble = this.dragBubble(t)
    const creatingInRoot = (this.op?.kind === 'new-file' || this.op?.kind === 'new-folder') && this.op.parent === this.root
    const treeChildren = [
      ...(creatingInRoot ? [this.inlineRow(t, 0, this.op.kind === 'new-folder', false)] : []),
      ...rows.flatMap((r) => {
        const isRenaming = this.op?.kind === 'rename' && this.op.entry.path === r.e.path
        const creatingChild = (this.op?.kind === 'new-file' || this.op?.kind === 'new-folder') && this.op.parent === r.e.path
        const main = isRenaming ? this.inlineRow(t, r.depth, r.e.dir, r.open) : this.row(t, r, cx)
        return creatingChild ? [main, this.inlineRow(t, r.depth + 1, this.op.kind === 'new-folder', false)] : [main]
      }),
    ]
    const tree = v_flex().id('f-tree').flex_1().min_h(0).pt(2).pb(10).overflow_y_scrollbar().track_scroll(this.scroll)
      .track_focus(this.keys).on_key_down((e, cx) => this.onKey(e, rows, cx))
      .when(dropRoot, (el) => el.bg(t.accent + '0c').border_1().border_color(t.accent + '73'))
      .on_mouse_move((_e, cx) => { if (this.fileDrag?.started) this.dragOverRoot(cx) })
      .on_hover((hovered, cx) => { if (!hovered && this.fileDrag?.started) { this.clearDropTarget(); cx.notify() } })
      .on_click((_e, cx) => {
        if (this.dropped) { this.dropped = false; return }
        if (this.sel) { this.sel = null; cx.notify() }
      })
      .on_mouse_down('right', (_e, cx) => { this.cancelFileDrag(); if (this.root) this.rootMenu() })
      .children(treeChildren)
      .when(!this.root, (el) => el.child(div().p(20).child(mono(t, tr('No folder: focus a terminal.'), 12))))
      .when(rootSt === 'loading', (el) => el.child(div().p(20).child(mono(t, tr('Loading…'), 12))))
      .when(Boolean(rootSt?.error), (el) => el.child(div().p(20).child(mono(t, rootSt.error, 12, t.del))))
      .when(Array.isArray(rootSt) && !rows.length && !creatingInRoot, (el) => el.child(div().p(20).child(mono(t, this.filter ? tr('No loaded file matches.') : tr('Empty folder.'), 12))))
    return v_flex().id('deck-files').size_full().min_h(0).bg(t.chrome).text_color(t.foreground).relative()
      .on_size_change((size, cx) => {
        this.width = size.width / zoom
        this.height = size.height / zoom
        cx.notify()
      })
      .on_window_mouse_move((e, cx) => {
        if (this.drag) {
          if (e.pressed_button !== 'left') { this.drag = null; return }
          const max = Math.max(140, (this.height ?? 800) - 180)
          this.previewH = Math.max(140, Math.min(max, this.drag.h - (e.position.y - this.drag.y) / zoom))
          cx.notify()
          return
        }
        if (this.fileDrag) this.dragMoveWindow(e, zoom, cx)
      })
      .on_window_mouse_up('left', (_e, cx) => {
        if (this.drag) { this.drag = null; save('files.previewH', this.previewH) }
        if (this.fileDrag) this.finishFileDrag(cx)
      })
      .child(this.toolbar(t, rows, cx))
      .when(Boolean(this.pathError) && this.editing, (el) => el.child(div().px(12).py(4).child(mono(t, this.pathError, 11, t.del))))
      .child(h_flex().h(28).flex_none().mx(8).my(6).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.line2).bg(t.panel2)
        .child(icon('search', 13).text_color(t.dim))
        .child(div().flex_1().min_w(0).h_full().on_mouse_down('left', (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.filterInput.state()).h_full().text_size(12).text_color(t.foreground)))
        .when(Boolean(this.filter), (el) => el.child(iconButton(t, 'f-clear', 'x', tr('Clear'), (_e, cx) => { this.filter = ''; this.filterInput.set_value(''); cx.notify() }, { size: 18, glyph: 11 })))
        .when(Boolean(this.git?.repo), (el) => el.child(h_flex().id('f-branch').h(20).px(7).gap(5).flex_none().items_center().rounded(6).border_1().border_color(t.line2).bg(t.raised)
          .font_family(MONO).text_size(11).text_color(t.fg2).tooltip(this.git.root)
          .child(icon('branch', 11).text_color(t.accent)).child(div().max_w(120).truncate().child(this.git.branch)))))
      .child(tree)
      .when(Boolean(this.preview.path), (el) => el
        .child(div().id('f-split').h(5).flex_none().cursor_row_resize().border_t(1).border_color(t.border)
          .hover((s) => s.border_color(t.accent))
          .on_mouse_down('left', (e, cx) => { cx.stop_propagation(); this.drag = { y: e.position.y, h: this.previewH } }))
        .child(div().h(this.previewH).flex_none().min_h(0)
          .child(this.preview.render(cx, {
            root: this.root,
            onExpand: (cx) => this.openInTab(this.preview.path, cx),
            onClose: (cx) => this.closePreview(cx),
            onOpen: (p, cx) => this.reveal(p, this.on, cx),
            onSaved: (p, cx) => this.onFileSaved(p, cx),
            // A previewed page's browser stops streaming frames while Files is off screen.
            shown: () => activePanel() === 'files',
          }))))
      .when(Boolean(bubble), (el) => el.child(bubble))
      .when(Boolean(toastOn), (el) => el.child(div().absolute().bottom(14).left(0).right(0).flex().justify_center()
        .child(div().max_w(360).truncate().px(12).py(8).rounded(8).bg(t.foreground).text_color(t.canvas).font_family(MONO).text_size(12).child(this.toast))))
  }
}
