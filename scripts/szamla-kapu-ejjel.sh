#!/usr/bin/env bash
# ANSWERS: is tonight's 05:30 production release covered by the billing UI gate, and if not, runs the gate on the test OS.
#
# Task t-20261225-kiadas-szamla-kapu, card 8397a6af (acrobot 82012, 82027, 82056; barracuda 82032). Not a language model. The
# release (eles-napi-felhozas.sh, gate 7) stops when it touches billing and no green gate run speaks for it; nearly every release
# does. So this runs from marveen's crontab every ten minutes from 02:00 to 05:00, and each tick asks, in this order:
#   1. is it needed? The same judgement the release makes (lib/szamla-itelet.sh). Not needed, or a green page speaks for S: done.
#   2. did this S already get a run tonight that was red, cut short or out of time? Then no second one: a red that turns green by
#      itself would hide a fault that depends on timing (as on 12-16). At most three runs a night.
#   3. is the test quiet? Its web and API on the same commit, and no deployment queued or running for the four test applications.
#      If not, the next tick looks again.
#   4. the gate, under futtat.sh (the shared heavy lock, and a log), at most 25 minutes. After the wait for the lock 3 is asked again.
#   5. the outcome comes from the gate's page, never from its exit code. Green: a log line. The test moved under the run: not a
#      fault, the next tick runs it again, but a red step of a run set aside is told all the same: it may be a fault that depends on
#      timing. A test that does not answer has not moved: then the red stands. Anything else: a message to acrobot.
# Why ticks and not one fixed time: merges land between 01:00 and 06:00 too, and a later billing merge makes a 03:00 page stale.
# At the last tick everything that still stands in the way is told; and if this whole script fails to run, the release stops and says so.
#
#   szamla-kapu-ejjel.sh          a tick (cron)
#   szamla-kapu-ejjel.sh --most   by hand, as marveen: a full run now, needed or not, at any hour; only 3 to 5 apply
#   szamla-kapu-ejjel.sh --nez    says what a tick would do, runs nothing and writes nothing
#
# WHERE IT WRITES: store/szamla-kapu, which only marveen may write. The release believes the page there, so an agent must not be able
# to write it; for the same reason the gate's code comes from the repo (scripts/szamla-ui) and its browser from marveen's own copy
# (store/szamla-kapu/bongeszo), never from an agent's folder. The night's runs are lines of store/szamla-kapu/ejszaka-<date>.txt.
set -uo pipefail

ROOT=/home/marveen/marveen
HERE=$(dirname "$(readlink -f "$0")")
REPO=KratoBal/acropora-os
TESZT_API=https://api-staging.acropora.hu
TESZT_WEB=https://staging.acropora.hu
ELES_API=https://api.acropora.hu
# the test applications a run stands on: OS API, OS web, storefront, Medusa (the stage Coolify's ids)
TESZT_APPOK="vrjxxwffsxytstq8oepgbhii euxxmlqstutswmh2daml80ut 6sbolw7oedo5sdffhpswdoyt vuxtvlowb1i7lqdybubb37nj"
STAGE_GEP=fleet@100.88.199.87
SSH_KEY=/home/marveen/.ssh/id_ed25519_acropora_monitor
SSH_PIN=(-o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$HERE/host/known_hosts" -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519)
FELADAT=t-20261225-kiadas-szamla-kapu
IDOKORLAT=1500      # seconds; a green run took 7.5 minutes, a red one waits its waits out
LEGFELJEBB=3        # runs a night
UTOLSO_INDULAS=0505 # with the time limit this ends by 05:30
FOGLALT=75          # "nothing ran, try later": futtat's lock wait ran out, or the gate found its own lock taken
MOZDULT=76          # the inner step: the test moved while we waited for the lock

# only the tests set these
KI=${SZAMLA_EJJEL_KI:-$ROOT/store/szamla-kapu}
ora() { if [ -n "${SZAMLA_EJJEL_ORA:-}" ]; then cat "$SZAMLA_EJJEL_ORA"; else date +%H%M; fi; }
MOST_ORA=$(ora)

MOD=${1:-}
case "$MOD" in ''|--most|--nez|--futas) ;; *) echo "hasznalat: szamla-kapu-ejjel.sh [--most | --nez]" >&2; exit 2 ;; esac
umask 022
# a clone of the OS repo, read only when GitHub cuts the file list; the test points it at its own
KLON=${ELES_FELHOZAS_KLON:-/home/marveen/work/acropora-os}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
EJ=$KI/ejszaka-$(date +%F).txt
LAP=$KI/utolso-kapu.json

