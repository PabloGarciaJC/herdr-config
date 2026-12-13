// The Deck layout's center stack, which the browser tab steps out of and pauses behind. Without
// Deck there is no such stack: the board is never on show and there is nothing to leave.
import { layout, run, shared } from 'herdr'

function findNode(node, id) {
  if (!node || typeof node !== 'object') return null
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const hit = findNode(child, id)
    if (hit) return hit
  }
  return null
}

const BOARD_OPEN = 'deck.board.open'

/** Whether the pinned Agent board tab is open across spaces. */
const boardOpen = () => Boolean(shared(BOARD_OPEN))

/** Whether the center stack node itself currently points to deck-board. */
const onBoardStage = () => findNode(layout(), 'deck-stage')?.active === 'deck-board'

/** Whether the center stack is currently showing the Agent board. */
export const boardActive = () => boardOpen() && onBoardStage()

export function showMain() {
  if (onBoardStage()) {
    run('layout.select', { stack: 'deck-stage', child: 'main' })
  }
}
