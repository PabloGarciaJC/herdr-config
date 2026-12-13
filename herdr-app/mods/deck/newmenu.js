// New menu popup: Terminal, Browser, configured agents for this machine (1-9 / ↑↓ / Enter), New space, and worktrees.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, checking } from 'herdr'
import { palette, MONO, icon, tile, agentEntriesConfig, tr } from './ui.js'
import { showMain } from './nav.js'
import { openBrowserTab } from './browser.js'
import { deckSettingsSpec } from './settings.js'
import { MENU_WIDTH, MENU_PAD, ROW_H, HEADER_H, STATUS_H, MAX_HEIGHT, newMenuLayout, formatShortcut } from './lib/newmenu.js'
import { enabledMenuAgents } from './lib/entries.js'

// Reuses Herdr's agent cache key so each machine's installed list shows immediately on open.
const KNOWN = 'new-menu.agents'

/** Overlay spec for the "+" button in the tab bar (extra headroom for the popup frame). */
export const newMenuSpec = () => ({ mod: 'deck', kind: 'popup', width: MENU_WIDTH, height: MAX_HEIGHT + 16, props: { part: 'newmenu' } })

function shortcut(name) {
  const k = keys().find((b) => b.section === 'global' && b.action === name)
  return formatShortcut(k?.keys, window()?.platform === 'macos')
}

