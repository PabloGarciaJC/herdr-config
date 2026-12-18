// Shared look: Gridline's hairlines, mono labels and lime accent, drawn in the theme's colors.
// The parts every Deck mod shares live in kit.js; this adds the deck mod's icons and its own pieces.
import { div, svg, image } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import { window, run, shared } from 'herdr'
import { ACCENT_KEY, getAccent } from './lib/theme.js'
import { AGENT_ENTRIES_KEY, contrastFg, resolveRunningProgram } from './lib/entries.js'
import { MONO, tr } from './kit.js'

export * from './kit.js'

export const icon = (name, size = 15) => svg(`mods/deck/icons/${name}.svg`).size(size).flex_none()
/** The accent picked in Deck settings (shared, so every part re-renders when it changes). */
export const accent = () => getAccent(shared(ACCENT_KEY))
/** Per-machine agent entry overrides and custom entries (shared across every part). */
export const agentEntriesConfig = () => {
  const v = shared(AGENT_ENTRIES_KEY)
  return v && typeof v === 'object' ? v : {}
}
/** Live program enriched with any per-machine custom entry or built-in display name / icon override. */
export const programFor = (machine, program, app, argv = null) => resolveRunningProgram(machine, program, app, agentEntriesConfig(), argv)
/** Shortcut for an agent object from agentList(). */
export const programForAgent = (a) => programFor(a?.machine, a?.program, a?.app, a?.argv)
export const statusLabel = (s) => ({ blocked: tr('Needs you'), working: tr('Working'), done: tr('Done'), idle: tr('Idle') })[s] ?? s

export const STATUS_ORDER = ['blocked', 'working', 'done', 'idle']

export function iconButton(t, id, name, tip, onClick, { on = false, disabled = false, highlight = false, size = 28, glyph = 15 } = {}) {
  return h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(6)
    .text_color(disabled ? t.dim : (on || highlight) ? t.accent : t.muted)
    .when(disabled, (el) => el.opacity(0.35))
    .when(!disabled && highlight, (el) => el.bg(t.accent + '24'))
    .when(!disabled, (el) => el.cursor_pointer()
      .hover((s) => (highlight ? s.bg(t.accent).text_color(t.accent_foreground) : s.bg(t.hover).text_color(on ? t.accent : t.foreground)))
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx) }))
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .child(icon(name, glyph))
}

export function chip(t, id, text, on, onClick, count) {
  return h_flex().id(id).h(24).px(7).gap(6).flex_none().items_center().rounded(6).border_1()
    .font_family(MONO).text_size(11).font_medium().cursor_pointer()
    .border_color(on ? t.accent : t.line2).bg(on ? t.accent : '#00000000').text_color(on ? t.accent_foreground : t.muted)
    .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .on_click(onClick)
    .child(text)
    .when(count !== undefined, (el) => el.child(div().opacity(0.7).child(String(count))))
}

/** A segmented control: [{ value, label }]. */
export function seg(t, id, items, value, onPick, { h = 24, size = 10.5, px = 8 } = {}) {
  return h_flex().flex_none().rounded(6).border_1().border_color(t.line2).overflow_hidden()
    .children(items.map((it, i) => h_flex().id(`${id}-${it.value}`).h(h - 2).px(px).items_center()
      .font_family(MONO).text_size(size).font_medium().cursor_pointer()
      .when(i === 0, (el) => el.rounded_l(5))
      .when(i === items.length - 1, (el) => el.rounded_r(5))
      .when(i > 0, (el) => el.border_l(1).border_color(t.line2))
      .bg(it.value === value ? t.accent : '#00000000').text_color(it.value === value ? t.accent_foreground : t.muted)
      .when(it.value !== value, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .when(Boolean(it.tip), (el) => el.tooltip(it.tip))
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onPick(it.value, cx))
      .child(String(it.label).toUpperCase())))
}

/** Status: a filled dot, a pulsing lime one while working, a ring when idle. */
export function dot(t, status, size = 8) {
  const d = div().size(size).flex_none().rounded_full()
  if (status === 'working') return d.bg(t.working) // static: an endless pulse repaints the window every frame (software rendering)
  if (status === 'blocked') return d.bg(t.blocked)
  if (status === 'done') return d.bg(t.done)
  return d.border(1.5).border_color(t.idle ?? t.dim)
}

