// A file's preview and editor: editable code with line numbers, Markdown rendered or raw, HTML in
// an embedded headless Chromium (CSS and scripts run there) or raw, images and SVG drawn, binaries
// described. Files on another machine are read and saved there. FileTab shows one in a tab of the
// work area (Files' "Open in a tab").
import { div, image } from 'gpui-kit'
import { h_flex, v_flex, Editor, EditorState, TextView } from 'gpui-base'
import { readTextFile, exec, appHome, settings, run, notify, spaces, panes, shared, setShared, checking } from 'herdr'
import { palette, MONO, iconButton, seg, mono, emptyBox, tr } from './ui.js'
import { openUnsavedDialog } from './confirm.js'
import { selectTab } from './nav.js'
import { BrowserTab } from './browser.js'
import { fileUrl } from './lib/browser.js'
import { basename, parentDir, relative, fileKind, langOf, bytes, extname } from './lib/format.js'
import { writeFileText, utf8ByteLength, remapPath, isPathOrDescendant } from './lib/fileops.js'

const MAX_TEXT = 400_000
// Travels back as base64 in one argument: keep it well under ARG_MAX (1 MiB on macOS).
const MAX_REMOTE_IMAGE = 384 * 1024

const themeKey = (t) => `${t.background}:${t.accent}`

function saveReason(msg) {
  return ({
    'Cannot start saving this file': tr('Cannot start saving this file'),
    'Cannot create temp file': tr('Cannot create temp file'),
    'Write failed': tr('Write failed'),
    'Cannot finish saving this file': tr('Cannot finish saving this file'),
  })[msg] ?? msg
}

function syntax(t) {
  return {
    keyword: t.ansi5, string: t.ansi10, comment: t.dim, function: t.ansi4, type: t.ansi11, number: t.ansi3,
    constant: t.ansi3, boolean: t.ansi3, variable: t.foreground, operator: t.muted, punctuation: t.muted, 'string.escape': t.ansi14,
    heading: t.foreground, strong: t.foreground, emphasis: t.fg2, code: t.ansi10, quote: t.muted, list: t.accent, link: t.accent,
  }
}

function hash(s) {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h.toString(16)
}

/** "../a.md" from a file's folder → an absolute path. */
export function resolveFrom(file, rel) {
  const parts = parentDir(file).split('/')
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/') || '/'
}

export class Preview {
  constructor() {
    this.path = null
    this.on = null
    this.mode = 'rendered'
    this.wrap = false
    this.oldCodes = []
    this.codeThemeKey = null
    this.remakingCode = false
    this.text = null
    this.savedText = null
    this.editable = false
    this.saving = false
    this.saveSeq = 0
    this.picRev = 0
    // An HTML file in "Rendered" mode is drawn by a headless Chromium of its own (see startBrowser).
    this.browser = null
    this.visible = true
    this.gone = false
  }

  isDirty() {
    return Boolean(this.editable && this.text !== null && this.savedText !== null && this.text !== this.savedText)
  }

  codeLang() {
    return this.kind === 'markdown' ? 'markdown' : this.kind === 'svg' ? 'xml' : langOf(this.path)
  }

  release() {
    for (const c of [...this.oldCodes, this.code]) c?.release()
    this.oldCodes = []
    this.code = null
    this.codeThemeKey = null
    this.remakingCode = false
  }

  disposeBrowser() {
    const b = this.browser
    this.browser = null
    b?.close()
  }

  close() {
    this.gone = true
    this.saveSeq++
    this.disposeBrowser()
    this.release()
    this.path = null
    this.on = null
    this.text = null
    this.savedText = null
    this.editable = false
    this.saving = false
  }

