// Shell run on the machine that holds an agent's logs (`exec("sh", ["-c", SCRIPT, "deck", ...args], { on })`),
// so only a summary travels. POSIX sh, sed, grep and awk: macOS and Linux alike.
import { parseHeartbeat, parseAntigravityHeartbeat } from './usage.js'

/**
 * args: kind (claude | codex | antigravity), cwd, pid (the agent's process, may be ""), size last read ("" for none), awk program.
 * Claude first prints `C\t<config folder>`: CLAUDE_CONFIG_DIR from the agent's process or a descendant
 * (a wrapper's child: only that variable is read), else ~/.claude.
 * Antigravity may first print `H\t<mtime_sec>\t<json>` when a per-conversation statusLine heartbeat exists.
 * Then `F\t<size>\t<session name>\t<file>`, and `SAME` when the file is the size given, else the awk output;
 * or `N` for a session too fresh to have a transcript.
 * Claude: the process's <config>/sessions/<pid>.json, else the newest one for the folder, names the transcript;
 * else the folder's newest transcript. Codex: the newest rollout whose session started in the folder.
 * Antigravity: the process's open presence/<id>.lock FD names the conversation, else cache/last_conversations.json.
 */
export const USAGE_SH = String.raw`kind=$1 cwd=$2 pid=$3 last=$4 prog=$5
f= name=
envof() {
  { if [ -r "/proc/$1/environ" ]; then tr '\0' '\n' < "/proc/$1/environ"; else ps -wwE -p "$1" -o command= 2>/dev/null | tr ' ' '\n'; fi; } | grep "^$2=" | head -n 1 | sed "s/^$2=//"
}
findfd() {
  fq=$1 fp=$2 fl=$3 fi=0 fv=
  while [ -n "$fq" ] && [ -z "$fv" ] && [ "$fi" -lt 4 ]; do
    fn=
    for p in $fq; do
      if [ -d "/proc/$p/fd" ]; then
        fv=$(ls -l "/proc/$p/fd" 2>/dev/null | sed -n "$fp" | head -n 1)
      else
        fv=$(lsof -n -P -Fn -p "$p" 2>/dev/null | sed -n "$fl" | head -n 1)
      fi
      if [ -n "$fv" ]; then printf %s "$fv"; return 0; fi
      fn="$fn $(pgrep -P "$p" 2>/dev/null | tr '\n' ' ')"
    done
    fq=$(printf %s "$fn" | tr -s ' ')
    [ "$fq" = " " ] && fq=
    fi=$((fi+1))
  done
}
if [ "$kind" = claude ]; then
  cfg= cpid=
  q=$pid i=0
  while [ -n "$q" ] && [ -z "$cfg" ] && [ "$i" -lt 5 ]; do
    next=
    for p in $q; do
      v=$(envof "$p" CLAUDE_CONFIG_DIR)
      if [ -n "$v" ]; then cfg=$v cpid=$p; break; fi
      next="$next $(pgrep -P "$p" 2>/dev/null | tr '\n' ' ')"
    done
    q=$(printf %s "$next" | tr -s ' ')
    [ "$q" = " " ] && q=
    i=$((i+1))
  done
  [ -n "$cfg" ] || cfg="$HOME/.claude"
  printf 'C\t%s\n' "$cfg"
  meta=
  for p in $cpid $pid; do
    [ -z "$meta" ] && [ -f "$cfg/sessions/$p.json" ] && meta="$cfg/sessions/$p.json"
  done
  if [ -z "$meta" ]; then
    meta=$(ls -t "$cfg"/sessions/*.json 2>/dev/null | while IFS= read -r m; do
      grep -qF "\"cwd\":\"$cwd\"" "$m" && { printf %s "$m"; break; }
    done)
  fi
  sid=
  if [ -n "$meta" ]; then
    sid=$(sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p' "$meta" | head -n 1)
    name=$(sed -n 's/.*"name":"\([^"]*\)".*/\1/p' "$meta" | head -n 1)
    mc=$(sed -n 's/.*"cwd":"\([^"]*\)".*/\1/p' "$meta" | head -n 1)
    [ -n "$mc" ] && cwd=$mc
  fi
  dir="$cfg/projects/$(printf %s "$cwd" | sed 's/[^A-Za-z0-9]/-/g')"
  if [ -n "$sid" ]; then
    # Claude writes the transcript with the first message: none yet is a fresh session.
    [ -f "$dir/$sid.jsonl" ] || { echo N; exit 0; }
    f="$dir/$sid.jsonl"
  else
    f=$(ls -t "$dir"/*.jsonl 2>/dev/null | head -n 1)
    # No registry (older Claude Code): a transcript last written before the process started isn't its.
    age=$(ps -o etime= -p "$pid" 2>/dev/null | awk -F'[-:]' '{ n = NF; s = $n + $(n-1) * 60; if (n >= 3) s += $(n-2) * 3600; if (n >= 4) s += $(n-3) * 86400; print s }')
    if [ -n "$f" ] && [ -n "$age" ]; then
      m=$(stat -f %m "$f" 2>/dev/null || stat -c %Y "$f" 2>/dev/null)
      [ -n "$m" ] && [ $(( $(date +%s) - m )) -gt $(( age + 5 )) ] && { echo N; exit 0; }
    fi
  fi
elif [ "$kind" = antigravity ]; then
  ag="$HOME/.gemini/antigravity-cli"
  cid=$(findfd "$pid" 's|.*/presence/\([^/ ]*\)\.lock$|\1|p' 's|^n.*/presence/\([^/]*\)\.lock$|\1|p')
  by_pid=
  [ -n "$cid" ] && by_pid=1
  if [ -z "$cid" ] && [ -f "$ag/cache/last_conversations.json" ]; then
    cid=$(awk -v c="$cwd" '{
      s = $0; k = "\"" c "\""
      while ((i = index(s, k)) > 0) {
        s = substr(s, i + length(k))
        if (match(s, /^[ \t]*:[ \t]*"[^"]*"/)) {
          v = substr(s, RSTART, RLENGTH)
          sub(/^[ \t]*:[ \t]*"/, "", v); sub(/"$/, "", v)
          print v; exit
        }
      }
    }' "$ag/cache/last_conversations.json")
  fi
  if [ -z "$cid" ] && [ -d "$ag/deck-heartbeats" ]; then
    cid=$(ls -t "$ag"/deck-heartbeats/*.json 2>/dev/null | head -n 20 | while IFS= read -r hb; do
      grep -qF "\"cwd\":\"$cwd\"" "$hb" && { basename "$hb" .json; break; }
    done)
  fi
  if [ -n "$cid" ]; then
    hb="$ag/deck-heartbeats/$cid.json"
    if [ -f "$hb" ]; then
      mt=$(stat -f %m "$hb" 2>/dev/null || stat -c %Y "$hb" 2>/dev/null || echo 0)
      printf 'H\t%s\t%s\n' "$mt" "$(tr -d '\n\r' < "$hb")"
    fi
    if [ -f "$ag/annotations/$cid.pbtxt" ]; then
      name=$(sed -n 's/^title:[[:space:]]*"\(.*\)"$/\1/p' "$ag/annotations/$cid.pbtxt" | head -n 1)
    fi
    f="$ag/brain/$cid/.system_generated/logs/transcript.jsonl"
    if [ ! -f "$f" ]; then
      echo N
      exit 0
    fi
    if [ -z "$by_pid" ] && [ -n "$pid" ]; then
      age=$(ps -o etime= -p "$pid" 2>/dev/null | awk -F'[-:]' '{ n = NF; s = $n + $(n-1) * 60; if (n >= 3) s += $(n-2) * 3600; if (n >= 4) s += $(n-3) * 86400; print s }')
      if [ -n "$age" ]; then
        m=$(stat -f %m "$f" 2>/dev/null || stat -c %Y "$f" 2>/dev/null)
        [ -n "$m" ] && [ $(( $(date +%s) - m )) -gt $(( age + 5 )) ] && { echo N; exit 0; }
      fi
    fi
  fi
else
  cand=$(findfd "$pid" 's|.* -> \(.*/\.codex/sessions/.*/rollout-[^ ]*\.jsonl\)$|\1|p' 's|^n\(.*/\.codex/sessions/.*/rollout-.*\.jsonl\)$|\1|p')
  [ -n "$cand" ] && [ -f "$cand" ] && f=$cand
  if [ -z "$f" ]; then
    f=$(ls -t "$HOME"/.codex/sessions/*/*/*/rollout-*.jsonl 2>/dev/null | head -n 80 | while IFS= read -r g; do
      head -c 20000 "$g" | head -n 1 | grep -qF "\"cwd\":\"$cwd\"" && { printf %s "$g"; break; }
    done)
  fi
fi
[ -n "$f" ] || exit 0
size=$(wc -c < "$f" | tr -d ' ')
printf 'F\t%s\t%s\t%s\n' "$size" "$name" "$f"
[ "$size" = "$last" ] && { echo SAME; exit 0; }
awk "$prog" "$f"`

