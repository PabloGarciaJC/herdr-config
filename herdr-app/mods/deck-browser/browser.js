// Embedded browser tab (Scheme A): launches an isolated headless Chromium/Chrome on this machine
// or a remote SSH machine, tunnels CDP over `ssh -L` when remote, streams JPEG frames via
// `Page.startScreencast`, and forwards pointer, wheel, clipboard and keyboard input back via CDP.
import { div, image } from 'gpui-kit'
import { h_flex, v_flex, Input } from 'gpui-base'
import { Buffer } from 'buffer'
import * as fs from 'fs/promises'
import { WebSocket } from 'websocket'
import { exec, hc, appHome, settings, run, notify, spaces, panes, shared, setShared, window, checking } from 'herdr'
import { palette, MONO, icon, iconButton, machineTag, mono, emptyBox, Field, tr, lang } from './ui.js'
import { showMain, boardActive } from './nav.js'
import {
  DEFAULT_URL,
  normalizeUrl,
  parseLaunchOutput,
  parseTunnelOutput,
  parseSshTarget,
  buildLaunchScript,
  buildTunnelScript,
  buildSweepScript,
  buildDetachScript,
  stripHeadlessUa,
  cdpModifiers,
  mapViewportPoint,
  cdpKeyEvents,
  formatTabLabel,
  FrameSlots,
  InputGate,
} from './lib/browser.js'

// Tracks browser tabs by "space::tab name" so PaneHead and Tabs can show the globe icon and machine tag.
export const BROWSER_TABS = 'deck.browserTabs'
export const browserTabKey = (spaceId, tabName) => `${spaceId}::${tabName}`
// Each browser tab's running browser and SSH tunnel by tab id, so a dropped connection, a reloaded
// mod or a restarted app reattaches to the same browser instead of starting (and orphaning) one.
const BROWSER_SESSIONS = 'deck.browserSessions'

const MOUSE_BUTTON_MASK = { left: 1, right: 2, middle: 4 }
const SCREENCAP_QUALITY = 75
const MOVE_THROTTLE_MS = 32
const RESIZE_DEBOUNCE_MS = 180
// How long a frame loads in the hidden slot before it is shown (image() loads take ~50 ms).
const FRAME_SETTLE_MS = 80
// Waits before each automatic reconnect after the DevTools connection drops.
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000]

/** Opens a new browser tab (the deck-browser mod) in the active (or given) space, running on that space's machine. */
export function openBrowserTab({ space, machine, url = DEFAULT_URL } = {}) {
  showMain()
  const active = space ? spaces().find((s) => s.id === space) : spaces().find((s) => s.active)
  const on = machine !== undefined ? machine : (active?.machine ?? null)
  const tabs = active?.tabs ?? []
  const baseName = on ? `${tr('Browser')} · ${on}` : tr('Browser')
  let name = baseName
  let n = 2
  while (tabs.some((tb) => tb.name === name)) {
    name = `${baseName} ${n++}`
  }
  const id = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const known = shared(BROWSER_TABS) ?? {}
  if (active?.id) {
    setShared(BROWSER_TABS, Object.fromEntries([...Object.entries(known), [browserTabKey(active.id, name), { id, on: on ?? null }]].slice(-40)))
  }
  run('tab.new', {
    space: active?.id,
    name,
    mod: 'deck-browser',
    props: { id, on: on ?? null, url, space: active?.id ?? null, tabName: name },
  })
}

/**
 * A browser drawn inside another part (the file preview renders HTML this way):
 * props { id, on, url, embedded: true, shown }. No toolbar, no browser-tab
 * bookkeeping; `shown()` says whether the host is on screen, which pauses frames.
 */