export class NewMenu {
  constructor(cx) {
    const machine = spaces().find((s) => s.active)?.machine ?? null
    const where = machine ?? ''
    const cached = shared(KNOWN)?.[where]
    this.machine = machine
    this.agents = Array.isArray(cached) ? cached : []
    this.loading = !Array.isArray(cached)
    this.failed = false
    this.closed = false
    this.at = -1
    this.focus = cx.focus_handle()
    this.focus.focus()
    if (checking()) return
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({ on: machine })
        if (this.closed) return
        this.agents = list
        this.failed = false
        const prev = shared(KNOWN)
        setShared(KNOWN, { ...(prev && typeof prev === 'object' ? prev : {}), [where]: list })
      } catch {
        if (this.closed) return
        this.failed = true
      } finally {
        if (!this.closed) {
          this.loading = false
          cx.notify()
        }
      }
    })
  }

  close() {
    this.closed = true
  }

  dismiss() {
    this.closed = true
    closeOverlay(props().overlay)
  }

  runAction(action) {
    this.dismiss()
    action()
  }

  row(t, { id, glyph, label, cmd = '', hint = '', enabled = true, active = false, tip = '', action }) {
    return h_flex().id(`nm-${id}`).h(ROW_H).px(9).gap(9).items_center().rounded(6).flex_none()
      .text_color(enabled ? (active ? t.foreground : t.fg2) : t.dim)
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(!enabled, (el) => el.opacity(0.55))
      .when(enabled, (el) => el.cursor_pointer()
        .bg(active ? t.selected : '#00000000')
        .hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
        .on_click(() => this.runAction(action)))
      .child(glyph)
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(label))
      .when(Boolean(cmd), (el) => el.child(div().max_w(96).truncate().px(5).py(2).rounded(4)
        .bg(t.accent + '22')
        .font_family(MONO).text_size(10).text_color(t.accent).child(cmd)))
      .when(Boolean(hint), (el) => el.child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(hint)))
  }

  render() {
    const t = palette()
    const space = spaces().find((s) => s.active)
    const folder = panes().find((p) => p.focused)?.cwd || space?.folder
    const hasSpace = Boolean(space)
    const startTerminal = () => { showMain(); run('tab.new', { space: space?.id }) }
    const startBrowser = () => openBrowserTab({ space: space?.id, machine: space?.machine ?? null })
    const startAgent = (agent) => { showMain(); run('tab.new', { space: space?.id, argv: agent.run }) }
    const openWorktree = (action, width, height) => () => openOverlay({
      mod: 'worktree', kind: 'dialog', width, height,
      props: { space: space?.id, folder, action },
    })
    const openEntriesConfig = () => this.runAction(() => openOverlay(deckSettingsSpec({ section: 'agents', machine: this.machine })))

    const entries = enabledMenuAgents(this.machine, this.agents, agentEntriesConfig())
    const layout = newMenuLayout({ installedCount: entries.length, loading: this.loading, failed: this.failed, configurable: true })

    const terminalItem = { id: 'terminal', glyph: icon('terminal', 14).text_color(t.muted), label: tr('Terminal'), hint: shortcut('tab.new'), enabled: true, action: startTerminal }
    const browserItem = { id: 'browser', glyph: icon('globe', 14).text_color(t.muted), label: tr('Browser'), hint: space?.machine ?? '', enabled: true, action: startBrowser }
    const agentItems = entries.map((a, i) => ({
      id: `agent-${a.id}`,
      glyph: tile(t, a, 16),
      label: a.name,
      cmd: a.commandOverridden || a.source === 'custom' ? a.command : '',
      tip: `${a.name} · $ ${a.command}`,
      hint: i < 9 ? String(i + 1) : '',
      enabled: true,
      action: () => startAgent(a),
    }))
    const bottomItems = [
      { id: 'space', glyph: icon('plus', 14).text_color(t.muted), label: tr('New space'), hint: shortcut('space.new'), enabled: true, action: () => run('space.new') },
      { id: 'worktree-new', glyph: icon('branch', 14).text_color(t.muted), label: tr('New worktree…'), enabled: hasSpace, action: openWorktree('new', 460, 280) },
      { id: 'worktree-open', glyph: icon('branch', 14).text_color(t.muted), label: tr('Open worktree…'), enabled: hasSpace, action: openWorktree('open', 560, 480) },
    ]

    const actionable = [terminalItem, browserItem, ...agentItems, ...bottomItems].filter((it) => it.enabled)
    if (this.at >= actionable.length) this.at = actionable.length - 1
    const activeId = this.at >= 0 ? actionable[this.at]?.id : null

    const statusText = layout.status === 'checking'
      ? tr('Checking installed agents…')
      : layout.status === 'failed'
        ? tr('Could not check installed agents')
        : layout.status === 'empty'
          ? tr('No enabled agents on this machine')
          : null

    return v_flex().id('deck-new-menu').min_h(0).w_full().h(layout.height).p(MENU_PAD).bg(t.popover).text_color(t.fg2)
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === 'escape') return this.dismiss()
        if (!e.modifiers?.control && !e.modifiers?.platform && !e.modifiers?.alt && /^[1-9]$/.test(e.key)) {
          const agent = entries[Number(e.key) - 1]
          if (agent) this.runAction(() => startAgent(agent))
          return
        }
        if (!actionable.length) return
        if (e.key === 'down') this.at = (this.at + 1) % actionable.length
        else if (e.key === 'up') this.at = (this.at <= 0 ? actionable.length : this.at) - 1
        else if (e.key === 'enter' && this.at >= 0) return this.runAction(actionable[this.at].action)
        else return
        cx.notify()
      })
      .child(this.row(t, { ...terminalItem, active: terminalItem.id === activeId }))
      .child(this.row(t, { ...browserItem, active: browserItem.id === activeId }))
      .when(layout.showAgents, (el) => el
        .child(h_flex().h(HEADER_H).pl(9).pr(4).pt(6).pb(2).gap(6).items_center().justify_between().flex_none()
          .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(10).font_medium().text_color(t.dim)
            .child((this.machine ? `${tr('Start an agent')} · ${this.machine}` : tr('Start an agent')).toUpperCase()))
          .child(h_flex().id('nm-configure').h(20).px(6).gap(4).flex_none().items_center().rounded(5)
            .font_family(MONO).text_size(10).font_medium().text_color(t.muted).cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.accent))
            .tooltip(tr('Configure agent entries for this machine'))
            .on_click(() => openEntriesConfig())
            .child(icon('sliders', 10))
            .child(tr('Configure'))))
        .child(v_flex().id('newmenu-agents').flex_1().min_h(0).overflow_y_scrollbar()
          .children(agentItems.map((it) => this.row(t, { ...it, active: it.id === activeId })))
          .when(Boolean(statusText), (list) => list.child(h_flex().h(STATUS_H).px(9).items_center().flex_none()
            .text_size(11.5).text_color(t.dim).truncate().child(statusText)))))
      .child(div().h(1).mx(4).my(4).flex_none().bg(t.line2))
      .children(bottomItems.map((it) => this.row(t, { ...it, active: it.id === activeId })))
  }
}
