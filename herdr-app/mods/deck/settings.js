// Deck settings: a dialog laid out like Herdr's Settings (sections on the left, grouped rows on
// the right). Sections: Appearance (theme mode & accent color), Agent entries (per machine), and Language.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { props, closeOverlay, setShared, appHome, readTextFile, writeTextFile, notify, checking } from 'herdr'
import { palette, MONO, icon, iconButton, seg, lang, accent, tr } from './ui.js'
import { pickAccent } from './nav.js'
import { LANGS } from './lib/i18n.js'
import { ACCENTS, DEFAULT_ACCENT, accentLabel, accentTone, parseAppearanceJson, patchAppearanceJson } from './lib/theme.js'
import { AgentEntriesSection } from './entries.js'

/** Opens the dialog (from the left column's footer, or from NewMenu's Configure button). */
export const deckSettingsSpec = ({ section = 'appearance', machine = null } = {}) => ({
  mod: 'deck',
  kind: /** @type {'dialog'} */ ('dialog'),
  width: 820,
  height: 580,
  props: { part: 'settings', section, machine },
})

export class DeckSettings {
  constructor(cx, p = {}) {
    this.section = p.section === 'agents' || p.section === 'language' ? p.section : 'appearance'
    this.entries = new AgentEntriesSection(p.machine ?? null)
    this.appearance = 'system'
    this.settingsRaw = null
    if (!checking()) this.loadAppearance(cx)
  }

  close() {
    this.entries.close()
  }

  /** The close button. */
  dismiss() {
    closeOverlay(props().overlay)
  }

  settingsFile() {
    return `${appHome()}/settings.json`
  }

  loadAppearance(cx) {
    cx.spawn(async (cx) => {
      const raw = await readTextFile(this.settingsFile()).catch(() => null)
      this.settingsRaw = raw
      const parsed = parseAppearanceJson(raw)
      if (parsed) this.appearance = parsed
      cx.notify()
    })
  }

