// Draws a parsed diff: unified or side by side, wrapped or scrolling sideways, virtualized when it can be.
import { div, uniform_list } from 'gpui-kit'
import { h_flex, v_flex, Scrollbar } from 'gpui-base'
import { MONO, tr } from './ui.js'
import { pairRows } from './lib/diff.js'

const SIZE = 12
const ROW = 19
const CHAR = SIZE * 0.62
const WRAP_ROWS = 4000
const show = (s) => s.replace(/\t/g, '    ')

/** files (parseDiff) → rows for one view. */
export function diffRows(files, split) {
  const rows = []
  for (const f of files) {
    if (files.length > 1) rows.push({ k: 'file', text: f.to === f.from ? f.to : `${f.from} → ${f.to}`, add: f.add, del: f.del })
    for (const n of f.note) rows.push({ k: 'note', text: n })
    if (f.binary) rows.push({ k: 'note', text: tr('Binary file changed') })
    for (const h of f.hunks) {
      rows.push({ k: 'hunk', text: h.header })
      if (split) for (const [l, r] of pairRows(h)) rows.push({ k: 'pair', l, r })
      else for (const l of h.lines) rows.push({ k: 'line', l })
    }
  }
  return rows
}

function longest(rows) {
  let n = 0
  for (const r of rows) {
    const s = r.k === 'line' ? r.l.s : r.text ?? ''
    if (s.length > n) n = s.length
  }
  return n
}

function cell(t, text, w, color) {
  return div().w(w).flex_none().pr(8).text_right().text_color(color ?? t.dim).child(text === undefined || text === null ? '' : String(text))
}

function row(t, r, wrap) {
  const base = (el) => (wrap ? el.min_h(ROW) : el.h(ROW)).flex_none()
  if (r.k === 'file') return base(h_flex().px(12).gap(10).items_center().bg(t.subtle).text_color(t.foreground))
    .child(div().flex_1().min_w(0).truncate().child(r.text))
    .child(div().text_color(t.add).child(`+${r.add}`)).child(div().text_color(t.del).child(`−${r.del}`))
  if (r.k === 'hunk') return base(div().px(12).flex().items_center().bg(t.done + '12').text_color(t.ansi12).truncate()).child(r.text)
  if (r.k === 'note') return base(div().px(12).flex().items_center().text_color(t.muted).truncate()).child(r.text)
  if (r.k === 'line') {
    const l = r.l
    const color = l.t === 'add' ? t.add : l.t === 'del' ? t.del : t.fg2
    return base(h_flex().items_start()).bg(l.t === 'add' ? t.add + '1a' : l.t === 'del' ? t.del + '1a' : '#00000000')
      .child(cell(t, l.o, 44, l.t === 'del' ? t.del + '99' : t.dim))
      .child(cell(t, l.n, 44, l.t === 'add' ? t.add + '99' : t.dim))
      .child(div().w(16).flex_none().text_center().text_color(l.t === 'ctx' ? t.dim : color).child(l.t === 'add' ? '+' : l.t === 'del' ? '−' : ''))
      .child(div().flex_1().pr(20).text_color(color).when(wrap, (el) => el.min_w(0).whitespace_normal()).when(!wrap, (el) => el.whitespace_nowrap())
        .child(show(l.s) || ' '))
  }
  const side = (l, which) => {
    const kind = !l ? 'empty' : l.t
    const tone = kind === 'add' ? t.add : kind === 'del' ? t.del : t.fg2
    return h_flex().flex_1().min_w(0).items_start().overflow_hidden()
      .bg(kind === 'add' ? t.add + '1a' : kind === 'del' ? t.del + '1a' : kind === 'empty' ? t.subtle : '#00000000')
      .when(which === 'L', (el) => el.border_r(1).border_color(t.border))
      .child(cell(t, l ? (which === 'L' ? l.o : l.n) : '', 40))
      .child(div().flex_1().min_w(0).pr(10).text_color(tone).when(wrap, (el) => el.whitespace_normal()).when(!wrap, (el) => el.whitespace_nowrap().overflow_hidden())
        .child(l ? show(l.s) || ' ' : ''))
  }
  return base(h_flex().items_start()).child(side(r.l, 'L')).child(side(r.r, 'R'))
}

/** The diff's area; fills its container, which needs a definite height. */
export function diffView(t, id, rows, { split, wrap }) {
  const text = (el) => el.font_family(MONO).text_size(SIZE).line_height(`${ROW}px`)
  if (!rows.length) return div()
  if (wrap || rows.length <= 60) {
    return text(v_flex().id(`${id}-plain`).size_full().overflow_y_scrollbar().pb(20))
      .children(rows.slice(0, WRAP_ROWS).map((r) => row(t, r, wrap)))
      .when(rows.length > WRAP_ROWS, (el) => el.child(div().p(12).text_color(t.dim).child(tr('… {n} more lines', { n: rows.length - WRAP_ROWS }))))
  }
  const width = split ? null : Math.max(300, longest(rows) * CHAR + 140)
  const list = uniform_list(`${id}-rows`, rows.length, (i) => String(i), (range) => rows.slice(range.start, range.end).map((r) => row(t, r, false))).size_full()
  return text(div().size_full().relative())
    .child(split ? list
      : div().id(`${id}-x`).size_full().overflow_x_scrollbar().child(div().min_w(width).w_full().h_full().child(list)))
    .child(Scrollbar.vertical(`${id}-rows`).absolute().inset_0())
}
