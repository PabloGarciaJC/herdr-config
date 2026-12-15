// The Agent page: the agent in the focused tab (or a helper of it picked in the list): what it is,
// its tokens and cost, its context window, continuing it in another agent, its helpers, and the
// limits of the login it runs under.
import { div, PathBuilder, Background } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { spaces, focused, shared, checking, window as win } from 'herdr'
import { palette, MONO, label, mono, dot, pill, tile, programForAgent, machineTag, machineColor, note, emptyBox, statusLabel, tr } from './ui.js'
import {
  agentList, usageOf, usageEntry, contextOf, claudeLogin, claudeConfigResolved, claudeConfigOf, claudeSetupState, enableClaudeStatusLine,
  antigravityLogin, antigravityHeartbeat, antigravitySetupState, enableAntigravityStatusLine, accounts, pump, rev,
} from './data.js'
import { pickAgent } from './nav.js'
import { remote, remoteAuth, disconnectRemote, chatRemote, disconnectedHere, reconnectRemote } from './remote.js'
import { spaceMark } from './tabs.js'
import { ContinueCard, handoffOf } from './continue.js'
import { ConversationsCard } from './conversations.js'
import { ago, duration, kfmt, num, basename } from './lib/format.js'
import { sessionIdFromPath } from './lib/usage.js'

const AUTO_COMPACT = 0.8
// Last statusLine heartbeat seen for each session: the file is shared by every Claude session,
// so when another one wrote it last, keep showing this session's latest real figures.
const lastHeartbeat = new Map()
const SEG = { base: '#338ced', conversation: '#00a888' }
const layer = (path, fill) => window.paint_path(path, fill).absolute().top(0).left(0).size_full()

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

function kv(t, k, v) {
  return h_flex().gap(10).items_center().font_family(MONO).text_size(11.5)
    .child(div().w(76).flex_none().text_color(t.dim).child(k))
    .child(div().flex_1().min_w(0).text_color(t.fg2).child(v))
}

/**
 * The agent the page shows: the focused tab's (its focused pane's, else its first), or a helper of
 * it picked in the agents list. Null when the tab runs no agent: a shell, a file.
 */
export function shownAgent() {
  const f = focused()
  if (!f?.tab) return null
  const list = agentList()
  const inTab = list.filter((a) => a.tab === f.tab && !a.helper)
  const main = inTab.find((a) => a.focused || (f.pane && a.pane === f.pane)) ?? inTab[0]
  if (!main) return null
  const picked = list.find((a) => a.address === shared('deck.agent'))
  if (picked?.helper) {
    const byAddress = new Map(list.map((a) => [a.address, a]))
    for (let p = picked, i = 0; p && i < 8; p = byAddress.get(p.parent), i++) if (p.parent === main.address) return picked
  }
  return main
}

