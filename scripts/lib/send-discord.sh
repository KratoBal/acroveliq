#!/bin/bash
# send-discord.sh -- an honest DIRECT Discord bot-REST send, the twin of send-telegram.sh.
#
# WHY (Security Baseline B59, acrobot 67182): every fleet alert reached the owner through one
# chain (scheduler, the main agent session, Claude, the Discord channel plugin). A guard whose
# job is to say that this chain is down cannot speak through it. This posts straight to the
# Discord REST API with the bot token, no agent session involved.
#
#   send_discord_message TOKEN CHANNEL_ID TEXT
#     prints the new message id and returns 0 ONLY when curl exited 0, the API answered 2xx AND
#     the answer carries the message id (delivery is the id, not the exit code);
#     returns 1 on transport failure, rejection, a missing id or misuse, with the reason on
#     stderr. The token goes only into the Authorization header (a process substitution, never
#     argv) and is redacted from every error text.
#   discord_bot_token
#     prints DISCORD_BOT_TOKEN from the Discord channel env (DISCORD_ENV_FILE, default
#     ~/.claude/channels/discord/.env), quotes and CR stripped; prints nothing when missing.
#
# State stamps (cooldowns) must be written only after send_discord_message returns 0.
# Mentions are disabled: an alert text never pings anyone.
# This path BYPASSES the fleet's outbound-text gate (the one on the agents' Discord reply tool), so a
# caller's text must keep that gate's rules by hand: no em dash and no " -- ", and no Hungarian suffix
# joined with a hyphen to an English or numeric word (write "12 óra 27 perckor", not "12:27-es").
# The tests of every caller check their own text for the dashes (barracuda, review of #439).
#
# Test hook: DISCORD_API_BASE (default https://discord.com/api/v10).
# Source it, do not execute it:
#   . "$(dirname "$0")/lib/send-discord.sh"

discord_bot_token() {
  local f="${DISCORD_ENV_FILE:-$HOME/.claude/channels/discord/.env}"
  grep -E '^DISCORD_BOT_TOKEN=' "$f" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\r \"'"
}

send_discord_message() {
  if [ "$#" -lt 3 ]; then
    echo "send_discord_message: usage: send_discord_message TOKEN CHANNEL_ID TEXT" >&2
    return 1
  fi
  local token="$1" channel="$2" text="$3"
  if [ -z "$token" ] || [ -z "$channel" ] || [ -z "$text" ]; then
    echo "send_discord_message: empty token/channel/text -- refusing (nothing would be delivered)" >&2
    return 1
  fi
  case "$channel" in
    *[!0-9]*) echo "send_discord_message: the channel id must be numeric: $channel" >&2; return 1 ;;
  esac

  local base="${DISCORD_API_BASE:-https://discord.com/api/v10}" body response curl_exit code id
  # Discord caps content at 2000 characters; a longer body is rejected outright.
  body="$(DISCORD_TEXT="$text" python3 -I -c 'import json, os; print(json.dumps({"content": os.environ["DISCORD_TEXT"][:2000], "allowed_mentions": {"parse": []}}))')" || {
    echo "send_discord_message: could not build the request body" >&2
    return 1
  }
  response="$(printf '%s' "$body" | curl -sS -m 15 -X POST -w '\n%{http_code}' \
    -H @<(printf 'Authorization: Bot %s\n' "$token") -H 'Content-Type: application/json' \
    --data-binary @- "${base%/}/channels/${channel}/messages" 2>&1)"
  curl_exit=$?
  response="${response//${token}/<token>}"
  if [ "$curl_exit" -ne 0 ]; then
    echo "send_discord_message: transport failure (curl exit ${curl_exit}): ${response}" >&2
    return 1
  fi
  code="${response##*$'\n'}"
  response="${response%$'\n'*}"
  case "$code" in
    2??) ;;
    *) echo "send_discord_message: Discord API answered HTTP ${code}: ${response}" >&2; return 1 ;;
  esac
  id="$(printf '%s' "$response" | python3 -I -c 'import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
i = d.get("id") if isinstance(d, dict) else None
if not (isinstance(i, str) and i.isdigit()):
    sys.exit(1)
print(i)')" || {
    echo "send_discord_message: HTTP ${code} but no message id in the answer: ${response}" >&2
    return 1
  }
  echo "$id"
}
