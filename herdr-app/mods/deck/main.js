// Deck: a three-column layout. Spaces and agents on the left, the tab's terminals in the middle,
// Files / Git / Agent on the right. One mod for every part but Git (the deck-git mod); the layout
// says which part each block shows.
import { View, div } from 'gpui-kit'
import { props } from 'herdr'
import { Agents } from './agents.js'
import { Tabs } from './tabs.js'
import { PaneHead } from './pane.js'
import { PanelTabs } from './rtabs.js'
import { Files } from './files.js'
import { Agent } from './agent.js'
import { System } from './system.js'
import { Db } from './db.js'
import { Menu } from './menu.js'
import { Head, Spaces, Foot } from './side.js'
import { FileTab } from './preview.js'
import { DeckSettings } from './settings.js'
import { Board } from './board.js'
import { NewMenu } from './newmenu.js'
import { BrowserTab } from './browser.js'
import { ConfirmDialog } from './confirm.js'

// `browser` keeps tabs opened before the browser became the deck-browser mod; new ones open there.
const PARTS = {
  head: Head, spaces: Spaces, foot: Foot, agents: Agents, tabs: Tabs, pane: PaneHead, rtabs: PanelTabs, files: Files, agent: Agent, system: System, db: Db,
  file: FileTab, settings: DeckSettings, board: Board, newmenu: NewMenu, browser: BrowserTab, confirm: ConfirmDialog,
}

export default class Deck extends View {
  init(_props, cx) {
    const p = props() ?? {}
    const Part = p.menu ? Menu : PARTS[p.part]
    this.part = Part ? new Part(cx, p) : null
  }

  render(cx) {
    return this.part ? this.part.render(cx) : div()
  }

  async close(cx) {
    await this.part?.close?.(cx)
  }
}
