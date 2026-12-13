// Per-machine agent entry configuration: built-in detection (claude, codex, antigravity),
// command/name/icon overrides, and user-defined custom agent entries.

export const AGENT_ENTRIES_KEY = 'deck.agentEntries'

export const BUILTIN_ENTRIES = [
  {
    key: 'claude',
    defaultName: 'Claude Code',
    defaultRun: ['claude'],
    protocol: 'claude',
    icon: 'icons/claude.svg',
    tint: false,
    tile: '#1c1d21',
    color: '#ffffff',
    defaultPreset: 'claude',
    defaultColor: '#d97757',
  },
  {
    key: 'codex',
    defaultName: 'Codex',
    defaultRun: ['codex'],
    protocol: 'codex',
    icon: 'icons/codex.svg',
    tint: false,
    tile: '#1c1d21',
    color: '#ffffff',
    defaultPreset: 'codex',
    defaultColor: '#e8eaed',
  },
  {
    key: 'antigravity',
    defaultName: 'Antigravity',
    defaultRun: ['agy'],
    protocol: 'antigravity',
    icon: 'icons/antigravity.svg',
    tint: false,
    tile: '#1c1d21',
    color: '#ffffff',
    defaultPreset: 'agy',
    defaultColor: '#5ab0ff',
  },
]

export const ICON_PRESETS = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'agy', label: 'Antigravity' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'bolt', label: 'Bolt' },
  { id: 'bot', label: 'Bot' },
  { id: 'cpu', label: 'CPU' },
  { id: 'flame', label: 'Flame' },
  { id: 'rocket', label: 'Rocket' },
  { id: 'shield', label: 'Shield' },
  { id: 'code', label: 'Code' },
  { id: 'layers', label: 'Layers' },
  { id: 'wrench', label: 'Wrench' },
  { id: 'star', label: 'Star' },
  { id: 'compass', label: 'Compass' },
]

export const ICON_COLORS = [
  { hex: '#d97757', label: 'Coral' },
  { hex: '#e8eaed', label: 'Chalk' },
  { hex: '#5ab0ff', label: 'Sky' },
  { hex: '#c8f25a', label: 'Lime' },
  { hex: '#7c6cf2', label: 'Iris' },
  { hex: '#00a888', label: 'Teal' },
  { hex: '#e5a93c', label: 'Amber' },
  { hex: '#e25d7b', label: 'Rose' },
  { hex: '#3f74d9', label: 'Cobalt' },
  { hex: '#2c3138', label: 'Slate' },
]

export const machineKey = (machine) => (machine ? String(machine) : '')

export const makeCustomEntryId = () => `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

export function shortHash(s) {
  let h = 5381
  const str = String(s ?? '')
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0
  return h.toString(16)
}

export function isHexColor(s) {
  return /^#[0-9a-f]{6}$/i.test(String(s ?? '').trim())
}

/** Splits a shell-like command string into argv, respecting single/double quotes and escapes. */
export function parseCommand(input) {
  const out = []
  let cur = ''
  let quote = null
  let escaped = false
  for (const ch of String(input ?? '').trim()) {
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
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur)
        cur = ''
      }
      continue
    }
    cur += ch
  }
  if (cur) out.push(cur)
  return out
}

export const hasValidCommand = (input) => parseCommand(input).length > 0

/** Formats an argv array back into an editable single-line command string. */
export function formatCommand(argv) {
  if (!Array.isArray(argv)) return ''
  return argv
    .filter((tok) => typeof tok === 'string' && tok.length > 0)
    .map((tok) => (/[\s"'\\]/.test(tok) ? `"${tok.replace(/([\\"])/g, '\\$1')}"` : tok))
    .join(' ')
}

/** Picks dark or light foreground based on relative luminance of a hex tile color. */
export function contrastFg(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim())
  if (!m) return '#ffffff'
  const n = parseInt(m[1], 16)
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return lum > 0.56 ? '#0a0b0d' : '#ffffff'
}

export function builtinDef(key) {
  return BUILTIN_ENTRIES.find((b) => b.key === key) ?? null
}

function machineConfig(allConfig, machine) {
  const entry = allConfig && typeof allConfig === 'object' ? allConfig[machineKey(machine)] : null
  return {
    builtins: entry?.builtins && typeof entry.builtins === 'object' ? entry.builtins : {},
    custom: Array.isArray(entry?.custom) ? entry.custom : [],
  }
}

