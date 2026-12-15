#!/usr/bin/env bash
# UserPromptSubmit hook: tells Claude which server the person authorized from herdr Deck's AGENT panel
# (Authorize / Revoke, shown only while an ssh terminal is connected). Deck writes the authorization to
# ~/.local/state/herdr-deck/ssh-auth.json and clears it when the ssh ends or on Disconnect / Revoke.
# A session that was told about an authorization is also told when it ends.
set -u
state="$HOME/.local/state/herdr-deck"
input=$(cat)
sid=$(jq -r '.session_id // empty' <<<"$input" 2>/dev/null)
[ -n "$sid" ] || exit 0
seen="$state/ssh-auth-seen/$sid"
host=$(jq -r '.host // empty' "$state/ssh-auth.json" 2>/dev/null)
cwd=$(jq -r '.cwd // empty' "$state/ssh-auth.json" 2>/dev/null)
since=$(jq -r '.since // empty' "$state/ssh-auth.json" 2>/dev/null)

say() { jq -n --arg c "$1" '{hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $c}}'; }

if [ -n "$host" ]; then
  key="$host|$cwd"
  [ "$(cat "$seen" 2>/dev/null)" = "$key" ] && exit 0
  mkdir -p -m 700 "$state/ssh-auth-seen" && printf '%s' "$key" > "$seen"
  say "The user authorized you, from herdr Deck (since $since), to work on the server \`$host\` over ssh: run commands there as \`ssh $host '<command>'\` (their ~/.ssh/config alias and key)${cwd:+, project folder \`$cwd\`}. Read-only commands (logs, files, git status/log/diff, SELECT queries) need no further authorization. Ask the user before anything that changes the server: editing or deleting files, git pull/commit/checkout, installs, restarts, database writes. This covers only \`$host\`; it ends when the user revokes it."
elif [ -f "$seen" ]; then
  old=$(cut -d'|' -f1 "$seen")
  rm -f "$seen"
  say "The user revoked, from herdr Deck, your authorization to work on the server \`$old\` over ssh. Do not run any more commands there unless they authorize it again."
fi
exit 0