  /** Opens a file (absolute; `on`: its machine; `focus`: open straight into raw editor and focus). */
  open(cx, path, on, { focus = false } = {}) {
    if (this.path === path && (this.on ?? null) === (on ?? null) && !this.error) {
      if (focus && this.code) {
        this.setMode(cx, 'raw')
        this.code.focus()
      }
      return
    }
    this.saveSeq++
    this.release()
    this.disposeBrowser()
    this.gone = false
    const kind = fileKind(path)
    Object.assign(this, {
      path,
      on: on ?? null,
      kind,
      text: null,
      savedText: null,
      editable: false,
      saving: false,
      size: null,
      error: null,
      picture: null,
      loading: true,
    })
    if (focus || (kind !== 'markdown' && kind !== 'html' && kind !== 'svg')) this.mode = 'raw'
    else this.mode = 'rendered'
    cx.spawn(async (cx) => {
      try {
        const r = await exec('wc', ['-c', path], { on })
        if (this.path !== path) return
        this.size = Number(r.stdout.trim().split(/\s+/)[0]) || 0
        if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Cannot read this file'))
        if (this.kind === 'image' || this.kind === 'svg') await this.loadPicture(path, on)
        if (this.kind !== 'image' && this.kind !== 'binary') {
          if (this.size > 1024 * 1024) throw new Error(tr('Too large to preview ({size})', { size: bytes(this.size) }))
          const text = await readTextFile(path, { on })
          if (this.path !== path) return
          if (text === null) throw new Error(tr('This file is no longer there'))
          if (text.includes('\0')) {
            this.kind = 'binary'
            this.editable = false
          } else if (text.length > MAX_TEXT) {
            this.editable = false
            this.savedText = null
            this.setText(text.slice(0, MAX_TEXT) + `\n${tr('… (truncated)')}`)
          } else {
            this.editable = true
            this.savedText = text
            this.setText(text)
            if (focus && this.code && !this.gone) this.code.focus()
          }
        }
        if (this.kind === 'html' && this.mode === 'rendered' && !this.gone) this.startBrowser(cx, path, on)
      } catch (e) {
        if (this.path === path) this.error = String(e?.message ?? e)
      } finally {
        if (this.path === path) this.loading = false
        cx.notify()
      }
    })
    cx.notify()
  }

  /** Updates the open file's path, kind and syntax after a tree rename without closing or dropping edits. */
  renamePath(oldPath, newPath, cx) {
    if (!this.path) return
    const next = remapPath(this.path, oldPath, newPath)
    if (next === this.path) return
    const prevLang = this.codeLang()
    const nextKind = fileKind(next)
    this.path = next
    this.kind = nextKind
    const renderable = nextKind === 'markdown' || nextKind === 'html' || nextKind === 'svg'
    if (!renderable && this.mode === 'rendered') {
      this.disposeBrowser()
      this.mode = 'raw'
    } else if (nextKind !== 'html' && this.browser) {
      this.disposeBrowser()
    }
    if (this.code && this.codeLang() !== prevLang) {
      this.rebuildCode(palette())
    }
    cx.notify()
  }

  /**
   * Draws this HTML file with a headless Chromium of its own: a page's CSS and scripts only mean
   * anything to a real engine. The page is not readable as text, so the browser keeps the file
   * itself (file://), on the machine it lives on. Closing the preview stops it.
   */
  startBrowser(cx, path, on) {
    if (this.browser) return
    const id = `pv-${hash(`${on ?? ''}:${path}`)}-${Date.now().toString(36)}`
    this.browser = new BrowserTab(cx, {
      id,
      on: on ?? null,
      url: fileUrl(path),
      embedded: true,
      shown: () => this.visible !== false && !this.gone,
    })
  }

  makeCode(t) {
    this.codeThemeKey = themeKey(t)
    const code = EditorState.new({
      language: this.codeLang(),
      readonly: !this.editable,
      value: this.text ?? '',
      soft_wrap: this.wrap,
      font_family: settings().font_family,
      syntax: syntax(t),
    })
    if (this.editable) {
      code.on('change', (_e, cx) => {
        if (this.code !== code) return
        const v = code.value()
        if (v !== this.text) {
          this.text = v
          cx.notify()
        }
      })
    }
    this.code = code
  }

