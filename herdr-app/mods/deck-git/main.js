// Deck Git: the focused terminal's repository, its changes with diffs and its history as a lane graph.
// The same mod draws its popup menus (props.menu).
import { View, div } from 'gpui-kit'
import { props } from 'herdr'
import { Git } from './git.js'
import { Menu } from './menu.js'

export default class DeckGit extends View {
  init(_props, cx) {
    const p = props() ?? {}
    this.part = p.menu ? new Menu(cx, p) : new Git(cx, p)
  }

  render(cx) {
    return this.part ? this.part.render(cx) : div()
  }

  async close(cx) {
    await this.part?.close?.(cx)
  }
}
