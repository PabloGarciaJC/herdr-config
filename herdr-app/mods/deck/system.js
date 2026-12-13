// The System page: local resources of this machine (CPU, memory, disks, network) and an
// on-demand internet speed test. Read from /proc and df every 2 s while the page is shown.
import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { exec, checking, window as win } from 'herdr'
import { palette, MONO, label, mono, note, tr } from './ui.js'
import { activePanel } from './nav.js'
import { Cleanup } from './cleanup.js'

const READ_SH = [
  'cat /proc/stat | head -1',
  'echo @@',
  'cat /proc/meminfo',
  'echo @@',
  'cat /proc/loadavg',
  'echo @@',
  'cat /proc/uptime',
  'echo @@',
  'cat /proc/net/dev',
  'echo @@',
  'nproc',
  'echo @@',
  "grep -m1 'model name' /proc/cpuinfo | cut -d: -f2",
  'echo @@',
  'df -B1 -P / /mnt/c 2>/dev/null | tail -n +2',
].join('; ')

const DOWN_URL = 'https://speed.cloudflare.com/__down?bytes=25000000'
const UP_URL = 'https://speed.cloudflare.com/__up'
const PING_URL = 'https://speed.cloudflare.com/__down?bytes=0'


function bytes(n) {
  if (!Number.isFinite(n)) return '—'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i >= 3 ? 1 : 0)} ${u[i]}`
}

const rate = (bps) => (Number.isFinite(bps) ? `${bytes(bps)}/s` : '—')
const mbps = (bps) => (Number.isFinite(bps) ? `${((bps * 8) / 1e6).toFixed(1)} Mbps` : '—')

function uptime(s) {
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

export function parseSystem(out) {
  const [stat, mem, load, up, net, cores, model, df] = String(out).split('@@\n').map((s) => s.trim())
  const cpu = stat.split(/\s+/).slice(1).map(Number)
  const idle = (cpu[3] ?? 0) + (cpu[4] ?? 0)
  const total = cpu.reduce((a, b) => a + (b || 0), 0)
  const kb = (k) => Number((mem.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) ?? [])[1] ?? 0) * 1024
  let rx = 0
  let tx = 0
  for (const line of net.split('\n').slice(2)) {
    const [name, rest] = line.split(':')
    if (!rest || name.trim() === 'lo') continue
    const f = rest.trim().split(/\s+/).map(Number)
    rx += f[0] || 0
    tx += f[8] || 0
  }
  const disks = (df || '').split('\n').filter(Boolean).map((l) => {
    const f = l.trim().split(/\s+/)
    return { mount: f[5], size: Number(f[1]), used: Number(f[2]), free: Number(f[3]) }
  })
  return {
    cpu: { idle, total },
    mem: { total: kb('MemTotal'), avail: kb('MemAvailable'), swapTotal: kb('SwapTotal'), swapFree: kb('SwapFree') },
    load: load.split(/\s+/).slice(0, 3).map(Number),
    uptime: Number(up.split(/\s+/)[0]),
    net: { rx, tx },
    cores: Number(cores) || 1,
    model: (model || '').trim(),
    disks,
  }
}

function card(t, n, title, right, body) {
  return v_flex().flex_none().rounded(10).border_1().border_color(t.border).bg(t.panel2).overflow_hidden()
    .child(h_flex().px(12).py(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(label(t, title, n)).child(div().flex_1()).when(Boolean(right), (el) => el.child(right)))
    .child(div().p(12).child(body))
}

function tileStat(t, title, value, detail, { right = false, bottom = false } = {}) {
  return v_flex().flex_1().min_w(0).p(12).gap(6)
    .when(!right, (el) => el.border_r(1).border_color(t.border))
    .when(!bottom, (el) => el.border_b(1).border_color(t.border))
    .child(label(t, title))
    .child(div().text_size(18).font_medium().text_color(t.foreground).child(value))
    .when(Boolean(detail), (el) => el.child(mono(t, detail, 10.5)))
}

function meter(t, id, name, pct, right) {
  const p = Math.min(100, Math.max(0, Math.round(pct)))
  return v_flex().gap(4)
    .child(h_flex().font_family(MONO).text_size(11)
      .child(div().flex_1().text_color(t.muted).child(name))
      .child(div().text_color(t.fg2).font_medium().child(`${p}%`))
      .when(Boolean(right), (el) => el.child(div().ml(4).text_color(t.dim).child(`· ${right}`))))
    .child(h_flex().id(id).h(6).rounded(3).bg(t.line2).overflow_hidden()
      .child(div().h_full().w(`${p}%`).rounded(3).bg(p >= 90 ? t.blocked : p >= 75 ? t.warn : t.accent)))
}

export class System {
  constructor(cx) {
    this.now = null
    this.cpuPct = null
    this.rxRate = null
    this.txRate = null
    this.error = null
    this.speed = null
    this.testing = false
    this.cleanup = new Cleanup()
    if (checking()) return
    this.read(cx)
    cx.timer.every(2_000, (cx) => {
      if (win()?.visible !== false && activePanel() === 'system') this.read(cx)
    })
  }

  read(cx) {
    if (this.reading) return
    this.reading = true
    cx.spawn(async (cx) => {
      try {
        const r = await exec('bash', ['-c', READ_SH], { timeout: 5_000 })
        const s = parseSystem(r.stdout)
        const at = Date.now()
        if (this.now) {
          const dt = (at - this.nowAt) / 1000
          const dTotal = s.cpu.total - this.now.cpu.total
          this.cpuPct = dTotal > 0 ? (100 * (dTotal - (s.cpu.idle - this.now.cpu.idle))) / dTotal : this.cpuPct
          if (dt > 0) {
            this.rxRate = Math.max(0, (s.net.rx - this.now.net.rx) / dt)
            this.txRate = Math.max(0, (s.net.tx - this.now.net.tx) / dt)
          }
        }
        this.now = s
        this.nowAt = at
        this.error = null
      } catch (e) {
        this.error = String(e?.message ?? e)
      } finally {
        this.reading = false
        cx.notify()
      }
    })
  }

  speedTest(cx) {
    if (this.testing) return
    this.testing = true
    this.speed = { phase: tr('Measuring latency…') }
    cx.notify()
    cx.spawn(async (cx) => {
      const result = {}
      try {
        const ping = await exec('curl', ['-s', '-o', '/dev/null', '-w', '%{time_connect} %{time_starttransfer}', PING_URL], { timeout: 10_000 })
        const [, ttfb] = ping.stdout.trim().split(' ').map(Number)
        result.ping = ttfb * 1000
        this.speed = { ...result, phase: tr('Measuring download…') }
        cx.notify()
        const down = await exec('curl', ['-s', '-o', '/dev/null', '--max-time', '20', '-w', '%{speed_download}', DOWN_URL], { timeout: 25_000 })
        result.down = Number(down.stdout.trim())
        this.speed = { ...result, phase: tr('Measuring upload…') }
        cx.notify()
        const up = await exec('bash', ['-c', `head -c 10000000 /dev/zero | curl -s -o /dev/null --max-time 20 -w '%{speed_upload}' --data-binary @- '${UP_URL}'`], { timeout: 25_000 })
        result.up = Number(up.stdout.trim())
        this.speed = { ...result, at: Date.now() }
      } catch (e) {
        this.speed = { ...result, error: String(e?.message ?? e) }
      } finally {
        this.testing = false
        cx.notify()
      }
    })
  }

  render(cx) {
    const t = palette()
    const s = this.now
    const body = []
    if (!s) {
      body.push(note(t, this.error ? tr("Can't read the system: {error}", { error: this.error }) : tr('Reading the system…')))
    } else {
      const memUsed = s.mem.total - s.mem.avail
      const memPct = s.mem.total ? (100 * memUsed) / s.mem.total : 0
      body.push(v_flex().flex_none().rounded(10).border_1().border_color(t.border).bg(t.panel2).overflow_hidden()
        .child(v_flex().px(12).py(10).gap(4).border_b(1).border_color(t.border)
          .child(div().text_size(15).font_medium().child(tr('This machine')))
          .child(mono(t, `${s.model || 'CPU'} · ${s.cores} ${tr('cores')} · ${tr('up')} ${uptime(s.uptime)}`, 11)))
        .child(h_flex()
          .child(tileStat(t, tr('CPU'), this.cpuPct === null ? '…' : `${Math.round(this.cpuPct)}%`, `${tr('load')} ${s.load.map((x) => x.toFixed(2)).join(' ')}`))
          .child(tileStat(t, tr('Memory'), `${bytes(memUsed)}`, `/ ${bytes(s.mem.total)} · ${Math.round(memPct)}%`, { right: true })))
        .child(h_flex()
          .child(tileStat(t, tr('Download'), rate(this.rxRate), mbps(this.rxRate), { bottom: true }))
          .child(tileStat(t, tr('Upload'), rate(this.txRate), mbps(this.txRate), { right: true, bottom: true }))))

      body.push(card(t, '01', tr('CPU & memory'), null, v_flex().gap(10)
        .child(meter(t, 'sys-cpu', tr('CPU'), this.cpuPct ?? 0, `${s.cores} ${tr('cores')}`))
        .child(meter(t, 'sys-mem', tr('Memory'), memPct, `${bytes(memUsed)} / ${bytes(s.mem.total)}`))))

      body.push(card(t, '02', tr('Disks'), null, v_flex().gap(10)
        .children(s.disks.map((d, i) => meter(t, `sys-disk-${i}`, d.mount === '/mnt/c' ? 'C:  (Windows)' : `${d.mount}  (Linux)`, d.size ? (100 * d.used) / d.size : 0, `${bytes(d.free)} ${tr('free of')} ${bytes(d.size)}`)))
        .when(!s.disks.length, (el) => el.child(note(t, tr('No disk read.'))))))

      const sp = this.speed
      body.push(card(t, '03', tr('Internet speed'), h_flex().id('sys-speed').h(24).px(10).items_center().rounded(6).border_1().border_color(t.line2)
        .font_family(MONO).text_size(11).font_medium().cursor_pointer().text_color(this.testing ? t.dim : t.accent).hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => this.speedTest(cx))
        .child(this.testing ? tr('Testing…') : sp ? tr('Test again') : tr('Test speed')), v_flex().gap(10)
        .when(Boolean(sp), (el) => el.child(h_flex().rounded(8).border_1().border_color(t.border).overflow_hidden()
          .child(tileStat(t, tr('Ping'), Number.isFinite(sp.ping) ? `${Math.round(sp.ping)} ms` : '—', null, { bottom: true }))
          .child(tileStat(t, tr('Download'), mbps(sp.down), null, { bottom: true }))
          .child(tileStat(t, tr('Upload'), mbps(sp.up), null, { right: true, bottom: true }))))
        .when(Boolean(sp?.phase), (el) => el.child(note(t, sp.phase)))
        .when(Boolean(sp?.error), (el) => el.child(note(t, tr('Test failed: {error}', { error: sp.error }))))
        .child(note(t, tr('Downloads 25 MB and uploads 10 MB to speed.cloudflare.com. The Download/Upload tiles above show live traffic of this machine.')))))

      this.cleanup.render(t, cx).forEach((c, i) => body.push(card(t, String(4 + i).padStart(2, '0'), c.title, c.right, c.body)))
    }
    return v_flex().id('deck-system').size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(v_flex().id('sys-scroll').flex_1().min_h(0).p(12).gap(12).overflow_y_scrollbar().children(body))
  }
}