  rebuildCode(t) {
    const sel = this.code ? this.code.selected_range() : null
    if (this.code) {
      this.text = this.code.value()
      this.oldCodes.push(this.code)
    }
    this.makeCode(t)
    if (sel && this.code) {
      try { this.code.set_selected_range(sel) } catch {}
    }
  }

  setText(text) {
    this.text = text
    this.makeCode(palette())
  }

  /** Rebuilds the EditorState outside render() when dark/light theme or accent changes, keeping edits and cursor. */
  syncCode(cx, t) {
    if (checking() || !this.code || this.text === null || this.remakingCode) return
    if (this.codeThemeKey === themeKey(t)) return
    this.remakingCode = true
    const path = this.path
    cx.spawn(async (cx) => {
      this.remakingCode = false
      if (this.path !== path || this.text === null) return
      this.rebuildCode(palette())
      cx.notify()
    })
  }

  /** Saves unsaved edits to disk (local or remote) and keeps the file open in place. */
  async save(cx, onSaved) {
    if (checking()) return false
    if (!this.path || !this.editable || this.saving) return !this.isDirty()
    const next = this.code ? this.code.value() : (this.text ?? '')
    this.text = next
    if (next === this.savedText) return true
    const target = this.path
    const on = this.on
    const seq = ++this.saveSeq
    this.saving = true
    cx.notify()
    try {
      const res = await writeFileText(exec, target, next, { on })
      if (this.saveSeq !== seq || this.gone) return false
      if (this.path !== target) {
        this.saving = false
        cx.notify()
        return false
      }
      this.savedText = next
      this.size = res.size
      this.saving = false
      if (this.kind === 'svg') {
        this.picRev++
        await this.loadPicture(target, on).catch(() => {})
      } else if (this.kind === 'html' && this.mode === 'rendered' && this.browser && !this.browser.loadingPage) {
        this.browser.reloadOrStop(cx)
      }
      onSaved?.(target, cx)
      cx.notify()
      return true
    } catch (e) {
      if (this.saveSeq === seq && !this.gone) {
        this.saving = false
        cx.notify()
      }
      notify({
        title: tr("Couldn't save {name}", { name: basename(target) }),
        body: saveReason(String(e?.message ?? e)),
        level: 'error',
      })
      return false
    }
  }

  /** image() draws only from Herdr's folder: copy the picture there first. */
  async loadPicture(path, on) {
    const dir = `${appHome()}/data/deck/preview`
    const name = `${hash(`${on ?? ''}:${path}`)}-${this.size}-${this.picRev}.${extname(path) || 'img'}`
    const dest = `${dir}/${name}`
    if (!on) {
      const r = await exec('sh', ['-c', 'mkdir -p "$1" && cp "$2" "$3"', 'deck', dir, path, dest])
      if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Cannot copy the picture'))
    } else {
      if (this.size > MAX_REMOTE_IMAGE) throw new Error(tr('Pictures on {machine} preview up to {max} (this one is {size})', { machine: on, max: bytes(MAX_REMOTE_IMAGE), size: bytes(this.size) }))
      // From stdin: macOS base64 takes no file argument (it wants -i), GNU's takes no -i.
      const b = await exec('sh', ['-c', 'base64 < "$1"', 'deck', path], { on })
      if (b.code !== 0) throw new Error(b.stderr.trim() || tr('Cannot read the picture'))
      const r = await exec('sh', ['-c', 'mkdir -p "$1" && printf %s "$2" | base64 -d > "$3"', 'deck', dir, b.stdout.replace(/\s+/g, ''), dest])
      if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Cannot keep the picture'))
    }
    if (this.path === path) this.picture = `data/deck/preview/${name}`
  }

  toggleWrap(cx) {
    this.wrap = !this.wrap
    this.code?.set_soft_wrap(this.wrap)
    cx.notify()
  }

  /** Rendered / Raw. An HTML page needs a browser to render, so leaving Rendered stops it. */
  setMode(cx, mode) {
    if (this.mode === mode) return
    this.mode = mode
    if (mode === 'raw') this.disposeBrowser()
    else if (this.kind === 'html' && this.path && !this.loading && !this.error) this.startBrowser(cx, this.path, this.on)
    cx.notify()
  }

