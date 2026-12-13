// Tree view of a list of changed files: folders that fold, single-child folder chains joined
// (`packages/EcoreBase/Core` as one row). Pure: takes the files and the folded keys, returns rows.

const byName = (a, b) => a.localeCompare(b)

function countFiles(node) {
  let n = node.files.length
  for (const child of node.dirs.values()) n += countFiles(child)
  return n
}

function buildTree(files) {
  const root = { dirs: new Map(), files: [] }
  for (const f of files) {
    const parts = String(f.path).split('/')
    let node = root
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] })
      node = node.dirs.get(part)
    }
    node.files.push(f)
  }
  return root
}

function walk(node, prefix, depth, folded, mode, out) {
  for (const name of [...node.dirs.keys()].sort(byName)) {
    let child = node.dirs.get(name)
    let label = name
    let path = prefix ? `${prefix}/${name}` : name
    // A folder holding only one folder and no file shows as one row with the joined name.
    while (child.files.length === 0 && child.dirs.size === 1) {
      const [next, inner] = [...child.dirs.entries()][0]
      label += `/${next}`
      path += `/${next}`
      child = inner
    }
    const key = `${mode}:${path}`
    const open = !folded.has(key)
    out.push({ dir: true, key, label, depth, count: countFiles(child), open })
    if (open) walk(child, path, depth + 1, folded, mode, out)
  }
  for (const f of [...node.files].sort((a, b) => byName(a.path, b.path))) out.push({ file: f, depth })
}

/**
 * Rows for the tree view: `{ dir, key, label, depth, count, open }` for a folder,
 * `{ file, depth }` for a file. `folded`: the Set of folder keys the person closed;
 * `mode` keeps the keys of staged, unstaged, untracked and commit lists apart.
 */
export function treeRows(files, folded, mode) {
  const out = []
  walk(buildTree(files), '', 0, folded, mode, out)
  return out
}
