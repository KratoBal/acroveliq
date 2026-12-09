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
# free; a person's day is 0.9 percent of that. Not worth a permission for the OS key (`server.storage`, a
# permission_change): a look in the existing disk round is enough, with its own threshold.
#
# HOW: Immich v3.4.2 `GET /server/storage` is not admin-only; an API key needs `server.storage` (the OS key has not
# got it: 403, measured), a SESSION of any user reads it. So it logs in as the OS business account
# (acropora-os@immich.invalid), reads, and logs the session out. Its password is IMMICH_OS_USER_PASSWORD: from the
# environment, else from the vault's HTTP API with the caller's OWN token, the way scripts/pre-pr-review.sh does it
# (the vault decides per agent and secret id, P0-1). The secret and the session never reach an argument (`ps`), the
# disk or the output.
#
# EXIT CODES: 0 the line was written (marked when used >= NAS_WARN); 1 the NAS or its login did not answer (said
# as such, never as a number); 3 the vault did not give the password (refused, not stored, no answer: each named).
set -uo pipefail

NAS_WARN=80   # percent; the hosts' threshold in lemez-allapot.sh is 70, the NAS is far bigger and fills slower
IMMICH_BASE="${IMMICH_BASE:-http://100.98.191.44:2283/api}"
EMAIL="${IMMICH_OS_USER_EMAIL:-acropora-os@immich.invalid}"
SECRET_ID=IMMICH_OS_USER_PASSWORD
INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# --- the password: the environment, else the vault (the same rules as pre-pr-review.sh get_secret) ----------------
password="${IMMICH_OS_USER_PASSWORD:-}"
if [ -z "$password" ]; then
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
    200) password="$(printf '%s' "$body" | python3 -c "import json,sys; print(json.load(sys.stdin).get('value',''))" 2>/dev/null)" ;;
    404) echo "NAS: a jelszo nincs a vaultban: $SECRET_ID (HTTP 404)"; exit 3 ;;
    000) echo "NAS: a vault nem valaszolt: $SECRET_ID (HTTP 000)"; exit 3 ;;
    *) echo "NAS: a vault megtagadta: $SECRET_ID, HTTP $code (ennek a hivonak nincs ra joga)"; exit 3 ;;
  esac
  if [ -z "$password" ]; then
    echo "NAS: a vault ures erteket adott: $SECRET_ID"
    exit 3
  fi
fi

# --- one session: log in, read, log out ---------------------------------------------------------------------------
# the body is built from the environment and goes in on stdin: the password is no argument of any process
out="$(EMAIL="$EMAIL" PW="$password" python3 -c 'import json,os; print(json.dumps({"email": os.environ["EMAIL"], "password": os.environ["PW"]}))' \
  | curl -s -m 15 -w $'\n%{http_code}' -H 'content-type: application/json' --data-binary @- "$IMMICH_BASE/auth/login" 2>/dev/null)" || out=$'\n000'
code="${out##*$'\n'}"
if [ "$code" = "000" ]; then
  echo "NAS: NEM ERHETO EL ($IMMICH_BASE, nincs valasz)"
  exit 1
fi
if [ "$code" != "200" ] && [ "$code" != "201" ]; then
  echo "NAS: a belepes nem sikerult: HTTP $code"
  exit 1
fi
session="$(printf '%s' "${out%$'\n'*}" | python3 -c "import json,sys; print(json.load(sys.stdin).get('accessToken',''))" 2>/dev/null)"
if [ -z "$session" ]; then
  echo "NAS: a belepes valaszaban nincs munkamenet"
  exit 1
fi
auth() { printf 'Authorization: Bearer %s\n' "$session"; }

out="$(curl -s -m 15 -w $'\n%{http_code}' -H @<(auth) "$IMMICH_BASE/server/storage" 2>/dev/null)" || out=$'\n000'
code="${out##*$'\n'}"
# the session is logged out whatever the reading gave
curl -s -m 15 -o /dev/null -X POST -H @<(auth) "$IMMICH_BASE/auth/logout" 2>/dev/null || true

if [ "$code" != "200" ]; then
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