/** Resolves built-in (claude, codex, antigravity) + custom entries for one machine. */
export function resolveMachineEntries(machine, knownList, allConfig) {
  const cfg = machineConfig(allConfig, machine)
  const knownByKey = new Map(Array.isArray(knownList) ? knownList.filter((a) => a?.key).map((a) => [a.key, a]) : [])

  const builtins = BUILTIN_ENTRIES.map((def) => {
    const known = knownByKey.get(def.key)
    const detected = Boolean(known?.installed)
    const defaultRun = Array.isArray(known?.run) && known.run.length ? known.run : def.defaultRun
    const defaultCommand = formatCommand(defaultRun)
    const defaultName = known?.name || def.defaultName
    const ov = cfg.builtins[def.key] ?? null
    const ovCommand = typeof ov?.command === 'string' && hasValidCommand(ov.command) ? ov.command.trim() : ''
    const command = ovCommand || defaultCommand
    const run = ovCommand ? parseCommand(ovCommand) : [...defaultRun]
    const name = typeof ov?.name === 'string' && ov.name.trim() ? ov.name.trim() : defaultName
    const iconSpec = ov?.icon ?? null
    const commandOverridden = command !== defaultCommand
    const defaultEnabled = detected || commandOverridden
    const enabled = typeof ov?.enabled === 'boolean' ? ov.enabled : defaultEnabled
    const overridden =
      commandOverridden ||
      name !== defaultName ||
      Boolean(iconSpec) ||
      (typeof ov?.enabled === 'boolean' && ov.enabled !== detected)

    return {
      id: def.key,
      key: def.key,
      source: 'builtin',
      builtinKey: def.key,
      protocol: def.protocol,
      name,
      defaultName,
      command,
      defaultCommand,
      run,
      icon: known?.icon ?? def.icon,
      tint: known?.tint ?? def.tint,
      tile: known?.tile ?? def.tile,
      color: known?.color ?? def.color,
      iconSpec,
      enabled,
      detected,
      overridden,
      commandOverridden,
    }
  })

  const custom = cfg.custom
    .filter((c) => c && typeof c.id === 'string' && typeof c.command === 'string')
    .map((c) => {
      const command = c.command.trim()
      const run = parseCommand(command)
      return {
        id: c.id,
        key: c.id,
        source: 'custom',
        builtinKey: null,
        protocol: c.protocol || 'generic',
        name: (c.name || '').trim() || run[0] || c.id,
        defaultName: null,
        command,
        defaultCommand: null,
        run,
        icon: null,
        tint: false,
        tile: c.icon?.color ?? '#2c3138',
        color: contrastFg(c.icon?.color ?? '#2c3138'),
        iconSpec: c.icon ?? { kind: 'preset', preset: 'terminal', color: '#7c6cf2' },
        enabled: c.enabled !== false,
        detected: true,
        overridden: false,
        commandOverridden: false,
      }
    })

  return [...builtins, ...custom]
}

/** Enabled entries ready for NewMenu and ContinueCard, with valid non-empty argv. */
export function enabledMenuAgents(machine, knownList, allConfig) {
  return resolveMachineEntries(machine, knownList, allConfig).filter((e) => e.enabled && e.run.length > 0)
}

function builtinKeyFromProgram(program, app) {
  const k = program?.key
  if (app === 'claude-code' || k === 'claude') return 'claude'
  if (app === 'codex' || k === 'codex') return 'codex'
  if (app === 'antigravity' || k === 'antigravity' || k === 'agy') return 'antigravity'
  return null
}

function argvMatches(entryRun, launchedArgv) {
  if (!entryRun.length || !Array.isArray(launchedArgv) || launchedArgv.length < entryRun.length) return false
  for (let i = 0; i < entryRun.length; i++) {
    if (entryRun[i] !== launchedArgv[i]) return false
  }
  return true
}

function findMatchingCustomEntry(machine, argv, allConfig) {
  if (!Array.isArray(argv) || !argv.length) return null
  const custom = machineConfig(allConfig, machine).custom
  let best = null
  let bestLen = 0
  for (const c of custom) {
    if (!c || typeof c.command !== 'string') continue
    const run = parseCommand(c.command)
    if (run.length > bestLen && argvMatches(run, argv)) {
      best = c
      bestLen = run.length
    }
  }
  return best
}