say() { echo "$(date '+%F %T') $*"; }
jegyez() { [ "$MOD" = --nez ] || echo "$(date +%T) $*" >> "$EJ"; }
szol() {
  say "UZENET: $*"
  [ "$MOD" != --nez ] || return 0
  printf '%s\n' "task: $FELADAT" "[SZAMLA-KAPU] $*" > "$WORK/msg.txt"
  bash "$HERE/agent-msg.sh" acrobot acrobot - < "$WORK/msg.txt" || say "az uzenet nem ment el"
}
# What a tick cannot do, the next one may; at the last tick it is told, unless a run on this S was already told tonight. The hour is
# read anew: the 04:50 tick may end after 05:00, and the 05:00 one found its lock taken.
megse() {
  say "$1"
  if [ "$MOD" = --most ]; then exit 1; fi
  if [[ ! $(ora) < 0500 ]] && ! grep -qs " uzenve ${S:-?}$" "$EJ"; then
    szol "Nincs ervenyes zold kapu-futas, es ez volt az ejjel utolso probaja: $1. Ha a kiadas szamlazast erint, 05:30-kor megall."
    jegyez "uzenve ${S:-?}"
  fi
  exit 0
}
health_commit() {
  curl -s --max-time 20 "$1/health" | python3 -c "import json,re,sys
try: c=json.load(sys.stdin)['application']['commit']
except Exception: c=''
print(c if isinstance(c,str) and re.fullmatch('[0-9a-f]{40}',c) else '')"
}
# the last deployments of the four applications, one line each; fails if any of them cannot be read
telepitesek() {
  local u ki
  for u in $TESZT_APPOK; do
    ki=$(ssh -i "$SSH_KEY" "${SSH_PIN[@]}" "$STAGE_GEP" coolify-deployments "$u" < /dev/null 2>/dev/null) || return 1
    # "<deployment>|<status>|<kezi or webhook>|<created>|<finished>"
    [[ $ki =~ ^[a-z0-9]+\|[a-z_-]+\| ]] || return 1
    printf '%s\n' "$ki"
  done
}
# is the test quiet and on $1? Sets NYUGODT (empty: yes) and leaves the deployments in $WORK/telepitesek.txt
nyugodt_e() {
  local a w
  NYUGODT=''
  a=$(health_commit "$TESZT_API"); w=$(health_commit "$TESZT_WEB")
  if [ "$a" != "$1" ]; then NYUGODT="a teszt API kozben elmozdult (${1:0:12} -> ${a:0:12})"; return; fi
  if [ "$w" != "$1" ]; then NYUGODT="a teszt web commitja '${w:0:12}', az API-e ${1:0:12}"; return; fi
  if ! telepitesek > "$WORK/telepitesek.txt"; then NYUGODT="a teszt telepitesei nem olvashatok (coolify-deployments)"; return; fi
  if grep -qE '^[a-z0-9]+\|(queued|in_progress)\|' "$WORK/telepitesek.txt"; then NYUGODT="telepites fut vagy var a teszten"; fi
}
# did the test move away from $1 since the run began? Sets ELMOZDULT (empty: no). Only what can be read counts as moved: an API that a
# red run left dead gives no commit, and that is the very fault to tell (barracuda on #567).
elmozdult_e() {
  local a w
  ELMOZDULT=''
  a=$(health_commit "$TESZT_API"); w=$(health_commit "$TESZT_WEB")
  if [ -n "$a" ] && [ "$a" != "$1" ]; then ELMOZDULT="a teszt API kozben ${a:0:12} lett"; return; fi
  if [ -n "$w" ] && [ "$w" != "$1" ]; then ELMOZDULT="a teszt web kozben ${w:0:12} lett"; return; fi
  telepitesek > "$WORK/telepitesek.txt" || return
  cmp -s "$WORK/telepitesek.txt" "$KI/telepitesek-elotte.txt" || ELMOZDULT="telepites volt vagy van a teszten a futas ota"
}