/** → { cfg, heartbeat, file, size, name, same, fresh, body }; file null when the agent has no log there (yet: fresh). */
export function parseUsageOutput(out) {
  let text = String(out)
  let cfg = null
  let heartbeat = null
  for (;;) {
    if (text.startsWith('C\t')) {
      const nl = text.indexOf('\n')
      cfg = text.slice(2, nl < 0 ? undefined : nl)
      text = nl < 0 ? '' : text.slice(nl + 1)
    } else if (text.startsWith('H\t')) {
      const nl = text.indexOf('\n')
      const row = text.slice(2, nl < 0 ? undefined : nl)
      const tab = row.indexOf('\t')
      if (tab >= 0) {
        const mt = Number(row.slice(0, tab)) || 0
        heartbeat = parseAntigravityHeartbeat(row.slice(tab + 1), mt * 1000)
      }
      text = nl < 0 ? '' : text.slice(nl + 1)
    } else break
  }
  const nl = text.indexOf('\n')
  const first = nl < 0 ? text : text.slice(0, nl)
  if (!first.startsWith('F\t')) return { cfg, heartbeat, file: null, size: 0, name: null, same: false, fresh: first === 'N', body: '' }
  const [, size, name, ...file] = first.split('\t')
  const body = nl < 0 ? '' : text.slice(nl + 1)
  const same = body.trim() === 'SAME'
  return { cfg, heartbeat, file: file.join('\t'), size: Number(size) || 0, name: name || null, same, fresh: false, body: same ? '' : body }
}

