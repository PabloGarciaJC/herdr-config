// Agent usage from the agents' own session logs, summarized by awk on the machine
// that holds them (so remote logs never travel whole) and parsed here.

/**
 * Claude Code transcript (one JSON object per line) → tab-separated records:
 *   A ts model usage   one per assistant message (repeated lines of a message count once)
 *   T name file_path   one per tool call
 *   U ts text          one per typed prompt (string content, not tool results)
 *   $ usd              totalCostUSD from each cost-state record
 */
export const CLAUDE_AWK = String.raw`{
  line = $0
  if (index(line, "\"isMeta\":true")) next
  if (index(line, "\"type\":\"assistant\",\"uuid\":\"")) {
    id = ""
    if (match(line, /"id":"msg_[A-Za-z0-9_]+"/)) id = substr(line, RSTART + 6, RLENGTH - 7)
    else {
      # Behind a gateway the message id is a UUID, written after the content: the last id that isn't a tool call's.
      s = line
      while (match(s, /"id":"[^"]*"/)) {
        v = substr(s, RSTART + 6, RLENGTH - 7)
        if (v !~ /^(srv)?toolu_/) id = v
        s = substr(s, RSTART + RLENGTH)
      }
    }
    ts = ""
    if (match(line, /"type":"assistant","uuid":"[^"]*","timestamp":"[^"]*"/)) {
      s = substr(line, RSTART, RLENGTH)
      if (match(s, /"timestamp":"[^"]*"/)) ts = substr(s, RSTART + 13, RLENGTH - 14)
    }
    m = ""
    if (match(line, /"model":"[^"]*"/)) m = substr(line, RSTART + 9, RLENGTH - 10)
    if (id != "" && !(id in seen) && match(line, /"usage":\{[^}]*\}/)) {
      seen[id] = 1
      print "A\t" ts "\t" m "\t" substr(line, RSTART + 8, RLENGTH - 8)
    }
    # One tool call per "type":"tool_use", read up to the next one. Its name comes right
    # after its id, or (behind a gateway, which writes the input first) right before it.
    s = line
    while ((i = index(s, "\"type\":\"tool_use\"")) > 0) {
      s = substr(s, i + 17)
      j = index(s, "\"type\":\"tool_use\"")
      seg = j ? substr(s, 1, j - 1) : s
      name = ""
      if (match(seg, /^,"id":"[^"]*","name":"[^"]*"/)) {
        t = substr(seg, RSTART, RLENGTH)
        if (match(t, /"name":"[^"]*"/)) name = substr(t, RSTART + 8, RLENGTH - 9)
      } else if (match(seg, /"name":"[^"]*","id":"(srv)?toolu_/)) {
        name = substr(seg, RSTART + 8)
        name = substr(name, 1, index(name, "\"") - 1)
      }
      fp = ""
      if (match(seg, /"file_path":"[^"]*"/)) fp = substr(seg, RSTART + 13, RLENGTH - 14)
      if (name != "") print "T\t" name "\t" fp
    }
    next
  }
  if (match(line, /"type"[[:space:]]*:[[:space:]]*"cost-state"/)) {
    if (match(line, /"totalCostUSD"[[:space:]]*:[[:space:]]*[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/)) {
      s = substr(line, RSTART, RLENGTH)
      sub(/^"totalCostUSD"[[:space:]]*:[[:space:]]*/, "", s)
      print "$\t" s
    }
    next
  }
  if (index(line, "\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"")) {
    ts = ""
    if (match(line, /"uuid":"[^"]*","timestamp":"[^"]*"/)) {
      s = substr(line, RSTART, RLENGTH)
      if (match(s, /"timestamp":"[^"]*"/)) ts = substr(s, RSTART + 13, RLENGTH - 14)
    }
    if (match(line, /"content":"([^"\\]|\\.)*"/)) print "U\t" ts "\t" substr(line, RSTART + 11, (RLENGTH - 12 > 400 ? 400 : RLENGTH - 12))
  }
}`

