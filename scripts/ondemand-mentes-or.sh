#!/usr/bin/env bash
# ANSWERS: Kesz-e idoben az OnDemand negyorankenti mentese, vagy leallt, es senki nem szolt?
#
# ondemand-mentes-or.sh -- reads the last successful `ondemand` line of mentes-cron.log, no LLM, no network but the message.
#
# WHY (barracuda 82373, acrobot 82377): the film scripts exist only in the OnDemand database. mentes-cron.sh writes one line per run,
# and without a reader a stopped backup would first be seen by the Sunday restore probe, up to seven days later.
#
# IT SPEAKS to acrobot (scripts/agent-msg.sh), at most once a day for the same reason:
#   regi        the last successful run is older than 9 hours (two missed runs)
#   soha        there is no successful run in the log at all
#   naplo       the log is missing or cannot be read: an unmeasured backup is not a good one
# A message that did not go out is not counted as said, so the next run tries again.
#
# EXIT 0 fresh; 1 one of the three reasons (said now or already today); 2 the message did not go out.
# Test hooks (env): ONDEMAND_OR_LOG, ONDEMAND_OR_STATE, ONDEMAND_OR_MSG, ONDEMAND_OR_NOW (epoch seconds).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="${ONDEMAND_OR_LOG:-$ROOT/store/backup-work/mentes-cron.log}"
STATE="${ONDEMAND_OR_STATE:-$ROOT/store/backup-work/ondemand-mentes-or.szolt}"
MSG="${ONDEMAND_OR_MSG:-$ROOT/scripts/agent-msg.sh}"
NOW="${ONDEMAND_OR_NOW:-$(date +%s)}"
MAX_AGE_H=9

szol() {  # $1 the reason's word, $2 the sentence
  local today body rc
  today="$(date -d "@$NOW" +%F) $1"
  echo "$(date -Is) $1: $2"
  if [ "$(cat "$STATE" 2>/dev/null)" = "$today" ]; then exit 1; fi
  body="$(mktemp)"
  printf '[ONDEMAND-MENTES] %s\nNaplo: %s. A mentes: bash scripts/mentes-cron.sh ondemand. Ez a jelzes ugyanarra az okra naponta egyszer jon.\n' "$2" "$LOG" > "$body"
  bash "$MSG" acrobot acrobot - < "$body" > /dev/null 2>&1; rc=$?
  rm -f "$body"
  [ "$rc" -eq 0 ] || { echo "$(date -Is) az uzenet nem ment el (rc=$rc), a kovetkezo futas ujra probalja"; exit 2; }
  printf '%s\n' "$today" > "$STATE" || echo "$(date -Is) nem tudom feljegyezni, hogy szoltam: $STATE"
  exit 1
}

# "2026-12-25 04:10:07 +0100 ondemand rc=0 KESZ. ..." (mentes-cron.sh)
LINES="$(cat "$LOG" 2>/dev/null)" || szol naplo "A mentesek naploja nem olvashato, tehat nem tudni, fut-e az OnDemand mentese."
MINE="$(printf '%s\n' "$LINES" | /bin/grep -E '^[0-9-]{10} [0-9:]{8} [+-][0-9]{4} ondemand rc=')"
GOOD="$(printf '%s\n' "$MINE" | /bin/grep -E ' ondemand rc=0( |$)' | tail -1)"
LAST="$(printf '%s\n' "$MINE" | tail -1 | cut -c1-300)"
[ -n "$GOOD" ] || szol soha "Az OnDemand adatbazisanak meg egyetlen sikeres mentese sincs a naploban. Az utolso sora: ${LAST:-nincs ilyen sor}"
AT="$(date -d "$(printf '%s' "$GOOD" | cut -d' ' -f1-3)" +%s 2>/dev/null)" || szol naplo "Az utolso sikeres sor ideje nem olvashato: $(printf '%s' "$GOOD" | cut -c1-120)"
AGE=$((NOW - AT))
if [ "$AGE" -gt $((MAX_AGE_H * 3600)) ]; then
  szol regi "Az OnDemand utolso sikeres mentese $((AGE / 3600)) oras (hatar: $MAX_AGE_H ora). Az utolso sora: $LAST"
fi
rm -f "$STATE"  # fresh again: the next trouble is said at once
echo "$(date -Is) rendben, az utolso sikeres mentes $((AGE / 60)) perces"
