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