/**
 * Codex rollout → records:
 *   M model           from each turn_context
 *   C ts json         each token_count event, whole
 *   T name            each tool call
 *   U ts text         each user_message event
 */
export const CODEX_AWK = String.raw`{
  line = $0
  ts = ""
  if (match(line, /^\{"timestamp":"[^"]*"/)) ts = substr(line, 15, RLENGTH - 15)
  if (index(line, "\"type\":\"turn_context\"")) {
    if (match(line, /"model":"[^"]*"/)) print "M\t" substr(line, RSTART + 9, RLENGTH - 10)
  } else if (index(line, "\"type\":\"token_count\"")) {
    print "C\t" ts "\t" line
  } else if (index(line, "\"type\":\"function_call\"") || index(line, "\"type\":\"custom_tool_call\"")) {
    if (match(line, /"name":"[^"]*"/)) print "T\t" substr(line, RSTART + 8, RLENGTH - 9)
  } else if (index(line, "\"type\":\"user_message\",\"message\":\"")) {
    if (match(line, /"type":"user_message","message":"([^"\\]|\\.)*"/)) {
      s = substr(line, RSTART, RLENGTH)
      print "U\t" ts "\t" substr(s, 34, (RLENGTH - 34 > 400 ? 400 : RLENGTH - 34))
    }
  }
}`

/**
 * Antigravity CLI transcript (one JSON object per line) → tab-separated records:
 *   A ts model in cr cw out   one per PLANNER_RESPONSE
 *   T name file_path          one per tool call
 *   U ts text                 one per USER_INPUT (inner <USER_REQUEST> text)
 */
export const ANTIGRAVITY_AWK = String.raw`{
  line = $0
  ts = ""
  if (match(line, /"created_at":"[^"]*"/)) ts = substr(line, RSTART + 14, RLENGTH - 15)
  if (index(line, "\"type\":\"PLANNER_RESPONSE\"")) {
    head = line
    k = index(head, ",\"thinking\":\"")
    if (k > 0) head = substr(head, 1, k - 1)
    k = index(head, ",\"content\":\"")
    if (k > 0) head = substr(head, 1, k - 1)
    k = index(head, ",\"tool_calls\":[")
    if (k > 0) head = substr(head, 1, k - 1)
    m = ""
    if (match(head, /"model":"[^"]*"/)) m = substr(head, RSTART + 9, RLENGTH - 10)
    inp = 0; cr = 0; cw = 0; out = 0
    if (match(head, /"input_tokens":[0-9]+/)) inp = substr(head, RSTART + 15, RLENGTH - 15)
    if (match(head, /"cache_read_tokens":[0-9]+/)) cr = substr(head, RSTART + 20, RLENGTH - 20)
    if (match(head, /"cache_write_tokens":[0-9]+/)) cw = substr(head, RSTART + 21, RLENGTH - 21)
    else if (match(head, /"cache_creation_input_tokens":[0-9]+/)) cw = substr(head, RSTART + 30, RLENGTH - 30)
    if (match(head, /"output_tokens":[0-9]+/)) out = substr(head, RSTART + 16, RLENGTH - 16)
    if (inp + cr + cw + out > 0 || m != "") print "A\t" ts "\t" m "\t" inp "\t" cr "\t" cw "\t" out
    tc = index(line, ",\"tool_calls\":[")
    if (tc > 0) {
      s = substr(line, tc + 15)
      while ((i = index(s, "{\"name\":\"")) > 0) {
        s = substr(s, i + 9)
        q = index(s, "\"")
        if (q <= 1) break
        name = substr(s, 1, q - 1)
        j = index(s, "{\"name\":\"")
        seg = j ? substr(s, 1, j - 1) : s
        fp = ""
        if (match(seg, /"(Path|TargetFile|file_path)":"(\\")?[^"\\]*/)) {
          t = substr(seg, RSTART, RLENGTH)
          sub(/^"[^"]*":"(\\")?/, "", t)
          fp = t
        }
        print "T\t" name "\t" fp
      }
    }
    next
  }
  if (index(line, "\"type\":\"USER_INPUT\"") && !index(line, "\"source\":\"SYSTEM")) {
    i = index(line, "<USER_REQUEST>")
    if (i > 0) {
      s = substr(line, i + 14)
      if (substr(s, 1, 2) == "\\n") s = substr(s, 3)
      j = index(s, "</USER_REQUEST>")
      if (j > 0) s = substr(s, 1, j - 1)
      if (length(s) >= 2 && substr(s, length(s) - 1) == "\\n") s = substr(s, 1, length(s) - 2)
      if (s != "") print "U\t" ts "\t" substr(s, 1, 400)
    } else if (match(line, /"content":"([^"\\]|\\.)*"/)) {
      s = substr(line, RSTART + 11, (RLENGTH - 12 > 400 ? 400 : RLENGTH - 12))
      if (s != "") print "U\t" ts "\t" s
    }
  }
}`

