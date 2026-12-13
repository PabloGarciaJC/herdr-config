// The look of the browser tab: Deck's shared palette, words and elements come from kit.js (the same file in
// every Deck mod); this adds the mod's own icons.
import { svg } from 'gpui-kit'
import { h_flex } from 'gpui-base'

export * from './kit.js'

export const icon = (name, size = 15) => svg(`mods/deck-browser/icons/${name}.svg`).size(size).flex_none()

export function iconButton(t, id, name, tip, onClick, { on = false, size = 28, glyph = 15 } = {}) {
  return h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(6)
    .text_color(on ? t.accent : t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(on ? t.accent : t.foreground))
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx) })
    .child(icon(name, glyph))
}
