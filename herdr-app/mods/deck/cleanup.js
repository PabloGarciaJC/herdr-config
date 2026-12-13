// Card «Free up space» of the SYSTEM tab.
// - Free up space: caches that rebuild themselves (Windows Temp, Claude temp files older than 7 days,
//   npm/pip/composer… caches, Docker build cache, stopped containers and dangling images), one
//   «Clean» per row plus «Clean all». Never touches Docker volumes or the Playwright browser.
// Every destructive button asks twice (red «Confirm?» for 4 s).
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { exec, checking } from 'herdr'
import { MONO, mono, note, tr } from './ui.js'

// Caches cleaned by «Free up space»: [key, label, detail, shell that cleans it].
const CACHES = [
  ['wintemp', 'Windows Temp', 'frees C: directly · files older than 1 day', 'T=$(wslpath "$(powershell.exe -NoProfile -c \'$env:TEMP\' | tr -d \'\\r\')") && find "$T" -mindepth 1 -depth -mtime +1 -delete 2>/dev/null; true'],
  ['claudetmp', 'Claude temp files', '~/.claude-tmp · older than 7 days', 'find "$HOME/.claude-tmp" -mindepth 1 -depth -mtime +7 -delete 2>/dev/null; true'],
  ['devcache', 'Dev caches', 'npm, pip, composer, typescript, orca, yazi…', 'rm -rf "$HOME/.npm/_cacache" "$HOME/.npm/_npx"; cd "$HOME/.cache" && rm -rf composer pip pkg typescript orca yazi claude-cli-nodejs; true'],
  ['dkbuild', 'Docker build cache', 'rebuilt on the next build', 'docker builder prune -af >/dev/null'],
  ['dkstale', 'Docker stopped containers', '+ dangling images · volumes are kept', 'docker container prune -f >/dev/null && docker image prune -f >/dev/null'],
]

// Measures everything in one go and prints JSON. argv: space folders.
const SCAN_PY = String.raw`
import json, os, re, subprocess, sys, glob
H = os.path.expanduser('~')
def sh(c):
    try: return subprocess.run(c, shell=True, capture_output=True, text=True, timeout=120).stdout
    except Exception: return ''
def du(*paths):
    n = 0
    for p in paths:
        for q in glob.glob(p):
            out = sh('du -sb %s 2>/dev/null' % json.dumps(q))
            try: n += int(out.split()[0])
            except Exception: pass
    return n
UNIT = {'B':1,'kB':1e3,'KB':1e3,'MB':1e6,'GB':1e9,'TB':1e12}
def hb(s):
    m = re.match(r'([\d.]+)\s*([kKMGT]?B)', s.strip())
    return int(float(m.group(1)) * UNIT[m.group(2)]) if m else 0
wt = sh("wslpath \"$(powershell.exe -NoProfile -c '$env:TEMP' | tr -d '\\r')\"").strip()
df = sh('docker system df 2>/dev/null')
def reclaim(kind):
    for l in df.splitlines():
        if l.startswith(kind):
            m = re.search(r'([\d.]+\s*[kKMGT]?B)\s*(\(\d+%\))?\s*$', l)
            return hb(m.group(1)) if m else 0
    return 0
caches = {
  'wintemp': du(wt) if wt else 0,
  'claudetmp': sum(int(x) for x in sh("find ~/.claude-tmp -mindepth 1 -type f -mtime +7 -user \"$(id -un)\" -printf '%s\\n' 2>/dev/null").split() if x.isdigit()),
  'devcache': du(H + '/.npm/_cacache', H + '/.npm/_npx', *[H + '/.cache/' + d for d in 'composer pip pkg typescript orca yazi claude-cli-nodejs'.split()]),
  'dkbuild': reclaim('Build Cache'),
  'dkstale': reclaim('Containers'),
}
print(json.dumps({'caches': caches}))
`

