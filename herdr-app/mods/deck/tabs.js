// The center strip: the space's tabs, a new tab, and show buttons for a hidden side column.
import { div } from 'gpui-kit'
import { h_flex, ScrollHandle } from 'gpui-base'
import { spaces, panes, agents, machines, shared, run, openOverlay, nextCommand, checking, window } from 'herdr'
import { palette, MONO, icon, dot, lightsRoom, windowButtons, tr } from './ui.js'
import { boardActive, boardOpen, needsLayoutAccentSync, onBoardStage, selectTab, shown, showBoard, showMain, showPanel, syncLayoutAccent, toggle, panelOpen, togglePanel } from './nav.js'
import { newMenuSpec } from './newmenu.js'
import { BROWSER_TABS, browserTabKey, openBrowserTab } from './browser.js'
import { reconcileNewTabs } from './lib/order.js'

// Strong colors per sheet-side swatch, readable under a white letter.
const STRONG = { ansi6: '#1b8a7e', ansi3: '#c8653a', ansi4: '#3f74d9', ansi5: '#7461e0', ansi2: '#2f8f55', ansi1: '#c24f84' }
const ORDER = Object.values(STRONG)

export function spaceColor(space) {
  const pick = shared('space.colors')?.[space.id]
  if (typeof pick === 'string' && /^#[0-9a-f]{6}$/i.test(pick)) return pick
  if (STRONG[pick]) return STRONG[pick]
  let h = 0
  for (const ch of space.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return ORDER[h % ORDER.length]
}

export function spaceMark(space, size = 16) {
  return h_flex().size(size).flex_none().items_center().justify_center().rounded(4).bg(spaceColor(space))
    .font_family(MONO).text_size(size * 0.62).font_bold().text_color('#ffffff')
    .child(([...(space.name ?? '?')][0] ?? '?').toUpperCase())
}

const clean = (s) => (s ?? '').replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, '').trim()

function tabTitle(tab, lead) {
  if (tab.named) return tab.name
  const program = lead?.program
  const live = clean(lead?.title)
  if (program?.agent && live && live !== lead?.terminal && live !== program.name && !/^[~/]/.test(live)) return live
  return program?.name ?? tab.name
}

export class Tabs {
  constructor(cx) {
    this.lastSpace = null
    this.lastTab = null
    this.leavingBoard = false
    this.syncingAccent = false
    this.tabOrder = checking() ? null : reconcileNewTabs(null, spaces(), machines()).state
    this.pendingTabMoves = []
    this.drag = null // { id, at }: the tab pressed with the left button, to move it where it is released
    this.flushingTabMoves = false
    this.scroll = ScrollHandle.new()
    this.scrolledTab = null
    this.scrolledIndex = -1
    if (checking()) return
    // Keep layout-level colors (cursor, selection, dividers, focus border) aligned with saved accent after reloads/reinstalls.
    cx.spawn(async () => syncLayoutAccent())
    // Palette entries and key bindings ("deck:files") arrive here: this strip is always shown.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand()
        if (c === 'files' || c === 'git' || c === 'agent') showPanel(c)
        else if (c === 'browser') openBrowserTab()
        else if (c === 'left') toggle('deck-left')
        else if (c === 'right') togglePanel()
        cx.notify()
      }
    })
  }

  /** Defers leaving the board out of render() when a same-space tab switch or board close happens. */
  scheduleLeaveBoard(cx) {
    if (this.leavingBoard) return
    this.leavingBoard = true
    cx.spawn(async () => {
      this.leavingBoard = false
      showMain()
    })
  }

  /** Defers layout accent/appearance sync out of render() when Herdr switches between dark and light themes. */
  scheduleSyncAccent(cx) {
    if (this.syncingAccent) return
    this.syncingAccent = true
    cx.spawn(async () => {
      this.syncingAccent = false
      syncLayoutAccent()
    })
  }

  /** Defers moving newly created tabs to the end of their space out of render(). */
  scheduleTabMoves(moves, cx) {
    if (!moves.length) return
    this.pendingTabMoves.push(...moves)
    if (this.flushingTabMoves) return
    this.flushingTabMoves = true
    cx.spawn(async () => {
      this.flushingTabMoves = false
      const batch = this.pendingTabMoves.splice(0)
      const bySpace = new Map(spaces().map((s) => [s.id, s]))
      const countBySpace = new Map()
      for (const m of batch) countBySpace.set(m.spaceId, (countBySpace.get(m.spaceId) ?? 0) + 1)
      for (const m of batch) {
        const tabs = bySpace.get(m.spaceId)?.tabs
        if (!tabs?.length || !tabs.some((tb) => tb.id === m.id)) continue
        if (countBySpace.get(m.spaceId) === 1 && tabs[tabs.length - 1]?.id === m.id) continue
        run('tab.move', { id: m.id, index: tabs.length })
      }
    })
  }

  render(cx) {
    const t = palette()
    if (!checking() && needsLayoutAccentSync()) {
      this.scheduleSyncAccent(cx)
    }
    const allSpaces = spaces()
    if (!checking()) {
      const reconciled = reconcileNewTabs(this.tabOrder, allSpaces, machines())
      this.tabOrder = reconciled.state
      if (reconciled.moves.length) this.scheduleTabMoves(reconciled.moves, cx)
    }
    const space = allSpaces.find((s) => s.active)
    const tabs = space?.tabs ?? []
    const activeIndex = tabs.findIndex((tb) => tb.active)
    const activeTabId = activeIndex >= 0 ? tabs[activeIndex].id : null
    if (!checking() && (activeTabId !== this.scrolledTab || activeIndex !== this.scrolledIndex)) {
      this.scrolledTab = activeTabId
      this.scrolledIndex = activeIndex
      if (activeIndex >= 0) this.scroll.scroll_to_item(activeIndex)
    }
    const isBoardOpen = boardOpen()
    const onBoard = onBoardStage()
    let isBoardActive = isBoardOpen && onBoard
    if (!checking()) {
      const sameSpaceSwitch = isBoardActive && space?.id === this.lastSpace && activeTabId && activeTabId !== this.lastTab
      if (onBoard && (!isBoardOpen || sameSpaceSwitch)) {
        this.scheduleLeaveBoard(cx)
        isBoardActive = false
      }
      this.lastSpace = space?.id ?? null
      this.lastTab = activeTabId
    }
    const all = panes()
    const hasBlocked = agents().some((a) => a.status === 'blocked')
    const stop = (_e, cx) => cx.stop_propagation()
    const showLeft = !shown('deck-left')
    const showRight = !panelOpen() // closed, the right column is only the rail: the tab bar carries the panel and window buttons
    const sideButton = (id, name, tip, onClick) => h_flex().id(id).h_full().px(14).flex_none().items_center().border_color(t.border)
      .text_color(t.accent).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.accent)).tooltip(tip)
      .on_mouse_down('left', stop)
      .on_click(onClick)
      .child(icon(name, 13))
    const boardTab = () => h_flex().id('tab-board').relative().h_full().px(14).gap(8).flex_none().items_center()
      .border_r(1).border_color(t.line2).font_family(MONO).text_size(11.5).font_medium()
      .text_color(isBoardActive ? t.foreground : t.muted).bg(isBoardActive ? t.canvas : t.chrome).cursor_pointer()
      .when(!isBoardActive, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(tr('Agent board · pinned across all spaces'))
      .on_mouse_down('left', stop)
      .on_click(() => showBoard())
      .when(isBoardActive, (el) => el.child(div().absolute().top(0).left(0).right(0).h(2).bg(t.accent)))
      .child(icon('board', 13).text_color(isBoardActive ? t.accent : t.muted))
      .child(tr('Board'))
      .when(hasBlocked, (el) => el.child(dot(t, 'blocked', 6)))
    const item = (tab, i) => {
      const lead = all.find((p) => p.tab === tab.id && p.program?.agent) ?? all.find((p) => p.tab === tab.id)
      const isBrowser = Boolean(space && shared(BROWSER_TABS)?.[browserTabKey(space.id, tab.name)])
      const on = !isBoardActive && tab.active
      return h_flex().id(`tab-${tab.id}`).relative().h_full().px(14).gap(8).flex_none().items_center().border_r(1).border_color(t.border)
        .font_family(MONO).text_size(11.5).font_medium().text_color(on ? t.foreground : t.muted)
        .bg(on ? t.canvas : t.chrome).cursor_pointer()
        .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_mouse_down('left', (e, cx) => {
          cx.stop_propagation()
          this.drag = { id: tab.id, at: Date.now() }
          if (e.click_count === 2) run('tab.rename', { id: tab.id })
        })
        // Press a tab and release over another: it takes that position (a plain click releases on its own tab).
        .on_mouse_up('left', (_e, cx) => {
          const d = this.drag
          this.drag = null
          if (!d || d.id === tab.id || Date.now() - d.at > 8000) return
          cx.stop_propagation()
          run('tab.move', { id: d.id, index: i + 1 })
        })
        .on_click(() => selectTab(tab.id))
        .on_mouse_down('middle', (_e, cx) => { cx.stop_propagation(); run('tab.close', { id: tab.id }) })
        .on_mouse_down('right', (_e, cx) => {
          cx.stop_propagation()
          openOverlay({ mod: 'menu', kind: 'popup', width: 200, props: { tab: 'tab', target: { id: tab.id, space: space.id } } })
        })
        .when(on, (el) => el.child(div().absolute().top(0).left(0).right(0).h(2).bg(t.accent)))
        .child(div().text_color(t.dim).child(String(i + 1).padStart(2, '0')))
        .child(tab.status ? dot(t, tab.status, 6) : isBrowser ? icon('globe', 11).text_color(on ? t.accent : t.dim) : div().text_color(t.dim).child('$'))
        .child(div().max_w(200).truncate().child(tabTitle(tab, lead)))
        .when(tab.zoomed, (el) => el.child(div().text_color(t.accent).child('◱')))
        .when(tab.panes > 1, (el) => el.child(div().text_color(t.dim).text_size(10.5).child(`${tab.panes}`)))
        .child(div().id(`tab-x-${tab.id}`).text_color(t.dim).opacity(on ? 1 : 0.6).hover((s) => s.text_color(t.foreground))
          .tooltip(tr('Close tab')).on_mouse_down('left', stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run('tab.close', { id: tab.id }) })
          .child(icon('x', 11)))
    }
    return h_flex().id('deck-tabs').size_full().items_center().bg(t.chrome).border_b(1).border_color(t.border).overflow_hidden()
      .when(showLeft, (el) => el.pl(lightsRoom()).child(sideButton('tabs-show-left', 'panel-left', tr('Show sidebar'), () => toggle('deck-left')).border_r(1)))
      .when(isBoardOpen, (el) => el.child(boardTab()))
      .child(h_flex().id('deck-tab-scroll').h_full().min_w(0).overflow_x_scroll().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (activeIndex >= 0) { this.scroll.scroll_to_item(activeIndex); cx.notify() } })
        .children(tabs.map(item)))
      .child(h_flex().id('tab-new').h_full().px(12).flex_none().items_center().border_r(1).border_color(t.border)
        .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tr('New tab'))
        .on_mouse_down('left', stop)
        .on_click(() => openOverlay(newMenuSpec()))
        .child(icon('plus', 13)))
      .child(div().flex_1().h_full())
      .when(showRight, (el) => el.child(sideButton('tabs-show-right', 'panel-right', tr('Show panel'), () => togglePanel()).border_l(1))
        .when(Boolean(window()?.buttons), (el) => el.child(windowButtons(t))))
  }
}
