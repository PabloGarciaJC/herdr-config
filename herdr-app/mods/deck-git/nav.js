// Where the focused terminal is, and hand-offs to the Deck layout's Files page when the layout has one.
import { layout, run, setShared, shared, focused, panes, spaces } from 'herdr'

function findNode(node, id) {
  if (!node || typeof node !== 'object') return null
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const hit = findNode(child, id)
    if (hit) return hit
  }
  return null
}

/** Whether the shown layout has Deck's Files page to hand a file to. */
export const hasFiles = () => Boolean(findNode(layout(), 'deck-files'))

/** Where the focused terminal is: its space, machine and folder. */
/** Deck's ssh connection (deck/remote.js), only while the shown tab holds its terminal. */
export function shownRemote() {
  const r = shared('deck.remote')
  const tab = panes().find((p) => p.pane === focused()?.pane)?.tab
  return r && tab && panes().some((p) => p.terminal === r.terminal && p.tab === tab) ? r : null
}

export function here() {
  // While Deck is connected to an ssh terminal's server (deck/remote.js), Git shows that server's folder.
  const r = shownRemote()
  if (r?.enabled && r.cwd) return { space: `remote:${r.machine}`, on: r.machine, cwd: r.cwd }
  const space = spaces().find((s) => s.active)
  const f = focused()
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null
  return { space: space?.id ?? null, on: space?.machine ?? null, cwd: pane?.cwd || f?.cwd || space?.folder || null }
}

/** Ask Deck's Files page to show a file (absolute, on that machine). */
export function requestFile(path, on) {
  setShared('deck.files.request', { path, on: on ?? null, at: Date.now() })
  run('layout.select', { stack: 'deck-panel', child: 'deck-files' })
  run('layout.show', { id: 'deck-right' })
}

/** Types text at the focused terminal's prompt without pressing Enter (through the clipboard). */
export function insertIntoTerminal(cx, text) {
  cx.write_to_clipboard(text)
  const pane = focused()?.pane ?? panes().find((p) => p.focused)?.pane
  if (pane) run('pane.focus', { pane })
  run('terminal.paste')
}
