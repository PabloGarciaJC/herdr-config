# Shared list of what this repo carries. Sourced by capture.sh and install.sh.
# Each entry: <path in repo>|<live path>. Folders are copied whole, minus *.bak* files.
HERDR="$HOME/.config/herdr-app"
ITEMS="
herdr-app/mods/deck|$HERDR/mods/deck
herdr-app/mods/deck-git|$HERDR/mods/deck-git
herdr-app/mods/deck-browser|$HERDR/mods/deck-browser
herdr-app/mods/open-links|$HERDR/mods/open-links
herdr-app/layouts/deck.json|$HERDR/layouts/deck.json
herdr-app/layouts/deck.svg|$HERDR/layouts/deck.svg
herdr-app/layouts/.state/deck.json|$HERDR/layouts/.state/deck.json
herdr-app/themes/deck.json|$HERDR/themes/deck.json
herdr-app/themes/deck-light.json|$HERDR/themes/deck-light.json
herdr-app/keys.json|$HERDR/keys.json
herdr-app/settings.json|$HERDR/settings.json
claude/deck-statusline.sh|$HOME/.claude/deck-statusline.sh
claude/herdr-resume.sh|$HOME/.claude/hooks/herdr-resume.sh
claude/herdr-ssh-auth.sh|$HOME/.claude/hooks/herdr-ssh-auth.sh
fonts/NotoSansSymbols2-Regular.ttf|$HOME/.local/share/fonts/NotoSansSymbols2-Regular.ttf
fonts/NotoSansSymbols-Variable.ttf|$HOME/.local/share/fonts/NotoSansSymbols-Variable.ttf
fonts/OFL.txt|$HOME/.local/share/fonts/OFL.txt
"

# copy <from> <to>: a file, or a folder without *.bak* files and node_modules.
copy() {
  if [ -d "$1" ]; then
    mkdir -p "$2"
    rsync -a --delete --exclude '*.bak*' --exclude 'node_modules' "$1/" "$2/"
  elif [ -f "$1" ]; then
    mkdir -p "$(dirname "$2")"
    cp -p "$1" "$2"
  else
    echo "  skip (missing): $1" >&2
  fi
}
