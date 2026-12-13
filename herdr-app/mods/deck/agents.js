// The agents column: every agent on every machine, grouped by status or machine, with its helpers.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { machines, setAgentOrder, checking, window } from 'herdr'
import { palette, MONO, icon, label, chip, seg, dot, tile, programForAgent, machineTag, machineColor, blockedNote, statusLabel, STATUS_ORDER, load, save, tr } from './ui.js'
import { agentList, contextOf, pump, rev } from './data.js'
import { boardOpen, pickAgent, selectedAgent, toggleBoard } from './nav.js'
import { agentTitle, agentElapsed, groupHelpers } from './lib/board.js'

const FILTERS = ['all', 'blocked', 'working', 'idle']

export class Agents {
  constructor(cx) {
    // A filter saved from a chip that's gone (Space) shows All.
    const saved = load('agents.filter', 'all')
    this.filter = FILTERS.includes(saved) ? saved : 'all'
    this.groupBy = load('agents.groupBy', 'status')
    this.folded = load('agents.folded', {})
    this.helpersOpen = {}
    this.seen = rev()
    if (checking()) return
    pump(cx, selectedAgent())
    cx.timer.every(2500, (cx) => {
      pump(cx, selectedAgent())
      if (rev() !== this.seen) { this.seen = rev(); cx.notify() }
    })
    // Working times and ages move on.
    cx.timer.every(5000, (cx) => { if (window()?.visible !== false) cx.notify() })
  }

  setFilter(v, cx) { this.filter = v; save('agents.filter', v); cx.notify() }
  setGroup(v, cx) { this.groupBy = v; save('agents.groupBy', v); cx.notify() }
  fold(k, cx) { this.folded = { ...this.folded, [k]: !this.folded[k] }; save('agents.folded', this.folded); cx.notify() }