/**
 * Who is signed in on a machine, and the limits Claude Code last reported there (via Deck's
 * own statusLine heartbeat). args: Claude config folders ("" for the default ~/.claude). Reads
 * named fields only: tokens and keys never leave their files.
 */
const CLAUDE_JSON_AWK = String.raw`{ s = s " " $0 }
END {
  n = length(s); d = 0; ev = 0; lk = ""; im = 0; mid = ""; mmax = ""; ag_cmd = 0; ag_off = 0
  for (i = 1; i <= n; i++) {
    ch = substr(s, i, 1)
    if (ch == " " || ch == "\t" || ch == "\r" || ch == "\n") continue
    if (ch == "{") {
      d++; ctx[d] = ev ? lk : ""; is_obj[d] = 1; ev = 0; lk = ""
      if (mode == "catalog" && im && d == im + 1) { mid = ""; mmax = "" }
    } else if (ch == "}") {
      if (mode == "catalog" && im && d == im + 1 && mid != "" && mmax != "") print "M\t" mid "\t" mmax
      d--; ev = 0
    } else if (ch == "[") {
      d++; ctx[d] = ev ? lk : ""; is_obj[d] = 0; ev = 0; lk = ""
      if (mode == "catalog" && !im && ctx[d] == "models") im = d
    } else if (ch == "]") {
      if (mode == "catalog" && d == im) im = 0
      d--; ev = 0
    } else if (ch == ":") { ev = 1 }
    else if (ch == ",") { ev = 0; lk = "" }
    else if (ch == "\"") {
      v = ""; i++
      while (i <= n) {
        c2 = substr(s, i, 1)
        if (c2 == "\\") { i++; v = v substr(s, i, 1) }
        else if (c2 == "\"") break
        else v = v c2
        i++
      }
      if (is_obj[d] && !ev) lk = v
      else {
        if (mode == "settings" && has_exec == "1" && d == 2 && ctx[2] == "statusLine" && lk == "command" && index(v, "deck-statusline.sh") > 0) print "S\t1"
        else if (mode == "ag_settings" && d == 2 && ctx[2] == "statusLine" && lk == "command" && index(v, "deck-statusline.sh") > 0) ag_cmd = 1
        else if (mode == "catalog" && im && d == im + 1 && lk == "id") mid = v
        ev = 0
      }
    } else {
      v = ch
      while (i < n && substr(s, i + 1, 1) ~ /[0-9A-Za-z.+-]/) { i++; v = v substr(s, i, 1) }
      if (mode == "ag_settings" && d == 2 && ctx[2] == "statusLine" && lk == "enabled" && v == "false") {
        ag_off = 1
      } else if (v ~ /^[0-9]+$/) {
        if (mode == "settings") {
          if (d == 1 && lk == "autoCompactWindow") print "W\t\t" v
          else if (d == 3 && ctx[2] == "modelSettings" && lk == "autoCompactWindow" && ctx[3] != "") print "W\t" ctx[3] "\t" v
        } else if (mode == "catalog" && im && d == im + 2 && ctx[d] == "runtime" && lk == "max_input_tokens") {
          mmax = v
        }
      }
      ev = 0
    }
  }
  if (mode == "ag_settings" && has_exec == "1" && ag_cmd && !ag_off) print "GS\t1"
}`

