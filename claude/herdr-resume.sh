#!/bin/sh
# Stores the Claude session id on its herdr terminal (labels claude.session / claude.cwd),
# so the shell herdr opens after a restart can resume it (see ~/.bashrc).
[ -n "$HC_TERMINAL_ID" ] || exit 0
command -v hc >/dev/null 2>&1 || exit 0
command -v jq >/dev/null 2>&1 || exit 0
input=$(cat)
event=$(printf '%s' "$input" | jq -r '.hook_event_name // empty')
case "$event" in
  SessionStart)
    sid=$(printf '%s' "$input" | jq -r '.session_id // empty')
    cwd=$(printf '%s' "$input" | jq -r '.cwd // empty')
    [ -n "$sid" ] && hc label "$HC_TERMINAL_ID" "claude.session=$sid" "claude.cwd=$cwd" >/dev/null 2>&1
    ;;
  SessionEnd)
    # Only a deliberate exit forgets the session; a kill or shutdown keeps it for recovery.
    reason=$(printf '%s' "$input" | jq -r '.reason // empty')
    case "$reason" in
      logout|prompt_input_exit) hc label "$HC_TERMINAL_ID" claude.session= claude.cwd= >/dev/null 2>&1 ;;
    esac
    ;;
esac
exit 0
