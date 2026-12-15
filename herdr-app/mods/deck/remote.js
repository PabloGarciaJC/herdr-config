// The server of an ssh terminal, for every panel: when the focused terminal runs `ssh <host>`, Deck finds the
// folder that ssh session is in on the server and publishes { host, machine, enabled, terminal, cwd } under
// REMOTE_KEY. Files and Git browse that folder through the herdr machine of the same name (`enabled` once it
// exists), DB queries its MySQL. It stays while that terminal's ssh runs, even when focus goes elsewhere, and
// ends on Disconnect or when the ssh ends.
import { hc, exec, focused, home, machines, spaces, panes, run, shared, setShared, readTextFile, writeTextFile } from 'herdr'
import { load, save } from './ui.js'
import { sshHost, machineName, SESSIONS_SH, pickSession } from './lib/sshhost.js'

export const REMOTE_KEY = 'deck.remote'
const TICK_KEY = 'deck.remote.tick' // several Deck parts poll; one run every few seconds is enough
const DISMISS_KEY = 'deck.remote.dismissed' // `${terminal}|${host}` after Disconnect
const POLL_MS = 2_500
const AUTH_KEY = 'deck.remote.auth' // { host, cwd, since } while the person lets Claude work on that server
// Read by ~/.claude/hooks/herdr-ssh-auth.sh, which tells every Claude session on this computer.
const authFile = () => `${home()}/.local/state/herdr-deck/ssh-auth.json`
let authLoaded = false
const MACHINES_KEY = 'remote.machines' // machines Deck added for ssh tabs: they get no space in the sidebar

/** Herdr opens a space on a machine when it is added; Deck's servers live in ssh tabs, so close those. */
export function closeRemoteSpaces() {
  const mine = load(MACHINES_KEY, [])
  if (!mine.length) return
  for (const s of spaces()) if (s.machine && mine.includes(s.machine)) run('space.close', { id: s.id })
}

/** ssh options for Deck's own calls: never ask, give up fast, and share one connection per server. */
export const sshOpts = () => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
  '-o', 'ControlMaster=auto', '-o', `ControlPath=${home()}/.cache/herdr-deck/cm-%C`, '-o', 'ControlPersist=120']

/** The connection, whichever tab is shown (it lives while that terminal's ssh runs). */
const current = () => shared(REMOTE_KEY) ?? null

/** True when the shown tab holds that terminal: the server only shows in its own tab. */
export function inShownTab(r) {
  const all = panes()
  const tab = all.find((p) => p.pane === focused()?.pane)?.tab
  return Boolean(tab && all.some((p) => p.terminal === r.terminal && p.tab === tab))
}

/** The connection, only while its ssh terminal's tab is shown; null elsewhere, so the panels stay local. */
export const remote = () => {
  const r = current()
  return r && inShownTab(r) ? r : null
}

let busy = false

export async function pollRemote() {
  const now = Date.now()
  if (busy || now - (shared(TICK_KEY) ?? 0) < POLL_MS) return
  setShared(TICK_KEY, now)
  closeRemoteSpaces()
  busy = true
  try {
    await step()
  } catch {
    // keep what is published
  } finally {
    busy = false
  }
}

async function foreground(addr) {
  if (!addr) return null
  return JSON.parse((await hc(['get', addr, '--json'])).stdout).foreground ?? null
}

export const remoteAuth = () => shared(AUTH_KEY) ?? null

async function writeAuth(auth) {
  await exec('mkdir', ['-p', '-m', '700', `${home()}/.local/state/herdr-deck`])
  await writeTextFile(authFile(), JSON.stringify(auth ?? {}) + '\n', null)
  setShared(AUTH_KEY, auth)
}

/** The person lets Claude work on the connected server over ssh (asked before any change there). */
export async function authorizeRemote() {
  const r = current()
  if (r) await writeAuth({ host: r.host, cwd: r.cwd ?? null, since: new Date().toISOString() })
}

export async function revokeRemote() {
  await writeAuth(null)
}

/** The authorization belongs to the connection: it ends with it and follows its folder. */
async function keepAuth(next) {
  if (!authLoaded) {
    authLoaded = true
    const saved = JSON.parse((await readTextFile(authFile()).catch(() => '')) || '{}')
    setShared(AUTH_KEY, saved?.host ? saved : null)
  }
  const auth = remoteAuth()
  if (!auth) return
  if (!next || next.host !== auth.host) await writeAuth(null)
  else if (next.cwd && next.cwd !== auth.cwd) await writeAuth({ ...auth, cwd: next.cwd })
}

async function step() {
  await stepRemote()
  await keepAuth(current()).catch(() => {})
}

