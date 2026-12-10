#!/usr/bin/env bash
# ANSWERS: Mennyi hely van a NAS-on, azon a lemezen, ahova az Immich konyvtar (a Mediatar kepei es videoi) kerul?
#
# nas-tarhely.sh -- the live NAS Immich library disk: size, used percent, free space. Read only.
# Called by lemez-allapot.sh (the twice-daily disk look); runs alone too:
#
#   bash /home/marveen/marveen/scripts/nas-tarhely.sh
#
# WHY (task os-flotta-nas-lemez-figyelo, card 3c51d89f, acrobot 69819/69821): the Mediatar video upload is on in
# live since 2026-12-09 18:03, up to 4 GiB a video and 20 GiB a person a day, plus Immich's transcoded copy (about
# 17 percent, murena's measurement). The OS checks only its own chunk volume before an upload, never the NAS, so a
# full NAS shows only at the END of an upload. Measured 2026-12-09 22:4x: 7133.8 GiB, 64.72 percent used, 2516.9 GiB
# free; a person's day is 0.9 percent of that. A look in the existing disk round is enough, with its own threshold.
#
# HOW: Immich v3.4.2 `GET /server/storage` with an API key of its OWN that has ONLY `server.storage`
# (IMMICH_NAS_STORAGE_API_KEY). Not the OS key (it would need that right added, and it reads the library), and not a
# session: the business account's password opens the whole library twice a day, and the uploader's session owns
# every OS upload and could delete them all (barracuda 69828, nautilus 69831, acrobot 69832). The key is a separate
# secret made once by an Immich admin (Balazs's list); until it exists the line says so and nothing breaks.
# The key: from the environment, else from a FILE (IMMICH_NAS_STORAGE_API_KEY_FILE, by default
# store/.immich-nas-storage-key, mode 600). NOT from the vault's HTTP API: the access matrix's closed vault list holds
# stage ids only and grows with no live secret (P0-1 preflight 2026-12-10, acrobot 69889), so a vault read here would
# be refused once the matrix enforces. It goes in a header from a process substitution: never an argument (`ps`), the
# output or another file.
#
# EXIT CODES: 0 the line was written (marked when used >= NAS_WARN); 1 the NAS did not answer or refused the
# key (said as such, never as a number); 3 no key (the file is missing, unreadable or empty: each named).
set -uo pipefail

NAS_WARN=80   # percent; the hosts' threshold in lemez-allapot.sh is 70, the NAS is far bigger and fills slower
IMMICH_BASE="${IMMICH_BASE:-http://100.98.191.44:2283/api}"
INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# --- the key: the environment, else its file ------------------------------------------------------------------
key="${IMMICH_NAS_STORAGE_API_KEY:-}"
if [ -z "$key" ]; then
  KEY_FILE="${IMMICH_NAS_STORAGE_API_KEY_FILE:-$INSTALL_DIR/store/.immich-nas-storage-key}"
  if [ ! -e "$KEY_FILE" ]; then
    echo "NAS: a kulcs nincs: $KEY_FILE (egy Immich-admin hozza letre, csak server.storage joggal, 600-as fajlba)"
    exit 3
  fi
  if [ ! -r "$KEY_FILE" ]; then
    echo "NAS: a kulcsfajl nem olvashato ennek a hivonak: $KEY_FILE"
    exit 3
  fi
  # a key file anybody but its owner can read is a mistake of the hand that made it (barracuda on #514): said, not refused
  mode="$(stat -c %a "$KEY_FILE" 2>/dev/null)"
  if [ -n "$mode" ] && (( 8#$mode & 8#077 )); then
    echo "NAS: FIGYELEM: a kulcsfajl jogai $mode, nem 600 (csak a tulajdonose legyen): $KEY_FILE"
  fi
  key="$(tr -d '[:space:]' < "$KEY_FILE")"
  if [ -z "$key" ]; then
    echo "NAS: a kulcsfajl ures: $KEY_FILE"
    exit 3
  fi
fi

# --- one read with the key: no session to open or close ---------------------------------------------------------
out="$(curl -s -m 15 -w $'\n%{http_code}' -H @<(printf 'x-api-key: %s\n' "$key") "$IMMICH_BASE/server/storage" 2>/dev/null)" || out=$'\n000'
code="${out##*$'\n'}"
if [ "$code" = "000" ]; then
  echo "NAS: NEM ERHETO EL ($IMMICH_BASE, nincs valasz)"
  exit 1
fi
if [ "$code" != "200" ]; then
  # a 401/403 here is the KEY (revoked, or without server.storage), not the disk
  echo "NAS: a tarhely nem olvashato: HTTP $code"
  exit 1
fi
printf '%s' "${out%$'\n'*}" | NAS_WARN="$NAS_WARN" python3 -c '
import json, os, sys
s = json.load(sys.stdin)
gib = lambda n: "%.1f GiB" % (n / 2**30)
pct = float(s["diskUsagePercentage"])
print("NAS (Immich konyvtar): %s, foglalt %s (%.2f%%), szabad %s" % (gib(s["diskSizeRaw"]), gib(s["diskUseRaw"]), pct, gib(s["diskAvailableRaw"])))
warn = int(os.environ["NAS_WARN"])
if pct >= warn:
    print("   >>> %d SZAZALEK, A NAS KUSZOB (%d) FOLOTT <<<" % (int(pct), warn))
'