export class BrowserTab {
  constructor(cx, p) {
    this.id = p?.id || `b-${Date.now().toString(36)}`
    this.embedded = Boolean(p?.embedded)
    this.shown = typeof p?.shown === 'function' ? p.shown : null
    // Names this tab's browser profile, tunnel log and launch processes (see buildSweepScript).
    this.tag = String(this.id).replace(/[^A-Za-z0-9_-]/g, '')
    this.on = p?.on ?? null
    this.initialUrl = normalizeUrl(p?.url || DEFAULT_URL)
    this.spaceId = p?.space ?? null
    this.tabName = p?.tabName ?? null

    this.status = 'starting' // starting | ready | error | closed
    this.stage = ''
    this.error = null
    this.closed = false

    const saved = shared(BROWSER_SESSIONS)?.[this.id]
    this.remotePid = saved?.pid ?? null
    this.remoteDir = saved?.dir ?? null
    this.tunnelPid = saved?.tunnelPid ?? null
    this.tunnelLog = saved?.tunnelLog ?? null
    this.tunnelPort = saved?.tunnelPort ?? null
    this.reconnects = 0
    this.localPort = null
    this.wsPath = null
    this.ws = null
    this.userAgent = ''

    this.nextRpcId = 1
    this.pending = new Map()
    this.targets = new Map() // targetId -> { targetId, title, url, sessionId }
    this.sessionToTarget = new Map()
    this.activeTargetId = null
    this.activeSessionId = null

    this.currentUrl = this.initialUrl
    this.currentTitle = ''
    this.loadingPage = false
    this.canGoBack = false
    this.canGoForward = false

    this.viewport = { width: 1280, height: 800 }
    this.measuredSize = null
    this.resizeSeq = 0
    this.lastMoveAt = 0
    // Wheel turns add up and pointer moves replace each other while one is in flight (see InputGate).
    const sendMouse = (params) => this.cdp('Input.dispatchMouseEvent', params, this.activeSessionId)
    this.wheelGate = new InputGate(sendMouse, (waiting, next) => ({
      ...next,
      deltaX: waiting.deltaX + next.deltaX,
      deltaY: waiting.deltaY + next.deltaY,
    }))
    this.moveGate = new InputGate(sendMouse)
    this.screencastOn = false
    this.frameSeq = 0
    // Frame names differ per copy: a reloaded copy must not reuse a path the image cache still holds.
    this.frameTag = Date.now().toString(36)
    this.frames = new FrameSlots()
    this.frameDir = `${appHome()}/data/deck/browser/${this.id}`

    this.urlFocused = false
    this.imeOpen = false
    this.viewportFocus = cx.focus_handle()

    this.urlField = new Field('Enter URL or search…')
    this.urlField.set_value(this.initialUrl)
    this.urlField.on('focus', () => { this.urlFocused = true })
    this.urlField.on('blur', () => { this.urlFocused = false })
    this.urlField.on('submit', (_e, cx) => {
      const target = normalizeUrl(this.urlField.value())
      this.urlField.set_value(target)
      this.urlField.state().blur()
      this.viewportFocus.focus()
      this.navigate(cx, target)
    })

    this.imeField = new Field('Type text (IME / Chinese) and press Enter…')
    this.imeField.on('submit', (_e, cx) => this.sendImeText(cx, false))

    if (checking()) return

    // Watch window visibility & active tab so screencast pauses when hidden.
    cx.timer.every(1000, (cx) => {
      if (this.closed || this.status !== 'ready') return
      if (!this.isVisible() && this.screencastOn) {
        this.pauseScreencast(cx)
      }
    })

    this.start(cx)
  }

  isVisible() {
    if (window()?.visible === false) return false
    if (this.shown) return this.shown()
    if (boardActive()) return false
    const sp = spaces().find((s) => s.active)
    if (this.spaceId && sp?.id !== this.spaceId) return false
    if (this.tabName && sp) {
      const activeTab = sp.tabs?.find((tb) => tb.active)
      if (activeTab && activeTab.name !== this.tabName) {
        // Allow user-renamed tabs as long as active tab hosts a browser pane (deck-browser, or
        // the deck mod for tabs opened before the browser became a mod of its own).
        const hostsBrowser = panes().some((p) => p.tab === activeTab.id && (p.mod === 'deck-browser' || p.mod === 'deck'))
        if (!hostsBrowser) return false
      }
    }
    return true
  }

  start(cx) {
    this.status = 'starting'
    this.error = null
    this.stage = this.on
      ? tr('Starting browser on {machine}…', { machine: this.on })
      : tr('Starting local browser…')
    cx.notify()

    cx.spawn(async (cx) => {
      try {
        // Let the call that opened this tab return first. A tab opened from the + menu is set up
        // inside the menu's click, and host calls made before that click returns never settle once
        // the menu closes, which left the tab at "Starting…" for good.
        await cx.sleep(0)
        await this.stopTunnel()
        await fs.mkdir(this.frameDir, { recursive: true })
        if (this.closed) return

        const blang = lang() === 'zh' ? 'zh-CN' : 'en-US'
        const wsize = `${this.viewport.width},${this.viewport.height}`
        const launch = await exec('sh', ['-c', buildLaunchScript(), `deck-launch:${this.tag}`, this.initialUrl, blang, wsize, String(this.remotePid ?? ''), this.remoteDir ?? '', this.tag], {
          on: this.on,
          timeout: 30000,
        })
        if (this.closed && launch.code !== 0) return
        if (launch.code !== 0) {
          throw new Error(launch.stderr.trim() || launch.stdout.trim() || tr('Could not start Chrome/Chromium'))
        }
        const info = parseLaunchOutput(launch.stdout)
        if (!info) {
          throw new Error(launch.stderr.trim() || tr('Unexpected browser launcher output'))
        }
        this.remotePid = info.pid
        this.remoteDir = info.dir
        this.wsPath = info.wsPath
        // Closed while it started: close() could not know this browser yet.
        if (this.closed) return await Promise.allSettled(this.cleanupProcesses())
        this.saveSession()

        if (this.on) {
          this.stage = tr('Opening SSH tunnel to {machine}…', { machine: this.on })
          cx.notify()
          const ml = await hc(['machine', 'ls', '--json'])
          if (this.closed) return
          if (ml.code !== 0) throw new Error(ml.stderr.trim() || tr('Could not read machine list'))
          const parsed = JSON.parse(ml.stdout || '[]')
          const list = Array.isArray(parsed) ? parsed : (parsed.machines ?? [])
          const entry = list.find((m) => m.name === this.on)
          if (!entry) throw new Error(tr('Machine {machine} was not found in hc', { machine: this.on }))
          const ssh = parseSshTarget(entry.target, Boolean(entry.via))
          if (!ssh.ok) throw new Error(ssh.error)

          const tun = await exec('sh', ['-c', buildTunnelScript(), `deck-tunnel:${this.tag}`, this.tag, String(info.port), ...ssh.sshArgs], {
            timeout: 30000,
          })
          if (this.closed && tun.code !== 0) return
          if (tun.code !== 0) {
            throw new Error(tun.stderr.trim() || tun.stdout.trim() || tr('SSH tunnel failed'))
          }
          const tinfo = parseTunnelOutput(tun.stdout)
          if (!tinfo) throw new Error(tr('Unexpected SSH tunnel output'))
          this.tunnelPid = tinfo.pid
          this.tunnelLog = tinfo.log
          this.tunnelPort = tinfo.port
          this.localPort = tinfo.port
          if (this.closed) return await Promise.allSettled(this.cleanupProcesses())
          this.saveSession()
        } else {
          this.localPort = info.port
        }

        this.stage = tr('Connecting to DevTools…')
        cx.notify()
        const wsUrl = `ws://127.0.0.1:${this.localPort}${this.wsPath}`
        this.ws = await WebSocket.connect(wsUrl)
        if (this.closed) {
          await this.ws.close().catch(() => {})
          this.ws = null
          return
        }

        this.startReader(cx)
        await this.initCdp(cx)
      } catch (e) {
        if (this.closed) return
        // The browser stays up (close() stops it): retrying reattaches to its pages and history.
        if (this.ws) {
          const ws = this.ws
          this.ws = null
          ws.close().catch(() => {})
        }
        await this.stopTunnel()
        if (this.reconnects > 0 && this.scheduleReconnect(cx)) return
        this.status = 'error'
        this.error = String(e?.message ?? e)
        cx.notify()
      }
    })
  }

