// The SQL the DB page writes: quoting and the INSERT / UPDATE / DELETE of one row. Pure, so it can be
// checked on its own. A value is a string, or null for SQL NULL.

/** A string as a MySQL literal. */
export const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\0/g, '\\0')}'`)

/** A name (database, table, column) as a quoted identifier. */
export const ident = (s) => `\`${String(s).replace(/`/g, '``')}\``

/**
 * The WHERE that picks one row. With a primary key, its columns; without one, every column
 * (NULL-safe), so the statement is still limited to the row that was shown.
 */
export function whereRow(cols, row, pk) {
  const names = pk?.length ? pk : cols
  const parts = names.map((c) => {
    const v = row[cols.indexOf(c)]
    return v === 'NULL' ? `${ident(c)} IS NULL` : pk?.length ? `${ident(c)} = ${lit(v)}` : `${ident(c)} <=> ${lit(v)}`
  })
  return parts.join(' AND ')
}

/** `values`: [{ col, value }] (value null = SQL NULL). An empty list inserts the defaults. */
export function buildInsert(table, values) {
  if (!values.length) return `INSERT INTO ${ident(table)} () VALUES ()`
  return `INSERT INTO ${ident(table)} (${values.map((v) => ident(v.col)).join(', ')}) VALUES (${values.map((v) => lit(v.value)).join(', ')})`
}

/** `changes`: [{ col, value }]; `where` comes from whereRow. One row only. */
export function buildUpdate(table, changes, where) {
  return `UPDATE ${ident(table)} SET ${changes.map((c) => `${ident(c.col)} = ${lit(c.value)}`).join(', ')} WHERE ${where} LIMIT 1`
}

export const buildDelete = (table, where) => `DELETE FROM ${ident(table)} WHERE ${where} LIMIT 1`

/**
 * What a statement does: 'read' (SELECT / SHOW / DESCRIBE / EXPLAIN / WITH), 'danger' (it can lose
 * data or structure: DROP, TRUNCATE, ALTER, DELETE or UPDATE, GRANT…) or 'write' (the rest: INSERT, CREATE…).
 * `null` when it isn't a single statement.
 */
export function statementKind(sql) {
  const q = String(sql).trim().replace(/;+\s*$/, '')
  if (!q || q.includes(';')) return null
  const word = (q.match(/^[a-z]+/i) ?? [''])[0].toLowerCase()
  if (['select', 'show', 'describe', 'desc', 'explain', 'with'].includes(word)) return 'read'
  if (['drop', 'truncate', 'alter', 'delete', 'update', 'grant', 'revoke', 'rename', 'replace'].includes(word)) return 'danger'
  if (['insert', 'create', 'set', 'use', 'call'].includes(word)) return 'write'
  return 'danger' // unknown statements are treated as the riskiest
}

// ---- structure ------------------------------------------------------------------------------

/**
 * One column's definition as `SHOW FULL COLUMNS` reports it: { name, type, collation, nullable, def, extra, comment }.
 * Keeps what the person did not touch (collation, auto_increment, ON UPDATE…) so an ALTER doesn't drop it.
 */
export function columnDef(c) {
  const extra = String(c.extra ?? '')
  const generated = /DEFAULT_GENERATED/i.test(extra)
  const keepExtra = extra.replace(/DEFAULT_GENERATED/gi, '').trim()
  const parts = [ident(c.name), c.type]
  if (c.collation && c.collation !== 'NULL') parts.push(`COLLATE ${c.collation}`)
  parts.push(c.nullable ? 'NULL' : 'NOT NULL')
  if (!/auto_increment/i.test(keepExtra) && c.def !== undefined && c.def !== null && c.def !== 'NULL') {
    if (generated) parts.push(`DEFAULT ${/^current_timestamp(\(\d*\))?$/i.test(c.def) ? c.def : `(${c.def})`}`)
    else parts.push(`DEFAULT ${lit(c.def)}`)
  } else if (c.nullable && !/auto_increment/i.test(keepExtra)) parts.push('DEFAULT NULL')
  if (keepExtra) parts.push(keepExtra)
  if (c.comment) parts.push(`COMMENT ${lit(c.comment)}`)
  return parts.join(' ')
}

/** Renames and/or redefines a column: `old` is its current name. */
export const buildChangeColumn = (table, old, c) => `ALTER TABLE ${ident(table)} CHANGE ${ident(old)} ${columnDef(c)}`
export const buildAddColumn = (table, c) => `ALTER TABLE ${ident(table)} ADD COLUMN ${columnDef(c)}`
export const buildDropColumn = (table, name) => `ALTER TABLE ${ident(table)} DROP COLUMN ${ident(name)}`
export const buildRenameTable = (db, old, name) => `RENAME TABLE ${ident(db)}.${ident(old)} TO ${ident(db)}.${ident(name)}`

/** One atomic RENAME TABLE moving every table of `from` to `to`: a database "rename" (MySQL has none). */
export const buildMoveTables = (from, to, tables) => `RENAME TABLE ${tables.map((t) => `${ident(from)}.${ident(t)} TO ${ident(to)}.${ident(t)}`).join(', ')}`