export const ACCOUNT_SH = `for d in "$@"; do
  if [ -z "$d" ] || [ "$d" = "$HOME/.claude" ]; then dir="$HOME/.claude" c="$HOME/.claude.json"; else dir=$d c="$d/.claude.json"; fi
  printf 'D\\t%s\\n' "$d"
  if [ -f "$c" ]; then
    printf 'J\\n'
    for k in accountUuid emailAddress planDisplayName organizationName billingType; do
      v=$(grep -o "\\"$k\\": *\\"[^\\"]*\\"" "$c" | head -n 1 | sed 's/^[^:]*: *"\\(.*\\)"$/\\1/')
      [ -n "$v" ] && printf 'C\\t%s\\t%s\\n' "$k" "$v"
    done
  fi
  h="$dir/deck-heartbeat.json"
  if [ -f "$h" ]; then
    mt=$(stat -c %Y "$h" 2>/dev/null || stat -f %m "$h" 2>/dev/null || echo 0)
    printf 'H\\t%s\\t%s\\n' "$mt" "$(tr -d '\\n\\r' < "$h")"
  fi
  st="$dir/settings.json"
  if [ -f "$st" ]; then
    he=0; [ -x "$dir/deck-statusline.sh" ] && he=1
    awk -v mode=settings -v has_exec="$he" '${CLAUDE_JSON_AWK}' "$st" 2>/dev/null
  fi
  ls -tr "$dir"/cache/model-catalog/*.json 2>/dev/null | while IFS= read -r mc; do
    [ -f "$mc" ] && awk -v mode=catalog '${CLAUDE_JSON_AWK}' "$mc" 2>/dev/null
  done
done` + String.raw`
a="$HOME/.codex/auth.json"
if [ -f "$a" ]; then
  m=$(grep -o '"auth_mode": *"[^"]*"' "$a" | head -n 1 | sed 's/^[^:]*: *"\(.*\)"$/\1/')
  i=$(grep -o '"account_id": *"[^"]*"' "$a" | head -n 1 | sed 's/^[^:]*: *"\(.*\)"$/\1/')
  printf 'X\t%s\t%s\n' "$m" "$i"
fi
ag="$HOME/.gemini/antigravity-cli"
if [ -d "$ag" ]; then
  printf 'G\n'
  if [ -f "$ag/settings.json" ]; then
    mp=$(grep -o '"modelProvider": *"[^"]*"' "$ag/settings.json" | head -n 1 | sed 's/^[^:]*: *"\(.*\)"$/\1/')
    [ -n "$mp" ] && printf 'GM\t%s\n' "$mp"
    gp=$(grep -o '"project": *"[^"]*"' "$ag/settings.json" | head -n 1 | sed 's/^[^:]*: *"\(.*\)"$/\1/')
    [ -n "$gp" ] && printf 'GP\t%s\n' "$gp"
    aghe=0; [ -x "$ag/deck-statusline.sh" ] && aghe=1
    awk -v mode=ag_settings -v has_exec="$aghe" '` + CLAUDE_JSON_AWK + String.raw`' "$ag/settings.json" 2>/dev/null
  fi
  if [ -f "$ag/deck-heartbeat.json" ]; then
    mt=$(stat -c %Y "$ag/deck-heartbeat.json" 2>/dev/null || stat -f %m "$ag/deck-heartbeat.json" 2>/dev/null || echo 0)
    printf 'GH\t%s\t%s\n' "$mt" "$(tr -d '\n\r' < "$ag/deck-heartbeat.json")"
  elif [ -d "$ag/log" ]; then
    al=$(ls -t "$ag"/log/cli-*.log 2>/dev/null | head -n 5 | while IFS= read -r lg; do
      grep 'applyAuthResult:' "$lg" 2>/dev/null
    done | tail -n 1)
    if [ -n "$al" ]; then
      em=$(printf '%s\n' "$al" | sed -n 's/.*email=\([^, ]*\).*/\1/p')
      am=$(printf '%s\n' "$al" | sed -n 's/.*authMethod=\([^, ]*\).*/\1/p')
      [ -n "$em$am" ] && printf 'GA\t%s\t%s\n' "$em" "$am"
    fi
  fi
fi
exit 0`