  // The DevTools connection dropped (often the SSH path to a remote machine): reconnect to the
  // same browser after a growing wait. False once the waits are used up.
  scheduleReconnect(cx) {
    const delay = RECONNECT_DELAYS_MS[this.reconnects]
    if (delay === undefined) return false
    this.reconnects++
    this.status = 'starting'
    this.stage = tr('Reconnecting…')
    cx.notify()
    cx.spawn(async (cx) => {
      await cx.sleep(delay)
      if (!this.closed) this.start(cx)
    })
    return true
  }

  // Remembers this tab's browser and tunnel (see BROWSER_SESSIONS); forgets them once stopped.
  saveSession() {
    const all = { ...(shared(BROWSER_SESSIONS) ?? {}) }
    if (this.remotePid) {
      all[this.id] = { pid: this.remotePid, dir: this.remoteDir, tunnelPid: this.tunnelPid, tunnelLog: this.tunnelLog, tunnelPort: this.tunnelPort }
    } else {
      delete all[this.id]
    }
    setShared(BROWSER_SESSIONS, all)
  }

  // Stops this tab's SSH tunnel, only while that PID still forwards its port; the browser stays.
  stopTunnel() {
    if (!this.tunnelPid) return Promise.resolve()
    const args = [String(this.tunnelPid), this.tunnelLog || '', String(this.tunnelPort || '')]
    this.tunnelPid = null
    this.tunnelLog = null
    this.tunnelPort = null
    if (!this.closed) this.saveSession()
    return exec('sh', ['-c', 'ps -o command= -p "$1" 2>/dev/null | grep -qF -- "-L 127.0.0.1:$3:" && kill "$1" 2>/dev/null; [ -n "$2" ] && rm -f "$2" 2>/dev/null; true', 'deck-browser', ...args]).catch(() => {})
  }

  startReader(cx) {
    const ws = this.ws
    cx.spawn(async (cx) => {
      for (;;) {
        if (this.closed || this.ws !== ws) break
        let raw
        try {
          raw = await ws.read()
        } catch {
          break
        }
        if (raw === null || raw === undefined) break
        const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
        let msg
        try {
          msg = JSON.parse(text)
        } catch {
          continue
        }
        if (msg.id !== undefined) {
          const waiter = this.pending.get(msg.id)
          if (waiter) {
            this.pending.delete(msg.id)
            if (msg.error) waiter.reject(new Error(msg.error.message || 'CDP error'))
            else waiter.resolve(msg.result ?? {})
          }
        } else if (msg.method) {
          this.handleEvent(cx, msg.method, msg.params ?? {}, msg.sessionId ?? null)
        }
      }

      // Reject any pending RPCs if the socket closed unexpectedly.
      for (const [, waiter] of this.pending) waiter.reject(new Error('CDP disconnected'))
      this.pending.clear()
      if (!this.closed && this.ws === ws) {
        this.ws = null
        this.screencastOn = false
        if (!this.scheduleReconnect(cx)) {
          this.status = 'error'
          this.error = tr('Browser connection closed')
          cx.notify()
        }
      }
    })
  }

