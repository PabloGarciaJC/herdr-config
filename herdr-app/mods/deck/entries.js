// Deck settings › Agent entries: per-machine built-in detection (claude, codex, antigravity),
// command/name/icon overrides, and user-defined custom agent entries with custom icons.
import { div, svg } from 'gpui-kit'
import { h_flex, v_flex, Input } from 'gpui-base'
import { machines, spaces, knownAgents, shared, setShared, pickFiles, exec, appHome, notify, window, checking } from 'herdr'
import { MONO, icon, iconButton, label, mono, seg, tile, iconSpecTile, machineColor, machineOnline, load, save, tr, Field, agentEntriesConfig } from './ui.js'
import { osKind, extname } from './lib/format.js'
import {
  AGENT_ENTRIES_KEY,
  ICON_COLORS,
  ICON_PRESETS,
  builtinDef,
  contrastFg,
  hasValidCommand,
  isHexColor,
  machineKey,
  makeCustomEntryId,
  parseCommand,
  resolveMachineEntries,
  shortHash,
  machineCustomSummary,
  setBuiltinOverride,
  resetBuiltinOverride,
  upsertCustomEntry,
  deleteCustomEntry,
  copyCustomEntry,
  resetMachineConfig,
} from './lib/entries.js'

const KNOWN_CACHE = 'new-menu.agents'
const TEXT_CHIPS = ['CC', 'TC', 'AG', '⚡', 'π', 'AI']
const ALLOWED_ICON_EXT = new Set(['svg', 'png', 'jpg', 'jpeg', 'webp', 'ico'])

function machineList() {
  const remotes = machines().map((m) => m.name).filter(Boolean)
  for (const s of spaces()) if (s.machine && !remotes.includes(s.machine)) remotes.push(s.machine)
  return [null, ...remotes]
}

export class AgentEntriesSection {
  constructor(initialMachine = null) {
    this.machine = initialMachine || null
    this.os = load('spaces.os', {})
    this.askedOs = new Set()
    this.askedKnown = new Set()
    this.scanning = false
    this.editor = null
    this.closed = false
  }

  close() {
    this.closed = true
    this.closeEditor()
  }

  closeEditor() {
    if (!this.editor) return
    this.editor.cmdField.release()
    this.editor.nameField.release()
    this.editor.textField.release()
    this.editor.colorField.release()
    this.editor = null
  }

  osOf(m, cx) {
    if (!m) return window()?.platform ?? ''
    if (!(m in this.os) && !this.askedOs.has(m) && machineOnline(m) && !checking()) {
      this.askedOs.add(m)
      cx.spawn(async (cx) => {
        const r = await exec('uname', ['-s'], { on: m }).catch(() => null)
        if (this.closed || r?.code !== 0) return
        this.os = { ...this.os, [m]: r.stdout.trim() }
        save('spaces.os', this.os)
        cx.notify()
      })
    }
    return this.os[m] ?? ''
  }

  knownFor(m, cx) {
    const mk = machineKey(m)
    const cached = shared(KNOWN_CACHE)?.[mk]
    if (Array.isArray(cached)) return cached
    if (!this.askedKnown.has(mk) && machineOnline(m) && !checking()) {
      this.askedKnown.add(mk)
      cx.spawn(async (cx) => {
        try {
          const list = await knownAgents({ on: m })
          if (this.closed) return
          const prev = shared(KNOWN_CACHE)
          setShared(KNOWN_CACHE, { ...(prev && typeof prev === 'object' ? prev : {}), [mk]: list })
        } catch {
          // Leave askedKnown marked so failed probes don't spin; Re-detect retries explicitly.
        } finally {
          if (!this.closed) cx.notify()
        }
      })
    }
    return []
  }

