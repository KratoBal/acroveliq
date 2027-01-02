#!/usr/bin/env bash
# ANSWERS: Megvan-e ma az eles OS es az eles bolt adatbazisanak DELI mentese az eles gepen ES a masolata a stage gepen?
#
# os-del-mentes.sh futtat     the day's SECOND OS point (cron 13:00 through mentes-cron.sh osdel)
# os-del-mentes.sh ellenoriz  the guard (cron 13:50): red when today's midday point is missing
# os-del-mentes.sh futtat bolt | ellenoriz bolt   the same for the shop's database (cron 13:20 and 13:55, kind `boltdel`)
#
# WHY (D12, Balazs 2026-12-06 20:15:59 UTC, Eldontendo thread msg 1579229942971900056; card 31f77220,
# B37 section 4, level 1): OS RPO 12 hours instead of 24. The morning point is the 03:30 daily backup
# (napi-adatbazis-mentes); this adds a midday one on the SAME fleet path: fleet-gate backup-db ... del on the
# production host (<date>-del.dump beside <date>.dump, #487), then backup-sum/get/put to the stage host's
# tavoli/ copy, which keeps it only when its sha256 is the source's. No host change, no new secret: the root
# timer acropora-postgres-backup (03:06) and the NAS are untouched, and the 14-day retention is the gate's
# backup-prune (it counts *-del.dump as a dump).
#
# THE SHOP TOO (opening sheet, H3; 2027-01-02): one point a day would lose a day of orders. Same path, same rules, the
# gate already lists its database; only the name, the kind in the log and the words of the alert differ.
#
# It runs from cron, not from an agent session, for the reason in mentes-cron.sh: a backup must not depend
# on a running, credited agent.
#
# futtat: one result line last, read by the guard and kept in store/backup-work/mentes-cron.log:
#   KESZ. del <date>: eles <bytes> bajt toc <n>, stage <bytes> bajt, sha256 <first 12>; szabad: eles <GiB> GiB, stage <GiB> GiB
#   FAIL: <which step> (exit 1)
# A second run the same day dumps nothing (the gate reports the good file) and finds the stage copy already
# there: that is KESZ too, with "masolat: mar megvolt".
#
# ellenoriz: asks the production gate for today's midday file (backup-sum ... del) AND finds today's KESZ line
# of futtat in mentes-cron.log (the gate alone cannot show the stage copy: tavoli/ is not readable through it).
# Either missing: one alert to the fleet thread over the direct Discord bot REST path (scripts/lib/send-discord.sh,
# as the B59 guards) and exit 1. Both present: one log line, exit 0.
#
# Test hooks (env): OS_DEL_LOG (the mentes-cron.log to read), OS_DEL_DAY (today, YYYY-MM-DD), DISCORD_API_BASE.
set -uo pipefail

HERE=$(dirname "$(readlink -f "$0")")
ROOT=$(dirname "$HERE")
ELES_GEP=fleet@162.55.216.28
STAGE_GEP=fleet@100.88.199.87
# the database as the gate lists it (DUMP_TARGETS on acropora-prod-01); KIND is its name in mentes-cron.sh and in the log
case "${2:-os}" in
  os)   KEY=iwm34jaqp9xmwb72qkrqkwhy; DB=acropora; DB_USER=acropora; KIND=osdel; NEV="Az OS adatbázis déli mentése (D12, RPO 12 óra)" ;;
  bolt) KEY=xdfswedgxuehokvymhjotpfs; DB=medusa; DB_USER=postgres; KIND=boltdel; NEV="Az éles bolt adatbázisának déli mentése" ;;
  *) echo "hasznalat: os-del-mentes.sh futtat|ellenoriz [os|bolt]" >&2; exit 2 ;;
