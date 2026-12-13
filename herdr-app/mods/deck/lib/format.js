// Pure helpers: no Herdr or GPUI imports, so tests run them under Node.

export const basename = (p) => String(p ?? '').replace(/\/+$/, '').split('/').pop() || '/'
export const parentDir = (p) => {
  const s = String(p).replace(/\/+$/, '')
  const i = s.lastIndexOf('/')
  return i <= 0 ? '/' : s.slice(0, i)
}
export const joinPath = (root, rel) => (rel ? `${root.replace(/\/+$/, '')}/${rel}` : root)
export const relative = (root, p) => (p === root ? '.' : p.startsWith(root.replace(/\/+$/, '') + '/') ? p.slice(root.replace(/\/+$/, '').length + 1) : p)
export const tildify = (p, home) => (home && p && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p ?? '')
export const extname = (p) => {
  const b = basename(p)
  const i = b.lastIndexOf('.')
  return i > 0 ? b.slice(i + 1).toLowerCase() : ''
}

/** The machine part of a terminal address ("company/t8"), null for this computer. */
export const machineOf = (address) => (address && address.includes('/') ? address.split('/')[0] : null)

export function ago(t, now = Date.now()) {
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h`
  const d = Math.round(h / 24)
  if (d < 60) return `${d}d`
  const mo = Math.round(d / 30)
  return mo < 24 ? `${mo}mo` : `${Math.round(d / 365)}y`
}

export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h >= 48) return `${Math.floor(h / 24)}d ${h % 24}h`
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m) return `${m}m ${String(sec).padStart(2, '0')}s`
  return `${sec}s`
}

export const kfmt = (n) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(Math.round(n))

export function bytes(n) {
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`
}

export function fileKind(p) {
  const e = extname(p)
  if (['md', 'markdown', 'mdx'].includes(e)) return 'markdown'
  if (['html', 'htm'].includes(e)) return 'html'
  if (e === 'svg') return 'svg'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico'].includes(e)) return 'image'
  if (['pdf', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'zip', 'gz', 'tar', 'woff', 'woff2', 'ttf', 'otf'].includes(e)) return 'binary'
  return 'text'
}

// Editor languages, as the shipped Files panel maps them.
const LANG = { ts: 'js', tsx: 'js', mts: 'js', cts: 'js', jsx: 'js', mjs: 'js', cjs: 'js', toml: 'yaml', jsonc: 'json', svelte: 'html', vue: 'html', htm: 'html', yml: 'yaml', sh: 'bash', zsh: 'bash', py: 'python', rs: 'rust', md: 'markdown', mdx: 'markdown' }
export const langOf = (p) => {
  const e = extname(p) || 'txt'
  return LANG[e] ?? e
}

const BADGE_COLORS = {
  dark: { blue: '#5ab0ff', yellow: '#e9d35b', orange: '#e9a35b', accent: '#c8f25a', coral: '#f2845a', purple: '#c792ea', cyan: '#4fd1c5', amber: '#f2a65a', green: '#8fd16a', red: '#ff7b72', muted: '#8d939c', dim: '#5c626b' },
  light: { blue: '#1d6fd8', yellow: '#9a6700', orange: '#b45309', accent: '#4d7c0f', coral: '#c9372c', purple: '#8238b8', cyan: '#0e7490', amber: '#b45309', green: '#2a7d2e', red: '#cf2d2a', muted: '#5a6372', dim: '#7c8696' },
}
const BADGE_MAP = {
  ts: ['TS', 'blue'], tsx: ['TX', 'blue'], js: ['JS', 'yellow'], jsx: ['JX', 'yellow'], mjs: ['JS', 'yellow'], cjs: ['JS', 'yellow'],
  json: ['{}', 'orange'], md: ['MD', 'accent'], mdx: ['MD', 'accent'], html: ['<>', 'coral'], css: ['#', 'purple'], scss: ['#', 'purple'],
  py: ['PY', 'blue'], go: ['GO', 'cyan'], rs: ['RS', 'amber'], sh: ['$', 'green'], zsh: ['$', 'green'],
  yml: ['YM', 'red'], yaml: ['YM', 'red'], toml: ['TM', 'muted'], lock: ['LK', 'dim'],
  png: ['IM', 'purple'], jpg: ['IM', 'purple'], jpeg: ['IM', 'purple'], gif: ['IM', 'purple'], svg: ['SV', 'amber'], webp: ['IM', 'purple'],
  pdf: ['PD', 'red'], txt: ['TX', 'muted'], swift: ['SW', 'coral'], java: ['JV', 'coral'], rb: ['RB', 'red'], kt: ['KT', 'purple'],
}

/** A two-letter tag and color standing in for a file icon. */
export function fileBadge(name, light = false) {
  const e = extname(name)
  const tones = light ? BADGE_COLORS.light : BADGE_COLORS.dark
  const hit = BADGE_MAP[e]
  return hit ? { label: hit[0], color: tones[hit[1]] } : { label: e ? e.slice(0, 2).toUpperCase() : '··', color: tones.dim }
}

/** Sort order people expect for file names: case-insensitive, digit runs by value. */
export function natural(a, b) {
  const xa = a.toLowerCase().match(/\d+|\D+/g) ?? []
  const ya = b.toLowerCase().match(/\d+|\D+/g) ?? []
  for (let i = 0; i < Math.min(xa.length, ya.length); i++) {
    const p = xa[i]
    const q = ya[i]
    if (p === q) continue
    if (/^\d/.test(p) && /^\d/.test(q) && Number(p) !== Number(q)) return Number(p) - Number(q)
    return p < q ? -1 : 1
  }
  return xa.length - ya.length || (a < b ? -1 : a > b ? 1 : 0)
}

/** 1234567 → "1,234,567" (no Intl in Herdr's runtime). */
export const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** A folder as path crumbs: from ~ when it sits under `home`, else from /. */
export function pathCrumbs(root, home) {
  const base = home && (root === home || root.startsWith(home + '/')) ? home : ''
  return [
    { text: base ? '~' : '/', path: base || '/' },
    ...root.slice(base.length).split('/').filter(Boolean)
      .map((s, i, a) => ({ text: s, path: base + '/' + a.slice(0, i + 1).join('/') })),
  ]
}

/**
 * Crumbs that fit `width` (`measure(list)` is a list's drawn width, null standing for "…"): the
 * middle ones fold one by one into "…", keeping the first and the current folder. `tight` once
 * nothing is left to fold, when the current folder's name truncates instead.
 */
export function foldCrumbs(crumbs, width, measure) {
  const max = Math.max(0, crumbs.length - 2)
  const shownAt = (n) => (n ? [crumbs[0], null, ...crumbs.slice(1 + n)] : crumbs)
  let n = 0
  while (n < max && measure(shownAt(n)) > width) n++
  return { shown: shownAt(n), hidden: crumbs.slice(1, 1 + n), tight: n === max }
}

/** The mark for a machine's OS (`uname -s`, a platform or a name): apple, windows, linux or monitor. */
export function osKind(os) {
  const s = String(os ?? '')
  if (/mac|darwin/i.test(s)) return 'apple'
  if (/win|mingw|msys|cygwin/i.test(s)) return 'windows'
  if (/linux|ubuntu|debian|fedora|arch|centos|rhel|alpine/i.test(s)) return 'linux'
  return 'monitor'
}
