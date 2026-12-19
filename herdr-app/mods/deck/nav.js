// Moving between the deck's parts: layout nodes, the panel's pages, and hand-offs between parts.
import { layout, run, setShared, shared, focused, panes, agents, spaces, theme, settings, layoutOptions } from 'herdr'
import { remoteHere } from './remote.js'
import { ACCENT_KEY, isLightTheme, layoutMatchesAccent, withLayoutAccent } from './lib/theme.js'

export const PANELS = [
  { id: 'files', node: 'deck-files' },
  { id: 'git', node: 'deck-git' },
  { id: 'agent', node: 'deck-agent' },
  { id: 'db', node: 'deck-db' },
]

/** The pages Settings › Look leaves on (a page switched off there is hidden); never none, so the panel always has a page. */
export function enabledPanels() {
  const o = layoutOptions()
  const on = PANELS.filter((p) => o[`panel_${p.id}`] !== false)
  return on.length ? on : PANELS
}

export function findNode(node, id) {
  if (!node || typeof node !== 'object') return null
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const hit = findNode(child, id)
    if (hit) return hit
  }
  return null
}

export const shown = (id) => {
  const n = findNode(layout(), id)
  return Boolean(n) && !n.hidden
}

const CENTER_MIN = 320 // what the terminals keep when the window is narrow
const RIGHT_MIN = 360
const RAIL_PX = 56 // the page rail: all the right column keeps while the panel is closed
let openPx = null // the right column's width before the panel was closed
let wantedRight = null // { want, set }: the width the panel had before the window got too narrow for it

/** The widest the right panel can be in this window: the window minus the sidebar and some room for the terminals. */
export function rightMax() {
  const vw = globalThis.window?.viewport_size?.()?.width
  if (!vw) return Infinity
  const left = shown('deck-left') ? (findNode(layout(), 'deck-left')?.size?.px ?? 0) : 0
  return Math.max(RIGHT_MIN, Math.floor(vw / (settings().zoom ?? 1) - left - CENTER_MIN))
}

/** The width the right panel should have now, or null when it fits: narrower when the window shrank, its own width again when there is room. */
export function rightFit() {
  if (!panelOpen()) return null
  const px = findNode(layout(), 'deck-right')?.size?.px
  if (!px) return null
  if (wantedRight && px !== wantedRight.set) wantedRight = null // the person resized it: that width wins
  const max = rightMax()
  if (px > max) return max
  if (wantedRight && px < wantedRight.want && px < max) return Math.min(wantedRight.want, max)
  return null
}

/** Resizes the right panel to `rightFit()` (from a timer, never from render). */
export function fitRight(px) {
  const cur = findNode(layout(), 'deck-right')?.size?.px
  if (!px || !cur) return
  if (!wantedRight) wantedRight = { want: cur, set: px }
  else wantedRight.set = px
  if (px >= wantedRight.want) wantedRight = null
  run('layout.resize', { id: 'deck-right', px })
}

/** The panel page on show, or null when the right column is hidden. */
export function activePanel() {
  const root = layout()
  if (findNode(root, 'deck-rpanel')?.hidden) return null
  const node = findNode(root, 'deck-panel')?.active
  return PANELS.find((p) => p.node === node)?.id ?? 'files'
}

export function showPanel(id) {
  const p = PANELS.find((x) => x.id === id)
  if (!p) return
  run('layout.select', { stack: 'deck-panel', child: p.node })
  if (!panelOpen()) togglePanel()
}

/** Whether the right panel is open; closed, its column keeps only the page rail. */
export const panelOpen = () => shown('deck-right') && shown('deck-rpanel')

/** Opens or closes the right panel. The rail stays: closing hides the panel and its top bar and narrows the column to the rail. */
export function togglePanel() {
  if (!shown('deck-right')) run('layout.show', { id: 'deck-right' })
  if (panelOpen()) {
    const px = findNode(layout(), 'deck-right')?.size?.px
    if (px && px > RAIL_PX) openPx = px
    run('layout.hide', { id: 'deck-rpanel' })
    run('layout.hide', { id: 'deck-rhead' })
    run('layout.resize', { id: 'deck-right', px: RAIL_PX })
  } else {
    run('layout.show', { id: 'deck-rpanel' })
    run('layout.show', { id: 'deck-rhead' })
    run('layout.resize', { id: 'deck-right', px: Math.min(openPx ?? 543, rightMax()) })
  }
}