  row(t, a, { helper = false, showMachine, selected, now, lines = [] }) {
    const ctx = contextOf(a)
    const pct = ctx ? Math.min(100, (ctx.used / ctx.window) * 100) : null
    const time = agentElapsed(a, now)
    const where = helper ? a.address : [a.space_name, a.branch].filter(Boolean).join(' · ')
    return h_flex().id(`agent-${a.address}`).relative().mx(6).px(8).py(7).gap(9).items_start().rounded(7).flex_none()
      .when(helper, (el) => el.pl(8 + 16 * lines.length))
      .bg(selected ? t.selected : '#00000000').hover((s) => s.bg(selected ? t.selected : t.hover)).cursor_pointer()
      .tooltip(`${a.title || agentTitle(a)}\n${a.address}${a.kind ? ` · ${a.kind}` : ''}`)
      .on_click((_e, cx) => { pickAgent(a); cx.notify() })
      .when(selected, (el) => el.child(div().absolute().left(-6).top(8).bottom(8).w(2).rounded(2).bg(t.accent)))
      .children(lines.map((l, i) => div().absolute().top(-2).left(14 + 16 * i).w(9).h(l === '│' ? 46 : 20)
        .when(Boolean(l), (el) => el.border_l(1).border_color(t.line2))
        .when(l === '└' || l === '├', (el) => el.border_b(1).rounded_bl(5))))
      .child(div().pt(5).child(dot(t, a.status, 8)))
      .child(tile(t, programForAgent(a), 18))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(a.status === 'idle' && !selected ? t.fg2 : t.foreground).child(agentTitle(a)))
          .child(div().flex_none().font_family(MONO).text_size(11).text_color(a.status === 'blocked' ? t.blocked : t.dim).child(time)))
        .child(h_flex().gap(8).items_center().font_family(MONO).text_size(11).text_color(t.dim)
          .when(showMachine && Boolean(a.machine), (el) => el.child(machineTag(t, a.machine)))
          .child(div().flex_1().min_w(0).truncate().child(where))
          .when(pct !== null, (el) => el.child(div().id(`ctx-${a.address}`).w(38).h(3).flex_none().rounded(2).bg(t.line2).overflow_hidden()
            .tooltip(tr('context {pct}%', { pct: Math.round(pct) }))
            .child(div().h_full().w(`${pct}%`).rounded(2).bg(pct > 75 ? t.warn : t.muted)))))
        .when(a.status === 'blocked', (el) => el.child(blockedNote(t, a.helper ? tr('A helper needs you') : tr('Waiting for your answer')).mt(3))))
  }

  groupHead(t, k, head, count, folded, cx) {
    return h_flex().id(`group-${k}`).w_full().px(14).pt(10).pb(6).gap(8).items_center().flex_none().cursor_pointer()
      .on_click((_e, cx) => this.fold(k, cx))
      .child(icon(folded ? 'chevron' : 'chevron-down', 10).text_color(t.dim))
      .child(head)
      .child(div().font_family(MONO).text_size(10.5).text_color(t.dim).child(String(count)))
  }

  render(cx) {
    const t = palette()
    const now = Date.now()
    const all = agentList()
    const sel = selectedAgent()
    const top = all.filter((a) => !a.helper)
    const kids = groupHelpers(all)
    const visible = top.filter((a) => this.filter === 'all' || a.status === this.filter)
    const count = (s) => top.filter((a) => a.status === s).length
    const rank = (a) => STATUS_ORDER.indexOf(a.status)
    const hosts = [null, ...machines().map((m) => m.name).filter(Boolean)]
    const groups = this.groupBy === 'status'
      ? STATUS_ORDER.map((s) => ({ k: s, list: visible.filter((a) => a.status === s), head: h_flex().gap(8).items_center().child(dot(t, s, 6)).child(label(t, statusLabel(s))) }))
      : hosts.map((m) => {
        const info = machines().find((x) => x.name === m)
        return {
          k: `m:${m ?? ''}`,
          list: visible.filter((a) => a.machine === m).sort((x, y) => rank(x) - rank(y)),
          head: h_flex().gap(8).items_center().min_w(0)
            .child(div().size(8).rounded(2).flex_none().bg(machineColor(m)))
            .child(div().text_size(12).font_medium().text_color(t.fg2).child(m ?? tr('This computer')))
            .child(div().font_family(MONO).text_size(10.5).text_color(info?.layout === 'unavailable' ? t.blocked : t.dim)
              .child(m ? (info?.layout === 'unavailable' ? tr('offline') : info?.layout === 'loading' ? tr('connecting…') : 'ssh') : tr('local'))),
        }
      })
    const order = []
    const tree = (a, lead, depth) => {
      const hs = kids.get(a.address) ?? []
      const needs = hs.some((h) => h.status === 'blocked')
      const open = this.helpersOpen[a.address] ?? true
      const out = []
      if (hs.length && (open || needs)) hs.forEach((h, i) => {
        const last = i === hs.length - 1
        out.push(this.row(t, h, { helper: true, selected: h.address === sel, now, lines: [...lead, last ? '└' : '├'] }))
        if (depth < 4) out.push(...tree(h, [...lead, last ? '' : '│'], depth + 1))
      })
      if (hs.length && depth === 0) out.push(div().id(`helpers-${a.address}`).ml(49).mb(2).font_family(MONO).text_size(11).text_color(t.dim)
        .cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.helpersOpen = { ...this.helpersOpen, [a.address]: !open }; cx.notify() })
        .child(open
          ? (hs.length > 1 ? tr('− hide {n} helpers', { n: hs.length }) : tr('− hide {n} helper', { n: hs.length }))
          : (hs.length > 1 ? tr('+ show {n} helpers', { n: hs.length }) : tr('+ show {n} helper', { n: hs.length }))))
      return out
    }
    const body = []
    for (const g of groups) {
      if (!g.list.length && this.groupBy === 'status') continue
      const folded = Boolean(this.folded[g.k])
      body.push(this.groupHead(t, g.k, g.head, g.list.length, folded, cx))
      if (folded) continue
      for (const a of g.list) {
        order.push(a.address)
        body.push(this.row(t, a, { showMachine: this.groupBy === 'status', selected: a.address === sel, now }))
        body.push(...tree(a, [], 0))
      }
      if (!g.list.length) body.push(div().pl(36).pr(14).pt(4).pb(8).font_family(MONO).text_size(12).text_color(t.dim).child(tr('No agents here.')))
    }
    if (!checking()) setAgentOrder(order)
    const boardOn = boardOpen()
    return v_flex().id('deck-agents').size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(h_flex().h(40).flex_none().pl(12).pr(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(label(t, tr('Agents'), '02'))
        .child(label(t, String(top.length), undefined, t.dim))
        .child(div().flex_1())
        .child(seg(t, 'group', [{ value: 'status', label: tr('Status') }, { value: 'machine', label: tr('Machine') }], this.groupBy, (v, cx) => this.setGroup(v, cx), { h: 24, size: 10, px: 6 }))
        .child(h_flex().id('agents-board-btn').h(24).px(8).flex_none().items_center().justify_center().rounded(6).border_1()
          .font_family(MONO).text_size(10).font_medium().cursor_pointer()
          .border_color(boardOn ? t.accent : t.line2).bg(boardOn ? t.accent : t.panel2)
          .text_color(boardOn ? t.accent_foreground : t.muted)
          .when(!boardOn, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .tooltip(boardOn ? tr('Close agent board') : tr('Open agent board'))
          .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
          .on_click(() => toggleBoard())
          .child(tr('Board').toUpperCase())))
      .child(h_flex().flex_none().flex_wrap().gap(4).px(10).py(8).border_b(1).border_color(t.border)
        .children(FILTERS.map((v) => chip(t, `filter-${v}`, v === 'all' ? tr('All') : statusLabel(v), this.filter === v, (_e, cx) => this.setFilter(v, cx), v === 'all' ? undefined : count(v)))))
      .child(v_flex().id('agents-scroll').flex_1().min_h(0).pt(6).pb(12).overflow_y_scrollbar()
        .children(body)
        .when(!visible.length, (el) => el.child(div().p(20).font_family(MONO).text_size(12).text_color(t.dim)
          .child(top.length ? tr('No agents match this filter.') : tr('Agents show up here once they report their status.')))))
  }
}
