// The left column's head, spaces and footer: Herdr's icon and search, every space by machine
// (folded and ordered as dragged), the app's settings and the deck's own.
// A space's menu (rename, worktrees, color, close) and the machines menu are Herdr's own popups.
import { div, svg } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { spaces, machines, run, exec, openOverlay, updates, keys, window, checking } from 'herdr'
import { palette, MONO, icon, iconButton, label, dot, machineColor, machineOnline, lightsRoom, load, save, tr } from './ui.js'
import { deckSettingsSpec } from './settings.js'
import { spaceMark } from './tabs.js'
import { toggle } from './nav.js'
import { osKind } from './lib/format.js'
import { ordered, dragOver } from './lib/order.js'

const PLAIN_BRANCHES = new Set(['main', 'master'])

const spaceMenu = (id) => openOverlay({ mod: 'sheet-side', kind: 'popup', width: 216, height: 260, props: { menu: 'space', space: id } })
const machineMenu = () => openOverlay({ mod: 'sheet-side', kind: 'popup', width: 220, height: 320, props: { menu: 'machines' } })

function shortcut(binding, mac) {
  if (!binding) return null
  const first = binding.split(/\s+/)[0]
  const parts = first.split('-')
  const key = parts.pop()
  const mods = { cmd: '⌘', super: '⌘', secondary: mac ? '⌘' : 'Ctrl+', ctrl: mac ? '⌃' : 'Ctrl+', alt: mac ? '⌥' : 'Alt+', shift: mac ? '⇧' : 'Shift+' }
  return parts.map((m) => mods[m.toLowerCase()] ?? m).join('') + key.toUpperCase()
}

// The deck's four panels as a 2×2 grid: left, top, accent pulse period (out of phase, like status lights).
const MARK_CELLS = [[4, 4, 1300], [14, 4, 1700], [4, 14, 2100], [14, 14, 2600]]

/** Herdr emblem: a 2×2 panel grid whose cells breathe in the accent out of phase, with a > prompt in the first. */
function herdrMark(t) {
  const cell = ([left, top, period]) => div().absolute().top(top).left(left).size(8).rounded(2)
    .border_1().border_color(t.markCellBorder).bg(t.markCellBg)
    .child(div().absolute().inset_0().rounded(2).bg(t.accent + 'd9').opacity(0.7)) // static: an endless animation repaints the whole window every frame (software rendering)
  return div().id('head-mark').size(28).flex_none().rounded(8).border_1().border_color(t.accent + (t.light ? '59' : '4d'))
    .bg(t.markBg).overflow_hidden().tooltip('Herdr')
    .child(div().relative().size_full()
      .children(MARK_CELLS.map(cell))
      .child(svg('mods/deck/icons/mark-prompt.svg').absolute().top(4).left(4).size(8).text_color(t.markPrompt)))
}

/** Top of the left column: Herdr's emblem and the search box (the command palette). */
export class Head {
  render() {
    const t = palette()
    const hint = shortcut(keys().find((k) => k.action === 'app.palette')?.keys, window()?.platform === 'macos')
    return h_flex().id('deck-head').size_full().pl(lightsRoom() || 10).pr(8).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(herdrMark(t))
      .child(h_flex().id('head-search').flex_1().min_w(0).h(28).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.line2).bg(t.panel2)
        .text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .tooltip(tr('Command palette'))
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .on_click(() => run('app.palette'))
        .child(icon('search', 13))
        .child(div().flex_1().min_w(0).truncate().child(tr('Search')))
        .when(Boolean(hint), (el) => el.child(div().px(5).py(3).flex_none().rounded(4).border_1().border_color(t.line2).bg(t.panel2)
          .font_family(MONO).text_size(10.5).font_medium().text_color(t.muted).child(hint))))
  }
}

export class Spaces {
  constructor() {
    this.folded = load('spaces.folded', {})
    this.machineOrder = load('spaces.machineOrder', [])
    this.os = load('spaces.os', {})
    this.asked = new Set()
    this.drag = null
    this.dropped = false
  }

