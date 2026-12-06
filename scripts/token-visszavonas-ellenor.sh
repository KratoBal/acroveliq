#!/usr/bin/env bash
# ANSWERS: is this token still alive? (Security Baseline B60, the incident runbook, acrobot 67162 and 67280.)
#
# After a token is revoked, the runbook's step is "the OLD value is refused". Clicking "revoke" proves nothing by
# itself; this makes ONE read-only call with the token from a file and says what the service answered:
#
#   ELO          the token works (200)
#   ELUTASITVA   refused: revoked or invalid, the revocation took effect (401; Google: also 400 invalid_grant)
#   ELO          403: the token is valid, it only may not read this path: NOT a revocation
#   NEM MERHETO  no answer, a 5xx or another code: neither alive nor dead is shown
#
# The kinds, each with its one read-only call (measured 2026-12-06 with a made-up token: github, stripe,
# discord, a well-formed telegram token and a google client all answered 401):
#   coolify     GET <host>/api/v1/applications   Bearer   default host: the stage Coolify (http://100.88.199.87:8000)
#   dashboard   GET <host>/api/agents            Bearer   default host: the fleet dashboard (http://localhost:3420)
#   github      GET <host>/user                  Bearer   default host: https://api.github.com (one call of the IP's
#               unauthenticated budget for a refused token; ask /rate_limit first when measuring many)
#   stripe      GET <host>/v1/balance            Bearer   default host: https://api.stripe.com (a restricted key
#               without the balance right answers 403: alive)
#   discord     GET <host>/users/@me             Bot      default host: https://discord.com/api/v10
#   telegram    GET <host>/bot<token>/getMe      in the path, so it goes through curl's config input, never argv;
#               default host: https://api.telegram.org. A token that is not even shaped like one answers 404:
#               NEM MERHETO, not a revocation.
#   google-refresh  POST <host>/token  grant_type=refresh_token   default host: https://oauth2.googleapis.com
#               The token file holds the refresh token; --client-id and --client-secret-file name the OAuth client.
#               All three go in the body from stdin. 400 invalid_grant = the refresh token is refused. 401
#               invalid_client is NOT MEASURABLE here: the CLIENT was refused, so the refresh token was never asked
#               (a mistyped client secret must not read as a revoked token). A 200 carries a fresh access token: it
#               is read for nothing and never printed.
#   google-client   the same call, but the token file holds the OAuth CLIENT SECRET (after "Reset secret"): a
#               made-up refresh token goes with it, so 401 invalid_client = the secret is refused, and 400
#               invalid_grant = the client (and so the secret) is accepted: alive.
#   THE GOOGLE KINDS NEED A CONTROL TO PROVE A REVOCATION (barracuda, review of #447): Google answers an UNKNOWN client id
#   with the same 401 invalid_client as a refused secret, and a refresh token asked with the wrong (existing) client may be
#   refused although alive. So with --var 401 both google kinds require --kontroll <file>: the NEW value (google-client:
#   the new secret; google-refresh: the new refresh token), asked first with the same client. Only when the control is ELO
#   is the old value asked; a control that is not ELO makes the result NEM MERHETO (exit 2): a mistyped or wrong client
#   fails on the control, never on the evidence.
#
# READ ONLY. The token is read from the file and goes only into a header (through a process substitution) or curl's
# config/body input from stdin, never on the command line; it is never printed.
#
# Usage:
#   bash scripts/token-visszavonas-ellenor.sh <kind> <token file> [--var 200|401] [--host <url>]
#                                             [--client-id <id>] [--client-secret-file <file>]   (google-refresh)
#                                             [--kontroll <file of the NEW value>]   (google kinds, required with --var 401)
# Exit:
#   without --var: 0 when the verdict is ELO or ELUTASITVA, 2 when not measurable;
#   with --var:    0 when the verdict is the expected one (200 = ELO, 401 = ELUTASITVA), 1 when it is the other,
#                  2 when not measurable;
#   2 also on bad input.
set -uo pipefail

KIND="${1:-}"; FILE="${2:-}"
shift 2 2>/dev/null || true
EXPECT=""; HOST=""; CLIENT_ID=""; CLIENT_SECRET_FILE=""; KONTROLL=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --var) EXPECT="${2:-}"; shift 2 ;;
    --host) HOST="${2:-}"; shift 2 ;;
    --client-id) CLIENT_ID="${2:-}"; shift 2 ;;
    --client-secret-file) CLIENT_SECRET_FILE="${2:-}"; shift 2 ;;
    --kontroll) KONTROLL="${2:-}"; shift 2 ;;
    *) echo "HIBA: ismeretlen kapcsolo: $1" >&2; exit 2 ;;
  esac
