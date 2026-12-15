# herdr: after a restart herdr reopens a kept terminal as a plain shell; if that terminal
# had a Claude session (label set by ~/.claude/hooks/herdr-resume.sh), resume it.
if [ -n "$HC_TERMINAL_ID" ] && [ -z "$HERDR_CLAUDE_RESUMED" ] && command -v hc >/dev/null 2>&1 && command -v jq >/dev/null 2>&1; then
    _herdr_labels=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null | jq -c '.labels // {}')
    _herdr_sid=$(printf '%s' "$_herdr_labels" | jq -r '.["claude.session"] // empty')
    _herdr_cwd=$(printf '%s' "$_herdr_labels" | jq -r '.["claude.cwd"] // empty')
    if [ -n "$_herdr_sid" ]; then
        export HERDR_CLAUDE_RESUMED=1
        [ -d "$_herdr_cwd" ] && cd "$_herdr_cwd"
        # Job control on, so Claude gets its own foreground process group: herdr then sees it as
        # the terminal's program (an agent), not bash still reading this file.
        set -m
        claude --resume "$_herdr_sid"
    fi
    unset _herdr_labels _herdr_sid _herdr_cwd
fi
