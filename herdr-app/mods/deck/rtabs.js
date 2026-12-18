// The panel's page tabs: Files, Git, Agent, DB.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { agents, exec, watchFolder, window, checking, run, openOverlay } from 'herdr'
import { palette, MONO, iconButton, icon, windowButtons, tr, load, save } from './ui.js'
import { deckSettingsSpec } from './settings.js'
import { agentList } from './data.js'
import { PANELS, enabledPanels, activePanel, showPanel, toggle, here, rightFit, fitRight, pickAgent } from './nav.js'
import { parseStatusZ } from './lib/gitparse.js'

const RAIL_ICONS = { agent: 'agent-bot', files: 'folder', git: 'branch', db: 'database' }

const ORDER_KEY = 'deck.rtabs.order'

export class PanelTabs {
  constructor(cx) {
    this.order = load(ORDER_KEY, []) // the page ids in the order the person left them
    this.drag = null // { id, at }: the tab pressed with the left button, to move it where it is released
    // The Git badge: changed files in the focused terminal's repository. Counted here, so it
    // follows tabs and stays current while the Git page is hidden or not yet opened.
    this.changes = 0
    if (checking()) return
    cx.timer.every(10_000, (cx) => {
      if (window()?.visible !== false && (this.on || !this.watch)) this.count(cx)
    })
  }

  close() {
    this.watch?.cancel()
  }

  /** The pages in the saved order; a page the order doesn't know yet (a new one) goes last. */
  ordered() {
    const all = enabledPanels()
    const known = (Array.isArray(this.order) ? this.order : []).map((id) => all.find((p) => p.id === id)).filter(Boolean)
    return [...known, ...all.filter((p) => !known.includes(p))]
  }

  /** The tab `id` takes the place of the tab `target` (it lands after it when moved right, before it when moved left). */
  move(id, target) {
    const ids = this.ordered().map((p) => p.id)
    const from = ids.indexOf(id)
    const to = ids.indexOf(target)
    if (from < 0 || to < 0 || from === to) return
    ids.splice(from, 1)
    ids.splice(to, 0, id)
    this.order = ids
    save(ORDER_KEY, ids)
  }

  sync(cx) {
    return // no Git badge: nothing to keep in sync
    if (checking()) return
    const h = here()
    const key = JSON.stringify([h.on, h.cwd])
    if (key === this.key) return
    this.key = key
    this.on = h.on
    this.cwd = h.cwd
    this.watch?.cancel()
    this.watch = null
    this.watchKey = null
    // The old count stays until the new one lands, so moving between tabs of one repo doesn't blink.
    if (!this.cwd) this.changes = 0
    this.count(cx)
  }