  /** The OS of a machine, for its mark: this computer's platform, another's `uname -s` (asked once). */
  osOf(m, cx) {
    if (!m) return window()?.platform ?? ''
    if (!(m in this.os) && !this.asked.has(m) && machineOnline(m) && !checking()) {
      this.asked.add(m)
      cx.spawn(async (cx) => {
        const r = await exec('uname', ['-s'], { on: m }).catch(() => null)
        if (r?.code !== 0) return
        this.os = { ...this.os, [m]: r.stdout.trim() }
        save('spaces.os', this.os)
        cx.notify()
      })
    }
    return this.os[m] ?? ''
  }

  // Drag a machine among the machines, or a space within its machine. The dragged one moves
  // past another once the pointer crosses that one's middle; dropping keeps the order.

  press(kind, id, machine) {
    this.drag = { kind, id, machine, order: null, at: null, started: false }
    this.dropped = false
  }

  /** The pointer moved anywhere: a drag starts past a few px, and ends if the button was let go outside. */
  moved(e, cx) {
    const d = this.drag
    if (!d) return
    if (e.pressed_button !== 'left') { this.drag = null; return cx.notify() }
    if (d.started) return
    d.at ??= e.position
    if (Math.abs(e.position.x - d.at.x) + Math.abs(e.position.y - d.at.y) > 3) { d.started = true; cx.notify() }
  }

  over(kind, target, machine, ids, e, cx) {
    const d = this.drag
    if (!d?.started || d.kind !== kind || (kind === 'space' && d.machine !== machine)) return
    const next = dragOver(d.order ?? ids, d.id, target, e.local_position.y > e.bounds.height / 2)
    if (next) { d.order = next; cx.notify() }
  }

  drop(cx) {
    const d = this.drag
    this.drag = null
    if (!d) return
    this.dropped = d.started
    if (d.order) {
      if (d.kind === 'machine') {
        this.machineOrder = d.order
        save('spaces.machineOrder', d.order)
      } else {
        // space.move takes a place among every space and stays inside the machine's block.
        const all = spaces()
        const mine = all.filter((s) => (s.machine ?? null) === d.machine).map((s) => s.id)
        const index = all.findIndex((s) => s.id === mine[d.order.indexOf(d.id)])
        if (index >= 0) run('space.move', { id: d.id, index: index + 1 })
      }
    }
    cx.notify()
  }

  /** A click that ends a drag isn't one. */
  clicked() {
    return !this.dropped && !this.drag?.started
  }

  render(cx) {
    const t = palette()
    const all = spaces()
    // Only machines that hold a space get a section: a server reached from an ssh tab (Deck's remote) stays out of the list.
    const remotes = []
    for (const s of all) if (s.machine && !remotes.includes(s.machine)) remotes.push(s.machine)
    const grouped = remotes.length > 0
    const d = this.drag
    const hosts = ordered(grouped ? ['', ...remotes] : [''], this.machineOrder)
    // Machines by key: '' is this computer.
    const sections = (d?.kind === 'machine' && d.order ? d.order : hosts).map((k) => {
      const m = k || null
      const ids = all.filter((s) => (s.machine ?? null) === m).map((s) => s.id)
      const order = d?.kind === 'space' && d.machine === m && d.order ? d.order : ids
      const list = order.map((id) => all.find((s) => s.id === id)).filter(Boolean)
      const folded = grouped && Boolean(this.folded[k])
      return v_flex().id(`sp-sec-${k || 'local'}`).flex_none()
        .when(d?.started && d.kind === 'machine' && d.id === k, (el) => el.opacity(0.4))
        .on_mouse_move((e, cx) => this.over('machine', k, null, hosts, e, cx))
        .when(grouped, (el) => el.child(this.machineHead(t, m, folded, cx)))
        .when(!folded, (el) => el.children(list.map((s) => this.row(t, s, ids))))
        .when(grouped && !folded && !list.length, (el) => el.child(h_flex().id(`sp-empty-${k || 'local'}`).h(26).pl(36).pr(12).items_center()
          .font_family(MONO).text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click(() => run('space.new', { machine: k }))
          .child(tr('+ New space here'))))
    })
    return v_flex().id('deck-spaces').size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .on_window_mouse_move((e, cx) => this.moved(e, cx))
      .on_window_mouse_up('left', (_e, cx) => this.drop(cx))
      .child(h_flex().h(40).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(label(t, tr('Spaces'), '01'))
        .child(label(t, String(all.length), undefined, t.dim))
        .child(div().flex_1())
        // Without machine heads, this computer's New space sits here.
        .when(!grouped, (el) => el.child(iconButton(t, 'sp-new', 'plus', tr('New space'), () => run('space.new'), { size: 24, glyph: 14 })))
        .child(iconButton(t, 'sp-hide', 'panel-left', tr('Hide sidebar'), () => toggle('deck-left'), { on: true })))
      .child(v_flex().id('spaces-scroll').flex_1().min_h(0).py(6).overflow_y_scrollbar().children(sections))
  }