  /** Updates Herdr's settings.json `appearance` using compare-and-swap so external edits aren't clobbered. */
  pickAppearance(mode, cx) {
    if (checking()) return
    this.appearance = mode
    cx.notify()
    cx.spawn(async (cx) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const raw = await readTextFile(this.settingsFile()).catch(() => null)
        const next = patchAppearanceJson(raw, mode)
        if (next === null) {
          notify({ title: tr('settings.json has errors: fix it first'), level: 'error' })
          return
        }
        try {
          await writeTextFile(this.settingsFile(), next, raw)
          this.settingsRaw = next
          cx.notify()
          return
        } catch {
          // Concurrent write: re-read and retry.
        }
      }
      notify({ title: tr('Not saved to settings.json'), level: 'error' })
    })
  }

  row(t, title, about, control) {
    return h_flex().w_full().min_h(52).px(16).py(12).gap(12).items_center().flex_wrap()
      .child(v_flex().flex_grow(1).flex_basis(130).min_w(0).gap(3)
        .child(div().text_size(13.5).text_color(t.foreground).child(title))
        .child(div().text_size(12).line_height('17px').text_color(t.muted).child(about)))
      .child(div().flex_none().child(control))
  }

  swatch(t, a, current, language) {
    const active = a.id === current.id
    const tone = accentTone(a, t.light)
    const name = accentLabel(a, language, t.light)
    return h_flex().id(`ds-accent-${a.id}`).flex_1().min_w(0).h(38).px(10).gap(8).items_center().rounded(8).border_1()
      .border_color(active ? t.accent : t.line2).bg(active ? t.accent + '24' : t.inset)
      .text_size(12).font_medium().text_color(active ? t.foreground : t.fg2).cursor_pointer()
      .when(!active, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(`${name} · ${tone.hex}${a.isDefault ? ` (${tr('Default')})` : ''}`)
      .on_click(() => pickAccent(a.id))
      .child(h_flex().size(16).flex_none().items_center().justify_center().rounded_full().bg(tone.hex)
        .when(active, (el) => el.child(icon('check', 10).text_color(tone.fg))))
      .child(div().flex_1().min_w(0).truncate().child(name))
  }

  appearanceBody(t) {
    const current = accent()
    const tone = accentTone(current, t.light)
    const language = lang()
    const label = accentLabel(current, language, t.light)
    const modes = [
      { value: 'system', label: tr('System') },
      { value: 'light', label: tr('Light') },
      { value: 'dark', label: tr('Dark') },
    ]
    return v_flex().w_full()
      .child(div().px(2).pb(8).text_size(13).font_semibold().text_color(t.foreground).child(tr('Appearance')))
      .child(v_flex().w_full().rounded(11).border_1().border_color(t.border).bg(t.surface)
        .child(this.row(t, tr('Theme mode'), tr('Synced with Herdr Settings › Look › Appearance.'),
          seg(t, 'ds-mode', modes, this.appearance, (v, cx) => this.pickAppearance(v, cx), { h: 28, size: 11.5 })))
        .child(this.row(t, tr('Accent color'), tr('Highlights active tabs, buttons and focus borders.'),
          h_flex().h(24).px(9).gap(6).items_center().rounded_full().border_1().border_color(t.line2).bg(t.subtle)
            .font_family(MONO).text_size(11).font_medium().text_color(t.fg2)
            .child(div().size(8).rounded_full().bg(tone.hex))
            .child(label)
            .child(div().text_color(t.dim).child(current.isDefault ? tr('Default') : tone.hex))).border_t(1).border_color(t.border))
        .child(v_flex().w_full().px(16).pt(14).pb(16).gap(8).border_t(1).border_color(t.border)
          .child(h_flex().w_full().gap(8).children(ACCENTS.slice(0, 4).map((a) => this.swatch(t, a, current, language))))
          .child(h_flex().w_full().gap(8).children(ACCENTS.slice(4, 8).map((a) => this.swatch(t, a, current, language))))))
      .child(h_flex().px(2).pt(8).items_center().justify_between()
        .child(div().text_size(12).line_height('17px').text_color(t.muted).child(tr('Saved on this computer.')))
        .when(!current.isDefault, (el) => el.child(div().id('ds-accent-reset').font_family(MONO).text_size(11.5).font_medium()
          .text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.accent))
          .on_click(() => pickAccent(DEFAULT_ACCENT))
          .child(tr('Reset')))))
  }

  languageBody(t) {
    return v_flex().w_full()
      .child(div().px(2).pb(8).text_size(13).font_semibold().text_color(t.foreground).child(tr('Language')))
      .child(v_flex().w_full().rounded(11).border_1().border_color(t.border).bg(t.surface)
        .child(this.row(t, tr('Display language'), tr('The language the deck’s panels and dialogs use.'),
          seg(t, 'ds-lang', LANGS, lang(), (v) => setShared('deck.lang', v), { h: 28, size: 12 }))))
      .child(div().px(2).pt(8).text_size(12).line_height('17px').text_color(t.muted)
        .child(tr('Herdr’s own menus and dialogs follow Herdr, not this setting.')))
  }

  render(cx) {
    const t = palette()
    const navItem = (id, glyph, title) => {
      const on = this.section === id
      return h_flex().id(`ds-${id}`).gap(10).px(10).py(7).items_center().rounded(7).cursor_pointer()
        .bg(on ? t.elevated : '#00000000').hover((s) => s.bg(on ? t.elevated : t.hover))
        .on_click((_e, cx) => { this.section = id; cx.notify() })
        .child(icon(glyph, 15).text_color(on ? t.accent : t.dim))
        .child(div().flex_1().text_size(13.5).text_color(on ? t.foreground : t.muted).child(title))
    }
    const nav = v_flex().w(190).flex_none().h_full().p(10).gap(2).border_r(1).border_color(t.border).bg(t.sidebar)
      .child(div().px(10).pt(6).pb(12).text_size(16).font_semibold().text_color(t.foreground).child(tr('Deck settings')))
      .child(navItem('appearance', 'palette', tr('Appearance')))
      .child(navItem('agents', 'cpu', tr('Agent entries')))
      .child(navItem('language', 'globe', tr('Language')))
    const content = this.section === 'appearance'
      ? this.appearanceBody(t)
      : this.section === 'agents'
        ? this.entries.render(t, cx)
        : this.languageBody(t)
    const body = div().flex_1().min_w(0).h_full().relative()
      .child(v_flex().id('ds-body-scroll').size_full().min_h(0).px(24).py(22).overflow_y_scrollbar().child(content))
      .child(div().absolute().top(10).right(10).child(iconButton(t, 'ds-close', 'x', tr('Close (Esc)'), () => this.dismiss())))
    return h_flex().id('deck-settings').size_full().min_h(0).bg(t.sheet).text_color(t.foreground).child(nav).child(body)
  }
}
