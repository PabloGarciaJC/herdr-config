#!/bin/sh
# Managed by Herdr Deck: records Claude Code statusLine JSON and forwards to any prior command.
umask 077
dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd) || exit 0
tmp="$dir/.deck-heartbeat.tmp.$$"
pub="$dir/.deck-heartbeat.pub.$$"
trap 'rm -f "$tmp" "$pub"' EXIT HUP INT TERM
cat > "$tmp" || exit 0
if [ -s "$tmp" ]; then
  if [ ! -f "$dir/deck-heartbeat.json" ] || grep -Eq '"(five_hour|seven_day)"[[:space:]]*:[[:space:]]*[{][^}]*"used_percentage"[[:space:]]*:[[:space:]]*[0-9]' "$tmp" 2>/dev/null; then
    cp "$tmp" "$pub" 2>/dev/null && mv -f "$pub" "$dir/deck-heartbeat.json" 2>/dev/null
  fi
fi
if [ -f "$dir/deck-statusline-prev.sh" ]; then
  if command -v bash >/dev/null 2>&1; then
    bash "$dir/deck-statusline-prev.sh" < "$tmp"
  else
    sh "$dir/deck-statusline-prev.sh" < "$tmp"
  fi
fi