  machineHead(t, m, folded, cx) {
    const k = m ?? ''
    const online = machineOnline(m)
    return h_flex().id(`sp-m-${k || 'local'}`).h(28).pl(14).pr(8).gap(8).items_center().cursor_pointer()
      .font_family(MONO).text_size(10.5).font_medium().text_color(t.muted)
      .on_mouse_down('left', () => this.press('machine', k, null))
      .on_click((_e, cx) => {
        if (!this.clicked()) return
        this.folded = { ...this.folded, [k]: !folded }
        save('spaces.folded', this.folded)
        cx.notify()
      })
      .on_mouse_down('right', () => machineMenu())
      // Lifted 1px: the caps sit above the middle of the line box, so a box-centered icon reads low.
      .child(icon(osKind(this.osOf(m, cx)), 12).relative().top(-1).text_color(machineColor(m)))
      .child(div().min_w(0).truncate().child((m ?? tr('This computer')).toUpperCase()))
      .child(icon(folded ? 'chevron' : 'chevron-down', 10).text_color(t.dim))
      .child(div().flex_1())
      .child(div().text_color(online ? t.dim : t.warn).child(m ? (online ? 'ssh' : tr('offline')) : tr('local')))
      .child(online
        ? iconButton(t, `sp-new-${k || 'local'}`, 'plus', tr('New space on {machine}', { machine: m ?? tr('this computer') }), () => run('space.new', { machine: k }), { size: 22, glyph: 12 })
        : iconButton(t, `sp-fix-${m}`, 'settings', tr('Reconnect {machine}', { machine: m }), () => run('app.settings', { section: 'machines' }), { size: 22, glyph: 12 }))
  }

  row(t, s, ids) {
    const branch = s.branch && !PLAIN_BRANCHES.has(s.branch) ? s.branch : null
    const machine = s.machine ?? null
    return h_flex().id(`sp-${s.id}`).h(30).mx(6).pl(8).pr(8).gap(10).items_center().rounded(6).cursor_pointer()
      .bg(s.active ? t.selected : '#00000000').hover((st) => st.bg(s.active ? t.selected : t.hover))
      .when(s.active, (el) => el.border_l(2).border_color(t.accent))
      .when(this.drag?.started && this.drag.kind === 'space' && this.drag.id === s.id, (el) => el.opacity(0.4))
      .tooltip(s.folder || s.name)
      .on_mouse_down('left', () => this.press('space', s.id, machine))
      .on_mouse_move((e, cx) => this.over('space', s.id, machine, ids, e, cx))
      .on_click((e) => this.clicked() && run(e.click_count === 2 ? 'space.rename' : 'space.select', { id: s.id }))
      .on_mouse_down('right', () => spaceMenu(s.id))
      .child(spaceMark(s, 16))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(s.active ? t.foreground : t.fg2).child(s.name))
      .when(Boolean(branch), (el) => el.child(div().max_w(96).truncate().font_family(MONO).text_size(10.5).text_color(t.dim).child(branch)))
      .when(Boolean(s.status) && s.status !== 'idle', (el) => el.child(dot(t, s.status, 7)))
  }
}

/** Bottom of the left column: Herdr's Settings, and the deck's own. */
export class Foot {
  render() {
    const t = palette()
    const ready = Boolean(updates().app.ready)
    return h_flex().id('deck-foot').size_full().pl(8).pr(8).gap(6).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .child(div().relative()
        .child(iconButton(t, 'foot-settings', 'settings', ready ? tr('Settings · an update is ready') : tr('Settings'), () => run('app.settings'), { size: 28, glyph: 15 }))
        .when(ready, (el) => el.child(div().absolute().top(4).right(4).size(5).rounded_full().bg(t.accent))))
      .child(iconButton(t, 'foot-deck', 'sliders', tr('Deck settings'), () => openOverlay(deckSettingsSpec()), { size: 28, glyph: 15 }))
  }
}
