// Pure helpers for Deck's embedded CDP browser tab: URL normalization, launcher/tunnel
// shell scripts, SSH target parsing, and GPUI -> CDP input event translation.

export const DEFAULT_URL = 'https://www.google.com'

const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:/i
const HOST_PORT_RE = /^(\[[0-9a-f:]+\]|localhost|\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}))?(\/.*|\?.*|#.*)?$/i
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/

/** Turns user address-bar input into a navigable URL (or Google search URL). */
export function normalizeUrl(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return DEFAULT_URL
  if (EXPLICIT_SCHEME.test(text)) {
    // Distinguish `localhost:3000` / `example.com:8080/x` from real schemes like `https:` or `about:`.
    const colon = text.indexOf(':')
    const after = text.slice(colon + 1)
    if (!/^\d{1,5}(?:[/?#]|$)/.test(after)) return text
  }
  if (/\s/.test(text)) {
    return `https://www.google.com/search?q=${encodeURIComponent(text)}`
  }
  const m = HOST_PORT_RE.exec(text)
  if (!m) {
    return `https://www.google.com/search?q=${encodeURIComponent(text)}`
  }
  const host = m[1]
  const port = m[2]
  const isLocalOrIp = /^localhost$/i.test(host) || host.startsWith('[') || IPV4_RE.test(host) || /\.local$/i.test(host)
  if (isLocalOrIp) return `http://${text}`
  if (port) return `http://${text}`
  if (host.includes('.')) return `https://${text}`
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}

/** A file's address for a browser: each segment encoded, so spaces, # and non-ASCII survive. */
export function fileUrl(path) {
  const text = String(path ?? '')
  if (!text) return ''
  const abs = text.startsWith('/') ? text : `/${text}`
  return `file://${abs.split('/').map((seg) => encodeURIComponent(seg)).join('/')}`
}

/** Parses Chromium's DevToolsActivePort file (line 1: port, line 2: /devtools/browser/<id>). */
export function parseDevToolsActivePort(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length < 2) return null
  const port = Number(lines[0])
  const wsPath = lines[1]
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  if (!wsPath.startsWith('/')) return null
  return { port, wsPath }
}

/** Parses KEY=VALUE lines emitted by our POSIX launcher / tunnel scripts. */
export function parseKeyValueOutput(stdout) {
  const out = {}
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (key) out[key] = value
  }
  return out
}

export function parseLaunchOutput(stdout) {
  const kv = parseKeyValueOutput(stdout)
  const pid = Number(kv.PID)
  const port = Number(kv.PORT)
  if (!Number.isInteger(pid) || pid <= 0) return null
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  if (!kv.WS || !kv.WS.startsWith('/') || !kv.DIR) return null
  return { pid, port, wsPath: kv.WS, dir: kv.DIR, bin: kv.BIN || '' }
}

export function parseTunnelOutput(stdout) {
  const kv = parseKeyValueOutput(stdout)
  const pid = Number(kv.PID)
  const port = Number(kv.PORT)
  if (!Number.isInteger(pid) || pid <= 0) return null
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return { pid, port, log: kv.LOG || '' }
}

/** Splits a shell-like command string (used when `hc machine --via` specifies a custom `ssh ...`). */
export function splitCommand(cmd) {
  const tokens = []
  let cur = ''
  let quote = null
  let escaped = false
  for (const ch of String(cmd ?? '')) {
    if (escaped) {
      cur += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = '' }
      continue
    }
    cur += ch
  }
  if (cur) tokens.push(cur)
  return tokens
}

/**
 * Converts an `hc machine ls --json` target into argv arguments for `ssh -N -L`.
 * Supports `vps`, `user@host`, `user@host:2222`, `[::1]:2222`, `ssh://...`, and `--via "ssh ..."`.
 */
export function parseSshTarget(target, via = false) {
  const raw = String(target ?? '').trim()
  if (!raw) return { ok: false, error: 'Missing SSH target for remote machine' }
  if (via) {
    const parts = splitCommand(raw)
    const exe = parts[0]?.split('/').pop()
    if (exe !== 'ssh' || parts.length < 2) {
      return { ok: false, error: 'Remote machine uses a non-SSH --via command; direct SSH port forwarding is unavailable' }
    }
    return { ok: true, sshArgs: parts.slice(1) }
  }
  if (/^ssh:\/\//i.test(raw)) return { ok: true, sshArgs: [raw] }
  // Bracketed IPv6 with optional user and port: user@[::1]:2222 or [::1]:2222
  const v6 = /^(?:([^@]+)@)?\[([^\]]+)\](?::(\d{1,5}))?$/.exec(raw)
  if (v6) {
    const dest = v6[1] ? `${v6[1]}@${v6[2]}` : v6[2]
    return { ok: true, sshArgs: v6[3] ? ['-p', v6[3], dest] : [dest] }
  }
  // Host or user@host with :port (single colon followed by port digits)
  const colon = raw.lastIndexOf(':')
  if (colon > 0 && raw.indexOf(':') === colon && /^\d{1,5}$/.test(raw.slice(colon + 1))) {
    return { ok: true, sshArgs: ['-p', raw.slice(colon + 1), raw.slice(0, colon)] }
  }
  return { ok: true, sshArgs: [raw] }
}

/**
 * Portable POSIX sh script to start an isolated headless Chromium/Chrome instance with
 * `--remote-debugging-port=0` (Chrome 136+ compliant) and wait for `DevToolsActivePort`.
 * Given the PID and profile of the tab's earlier browser, it reports that browser instead while
 * it still runs, so a reconnect keeps its pages and history; a dead one's profile is removed.
 * Argv: $1 = initial URL, $2 = lang (e.g. zh-CN or en-US), $3 = window size (e.g. 1280,800),
 * $4 = earlier browser PID, $5 = earlier profile dir (both optional), $6 = tab id, which names the
 * profile for buildSweepScript(). Run it with argv0 `deck-launch:<tab id>`.
 */
export function buildLaunchScript() {
  return [
    'set -e',
    'URL="${1:-https://www.google.com}"',
    'BLANG="${2:-en-US}"',
    'WSIZE="${3:-1280,800}"',
    'OLDPID="${4:-}"',
    'OLDDIR="${5:-}"',
    'TAB="${6:-}"',
    'if [ -n "$OLDDIR" ]; then',
    '  if [ -n "$OLDPID" ] && [ -s "$OLDDIR/DevToolsActivePort" ] && ps -o command= -p "$OLDPID" 2>/dev/null | grep -qF -- "--user-data-dir=$OLDDIR"; then',
    '    printf "PID=%s\\nPORT=%s\\nWS=%s\\nDIR=%s\\n" "$OLDPID" "$(sed -n 1p "$OLDDIR/DevToolsActivePort" | tr -d "\\r")" "$(sed -n 2p "$OLDDIR/DevToolsActivePort" | tr -d "\\r")" "$OLDDIR"',
    '    exit 0',
    '  fi',
    '  rm -rf "$OLDDIR" 2>/dev/null || true',
    'fi',
    'BIN=""',
    'if [ -n "${HERDR_BROWSER_BIN:-}" ] && [ -x "$HERDR_BROWSER_BIN" ]; then BIN="$HERDR_BROWSER_BIN"; fi',
    'if [ -z "$BIN" ]; then',
    '  for p in \\',
    '    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\',
    '    "/Applications/Chromium.app/Contents/MacOS/Chromium" \\',
    '    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \\',
    '    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \\',
    '    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"; do',
    '    if [ -x "$p" ]; then BIN="$p"; break; fi',
    '  done',
    'fi',
    'if [ -z "$BIN" ]; then',
    '  for c in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge brave-browser; do',
    '    p=$(command -v "$c" 2>/dev/null || true)',
    '    if [ -n "$p" ] && [ -x "$p" ]; then BIN="$p"; break; fi',
    '  done',
    'fi',
    'if [ -z "$BIN" ]; then',
    '  for p in "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux/chrome "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome "$HOME"/Library/Caches/ms-playwright/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium; do',
    '    if [ -x "$p" ]; then BIN="$p"; break; fi',
    '  done',
    'fi',
    'if [ -z "$BIN" ]; then',
    '  echo "No Chrome or Chromium binary found. Install Google Chrome or Chromium, or set HERDR_BROWSER_BIN." >&2',
    '  exit 127',
    'fi',
    'DIR=$(mktemp -d "${TMPDIR:-/tmp}/herdr-deck-browser.$TAB.XXXXXX")',
    'LOG="$DIR/chrome.log"',
    'EXTRA=""',
    'OS=$(uname -s 2>/dev/null || echo "")',
    'if [ "$OS" = "Linux" ]; then EXTRA="--disable-dev-shm-usage"; fi',
    'if [ "$OS" = "Linux" ] && [ "$(id -u)" -eq 0 ]; then EXTRA="$EXTRA --no-sandbox"; fi',
    // `hc exec --on` kills the command's whole process group when it returns (nohup or not), so the
    // browser gets its own: a new session where setsid exists (Linux), else its own job (macOS sh).
    'DETACH=""',
    'if command -v setsid >/dev/null 2>&1; then DETACH="setsid"; else set -m; fi',
    // eslint-disable-next-line no-template-curly-in-string
    '$DETACH nohup "$BIN" --headless=new --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --user-data-dir="$DIR" --no-first-run --no-default-browser-check --disable-blink-features=AutomationControlled --lang="$BLANG" --window-size="$WSIZE" $EXTRA "$URL" </dev/null >"$LOG" 2>&1 &',
    'PID=$!',
    'i=0',
    'while [ $i -lt 120 ]; do',
    '  if [ -s "$DIR/DevToolsActivePort" ]; then',
    '    PORT=$(sed -n "1p" "$DIR/DevToolsActivePort" | tr -d "\\r")',
    '    WS=$(sed -n "2p" "$DIR/DevToolsActivePort" | tr -d "\\r")',
    '    if [ -n "$PORT" ] && [ -n "$WS" ]; then',
    '      printf "PID=%s\\nPORT=%s\\nWS=%s\\nDIR=%s\\nBIN=%s\\n" "$PID" "$PORT" "$WS" "$DIR" "$BIN"',
    '      exit 0',
    '    fi',
    '  fi',
    '  if ! kill -0 "$PID" 2>/dev/null; then',
    '    tail -n 20 "$LOG" >&2 2>/dev/null || true',
    '    rm -rf "$DIR" 2>/dev/null || true',
    '    echo "Browser exited before DevTools became ready." >&2',
    '    exit 1',
    '  fi',
    '  sleep 0.1',
    '  i=$((i + 1))',
    'done',
    'kill "$PID" 2>/dev/null || true',
    'tail -n 20 "$LOG" >&2 2>/dev/null || true',
    'rm -rf "$DIR" 2>/dev/null || true',
    'echo "Timed out waiting for Chrome DevToolsActivePort." >&2',
    'exit 1',
  ].join('\n')
}

/**
 * Local POSIX sh script that picks a free 127.0.0.1 port, launches `ssh -N -L`, and verifies
 * the local forwarded port is listening before returning PID + PORT.
 * Argv: $1 = tab id, which names the ssh log for buildSweepScript(), $2 = remotePort,
 * $3.. = ssh target args from parseSshTarget(). Run it with argv0 `deck-tunnel:<tab id>`.
 */
export function buildTunnelScript() {
  return [
    'set -e',
    'TAB="$1"',
    'RPORT="$2"',
    'shift 2',
    'pick_port() {',
    '  if command -v python3 >/dev/null 2>&1; then',
    '    python3 -c \'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()\'',
    '  elif command -v node >/dev/null 2>&1; then',
    '    node -e \'const n=require("net"); const s=n.createServer(); s.listen(0,"127.0.0.1",()=>{console.log(s.address().port); s.close();})\'',
    '  else',
    '    echo $((24000 + ($$ * 37) % 30000))',
    '  fi',
    '}',
    'LPORT=$(pick_port)',
    'LOG=$(mktemp "${TMPDIR:-/tmp}/herdr-deck-ssh.$TAB.XXXXXX")',
    'nohup ssh -N -T -E "$LOG" -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o BatchMode=yes -L "127.0.0.1:${LPORT}:127.0.0.1:${RPORT}" "$@" </dev/null >"$LOG" 2>&1 &',
    'PID=$!',
    'port_ready() {',
    '  if command -v nc >/dev/null 2>&1; then nc -z 127.0.0.1 "$LPORT" >/dev/null 2>&1; return $?; fi',
    '  if command -v python3 >/dev/null 2>&1; then python3 -c \'import socket,sys; s=socket.create_connection(("127.0.0.1",int(sys.argv[1])),0.2); s.close()\' "$LPORT" >/dev/null 2>&1; return $?; fi',
    '  if command -v node >/dev/null 2>&1; then node -e \'const n=require("net"); const c=n.connect(Number(process.argv[1]),"127.0.0.1",()=>{c.end(); process.exit(0)}); c.on("error",()=>process.exit(1))\' "$LPORT" >/dev/null 2>&1; return $?; fi',
    '  return 0',
    '}',
    'i=0',
    'while [ $i -lt 100 ]; do',
    '  if ! kill -0 "$PID" 2>/dev/null; then',
    '    cat "$LOG" >&2 2>/dev/null || true',
    '    rm -f "$LOG" 2>/dev/null || true',
    '    echo "SSH tunnel exited before port forwarding opened." >&2',
    '    exit 1',
    '  fi',
    '  if port_ready; then',
    '    printf "PID=%s\\nPORT=%s\\nLOG=%s\\n" "$PID" "$LPORT" "$LOG"',
    '    exit 0',
    '  fi',
    '  sleep 0.1',
    '  i=$((i + 1))',
    'done',
    'kill "$PID" 2>/dev/null || true',
    'cat "$LOG" >&2 2>/dev/null || true',
    'rm -f "$LOG" 2>/dev/null || true',
    'echo "Timed out waiting for SSH port forward." >&2',
    'exit 1',
  ].join('\n')
}

/**
 * POSIX sh script that stops everything one browser tab started on this machine: its browsers
 * (profiles herdr-deck-browser.<tab>.*) and SSH tunnels (logs herdr-deck-ssh.<tab>.*), then removes
 * those files. It goes by name because a tab closed while starting never learns its browser's PID,
 * and first waits for that tab's launches still running (argv0 deck-launch:<tab>, deck-tunnel:<tab>).
 * Chrome writes into its profile while it shuts down, so files go once the processes have exited.
 * Argv: $1 = tab id (letters, digits, - and _). Run it with buildDetachScript().
 */
export function buildSweepScript() {
  return [
    'TAB="$1"',
    '[ -n "$TAB" ] || exit 0',
    'procs() { ps -ww -A -o pid= -o args= 2>/dev/null; }',
    // A launch asked for just before the tab closed may not have started yet.
    'sleep 1',
    'i=0',
    'while [ $i -lt 600 ] && procs | grep -Eq -- "[d]eck-(launch|tunnel):$TAB "; do sleep 0.1; i=$((i + 1)); done',
    'B=$(procs | grep -E -- "[-]-user-data-dir=[^ ]*herdr-deck-browser\\.$TAB\\." | grep -v -- "--type=" | awk \'{print $1}\')',
    'S=$(procs | grep -E -- "[s]sh .*-E [^ ]*herdr-deck-ssh\\.$TAB\\." | awk \'{print $1}\')',
    'for p in $B $S; do kill "$p" 2>/dev/null; done',
    'for p in $B $S; do',
    '  j=0',
    '  while kill -0 "$p" 2>/dev/null && [ $j -lt 50 ]; do sleep 0.1; j=$((j + 1)); done',
    '  kill -0 "$p" 2>/dev/null && kill -9 "$p" 2>/dev/null',
    'done',
    'T="${TMPDIR:-/tmp}"',
    'rm -rf "$T"/herdr-deck-browser."$TAB".* "$T"/herdr-deck-ssh."$TAB".* 2>/dev/null',
    'true',
  ].join('\n')
}

/**
 * POSIX sh script that runs script $1 with the remaining args in the background, out of the
 * caller's process group and session (see the browser launch), so it outlives the exec.
 */
export function buildDetachScript() {
  return [
    'S="$1"',
    'shift',
    'if command -v setsid >/dev/null 2>&1; then',
    '  setsid nohup sh -c "$S" "$@" </dev/null >/dev/null 2>&1 &',
    'else',
    '  set -m',
    '  nohup sh -c "$S" "$@" </dev/null >/dev/null 2>&1 &',
    'fi',
  ].join('\n')
}

/**
 * Two fixed image slots for screencast frames. Herdr loads an `image()` path off-thread and paints
 * nothing until it has loaded (~50 ms), so pointing the viewport at each new frame file blanks it
 * on every frame. A new frame goes into the hidden slot first and is shown only once it settled;
 * frames arriving meanwhile collapse to the latest. Methods return frame paths no longer in use.
 */
export class FrameSlots {
  constructor() {
    this.paths = [null, null]
    this.front = 0
    this.pending = null
    this.settling = false
  }

  /** The frame on screen, or null before the first one settled. */
  get shown() {
    return this.paths[this.front]
  }

  /** A new frame file was written. */
  offer(path) {
    const stale = this.pending ? [this.pending] : []
    this.pending = path
    return stale
  }

  /** Puts the latest frame into the hidden slot to load; null when idle or already settling. */
  load() {
    if (this.settling || !this.pending) return null
    const back = 1 - this.front
    const stale = this.paths[back] ? [this.paths[back]] : []
    this.paths[back] = this.pending
    this.pending = null
    this.settling = true
    return stale
  }

  /** The hidden slot had time to load: show it. */
  settle() {
    if (!this.settling) return
    this.front = 1 - this.front
    this.settling = false
  }
}

/**
 * Sends one fast input stream (wheel turns, pointer moves) as one CDP command at a time. Herdr's
 * websocket drops the connection when writes pile up, and a trackpad scroll or a drag makes events
 * far faster than it sends them. Events that come while a command is in flight wait as one:
 * `merge(waiting, next)` folds each into it (by default the newer replaces it), and it goes out
 * once the command in flight is answered or fails. `send(event)` returns that command's promise.
 */
export class InputGate {
  constructor(send, merge = (_waiting, next) => next) {
    this.send = send
    this.merge = merge
    this.busy = false
    this.waiting = null
  }

  /** An input event came. */
  push(event) {
    this.waiting = this.waiting ? this.merge(this.waiting, event) : event
    this.pump()
  }

  /** Forgets the waiting event. */
  drop() {
    this.waiting = null
  }

  pump() {
    if (this.busy || !this.waiting) return
    const event = this.waiting
    this.waiting = null
    this.busy = true
    const done = () => {
      this.busy = false
      this.pump()
    }
    this.send(event).then(done, done)
  }
}

/** Strips HeadlessChrome from Browser.getVersion() UA so modern sites render normally. */
export function stripHeadlessUa(ua) {
  if (!ua) return ''
  return String(ua).replace(/HeadlessChrome\//g, 'Chrome/')
}

/** Converts GPUI modifiers into CDP modifier bitmask (Alt=1, Ctrl=2, Meta=4, Shift=8). */
export function cdpModifiers(mods) {
  if (!mods) return 0
  return (mods.alt ? 1 : 0) | (mods.control ? 2 : 0) | (mods.platform ? 4 : 0) | (mods.shift ? 8 : 0)
}

/** Maps GPUI element-local coordinates onto the remote Chromium CSS viewport dimensions. */
export function mapViewportPoint(event, viewport) {
  const vw = Math.max(1, Number(viewport?.width) || 1280)
  const vh = Math.max(1, Number(viewport?.height) || 800)
  const pos = event?.local_position
  const bounds = event?.bounds
  if (!pos || !bounds || !bounds.width || !bounds.height) return null
  const x = Math.round(Math.max(0, Math.min(vw, (pos.x / bounds.width) * vw)))
  const y = Math.round(Math.max(0, Math.min(vh, (pos.y / bounds.height) * vh)))
  return { x, y }
}

const SPECIAL_KEYS = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  insert: { key: 'Insert', code: 'Insert', vk: 45 },
}

for (let n = 1; n <= 12; n++) {
  SPECIAL_KEYS[`f${n}`] = { key: `F${n}`, code: `F${n}`, vk: 111 + n }
}

/**
 * Translates a GPUI KeyEvent into CDP `Input.dispatchKeyEvent` parameters.
 * Returns an array of 1 or 2 CDP event payloads (e.g. rawKeyDown + char for printable keys).
 */
export function cdpKeyEvents(event, phase = 'down') {
  const rawKey = String(event?.key ?? '')
  const lower = rawKey.toLowerCase()
  const modifiers = cdpModifiers(event?.modifiers)
  const hasCommandMod = Boolean(event?.modifiers?.control || event?.modifiers?.platform || event?.modifiers?.alt)
  const special = SPECIAL_KEYS[lower]

  if (phase === 'up') {
    if (special) {
      return [{ type: 'keyUp', key: special.key, code: special.code, windowsVirtualKeyCode: special.vk, nativeVirtualKeyCode: special.vk, modifiers }]
    }
    const ch = event?.key_char || (rawKey.length === 1 ? rawKey : '')
    const vk = ch ? ch.toUpperCase().charCodeAt(0) : 0
    return [{ type: 'keyUp', key: ch || rawKey, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }]
  }

  if (special) {
    const down = {
      type: special.text && !hasCommandMod ? 'keyDown' : 'rawKeyDown',
      key: special.key,
      code: special.code,
      windowsVirtualKeyCode: special.vk,
      nativeVirtualKeyCode: special.vk,
      modifiers,
      autoRepeat: Boolean(event?.is_held),
    }
    if (special.text && !hasCommandMod) {
      down.text = special.text
      down.unmodifiedText = special.text
    }
    return [down]
  }

  const ch = event?.key_char && event.key_char.length > 0 ? event.key_char : (rawKey.length === 1 ? rawKey : '')
  if (!ch) return []

  const upper = ch.toUpperCase()
  const vk = upper.charCodeAt(0)
  const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(upper) ? `Digit${upper}` : ''
  if (hasCommandMod) {
    return [{
      type: 'rawKeyDown',
      key: rawKey.length === 1 ? rawKey : ch,
      ...(code ? { code } : {}),
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
      autoRepeat: Boolean(event?.is_held),
    }]
  }

  return [{
    type: 'keyDown',
    key: ch,
    ...(code ? { code } : {}),
    text: ch,
    unmodifiedText: ch,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
    autoRepeat: Boolean(event?.is_held),
  }]
}

/** Short label for a browser tab or inner page pill. */
export function formatTabLabel(title, url, fallback = 'Browser') {
  const cleanTitle = String(title ?? '').trim()
  if (cleanTitle && cleanTitle !== 'about:blank') return cleanTitle
  const cleanUrl = String(url ?? '').trim()
  if (cleanUrl && cleanUrl !== 'about:blank') {
    try {
      const u = new URL(cleanUrl)
      return u.host || cleanUrl
    } catch {
      return cleanUrl
    }
  }
  return fallback
}