export function pill(t, status, text, h = 20) {
  const c = status === 'working' ? t.working : status === 'blocked' ? t.blocked : status === 'done' ? t.done : null
  return h_flex().h(h).px(8).gap(6).flex_none().items_center().rounded_full().border_1()
    .font_family(MONO).text_size(10.5).font_medium()
    .border_color(c ? c + '5c' : t.line2).bg(c ? c + '1c' : '#00000000').text_color(c ?? t.muted)
    .when(status === 'working', (el) => el.child(dot(t, 'working', 6)))
    .child(String(text).toUpperCase())
}

/** Blocked prompt callout shared by agent rows and board cards. */
export function blockedNote(t, text, { size = 11, px = 6 } = {}) {
  return div().px(px).py(4).rounded(5).border_1().border_color(t.blocked + '40').bg(t.blocked + '14')
    .font_family(MONO).text_size(size).text_color(t.blocked).truncate().child(text)
}

function tileBox(t, size, radius, bg, tip) {
  return h_flex().size(size).flex_none().items_center().justify_center().rounded(radius).bg(bg).overflow_hidden()
    .when(t.light, (el) => el.border_1().border_color(t.foreground + '1f'))
    .when(Boolean(tip), (el) => el.tooltip(tip))
}

/** Renders a custom AgentIconSpec ({ kind: 'preset' | 'text' | 'image', color, ... }) inside a rounded tile. */
export function iconSpecTile(t, spec, size = 18, tip = '') {
  const bg = spec?.color ?? t.raised
  const fg = contrastFg(bg)
  const radius = Math.max(4, Math.round(size * 0.28))
  let glyph
  if (spec?.kind === 'image' && spec.path) {
    glyph = image(spec.path).size(Math.round(size * 0.78))
  } else if (spec?.kind === 'text') {
    const text = String(spec.text ?? '?').trim() || '?'
    const len = [...text].length
    glyph = div().font_family(MONO).text_size(Math.round(size * (len > 1 ? 0.44 : 0.56))).font_bold().text_color(fg).child(text)
  } else {
    const preset = spec?.preset || 'terminal'
    glyph = svg(`mods/deck/icons/agent-${preset}.svg`).size(Math.round(size * 0.66)).flex_none().text_color(fg)
  }
  return tileBox(t, size, radius, bg, tip).child(glyph)
}

/** The program's tile (custom iconSpec when set, else programs.json glyph on top). */
export function tile(t, program, size = 18) {
  if (program?.iconSpec) return iconSpecTile(t, program.iconSpec, size, program.name)
  const bg = program?.tile ?? t.raised
  const glyph = program?.icon
    ? program.tint ? svg(program.icon).size(size * 0.66).text_color(program.color ?? t.foreground) : image(program.icon).size(size * 0.66)
    : div().font_family(MONO).text_size(size * 0.56).font_bold().text_color(program?.color ?? t.accent).child(program?.shell ? '$' : (program?.name ?? '?')[0])
  return tileBox(t, size, size * 0.28, bg, program?.name).child(glyph)
}

/** Room to leave at the window's top left for macOS's window buttons (the layout's traffic_lights). */
export function lightsRoom() {
  const w = window()
  return w?.platform === 'macos' && w.titlebar === 'none' && !w.fullscreen ? 78 : 0
}

/** Minimize, maximize and close for the window's top right, where the system draws none (Linux, Windows). */
export function windowButtons(t) {
  const w = window()
  return h_flex().px(6).gap(2).flex_none().items_center()
    .child(iconButton(t, 'win-min', 'win-min', tr('Minimize'), () => run('window.minimize')))
    .child(iconButton(t, 'win-max', w?.maximized ? 'win-restore' : 'win-max', w?.maximized ? tr('Restore') : tr('Maximize'), () => run('window.maximize')))
    .child(iconButton(t, 'win-close', 'x', tr('Close window'), () => run('window.close')))
}

/** A 40 px section header with a hairline under it. */
export const sectHead = (t) => h_flex().h(40).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)

export const note = (t, text) => div().font_family(MONO).text_size(11).line_height('16px').text_color(t.dim).child(text)
