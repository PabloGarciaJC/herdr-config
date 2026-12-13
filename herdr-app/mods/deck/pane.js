// A pane's header: program, machine, folder, branch, the agent's context and status, pane controls.
import { div } from 'gpui-kit'
import { h_flex } from 'gpui-base'
import { panes, props, run, home, spaces, window, shared } from 'herdr'
import { palette, MONO, icon, iconButton, tile, programFor, machineTag, pill, statusLabel, tr } from './ui.js'
import { agentList, contextOf, rev } from './data.js'
import { kfmt, machineOf, tildify, duration, num } from './lib/format.js'
import { BROWSER_TABS, browserTabKey } from './browser.js'

export class PaneHead {
  constructor(cx) {
    this.hovered = false
    this.seen = rev()
    // The agents column gathers usage; follow it without asking again.
    cx.timer.every(3000, (cx) => {
      if (window()?.visible === false) return
      if (rev() !== this.seen) { this.seen = rev(); cx.notify() }
    })
  }

  render() {
    const id = props()?.pane
    const all = panes()
    const p = all.find((x) => x.pane === id)
    if (!p) return div()
    const t = palette()
    const machine = machineOf(p.terminal ?? p.pane)
    const agent = p.program?.agent ? agentList().find((a) => a.pane === p.pane) : null
    const ctx = agent ? contextOf(agent) : null
    // A mod pane (a file or browser opened in a tab): its tab's name and owning space.
    const modOwner = p.mod ? spaces().find((s) => (s.tabs ?? []).some((tb) => tb.id === p.tab)) : null
    const modTab = modOwner?.tabs?.find((tb) => tb.id === p.tab) ?? null
    const browserMeta = modTab ? shared(BROWSER_TABS)?.[browserTabKey(modOwner.id, modTab.name)] : null
    const shownMachine = machine ?? browserMeta?.on ?? null
    const prog = programFor(shownMachine, p.program, p.app, agent?.argv ?? null)
    const name = p.name || modTab?.name || (prog?.agent || prog?.shell ? prog.name : null) || p.title || prog?.name || tr('terminal')
    const where = p.cwd ? (machine ? p.cwd : tildify(p.cwd, home())) : ''
    const st = p.status
    const ink = p.focused ? t.foreground : t.muted
    return h_flex().id(`deck-pane-${id}`).size_full().pl(12).pr(6).gap(10).items_center().bg(t.surface).border_b(1).border_color(t.border)
      .font_family(MONO).text_size(11.5).text_color(t.muted).overflow_hidden()
      .on_hover((over, cx) => { this.hovered = over; cx.notify() })
      .on_click(() => run('pane.focus', { pane: id }))
      .child(p.mod ? icon(browserMeta ? 'globe' : 'file', 14).text_color(t.muted) : tile(t, prog, 16))
      .child(div().flex_none().max_w(200).truncate().font_medium().text_color(ink).child(name))
      .when(Boolean(shownMachine), (el) => el.child(machineTag(t, shownMachine)))
      .child(div().min_w(0).truncate().text_color(t.dim).child(where))
      .when(Boolean(p.branch), (el) => el.child(h_flex().flex_none().gap(5).items_center()
        .child(icon('branch', 12).text_color(t.accent)).child(div().max_w(160).truncate().text_color(t.fg2).child(p.branch))))
      .child(div().flex_1())
      .when(Boolean(p.zoomed), (el) => el.child(h_flex().id(`deck-zoomed-${id}`).flex_none().h(18).px(6).gap(4).items_center().rounded(5)
        .bg(t.accent + '24').text_color(t.accent).text_size(10.5).cursor_pointer().tooltip(tr('Show all panes'))
        .on_click((_e, cx) => { cx.stop_propagation(); run('pane.zoom', { pane: id }) })
        .child(`${tr('ZOOMED')} · ${all.filter((o) => o.tab === p.tab).length}`)))
      .when(Boolean(ctx), (el) => el.child(div().id(`deck-ctx-${id}`).flex_none().text_color(ctx.used / ctx.window > 0.75 ? t.warn : t.dim)
        .tooltip(tr('Context used: {used} of {window} tokens', { used: num(ctx.used), window: num(ctx.window) }))
        .child(`ctx ${kfmt(ctx.used)}/${kfmt(ctx.window)}`)))
      .when(Boolean(st) && st !== 'idle', (el) => el.child(pill(t, st, st === 'working' && agent?.since ? `${statusLabel(st)} · ${duration(Date.now() - agent.since)}` : statusLabel(st), 18)))
      .when(this.hovered || p.focused, (el) => el
        .child(iconButton(t, `deck-sr-${id}`, 'split', tr('Split right'), () => run('pane.split', { direction: 'right', pane: id }), { size: 24, glyph: 14 }))
        .child(iconButton(t, `deck-sd-${id}`, 'split-down', tr('Split down'), () => run('pane.split', { direction: 'down', pane: id }), { size: 24, glyph: 14 }))
        .child(iconButton(t, `deck-z-${id}`, p.zoomed ? 'min' : 'max', p.zoomed ? tr('Unzoom') : tr('Zoom'), () => run('pane.zoom', { pane: id }), { size: 24, glyph: 14, on: p.zoomed }))
        .child(iconButton(t, `deck-x-${id}`, 'x', tr('Close pane'), () => run('pane.close', { pane: id }), { size: 24, glyph: 13 })))
  }
}