async function stepRemote() {
  const cur = current()
  const addr = focused()?.terminal ?? null
  const f = await foreground(addr).catch(() => null)
  const here = sshHost(f?.argv)
  let dismissed = shared(DISMISS_KEY) ?? null
  // Disconnect holds while its terminal's tab is shown; leaving that tab (or its ssh ending) forgets it.
  if (dismissed) {
    const [dTerm, dHost] = dismissed.split('|')
    const g = await foreground(dTerm).catch(() => null)
    if (!inShownTab({ terminal: dTerm }) || sshHost(g?.argv) !== dHost) { dismissed = null; setShared(DISMISS_KEY, null) }
  }
  let terminal = null
  let host = null
  let pid = null
  if (here && dismissed !== `${addr}|${here}`) {
    terminal = addr; host = here; pid = f.pid
  } else if (cur?.terminal && cur.terminal !== addr) {
    const g = await foreground(cur.terminal).catch(() => null) // a gone terminal counts as ended
    if (sshHost(g?.argv) === cur.host) { terminal = cur.terminal; host = cur.host; pid = g.pid }
  }
  if (!host) {
    if (cur) setShared(REMOTE_KEY, null)
    return
  }
  const machine = machineName(host)
  const enabled = machines().some((m) => m.name === machine)
  if (enabled) {
    const mine = load(MACHINES_KEY, [])
    if (!mine.includes(machine)) { save(MACHINES_KEY, [...mine, machine]); closeRemoteSpaces() }
  }
  let cwd = cur?.host === host && cur?.terminal === terminal ? cur.cwd : null
  try {
    await exec('mkdir', ['-p', '-m', '700', `${home()}/.cache/herdr-deck`])
    const [age, list] = await Promise.all([
      exec('ps', ['-o', 'etimes=', '-p', String(pid)]),
      exec('ssh', [...sshOpts(), host, SESSIONS_SH], { timeout: 15_000 }),
    ])
    const found = pickSession(list.stdout, Number(String(age.stdout).trim()), 30)
    if (found) cwd = found
  } catch {
    // the folder stays as it was
  }
  const next = { host, machine, enabled, terminal, cwd }
  if (JSON.stringify(next) !== JSON.stringify(cur)) setShared(REMOTE_KEY, next)
}

/** Back to this computer until an ssh terminal is focused again (this one only after looking elsewhere). */
export function disconnectRemote() {
  const cur = current()
  if (cur) setShared(DISMISS_KEY, `${cur.terminal}|${cur.host}`)
  setShared(REMOTE_KEY, null)
  if (remoteAuth()) revokeRemote().catch(() => {})
}

/** The host of an ssh terminal in the shown tab that was disconnected with Disconnect, else null. */
export function disconnectedHere() {
  const d = shared(DISMISS_KEY)
  if (!d) return null
  const [terminal, host] = d.split('|')
  return host && inShownTab({ terminal }) ? host : null
}

/** Undo Disconnect: connect that ssh terminal's server again now. */
export function reconnectRemote() {
  setShared(DISMISS_KEY, null)
  setShared(TICK_KEY, 0)
  pollRemote()
}

/** The person agreed: make the server a herdr machine (copies hc to their home there), so Files and Git reach it. */
export async function enableRemote() {
  const cur = current()
  if (!cur) return
  const r = await hc(['machine', 'add', cur.host, '--name', cur.machine, '--install'])
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim())
  const mine = load(MACHINES_KEY, [])
  if (!mine.includes(cur.machine)) save(MACHINES_KEY, [...mine, cur.machine])
  closeRemoteSpaces()
  setShared(REMOTE_KEY, { ...cur, enabled: true })
}

/** Where Files and Git look when a server is connected and enabled, else null. */
export function remoteHere() {
  const r = remote()
  return r?.enabled && r.cwd ? { space: `remote:${r.machine}`, on: r.machine, cwd: r.cwd } : null
}

/** A Claude chat beside the server's ssh terminal (same tab, to the right). It runs on this computer in a
 *  folder of its own per server, so it loads no project's rules; the authorization hook gives it the server. */
export async function chatRemote() {
  const r = current()
  if (!r) return
  if (remoteAuth()?.host !== r.host) await authorizeRemote()
  const dir = `${home()}/.local/share/herdr-deck/servers/${r.machine}`
  await exec('mkdir', ['-p', dir])
  const pane = panes().find((p) => p.terminal === r.terminal)?.pane
  // The chat starts with the person's own authorization as its first message (they pressed the button, and it
  // stays visible in the chat), built from whatever server and folder this ssh is on: any host or cloud.
  // Claude Code's own checks still review every command.
  const msg = authMessage(r)
  run('pane.split', { direction: 'right', ...(pane ? { pane } : {}), argv: ['bash', '-lc', 'cd "$1" && exec claude "$2"', 'deck-chat', dir, msg] })
}

/** The first message of a server chat: which server, which folder, what is allowed. */
export function authMessage(r) {
  const where = r.cwd ? ` en la carpeta ${r.cwd}` : ''
  return `Te autorizo a trabajar en el servidor \`${r.host}\` por ssh (\`ssh ${r.host} '<comando>'\`, con mi ~/.ssh/config)${where}. `
    + 'Podés leer sin preguntarme: archivos, logs, git status/log/diff y consultas SELECT. '
    + 'Antes de cualquier cambio en el servidor (editar o borrar archivos, git pull/commit, instalar, reiniciar, escribir en la base) pedime permiso. '
    + 'No leas ni muestres archivos con credenciales (.env, wp-config.php y similares) salvo que te lo pida. '
    + 'Para empezar, decime brevemente qué hay en esa carpeta.'
}