export class Agent {
  /** This tab's ssh terminal was disconnected from Deck: connect it again. */
  reconnectCard(t, host) {
    return v_flex().flex_none().rounded(10).border_1().border_color(t.border).bg(t.panel2).overflow_hidden().p(14).gap(12)
      .child(div().font_family(MONO).text_size(12).text_color(t.warn).child(`ssh ${host}`))
      .child(div().font_family(MONO).text_size(11).text_color(t.muted).child(tr('Disconnected from Deck. Connect to see this server in Agent, Files, Git and DB again.')))
      .child(h_flex().child(h_flex().id('a-ssh-reconnect').h(28).px(14).flex_none().items_center().rounded(6).border_1()
        .border_color(t.accent).font_family(MONO).text_size(11.5).text_color(t.accent).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { reconnectRemote(); cx.notify() }).child(tr('Connect {host}', { host }))))
  }

  /** An ssh terminal's server: let Claude work there over ssh, or take that back. */
  serverCard(t, rm) {
    const auth = remoteAuth()
    const on = auth?.host === rm.host
    const btn = (id, text, onClick, color) => h_flex().id(id).h(28).px(14).flex_none().items_center().rounded(6).border_1()
      .border_color(color).font_family(MONO).text_size(11.5).text_color(color)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).child(text)
    const act = (fn) => (cx) => { fn().catch(() => {}).finally(() => cx.notify()) }
    return v_flex().flex_none().rounded(10).border_1().border_color(t.border).bg(t.panel2).overflow_hidden().p(14).gap(12)
      .child(h_flex().gap(8).items_center()
        .child(div().font_family(MONO).text_size(12).text_color(t.warn).child(`ssh ${rm.host}`))
        .child(div().font_family(MONO).text_size(11).text_color(on ? t.accent : t.dim).child(on ? tr('Claude authorized') : tr('Claude not authorized'))))
      .when(Boolean(rm.cwd), (el) => el.child(div().font_family(MONO).text_size(11).text_color(t.muted).child(rm.cwd)))
      .child(div().font_family(MONO).text_size(11).line_height('16px').text_color(t.muted).child(on
        ? tr('Claude sessions on this computer may run commands on {host} over ssh with your key. They ask before any change there. Disconnect, or the end of this ssh, takes it back.', { host: rm.host })
        : tr('Chat with Claude lets the Claude sessions on this computer work on {host} over ssh, with your key. They ask before any change there.', { host: rm.host })))
      .child(h_flex().gap(8)
        .child(btn('a-ssh-chat', tr('Chat with Claude'), act(chatRemote), t.accent))
        .child(btn('a-ssh-disconnect', tr('Disconnect'), (cx) => { disconnectRemote(); cx.notify() }, t.muted)))
  }

  constructor(cx) {
    this.hover = null
    this.seen = rev()
    this.handoff = new ContinueCard()
    this.convs = new ConversationsCard()
    if (checking()) return
    cx.timer.every(2500, (cx) => {
      if (win()?.visible === false) return
      pump(cx, shownAgent()?.address ?? null)
      if (rev() !== this.seen) { this.seen = rev(); cx.notify() }
    })
    cx.timer.every(15_000, (cx) => { if (win()?.visible !== false) cx.notify() })
  }

  close() {
    this.handoff.close()
  }

  hero(t, a, s, now) {
    const entry = usageEntry(a)
    const space = spaces().find((x) => x.id === a.space)
    const parent = a.parent ? agentList().find((x) => x.address === a.parent) : null
    const login = a.kind === 'claude' ? claudeLogin(a) : null
    const agHb = a.kind === 'antigravity' ? antigravityHeartbeat(a) : null
    const acc = accounts().find((x) => x.agents.some((y) => y.address === a.address))
    const link = handoffOf(a.address)
    const sid = sessionIdFromPath(entry?.file)
    const liveHb = login?.heartbeat
    if (liveHb?.sessionId && liveHb.sessionId === sid) lastHeartbeat.set(sid, liveHb)
    const hbSelf = sid ? lastHeartbeat.get(sid) ?? null : null
    const cost = a.kind === 'antigravity'
      ? (agHb?.cost ?? null)
      : (hbSelf?.cost ?? s?.cost ?? null) // Claude Code's own figure first
    // Model's context window as Claude Code reports it (statusLine), only when it is about this session's model.
    const hbm = hbSelf ?? login?.heartbeat
    const modelWindow = hbm?.contextWindow && s?.model && hbm.model === s.model ? hbm.contextWindow : null
    // What the conversation takes of the model's whole window right now (same «Used» as the context card).
    const ctxNow = a.kind === 'claude' ? contextOf(a) : null
    const total = s ? s.tokens.input + s.tokens.output : 0
    const cacheHit = s ? s.tokens.cacheRead / Math.max(1, s.tokens.cacheRead + s.tokens.input + s.tokens.cacheWrite) : 0
    const since = a.since ?? now
    const prog = programForAgent(a)
    const jump = (id, address, text) => div().id(id).text_color(t.accent).cursor_pointer().truncate()
      .on_click(() => { const x = agentList().find((y) => y.address === address); if (x) pickAgent(x) }).child(text)
    return v_flex().flex_none().rounded(10).border_1().border_color(t.border).bg(t.panel2).overflow_hidden()
      .child(v_flex().p(14).gap(10)
        .child(h_flex().gap(8).items_center()
          .child(tile(t, prog, 22))
          .child(div().text_color(t.muted).child(prog?.name ?? a.kind ?? tr('Agent')))
          .child(div().flex_1())
          .child(pill(t, a.status, `${statusLabel(a.status)} · ${a.status === 'working' ? duration(now - since) : ago(since, now)}`)))
        .child(div().text_size(16).font_medium().text_color(t.foreground).child(entry?.name || agHb?.title || a.title || a.tab_name || a.address))
        .child(v_flex().gap(4)
          .when(Boolean(space), (el) => el.child(kv(t, tr('space'), h_flex().gap(6).items_center().child(spaceMark(space, 12)).child(div().truncate().child([space.name, a.branch].filter(Boolean).join(' · '))))))
          .child(kv(t, tr('folder'), div().truncate().child(a.cwd ?? '—')))
          .when(Boolean(s), (el) => el.child(kv(t, tr('session'), div().child(`${s.firstAt ? duration(now - s.firstAt) : '—'} · ${tr('{n} requests', { n: s.requests })}`))))
          .when(Boolean(s), (el) => el.child(kv(t, tr('model'), div().child(s.model || agHb?.modelDisplay || '—'))))
          .when(Boolean(entry?.fresh), (el) => el.child(kv(t, tr('session'), div().child(tr('new: no messages yet')))))
          .when(Boolean(link?.from), (el) => el.child(kv(t, tr('from'), jump('ag-from', link.from, `${link.from} · ${link.fromName ?? ''}`))))
          .when(Boolean(parent), (el) => el.child(kv(t, tr('helper of'), jump('ag-parent', parent.address, `${parent.address} · ${parent.title}`))))))
      .when(Boolean(s), (el) => el.child(v_flex().border_t(1).border_color(t.border)
        .child(h_flex()
          .child(tileStat(t, modelWindow ? tr('Model window') : tr('Tokens'), modelWindow && ctxNow
            ? `${ctxNow.used >= 1e3 ? `${(ctxNow.used / 1e3).toFixed(1)}k` : ctxNow.used} / ${modelWindow % 1e6 === 0 ? `${modelWindow / 1e6}M` : kfmt(modelWindow)} · ${Math.round((ctxNow.used / modelWindow) * 100)}%`
            : kfmt(total), null, { bottom: true }))
          .child(tileStat(t, tr('Cost'), cost !== null ? `$${cost.toFixed(2)}` : '—', null, { right: true, bottom: true })))
        // Agents on this computer vs on remote machines (ssh).
        .child(h_flex().border_t(1).border_color(t.border)
          .child(tileStat(t, tr('Local agents'), String(agentList().filter((x) => !x.machine).length), null, { bottom: true }))
          .child(tileStat(t, tr('Remote agents'), String(agentList().filter((x) => x.machine).length), null, { right: true, bottom: true })))))
  }

  contextCard(t, n, a, s) {
    const ctx = contextOf(a)
    if (!ctx) return null
    const ckfmt = (n) => (n >= 1e3 && n < 1e6 ? `${(n / 1e3).toFixed(1)}k` : kfmt(n))
        const pct = ctx.used / ctx.window
    const compactAt = ctx.compactAt ?? ctx.window * AUTO_COMPACT
    // Claude Code keeps a reserve (33k, shown by /context as «Autocompact buffer») so it can compact: it compacts before the window's end.
    const buffer = ctx.compactAt ? Math.min(33_000, compactAt) : 0
    const compactPct = Math.min(1, Math.max(0, (compactAt - buffer) / ctx.window))
    const base = Math.min(ctx.base, ctx.used)
    // Claude Code only hands Deck the total in context (no per-category split), so one segment: what is used.
    const parts = [
      { key: 'used', label: tr('Used'), tokens: ctx.used, color: SEG.base, tip: tr('everything in the context now') },
    ].filter((p) => p.tokens > 0)
    const left = Math.max(0, compactAt - buffer - ctx.used)
    const free = Math.max(0, ctx.window - buffer - ctx.used)
    const denom = Math.max(ctx.window, ctx.used)
    const legend = (sw, name, tokens, p, on) => h_flex().gap(8).items_center().font_family(MONO).text_size(11.5)
      .child(sw).child(div().flex_1().text_color(on ? t.foreground : t.muted).child(name))
      .child(div().text_color(t.fg2).child(tokens % 1000 === 0 ? kfmt(tokens) : ckfmt(tokens))) /* «33k» buffer like /context */.child(div().w(42).text_right().text_color(t.dim).child(`${Math.round(p * 100)}%`))
    return card(t, n, tr('Context window'), mono(t, s?.model || '', 11), v_flex()
      .child(h_flex().items_end()
        .child(h_flex().items_end().gap(4).child(div().text_size(28).font_medium().text_color(t.foreground).child(ckfmt(ctx.used)))
          .child(div().pb(4).text_size(14).text_color(t.dim).child(`/ ${kfmt(ctx.window)}`)))
        .child(div().flex_1())
        .child(div().font_family(MONO).text_size(18).text_color(t.foreground).child(`${Math.round(pct * 100)}%`)))
      .child(div().relative().mt(24).mb(12)
        .child(h_flex().h(12).gap(2).rounded(4).overflow_hidden()
          .children(parts.map((p, i) => div().id(`ctx-${p.key}`).h_full().w(`${(p.tokens / denom) * 100}%`).bg(p.color)
            .when(i === 0, (el) => el.rounded_l(4))
            .when(free <= 0 && i === parts.length - 1, (el) => el.rounded_r(4))
            .opacity(this.hover && this.hover !== p.key ? 0.35 : 1)
            .tooltip(tr('{label}: {n} tokens ({tip})', { label: p.label, n: num(p.tokens), tip: p.tip }))
            .on_hover((over, cx) => { this.hover = over ? p.key : null; cx.notify() })))
          .when(free > 0, (el) => el.child(div().flex_1().h_full().relative().rounded_r(4).when(!parts.length, (d) => d.rounded_l(4)).bg(t.surface)
            .child(div().absolute().top(1).bottom(1).right(2).left(parts.length ? 0 : 2)
              .child(layer(PathBuilder.fill().move_to('0%', '0%').line_to('100%', '0%').line_to('100%', '100%').line_to('0%', '100%').close().build(), Background.pattern_slash(t.line2, 1.5, 6)))))))
        .child(div().absolute().top(-4).bottom(-4).w(1).left(`${compactPct * 100}%`).bg(t.fg2))
        .child(div().absolute().top(-18).left(`${Math.min(82, Math.max(0, compactPct * 100 - 9))}%`).font_family(MONO).text_size(10).text_color(t.muted).child(tr('auto-compact'))))
      .child(v_flex().gap(6)
        .children(parts.map((p) => legend(div().size(8).rounded(2).bg(p.color), p.label, p.tokens, p.tokens / ctx.window, this.hover === p.key)))
        .child(legend(div().size(8).rounded(2).bg(t.line2), tr('Free space'), free, free / ctx.window, false))
        .when(buffer > 0, (el) => el.child(legend(div().size(8).rounded(2).bg(t.line2).opacity(0.5), tr('Autocompact buffer'), buffer, buffer / ctx.window, false)))))
  }

  helpersCard(t, n, kids) {
    return card(t, n, tr('Helpers'), null, v_flex().gap(2)
      .children(kids.map((h) => {
        const ctx = contextOf(h)
        return h_flex().id(`helper-${h.address}`).h(24).px(6).gap(8).items_center().rounded(5).cursor_pointer().hover((st) => st.bg(t.hover))
          .on_click(() => pickAgent(h))
          .child(dot(t, h.status, 7))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.fg2).child(h.title))
          .child(mono(t, `${h.address}${ctx ? ` · ${kfmt(ctx.used)}` : ''}`, 11))
      })))
  }

  windowMeter(t, acc, w, now) {
    const parts = acc.split.filter((p) => p.share > 0)
    // Past its reset the reported use is gone; the next report gives the new figure.
    const reset = w.resetsAt > 0 && w.resetsAt <= now
    const pct = reset ? 0 : w.pct
    const LABELS = {
      Weekly: tr('Weekly'),
      '5h session': tr('5h session'),
      'Gemini · 5h': tr('Gemini · 5h'),
      'Gemini · Weekly': tr('Gemini · Weekly'),
      'Claude & GPT · 5h': tr('Claude & GPT · 5h'),
      'Claude & GPT · Weekly': tr('Claude & GPT · Weekly'),
    }
    const name = LABELS[w.label] ?? (/week/i.test(w.label) ? tr('Weekly') : /5h|session/i.test(w.label) ? tr('5h session') : w.label)
    return v_flex().gap(4)
      .child(h_flex().font_family(MONO).text_size(11)
        .child(div().flex_1().text_color(t.muted).child(name))
        .child(div().text_color(t.fg2).font_medium().child(`${pct}%`))
        .child(div().ml(4).text_color(t.dim).child(reset ? `· ${tr('reset, updates on the next request')}` : w.resetsAt > now ? `· ${tr('resets {time}', { time: duration(w.resetsAt - now) })}` : '')))
      .child(h_flex().id(`mbar-${acc.id}-${w.label}`).h(6).gap(2).rounded(3).bg(t.line2).overflow_hidden()
        .tooltip(`${parts.map((p) => `${p.machine ?? tr('local')} ≈${Math.round(p.share * pct)}%`).join(' · ')} ${tr('(split estimated from session logs)')}`)
        .children(parts.map((p, i) => div().h_full().w(`${p.share * Math.min(100, Math.max(0, pct))}%`)
          .when(i === 0, (el) => el.rounded_l(3))
          .when(i === parts.length - 1, (el) => el.rounded_r(3))
          .bg(acc.machines.length > 1 ? machineColor(p.machine) : pct >= 90 ? t.blocked : pct >= 80 ? t.warn : t.accent))))
      .when(pct >= 80, (el) => el.child(mono(t, `▲ ${tr('near the limit')}`, 10.5, t.warn)))
  }

  statusLineEmptyLimits(t, { id, machine, installed, setup, pendingText, enableText, onEnable }) {
    if (installed) return note(t, pendingText)
    const busy = Boolean(setup?.inflight)
    const btnText = busy
      ? tr('Enabling…')
      : machine
        ? tr('Enable on {machine}', { machine })
        : tr('Enable on this computer')
    return v_flex().gap(8)
      .child(note(t, enableText))
      .child(h_flex()
        .child(h_flex().id(id).h(26).px(10).items_center().rounded(6).border_1()
          .font_family(MONO).text_size(11).font_medium()
          .border_color(t.line2).bg(t.surface).text_color(t.fg2)
          .when(busy, (el) => el.opacity(0.5))
          .when(!busy, (el) => el.cursor_pointer().hover((st) => st.border_color(t.accent).bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => onEnable(cx)))
          .child(btnText)))
      .when(Boolean(setup?.error), (el) => el.child(mono(t, setup.error, 10.5, t.del)))
  }

  claudeEmptyLimits(t, a) {
    if (!claudeConfigResolved(a)) return note(t, tr('Checking Claude configuration…'))
    const cfg = claudeConfigOf(a)
    return this.statusLineEmptyLimits(t, {
      id: `claude-sl-enable-${a.machine ?? 'local'}`,
      machine: a.machine,
      installed: Boolean(claudeLogin(a)?.statusLineInstalled),
      setup: claudeSetupState(a.machine, cfg),
      pendingText: tr('Limits appear after the next Claude Code reply.'),
      enableText: tr('Enable Deck’s status line hook to read Claude Code limits (keeps any existing status line).'),
      onEnable: (cx) => enableClaudeStatusLine(cx, a.machine, cfg),
    })
  }

  antigravityEmptyLimits(t, a) {
    return this.statusLineEmptyLimits(t, {
      id: `agy-sl-enable-${a.machine ?? 'local'}`,
      machine: a.machine,
      installed: Boolean(antigravityLogin(a)?.statusLineInstalled),
      setup: antigravitySetupState(a.machine),
      pendingText: tr('Limits appear after the next Antigravity reply.'),
      enableText: tr('Enable Deck’s status line hook to read Antigravity limits in real time (keeps the default or existing status line).'),
      onEnable: (cx) => enableAntigravityStatusLine(cx, a.machine),
    })
  }

  /** The limits of the login this agent runs under: the login's, so they count its other agents too. */
  accountCard(t, n, a, now) {
    const acc = accounts().find((x) => x.agents.some((y) => y.address === a.address))
    if (!acc) return null
    const multi = acc.machines.length > 1
    const agentsText = acc.agents.length === 1 ? tr('{n} agent', { n: 1 }) : tr('{n} agents', { n: acc.agents.length })
    return card(t, n, tr('Account & limits'), mono(t, tr('per login, all machines'), 11), v_flex().gap(10)
      .child(h_flex().gap(8).items_center()
        .child(tile(t, acc.program, 16))
        .child(div().font_medium().child(acc.provider))
        .when(Boolean(acc.plan), (el) => el.child(pill(t, null, acc.plan, 18)))
        .child(div().flex_1())
        .children(acc.machines.map((m) => machineTag(t, m))))
      .child(mono(t, [acc.identity, agentsText, multi ? tr('same login on {n} machines, counted once', { n: acc.machines.length }) : null].filter(Boolean).join(' · '), 11))
      .when(acc.kind === 'subscription' && acc.windows.length > 0, (el) => el.children(acc.windows.map((w) => this.windowMeter(t, acc, w, now))))
      .when(acc.kind === 'subscription' && !acc.windows.length, (el) => el.child(
        a.kind === 'codex'
          ? note(t, tr('Limits appear after the next Codex request on this login.'))
          : a.kind === 'antigravity'
            ? this.antigravityEmptyLimits(t, a)
            : this.claudeEmptyLimits(t, a),
      ))
      .when(multi && acc.windows.length > 0, (el) => el.child(h_flex().gap(12).font_family(MONO).text_size(10.5).text_color(t.muted)
        .children(acc.machines.map((m) => h_flex().gap(5).items_center().child(div().size(6).rounded(2).bg(machineColor(m))).child(m ?? tr('local'))))))
      .when(acc.kind === 'api', (el) => el
        .child(h_flex().rounded(8).border_1().border_color(t.border).overflow_hidden()
          .child(tileStat(t, tr('Input'), kfmt(acc.tokens.input + acc.tokens.cacheWrite), tr('uncached'), { bottom: true }))
          .child(tileStat(t, tr('Cached'), kfmt(acc.tokens.cacheRead), tr('cache reads'), { bottom: true }))
          .child(tileStat(t, tr('Output'), kfmt(acc.tokens.output), tr('live sessions'), { right: true, bottom: true })))
        .child(note(t, tr('Pay as you go: no 5h or weekly window. Totals cover these agents’ current sessions.'))))
      .when(acc.kind === 'unknown', (el) => el.child(note(t, tr('Login not read yet.')))))
  }

  page(t, a, now, cx) {
    const s = usageOf(a)
    const entry = usageEntry(a)
    const kids = agentList().filter((x) => x.parent === a.address)
    // Cards number in the order shown: account & limits first, then the context (or usage) card.
    let n = 0
    const next = () => String(++n).padStart(2, '0')
    const blocks = [this.hero(t, a, s, now)]
    blocks.push(this.accountCard(t, next(), a, now))
    const first = next()
    const ctxCard = this.contextCard(t, first, a, s)
    if (ctxCard) blocks.push(ctxCard)
    else if (!a.kind) blocks.push(card(t, first, tr('Usage'), null, note(t, tr('{program} keeps no log Deck reads (Claude Code, Codex and Antigravity do).', { program: a.program?.name ?? tr('This agent') }))))
    else blocks.push(card(t, first, tr('Usage'), null, note(t, entry?.error ? tr("Can't read its log: {error}", { error: entry.error }) : entry ? tr('No session log found for this folder.') : tr('Reading the session log…'))))
    if (!a.helper) {
      const c = this.handoff.render(t, next(), a, cx)
      blocks.push(card(t, c.n, c.title, null, c.body))
      const cv = this.convs.render(t, String(n + 1).padStart(2, '0'), a, entry, now, cx)
      if (cv) blocks.push(card(t, next(), cv.title, cv.right, cv.body))
    }
    if (kids.length) blocks.push(this.helpersCard(t, next(), kids))
    return blocks.filter(Boolean)
  }

  render(cx) {
    const t = palette()
    const now = Date.now()
    const a = shownAgent()
    const rm = remote()
    const back = rm ? null : disconnectedHere()
    const body = back && !a ? [this.reconnectCard(t, back)] : a ? (rm ? [...this.page(t, a, now, cx), this.serverCard(t, rm)] : this.page(t, a, now, cx)) : rm ? [this.serverCard(t, rm)] : [emptyBox(t, tr('No agent in this tab'), tr('Switch to an agent’s tab to see its context, limits and cost'))]
    return v_flex().id('deck-agent').size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .child(v_flex().id('ag-scroll').flex_1().min_h(0).p(12).gap(12).overflow_y_scrollbar().children(body))
  }
}