export const toggle = (id) => run('layout.toggle', { id })

const BOARD_OPEN = 'deck.board.open'

/** Whether the pinned Agent board tab is open across spaces. */
export const boardOpen = () => Boolean(shared(BOARD_OPEN))

/** Whether the center stack node itself currently points to deck-board. */
export const onBoardStage = () => findNode(layout(), 'deck-stage')?.active === 'deck-board'

/** Whether the center stack is currently showing the Agent board. */
export const boardActive = () => boardOpen() && onBoardStage()

export function showBoard() {
  if (!boardOpen()) setShared(BOARD_OPEN, true)
  run('layout.select', { stack: 'deck-stage', child: 'deck-board' })
}

export function showMain() {
  if (findNode(layout(), 'deck-stage')?.active === 'deck-board') {
    run('layout.select', { stack: 'deck-stage', child: 'main' })
  }
}

export function toggleBoard() {
  const next = !boardOpen()
  setShared(BOARD_OPEN, next)
  run('layout.select', { stack: 'deck-stage', child: next ? 'deck-board' : 'main' })
}

/** Focuses a tab in the active space, leaving the Agent board when it is on show. */
export function selectTab(id) {
  showMain()
  run('tab.select', { id })
}

/** Whether the shown layout's colors or focus border need syncing to the active accent and appearance. */
export function needsLayoutAccentSync(id = shared(ACCENT_KEY)) {
  const tree = layout()
  return Boolean(tree) && !layoutMatchesAccent(tree, id, isLightTheme(theme(), settings()))
}

/** Syncs layout colors (accent, cursor, selection) and pane focus border to the active accent and appearance when out of sync. */
export function syncLayoutAccent(id = shared(ACCENT_KEY)) {
  const tree = layout()
  const light = isLightTheme(theme(), settings())
  if (!tree || layoutMatchesAccent(tree, id, light)) return
  const next = withLayoutAccent(tree, id, light)
  if (next) run('layout.set', { layout: next })
}

/** Persists the picked Deck accent and syncs layout colors (cursor, selection, dividers) and pane focus border. */
export function pickAccent(id) {
  setShared(ACCENT_KEY, id)
  syncLayoutAccent(id)
}

/**
 * The agents column's selection: the focused pane's agent, so it follows tabs and panes. A pick in
 * the list wins only for an agent without a pane of its own (a helper, shown by peeking).
 */
export function selectedAgent() {
  const list = agents()
  const f = focused()
  const onFocus = list.find((a) => a.focused || (f?.pane && a.pane === f.pane))
  const picked = list.find((a) => a.address === shared('deck.agent'))
  if (picked && (!picked.pane || !onFocus)) return picked.address
  return onFocus?.address ?? picked?.address ?? list[0]?.address ?? null
}

export function pickAgent(a) {
  setShared('deck.agent', a.address)
  showMain()
  if (a.pane) run('pane.focus', { pane: a.pane })
  else run('terminal.peek', { terminal: a.address })
}

/** Where the focused terminal is: its space, machine and folder. */
export function here() {
  const r = remoteHere() // an ssh terminal's server folder, while connected
  if (r) return r
  const f = focused()
  const space = spaces().find((s) => s.active) ?? (f?.space ? spaces().find((s) => s.id === f.space) : null)
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null
  return { space: space?.id ?? f?.space ?? null, on: space?.machine ?? null, cwd: pane?.cwd || f?.cwd || space?.folder || null }
}

/** The folder picked in Files for a space, or null: the terminal's folder. Git always shows the terminal's. */
export const pickedRoot = (space) => (space && shared('deck.files.roots')?.[space]) || null

export function pickRoot(space, path) {
  if (!space) return
  const roots = { ...(shared('deck.files.roots') ?? {}) }
  if (path) roots[space] = path
  else delete roots[space]
  setShared('deck.files.roots', roots)
}

/** Ask the Files page to show a file (absolute, on that machine). */
export function requestFile(path, on) {
  setShared('deck.files.request', { path, on: on ?? null, at: Date.now() })
  showPanel('files')
}

/** Types text at the focused terminal's prompt without pressing Enter (through the clipboard). */
export function insertIntoTerminal(cx, text) {
  cx.write_to_clipboard(text)
  const pane = focused()?.pane ?? panes().find((p) => p.focused)?.pane
  if (pane) run('pane.focus', { pane })
  run('terminal.paste')
}