  body(t, cx, onOpen) {
    if (this.error) return emptyBox(t, tr("Can't open this file"), this.error)
    if (this.loading) return div().p(24).child(mono(t, tr('Loading…'), 12))
    const rendered = this.mode === 'rendered'
    if (this.kind === 'image' || (this.kind === 'svg' && rendered)) {
      return div().size_full().flex().items_center().justify_center().p(16).bg(t.canvas)
        .child(this.picture ? image(this.picture).max_w('100%').max_h('100%') : mono(t, tr('No picture'), 12))
    }
    if (this.kind === 'binary') {
      const size = bytes(this.size ?? 0)
      return emptyBox(t, tr('Binary file'), this.on ? tr('{size} · no text preview', { size }) : tr('{size} · no text preview · open it with its app', { size }))
    }
    if (this.kind === 'markdown' && rendered) {
      return v_flex().id('pv-md').size_full().overflow_y_scrollbar().px(22).pt(18).pb(40)
        .child(TextView.markdown(`md-${this.path}`, this.text ?? '').selectable(true)
          .on_link_click((url, cx) => {
            if (/^[a-z][a-z0-9+.-]*:/i.test(url)) cx.open_url(url)
            else if (!url.startsWith('#')) onOpen(resolveFrom(this.path, url.split('#')[0]), cx)
          }))
    }
    if (this.kind === 'html' && rendered) {
      if (!this.browser) return emptyBox(t, tr('Waiting for first frame…'), this.on ? tr('Rendering on {machine}', { machine: this.on }) : tr('Rendering on this computer'))
      return div().id('pv-html').size_full().min_h(0).bg(t.canvas).child(this.browser.render(cx))
    }
    if (!this.code) return div()
    const s = settings()
    return Editor.new(this.code).font_family(s.font_family).text_size(Math.max(11, (s.font_size ?? 13) - 1)).size_full()
  }

  /** `onExpand`: in the side panel, moves the file to a tab; without it (in a tab) the close button closes the tab. */
  render(cx, { root, onExpand, onClose, onOpen, onSaved, shown }) {
    if (!this.path) return div()
    const t = palette()
    this.syncCode(cx, t)
    this.visible = shown ? Boolean(shown()) : true
    const dirty = this.isDirty()
    const renderable = this.kind === 'markdown' || this.kind === 'html' || this.kind === 'svg'
    const dir = relative(root ?? '', parentDir(this.path))
    const kind = this.kind === 'text' ? langOf(this.path) : { markdown: tr('Markdown'), html: 'HTML', svg: 'SVG', image: tr('image'), binary: tr('binary') }[this.kind] ?? this.kind
    const shownSize = dirty ? utf8ByteLength(this.text) : this.size
    const meta = [dir === '.' ? null : dir, shownSize !== null ? bytes(shownSize) : null, kind].filter(Boolean).join(' · ')
    const wrapOn = !renderable || this.mode === 'raw'
    const page = this.kind === 'html' && this.mode === 'rendered' && Boolean(this.browser)
    const saveTip = this.saving
      ? tr('Saving…')
      : !this.editable
        ? tr('Read-only')
        : dirty
          ? tr('Save (⌘S)')
          : tr('No unsaved changes')
    return v_flex().id('preview').size_full().min_h(0).bg(t.surface)
      .on_key_down((e, cx) => {
        const mod = e.modifiers.platform || e.modifiers.control
        if (mod && e.key === 's') {
          cx.stop_propagation()
          if (dirty && !this.saving) cx.spawn(async (cx) => { await this.save(cx, onSaved) })
        }
      })
      .child(h_flex().h(36).flex_none().pl(12).pr(6).gap(8).items_center().border_b(1).border_color(t.border)
        .child(h_flex().flex_none().max_w(220).gap(6).items_center()
          .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(basename(this.path)))
          .when(dirty, (el) => el.child(div().size(6).flex_none().rounded_full().bg(t.accent).tooltip(tr('Unsaved changes')))))
        .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.dim).child(meta))
        .when(renderable, (el) => el.child(seg(t, 'pv-mode', [{ value: 'rendered', label: tr('Rendered') }, { value: 'raw', label: tr('Raw') }], this.mode,
          (v, cx) => { this.setMode(cx, v) })))
        .when(page, (el) => el.child(iconButton(t, 'pv-reload', 'refresh', tr('Reload'), (_e, cx) => this.browser?.reloadOrStop(cx))))
        .when(wrapOn && Boolean(this.code), (el) => el.child(iconButton(t, 'pv-wrap', 'wrap', tr('Wrap lines'), (_e, cx) => this.toggleWrap(cx), { on: this.wrap })))
        .child(iconButton(t, 'pv-save', 'save', saveTip, (_e, cx) => { cx.spawn(async (cx) => { await this.save(cx, onSaved) }) }, { disabled: !dirty || this.saving, highlight: dirty && !this.saving }))
        .when(Boolean(onExpand), (el) => el.child(iconButton(t, 'pv-tab', 'max', tr('Open in a tab'), (_e, cx) => onExpand(cx))))
        .child(iconButton(t, 'pv-close', 'x', onExpand ? tr('Close preview (Esc)') : tr('Close tab'), (_e, cx) => onClose(cx))))
      .child(div().flex_1().min_h(0).relative().child(this.body(t, cx, onOpen)))
  }
}

