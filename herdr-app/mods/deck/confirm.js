// Confirmation dialog overlay (Delete file/folder, Unsaved changes): posts the chosen action
// value to `props.replyKey` via shared() and closes itself.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { props, openOverlay, closeOverlay, setShared } from 'herdr'
import { palette, MONO, machineTag, tr } from './ui.js'
import { basename } from './lib/format.js'

/** Opens the shared Save / Discard / Cancel prompt for an unsaved file. */
export function openUnsavedDialog({ path, on, body, replyKey, token }) {
  openOverlay({
    mod: 'deck',
    kind: 'dialog',
    width: 400,
    height: 178,
    props: {
      part: 'confirm',
      title: tr('Unsaved changes'),
      target: basename(path),
      machine: on ?? null,
      body,
      replyKey,
      token,
      actions: [
        { label: tr('Cancel'), value: 'cancel' },
        { label: tr('Discard'), value: 'discard', tone: 'danger' },
        { label: tr('Save'), value: 'save', tone: 'primary', default: true },
      ],
    },
  })
}

export class ConfirmDialog {
  constructor(cx, p = {}) {
    this.p = p
    this.focus = cx.focus_handle()
    this.focus.focus()
  }

  dismiss() {
    closeOverlay(props().overlay)
  }

  choose(value) {
    if (this.p.replyKey) setShared(this.p.replyKey, { token: this.p.token, value, at: Date.now() })
    this.dismiss()
  }

  actionButton(t, a, i) {
    const primary = a.tone === 'primary'
    const danger = a.tone === 'danger'
    const bg = primary ? t.accent : danger ? t.del : '#00000000'
    const fg = primary ? t.accent_foreground : danger ? t.dangerFg : t.fg2
    const border = primary ? t.accent : danger ? t.del : t.line2
    return h_flex().id(`confirm-act-${i}`).h(30).px(12).items_center().justify_center().rounded(7).border_1()
      .border_color(border).bg(bg).text_size(12.5).font_medium().text_color(fg).cursor_pointer()
      .when(!primary && !danger, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .when(primary || danger, (el) => el.hover((s) => s.opacity(0.9)))
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.choose(a.value) })
      .child(a.label)
  }

  render() {
    const t = palette()
    const actions = this.p.actions ?? []
    const defaultAction = actions.find((a) => a.default)
    return v_flex().id('deck-confirm').size_full().bg(t.surface).text_color(t.foreground).overflow_hidden()
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === 'escape') { cx.stop_propagation(); this.dismiss() }
        else if (e.key === 'enter' && defaultAction) { cx.stop_propagation(); this.choose(defaultAction.value) }
      })
      .child(div().px(18).pt(16).pb(8).text_size(14.5).font_semibold().text_color(t.foreground).child(this.p.title ?? ''))
      .child(v_flex().flex_1().min_h(0).px(18).pb(14).gap(8)
        .when(Boolean(this.p.target), (el) => el.child(
          h_flex().px(10).py(7).gap(7).items_center().rounded(7).border_1().border_color(t.line2).bg(t.panel2)
            .when(Boolean(this.p.machine), (row) => row.child(machineTag(t, this.p.machine)))
            .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(12).text_color(t.foreground).child(this.p.target)),
        ))
        .when(Boolean(this.p.body), (el) => el.child(div().text_size(12.5).line_height('18px').text_color(t.muted).child(this.p.body))))
      .child(h_flex().px(18).py(12).gap(8).justify_end().items_center().border_t(1).border_color(t.border).bg(t.panel2)
        .children(actions.map((a, i) => this.actionButton(t, a, i))))
  }
}
