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
# secret made once by an Immich admin (Balazs's list); until it is in the vault the line says so and nothing breaks.
# The key: from the environment, else from the vault's HTTP API with the caller's OWN token, the way
# scripts/pre-pr-review.sh does it (the vault decides per agent and secret id, P0-1). It goes in a header from a
# process substitution: never an argument (`ps`), the disk or the output.
#
# EXIT CODES: 0 the line was written (marked when used >= NAS_WARN); 1 the NAS did not answer or refused the
# key (said as such, never as a number); 3 the vault did not give the key (refused, not stored, no answer: each named).
set -uo pipefail

NAS_WARN=80   # percent; the hosts' threshold in lemez-allapot.sh is 70, the NAS is far bigger and fills slower
IMMICH_BASE="${IMMICH_BASE:-http://100.98.191.44:2283/api}"
SECRET_ID=IMMICH_NAS_STORAGE_API_KEY
INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# --- the key: the environment, else the vault (the same rules as pre-pr-review.sh get_secret) ---------------------
key="${IMMICH_NAS_STORAGE_API_KEY:-}"
if [ -z "$key" ]; then
  if [ -r "$INSTALL_DIR/scripts/lib/dashboard-token.sh" ]; then
    . "$INSTALL_DIR/scripts/lib/dashboard-token.sh"
    TOKEN_FILE="$(dashboard_token_file "$INSTALL_DIR")" || TOKEN_FILE=""
  else
    echo "dashboard-token: scripts/lib/dashboard-token.sh missing, using the shared token" >&2
    TOKEN_FILE="$INSTALL_DIR/store/.dashboard-token"
  fi
  if [ -z "$TOKEN_FILE" ] || [ ! -r "$TOKEN_FILE" ]; then
    echo "NAS: a vault nem kerdezheto: nincs olvashato dashboard-token ehhez a hivohoz"
    exit 3
  fi
  WEB_PORT="${WEB_PORT:-$(grep -E '^WEB_PORT=' "$INSTALL_DIR/.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d ' "')}"
  WEB_PORT="${WEB_PORT:-3420}"
  # the answer and its status in ONE string, in memory: the body is a secret and must not touch the disk
  out="$(curl -s -w $'\n%{http_code}' -H @<(printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")") "http://localhost:${WEB_PORT}/api/vault/$SECRET_ID" 2>/dev/null)" || out=$'\n000'
  code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  case "$code" in
    200) key="$(printf '%s' "$body" | python3 -c "import json,sys; print(json.load(sys.stdin).get('value',''))" 2>/dev/null)" ;;
    404) echo "NAS: a kulcs nincs a vaultban: $SECRET_ID (HTTP 404; egy Immich-admin hozza letre, csak server.storage joggal)"; exit 3 ;;
    000) echo "NAS: a vault nem valaszolt: $SECRET_ID (HTTP 000)"; exit 3 ;;
    *) echo "NAS: a vault megtagadta: $SECRET_ID, HTTP $code (ennek a hivonak nincs ra joga)"; exit 3 ;;
  esac
  if [ -z "$key" ]; then
    echo "NAS: a vault ures erteket adott: $SECRET_ID"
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
