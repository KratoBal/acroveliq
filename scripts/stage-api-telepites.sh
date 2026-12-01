#!/usr/bin/env bash
# ANSWERS: Elindítja a TESZT (stage) acropora-os API telepítését, és megméri, hogy a stage API a várt commiton fut-e.
#
# MIÉRT LÉTEZIK (acrobot 64197, 2026-12-01, kártya 52d49007): a stage API Coolify-alkalmazásán 2026-10-16 óta KI van
# kapcsolva az automatikus telepítés, a stage web viszont magától mozdul. Minden acropora-os beolvasztás után kézzel kellett
# indítani, és ha elmaradt, az eles-napi-felhozas.sh kapuja megállt (teszt web != teszt api). Egy napon háromszor.
# A `pr-beolvaszt.sh` a sikeres acropora-os beolvasztás után az `indit` parancsot hívja; az `ellenoriz` külön parancs,
# mert a telepítés perceket vesz, és a beolvasztást nem tarthatja fel.
#
# HASZNÁLAT:
#   cd /home/marveen/marveen && bash scripts/stage-api-telepites.sh indit
#       telepítést indít, kiírja a deployment uuid-t, és nem vár a végére (kilépés 0)
#   cd /home/marveen/marveen && bash scripts/stage-api-telepites.sh ellenoriz <commit-sha> [perc]
#       addig kérdezi a stage API /health `application.commit` mezőjét, amíg az a megadott commit nem lesz
#       (alapból 15 percig); egyezésnél 0, időtúllépésnél vagy olvashatatlan válasznál 1
#
# KILÉPÉSI KÓDOK: 0 rendben; 1 a telepítés nem indult el, vagy az ellenőrzés nem látta a commitot; 2 rossz hívás;
# 3 a Coolify innen nem érhető el (a tailnet-cím nem válaszol). Minden hiba HANGOS: a stderr-re ír, és nem 0-val lép ki.
#
# AMIT SZÁNDÉKOSAN NEM CSINÁL (a kirakat-telepites.sh-val azonos indokkal): nem ismétel automatikusan. Egy tartós hibát
# (rossz kód, hiányzó változó) egy újraindító ciklus végtelenül próbálna; a döntés a hiba OLVASÁSA után jön.
#
# A HATÓKÖR: csak a TESZT API (az AI gépen, a tailnet Coolify-n). Az ÉLES API telepítése más gép, más token, és Balázs
# kiadásához kötött; ez a szkript azt nem érinti.
#
# A TESZTEK HAMIS SZERVERREL FUTNAK (src/__tests__/stage-api-telepites.test.ts): a cím és a token-fájl felülírható, DE
# CSAK LOOPBACK címre (http://127.0.0.1:<port>). Egy tetszőleges címre irányított felülírás a Coolify írási tokenjét
# vinné el máshová; így a felülírás legfeljebb a saját gépre mutathat.
set -uo pipefail

APP_UUID=vrjxxwffsxytstq8oepgbhii
COOLIFY="${STAGE_API_COOLIFY:-http://100.88.199.87:8000}"
HEALTH="${STAGE_API_HEALTH:-https://api-staging.acropora.hu/health}"
REAL_TOKEN_FILE=/home/marveen/marveen/store/.coolify-token-ai-rw
TOKEN_FILE="${STAGE_API_TOKEN_FILE:-$REAL_TOKEN_FILE}"
POLL_SEC="${STAGE_API_POLL_SEC:-20}"