done

USAGE="HASZNALAT: token-visszavonas-ellenor.sh <coolify|dashboard|github|stripe|discord|telegram|google-refresh|google-client> <tokenfajl> [--var 200|401] [--host <url>] [--client-id <id> --client-secret-file <fajl>] [--kontroll <az UJ ertek fajlja>]"
SCHEME="Bearer"
case "$KIND" in
  coolify) HOST="${HOST:-http://100.88.199.87:8000}"; PATH_="/api/v1/applications" ;;
  dashboard) HOST="${HOST:-http://localhost:3420}"; PATH_="/api/agents" ;;
  github) HOST="${HOST:-https://api.github.com}"; PATH_="/user" ;;
  stripe) HOST="${HOST:-https://api.stripe.com}"; PATH_="/v1/balance" ;;
  discord) HOST="${HOST:-https://discord.com/api/v10}"; PATH_="/users/@me"; SCHEME="Bot" ;;
  telegram) HOST="${HOST:-https://api.telegram.org}"; PATH_="/bot<token>/getMe" ;;
  google-refresh|google-client) HOST="${HOST:-https://oauth2.googleapis.com}"; PATH_="/token" ;;
  *) echo "$USAGE" >&2; exit 2 ;;
esac
case "$EXPECT" in ""|200|401) ;; *) echo "HIBA: a --var csak 200 vagy 401 lehet" >&2; exit 2 ;; esac
[ -r "$FILE" ] || { echo "HIBA: a tokenfajl nem olvashato: $FILE" >&2; exit 2; }
TOKEN="$(tr -d '\r\n' < "$FILE")"
[ -n "$TOKEN" ] || { echo "HIBA: a tokenfajl ures: $FILE" >&2; exit 2; }
URL="${HOST%/}${PATH_}"
case "$KIND" in
  google-refresh|google-client)
    if [ "$EXPECT" = 401 ] && [ -z "$KONTROLL" ]; then
      echo "HIBA: a $KIND fajtanal a visszavonas bizonyitasahoz (--var 401) --kontroll kell: az UJ ertek fajlja, ugyanazzal a klienssel. Nelkule egy elgepelt kliens-azonosito is ELUTASITVA-t adna." >&2
      exit 2
    fi
    if [ -n "$KONTROLL" ] && [ ! -r "$KONTROLL" ]; then echo "HIBA: a kontroll fajlja nem olvashato: $KONTROLL" >&2; exit 2; fi
    ;;
  *) [ -z "$KONTROLL" ] || { echo "HIBA: a --kontroll csak a google-refresh es a google-client fajtanal ertelmezett" >&2; exit 2; } ;;
esac

# google_call <refresh token> <client secret>: one POST to the token endpoint; sets CODE and BODY (the error name only:
# a 200 body is an access token and goes nowhere). The whole form body from stdin, url-encoded in python: no secret on
# the command line.
google_call() {
  local resp
  resp="$(TOK="$1" CID="$CLIENT_ID" SEC="$2" python3 -I -c 'import os, urllib.parse
print(urllib.parse.urlencode({"grant_type": "refresh_token", "client_id": os.environ["CID"], "client_secret": os.environ["SEC"], "refresh_token": os.environ["TOK"]}), end="")' \
    | curl -s -m 15 -w '\n%{http_code}' -H 'Content-Type: application/x-www-form-urlencoded' --data-binary @- "$URL" 2>/dev/null)"
  CODE="${resp##*$'\n'}"
  BODY="$(printf '%s' "${resp%$'\n'*}" | python3 -I -c 'import json, sys
try:
    e = json.load(sys.stdin).get("error", "")
except Exception:
    e = ""
print(e if isinstance(e, str) and e.replace("_", "").isalnum() else "")' 2>/dev/null)"
  CODE="${CODE:-000}"
}