const BUCKET_MS = 10 * 60_000
const BUCKETS = 36

/** [[time, value]] → BUCKETS ten-minute sums, the last ending now. */
export function bucketize(events, now, bucketMs = BUCKET_MS, n = BUCKETS) {
  const out = new Array(n).fill(0)
  for (const [t, v] of events) {
    const i = n - 1 - Math.floor((now - t) / bucketMs)
    if (i >= 0 && i < n) out[i] += v
  }
  return out
}

function unescapeJson(s) {
  try {
    return JSON.parse(`"${s}"`)
  } catch {
    return s.replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
}

const num = (s, key) => {
  const m = s.match(new RegExp(`"${key}":(\\d+)`))
  return m ? Number(m[1]) : 0
}

const OPS = {
  Read: 'R', Edit: 'E', MultiEdit: 'E', NotebookEdit: 'E', Write: 'W',
  read_file: 'R', view_file: 'R', edit_file: 'E', replace_file_content: 'E', multi_replace_file_content: 'E', write_file: 'W', write_to_file: 'W',
}
const RANK = { R: 0, E: 1, W: 2 }

function countTools(names) {
  const counts = new Map()
  for (const n of names) if (n) counts.set(n, (counts.get(n) ?? 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

function prompt(text, at) {
  const t = unescapeJson(text).replace(/\s+/g, ' ').trim()
  if (!t || t.startsWith('<') || t.startsWith('Caveat:')) return null
  return { text: t.length > 200 ? t.slice(0, 199) + '…' : t, at }
}

export function parseClaudeSummary(out, now = Date.now()) {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const activity = []
  const tools = []
  const files = new Map()
  const prompts = []
  let model = ''
  let requests = 0
  let context = 0
  let base = 0
  let cost = null
  let lastAt = 0
  let firstAt = 0
  const seen = (t) => {
    if (t && (!firstAt || t < firstAt)) firstAt = t
  }
  for (const line of String(out).split('\n')) {
    const [kind, a, b, c] = line.split('\t')
    if (kind === 'A') {
      const t = Date.parse(a) || 0
      seen(t)
      const u = { input: num(c, 'input_tokens'), cw: num(c, 'cache_creation_input_tokens'), cr: num(c, 'cache_read_input_tokens'), out: num(c, 'output_tokens') }
      tokens.input += u.input
      tokens.output += u.out
      tokens.cacheRead += u.cr
      tokens.cacheWrite += u.cw
      context = u.input + u.cw + u.cr
      // The smallest request approximates what every request carries (system, tools, memory):
      // after a compaction the first request can be larger than the whole context now.
      if (context && (!base || context < base)) base = context
      requests++
      if (b && !b.startsWith('<')) model = b
      if (t) activity.push([t, u.input + u.cw + u.out])
      lastAt = Math.max(lastAt, t)
    } else if (kind === 'T') {
      tools.push(a)
      const op = OPS[a]
      if (op && b) {
        const prev = files.get(b)
        if (!prev || RANK[op] > RANK[prev]) files.set(b, op)
      }
    } else if (kind === '$') {
      const v = Number(a)
      if (Number.isFinite(v)) cost = v
    } else if (kind === 'U') {
      const p = prompt(b ?? '', Date.parse(a) || 0)
      seen(Date.parse(a) || 0)
      if (p) prompts.push(p)
    }
  }
  return {
    model,
    requests,
    tokens,
    context,
    base,
    cost,
    tools: countTools(tools),
    files: [...files].map(([path, op]) => ({ path, op })),
    prompts: prompts.slice(-8),
    activity: bucketize(activity, now),
    firstAt,
    lastAt,
  }
}

export function parseCodexSummary(out, now = Date.now()) {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const activity = []
  const tools = []
  const prompts = []
  let model = ''
  let requests = 0
  let context = 0
  let contextWindow = 0
  let rateLimits = null
  let lastAt = 0
  let firstAt = 0
  const seen = (t) => {
    if (t && (!firstAt || t < firstAt)) firstAt = t
  }
  for (const line of String(out).split('\n')) {
    const tab = line.indexOf('\t')
    const kind = line.slice(0, tab)
    if (kind === 'M') model = line.slice(tab + 1)
    else if (kind === 'T') tools.push(line.slice(tab + 1))
    else if (kind === 'U') {
      const [, ts, text] = line.split('\t')
      seen(Date.parse(ts) || 0)
      const p = prompt(text ?? '', Date.parse(ts) || 0)
      if (p) prompts.push(p)
    } else if (kind === 'C') {
      const second = line.indexOf('\t', tab + 1)
      const t = Date.parse(line.slice(tab + 1, second)) || 0
      seen(t)
      let ev
      try {
        ev = JSON.parse(line.slice(second + 1)).payload
      } catch {
        continue
      }
      if (ev?.rate_limits) rateLimits = ev.rate_limits
      const info = ev?.info
      if (!info) continue
      requests++
      const total = info.total_token_usage ?? {}
      const last = info.last_token_usage ?? {}
      tokens.input = (total.input_tokens ?? 0) - (total.cached_input_tokens ?? 0)
      tokens.cacheRead = total.cached_input_tokens ?? 0
      tokens.cacheWrite = total.cache_write_input_tokens ?? 0
      tokens.output = total.output_tokens ?? 0
      context = last.input_tokens ?? context
      contextWindow = info.model_context_window ?? contextWindow
      if (t) activity.push([t, (last.input_tokens ?? 0) - (last.cached_input_tokens ?? 0) + (last.output_tokens ?? 0)])
      lastAt = Math.max(lastAt, t)
    }
  }
  return { model, requests, tokens, context, contextWindow, rateLimits, tools: countTools(tools), files: [], prompts: prompts.slice(-8), activity: bucketize(activity, now), firstAt, lastAt }
}

export function parseAntigravitySummary(out, now = Date.now()) {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const activity = []
  const tools = []
  const files = new Map()
  const prompts = []
  let model = ''
  let requests = 0
  let context = 0
  let base = 0
  let lastAt = 0
  let firstAt = 0
  const seen = (t) => {
    if (t && (!firstAt || t < firstAt)) firstAt = t
  }
  for (const line of String(out).split('\n')) {
    if (!line) continue
    const parts = line.split('\t')
    const kind = parts[0]
    if (kind === 'A') {
      const [, ts, m, inpS, crS, cwS, outS] = parts
      const t = Date.parse(ts) || 0
      seen(t)
      const inp = Number(inpS) || 0
      const cr = Number(crS) || 0
      const cw = Number(cwS) || 0
      const output = Number(outS) || 0
      tokens.input += inp
      tokens.output += output
      tokens.cacheRead += cr
      tokens.cacheWrite += cw
      context = inp + cw + cr
      if (context && (!base || context < base)) base = context
      requests++
      if (m) model = m
      if (t) activity.push([t, inp + cw + output])
      lastAt = Math.max(lastAt, t)
    } else if (kind === 'T') {
      const [, name, fp] = parts
      tools.push(name)
      const op = OPS[name]
      if (op && fp) {
        const prev = files.get(fp)
        if (!prev || RANK[op] > RANK[prev]) files.set(fp, op)
      }
    } else if (kind === 'U') {
      const [, ts, ...rest] = parts
      const t = Date.parse(ts) || 0
      seen(t)
      const p = prompt(rest.join('\t'), t)
      if (p) prompts.push(p)
    }
  }
  return {
    model,
    requests,
    tokens,
    context,
    base,
    tools: countTools(tools),
    files: [...files].map(([path, op]) => ({ path, op })),
    prompts: prompts.slice(-8),
    activity: bucketize(activity, now),
    firstAt,
    lastAt,
  }
}

function windowLabel(minutes) {
  if (minutes === 300) return '5h session'
  if (minutes === 10080) return 'Weekly'
  return minutes >= 1440 ? `${Math.round(minutes / 1440)}d window` : `${Math.round(minutes / 60)}h window`
}

/** Codex's rate_limits → usage windows. */
export function codexWindows(limits) {
  if (!limits) return []
  return [limits.primary, limits.secondary]
    .filter((w) => w && typeof w.used_percent === 'number')
    .map((w) => ({ label: windowLabel(w.window_minutes), pct: Math.round(w.used_percent), resetsAt: (w.resets_at ?? 0) * 1000 }))
}

/** Claude Code statusLine JSON payload cached in <config>/deck-heartbeat.json. */
export function parseHeartbeat(text, at = 0) {
  let d
  try {
    d = JSON.parse(text)
  } catch {
    return null
  }
  if (!d || typeof d !== 'object') return null
  const rl = d.rate_limits ?? {}
  const reset = (v) => (typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : Date.parse(v) || 0)
  const windows = [
    ['5h session', rl.five_hour],
    ['Weekly', rl.seven_day],
  ]
    .filter(([, w]) => w && typeof w.used_percentage === 'number')
    .map(([label, w]) => ({ label, pct: Math.round(w.used_percentage), resetsAt: reset(w.resets_at) }))
  const cw = d.context_window?.context_window_size
  return {
    compactWindow: compactWindowOf(d.context_window),
    at: Number(d.at) || at || 0,
    sessionId: d.session_id ?? null,
    model: d.model?.id ?? null,
    contextWindow: typeof cw === 'number' && cw > 0 ? cw : null,
    cost: typeof d.cost?.total_cost_usd === 'number' ? d.cost.total_cost_usd : null,
    durationMs: d.cost?.total_duration_ms ?? null,
    apiMs: d.cost?.total_api_duration_ms ?? null,
    linesAdded: d.cost?.total_lines_added ?? null,
    linesRemoved: d.cost?.total_lines_removed ?? null,
    windows,
  }
}

/**
 * Claude Code's auto-compact window, worked out from the statusLine: its `used_percentage` is measured
 * against that window (what /context shows as «Auto-compact window»), not the model's raw window.
 * The percentage is whole, so the result snaps to the closest usual size that fits its rounding.
 */
export function compactWindowOf(cw) {
  const u = cw?.current_usage
  const p = cw?.used_percentage
  if (!u || typeof p !== 'number' || p < 3) return null
  const used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
  if (used <= 0) return null
  const lo = used / ((p + 0.5) / 100)
  const hi = used / (Math.max(0.5, p - 0.5) / 100)
  const usual = [100_000, 128_000, 200_000, 256_000, 300_000, 400_000, 500_000, 600_000, 800_000, 1_000_000, cw.context_window_size]
    .filter((n) => typeof n === 'number' && n >= lo && n <= hi)
  const est = used / (p / 100)
  if (usual.length) return usual.reduce((a, b) => (Math.abs(b - est) < Math.abs(a - est) ? b : a))
  return Math.round(est / 10_000) * 10_000
}

/** Extracts the session id from a transcript path (`.../s1.jsonl` → `s1`). */
export function sessionIdFromPath(file) {
  if (!file) return null
  const base = String(file).replace(/^.*\//, '')
  return base.endsWith('.jsonl') ? base.slice(0, -6) || null : null
}

/** Fallback context window when neither logs, heartbeat nor model-catalog supply one. */
export function guessContextWindow(model, kind = null) {
  if (!model) return kind === 'antigravity' ? 1_048_576 : 200_000
  if (/gemini-[34]|gemini-pro-orchestrator/i.test(model)) return 1_048_576
  if (/\[1m\]|opus-[45]|sonnet-[45]|claude-(?:opus|sonnet)-5/i.test(model)) return 1_000_000
  return kind === 'antigravity' ? 1_048_576 : 200_000
}

/** Resolves { used, window, base, compactAt } for a Claude Code agent from log, heartbeat, catalog and settings. */
export function resolveClaudeContext({ summary, login, sessionId = null, fresh = false }) {
  const hb = login?.heartbeat ?? null
  // Prefer the window Claude Code itself reports (via the statusLine), then settings.json.
  const fromClaude = hb?.compactWindow ?? null
  const compactFor = (model, window) => {
    const raw = fromClaude ?? (model && login?.autoCompact?.models?.[model]) ?? login?.autoCompact?.default ?? null
    return raw && raw > 0 ? Math.min(window, raw) : null
  }
  if (!summary) {
    if (!fresh) return null
    const model = hb?.model ?? null
    const window = hb?.contextWindow || (model && login?.modelWindows?.[model]) || guessContextWindow(model, 'claude')
    return { used: 0, window, base: 0, compactAt: compactFor(model, window) }
  }
  const hbWindow = hb?.contextWindow && ((sessionId && hb.sessionId === sessionId) || hb.model === summary.model) ? hb.contextWindow : null
  const catalogWindow = login?.modelWindows?.[summary.model] ?? null
  const window = hbWindow || catalogWindow || guessContextWindow(summary.model, 'claude')
  const compactAt = compactFor(summary.model, window)
  // The usable ceiling is where Claude Code auto-compacts (same figure /context shows), not the model's raw window.
  return { used: summary.context, window: compactAt || window, modelWindow: window, base: summary.base ?? 0, compactAt }
}

const AGY_BUCKET_META = {
  'gemini-5h': { label: 'Gemini · 5h', order: 0 },
  'gemini-weekly': { label: 'Gemini · Weekly', order: 1 },
  '3p-5h': { label: 'Claude & GPT · 5h', order: 2 },
  '3p-weekly': { label: 'Claude & GPT · Weekly', order: 3 },
}

function agyBucketLabel(id, groupName, win) {
  if (AGY_BUCKET_META[id]) return AGY_BUCKET_META[id].label
  const g = /gemini/i.test(groupName || id) ? 'Gemini' : /claude|gpt|3p/i.test(groupName || id) ? 'Claude & GPT' : (groupName || id)
  const w = win === '5h' || /5h/i.test(id) ? '5h' : win === 'weekly' || /week/i.test(id) ? 'Weekly' : (win || id)
  return g === w ? g : `${g} · ${w}`
}

function agyBucketOrder(id) {
  return id in AGY_BUCKET_META ? AGY_BUCKET_META[id].order : 99
}

function agyResetMs(resetTime, resetInSeconds, at = 0) {
  const parsed = resetTime ? Date.parse(resetTime) : NaN
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  if (typeof resetInSeconds === 'number' && resetInSeconds > 0 && at > 0) return at + resetInSeconds * 1000
  return 0
}

function agyUsedPct(remainingFraction) {
  return Math.max(0, Math.min(100, Math.round((1 - remainingFraction) * 100)))
}

/** Antigravity statusLine `quota` map → usage windows (used %). */
export function antigravityQuotaWindows(quota, at = 0) {
  if (!quota || typeof quota !== 'object') return []
  return Object.entries(quota)
    .filter(([, b]) => b && !b.disabled && typeof b.remaining_fraction === 'number')
    .map(([id, b]) => ({
      id,
      label: agyBucketLabel(id, '', ''),
      pct: agyUsedPct(b.remaining_fraction),
      resetsAt: agyResetMs(b.reset_time, b.reset_in_seconds, at),
    }))
    .sort((a, b) => agyBucketOrder(a.id) - agyBucketOrder(b.id) || a.label.localeCompare(b.label))
}

/** `agy usage --json` output → { at, windows } covering all groups (Gemini + Claude & GPT). */
export function parseAntigravityUsage(text, at = Date.now()) {
  let d
  try {
    d = JSON.parse(text)
  } catch {
    return null
  }
  const groups = d?.command?.data?.groups
  if (!Array.isArray(groups)) return null
  const windows = []
  for (const g of groups) {
    for (const b of g?.buckets ?? []) {
      if (!b || b.disabled || typeof b.remaining_fraction !== 'number') continue
      const id = b.id || `${g.name}:${b.window || b.name}`
      windows.push({
        id,
        label: agyBucketLabel(id, g.name, b.window),
        pct: agyUsedPct(b.remaining_fraction),
        resetsAt: agyResetMs(b.reset_time, b.reset_in_seconds, at),
      })
    }
  }
  windows.sort((a, b) => agyBucketOrder(a.id) - agyBucketOrder(b.id) || a.label.localeCompare(b.label))
  return { at, windows }
}

/** Antigravity CLI statusLine JSON payload (deck-heartbeat.json / deck-heartbeats/<cid>.json). */
export function parseAntigravityHeartbeat(text, at = 0) {
  let d
  try {
    d = JSON.parse(text)
  } catch {
    return null
  }
  if (!d || typeof d !== 'object') return null
  const cw = d.context_window ?? {}
  const cu = cw.current_usage ?? null
  const contextWindow = typeof cw.context_window_size === 'number' && cw.context_window_size > 0 ? cw.context_window_size : null
  let usedTokens = 0
  if (cu && typeof cu === 'object') {
    usedTokens = (Number(cu.input_tokens) || 0) + (Number(cu.cache_creation_input_tokens) || 0) + (Number(cu.cache_read_input_tokens) || 0)
  }
  if (!usedTokens && contextWindow && typeof cw.used_percentage === 'number' && cw.used_percentage > 0) {
    usedTokens = Math.round((contextWindow * cw.used_percentage) / 100)
  }
  const ts = Number(d.at) || at || 0
  return {
    at: ts,
    sessionId: d.conversation_id || d.session_id || null,
    title: d.conversation_title || null,
    transcriptPath: d.transcript_path || null,
    model: d.model?.id || d.model?.display_name || null,
    modelDisplay: d.model?.display_name || d.model?.id || null,
    effort: d.model?.effort || null,
    contextWindow,
    usedTokens,
    cost: typeof d.cost?.total_usd === 'number' ? d.cost.total_usd : null,
    email: d.email || null,
    planTier: d.plan_tier || null,
    windows: antigravityQuotaWindows(d.quota, ts),
  }
}

/** Merges multiple Antigravity window lists (e.g. live heartbeat + agy usage --json), newest source per bucket wins. */
export function mergeAntigravityWindows(sources) {
  const byId = new Map()
  for (const src of sources) {
    if (!src?.windows?.length) continue
    const at = Number(src.at) || 0
    for (const w of src.windows) {
      const id = w.id || w.label
      const prev = byId.get(id)
      if (!prev || at >= prev.at) byId.set(id, { at, w })
    }
  }
  return [...byId.values()]
    .map((x) => x.w)
    .sort((a, b) => agyBucketOrder(a.id || a.label) - agyBucketOrder(b.id || b.label) || a.label.localeCompare(b.label))
}
