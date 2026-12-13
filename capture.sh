#!/usr/bin/env bash
# Copies the live herdr/Deck setup of this machine into the repo. Run it after changing Deck,
# then review with `git diff` and commit.
set -euo pipefail
cd "$(dirname "$0")"
. ./paths.sh
echo "$ITEMS" | while IFS='|' read -r repo live; do
  [ -n "$repo" ] || continue
  copy "$live" "$repo"
done
# Windows desktop shortcut icon.
ico=$(wslpath "$(powershell.exe -NoProfile -c '$env:LOCALAPPDATA' | tr -d '\r')")/herdr-shortcut/herdr.ico
[ -f "$ico" ] && copy "$ico" windows/herdr.ico
echo "Captured. Review with: git status && git diff"
