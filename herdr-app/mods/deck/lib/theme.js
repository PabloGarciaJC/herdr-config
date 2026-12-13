// Deck's accent palette: the default lime plus seven restrained tones calibrated for dark and light themes.
export const ACCENT_KEY = 'deck.accent'
export const DEFAULT_ACCENT = 'lime'
const DARK_FG = '#0a0b0d'
const LIGHT_FG = '#ffffff'
const DARK_SOFT_WORKING = '#86c989'
const LIGHT_SOFT_WORKING = '#2e7d47'

export const ACCENTS = [
  {
    id: 'lime',
    en: 'Lime',
    zh: '青柠',
    isDefault: true,
    dark: { hex: '#c8f25a', fg: DARK_FG, working: '#c8f25a', focus: '#3a4a1c', selection: '#2e3b14' },
    light: { hex: '#4d7c0f', fg: LIGHT_FG, working: '#4d7c0f', focus: '#9ec16a', selection: '#dcecc4' },
  },
  {
    id: 'sage',
    en: 'Sage',
    zh: '鼠尾草',
    dark: { hex: '#8fb996', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#2d3d30', selection: '#253228' },
    light: { hex: '#3b7a52', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#8dbca0', selection: '#d5eadc' },
  },
  {
    id: 'mist',
    en: 'Mist',
    zh: '雾青',
    dark: { hex: '#7fb5b5', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#283b3b', selection: '#213031' },
    light: { hex: '#2c7375', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#81b6b8', selection: '#d1e8e9' },
  },
  {
    id: 'fjord',
    en: 'Fjord',
    zh: '雾蓝',
    dark: { hex: '#89a8c9', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#2b3643', selection: '#242d37' },
    light: { hex: '#34618f', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#8aa9cb', selection: '#d4e3f2' },
  },
  {
    id: 'iris',
    en: 'Iris',
    zh: '暮紫',
    dark: { hex: '#a99fd1', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#363345', selection: '#2c2a38' },
    light: { hex: '#5f5299', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#a79dd0', selection: '#e0dcf3' },
  },
  {
    id: 'sand',
    en: 'Sand',
    zh: '暖沙',
    dark: { hex: '#d4b483', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#443a29', selection: '#372f23' },
    light: { hex: '#926728', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#c9ab7c', selection: '#f1e4ce' },
  },
  {
    id: 'clay',
    en: 'Clay',
    zh: '陶粉',
    dark: { hex: '#cf928a', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#432f2c', selection: '#362725' },
    light: { hex: '#9e4c44', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#cf9690', selection: '#f2dad7' },
  },
  {
    id: 'stone',
    en: 'Stone',
    zh: '石白',
    zhLight: '石墨',
    dark: { hex: '#c4c8ce', fg: DARK_FG, working: DARK_SOFT_WORKING, focus: '#3c3f43', selection: '#303337' },
    light: { hex: '#4b5360', fg: LIGHT_FG, working: LIGHT_SOFT_WORKING, focus: '#9ba3b0', selection: '#dde1e7' },
  },
]

export function getAccent(id) {
  return ACCENTS.find((a) => a.id === id) ?? ACCENTS[0]
}

export const accentTone = (a, light = false) => (light ? a.light : a.dark)

export const accentLabel = (a, language, light = false) => (
  language === 'zh' ? (light && a.zhLight ? a.zhLight : a.zh) : a.en
)

/** Whether a theme palette is light, by its background/surface luminance (falling back to settings.dark). */
export function isLightTheme(base, settingsObj = null) {
  const hex = base?.background ?? base?.surface
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(hex ?? '').trim())
  if (m) {
    const r = parseInt(m[1], 16) / 255
    const g = parseInt(m[2], 16) / 255
    const b = parseInt(m[3], 16) / 255
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5
  }
  return settingsObj?.dark === false
}

/** Applies the picked accent to a base theme palette; default lime leaves the theme as-is. */
export function applyAccent(base, id, light = isLightTheme(base)) {
  const a = getAccent(id)
  if (a.isDefault) return base
  const tone = accentTone(a, light)
  return { ...base, accent: tone.hex, accent_foreground: tone.fg, working: tone.working, cursor: tone.hex, selection: tone.selection }
}

function patchFocus(node, color) {
  if (!node || typeof node !== 'object') return node
  const next = { ...node }
  if (next.id === 'main' && next.content?.pane?.focus) {
    next.content = { ...next.content, pane: { ...next.content.pane, focus: { ...next.content.pane.focus, color } } }
  }
  if (Array.isArray(next.children)) next.children = next.children.map((c) => patchFocus(c, color))
  return next
}

function focusMatches(node, color) {
  if (!node || typeof node !== 'object') return true
  if (node.id === 'main' && node.content?.pane?.focus && node.content.pane.focus.color !== color) return false
  if (Array.isArray(node.children)) return node.children.every((c) => focusMatches(c, color))
  return true
}

/** Whether a layout tree's root colors (accent, cursor, selection) and main pane focus border already match `id` and `light`. */
export function layoutMatchesAccent(tree, id, light = false) {
  if (!tree || typeof tree !== 'object') return false
  const a = getAccent(id)
  const tone = accentTone(a, light)
  if (!focusMatches(tree, tone.focus)) return false
  const colors = tree.colors ?? {}
  if (a.isDefault) {
    return colors.accent === undefined
      && colors.accent_foreground === undefined
      && colors.working === undefined
      && colors.cursor === undefined
      && colors.selection === undefined
  }
  return colors.accent === tone.hex
    && colors.accent_foreground === tone.fg
    && colors.working === tone.working
    && colors.cursor === tone.hex
    && colors.selection === tone.selection
}

/** Returns a cloned layout tree with root accent overrides (including terminal cursor and selection) and main pane focus color synced to `id` and `light`. */
export function withLayoutAccent(tree, id, light = false) {
  if (!tree || typeof tree !== 'object') return null
  const a = getAccent(id)
  const tone = accentTone(a, light)
  const next = patchFocus(tree, tone.focus)
  const colors = { ...(next.colors ?? {}) }
  if (a.isDefault) {
    delete colors.accent
    delete colors.accent_foreground
    delete colors.working
    delete colors.cursor
    delete colors.selection
  } else {
    colors.accent = tone.hex
    colors.accent_foreground = tone.fg
    colors.working = tone.working
    colors.cursor = tone.hex
    colors.selection = tone.selection
  }
  if (Object.keys(colors).length) next.colors = colors
  else delete next.colors
  return next
}

/** Reads Herdr's settings.json `appearance` ("light" | "dark" | "system"); returns null if the file is malformed. */
export function parseAppearanceJson(raw) {
  if (!raw) return 'system'
  try {
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
    return obj.appearance === 'light' || obj.appearance === 'dark' ? obj.appearance : 'system'
  } catch {
    return null
  }
}

/** Updates `appearance` in a settings.json string ("system" removes the key); returns null if `raw` is malformed. */
export function patchAppearanceJson(raw, mode) {
  let obj = {}
  if (raw) {
    try {
      obj = JSON.parse(raw)
    } catch {
      return null
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  }
  const next = { ...obj }
  if (mode === 'light' || mode === 'dark') next.appearance = mode
  else delete next.appearance
  return JSON.stringify(next, null, 2) + '\n'
}
