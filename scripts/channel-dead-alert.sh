#!/bin/bash
# ANSWERS: is the main session's channel dead AND the dashboard down too, so that no agent and no
# dashboard watchdog can tell the owner? (Security Baseline B59, task b59-orok-crontab, acrobot 67182.)
#
# The ALERT-ONLY twin of channel-watchdog.sh. That script recovers by respawning the main pane and
# its only "alert" is a log line; the dashboard's own watchdog already does the respawn. This one
# never touches a session: it only tells the owner, over the direct Discord bot REST API
# (scripts/lib/send-discord.sh), when the two things that would otherwise report a failure are
# both gone. In the fleet container it runs from crontab every 5 minutes (scripts/crontab/marveen.cron).
#
# It alerts when ALL hold:
#   STALE     store/.channel-keepalive is older than CHANNEL_ALERT_STALE_MIN minutes (default 30),
#             or missing. Its producers: channel-keepalive-probe.sh (cron, every 3 min, touches it
#             only while a channel poller lives under the main session) and the dashboard
#             (on inbound traffic).
#   DASHDOWN  the dashboard gave no HTTP answer at all (any status code, a 401 too, means it
#             runs) on CHANNEL_ALERT_DOWN_TICKS consecutive runs (default 2), so a restart of a
#             few seconds is not an outage.
# At most one alert per CHANNEL_ALERT_COOLDOWN_MIN minutes (default 60). The cooldown stamp is
# written only after Discord answered with a message id: a failed send is retried next run.
#
# Config (env): ALERT_DISCORD_CHANNEL_ID (required to send; without it the alert is a log line),
# the bot token from the Discord channel env (DISCORD_ENV_FILE, default
# ~/.claude/channels/discord/.env).
# Test hooks (env): CHANNEL_ALERT_STATE_DIR, CHANNEL_ALERT_KEEPALIVE_FILE,
# CHANNEL_ALERT_DASHBOARD_URL, DISCORD_API_BASE.
#
# Output: nothing while healthy; one log line per decision otherwise. Always exits 0 (cron).

set -u

INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
STATE_DIR="${CHANNEL_ALERT_STATE_DIR:-$INSTALL_DIR/store}"
KEEPALIVE_FILE="${CHANNEL_ALERT_KEEPALIVE_FILE:-$INSTALL_DIR/store/.channel-keepalive}"
DASHBOARD_URL="${CHANNEL_ALERT_DASHBOARD_URL:-http://localhost:3420/}"
STALE_MIN="${CHANNEL_ALERT_STALE_MIN:-30}"
DOWN_TICKS="${CHANNEL_ALERT_DOWN_TICKS:-2}"
COOLDOWN_MIN="${CHANNEL_ALERT_COOLDOWN_MIN:-60}"
DOWN_COUNT_FILE="$STATE_DIR/.channel-alert-dashboard-down"
ALERT_STAMP="$STATE_DIR/.channel-alert-sent"
LOG_TAG="channel-dead-alert"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') [$LOG_TAG] $*" || true; }

# A malformed number must not turn into "alert always" or "never": fall back to the default.
case "$STALE_MIN" in (''|0|*[!0-9]*) STALE_MIN=30 ;; esac
case "$DOWN_TICKS" in (''|0|*[!0-9]*) DOWN_TICKS=2 ;; esac
case "$COOLDOWN_MIN" in (''|*[!0-9]*) COOLDOWN_MIN=60 ;; esac

mkdir -p "$STATE_DIR" 2>/dev/null || true
now="$(date +%s)"

# --- STALE ---
if [ -f "$KEEPALIVE_FILE" ]; then
  ka="$(stat -c %Y "$KEEPALIVE_FILE" 2>/dev/null || echo 0)"
  age_min=$(( (now - ka) / 60 ))
  ka_text="${age_min} perce nem ad életjelet"
else
  age_min=-1
  ka_text="nem ad életjelet (az életjel fájl hiányzik)"
fi
if [ "$age_min" -ge 0 ] && [ "$age_min" -lt "$STALE_MIN" ]; then
  rm -f "$DOWN_COUNT_FILE" 2>/dev/null || true
  exit 0
fi

# --- DASHDOWN ---
code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$DASHBOARD_URL" 2>/dev/null)"
case "$code" in
  ''|000)
    count="$(cat "$DOWN_COUNT_FILE" 2>/dev/null || echo 0)"
    case "$count" in (''|*[!0-9]*) count=0 ;; esac
    count=$(( count + 1 ))
    echo "$count" > "$DOWN_COUNT_FILE" 2>/dev/null || true
    ;;
  *)
    # The dashboard runs: its own watchdog owns the stale channel (and respawns it).
    # Silent on purpose: this state can last (a quiet channel), and a line every 5 minutes is noise.
    rm -f "$DOWN_COUNT_FILE" 2>/dev/null || true
    exit 0
    ;;
esac
if [ "$count" -lt "$DOWN_TICKS" ]; then
  log "keepalive stale (${age_min} min) and the dashboard does not answer ($count/$DOWN_TICKS runs): waiting one more run"
  exit 0
fi

# --- cooldown ---
last="$(cat "$ALERT_STAMP" 2>/dev/null || echo 0)"
case "$last" in (''|*[!0-9]*) last=0 ;; esac
if [ $(( now - last )) -lt $(( COOLDOWN_MIN * 60 )) ]; then
  log "channel dead and dashboard down, alert already sent $(( (now - last) / 60 )) min ago: within cooldown"
  exit 0
fi

msg="🔴 A flotta fő munkamenetének csatornája ${ka_text}, és a vezérlőpult sem válaszol (${count} egymás utáni mérés). Ilyenkor az ágensek és a vezérlőpult őre sem tud riasztani. Kézi ellenőrzés kell a konténerben: supervisorctl status, tmux ls."

if [ -z "${ALERT_DISCORD_CHANNEL_ID:-}" ]; then
  log "ALERT (no ALERT_DISCORD_CHANNEL_ID, not sent): $msg"
  exit 0
fi
. "$INSTALL_DIR/scripts/lib/send-discord.sh"
token="$(discord_bot_token)"
if [ -z "$token" ]; then
  log "ALERT (no DISCORD_BOT_TOKEN in the Discord channel env, not sent): $msg"
  exit 0
fi
if out="$(send_discord_message "$token" "$ALERT_DISCORD_CHANNEL_ID" "$msg" 2>&1)"; then
  echo "$now" > "$ALERT_STAMP" 2>/dev/null || true
  log "owner alerted via Discord bot REST (message id $out)"
else
  log "ALERT Discord send FAILED, no cooldown stamp, retry next run: $out"
fi
exit 0