// Which file each file tab was opened for, by "space\0tab name": a mod pane isn't told its own tab.
const FILE_TABS = 'deck.fileTabs'
const FILE_EVENTS = 'deck.files.event'
const FILETAB_CONFIRM = 'deck.filetab.confirm'

/** Keeps the open-file-tab registry in sync when a file or parent folder is renamed or deleted. */
export function syncFileTabPaths(op, path, on, newPath = null) {
  const known = shared(FILE_TABS)
  if (!known || typeof known !== 'object') return
  const next = {}
  let changed = false
  for (const [k, v] of Object.entries(known)) {
    if (!v || (v.on ?? null) !== (on ?? null)) { next[k] = v; continue }
    if (op === 'deleted' && isPathOrDescendant(v.path, path)) { changed = true; continue }
    if (op === 'renamed' && newPath && isPathOrDescendant(v.path, path)) {
      next[k] = { ...v, path: remapPath(v.path, path, newPath) }
      changed = true
      continue
    }
    next[k] = v
  }
  if (changed) setShared(FILE_TABS, next)
}

/** Shows a file in a tab of the active space: its tab when one is open, else a new one. */
export function openFileTab(path, on, root) {
  const space = spaces().find((s) => s.active)
  const tabs = space?.tabs ?? []
  const known = shared(FILE_TABS) ?? {}
  const holds = (tab) => panes().some((p) => p.tab === tab.id && p.mod === 'deck')
  const same = (f) => f && f.path === path && (f.on ?? null) === (on ?? null)
  const open = tabs.find((tb) => holds(tb) && same(known[`${space?.id}\0${tb.name}`]))
  if (open) return selectTab(open.id)
  // Another file with this name is open: name the folder too.
  const taken = tabs.some((tb) => tb.name === basename(path) && holds(tb))
  const name = taken ? `${basename(path)} · ${basename(parentDir(path))}` : basename(path)
  setShared(FILE_TABS, Object.fromEntries([...Object.entries(known), [`${space?.id}\0${name}`, { path, on: on ?? null }]].slice(-50)))
  run('tab.new', { name, mod: 'deck', props: { part: 'file', path, on: on ?? null, root, space: space?.id ?? null, tabName: name } })
}

/** A tab whose only pane shows one file: props { path, on, root }. A linked file opens in a tab of its own. */
export class FileTab {
  constructor(cx, p) {
    this.p = { ...p }
    this.preview = new Preview()
    this.eventAt = shared(FILE_EVENTS)?.at ?? 0
    this.confirmAt = shared(FILETAB_CONFIRM)?.at ?? 0
    this.confirmToken = null
    if (p.path) this.preview.open(cx, p.path, p.on ?? null)
  }