# THE INNER STEP, under futtat.sh, so with the heavy lock in hand: --futas <S> <kezi, if by hand>. The wait for the lock can be long.
if [ "$MOD" = --futas ]; then
  S=$2
  if [ "${3:-}" != kezi ] && [[ $MOST_ORA > $UTOLSO_INDULAS ]]; then say "a zarra varva kifutott az idobol ($MOST_ORA)"; exit "$MOZDULT"; fi
  nyugodt_e "$S"
  if [ -n "$NYUGODT" ]; then say "$NYUGODT"; exit "$MOZDULT"; fi
  cp "$WORK/telepitesek.txt" "$KI/telepitesek-elotte.txt"
  jegyez "indult $S"
  export SZAMLA_KAPU_KI=$KI SZAMLA_KAPU_BONGESZO=$KI/bongeszo
  timeout -k 30 "$IDOKORLAT" node "$HERE/szamla-ui/kapu.mjs"
  exit $?
fi

if [ "$MOD" != --nez ]; then
  mkdir -p "$KI" || { say "nem irhato: $KI"; exit 1; }
  exec 8>"$KI/ejjel.lock"
  flock -n 8 || { say "fut egy korabbi kor, ez kimarad"; exit 0; }
fi

# A run that began and has no outcome: this script died under it (a restarted container, the memory guard). Told, not repeated.
if [ "$MOD" != --nez ] && [[ $(grep -s -v ' uzenve ' "$EJ" | tail -n 1) =~ \ indult\ ([0-9a-f]{40})$ ]]; then
  R=${BASH_REMATCH[1]}
  jegyez "felbeszakadt $R"
  szol "Az ejjeli kapu-futas felbeszakadt a teszt ${R:0:12} commitjan, es ma ejjel arra nem indul ujra. Kepek: $KI/futasok. Ha a kiadas szamlazast erint, 05:30-kor megall."
  jegyez "uzenve $R"
fi

S=$(health_commit "$TESZT_API")
[ -n "$S" ] || megse "a teszt API /health nem adott commitot"

if [ "$MOD" != --most ]; then
  P=$(health_commit "$ELES_API")
  [ -n "$P" ] || megse "az eles API /health nem adott commitot"
  if [ "$S" = "$P" ]; then say "nem kell: az eles = a teszt (${S:0:12})"; exit 0; fi
  GH=$(. "$HERE/lib/github-token.sh" && github_token $REPO olvas)
  [ -n "$GH" ] || megse "nincs GitHub olvaso token"
  gh() { curl -s --max-time 30 -H "Authorization: Bearer $GH" -H "Accept: application/vnd.github+json" "$@"; }
  gh "https://api.github.com/repos/$REPO/compare/$P...$S?per_page=100" > "$WORK/cmp.json"
  python3 -B "$HERE/lib/compare_teljes.py" "$KLON" "$P" "$S" "$WORK/cmp.json" 2> "$WORK/teljes-hiba.txt" \
    || megse "a compare 300 fajlnal vagott, es a teljes lista a helyi klonbol sem olvashato: $(tail -n 1 "$WORK/teljes-hiba.txt")"
  . "$HERE/lib/szamla-itelet.sh" || megse "a szamla-kapu itelete nem toltheto be"
  szamla_itelet "$P" "$S" "$WORK/cmp.json" "$LAP"
  case "$SZAMLA_ITELET" in
    nem-kell|ervenyes) say "nem kell futas: $SZAMLA_MIERT (eles ${P:0:12}, teszt ${S:0:12})"; exit 0 ;;
    kell) say "kell futas a teszt ${S:0:12} commitjan: $SZAMLA_MIERT ($SZAMLA_LAPSZO)" ;;
    *) megse "${SZAMLA_MIERT:-az itelet ismeretlen}" ;;
  esac
  if grep -qsE " (piros|felbeszakadt) $S$" "$EJ"; then megse "erre a commitra ma ejjel mar volt sikertelen futas"; fi
  # a run that found the gate's lock taken ran nothing
  N=$(cat "$EJ" 2>/dev/null | awk '$2=="indult"{n++} $2=="foglalt"{n--} END{print n+0}')
  [ "$N" -lt "$LEGFELJEBB" ] || megse "ma ejjel mar $N futas volt, tobb nem indul"
  if [[ $MOST_ORA > $UTOLSO_INDULAS ]]; then megse "mar keso futast inditani ($MOST_ORA)"; fi
