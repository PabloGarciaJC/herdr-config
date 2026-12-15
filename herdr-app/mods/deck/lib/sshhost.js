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

/** The herdr machine name for an ssh host: `user@10.0.0.7` → `10-0-0-7`, `hostinger` → `hostinger`. */
export const machineName = (host) => String(host).replace(/^.*@/, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'server'

/** Lists, on the server, its interactive ssh shells: `pid <tab> seconds running <tab> folder` per line. */
export const SESSIONS_SH = String.raw`for p in $(pgrep -u "$(id -un)" -x bash); do tr '\0' '\n' < /proc/$p/environ 2>/dev/null | grep -q '^SSH_TTY=' || continue; printf '%s\t%s\t%s\n' "$p" "$(ps -o etimes= -p $p | tr -d ' ')" "$(readlink /proc/$p/cwd)"; done`

/** The folder of the server shell that started with this terminal's ssh: the one whose age is closest
 *  to the ssh's (a login takes a second or two), or null when none is within `slack` seconds. */
export function pickSession(text, sshAge, slack = 15) {
  let best = null
  for (const line of String(text ?? '').split('\n')) {
    const [pid, age, cwd] = line.split('\t')
    if (!pid || !cwd || !/^\d+$/.test(age ?? '')) continue
    const gap = Math.abs(Number(age) - Number(sshAge))
    if (gap <= slack && (!best || gap < best.gap)) best = { pid: Number(pid), cwd, gap }
  }
  return best ? best.cwd : null
}