  count(cx) {
    return // the Git badge was removed; CHANGES inside the Git page shows the count
    if (!this.cwd || this.counting === this.key) return
    const key = this.key
    this.counting = key
    cx.spawn(async (cx) => {
      try {
        const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: this.cwd, on: this.on })
        if (this.key !== key) return
        if (top.code !== 0) { this.changes = 0; return }
        const root = top.stdout.trim()
        const st = await exec('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: root, on: this.on })
        if (this.key !== key) return
        this.changes = st.code === 0 ? parseStatusZ(st.stdout).length : 0
        if (!this.on && this.watchKey !== key) this.startWatch(cx, root)
      } catch {
        // The machine can't be reached: no count until it can.
        if (this.key === key) this.changes = 0
      } finally {
        if (this.counting === key) this.counting = null
        cx.notify()
      }
    })
  }

  startWatch(cx, root) {
    const key = this.key
    this.watchKey = key
    cx.spawn(async (cx) => {
      const mine = () => this.watchKey === key
      try {
        while (mine()) {
          const w = (this.watch = watchFolder(root))
          const paths = await w
          if (!paths.length || !mine()) continue
          await cx.sleep(800)
          this.count(cx)
        }
      } catch {
        // Cancelled or unwatchable: the 10 s refresh takes over.
      }
      if (mine()) this.watch = null
    })
  }

  render(cx) {
    this.sync(cx)
    const fit = checking() ? null : rightFit() // the window got narrower than the panel (or wide again): fit it, after this pass
    if (fit && !this.fitQueued) { this.fitQueued = true; cx.timer.after(0, () => { this.fitQueued = false; fitRight(rightFit()) }) }
    const t = palette()
    const on = activePanel()
    // The page on show was switched off in Settings: move to the first one that is left.
    const left = this.ordered()
    if (on && !left.some((p) => p.id === on)) {
      if (!this.leaving) { this.leaving = true; cx.spawn(async () => { showPanel(left[0].id); this.leaving = false }) }
    }
    const blocked = agents().filter((a) => a.status === 'blocked').length
    // A vertical rail on the window's right edge: one icon per page (its name on hover), the panel and window buttons at the bottom.
    // A rounded capsule apart from the window edge, like the panel card next to it.
    return v_flex().size_full().bg(t.chrome).py(8).px(8).child(v_flex().id('deck-rtabs').flex_1().min_h(0).w_full().items_center().py(6).gap(4)
      .rounded(12).border_1().border_color(t.border).bg(t.chrome)
      .children(this.ordered().map((p) => v_flex().id(`rtab-${p.id}`).relative().size(32).flex_none().items_center().justify_center().rounded(8)
        .when(on === p.id, (el) => el.bg(t.accent + '24'))
        .text_color(on === p.id ? t.accent : t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(on === p.id ? t.accent : t.foreground))
        .tooltip({ files: tr('Files'), git: tr('Git'), agent: tr('Agent'), db: tr('DB') }[p.id])
        .on_mouse_down('left', (_e, cx) => { cx.stop_propagation(); this.drag = { id: p.id, at: Date.now() } })
        // Press an icon and release over another: it takes that position (a plain click releases on its own icon).
        .on_mouse_up('left', (_e, cx) => {
          const d = this.drag
          this.drag = null
          if (!d || d.id === p.id || Date.now() - d.at > 8000) return
          cx.stop_propagation()
          this.move(d.id, p.id)
          cx.notify()
        })
        .on_click(() => showPanel(p.id))
        .child(icon(RAIL_ICONS[p.id], 17))
        .when(p.id === 'agent' && blocked > 0, (el) => el.child(div().absolute().top(3).right(3).size(6).rounded_full().bg(t.blocked)))))
      )
  }
}

/** The bar over the panel: search, agents that need you, settings, and the panel and window buttons. */
export class PanelHead {
  constructor(cx) {
    cx.timer.every(2_000, (cx) => cx.notify()) // the agents' count follows without a click
  }

  render(cx) {
    const t = palette()
    const blocked = agentList().filter((a) => a.status === 'blocked')
    const bell = h_flex().id('rhead-bell').relative().size(28).flex_none().items_center().justify_center().rounded(6)
      .text_color(blocked.length ? t.blocked : t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(blocked.length ? t.blocked : t.foreground))
      .tooltip(blocked.length ? tr('{n} agent(s) need you', { n: blocked.length }) : tr('No agent needs you'))
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (blocked[0]) pickAgent(blocked[0]); else showPanel('agent') })
      .child(icon('bell', 15))
      .when(blocked.length > 0, (el) => el.child(h_flex().absolute().top(0).right(0).min_w(14).h(14).px(3).rounded_full().items_center().justify_center()
        .bg(t.blocked).text_color(t.chrome).font_family(MONO).text_size(9).font_bold().child(String(Math.min(blocked.length, 9)))))
    return h_flex().id('deck-rhead').size_full().px(8).gap(4).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().flex_1())
      .child(iconButton(t, 'rhead-search', 'search', tr('Search'), () => run('app.palette')))
      .child(bell)
      .child(iconButton(t, 'rhead-settings', 'settings', tr('Settings'), () => run('app.settings')))
      .child(iconButton(t, 'rhead-deck', 'sliders', tr('Deck settings'), () => openOverlay(deckSettingsSpec())))
      .child(div().w(1).h(18).mx(4).bg(t.border))
      .child(iconButton(t, 'rhead-hide', 'panel-right', tr('Hide panel'), () => toggle('deck-right'), { on: true }))
      .when(Boolean(window()?.buttons), (el) => el.child(windowButtons(t)))
  }
}