// Rows below this size are hidden: not worth a click, and some caches refill at once.
const MIN_SHOWN = 5e6
const fmt = (b) => (!b ? '0 B' : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`)

export class Cleanup {
  constructor() {
    this.data = null // scan result or { error }; kept on screen while measuring again
    this.measuring = false
    this.armed = null // { key, until }
    this.busy = null // key running
    this.msg = null // last result line
  }

  scan(cx) {
    if (this.measuring || checking()) return
    this.measuring = true
        cx.spawn(async (cx) => {
      const r = await exec('python3', ['-I', '-c', SCAN_PY], { timeout: 180_000 }).catch((e) => ({ code: 1, stderr: String(e) }))
      try {
        this.data = r.code === 0 ? JSON.parse(r.stdout) : { error: (r.stderr || '').trim().split('\n').pop() || 'scan failed' }
      } catch (e) { this.data = { error: String(e) } }
      this.measuring = false
      cx.notify()
    })
  }

  /** First click arms, second click (within 4 s) runs `job`. */
  confirm(key, cx, job) {
    if (this.busy) return
    const now = Date.now()
    if (this.armed?.key !== key || this.armed.until < now) {
      this.armed = { key, until: now + 4000 }
      cx.notify()
      return
    }
    this.armed = null
    this.busy = key
    this.msg = null
    cx.notify()
    cx.spawn(async (cx) => {
      const r = await job().catch((e) => ({ code: 1, stderr: String(e) }))
      this.busy = null
      this.msg = r.code === 0 ? null : tr('Failed: {error}', { error: (r.stderr || '').trim().split('\n').pop() || `exit ${r.code}` })
      this.scan(cx)
      cx.notify()
    })
  }

  button(t, key, text, enabled, tip, onRun) {
    const armed = this.armed?.key === key && this.armed.until > Date.now()
    const busy = this.busy === key
    return h_flex().id(`cl-${key}`).h(24).px(8).flex_none().items_center().rounded(6).border_1()
      .border_color(armed ? t.blocked : t.line2).bg(armed ? t.blocked + '30' : '#00000000')
      .font_family(MONO).text_size(10.5).text_color(!enabled ? t.dim : armed ? t.blocked : t.muted)
      .when(enabled, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.confirm(key, cx, onRun)))
      .tooltip(armed ? tr('Click again to do it for good') : tip)
      .child(busy ? tr('Working…') : armed ? tr('Confirm?') : text)
  }

  row(t, key, title, detail, size, btn, first) {
    return h_flex().id(`clr-${key}`).gap(8).py(6).items_center()
      .when(!first, (el) => el.border_t(1).border_color(t.border))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(12.5).child(title))
        .child(mono(t, detail, 10.5)))
      .child(mono(t, size, 11, t.fg2))
      .child(btn)
  }

  /** Returns the two cards' parts: [{ title, right, body }, …]. */
  render(t, cx) {
    if (this.data === null && !this.measuring) this.scan(cx)
    const d = this.data
    const reload = div().id('cl-reload').px(6).rounded(5).font_family(MONO).text_size(11).text_color(t.muted)
      .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(tr('Measure again'))
      .on_click((_e, cx) => { this.scan(cx) }).child('↻')
    if (d === null) return [{ title: tr('Free up space'), right: null, body: note(t, tr('Measuring… (Docker and big folders take a few seconds)')) }]
    if (d.error) return [{ title: tr('Free up space'), right: reload, body: note(t, tr("Can't measure: {error}", { error: d.error })) }]

    const total = CACHES.reduce((s, c) => s + ((d.caches[c[0]] || 0) >= MIN_SHOWN ? d.caches[c[0]] : 0), 0)
    const caches = v_flex()
      .children(CACHES.filter(([key]) => (d.caches[key] || 0) >= MIN_SHOWN).map(([key, name, detail, cmd], i) => this.row(t, key, name, detail, fmt(d.caches[key]),
        this.button(t, key, tr('Clean'), (d.caches[key] || 0) > 0, tr('Clean {what}', { what: name }),
          () => exec('bash', ['-c', cmd], { timeout: 600_000 })), i === 0)))
    const free = v_flex().gap(10)
      .child(total > 0 ? caches : note(t, tr('Nothing to clean right now.')))
      .when(Boolean(this.msg), (el) => el.child(note(t, this.msg)))

    return [
      { title: tr('Free up space'), right: null, body: free },
    ]
  }
}
