#!/bin/bash
# Marveen - Reggeli napindító
# Trigger: systemd user timer (Linux, <agent>-morning.timer) vagy LaunchAgent
# (macOS), naponta 7:27-kor. Naponta legfeljebb egyszer küld (lásd a guardot).

export PATH="$HOME/.local/bin:$HOME/.bun/bin:/home/linuxbrew/.linuxbrew/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$INSTALL_DIR/store/morning.log"

# ONE OWNER (acrobot 86062, 2026-12-30): when the dashboard's own scheduler runs the briefing (the "reggeli-napindito"
# task), this trigger starts nothing. The session it starts takes the Telegram connection from the main one and asks the
# owner questions in its name. The file and what counts as on are the scheduler's (src/web/scheduled-tasks-io.ts):
# everything but "enabled": false, a damaged file too, because the scheduler runs that one with its defaults.
# No file, or switched off: this script sends, as before. MORNING_FORCE=1 is a person's deliberate re-send, it passes.
OWN_TASK="$HOME/.claude/scheduled-tasks/reggeli-napindito/task-config.json"
if [ "${MORNING_FORCE:-0}" != "1" ] && [ -e "$OWN_TASK" ]; then
  OWN="$(python3 - "$OWN_TASK" <<'PY'
import json, sys
try:
    config = json.load(open(sys.argv[1], encoding="utf-8"))
    print("ki" if isinstance(config, dict) and config.get("enabled") is False else "be")
except (OSError, ValueError):
    print("serult")
PY
)"
  if [ "$OWN" = "be" ] || [ "$OWN" = "serult" ]; then
    echo "=== Reggeli napindító $(date) -- SKIP: a saját ütemezés küldi ($OWN: $OWN_TASK) ===" >> "$LOG"
    exit 0
  fi
fi

CLAUDE="$(command -v claude)"
[ -z "$CLAUDE" ] && echo "ERROR: claude not found on PATH" >&2 && exit 1

# Load config
if [ -f "$INSTALL_DIR/.env" ]; then
  export $(grep -v '^#' "$INSTALL_DIR/.env" | xargs)
fi

CHAT_ID="${ALLOWED_CHAT_ID:-0}"
CALENDAR_ID="${HEARTBEAT_CALENDAR_ID:-primary}"

# Same-day dedup guard: the briefing must go out at most once per calendar
# day no matter how many times the trigger fires (a timer-unit re-activation
# on a systemd user-manager restart, a Persistent= catch-up, or a manual
# re-run). MORNING_FORCE=1 bypasses the guard for deliberate re-sends.
STAMP="$INSTALL_DIR/store/.morning-last-sent"
TODAY="$(date +%F)"
if [ "${MORNING_FORCE:-0}" != "1" ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$TODAY" ]; then
  echo "=== Reggeli napindító $(date) -- SKIP: ma már elküldve (guard: $STAMP) ===" >> "$LOG"
  exit 0
fi

echo "=== Reggeli napindító $(date) ===" >> "$LOG"

cd "$INSTALL_DIR"

if $CLAUDE --dangerously-skip-permissions \
  --channels plugin:telegram@claude-plugins-official \
  -p "Reggeli napindító - készítsd el és küld el Telegramra (chat_id: $CHAT_ID).

1. Email check: search_emails az elmúlt 12 órából, szűrd ki a spam/promo emaileket
2. Naptár: list-events a mai napra a $CALENDAR_ID naptárból (Europe/Budapest timezone)
3. AI hírek: WebSearch \"AI news [tegnapi dátum]\"
4. Küld el Telegramra a reply tool-lal (chat_id: $CHAT_ID)

Tömör, lényegre törő. Ékezetesen írj magyarul." >> "$LOG" 2>&1; then
  echo "$TODAY" > "$STAMP"
fi

echo "=== Kész $(date) ===" >> "$LOG"