/** Returns the configured log protocol ('claude' | 'codex' | 'antigravity') for a custom entry's argv, else null. */
export function resolveEntryProtocol(machine, argv, allConfig) {
  const match = findMatchingCustomEntry(machine, argv, allConfig)
  const p = match?.protocol
  return p === 'claude' || p === 'codex' || p === 'antigravity' ? p : null
}

/** Applies a machine's matching custom entry or built-in override onto a live agent's program object. */
export function resolveRunningProgram(machine, program, app, allConfig, argv = null) {
  if (!program) return program
  const custom = findMatchingCustomEntry(machine, argv, allConfig)
  if (custom) {
    return {
      ...program,
      name: (custom.name || '').trim() || program.name,
      ...(custom.icon ? { iconSpec: custom.icon } : {}),
    }
  }
  const bkey = builtinKeyFromProgram(program, app)
  if (!bkey) return program
  const ov = machineConfig(allConfig, machine).builtins[bkey]
  if (!ov) return program
  const name = typeof ov.name === 'string' && ov.name.trim() ? ov.name.trim() : program.name
  const iconSpec = ov.icon ?? undefined
  if (name === program.name && !iconSpec) return program
  return { ...program, name, ...(iconSpec ? { iconSpec } : {}) }
}

/** Updates a built-in override for one machine, stripping empty fields and removing empty overrides. */
export function setBuiltinOverride(allConfig, machine, key, patch) {
  const mk = machineKey(machine)
  const cur = machineConfig(allConfig, machine)
  const merged = { ...(cur.builtins[key] ?? {}), ...patch }
  const cleaned = {}
  for (const [k, v] of Object.entries(merged)) {
    if (v !== undefined && v !== null) cleaned[k] = v
  }
  const builtins = { ...cur.builtins }
  if (Object.keys(cleaned).length) builtins[key] = cleaned
  else delete builtins[key]
  return {
    ...(allConfig && typeof allConfig === 'object' ? allConfig : {}),
    [mk]: { ...cur, builtins },
  }
}

/** Removes a built-in override for one machine, restoring auto-detected defaults. */
export function resetBuiltinOverride(allConfig, machine, key) {
  const mk = machineKey(machine)
  const cur = machineConfig(allConfig, machine)
  const builtins = { ...cur.builtins }
  delete builtins[key]
  return {
    ...(allConfig && typeof allConfig === 'object' ? allConfig : {}),
    [mk]: { ...cur, builtins },
  }
}

/** Adds or replaces a custom entry on one machine. */
export function upsertCustomEntry(allConfig, machine, entry) {
  const mk = machineKey(machine)
  const cur = machineConfig(allConfig, machine)
  const exists = cur.custom.some((x) => x.id === entry.id)
  const custom = exists ? cur.custom.map((x) => (x.id === entry.id ? entry : x)) : [...cur.custom, entry]
  return {
    ...(allConfig && typeof allConfig === 'object' ? allConfig : {}),
    [mk]: { ...cur, custom },
  }
}

/** Removes a custom entry by id from one machine. */
export function deleteCustomEntry(allConfig, machine, id) {
  const mk = machineKey(machine)
  const cur = machineConfig(allConfig, machine)
  return {
    ...(allConfig && typeof allConfig === 'object' ? allConfig : {}),
    [mk]: { ...cur, custom: cur.custom.filter((x) => x.id !== id) },
  }
}

/** Copies a custom entry to another machine with a fresh unique id. */
export function copyCustomEntry(allConfig, entry, toMachine, makeId = makeCustomEntryId) {
  return upsertCustomEntry(allConfig, toMachine, { ...entry, id: makeId() })
}

/** Clears all built-in overrides and custom entries on one machine. */
export function resetMachineConfig(allConfig, machine) {
  const mk = machineKey(machine)
  return {
    ...(allConfig && typeof allConfig === 'object' ? allConfig : {}),
    [mk]: { builtins: {}, custom: [] },
  }
}

/** Counts overrides, custom entries, and active entries on one machine. */
export function machineCustomSummary(machine, knownList, allConfig) {
  const resolved = resolveMachineEntries(machine, knownList, allConfig)
  const overrides = resolved.filter((e) => e.source === 'builtin' && e.overridden).length
  const custom = resolved.filter((e) => e.source === 'custom').length
  const active = resolved.filter((e) => e.enabled && e.run.length > 0).length
  return { overrides, custom, active, customized: overrides > 0 || custom > 0 }
}
