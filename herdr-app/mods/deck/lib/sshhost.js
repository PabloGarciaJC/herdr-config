// The server an `ssh` command line connects to, so the DB page can follow a terminal into it.

// ssh options that take a value (`-p 2222`, `-p2222`, `-i key`…): their value is not the host.
const VALUE_OPTS = new Set('BbcDEeFIiJLlmOoPpQRSWw'.split(''))

/** The host of an `ssh` argv (`hostinger`, `user@10.0.0.7`), or null when it isn't ssh or has none. */
export function sshHost(argv) {
  if (!Array.isArray(argv) || !/(^|\/)ssh$/.test(String(argv[0] ?? ''))) return null
  for (let i = 1; i < argv.length; i++) {
    const a = String(argv[i])
    if (a === '--') return argv[i + 1] ? String(argv[i + 1]) : null
    if (a.length > 1 && a.startsWith('-')) {
      const flags = a.slice(1)
      for (let j = 0; j < flags.length; j++) {
        // A value option takes the rest of the word, or the next word when it ends the cluster.
        if (VALUE_OPTS.has(flags[j])) { if (j === flags.length - 1) i++; break }
      }
      continue
    }
    return a
  }
  return null
}

/** A word for a POSIX shell: single-quoted, with its own single quotes escaped. */
export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

/** The [client] section of a ~/.my.cnf, or { error } when a value can't go in one. */
export function myCnf({ user, password, host }) {
  user = String(user ?? '').trim()
  host = String(host ?? '').trim() || 'localhost'
  password = String(password ?? '')
  if (!user) return { error: 'The user is missing.' }
  if (/[\r\n]/.test(user + host + password)) return { error: 'Values cannot have line breaks.' }
  if (/\s/.test(user) || /\s/.test(host)) return { error: 'The user and the host cannot have spaces.' }
  // Quoted, so # ; = and spaces in the password stay part of it.
  const quoted = password.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return { text: `[client]\nuser=${user}\npassword="${quoted}"\nhost=${host}\n` }
}
