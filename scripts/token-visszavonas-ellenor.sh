#!/usr/bin/env bash
# ANSWERS: is this token still alive? (Security Baseline B60, the incident runbook, acrobot 67162.)
#
# After a token is revoked, the runbook's step is "the OLD value is refused". Clicking "revoke" proves nothing by
# itself; this makes ONE read-only call with the token from a file and says what the service answered:
#
#   200        ELO          the token works
#   401        ELUTASITVA   refused: revoked or invalid (the revocation took effect)
#   403        ELO          the token is valid, it only may not read this path: NOT a revocation
#   anything   NEM MERHETO  no answer, a 5xx or another code: neither alive nor dead is shown
#
# The two kinds whose rotation the fleet can do itself today:
#   coolify     GET <host>/api/v1/applications   default host: the stage machine's Coolify (http://100.88.199.87:8000)
#   dashboard   GET <host>/api/agents             default host: the fleet dashboard (http://localhost:3420)
#
# READ ONLY. The token is read from the file and goes only into the Authorization header (through a process
# substitution, never on the command line); it is never printed.
#
# Usage:
#   bash scripts/token-visszavonas-ellenor.sh <coolify|dashboard> <token file> [--var 200|401] [--host <url>]
# Exit:
#   without --var: 0 when the answer is 200, 401 or 403 (a verdict exists), 2 when not measurable;
#   with --var:    0 when the code is the expected one, 1 when it is another verdict, 2 when not measurable;
#   2 also on bad input.
set -uo pipefail

KIND="${1:-}"; FILE="${2:-}"
shift 2 2>/dev/null || true
EXPECT=""; HOST=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --var) EXPECT="${2:-}"; shift 2 ;;
    --host) HOST="${2:-}"; shift 2 ;;
    *) echo "HIBA: ismeretlen kapcsolo: $1" >&2; exit 2 ;;
  esac
done

case "$KIND" in
  coolify) HOST="${HOST:-http://100.88.199.87:8000}"; PATH_="/api/v1/applications" ;;
  dashboard) HOST="${HOST:-http://localhost:3420}"; PATH_="/api/agents" ;;
  *) echo "HASZNALAT: token-visszavonas-ellenor.sh <coolify|dashboard> <tokenfajl> [--var 200|401] [--host <url>]" >&2; exit 2 ;;
esac
case "$EXPECT" in ""|200|401) ;; *) echo "HIBA: a --var csak 200 vagy 401 lehet" >&2; exit 2 ;; esac
[ -r "$FILE" ] || { echo "HIBA: a tokenfajl nem olvashato: $FILE" >&2; exit 2; }
TOKEN="$(tr -d '\r\n' < "$FILE")"
[ -n "$TOKEN" ] || { echo "HIBA: a tokenfajl ures: $FILE" >&2; exit 2; }

CODE="$(curl -s -o /dev/null -m 15 -w '%{http_code}' \
  -H @<(printf 'Authorization: Bearer %s\n' "$TOKEN") -H 'Accept: application/json' "${HOST%/}${PATH_}" 2>/dev/null)"
CODE="${CODE:-000}"

case "$CODE" in
  200) VERDICT="ELO (a token mukodik)" ;;
  401) VERDICT="ELUTASITVA (visszavont vagy ervenytelen)" ;;
  403) VERDICT="ELO (ervenyes, csak ehhez az uthoz nincs joga: NEM visszavonas)" ;;
  *) VERDICT="NEM MERHETO (nincs valasz, vagy nem 200/401/403)" ;;
esac
echo "$KIND ${HOST%/}${PATH_}: HTTP $CODE -> $VERDICT"

case "$CODE" in 200|401|403) ;; *) exit 2 ;; esac
[ -z "$EXPECT" ] && exit 0
[ "$CODE" = "$EXPECT" ] && exit 0
exit 1