/** → { claude: { [config folder]: { account, heartbeat, apiKey } }, codex, antigravity }. */
export function parseAccountOutput(out) {
  const claude = {}
  let cur = null
  let codex = null
  let antigravity = null
  for (const line of String(out).split('\n')) {
    const tab = line.indexOf('\t')
    const kind = tab < 0 ? line : line.slice(0, tab)
    const rest = tab < 0 ? '' : line.slice(tab + 1)
    if (kind === 'D') {
      cur = claude[rest] = {
        account: null,
        heartbeat: null,
        apiKey: false,
        statusLineInstalled: false,
        modelWindows: {},
        autoCompact: { default: null, models: {} },
        config: false,
      }
    } else if (kind === 'J' && cur) cur.config = true
    else if (kind === 'C' && cur) {
      const [k, ...v] = rest.split('\t')
      cur.account = { ...cur.account, [k]: v.join('\t') }
    } else if (kind === 'H' && cur) {
      const t = rest.indexOf('\t')
      if (t >= 0) {
        const mt = Number(rest.slice(0, t)) || 0
        cur.heartbeat = parseHeartbeat(rest.slice(t + 1), mt * 1000)
      }
    } else if (kind === 'S' && cur) {
      cur.statusLineInstalled = rest === '1'
    } else if (kind === 'M' && cur) {
      const [id, raw] = rest.split('\t')
      const n = Number(raw)
      if (id && n > 0) cur.modelWindows[id] = n
    } else if (kind === 'W' && cur) {
      const [id, raw] = rest.split('\t')
      const n = Number(raw)
      if (n > 0) {
        if (id) cur.autoCompact.models[id] = n
        else cur.autoCompact.default = n
      }
    } else if (kind === 'X') {
      const [authMode, accountId] = rest.split('\t')
      codex = { authMode: authMode || null, accountId: accountId || null }
    } else if (kind === 'G') {
      antigravity = { modelProvider: null, gcpProject: null, email: null, authMethod: null, heartbeat: null, statusLineInstalled: false }
    } else if (kind === 'GM' && antigravity) {
      antigravity.modelProvider = rest || null
    } else if (kind === 'GP' && antigravity) {
      antigravity.gcpProject = rest || null
    } else if (kind === 'GS' && antigravity) {
      antigravity.statusLineInstalled = rest === '1'
    } else if (kind === 'GA' && antigravity) {
      const [email, authMethod] = rest.split('\t')
      antigravity.email = email || null
      antigravity.authMethod = authMethod || null
    } else if (kind === 'GH' && antigravity) {
      const t = rest.indexOf('\t')
      if (t >= 0) {
        const mt = Number(rest.slice(0, t)) || 0
        antigravity.heartbeat = parseAntigravityHeartbeat(rest.slice(t + 1), mt * 1000)
      }
    }
  }
  // A config without a subscription login signs in with an API key (or a gateway token).
  for (const c of Object.values(claude)) {
    c.apiKey = c.config && !c.account?.accountUuid
    delete c.config
  }
  return { claude, codex, antigravity }
}

/**
 * Compact live Workspace Snapshot for handoff: status, diff stat and last 3 commits.
 * Takes no optional locks, so it never collides with the agent's own git commands.
 * args: cwd. Prints nothing when cwd is missing or not inside a Git repository.
 */
export const GIT_SNAPSHOT_SH = String.raw`cd "$1" 2>/dev/null || exit 0
export GIT_OPTIONAL_LOCKS=0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
{
  st=$(git -c core.quotepath=false status --short 2>/dev/null | head -n 40)
  df=$(git -c core.quotepath=false diff HEAD --stat 2>/dev/null || git -c core.quotepath=false diff --stat 2>/dev/null)
  df=$(printf '%s\n' "$df" | head -n 30)
  lg=$(git log --oneline -n 3 2>/dev/null)
  if [ -n "$st" ]; then
    printf 'Status:\n%s\n' "$st"
  else
    printf 'Status: clean\n'
  fi
  [ -n "$df" ] && printf '\nDiff stat:\n%s\n' "$df"
  [ -n "$lg" ] && printf '\nRecent commits:\n%s\n' "$lg"
} | head -c 4096
exit 0`
