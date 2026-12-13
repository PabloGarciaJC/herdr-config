// The panel's page tabs: Files, Git, Agent, System.
import { div } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import { agents, exec, watchFolder, window, checking } from 'herdr'
import { palette, MONO, iconButton, windowButtons, tr } from './ui.js'
import { PANELS, activePanel, showPanel, toggle, here } from './nav.js'
import { parseStatusZ } from './lib/gitparse.js'

export class PanelTabs {
  constructor(cx) {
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
    const t = palette()
    const on = activePanel()
    const blocked = agents().filter((a) => a.status === 'blocked').length
    return h_flex().id('deck-rtabs').size_full().items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .children(PANELS.map((p) => h_flex().id(`rtab-${p.id}`).relative().h_full().px(14).gap(8).flex_none().items_center()
        .border_r(1).border_color(t.border).font_family(MONO).text_size(11).font_medium()
        .text_color(on === p.id ? t.foreground : t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .on_click(() => showPanel(p.id))
        .child({ files: tr('Files'), git: tr('Git'), agent: tr('Agent'), system: tr('System') }[p.id].toUpperCase())
        .when(p.id === 'agent' && blocked > 0, (el) => el.child(div().size(6).rounded_full().bg(t.blocked)))
        .when(on === p.id, (el) => el.child(div().absolute().bottom(0).left(0).right(0).h(2).bg(t.accent)))))
      .child(div().flex_1())
      .child(h_flex().pr(6).child(iconButton(t, 'rtabs-hide', 'panel-right', tr('Hide panel'), () => toggle('deck-right'), { on: true })))
      .when(Boolean(window()?.buttons), (el) => el.child(windowButtons(t)))
  }
}