loopback() { [[ "$1" =~ ^http://127\.0\.0\.1:[0-9]+(/.*)?$ ]]; }
# a token-fájl felülírása is csak loopback Coolify-val: különben egy idegen fájl tartalma menne ki az éles címre
if { [ -n "${STAGE_API_COOLIFY:-}" ] || [ -n "${STAGE_API_TOKEN_FILE:-}" ]; } && ! loopback "$COOLIFY"; then
  echo "FAIL: a felülírt Coolify-cím vagy token-fájl csak loopback címmel együtt használható (http://127.0.0.1:<port>): $COOLIFY" >&2
  exit 2
fi
# ÉS FORDÍTVA IS (barracuda, #425 1. kör): felülírt Coolify-cím mellé a VALÓDI token nem mehet. Különben aki a szkriptet futtatni
# tudja, de a store/ fájlt nem olvashatja, egy saját loopback-hallgatóra irányítva kiolvastatná vele a valódi írási tokent. A
# felülírt címhez tehát kötelező a felülírt token-fájl, és az nem lehet a valódi (realpath-on összevetve, hogy egy symlink se
# vigye vissza).
if [ -n "${STAGE_API_COOLIFY:-}" ]; then
  if [ -z "${STAGE_API_TOKEN_FILE:-}" ] ||
     [ "$(realpath -m -- "$STAGE_API_TOKEN_FILE")" = "$(realpath -m -- "$REAL_TOKEN_FILE")" ]; then
    echo "FAIL: felülírt Coolify-címhez saját (nem a valódi) token-fájl kell (STAGE_API_TOKEN_FILE): a valódi token csak a valódi címre mehet" >&2
    exit 2
  fi
fi
if [ -n "${STAGE_API_HEALTH:-}" ] && ! loopback "$HEALTH"; then
  echo "FAIL: a felülírt /health cím csak loopback lehet (http://127.0.0.1:<port>): $HEALTH" >&2
  exit 2
fi
[[ "$POLL_SEC" =~ ^[0-9]+$ ]] || { echo "FAIL: a STAGE_API_POLL_SEC egész másodperc legyen: $POLL_SEC" >&2; exit 2; }

case "${1:-}" in
  indit)
    [ -r "$TOKEN_FILE" ] || { echo "FAIL: a stage API telepítése NEM indult el: nincs olvasható Coolify token ($TOKEN_FILE)" >&2; exit 1; }
    if [ "$(/usr/bin/curl -s -o /dev/null -m 10 -w '%{http_code}' "$COOLIFY/api/health")" != 200 ]; then
      echo "FAIL: a stage API telepítése NEM indult el: a teszt Coolify ($COOLIFY) nem válaszol." >&2
      echo "      Kézzel, ha újra elérhető: cd /home/marveen/marveen && bash scripts/stage-api-telepites.sh indit" >&2
      exit 3
    fi
    valasz="$(/usr/bin/curl -s -m 30 -X POST \
      -H @<(printf 'Authorization: Bearer %s\n' "$(/bin/cat "$TOKEN_FILE")") \
      -w '\n%{http_code}' "$COOLIFY/api/v1/deploy?uuid=$APP_UUID")"
    kod="${valasz##*$'\n'}"
    torzs="${valasz%$'\n'*}"
    STAGE_KOD="$kod" python3 -c '
import json, os, sys
kod = os.environ["STAGE_KOD"]
torzs = sys.stdin.read()
try:
    uuid = json.loads(torzs)["deployments"][0]["deployment_uuid"]
except Exception:
    uuid = None
if kod not in ("200", "201") or not isinstance(uuid, str) or not uuid:
    print("FAIL: a stage API telepítése NEM indult el (HTTP %s): %s" % (kod, torzs.strip()[:300]), file=sys.stderr)
    print("      Kézzel: cd /home/marveen/marveen && bash scripts/stage-api-telepites.sh indit", file=sys.stderr)
    sys.exit(1)
print("STAGE API TELEPITES ELINDITVA: deployment %s" % uuid)
' <<< "$torzs"
    ;;
  ellenoriz)
    SHA="${2:-}"
    [[ "$SHA" =~ ^[0-9a-f]{7,40}$ ]] || { echo "hasznalat: stage-api-telepites.sh ellenoriz <commit-sha (7-40 hex)> [perc]" >&2; exit 2; }
    PERC="${3:-15}"
    [[ "$PERC" =~ ^[0-9]+$ ]] || { echo "FAIL: a perc egész szám legyen: $PERC" >&2; exit 2; }
    hatar=$(( $(date +%s) + PERC * 60 ))
    utolso="(nem olvasott)"
    while :; do
      utolso="$(/usr/bin/curl -s -m 10 "$HEALTH" | python3 -c '
import json, sys
try:
    commit = json.load(sys.stdin)["application"]["commit"]
    print(commit if isinstance(commit, str) and commit else "(nincs commit a valaszban)")
except Exception:
    print("(olvashatatlan valasz)")
')"
      if [[ "$utolso" == "$SHA"* ]]; then
        echo "OK: a stage API a $utolso commiton fut."
        exit 0
      fi
      [ "$(date +%s)" -ge "$hatar" ] && break
      sleep "$POLL_SEC"
    done
    echo "FAIL: $PERC perc után a stage API még nem a $SHA commiton fut (utoljára: $utolso)." >&2
    echo "      A telepítés állapota a Coolify felületén; ha nem indult el: bash scripts/stage-api-telepites.sh indit" >&2
    exit 1
    ;;
  *)
    echo "hasznalat: stage-api-telepites.sh [indit | ellenoriz <commit-sha> [perc]]" >&2
    exit 2
    ;;
esac
