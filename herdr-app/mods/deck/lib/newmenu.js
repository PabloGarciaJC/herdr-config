// Pure helpers for Deck's New menu: installed-agent filtering, popup sizing and shortcut labels.

export const MENU_WIDTH = 286
export const MENU_PAD = 6
export const ROW_H = 30
export const HEADER_H = 26
export const STATUS_H = 28
export const SEP_H = 9
export const MAX_HEIGHT = 460

/** Only installed agents (no shell, no uninstalled placeholders), preserving Herdr's pick order. */
export function installedAgents(agents) {
  if (!Array.isArray(agents)) return []
  return agents.filter((a) => Boolean(a?.installed) && a.key !== 'shell')
}

/**
 * Decides whether the "Start an agent" section shows, any status line inside it, and the exact
 * height of the popup content. When checking finishes with zero installed agents, the section is
 * hidden completely so no empty header or uninstalled placeholder appears.
 */
export function newMenuLayout({ installedCount = 0, loading = false, failed = false, configurable = false } = {}) {
  const count = Math.max(0, installedCount)
  const status = count > 0 ? null : loading ? 'checking' : failed ? 'failed' : configurable ? 'empty' : null
  const showAgents = count > 0 || status !== null
  // Padding + Terminal & Browser rows + separator + 3 bottom rows (New space, New worktree, Open worktree).
  let height = MENU_PAD * 2 + ROW_H * 2 + SEP_H + ROW_H * 3
  if (showAgents) {
    height += HEADER_H + (count > 0 ? count * ROW_H : STATUS_H)
  }
  return {
    showAgents,
    status,
    height: Math.min(MAX_HEIGHT, height),
  }
}

/** Formats a Herdr keybinding string (e.g. "cmd-t", "secondary-n") for display in the menu. */
export function formatShortcut(binding, mac) {
  if (!binding) return ''
  const labels = mac
    ? { control: '⌃', alt: '⌥', shift: '⇧', platform: '⌘', function: 'Fn' }
    : { control: 'Ctrl', alt: 'Alt', shift: '⇧', platform: 'Super', function: 'Fn' }
  const modifier = new Map([
    ['ctrl', 'control'], ['alt', 'alt'], ['shift', 'shift'], ['fn', 'function'],
    ['cmd', 'platform'], ['super', 'platform'], ['win', 'platform'],
    ['secondary', mac ? 'platform' : 'control'],
  ])
  const keyLabels = new Map([
    ...Object.entries(labels),
    ['escape', 'Esc'], ['pageup', 'Page Up'], ['pagedown', 'Page Down'],
  ])
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

  return binding.split(/\p{White_Space}+/u).filter(Boolean).map((stroke) => {
    const parts = stroke.split('-')
    const held = new Set()
    let key
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const lower = lowerAscii(part)
      const mod = modifier.get(lower)
      if (mod) {
        held.add(mod)
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add('shift')
        key = lower
      } else if (parts[i + 1] === '' && stroke.endsWith('-')) {
        key = '-'
        break
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith('>')) {
        key = part
        i++
      } else {
        return stroke
      }
    }
    if (key === undefined) {
      key = ['shift', 'control', 'alt', 'platform', 'function'].find((mod) => held.has(mod))
      if (key === undefined) return stroke
      held.delete(key)
    }
    const first = [...key][0] ?? ''
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length)
    return [...Object.keys(labels).filter((mod) => held.has(mod)).map((mod) => labels[mod]), label].join(mac ? '' : ' ')
  }).join(', ')
}