esac
SSH_KEY=/home/marveen/.ssh/id_ed25519_acropora_monitor
SSH_PIN=(-o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$HERE/host/known_hosts" -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 -o BatchMode=yes -o ConnectTimeout=15)
LOG="${OS_DEL_LOG:-$ROOT/store/backup-work/mentes-cron.log}"
DAY="${OS_DEL_DAY:-$(date +%F)}"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

eles() { ssh -i "$SSH_KEY" "${SSH_PIN[@]}" "$ELES_GEP" "$@"; }
stage() { ssh -i "$SSH_KEY" "${SSH_PIN[@]}" "$STAGE_GEP" "$@"; }
fail() { echo "FAIL: $*"; exit 1; }
# the free GiB of / from a `df -P` answer (the backups live under ~fleet, on /), one decimal
free_gib() { awk '$NF == "/" { printf "%.1f", $4 / 1048576; f = 1 } END { if (!f) printf "?" }' "$1"; }

futtat() {
  echo "== 1/3  Deli dump az eles gepen ($DAY-del.dump)"
  eles backup-db "$KEY" "$DB" "$DB_USER" del > "$WORK/db.txt" 2> "$WORK/db.err" \
    || fail "a backup-db del nem sikerult: $(head -c 300 "$WORK/db.err")"
  read -r db_name db_bytes db_toc < "$WORK/db.txt"
  [ "$db_name" = "$DB" ] && [[ "${db_bytes:-}" =~ ^[0-9]+$ ]] && [[ "${db_toc:-}" =~ ^[1-9][0-9]*$ ]] \
    || fail "a backup-db valasza nem <db> <bajt> <toc>: $(head -c 200 "$WORK/db.txt")"
  cat "$WORK/db.err" "$WORK/db.txt"

  echo "== 2/3  Kereszt-masolat a stage gepre"
  eles backup-sum dump "$DB" "$DAY" del > "$WORK/sum.txt" 2> "$WORK/sum.err" \
    || fail "a backup-sum nem sikerult: $(head -c 300 "$WORK/sum.err")"
  read -r sha sum_bytes < "$WORK/sum.txt"
  [[ "${sha:-}" =~ ^[0-9a-f]{64}$ ]] && [ "${sum_bytes:-}" = "$db_bytes" ] \
    || fail "a backup-sum valasza nem a dump sha256-ja es merete ($db_bytes): $(head -c 200 "$WORK/sum.txt")"
  eles backup-get dump "$DB" "$DAY" del 2> "$WORK/get.err" \
    | stage backup-put dump "$DB" "$DAY" del "$sha" > "$WORK/put.txt" 2> "$WORK/put.err"
  rc=("${PIPESTATUS[@]}")
  if [ "${rc[1]}" -eq 0 ]; then
    read -r put_what put_bytes < "$WORK/put.txt"
    [ "${put_what:-}" = "dump:$DB" ] && [ "${put_bytes:-}" = "$db_bytes" ] \
      || fail "a stage masolat merete nem a forrase ($db_bytes): $(head -c 200 "$WORK/put.txt")"
    masolat="stage $put_bytes bajt"
  elif grep -q 'már létezik' "$WORK/put.err"; then
    # a second run the same day: the stage kept the first copy, and it kept it only on a matching sha256
    masolat="stage masolat: mar megvolt"
  else
    fail "a stage masolat nem keszult el (get rc ${rc[0]}, put rc ${rc[1]}): $(cat "$WORK/get.err" "$WORK/put.err" | head -c 300 | tr '\n' ' ')"
  fi
  echo "   $masolat"

  echo "== 3/3  Szabad hely mindket gepen"
  eles df -P > "$WORK/df-eles.txt" 2>&1 || echo "   az eles df nem valaszolt"
  stage df -P > "$WORK/df-stage.txt" 2>&1 || echo "   a stage df nem valaszolt"
  echo "KESZ. del $DAY: eles $db_bytes bajt toc $db_toc, $masolat, sha256 ${sha:0:12}; szabad: eles $(free_gib "$WORK/df-eles.txt") GiB, stage $(free_gib "$WORK/df-stage.txt") GiB"
}

riaszt() {
  local msg="$1"
  echo "$(date '+%Y-%m-%d %H:%M:%S') [os-del-mentes] PIROS: $msg"
  if [ -z "${ALERT_DISCORD_CHANNEL_ID:-}" ]; then
    echo "$(date '+%Y-%m-%d %H:%M:%S') [os-del-mentes] nincs ALERT_DISCORD_CHANNEL_ID, a riasztas csak naplosor"
    return
  fi
  . "$HERE/lib/send-discord.sh"
  local token out
  token="$(discord_bot_token)"
  [ -n "$token" ] || { echo "$(date '+%Y-%m-%d %H:%M:%S') [os-del-mentes] nincs DISCORD_BOT_TOKEN, a riasztas nem ment ki"; return; }
  if out="$(send_discord_message "$token" "$ALERT_DISCORD_CHANNEL_ID" "🔴 $msg" 2>&1)"; then
    echo "$(date '+%Y-%m-%d %H:%M:%S') [os-del-mentes] riasztas kiment (uzenet $out)"
  else
    echo "$(date '+%Y-%m-%d %H:%M:%S') [os-del-mentes] a riasztas kuldese NEM sikerult: $out"
  fi
}

ellenoriz() {
  local hibak=()
  if eles backup-sum dump "$DB" "$DAY" del > "$WORK/sum.txt" 2> "$WORK/sum.err"; then
    read -r sha bytes < "$WORK/sum.txt"
    [[ "${sha:-}" =~ ^[0-9a-f]{64}$ ]] && [[ "${bytes:-}" =~ ^[1-9][0-9]*$ ]] \
      || hibak+=("az éles kapu válasza a déli mentésről értelmezhetetlen")
  elif grep -q 'nincs ilyen mentés' "$WORK/sum.err"; then
    hibak+=("az éles gépen nincs meg a mai déli mentés ($DAY-del.dump)")
  else
    hibak+=("az éles kapu nem válaszolt a déli mentésről: $(head -c 200 "$WORK/sum.err" | tr '\n' ' ')")
  fi
  # today's result line of futtat, as mentes-cron.sh logs it: "<date> <time> <zone> <kind> rc=0 KESZ. del <DAY>: ..."
  grep -E "^$DAY [0-9:]+ [+-][0-9]{4} $KIND rc=0 KESZ\. del $DAY: " "$LOG" > "$WORK/kesz.txt" 2>/dev/null
  [ -s "$WORK/kesz.txt" ] || hibak+=("a déli futás mai KESZ sora hiányzik a mentési naplóból, a stage másolat nem igazolt")
  if [ "${#hibak[@]}" -gt 0 ]; then
    local s
    s=$(printf '%s; ' "${hibak[@]}")
    riaszt "$NEV ma nem teljes: ${s%; }. Kézi futtatás a konténerben: scripts/mentes-cron.sh $KIND"
    exit 1
  fi
  echo "$(date '+%Y-%m-%d %H:%M:%S') [os-del-mentes] rendben: $(tail -1 "$WORK/kesz.txt" | sed "s/^.* $KIND rc=0 //")"
}

case "${1:-}" in
  futtat) futtat ;;
  ellenoriz) ellenoriz ;;
  *) echo "hasznalat: os-del-mentes.sh futtat|ellenoriz [os|bolt]" >&2; exit 2 ;;
esac