  redetect(cx) {
    if (this.scanning || !machineOnline(this.machine) || checking()) return
    const m = this.machine
    const mk = machineKey(m)
    this.askedKnown.add(mk)
    const labelName = m ?? tr('This computer')
    this.scanning = true
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({ on: m })
        if (this.closed) return
        const prev = shared(KNOWN_CACHE)
        setShared(KNOWN_CACHE, { ...(prev && typeof prev === 'object' ? prev : {}), [mk]: list })
        const detected = resolveMachineEntries(m, list, agentEntriesConfig()).filter((e) => e.source === 'builtin' && e.detected).length
        notify({ title: tr('Detected {n} built-in agents on {machine}', { n: detected, machine: labelName }), level: 'success', timeout: 2400 })
      } catch {
        if (!this.closed) notify({ title: tr('Could not check installed agents'), level: 'warning', timeout: 2600 })
      } finally {
        this.scanning = false
        if (!this.closed) cx.notify()
      }
    })
  }

  selectMachine(m, cx) {
    if (this.machine === m) return
    this.closeEditor()
    this.machine = m
    cx.notify()
  }

  updateConfig(next) {
    setShared(AGENT_ENTRIES_KEY, next)
  }

  toggleEntry(entry, cx) {
    const cfg = agentEntriesConfig()
    if (entry.source === 'builtin') {
      this.updateConfig(setBuiltinOverride(cfg, this.machine, entry.builtinKey, { enabled: !entry.enabled }))
    } else {
      this.updateConfig(upsertCustomEntry(cfg, this.machine, {
        id: entry.id,
        name: entry.name,
        command: entry.command,
        protocol: entry.protocol,
        icon: entry.iconSpec,
        enabled: !entry.enabled,
      }))
    }
    cx.notify()
  }

  resetBuiltin(entry, cx) {
    this.updateConfig(resetBuiltinOverride(agentEntriesConfig(), this.machine, entry.builtinKey))
    notify({ title: tr('Reset {name} to default', { name: entry.defaultName }), level: 'info', timeout: 2000 })
    if (this.editor?.id === entry.id) this.closeEditor()
    cx.notify()
  }

  removeCustom(entry, cx) {
    this.updateConfig(deleteCustomEntry(agentEntriesConfig(), this.machine, entry.id))
    notify({ title: tr('Removed {name}', { name: entry.name }), level: 'info', timeout: 2000 })
    if (this.editor?.id === entry.id) this.closeEditor()
    cx.notify()
  }

  openEditor(mode, entry, cx) {
    if (mode !== 'custom-new' && this.editor?.id === entry?.id) {
      this.closeEditor()
      return cx.notify()
    }
    if (mode === 'custom-new' && this.editor?.mode === 'custom-new') {
      this.closeEditor()
      return cx.notify()
    }
    this.closeEditor()

    const isBuiltin = mode === 'builtin'
    const def = isBuiltin ? builtinDef(entry.builtinKey) : null
    const spec = entry?.iconSpec ?? null
    const defaultColor = def?.defaultColor ?? '#7c6cf2'
    const iconMode = isBuiltin && !spec ? 'default' : (spec?.kind ?? 'preset')
    const color = spec?.color ?? defaultColor
    const preset = spec?.kind === 'preset' ? spec.preset : (def?.defaultPreset ?? 'sparkles')
    const text = spec?.kind === 'text' ? spec.text : ((entry?.name || 'AI').slice(0, 2).toUpperCase())
    const imagePath = spec?.kind === 'image' ? spec.path : ''

    const notifyChange = (_e, cx) => cx.notify()
    const cmdField = new Field(isBuiltin ? 'e.g. cc, tclaude, or claude --model opus' : 'e.g. opencode, aider --architect, ~/bin/my-agent')
      .on('change', notifyChange)
    cmdField.set_value(entry?.command ?? '')

    const nameField = new Field('e.g. Claude (Company)').on('change', notifyChange)
    nameField.set_value(entry?.name ?? '')

    const textField = new Field('CC').on('change', notifyChange)
    textField.set_value(text)

    const colorField = new Field('#7c6cf2').on('change', (_e, cx) => {
      const v = colorField.value().trim()
      if (this.editor && isHexColor(v)) this.editor.color = v
      cx.notify()
    })
    colorField.set_value(color)

    this.editor = {
      mode,
      id: mode === 'custom-new' ? '__new__' : entry.id,
      entry,
      protocol: entry?.protocol ?? 'generic',
      iconMode,
      preset,
      imagePath,
      color,
      pickingImage: false,
      cmdField,
      nameField,
      textField,
      colorField,
    }
    cmdField.focus()
    cx.notify()
  }

  editorIconSpec(ed) {
    if (ed.mode === 'builtin' && ed.iconMode === 'default') return null
    if (ed.iconMode === 'image' && ed.imagePath) return { kind: 'image', path: ed.imagePath, color: ed.color }
    if (ed.iconMode === 'text') {
      const text = ed.textField.value().trim() || (ed.nameField.value().trim().slice(0, 2).toUpperCase()) || '?'
      return { kind: 'text', text, color: ed.color }
    }
    return { kind: 'preset', preset: ed.preset, color: ed.color }
  }

  pickIconImage(cx) {
    const ed = this.editor
    if (!ed || ed.pickingImage || checking()) return
    ed.pickingImage = true
    cx.notify()
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFiles({ prompt: tr('Choose icon'), multiple: false })
        const src = picked?.[0]
        if (!src || this.closed || this.editor !== ed) return
        const ext = extname(src).toLowerCase()
        if (!ALLOWED_ICON_EXT.has(ext)) {
          notify({ title: tr('Choose a PNG, SVG, JPG or WebP image'), level: 'warning', timeout: 2600 })
          return
        }
        const dir = `${appHome()}/data/deck/agent-icons`
        const name = `${shortHash(src)}-${Date.now().toString(36)}.${ext}`
        const dest = `${dir}/${name}`
        const r = await exec('sh', ['-c', 'mkdir -p "$1" && cp "$2" "$3"', 'deck', dir, src, dest])
        if (r.code !== 0) throw new Error(r.stderr.trim() || tr('Cannot copy the picture'))
        if (this.closed || this.editor !== ed) return
        ed.imagePath = `data/deck/agent-icons/${name}`
        ed.iconMode = 'image'
      } catch (e) {
        if (!this.closed) notify({ title: tr('Cannot copy the picture'), body: String(e?.message ?? e), level: 'error', timeout: 3000 })
      } finally {
        if (this.editor === ed) ed.pickingImage = false
        if (!this.closed) cx.notify()
      }
    })
  }

  saveEditor(cx) {
    const ed = this.editor
    if (!ed) return
    const cmd = ed.cmdField.value().trim()
    const name = ed.nameField.value().trim() || ed.entry?.defaultName || ''
    if (!hasValidCommand(cmd) || !name) return
    const cfg = agentEntriesConfig()
    const iconSpec = this.editorIconSpec(ed)

    if (ed.mode === 'builtin') {
      const e = ed.entry
      const cmdChanged = cmd !== e.defaultCommand
      const nextEnabled = !e.detected && cmdChanged ? true : e.enabled
      const defaultEnabled = e.detected || cmdChanged
      this.updateConfig(setBuiltinOverride(cfg, this.machine, e.builtinKey, {
        command: cmdChanged ? cmd : undefined,
        name: name !== e.defaultName ? name : undefined,
        icon: iconSpec ?? undefined,
        enabled: nextEnabled !== defaultEnabled ? nextEnabled : undefined,
      }))
      notify({ title: tr('Saved {name}', { name }), level: 'success', timeout: 2000 })
    } else if (ed.mode === 'custom-edit') {
      this.updateConfig(upsertCustomEntry(cfg, this.machine, {
        id: ed.entry.id,
        name,
        command: cmd,
        protocol: ed.protocol,
        icon: iconSpec ?? { kind: 'preset', preset: ed.preset, color: ed.color },
        enabled: ed.entry.enabled,
      }))
      notify({ title: tr('Saved {name}', { name }), level: 'success', timeout: 2000 })
    } else {
      this.updateConfig(upsertCustomEntry(cfg, this.machine, {
        id: makeCustomEntryId(),
        name,
        command: cmd,
        protocol: ed.protocol,
        icon: iconSpec ?? { kind: 'preset', preset: ed.preset, color: ed.color },
        enabled: true,
      }))
      notify({ title: tr('Added {name}', { name }), level: 'success', timeout: 2000 })
    }
    this.closeEditor()
    cx.notify()
  }

  badge(t, text, tone = 'dim') {
    const fg = tone === 'accent' ? t.accent : tone === 'ok' ? t.add : t.muted
    const bg = tone === 'accent' ? t.accent + '22' : tone === 'ok' ? t.add + '1c' : t.inset
    const bd = tone === 'accent' ? t.accent + '52' : tone === 'ok' ? t.add + '40' : t.line2
    return h_flex().h(17).px(6).flex_none().items_center().rounded(4).border_1().border_color(bd).bg(bg)
      .font_family(MONO).text_size(10).font_medium().text_color(fg).child(text)
  }

  toggleSwitch(t, id, on, tip, onClick) {
    return h_flex().id(id).w(30).h(17).p(2).flex_none().items_center().rounded_full().cursor_pointer()
      .bg(on ? t.accent : t.line2)
      .when(on, (el) => el.justify_end())
      .tooltip(tip)
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(cx) })
      .child(div().size(13).rounded_full().bg(on ? t.accent_foreground : t.muted))
  }

  inputBox(t, field, { prefix = '', monoFont = false, width = 0 } = {}) {
    const box = h_flex().h(30).px(8).gap(6).items_center().rounded(7).border_1().border_color(t.line2).bg(t.well)
    if (width) box.w(width).flex_none()
    else box.flex_1().min_w(0)
    return box
      .when(Boolean(prefix), (el) => el.child(div().flex_none().font_family(MONO).text_size(12).text_color(t.accent).child(prefix)))
      .child(div().flex_1().min_w(0).h_full().on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(Input.new(field.state()).h_full().when(monoFont, (i) => i.font_family(MONO)).text_size(monoFont ? 12 : 12.5).text_color(t.foreground)))
  }

  protoLabel(p) {
    if (p === 'claude') return 'Claude'
    if (p === 'codex') return 'Codex'
    if (p === 'antigravity') return 'Antigravity'
    return tr('Generic CLI')
  }

  renderEditor(t, cx) {
    const ed = this.editor
    if (!ed) return null
    ed.cmdField.sync(cx)
    ed.nameField.sync(cx)
    ed.textField.sync(cx)
    ed.colorField.sync(cx)

    const isBuiltin = ed.mode === 'builtin'
    const cmd = ed.cmdField.value().trim()
    const name = ed.nameField.value().trim() || ed.entry?.defaultName || ''
    const canSave = hasValidCommand(cmd) && Boolean(name)
    const argv = parseCommand(cmd)
    const previewSpec = this.editorIconSpec(ed)
    const previewTile = previewSpec
      ? iconSpecTile(t, previewSpec, 18, name)
      : tile(t, { ...ed.entry, iconSpec: null }, 18)

    const iconModes = [
      ...(isBuiltin ? [{ value: 'default', label: tr('Default') }] : []),
      { value: 'preset', label: tr('Symbol') },
      { value: 'text', label: tr('Text') },
      { value: 'image', label: tr('Image') },
    ]
    const otherMachines = machineList().filter((m) => m !== this.machine)
    const machineLabel = this.machine ?? tr('This computer')

    return v_flex().p(14).gap(12).border_t(1).border_color(t.border).bg(t.inset)
      // Live + Menu preview
      .child(h_flex().px(10).py(7).gap(10).items_center().rounded(8).border_1().border_color(t.line2).bg(t.well)
        .child(div().flex_none().font_family(MONO).text_size(10).font_medium().text_color(t.dim).child(tr('+ MENU PREVIEW').toUpperCase()))
        .child(h_flex().flex_1().min_w(0).px(8).py(4).gap(8).items_center().rounded(6).border_1().border_color(t.border).bg(t.panel2)
          .child(previewTile)
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(name || tr('Display name')))
          .child(div().max_w(160).truncate().font_family(MONO).text_size(11).text_color(t.accent).child(cmd || '…'))
          .child(div().flex_none().font_family(MONO).text_size(10).text_color(t.dim).child('1'))))
      // Command + Display name
      .child(h_flex().gap(10).items_start()
        .child(v_flex().flex_grow(1.35).flex_basis(0).min_w(0).gap(5)
          .child(h_flex().items_center().justify_between().gap(6)
            .child(label(t, tr('Entry command')))
            .when(isBuiltin && cmd !== ed.entry.defaultCommand, (el) => el.child(div().id('ae-cmd-def').font_family(MONO).text_size(10.5)
              .text_color(t.accent).cursor_pointer().on_click((_e, cx) => { ed.cmdField.set_value(ed.entry.defaultCommand); cx.notify() })
              .child(tr('Use default: {cmd}', { cmd: ed.entry.defaultCommand })))))
          .child(this.inputBox(t, ed.cmdField, { prefix: '$', monoFont: true }))
          .child(mono(t, isBuiltin
            ? tr('Runs instead of "{cmd}" on {machine}. Arguments are supported.', { cmd: ed.entry.defaultCommand, machine: machineLabel })
            : tr('Executable name or path, optionally with default arguments.'), 10.5))
          .when(argv.length > 1, (el) => el.child(h_flex().flex_wrap().gap(4).items_center()
            .child(mono(t, 'argv', 10))
            .children(argv.map((tok, i) => div().px(5).py(2).rounded(4).border_1().border_color(t.line2).bg(t.raised)
              .font_family(MONO).text_size(10.5).text_color(t.fg2).child(tok))))))
        .child(v_flex().flex_grow(1).flex_basis(0).min_w(0).gap(5)
          .child(h_flex().items_center().justify_between().gap(6)
            .child(label(t, tr('Display name')))
            .when(isBuiltin && name !== ed.entry.defaultName, (el) => el.child(div().id('ae-name-def').font_family(MONO).text_size(10.5)
              .text_color(t.accent).cursor_pointer().on_click((_e, cx) => { ed.nameField.set_value(ed.entry.defaultName); cx.notify() })
              .child(ed.entry.defaultName))))
          .child(this.inputBox(t, ed.nameField))))
      // Protocol selector (custom) or info note (built-in)
      .when(!isBuiltin, (el) => el.child(v_flex().gap(6)
        .child(label(t, tr('Log & handoff protocol')))
        .child(h_flex().gap(10).items_center().flex_wrap()
          .child(seg(t, 'ae-proto', [
            { value: 'generic', label: tr('Generic CLI') },
            { value: 'claude', label: 'Claude' },
            { value: 'codex', label: 'Codex' },
            { value: 'antigravity', label: 'Antigravity' },
          ], ed.protocol, (v, cx) => { ed.protocol = v; cx.notify() }, { h: 24, size: 10.5 }))
          .child(mono(t, tr('Determines session log parsing and handoff flags.'), 10.5)))))
      .when(isBuiltin, (el) => el.child(div().px(9).py(6).rounded(6).border_1().border_color(t.border).bg(t.well)
        .font_family(MONO).text_size(10.5).text_color(t.muted)
        .child(tr('Keeps {name} session logs, context meter and handoff support.', { name: ed.entry.defaultName }))))
      // Icon & Badge customizer
      .child(v_flex().gap(6)
        .child(h_flex().items_center().justify_between().gap(8)
          .child(label(t, tr('Icon & badge')))
          .child(seg(t, 'ae-imode', iconModes, ed.iconMode, (v, cx) => { ed.iconMode = v; cx.notify() }, { h: 22, size: 10 })))
        .when(ed.iconMode !== 'default', (el) => el.child(v_flex().p(10).gap(10).rounded(8).border_1().border_color(t.border).bg(t.well)
          // Symbol grid (2 rows of 8)
          .when(ed.iconMode === 'preset', (box) => box
            .child(v_flex().gap(5)
              .child(h_flex().gap(5).children(ICON_PRESETS.slice(0, 8).map((p) => this.presetButton(t, ed, p))))
              .child(h_flex().gap(5).children(ICON_PRESETS.slice(8, 16).map((p) => this.presetButton(t, ed, p))))))
          // Text / Emoji
          .when(ed.iconMode === 'text', (box) => box
            .child(h_flex().gap(8).items_center().flex_wrap()
              .child(this.inputBox(t, ed.textField, { monoFont: true, width: 108 }))
              .children(TEXT_CHIPS.map((c) => {
                const on = ed.textField.value() === c
                return h_flex().id(`ae-tc-${c}`).h(26).min_w(30).px(7).items_center().justify_center().rounded(6).border_1()
                  .border_color(on ? t.accent : t.line2).bg(on ? t.accent + '22' : t.panel2)
                  .font_family(MONO).text_size(11).font_semibold().text_color(on ? t.accent : t.fg2).cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => { ed.textField.set_value(c); cx.notify() })
                  .child(c)
              }))))
          // Image file picker
          .when(ed.iconMode === 'image', (box) => box
            .child(h_flex().gap(8).items_center()
              .child(h_flex().id('ae-pick-img').h(28).px(10).gap(6).items_center().rounded(7).border_1().border_color(t.line2).bg(t.panel2)
                .text_size(12).font_medium().text_color(t.fg2).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => this.pickIconImage(cx))
                .child(icon('upload', 13))
                .child(ed.pickingImage ? tr('Choosing…') : tr('Choose SVG / PNG')))
              .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(ed.imagePath ? t.fg2 : t.dim)
                .child(ed.imagePath || tr('Square SVG or PNG works best.')))
              .when(Boolean(ed.imagePath), (r) => r.child(div().id('ae-clear-img').font_family(MONO).text_size(11).text_color(t.muted)
                .cursor_pointer().hover((s) => s.text_color(t.del))
                .on_click((_e, cx) => { ed.imagePath = ''; cx.notify() })
                .child(tr('Clear'))))))
          // Color swatches + hex input
          .child(h_flex().gap(6).items_center().flex_wrap()
            .child(mono(t, tr('Badge color'), 10.5))
            .children(ICON_COLORS.map((c) => {
              const on = ed.color.toLowerCase() === c.hex.toLowerCase()
              return h_flex().id(`ae-clr-${c.hex.slice(1)}`).size(20).flex_none().items_center().justify_center().rounded(6)
                .bg(c.hex).border_1().border_color(on ? t.accent : t.line2).cursor_pointer()
                .tooltip(`${c.label} · ${c.hex}`)
                .on_click((_e, cx) => { ed.color = c.hex; ed.colorField.set_value(c.hex); cx.notify() })
                .when(on, (s) => s.child(icon('check', 10).text_color(contrastFg(c.hex))))
            }))
            .child(this.inputBox(t, ed.colorField, { monoFont: true, width: 88 }))))))
      // Copy custom entry to another machine
      .when(ed.mode === 'custom-edit' && otherMachines.length > 0, (el) => el.child(h_flex().gap(6).items_center().flex_wrap()
        .child(mono(t, tr('Copy to:'), 10.5))
        .children(otherMachines.map((m) => {
          const targetLabel = m ?? tr('This computer')
          return h_flex().id(`ae-cp-${machineKey(m) || 'local'}`).h(22).px(8).items_center().rounded(5).border_1().border_color(t.line2)
            .bg(t.panel2).font_family(MONO).text_size(10.5).text_color(t.fg2).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.accent))
            .on_click((_e, cx) => {
              const copy = {
                id: ed.entry.id,
                name: ed.nameField.value().trim() || ed.entry.name,
                command: ed.cmdField.value().trim() || ed.entry.command,
                protocol: ed.protocol,
                icon: this.editorIconSpec(ed) ?? ed.entry.iconSpec,
                enabled: ed.entry.enabled,
              }
              this.updateConfig(copyCustomEntry(agentEntriesConfig(), copy, m))
              notify({ title: tr('Copied {name} to {machine}', { name: copy.name, machine: targetLabel }), level: 'success', timeout: 2200 })
              cx.notify()
            })
            .child(targetLabel)
        }))))
      // Editor footer actions
      .child(h_flex().pt(10).gap(8).items_center().justify_between().border_t(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .when(isBuiltin && ed.entry.overridden, (el) => el.child(h_flex().id('ae-ed-reset').gap(5).items_center()
            .font_family(MONO).text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.del))
            .on_click((_e, cx) => this.resetBuiltin(ed.entry, cx))
            .child(icon('rotate-ccw', 12))
            .child(tr('Reset to default'))))
          .when(ed.mode === 'custom-edit', (el) => el.child(h_flex().id('ae-ed-del').gap(5).items_center()
            .font_family(MONO).text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.del))
            .on_click((_e, cx) => this.removeCustom(ed.entry, cx))
            .child(icon('trash', 12))
            .child(tr('Delete')))))
        .child(h_flex().gap(6).items_center()
          .child(h_flex().id('ae-ed-cancel').h(28).px(10).items_center().rounded(7).border_1().border_color(t.line2)
            .text_size(12).font_medium().text_color(t.fg2).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.closeEditor(); cx.notify() })
            .child(tr('Cancel')))
          .child(h_flex().id('ae-ed-save').h(28).px(12).items_center().rounded(7).border_1()
            .border_color(t.accent).bg(t.accent).text_size(12).font_medium().text_color(t.accent_foreground)
            .when(!canSave, (b) => b.opacity(0.45))
            .when(canSave, (b) => b.cursor_pointer().hover((s) => s.opacity(0.9)).on_click((_e, cx) => this.saveEditor(cx)))
            .child(ed.mode === 'custom-new' ? tr('Add entry') : tr('Save changes')))))
  }

  presetButton(t, ed, p) {
    const on = ed.preset === p.id
    return h_flex().id(`ae-pre-${p.id}`).flex_1().h(30).items_center().justify_center().rounded(6).border_1()
      .border_color(on ? t.accent : t.line2).bg(on ? t.accent + '22' : t.panel2)
      .text_color(on ? t.accent : t.muted).cursor_pointer()
      .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(p.label)
      .on_click((_e, cx) => { ed.preset = p.id; cx.notify() })
      .child(svg(`mods/deck/icons/agent-${p.id}.svg`).size(15).flex_none())
  }

  entryRow(t, entry, isFirst, cx) {
    const isEditing = this.editor?.id === entry.id
    const isBuiltin = entry.source === 'builtin'
    const mode = isBuiltin ? 'builtin' : 'custom-edit'
    return v_flex().when(!isFirst, (el) => el.border_t(1).border_color(t.border))
      .when(isEditing, (el) => el.bg(t.raised + '40'))
      .child(h_flex().px(14).py(10).gap(12).items_center().min_h(54)
        .child(div().id(`ae-tile-${entry.id}`).flex_none().cursor_pointer().when(!entry.enabled, (el) => el.opacity(0.45))
          .on_click((_e, cx) => this.openEditor(mode, entry, cx))
          .child(tile(t, entry, 28)))
        .child(v_flex().flex_1().min_w(0).gap(3).when(!entry.enabled, (el) => el.opacity(0.45))
          .child(h_flex().gap(7).items_center().min_w(0)
            .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(entry.name))
            .child(isBuiltin
              ? (entry.overridden
                ? this.badge(t, tr('Overridden'), 'accent')
                : entry.detected
                  ? this.badge(t, tr('Detected'), 'ok')
                  : this.badge(t, tr('Not found'), 'dim'))
              : this.badge(t, this.protoLabel(entry.protocol), 'dim')))
          .child(h_flex().gap(8).items_center().min_w(0).font_family(MONO).text_size(11.5)
            .child(div().flex_none().text_color(entry.commandOverridden || !isBuiltin ? t.fg2 : t.muted).child(`$ ${entry.command}`))
            .when(isBuiltin && entry.commandOverridden && Boolean(entry.defaultCommand), (el) => el
              .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(tr('replaces {cmd}', { cmd: entry.defaultCommand }))))
            .when(isBuiltin && !entry.commandOverridden && !entry.detected, (el) => el
              .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(tr('not in PATH'))))))
        .child(h_flex().gap(6).items_center().flex_none()
          .when(isBuiltin && entry.overridden && !isEditing, (el) => el.child(iconButton(t, `ae-rst-${entry.id}`, 'rotate-ccw', tr('Reset to default'),
            (_e, cx) => this.resetBuiltin(entry, cx), { size: 22, glyph: 12 })))
          .when(!isBuiltin && !isEditing, (el) => el.child(iconButton(t, `ae-del-${entry.id}`, 'trash', tr('Delete'),
            (_e, cx) => this.removeCustom(entry, cx), { size: 22, glyph: 12 })))
          .child(h_flex().id(`ae-ed-${entry.id}`).h(24).px(8).gap(5).items_center().rounded(6).border_1()
            .border_color(isEditing ? t.accent : t.line2).bg(isEditing ? t.accent + '22' : t.inset)
            .font_family(MONO).text_size(11).font_medium().text_color(isEditing ? t.accent : t.muted).cursor_pointer()
            .when(!isEditing, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.openEditor(mode, entry, cx))
            .when(!isEditing, (el) => el.child(icon('edit', 11)))
            .child(isEditing ? tr('Close') : tr('Edit')))
          .child(this.toggleSwitch(t, `ae-sw-${entry.id}`, entry.enabled,
            entry.enabled ? tr('Hide from + menu') : tr('Show in + menu'),
            (cx) => this.toggleEntry(entry, cx)))))
      .when(isEditing, (el) => el.child(this.renderEditor(t, cx)))
  }

  render(t, cx) {
    const hosts = machineList()
    if (!hosts.includes(this.machine)) this.machine = hosts[0] ?? null
    const cfg = agentEntriesConfig()
    const known = this.knownFor(this.machine, cx)
    const entries = resolveMachineEntries(this.machine, known, cfg)
    const builtins = entries.filter((e) => e.source === 'builtin')
    const customs = entries.filter((e) => e.source === 'custom')
    const summary = machineCustomSummary(this.machine, known, cfg)
    const online = machineOnline(this.machine)
    const machineLabel = this.machine ?? tr('This computer')
    const creating = this.editor?.mode === 'custom-new'

    return v_flex().w_full().pb(8)
      // Header
      .child(h_flex().items_start().gap(12).mb(12).pr(28)
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(tr('Agent entries')))
          .child(div().text_size(12).line_height('17px').text_color(t.muted).child(tr('Choose which command starts each agent per machine. Built-ins are auto-detected and can be replaced or extended.'))))
        .child(h_flex().h(24).px(9).gap(6).flex_none().items_center().rounded_full().border_1().border_color(t.line2).bg(t.panel2)
          .font_family(MONO).text_size(11).font_medium().text_color(t.fg2)
          .child(div().size(7).rounded_full().bg(t.accent))
          .child(tr('{n} active', { n: summary.active }))))
      // Machine selector
      .child(h_flex().id('ae-machines').w_full().gap(6).mb(8).overflow_x_scroll()
        .children(hosts.map((m) => {
          const on = m === this.machine
          const mk = machineKey(m)
          const mKnown = shared(KNOWN_CACHE)?.[mk] ?? []
          const info = machineCustomSummary(m, mKnown, cfg)
          const mOnline = machineOnline(m)
          const mName = m ?? tr('This computer')
          return h_flex().id(`ae-m-${mk || 'local'}`).h(32).px(11).gap(7).flex_none().items_center().rounded(8).border_1()
            .border_color(on ? t.accent : t.line2).bg(on ? t.accent + '22' : t.panel2)
            .text_size(12).font_medium().text_color(on ? t.foreground : t.muted).cursor_pointer()
            .when(!mOnline && !on, (el) => el.opacity(0.72))
            .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.selectMachine(m, cx))
            .child(icon(osKind(this.osOf(m, cx)), 12).text_color(machineColor(m)))
            .child(div().max_w(140).truncate().child(mName))
            .when(!mOnline, (el) => el.child(div().px(4).py(2).rounded(4).bg(t.warn + '1f')
              .font_family(MONO).text_size(9.5).font_medium().text_color(t.warn).child(tr('offline').toUpperCase())))
            .when(info.customized, (el) => el.child(div().size(6).rounded_full().bg(t.accent)))
        })))
      // Machine metadata & Re-detect
      .child(h_flex().px(10).py(6).mb(14).gap(10).items_center().justify_between().rounded(8).border_1().border_color(t.border).bg(t.well)
        .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.muted)
          .child(this.machine
            ? (online ? `${this.machine} · ssh` : `${this.machine} · ${tr('offline')} (${tr('cached')})`)
            : `${this.osOf(null, cx) || 'local'} · ${tr('local')}`))
        .child(h_flex().id('ae-scan').h(22).px(8).gap(5).flex_none().items_center().rounded(5).border_1().border_color(t.line2).bg(t.panel2)
          .font_family(MONO).text_size(10.5).font_medium().text_color(t.fg2)
          .when(!online || this.scanning, (el) => el.opacity(0.45))
          .when(online && !this.scanning, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.redetect(cx)))
          .tooltip(online ? tr('Re-detect') : tr('Machine is offline'))
          .child(icon('refresh', 11).when(this.scanning, (i) => i.spin(700)))
          .child(this.scanning ? tr('Scanning…') : tr('Re-detect'))))
      // Built-in entries section
      .child(h_flex().px(2).pb(7).items_center().justify_between()
        .child(label(t, tr('Built-in · Auto-detected')))
        .child(mono(t, 'claude · codex · agy', 10.5)))
      .child(v_flex().w_full().rounded(11).border_1().border_color(t.border).bg(t.panel2).overflow_hidden()
        .children(builtins.map((entry, i) => this.entryRow(t, entry, i === 0, cx))))
      // Custom entries section
      .child(h_flex().px(2).pt(16).pb(7).items_center().justify_between()
        .child(label(t, customs.length ? `${tr('Custom entries')} · ${customs.length}` : tr('Custom entries')))
        .child(h_flex().id('ae-add').h(24).px(9).gap(5).items_center().rounded(6).border_1()
          .border_color(t.accent + '66').bg(t.accent + '22').font_family(MONO).text_size(11).font_medium().text_color(t.accent).cursor_pointer()
          .hover((s) => s.bg(t.accent).text_color(t.accent_foreground))
          .on_click((_e, cx) => this.openEditor('custom-new', null, cx))
          .child(icon('plus', 11))
          .child(tr('Add entry'))))
      .child(v_flex().w_full().rounded(11).border_1().border_color(t.border).bg(t.panel2).overflow_hidden()
        .children(customs.map((entry, i) => this.entryRow(t, entry, i === 0, cx)))
        .when(creating, (el) => el.child(this.renderEditor(t, cx)))
        .when(!customs.length && !creating, (el) => el.child(div().p(16).text_center().font_family(MONO).text_size(11.5).text_color(t.dim)
          .child(tr('No custom entries on {machine}. Add wrapper scripts, separate profiles, or other CLI agents.', { machine: machineLabel })))))
      // Footer
      .child(h_flex().px(2).pt(10).items_center().justify_between().gap(12)
        .child(div().flex_1().text_size(12).line_height('17px').text_color(t.muted)
          .child(tr('Saved per machine on this computer. Applied in the + menu and agent handoff.')))
        .when(summary.customized, (el) => el.child(div().id('ae-reset-machine').flex_none().font_family(MONO).text_size(11.5).font_medium()
          .text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.accent))
          .on_click((_e, cx) => {
            this.closeEditor()
            this.updateConfig(resetMachineConfig(agentEntriesConfig(), this.machine))
            notify({ title: tr('Reset all entries on {machine} to defaults', { machine: machineLabel }), level: 'info', timeout: 2200 })
            cx.notify()
          })
          .child(tr('Reset this machine')))))
  }
}
