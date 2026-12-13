// Pure helpers for drag ordering and new-tab placement: no Herdr or GPUI imports, so tests run them under Node.

/** `keys` in the saved order; ones the order doesn't know yet follow, in their own order. */
export function ordered(keys, order = []) {
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length + keys.indexOf(k))
  return [...keys].sort((a, b) => rank(a) - rank(b))
}

/**
 * Dragging `id` over `over`, the pointer `below` its middle: the new order once the dragged one
 * moves past it (heading the way it's dragged), else null.
 */
export function dragOver(ids, id, over, below) {
  if (id === over || below !== ids.indexOf(id) < ids.indexOf(over)) return null
  const next = ids.filter((x) => x !== id)
  next.splice(next.indexOf(over) + (below ? 1 : 0), 0, id)
  return next
}

const machineKey = (machine) => machine ?? ''

/**
 * Detects newly created tabs in ready, previously seen spaces that did not land at the end, and
 * returns `tab.move` operations to append them in order along with the next tracking snapshot.
 */
export function reconcileNewTabs(prev, spaceList = [], machineList = null) {
  const machineStatus = new Map()
  if (Array.isArray(machineList)) {
    for (const m of machineList) machineStatus.set(machineKey(m?.name), m?.layout ?? 'ready')
  }

  const nextSpaces = new Map()
  const nextSpaceMachine = new Map()
  const nextMachines = new Map(machineStatus)
  const moves = []

  for (const space of spaceList ?? []) {
    if (!space?.id) continue
    const mk = machineKey(space.machine)
    const tabs = space.tabs ?? []
    const ids = tabs.map((t) => t.id)

    if (prev) {
      const prevTabs = prev.spaces.get(space.id)
      const knownMachine = machineStatus.has(mk)
      const curLayout = knownMachine ? machineStatus.get(mk) : 'ready'
      const prevLayout = !knownMachine ? 'ready' : (prev.machines.has(mk) ? prev.machines.get(mk) : null)

      if (prevTabs && curLayout === 'ready' && prevLayout === 'ready') {
        const addedIndices = []
        let lastOldIndex = -1
        for (let i = 0; i < tabs.length; i++) {
          if (prevTabs.has(tabs[i].id)) lastOldIndex = i
          else addedIndices.push(i)
        }
        if (addedIndices.length > 0 && addedIndices[0] < lastOldIndex) {
          for (const i of addedIndices) {
            moves.push({ spaceId: space.id, id: tabs[i].id, index: tabs.length })
          }
        }
      }
    }

    nextSpaces.set(space.id, new Set(ids))
    nextSpaceMachine.set(space.id, mk)
  }

  // Keep offline or loading spaces' tab sets until their machine comes back ready.
  if (prev) {
    for (const [spaceId, tabSet] of prev.spaces) {
      if (nextSpaces.has(spaceId)) continue
      const mk = prev.spaceMachine.get(spaceId) ?? ''
      if (machineStatus.has(mk) && machineStatus.get(mk) !== 'ready') {
        nextSpaces.set(spaceId, tabSet)
        nextSpaceMachine.set(spaceId, mk)
      }
    }
  }

  return {
    moves,
    state: { spaces: nextSpaces, spaceMachine: nextSpaceMachine, machines: nextMachines },
  }
}