# classify: VERDICT_CLASS (ELO, ELUTASITVA or empty = not measurable) and VERDICT from KIND, CODE, BODY
classify() {
  VERDICT_CLASS=""
  case "$KIND:$CODE:$BODY" in
    google-refresh:200:*) VERDICT_CLASS=ELO; VERDICT="ELO (a refresh token mukodik)" ;;
    google-refresh:400:invalid_grant) VERDICT_CLASS=ELUTASITVA; VERDICT="ELUTASITVA (a refresh token visszavont vagy ervenytelen: invalid_grant)" ;;
    google-refresh:401:*) VERDICT="NEM MERHETO (a KLIENS elutasitva: ${BODY:-invalid_client}; a refresh tokenig nem jutott el, a kliens-titkot nezd meg)" ;;
    google-refresh:*) VERDICT="NEM MERHETO (HTTP $CODE${BODY:+, $BODY})" ;;
    google-client:400:invalid_grant) VERDICT_CLASS=ELO; VERDICT="ELO (a kliens es a titka elfogadva; a kitalalt refresh tokent utasitotta el)" ;;
    google-client:401:*) VERDICT_CLASS=ELUTASITVA; VERDICT="ELUTASITVA (a kliens-titok visszavont vagy ervenytelen: ${BODY:-invalid_client})" ;;
    google-client:*) VERDICT="NEM MERHETO (HTTP $CODE${BODY:+, $BODY})" ;;
    *:200:*) VERDICT_CLASS=ELO; VERDICT="ELO (a token mukodik)" ;;
    *:401:*) VERDICT_CLASS=ELUTASITVA; VERDICT="ELUTASITVA (visszavont vagy ervenytelen)" ;;
    *:403:*) VERDICT_CLASS=ELO; VERDICT="ELO (ervenyes, csak ehhez az uthoz nincs joga: NEM visszavonas)" ;;
    telegram:404:*) VERDICT="NEM MERHETO (404: a token alakja sem tokene, nem visszavonas)" ;;
    *) VERDICT="NEM MERHETO (nincs valasz, vagy nem 200/401/403)" ;;
  esac
}

BODY=""
case "$KIND" in
  telegram)
    # the token is part of the URL: it goes in curl's config from stdin, so it is neither argv nor output
    CODE="$(printf 'url = "%s/bot%s/getMe"\n' "${HOST%/}" "$TOKEN" | curl -s -o /dev/null -m 15 -w '%{http_code}' -K - 2>/dev/null)"
    ;;
  google-refresh|google-client)
    [ -n "$CLIENT_ID" ] || { echo "HIBA: a $KIND fajtahoz --client-id kell" >&2; exit 2; }
    if [ "$KIND" = google-client ]; then
      # the file is the client secret; the refresh token is made up on purpose: only the client check is asked
      SECRET="$TOKEN"; TOKEN="nem-letezo-refresh-token"
    else
      [ -r "$CLIENT_SECRET_FILE" ] || { echo "HIBA: a kliens-titok fajlja nem olvashato: ${CLIENT_SECRET_FILE:-(nincs megadva)}" >&2; exit 2; }
      SECRET="$(tr -d '\r\n' < "$CLIENT_SECRET_FILE")"
    fi
    if [ -n "$KONTROLL" ]; then
      # the control first: the NEW value with the same client must be alive, or nothing is proven
      CTRL="$(tr -d '\r\n' < "$KONTROLL")"
      if [ "$KIND" = google-client ]; then google_call "$TOKEN" "$CTRL"; else google_call "$CTRL" "$SECRET"; fi
      unset CTRL
      classify
      echo "$KIND kontroll (az uj ertek, ugyanazzal a klienssel): HTTP $CODE -> $VERDICT"
      if [ "$VERDICT_CLASS" != ELO ]; then
        echo "$KIND ${HOST%/}${PATH_}: NEM MERHETO (a kontroll nem ELO: a kliens-azonosito, a kliens-titok vagy az uj ertek rossz; a regi erteket nem kerdeztem)"
        exit 2
      fi
    fi
    google_call "$TOKEN" "$SECRET"
    unset SECRET
    ;;
  *)
    CODE="$(curl -s -o /dev/null -m 15 -w '%{http_code}' \
      -H @<(printf 'Authorization: %s %s\n' "$SCHEME" "$TOKEN") -H 'Accept: application/json' "$URL" 2>/dev/null)"
    ;;
esac
CODE="${CODE:-000}"
unset TOKEN

classify
echo "$KIND ${HOST%/}${PATH_}: HTTP $CODE -> $VERDICT"

[ -n "$VERDICT_CLASS" ] || exit 2
[ -z "$EXPECT" ] && exit 0
case "$EXPECT:$VERDICT_CLASS" in
  200:ELO|401:ELUTASITVA) exit 0 ;;
esac
exit 1
