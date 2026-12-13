// Deck Browser: a browser tab running headless Chrome on the space's machine (this computer, or a
// remote one over SSH). Opened as an overlay (the palette's "Browser: New tab"), it opens a tab and
// closes itself, so every tab gets its id, name and machine the way Deck's New → Browser gives them.
import { View, div } from 'gpui-kit'
import { props, closeOverlay, checking } from 'herdr'
import { BrowserTab, openBrowserTab } from './browser.js'

export default class DeckBrowser extends View {
  init(_props, cx) {
    const p = props() ?? {}
    if (p.overlay) {
      if (!checking()) {
        openBrowserTab()
        closeOverlay(p.overlay)
      }
      return
    }
    this.tab = new BrowserTab(cx, p)
  }

  render(cx) {
    return this.tab ? this.tab.render(cx) : div()
  }

  async close(cx) {
    await this.tab?.close?.(cx)
  }
}
