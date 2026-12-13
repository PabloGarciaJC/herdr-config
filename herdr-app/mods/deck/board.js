// Agent board: read-only four-column status overview across every space. Clicking a card jumps to its tab.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { spaces, settings, setAgentOrder, checking, window } from 'herdr'
import { palette, MONO, dot, tile, programForAgent, machineTag, blockedNote, statusLabel, STATUS_ORDER, mix, tr } from './ui.js'
import { agentList } from './data.js'
import { boardActive, pickAgent, selectedAgent } from './nav.js'
import { spaceMark } from './tabs.js'
import { agentTitle, agentElapsed, boardColumns, boardLayoutMode } from './lib/board.js'

const statusColor = (t, s) => ({ blocked: t.blocked, working: t.working, done: t.done, idle: t.idle ?? t.dim })[s] ?? t.dim

export class Board {
  constructor(cx) {
    this.width = 0
    if (checking()) return
    cx.timer.every(5000, (cx) => {
      if (window()?.visible !== false && boardActive()) cx.notify()
    })
  }

  card(t, a, helpers, space, current, now) {
    const color = statusColor(t, a.status)
    const elapsed = agentElapsed(a, now)
    const timeColor = a.status === 'idle' ? t.dim : color
    const bg = a.status === 'blocked' ? mix(t.panel2, t.blocked, 0.06) : t.panel2
    const border = current ? mix(t.line2, color, 0.48) : t.border
    const prog = programForAgent(a)
    const title = agentTitle(a)
    const stripe = color + (a.status === 'idle' ? '99' : 'e6')
    return div().id(`board-card-${a.address}`).w_full().flex_none().rounded(8).overflow_hidden()
      .bg(bg).border_1().border_color(border).cursor_pointer()
      .hover((s) => s.border_color(color).bg(t.elevated))
      .tooltip(`${a.title || title}\n${a.space_name || ''}${a.tab_name ? ` / ${a.tab_name}` : ''} · ${a.address}`)
      .on_click(() => pickAgent(a))
      .child(v_flex().w_full().min_w(0).rounded(7).border_l(3).border_color(stripe)
        .hover((s) => s.border_color(color))
        .px(11).py(10).gap(8)
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(tile(t, prog, 16))
          .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(prog?.name ?? a.address))
          .child(machineTag(t, a.machine)))
        .child(div().max_h(36).overflow_hidden().text_size(13).line_height('18px').font_medium()
          .text_color(a.status === 'idle' ? t.fg2 : t.foreground).child(title))
        .when(a.status === 'blocked', (el) => el.child(blockedNote(t, tr('Waiting for your answer'), { size: 10.5, px: 7 })))
        .child(h_flex().pt(2).gap(8).items_center().justify_between().min_w(0)
          .child(h_flex().flex_1().min_w(0).gap(5).items_center()
            .when(Boolean(space), (el) => el.child(spaceMark(space, 14)))
            .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11).text_color(t.muted).child(a.space_name || space?.name || ''))
            .when(helpers.length > 0, (el) => el.child(div().px(5).py(1).flex_none().rounded(4).border_1().border_color(t.line2).bg(t.hover)
              .font_family(MONO).text_size(10).font_medium().text_color(t.muted)
              .tooltip(helpers.length > 1 ? tr('{n} helpers', { n: helpers.length }) : tr('{n} helper', { n: helpers.length }))
              .child(`+${helpers.length}`))))
          .child(div().flex_none().font_family(MONO).text_size(10.5).font_medium().text_color(timeColor).child(elapsed))))
  }

  column(t, { status, cards }, { allSpaces, helpersOf, sel, now, independent }) {
    const color = statusColor(t, status)
    const countBg = status === 'idle' ? t.muted + '1a' : color + '1f'
    const countBorder = status === 'idle' ? t.line2 : color + '47'
    const countText = status === 'idle' ? t.muted : color
    const list = cards.length > 0
      ? cards.map((a) => {
        const hs = helpersOf(a.address)
        const sp = allSpaces.find((s) => s.id === a.space)
        const current = a.address === sel || hs.some((h) => h.address === sel)
        return this.card(t, a, hs, sp, current, now)
      })
      : [div().py(22).px(12).rounded(8).border_1().border_color(t.border).text_center()
        .font_family(MONO).text_size(11).text_color(t.dim).child(tr('No agents'))]

    const cardsWrap = v_flex().id(`board-cards-${status}`).gap(8)
      .when(independent, (el) => el.flex_1().min_h(0).overflow_y_scrollbar().pr(2))
      .children(list)

    return v_flex().id(`board-col-${status}`).flex_1().min_w(0).rounded(10).border_1().border_color(t.border)
      .bg(mix(t.canvas, t.chrome, 0.78)).p(10).gap(10)
      .when(independent, (el) => el.h_full().min_h(0))
      .child(h_flex().pb(8).px(4).gap(8).items_center().flex_none().border_b(1).border_color(t.border)
        .child(dot(t, status, 7))
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(statusLabel(status)))
        .child(div().flex_1())
        .child(h_flex().min_w(20).h(18).px(6).items_center().justify_center().rounded(5).border_1()
          .border_color(countBorder).bg(countBg)
          .font_family(MONO).text_size(10.5).font_semibold().text_color(countText).child(String(cards.length))))
      .child(cardsWrap)
  }

  render() {
    const t = palette()
    const now = Date.now()
    const allSpaces = spaces()
    const all = agentList()
    const sel = selectedAgent()
    const { top, columns, helpersOf, order } = boardColumns(all, STATUS_ORDER)
    if (!checking() && boardActive() && order.length) setAgentOrder(order)

    const mode = boardLayoutMode(this.width)
    const compactHead = this.width > 0 && this.width < 560
    const colOpts = { allSpaces, helpersOf, sel, now, independent: mode === 'wide' }

    const stage = mode === 'wide'
      ? h_flex().flex_1().min_h(0).p(16).gap(12).items_stretch()
        .children(columns.map((c) => this.column(t, c, colOpts)))
      : mode === 'medium'
        ? v_flex().id('board-stage-scroll').flex_1().min_h(0).overflow_y_scrollbar().p(16).gap(12)
          .child(h_flex().w_full().gap(12).items_stretch().children(columns.slice(0, 2).map((c) => this.column(t, c, colOpts))))
          .child(h_flex().w_full().gap(12).items_stretch().children(columns.slice(2, 4).map((c) => this.column(t, c, colOpts))))
        : v_flex().id('board-stage-scroll').flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(10)
          .children(columns.map((c) => this.column(t, c, colOpts)))

    return v_flex().id('deck-board-root').size_full().min_h(0).rounded(8).border_1().border_color(t.border).bg(t.canvas).overflow_hidden()
      .on_size_change(({ width }, cx) => {
        const logical = Math.round(width / (Number(settings()?.zoom) || 1))
        if (logical !== this.width) { this.width = logical; cx.notify() }
      })
      .child(v_flex().flex_none().rounded_t(7).bg(t.chrome).border_b(1).border_color(t.border)
        .child(h_flex().h(52).px(18).gap(9).items_center().min_w(0)
          .child(h_flex().gap(2.5).items_center().flex_none()
            .children([12, 8, 15].map((h) => div().w(3.5).h(h).rounded(1.5).bg(t.accent))))
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child(tr('Agent board')))
          .when(!compactHead, (el) => el
            .child(div().font_family(MONO).text_size(15).text_color(t.line2).child('/'))
            .child(div().font_family(MONO).text_size(10.5).font_medium().text_color(t.muted).child(tr('All spaces').toUpperCase())))
          .child(div().flex_1())
          .when(!compactHead, (el) => el.child(div().font_family(MONO).text_size(11).text_color(t.muted)
            .child(tr('{agents} agents · {spaces} spaces', { agents: top.length, spaces: allSpaces.length }))))
          .child(h_flex().h(22).px(8).gap(6).flex_none().items_center().rounded_full().border_1()
            .border_color(t.accent + '42').bg(t.accent + '14')
            .font_family(MONO).text_size(10).font_medium().text_color(t.accent)
            .child(div().size(6).rounded_full().bg(t.accent).loop('opacity', { from: 0.35, to: 1, period: 1400 }))
            .child(tr('Live').toUpperCase())))
        .when(top.length > 0, (el) => el.child(h_flex().w_full().h(2).gap(2).bg(t.border)
          .children(columns.filter((c) => c.cards.length > 0).map((c) =>
            div().h_full().flex_grow(c.cards.length).bg(statusColor(t, c.status)).opacity(0.85))))))
      .child(stage)
  }
}