  close() {
    this.preview.close()
  }

  /** Finds this FileTab's own tab id so background events never close an unrelated active tab. */
  findTabId() {
    const holds = (tab) => panes().some((p) => p.tab === tab.id && p.mod === 'deck')
    const all = spaces()
    const targetSpace = this.p.space ? all.find((s) => s.id === this.p.space) : null
    if (targetSpace && this.p.tabName) {
      const hit = targetSpace.tabs.find((tb) => tb.name === this.p.tabName && holds(tb))
      if (hit) return hit.id
    }
    const known = shared(FILE_TABS) ?? {}
    const on = this.p.on ?? null
    for (const s of all) {
      if ((s.machine ?? null) !== on) continue
      for (const tb of s.tabs) {
        if (!holds(tb)) continue
        const rec = known[`${s.id}\0${tb.name}`]
        if (rec && rec.path === this.p.path && (rec.on ?? null) === on) return tb.id
      }
    }
    return null
  }

  closeOwnTab(allowActiveFallback = false) {
    const id = this.findTabId()
    if (id) run('tab.close', { id })
    else if (allowActiveFallback) run('tab.close')
  }

  handleShared(cx) {
    const ev = shared(FILE_EVENTS)
    if (ev?.at > this.eventAt) {
      this.eventAt = ev.at
      const on = this.p.on ?? null
      if ((ev.on ?? null) === on && this.p.path && isPathOrDescendant(this.p.path, ev.path)) {
        cx.timer.after(0, (cx) => {
          if (ev.op === 'deleted') {
            const id = this.findTabId()
            if (id) run('tab.close', { id })
            else {
              this.preview.error = tr('This file is no longer there')
              this.preview.editable = false
              cx.notify()
            }
          } else if (ev.op === 'renamed' && ev.newPath) {
            this.p.path = remapPath(this.p.path, ev.path, ev.newPath)
            this.preview.renamePath(ev.path, ev.newPath, cx)
          }
        })
      }
    }
    const rep = shared(FILETAB_CONFIRM)
    if (rep?.at > this.confirmAt) {
      this.confirmAt = rep.at
      if (this.confirmToken && rep.token === this.confirmToken) {
        this.confirmToken = null
        cx.timer.after(0, (cx) => {
          if (rep.value === 'discard') this.closeOwnTab(true)
          else if (rep.value === 'save') {
            cx.spawn(async (cx) => {
              const ok = await this.preview.save(cx, (p) => this.onSaved(p))
              if (ok) this.closeOwnTab(true)
            })
          }
        })
      }
    }
  }

  onSaved(path) {
    const on = this.p.on ?? null
    notify({
      title: on ? tr('Saved {name} on {machine}', { name: basename(path), machine: on }) : tr('Saved {name}', { name: basename(path) }),
      level: 'success',
      timeout: 1800,
    })
    setShared('deck.files.cmd', { op: 'refresh-git', at: Date.now() })
  }

  requestClose() {
    if (!this.preview.isDirty()) return this.closeOwnTab(true)
    this.confirmToken = `ft-${Date.now().toString(36)}`
    openUnsavedDialog({
      path: this.p.path,
      on: this.p.on ?? null,
      body: tr('Save your changes before closing this tab?'),
      replyKey: FILETAB_CONFIRM,
      token: this.confirmToken,
    })
  }

  render(cx) {
    this.handleShared(cx)
    const t = palette()
    const on = this.p.on ?? null
    if (!this.p.path) return v_flex().size_full().bg(t.surface).child(emptyBox(t, tr('No file')))
    return v_flex().id('deck-file-tab').size_full().min_h(0).bg(t.surface)
      .child(this.preview.render(cx, {
        root: this.p.root,
        // The button is in this tab's pane, so this tab is the one on show.
        onClose: () => this.requestClose(),
        onOpen: (path) => openFileTab(path, on, this.p.root),
        onSaved: (path) => this.onSaved(path),
      }))
  }
}
