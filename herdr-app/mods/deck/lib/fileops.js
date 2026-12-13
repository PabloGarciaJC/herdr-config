// Pure file-operation helpers and POSIX shell scripts for creating, renaming, deleting and
// saving files on this computer or a remote machine. No Herdr or GPUI imports so Node runs tests.
import { parentDir } from './format.js'

/** Validates a file/folder name for create or rename; English `reason` keys match zh.js. */
export function validateEntryName(raw, siblings = [], currentName = null) {
  const name = String(raw ?? '').trim()
  if (!name) return { ok: false, empty: true }
  if (name === '.' || name === '..') return { ok: false, reason: 'Invalid name' }
  if (name.includes('/') || name.includes('\0')) return { ok: false, reason: 'Name cannot contain "/"' }
  if (currentName && name === currentName) return { ok: true, name, unchanged: true }
  if (Array.isArray(siblings) && siblings.some((s) => s?.name === name && s.name !== currentName)) {
    return { ok: false, reason: 'Already exists' }
  }
  return { ok: true, name }
}

/** UTF-16 end offset for selecting only the stem when renaming a file with an extension. */
export function stemEndOffset(name, isDir) {
  const s = String(name ?? '')
  if (isDir) return s.length
  const dot = s.lastIndexOf('.')
  return dot > 0 ? dot : s.length
}

/** Rewrites `path` when `oldPrefix` was renamed to `newPrefix`, leaving unrelated paths alone. */
export function remapPath(path, oldPrefix, newPrefix) {
  if (!path) return path
  if (path === oldPrefix) return newPrefix
  if (path.startsWith(oldPrefix + '/')) return newPrefix + path.slice(oldPrefix.length)
  return path
}

/** Rewrites cached directory entries' paths after an ancestor folder is renamed. */
export function remapDirEntries(entries, oldPrefix, newPrefix) {
  if (!Array.isArray(entries)) return entries
  return entries.map((e) => ({ ...e, path: remapPath(e.path, oldPrefix, newPrefix) }))
}

/** True when `path` is `target` itself or sits inside `target/`. */
export function isPathOrDescendant(path, target) {
  return Boolean(path && target) && (path === target || path.startsWith(target + '/'))
}

/** Folder targeted by toolbar New file / New folder: selected folder, selected file's parent, or root. */
export function targetCreateDir(root, sel, rows) {
  if (!root) return null
  const prefix = root === '/' ? '/' : root.replace(/\/+$/, '') + '/'
  if (!sel || !sel.startsWith(prefix)) return root
  const hit = rows.find((r) => r.e.path === sel)
  if (!hit) return root
  return hit.e.dir ? hit.e.path : parentDir(hit.e.path)
}

/** Whether `srcPath` can be moved directly into `targetDir` (rejects same parent, self, or own child). */
export function canMoveEntry(srcPath, srcIsDir, targetDir) {
  if (!srcPath || !targetDir) return false
  if (parentDir(srcPath) === targetDir) return false
  if (srcIsDir && isPathOrDescendant(targetDir, srcPath)) return false
  return true
}

/** sh -c CREATE_ENTRY_SH deck <path> <1: folder, 0: file> */
export const CREATE_ENTRY_SH = [
  'if [ -e "$1" ] || [ -L "$1" ]; then echo "Already exists" >&2; exit 17; fi',
  'if [ "$2" = 1 ]; then mkdir -- "$1"',
  'else (set -C; : > "$1"); fi',
].join('\n')

/** sh -c RENAME_ENTRY_SH deck <from> <to> */
export const RENAME_ENTRY_SH = [
  'src=$1 dst=$2',
  '[ "$src" = "$dst" ] && exit 0',
  'if ! [ -e "$src" ] && ! [ -L "$src" ]; then echo "No such file or directory" >&2; exit 2; fi',
  'case "$dst" in "$src"/*) echo "Cannot move a folder into itself" >&2; exit 22 ;; esac',
  'sdir=$(dirname -- "$src") ddir=$(dirname -- "$dst")',
  'sbase=$(basename -- "$src" | tr "[:upper:]" "[:lower:]")',
  'dbase=$(basename -- "$dst" | tr "[:upper:]" "[:lower:]")',
  'if [ -e "$dst" ] || [ -L "$dst" ]; then',
  '  if [ "$sdir" != "$ddir" ] || [ "$sbase" != "$dbase" ] || ! [ "$src" -ef "$dst" ]; then',
  '    echo "Already exists" >&2; exit 17',
  '  fi',
  'fi',
  'mv -- "$src" "$dst"',
].join('\n')

