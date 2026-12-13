// The deck's text in the language picked in Deck settings. English is the key; the Chinese
// dictionary maps it. Text with no translation stays English.
import { ZH } from './zh.js'

export const LANGS = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
]

const DICTS = { zh: ZH }

/** `en` in `lang`; `{name}` in it takes `vars.name`. */
export function translate(lang, en, vars) {
  const s = DICTS[lang]?.[en] ?? en
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s
}
