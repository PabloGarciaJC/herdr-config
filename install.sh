#!/usr/bin/env bash
# Installs this herdr/Deck setup on a machine (WSL2 + herdr-app already installed).
# Existing files are backed up to ~/.herdr-config-backup-<date> first. Never touches credentials.
# Options: --no-shortcut (skip the Windows desktop shortcut), --playwright (add the Playwright MCP).
set -euo pipefail
cd "$(dirname "$0")"
. ./paths.sh
shortcut=1; playwright=0
for a in "$@"; do
  case "$a" in
    --no-shortcut) shortcut=0 ;;
    --playwright) playwright=1 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

backup="$HOME/.herdr-config-backup-$(date +%Y%m%d-%H%M%S)"
echo "1/6 Copying files (backup of what was there: $backup)"
echo "$ITEMS" | while IFS='|' read -r repo live; do
  [ -n "$repo" ] || continue
  if [ -e "$live" ]; then copy "$live" "$backup/${repo}"; fi
  copy "$repo" "$live"
done
chmod +x "$HOME/.claude/deck-statusline.sh"

echo "2/6 Claude Code statusLine → deck-statusline.sh"
cfg="$HOME/.claude/settings.json"
[ -f "$cfg" ] || echo '{}' > "$cfg"
cp -p "$cfg" "$backup/claude-settings.json" 2>/dev/null || true
tmp=$(mktemp)
jq --arg cmd "$HOME/.claude/deck-statusline.sh" '.statusLine = {type: "command", command: $cmd}' "$cfg" > "$tmp" && mv "$tmp" "$cfg"
# Hook that lets herdr resume the Claude session after a restart (added once).
chmod +x "$HOME/.claude/hooks/herdr-resume.sh"
hook="$HOME/.claude/hooks/herdr-resume.sh"
if ! grep -q 'herdr-resume.sh' "$cfg"; then
  tmp=$(mktemp)
  jq --arg c "$hook" '
    .hooks.SessionStart = ((.hooks.SessionStart // []) + [{hooks: [{type: "command", command: $c, timeout: 10}]}])
    | .hooks.SessionEnd = ((.hooks.SessionEnd // []) + [{hooks: [{type: "command", command: $c, timeout: 10}]}])
  ' "$cfg" > "$tmp" && mv "$tmp" "$cfg"
fi
# Hook that tells Claude which server was authorized from Deck's AGENT panel (added once).
chmod +x "$HOME/.claude/hooks/herdr-ssh-auth.sh"
if ! grep -q 'herdr-ssh-auth.sh' "$cfg"; then
  tmp=$(mktemp)
  jq --arg c "$HOME/.claude/hooks/herdr-ssh-auth.sh" '
    .hooks.UserPromptSubmit = ((.hooks.UserPromptSubmit // []) + [{hooks: [{type: "command", command: $c, timeout: 10}]}])
  ' "$cfg" > "$tmp" && mv "$tmp" "$cfg"
fi

echo "3/6 Fonts (Noto Sans Symbols for ⏵ and ⎿)"
fc-cache -f >/dev/null 2>&1 || true

echo "4/6 CLAUDE_CODE_TMPDIR in ~/.bashrc"
grep -q 'CLAUDE_CODE_TMPDIR' "$HOME/.bashrc" 2>/dev/null || echo 'export CLAUDE_CODE_TMPDIR="$HOME/.claude-tmp"' >> "$HOME/.bashrc"
mkdir -p "$HOME/.claude-tmp"
grep -q 'HERDR_CLAUDE_RESUMED' "$HOME/.bashrc" 2>/dev/null || { echo; cat claude/bashrc-herdr-resume.sh; } >> "$HOME/.bashrc"

if [ "$shortcut" = 1 ] && command -v powershell.exe >/dev/null; then
  echo "5/6 Windows desktop shortcut «herdr»"
  local_app=$(powershell.exe -NoProfile -c '$env:LOCALAPPDATA' | tr -d '\r')
  icodir="$(wslpath "$local_app")/herdr-shortcut"
  mkdir -p "$icodir" && cp windows/herdr.ico "$icodir/herdr.ico"
  distro="${WSL_DISTRO_NAME:-Ubuntu}"
  powershell.exe -NoProfile -c "
    \$s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop') + '\\herdr.lnk');
    \$s.TargetPath = 'C:\\Program Files\\WSL\\wslg.exe';
    \$s.Arguments = '-d $distro --cd ~ -- bash -lc \"exec $HOME/.local/bin/herdr-app\"';
    \$s.IconLocation = '$local_app\\herdr-shortcut\\herdr.ico';
    \$s.Save()" >/dev/null
  # Keep WSL (and herdr-core with its agents) running after the herdr window closes.
  wslcfg="$(wslpath "$(powershell.exe -NoProfile -c '$env:USERPROFILE' | tr -d '\r')")/.wslconfig"
  if [ ! -f "$wslcfg" ]; then
    cp windows/wslconfig "$wslcfg"
    echo "    .wslconfig created: run 'wsl --shutdown' once from Windows to apply it"
  elif ! grep -q 'instanceIdleTimeout' "$wslcfg"; then
    echo "    WARNING: $wslcfg exists; add the lines of windows/wslconfig by hand"
  fi
else
  echo "5/6 Windows shortcut skipped"
fi

if [ "$playwright" = 1 ]; then
  echo "6/6 Playwright MCP (user scope)"
  claude mcp add playwright --scope user -- npx -y @playwright/mcp@0.0.87 --headless --browser chromium
  npx -y @playwright/mcp@0.0.87 install-browser chrome-for-testing
else
  echo "6/6 Playwright MCP skipped (use --playwright)"
fi

echo "Done. Restart herdr-app, then check the mods with: herdr-app check $HERDR/mods/deck"