/** sh -c DELETE_ENTRY_SH deck <path> */
export const DELETE_ENTRY_SH = [
  'p=$1',
  'while [ "$p" != / ] && [ "${p%/}" != "$p" ]; do p=${p%/}; done',
  'h=${HOME:-}',
  'while [ -n "$h" ] && [ "$h" != / ] && [ "${h%/}" != "$h" ]; do h=${h%/}; done',
  'if [ -z "$p" ] || [ "$p" = / ] || [ "$p" = . ] || [ "$p" = .. ] || { [ -n "$h" ] && [ "$p" = "$h" ]; }; then',
  '  echo "Refusing to delete protected path" >&2; exit 1',
  'fi',
  'if ! [ -e "$p" ] && ! [ -L "$p" ]; then echo "No such file or directory" >&2; exit 2; fi',
  'rm -rf -- "$p"',
].join('\n')

const SAVE_BEGIN_SH = [
  'dir=$(dirname -- "$1")',
  'tmp=$(mktemp "$dir/.deck-save.XXXXXX") || exit 1',
  'if [ -f "$1" ] && ! [ -L "$1" ]; then',
  '  cp -p -- "$1" "$tmp" && : > "$tmp" || { rm -f -- "$tmp"; exit 1; }',
  'fi',
  "printf '%s\\n' \"$tmp\"",
].join('\n')

const SAVE_APPEND_SH = "printf '%s' \"$2\" >> \"$1\""

const SAVE_FINISH_SH = [
  'if [ -L "$1" ]; then',
  '  cat -- "$2" > "$1" && rm -f -- "$2" || { rm -f -- "$2"; exit 1; }',
  'else',
  '  mv -f -- "$2" "$1" || { rm -f -- "$2"; exit 1; }',
  'fi',
  'wc -c < "$1"',
].join('\n')

const SAVE_ABORT_SH = 'rm -f -- "$1"'

/** Splits text into pieces no longer than `maxChars`, never cutting between a surrogate pair. */
export function splitUtf8Chunks(text, maxChars = 32_000) {
  const s = String(text ?? '')
  if (!s.length) return []
  const size = Math.max(2, maxChars)
  const out = []
  for (let i = 0; i < s.length;) {
    let end = Math.min(i + size, s.length)
    if (end < s.length && s.charCodeAt(end - 1) >= 0xd800 && s.charCodeAt(end - 1) <= 0xdbff) end--
    if (end === i) end = Math.min(i + 2, s.length)
    out.push(s.slice(i, end))
    i = end
  }
  return out
}

/** Exact UTF-8 byte length of a JS string (works without TextEncoder/Buffer). */
export function utf8ByteLength(text) {
  const s = String(text ?? '')
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1)
      if (lo >= 0xdc00 && lo <= 0xdfff) { n += 4; i++; continue }
      n += 3
    } else n += 3
  }
  return n
}

/**
 * Atomically writes UTF-8 `text` to `path` on local (`on: null`) or a remote machine (`on: name`)
 * through `execFn`, preserving mode bits and symlinks and removing temp files on failure.
 */
export async function writeFileText(execFn, path, text, { on = null, chunkChars = 32_000, timeout = 30_000 } = {}) {
  const opts = { on, timeout }
  const begin = await execFn('sh', ['-c', SAVE_BEGIN_SH, 'deck', path], opts)
  if (begin.code !== 0) throw new Error(begin.stderr.trim() || 'Cannot start saving this file')
  const tmp = begin.stdout.trim()
  if (!tmp) throw new Error('Cannot create temp file')
  try {
    for (const chunk of splitUtf8Chunks(text, chunkChars)) {
      const r = await execFn('sh', ['-c', SAVE_APPEND_SH, 'deck', tmp, chunk], opts)
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'Write failed')
    }
    const fin = await execFn('sh', ['-c', SAVE_FINISH_SH, 'deck', path, tmp], opts)
    if (fin.code !== 0) throw new Error(fin.stderr.trim() || 'Cannot finish saving this file')
    const parsed = Number(fin.stdout.trim().split(/\s+/)[0])
    return { size: Number.isFinite(parsed) ? parsed : utf8ByteLength(text) }
  } catch (e) {
    await execFn('sh', ['-c', SAVE_ABORT_SH, 'deck', tmp], opts).catch(() => {})
    throw e
  }
}