  cdp(method, params = {}, sessionId = null) {
    if (!this.ws || this.closed) return Promise.reject(new Error('Not connected'))
    const id = this.nextRpcId++
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.write(JSON.stringify(payload)).catch((err) => {
        this.pending.delete(id)
        reject(err)
      })
    })
  }

  fire(method, params = {}, sessionId = null) {
    if (!this.ws || this.closed) return
    const id = this.nextRpcId++
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params }
    this.ws.write(JSON.stringify(payload)).catch(() => {})
  }

  async initCdp(cx) {
    // A new connection, maybe to a browser already showing pages: earlier sessions are gone, and
    // the page shown before a reconnect is shown again.
    const previous = this.activeTargetId
    this.targets.clear()
    this.sessionToTarget.clear()
    this.activeSessionId = null
    this.screencastOn = false

    const ver = await this.cdp('Browser.getVersion').catch(() => ({}))
    this.userAgent = stripHeadlessUa(ver.userAgent || '')

    await this.cdp('Target.setDiscoverTargets', { discover: true })
    const { targetInfos = [] } = await this.cdp('Target.getTargets')
    let initial = null
    for (const info of targetInfos) {
      if (info.type !== 'page') continue
      this.targets.set(info.targetId, { targetId: info.targetId, title: info.title || '', url: info.url || '', sessionId: null })
      if (!initial || info.targetId === previous) initial = info
    }
    if (!initial) {
      const created = await this.cdp('Target.createTarget', { url: this.initialUrl })
      initial = { targetId: created.targetId, title: '', url: this.initialUrl }
      this.targets.set(initial.targetId, { targetId: initial.targetId, title: '', url: this.initialUrl, sessionId: null })
    }

    await this.activateTarget(cx, initial.targetId)
    this.status = 'ready'
    this.stage = ''
    this.reconnects = 0
    cx.notify()
  }

  async activateTarget(cx, targetId) {
    const entry = this.targets.get(targetId)
    if (!entry) return
    if (this.activeSessionId && this.activeTargetId !== targetId) {
      this.fire('Page.stopScreencast', {}, this.activeSessionId)
      this.screencastOn = false
    }
    let sid = entry.sessionId
    if (!sid) {
      const res = await this.cdp('Target.attachToTarget', { targetId, flatten: true })
      sid = res.sessionId
      entry.sessionId = sid
      this.sessionToTarget.set(sid, targetId)
      await this.cdp('Page.enable', {}, sid)
      if (this.userAgent) {
        await this.cdp('Emulation.setUserAgentOverride', { userAgent: this.userAgent }, sid).catch(() => {})
      }
    }
    this.activeTargetId = targetId
    this.activeSessionId = sid
    await this.cdp('Target.activateTarget', { targetId }).catch(() => {})
    await this.applyViewport(sid)
    if (entry.url && entry.url !== 'about:blank') {
      this.syncUrl(entry.url)
    }
    this.currentTitle = entry.title || ''
    await this.refreshHistory(sid)
    await this.startScreencast(sid)
    cx.notify()
  }

  async applyViewport(sid = this.activeSessionId) {
    if (!sid) return
    await this.cdp('Emulation.setDeviceMetricsOverride', {
      width: this.viewport.width,
      height: this.viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    }, sid).catch(() => {})
  }

  async startScreencast(sid = this.activeSessionId) {
    if (!sid || this.closed) return
    this.screencastOn = true
    await this.cdp('Page.startScreencast', {
      format: 'jpeg',
      quality: SCREENCAP_QUALITY,
      maxWidth: this.viewport.width,
      maxHeight: this.viewport.height,
      everyNthFrame: 1,
    }, sid).catch(() => {
      this.screencastOn = false
    })
  }

  pauseScreencast(cx) {
    if (!this.activeSessionId || !this.screencastOn) return
    this.screencastOn = false
    this.fire('Page.stopScreencast', {}, this.activeSessionId)
    cx.notify()
  }

  resumeScreencast(cx) {
    if (this.closed || this.status !== 'ready' || !this.activeSessionId || this.screencastOn) return
    this.screencastOn = true
    cx.spawn(async () => {
      await this.startScreencast(this.activeSessionId)
    })
  }

  async refreshHistory(sid = this.activeSessionId) {
    if (!sid) return
    try {
      const h = await this.cdp('Page.getNavigationHistory', {}, sid)
      const entries = h.entries ?? []
      const idx = h.currentIndex ?? 0
      this.canGoBack = idx > 0
      this.canGoForward = idx < entries.length - 1
      const cur = entries[idx]
      if (cur?.url) this.syncUrl(cur.url)
      if (cur?.title) this.currentTitle = cur.title
    } catch {
      // Ignore if target closed mid-call.
    }
  }

  syncUrl(url) {
    if (!url) return
    this.currentUrl = url
    if (!this.urlFocused) this.urlField.set_value(url)
  }

  handleEvent(cx, method, params, sessionId) {
    if (method === 'Page.screencastFrame' && sessionId === this.activeSessionId) {
      const frameSid = params.sessionId
      const data = params.data
      if (!data) {
        this.fire('Page.screencastFrameAck', { sessionId: frameSid }, sessionId)
        return
      }
      const seq = ++this.frameSeq
      const fileName = `f-${this.frameTag}-${seq}.jpg`
      const abs = `${this.frameDir}/${fileName}`
      const rel = `data/deck/browser/${this.id}/${fileName}`
      cx.spawn(async (cx) => {
        try {
          await fs.writeFile(abs, Buffer.from(data, 'base64'))
          if (!this.closed) {
            this.dropFrames(this.frames.offer(rel))
            this.loadFrame(cx)
          }
        } finally {
          // ACK after write provides natural backpressure so frames never pile up.
          this.fire('Page.screencastFrameAck', { sessionId: frameSid }, sessionId)
        }
      })
      return
    }

    if (method === 'Target.targetCreated') {
      const info = params.targetInfo
      if (info?.type === 'page') {
        const isNew = !this.targets.has(info.targetId)
        this.targets.set(info.targetId, { targetId: info.targetId, title: info.title || '', url: info.url || '', sessionId: null })
        // Auto-follow popup / target="_blank" pages opened from the active page.
        if (isNew && this.status === 'ready' && info.openerId) {
          cx.spawn(async (cx) => { await this.activateTarget(cx, info.targetId) })
        }
        cx.notify()
      }
      return
    }

    if (method === 'Target.targetInfoChanged') {
      const info = params.targetInfo
      if (info?.type === 'page') {
        const existing = this.targets.get(info.targetId)
        if (existing) {
          existing.title = info.title || existing.title
          existing.url = info.url || existing.url
          if (info.targetId === this.activeTargetId) {
            this.currentTitle = existing.title
            if (existing.url) this.syncUrl(existing.url)
          }
          cx.notify()
        }
      }
      return
    }

    if (method === 'Target.targetDestroyed') {
      const tid = params.targetId
      const removed = this.targets.get(tid)
      if (!removed) return
      this.targets.delete(tid)
      if (removed.sessionId) this.sessionToTarget.delete(removed.sessionId)
      if (tid === this.activeTargetId) {
        const next = [...this.targets.keys()][0]
        if (next) {
          cx.spawn(async (cx) => { await this.activateTarget(cx, next) })
        } else {
          this.activeTargetId = null
          this.activeSessionId = null
          this.screencastOn = false
        }
      }
      cx.notify()
      return
    }

    if (sessionId !== this.activeSessionId) return

    if (method === 'Page.frameStartedLoading') {
      this.loadingPage = true
      cx.notify()
    } else if (method === 'Page.frameStoppedLoading' || method === 'Page.loadEventFired') {
      this.loadingPage = false
      cx.spawn(async (cx) => {
        await this.refreshHistory(sessionId)
        cx.notify()
      })
    } else if (method === 'Page.frameNavigated' && !params.frame?.parentId) {
      if (params.frame?.url) this.syncUrl(params.frame.url)
      cx.spawn(async (cx) => {
        await this.refreshHistory(sessionId)
        cx.notify()
      })
    } else if (method === 'Page.navigatedWithinDocument') {
      if (params.url) this.syncUrl(params.url)
      cx.spawn(async (cx) => {
        await this.refreshHistory(sessionId)
        cx.notify()
      })
    }
  }

  // Loads the latest frame in the hidden slot, then shows it once it had time to load.
  loadFrame(cx) {
    const stale = this.frames.load()
    if (!stale) return
    this.dropFrames(stale)
    cx.notify()
    cx.spawn(async (cx) => {
      await cx.sleep(FRAME_SETTLE_MS)
      if (this.closed) return
      this.frames.settle()
      cx.notify()
      this.loadFrame(cx)
    })
  }

  dropFrames(rels) {
    for (const rel of rels) fs.unlink(`${appHome()}/${rel}`).catch(() => {})
  }

  navigate(cx, rawUrl) {
    if (!this.activeSessionId) return
    const url = normalizeUrl(rawUrl)
    this.syncUrl(url)
    this.loadingPage = true
    cx.notify()
    cx.spawn(async (cx) => {
      await this.cdp('Page.navigate', { url }, this.activeSessionId).catch(() => {})
      await this.refreshHistory(this.activeSessionId)
      cx.notify()
    })
  }

  goHistory(cx, delta) {
    if (!this.activeSessionId) return
    cx.spawn(async (cx) => {
      try {
        const h = await this.cdp('Page.getNavigationHistory', {}, this.activeSessionId)
        const target = h.entries?.[h.currentIndex + delta]
        if (target) {
          await this.cdp('Page.navigateToHistoryEntry', { entryId: target.id }, this.activeSessionId)
          await this.refreshHistory(this.activeSessionId)
          cx.notify()
        }
      } catch {
        // Ignore navigation race.
      }
    })
  }

  reloadOrStop(cx) {
    if (!this.activeSessionId) return
    if (this.loadingPage) {
      this.fire('Page.stopLoading', {}, this.activeSessionId)
      this.loadingPage = false
      cx.notify()
    } else {
      this.loadingPage = true
      this.fire('Page.reload', {}, this.activeSessionId)
      cx.notify()
    }
  }

  newPage(cx) {
    if (!this.ws || this.status !== 'ready') return
    cx.spawn(async (cx) => {
      try {
        const { targetId } = await this.cdp('Target.createTarget', { url: DEFAULT_URL })
        this.targets.set(targetId, { targetId, title: '', url: DEFAULT_URL, sessionId: null })
        await this.activateTarget(cx, targetId)
      } catch {
        // Ignore if closing.
      }
    })
  }

  closePage(cx, targetId) {
    if (!this.ws || this.targets.size <= 1) return
    cx.spawn(async () => {
      await this.cdp('Target.closeTarget', { targetId }).catch(() => {})
    })
  }

  sendImeText(cx, submitEnter) {
    const text = this.imeField.value()
    if (!this.activeSessionId) return
    cx.spawn(async (cx) => {
      if (text) {
        await this.cdp('Input.insertText', { text }, this.activeSessionId).catch(() => {})
        this.imeField.set_value('')
      }
      if (submitEnter) {
        for (const ev of cdpKeyEvents({ key: 'enter', modifiers: {} }, 'down')) {
          await this.cdp('Input.dispatchKeyEvent', ev, this.activeSessionId).catch(() => {})
        }
        for (const ev of cdpKeyEvents({ key: 'enter', modifiers: {} }, 'up')) {
          await this.cdp('Input.dispatchKeyEvent', ev, this.activeSessionId).catch(() => {})
        }
      }
      cx.notify()
    })
  }

  handleResize(size, cx) {
    const zoom = Number(settings()?.zoom) || 1
    const w = Math.max(320, Math.min(2560, Math.round(size.width / zoom)))
    const h = Math.max(240, Math.min(1600, Math.round(size.height / zoom)))
    if (Math.abs(w - this.viewport.width) < 4 && Math.abs(h - this.viewport.height) < 4) return
    this.measuredSize = { width: w, height: h }
    const seq = ++this.resizeSeq
    cx.spawn(async (cx) => {
      await cx.sleep(RESIZE_DEBOUNCE_MS)
      if (this.closed || seq !== this.resizeSeq || !this.measuredSize) return
      this.viewport = { ...this.measuredSize }
      if (this.status === 'ready' && this.activeSessionId) {
        await this.applyViewport(this.activeSessionId)
        if (this.screencastOn) {
          this.fire('Page.stopScreencast', {}, this.activeSessionId)
          await this.startScreencast(this.activeSessionId)
        }
      }
    })
  }

  dispatchMouse(type, e, button) {
    if (!this.activeSessionId || this.status !== 'ready') return
    const pt = mapViewportPoint(e, this.viewport)
    if (!pt) return
    const btn = button ?? e.button ?? e.pressed_button ?? 'none'
    const buttons = type === 'mouseReleased' ? 0 : (MOUSE_BUTTON_MASK[btn] ?? 0)
    const params = {
      type,
      x: pt.x,
      y: pt.y,
      button: MOUSE_BUTTON_MASK[btn] ? btn : 'none',
      buttons,
      modifiers: cdpModifiers(e.modifiers),
    }
    if (type === 'mouseMoved') {
      this.moveGate.push(params)
      return
    }
    params.clickCount = Math.max(1, e.click_count || 1)
    // A move still waiting would land after this press or release, with the buttons it had before.
    this.moveGate.drop()
    this.fire('Input.dispatchMouseEvent', params, this.activeSessionId)
  }

  handleMouseMove(e) {
    if (!this.activeSessionId || this.status !== 'ready') return
    const now = Date.now()
    if (!e.pressed_button && now - this.lastMoveAt < MOVE_THROTTLE_MS) return
    this.lastMoveAt = now
    this.dispatchMouse('mouseMoved', e, e.pressed_button ?? 'none')
  }

  handleWheel(e) {
    if (!this.activeSessionId || this.status !== 'ready') return
    const pt = mapViewportPoint(e, this.viewport)
    if (!pt) return
    const dx = -(e.delta?.x ?? 0)
    const dy = -(e.delta?.y ?? 0)
    if (dx === 0 && dy === 0) return
    this.wheelGate.push({
      type: 'mouseWheel',
      x: pt.x,
      y: pt.y,
      deltaX: dx,
      deltaY: dy,
      modifiers: cdpModifiers(e.modifiers),
    })
  }

  handleKeyDown(e, cx) {
    if (!this.activeSessionId || this.status !== 'ready') return
    const mod = Boolean(e.modifiers?.platform || e.modifiers?.control)
    const k = String(e.key ?? '').toLowerCase()

    if (mod && k === 'l') {
      this.urlField.focus()
      cx.notify()
      return
    }
    if (mod && k === 'r') {
      this.reloadOrStop(cx)
      return
    }
    if (mod && k === '[') {
      this.goHistory(cx, -1)
      return
    }
    if (mod && k === ']') {
      this.goHistory(cx, 1)
      return
    }
    if (mod && k === 'v') {
      const text = cx.read_from_clipboard()
      if (text) this.fire('Input.insertText', { text }, this.activeSessionId)
      return
    }
    if (mod && k === 'c') {
      cx.spawn(async (cx) => {
        try {
          const r = await this.cdp('Runtime.evaluate', { expression: 'String(window.getSelection() ?? "")', returnByValue: true }, this.activeSessionId)
          const text = r?.result?.value
          if (text) cx.write_to_clipboard(String(text))
        } catch {
          // Ignore selection read error.
        }
      })
      return
    }
    if (mod && k === 'a') {
      this.fire('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
        nativeVirtualKeyCode: 65,
        modifiers: cdpModifiers(e.modifiers),
        commands: ['selectAll'],
      }, this.activeSessionId)
      return
    }

    for (const ev of cdpKeyEvents(e, 'down')) {
      this.fire('Input.dispatchKeyEvent', ev, this.activeSessionId)
    }
  }

  handleKeyUp(e) {
    if (!this.activeSessionId || this.status !== 'ready') return
    for (const ev of cdpKeyEvents(e, 'up')) {
      this.fire('Input.dispatchKeyEvent', ev, this.activeSessionId)
    }
  }

  // Stops the tab's tunnel and browser for good (the tab closed) and forgets them. A detached sweep
  // on each machine involved stops them by this tab's name, also when a launch is still running
  // (its result never reaches a closed tab).
  cleanupProcesses() {
    const sweep = (on) => exec('sh', ['-c', buildDetachScript(), 'deck-detach', buildSweepScript(), 'deck-sweep', this.tag], { on }).catch(() => {})
    const ops = [this.stopTunnel(), sweep(this.on)]
    if (this.on) ops.push(sweep(null))
    this.remotePid = null
    this.remoteDir = null
    this.saveSession()
    return ops
  }

  async close() {
    this.closed = true
    this.status = 'closed'
    this.screencastOn = false
    this.urlField.release()
    this.imeField.release()
    this.viewportFocus.release()

    const ops = this.cleanupProcesses()
    if (this.ws) {
      const ws = this.ws
      this.ws = null
      ops.push(ws.close().catch(() => {}))
    }
    if (this.spaceId && this.tabName) {
      const known = shared(BROWSER_TABS)
      const key = browserTabKey(this.spaceId, this.tabName)
      if (known && key in known) {
        const next = { ...known }
        delete next[key]
        setShared(BROWSER_TABS, next)
      }
    }
    ops.push(exec('sh', ['-c', 'rm -rf "$1" 2>/dev/null || true', 'deck-browser', this.frameDir]).catch(() => {}))
    await Promise.allSettled(ops)
  }

  renderToolbar(t, cx) {
    const canOpenLocal = /^https?:\/\//i.test(this.currentUrl)
    return h_flex().h(38).flex_none().px(8).gap(6).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(iconButton(t, `br-back-${this.id}`, 'back', tr('Back'), (_e, cx) => this.goHistory(cx, -1), { size: 26, glyph: 14, on: false }).when(!this.canGoBack, (el) => el.opacity(0.35)))
      .child(iconButton(t, `br-fwd-${this.id}`, 'chevron', tr('Forward'), (_e, cx) => this.goHistory(cx, 1), { size: 26, glyph: 14, on: false }).when(!this.canGoForward, (el) => el.opacity(0.35)))
      .child(iconButton(t, `br-rel-${this.id}`, this.loadingPage ? 'x' : 'refresh', this.loadingPage ? tr('Stop') : tr('Reload'), (_e, cx) => this.reloadOrStop(cx), { size: 26, glyph: 14 }))
      .child(machineTag(t, this.on))
      .child(h_flex().flex_1().min_w(0).h(28).px(8).gap(6).items_center().rounded(6).border_1()
        .border_color(this.urlFocused ? t.accent : t.line2).bg(t.panel2)
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(icon('globe', 13).text_color(this.loadingPage ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).h_full().child(Input.new(this.urlField.state()).h_full().font_family(MONO).text_size(11.5).text_color(t.foreground))))
      .child(h_flex().id(`br-ime-btn-${this.id}`).h(24).px(7).flex_none().items_center().rounded(6).border_1()
        .border_color(this.imeOpen ? t.accent : t.line2)
        .bg(this.imeOpen ? t.accent : '#00000000')
        .text_color(this.imeOpen ? t.accent_foreground : t.muted)
        .font_family(MONO).text_size(10.5).font_medium().cursor_pointer()
        .tooltip(tr('Text / IME input bar (for Chinese / CJK)'))
        .when(!this.imeOpen, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          this.imeOpen = !this.imeOpen
          if (this.imeOpen) this.imeField.focus()
          else this.viewportFocus.focus()
          cx.notify()
        })
        .child('IME'))
      .child(iconButton(t, `br-newp-${this.id}`, 'plus', tr('New page'), (_e, cx) => this.newPage(cx), { size: 26, glyph: 13 }))
      .child(iconButton(t, `br-copy-${this.id}`, 'copy', tr('Copy URL'), (_e, cx) => {
        cx.write_to_clipboard(this.currentUrl)
        notify({ title: tr('Copied'), body: this.currentUrl, level: 'success', timeout: 1600 })
      }, { size: 26, glyph: 13 }))
      .when(canOpenLocal, (el) => el.child(iconButton(t, `br-ext-${this.id}`, 'open', tr('Open URL in local browser'), (_e, cx) => cx.open_url(this.currentUrl), { size: 26, glyph: 13 })))
  }

  renderSubTabs(t) {
    const pages = [...this.targets.values()]
    if (pages.length <= 1) return null
    return h_flex().h(28).flex_none().px(8).gap(4).items_center().bg(t.chrome).border_b(1).border_color(t.border).overflow_x_scroll()
      .children(pages.map((pg) => {
        const active = pg.targetId === this.activeTargetId
        return h_flex().id(`br-pg-${pg.targetId}`).h(22).px(8).gap(6).flex_none().items_center().rounded(5).border_1()
          .border_color(active ? t.accent : t.line2).bg(active ? t.surface : '#00000000')
          .text_color(active ? t.foreground : t.muted).font_family(MONO).text_size(11).cursor_pointer()
          .when(!active, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => cx.spawn(async (cx) => { await this.activateTarget(cx, pg.targetId) }))
          .child(div().max_w(160).truncate().child(formatTabLabel(pg.title, pg.url, tr('New page'))))
          .child(div().id(`br-pgx-${pg.targetId}`).text_color(t.dim).hover((s) => s.text_color(t.foreground))
            .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.closePage(cx, pg.targetId) })
            .child(icon('x', 10)))
      }))
  }

  renderImeBar(t) {
    if (!this.imeOpen) return null
    return h_flex().h(36).flex_none().px(8).gap(6).items_center().bg(t.subtle).border_b(1).border_color(t.border)
      .child(mono(t, 'IME', 10.5, t.accent))
      .child(div().flex_1().min_w(0).h(26).px(8).flex().items_center().rounded(5).border_1().border_color(t.line2).bg(t.surface)
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.imeField.state()).h_full().text_size(12).text_color(t.foreground)))
      .child(h_flex().id(`br-ime-send-${this.id}`).h(24).px(8).flex_none().items_center().rounded(5).border_1().border_color(t.line2)
        .font_family(MONO).text_size(10.5).text_color(t.fg2).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.sendImeText(cx, false))
        .child(tr('Insert')))
      .child(h_flex().id(`br-ime-go-${this.id}`).h(24).px(8).flex_none().items_center().rounded(5).bg(t.accent)
        .font_family(MONO).text_size(10.5).font_medium().text_color(t.accent_foreground).cursor_pointer()
        .on_click((_e, cx) => this.sendImeText(cx, true))
        .child(`${tr('Insert')} ↵`))
      .child(iconButton(t, `br-ime-x-${this.id}`, 'x', tr('Close'), (_e, cx) => {
        this.imeOpen = false
        this.viewportFocus.focus()
        cx.notify()
      }, { size: 22, glyph: 11 }))
  }

  renderBody(t) {
    if (this.status === 'error') {
      return div().size_full().flex().items_center().justify_center().p(24).bg(t.canvas)
        .child(v_flex().max_w(520).px(20).py(16).gap(10).items_center().rounded(10).border_1().border_color(t.line2).bg(t.surface)
          .child(h_flex().gap(8).items_center()
            .child(icon('globe', 16).text_color(t.warn))
            .child(div().text_size(14).font_medium().text_color(t.foreground).child(tr('Browser unavailable')))
            .child(machineTag(t, this.on)))
          .child(mono(t, this.error || tr('Unknown error'), 11.5, t.muted).text_center())
          .child(h_flex().id(`br-retry-${this.id}`).mt(4).h(28).px(14).items_center().rounded(6).bg(t.accent)
            .font_family(MONO).text_size(11.5).font_medium().text_color(t.accent_foreground).cursor_pointer()
            .on_click((_e, cx) => {
              this.reconnects = 0
              this.start(cx)
            })
            .child(tr('Retry'))))
    }

    if (this.status !== 'ready' || !this.frames.shown) {
      return emptyBox(t, this.stage || tr('Waiting for first frame…'), this.on
        ? tr('Remote browser environment on {machine}', { machine: this.on })
        : tr('Local headless Chrome via CDP'))
    }

    return div().id(`br-stage-${this.id}`).size_full().bg(t.canvas).overflow_hidden()
      .track_focus(this.viewportFocus)
      .on_mouse_down('left', (e) => {
        this.urlField.state().blur()
        this.imeField.state().blur()
        this.viewportFocus.focus()
        this.dispatchMouse('mousePressed', e, 'left')
      })
      .on_mouse_up('left', (e) => this.dispatchMouse('mouseReleased', e, 'left'))
      .on_mouse_down('right', (e) => {
        this.viewportFocus.focus()
        this.dispatchMouse('mousePressed', e, 'right')
      })
      .on_mouse_up('right', (e) => this.dispatchMouse('mouseReleased', e, 'right'))
      .on_mouse_down('middle', (e) => {
        this.viewportFocus.focus()
        this.dispatchMouse('mousePressed', e, 'middle')
      })
      .on_mouse_up('middle', (e) => this.dispatchMouse('mouseReleased', e, 'middle'))
      .on_mouse_down('back', (_e, cx) => this.goHistory(cx, -1))
      .on_mouse_down('forward', (_e, cx) => this.goHistory(cx, 1))
      .on_mouse_move((e) => this.handleMouseMove(e))
      .on_scroll_wheel((e) => this.handleWheel(e))
      .on_key_down((e, cx) => this.handleKeyDown(e, cx))
      .on_key_up((e) => this.handleKeyUp(e))
      // Both slots stay mounted in place so the hidden one loads while the shown one stays painted.
      .relative()
      .children(this.frames.paths.map((p, i) => (p
        ? image(p).absolute().inset_0().size_full().opacity(i === this.frames.front ? 1 : 0)
        : div())))
  }

  render(cx) {
    if (!this.embedded) {
      this.urlField.sync(cx)
      this.imeField.sync(cx)
    }
    if (!checking() && this.status === 'ready' && !this.screencastOn && this.isVisible()) {
      this.resumeScreencast(cx)
    }
    const t = palette()
    const page = div().id(`br-viewport-${this.id}`).flex_1().min_h(0).relative().overflow_hidden()
      .on_size_change((size, cx) => this.handleResize(size, cx))
      .child(this.renderBody(t, cx))
    if (this.embedded) return v_flex().id(`deck-browser-${this.id}`).size_full().min_h(0).bg(t.surface).child(page)
    const subTabs = this.renderSubTabs(t)
    const imeBar = this.renderImeBar(t)
    return v_flex().id(`deck-browser-${this.id}`).size_full().min_h(0).bg(t.surface)
      .child(this.renderToolbar(t, cx))
      .when(Boolean(subTabs), (el) => el.child(subTabs))
      .when(Boolean(imeBar), (el) => el.child(imeBar))
      .child(page)
  }
}
