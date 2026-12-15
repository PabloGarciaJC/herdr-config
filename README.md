# herdr-config

My herdr-app setup: the Deck layout with my own patches (agent panel, context window, conversations,
SYSTEM tab with «Free up space», Git panel tweaks), keys, theme, Claude Code statusLine for Deck,
fonts and the Windows desktop shortcut.

## Install on another machine (WSL2)

Needs: herdr-app in `~/.local/bin/herdr-app`, Claude Code, `jq`, `rsync`.

```sh
git clone https://github.com/PabloGarciaJC/herdr-config.git ~/herdr-config
~/herdr-config/install.sh            # add --playwright for the Playwright MCP, --no-shortcut to skip the .lnk
```

What was there before is backed up to `~/.herdr-config-backup-<date>`.
The 27 factory mods of herdr are not here: herdr installs them itself.

## Keep it up to date

After changing Deck on this machine:

```sh
~/herdr-config/capture.sh && cd ~/herdr-config && git diff
```

Updating Deck from herdr overwrites the patches: re-run `install.sh` (or `git checkout`) to get them back.

## Never in this repo

Credentials and accounts: `~/.claude/.credentials.json`, tokens, `~/.claude.json`. herdr runtime state
(`shared.json`, `telemetry/`, `data/`, sockets).

## Not included

JetBrainsMono Nerd Font (download it from nerdfonts.com if the terminal font is missing).