fi

nyugodt_e "$S"
[ -z "$NYUGODT" ] || megse "$NYUGODT"
for kell in "$HERE/szamla-ui/kapu.mjs" "$KI/bongeszo/node_modules/@playwright/test/index.mjs"; do
  [ -r "$kell" ] || megse "beallitasi hiba: nincs meg $kell"
done
if [ "$MOD" = --nez ]; then say "--nez: itt futna a kapu a teszt ${S:0:12} commitjan"; exit 0; fi

KEZI=''; [ "$MOD" != --most ] || KEZI=kezi
KEZDET=$(date -u +%Y-%m-%dT%H:%M:%S)
FUTTAT_NEHEZ_ZAR_MAX_MP=${SZAMLA_EJJEL_ZAR_MAX:-480} bash "$HERE/futtat.sh" run --projekt acropora --feladat "$FELADAT" --fajta test \
  -- bash "$HERE/szamla-kapu-ejjel.sh" --futas "$S" $KEZI > "$WORK/futtat.txt" 2>&1
RC=$?
tail -n 12 "$WORK/futtat.txt"
NAPLO=$(sed -nE 's/^napló: ([^ ]+).*/\1/p' "$WORK/futtat.txt" | tail -n 1)
if [[ ! $(grep -s -v ' uzenve ' "$EJ" | tail -n 1) = *" indult $S" ]]; then
  megse "a kapu nem indult el (futtat kilepes $RC): $(grep -v '^napló\|^$' "$WORK/futtat.txt" | tail -n 1 | cut -c1-300)"
fi
if [ "$RC" = "$FOGLALT" ]; then jegyez "foglalt $S"; megse "a kapu zara foglalt, fut egy masik kapu"; fi

{ read -r EREDMENY; read -r LAPSZO; read -r PIROSAK; } < <(python3 -B "$HERE/lib/szamla_kapu.py" futas "$LAP" "$S" "$KEZDET" 2>"$WORK/hiba.txt")
[ -n "${EREDMENY:-}" ] || { EREDMENY=felbeszakadt; LAPSZO="a lap nem ertekelheto: $(cat "$WORK/hiba.txt")"; PIROSAK=-; }
# a red or cut run while the test itself moved says nothing about S: a commit, or any new deployment of the four applications
if [ "$EREDMENY" = piros ] || [ "$EREDMENY" = felbeszakadt ]; then
  elmozdult_e "$S"
  if [ -n "$ELMOZDULT" ]; then EREDMENY=mozdult; LAPSZO="$ELMOZDULT; $LAPSZO"; fi
fi
jegyez "$EREDMENY $S"
case "$EREDMENY" in
  zold) say "ZOLD a teszt ${S:0:12} commitjan: $LAPSZO"; exit 0 ;;
  mozdult)
    # set aside, but not silently: a red step may be a fault that depends on timing
    [ "$PIROSAK" = - ] || szol "Piros lepes egy futasban, ami nem szamit, mert alatta a teszt elmozdult (teszt ${S:0:12}). Lepesek: $PIROSAK. Miert nem szamit: $LAPSZO. Naplo: ${NAPLO:-nincs}. Ha indul meg futas ma ejjel, ujrafuttatja; ha akkor zold, a kiadas mehet, de ezt a lepest erdemes megnezni."
    megse "a teszt a futas alatt elmozdult, ez a futas nem szamit: $LAPSZO" ;;
  piros) MI="PIROS a szamlazasi kapu a teszt ${S:0:12} commitjan" ;;
  *) MI="A szamlazasi kapu futasa felbeszakadt a teszt ${S:0:12} commitjan (kilepes $RC; 124: letelt az idokorlat, $((IDOKORLAT / 60)) perc; 137: idokorlat vagy memoria-or, a naplo megmondja)" ;;
esac
szol "$MI. $LAPSZO. Naplo: ${NAPLO:-nincs}. Magatol ma ejjel nem fut ujra erre a commitra; ha a kiadas szamlazast erint, 05:30-kor megall. Ujra: marveenkent bash scripts/szamla-kapu-ejjel.sh --most"
jegyez "uzenve $S"
exit 1
