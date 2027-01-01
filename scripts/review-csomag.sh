#!/usr/bin/env bash
# ANSWERS: Hogyan adok at egy PR-t barracudanak atnezesre ugy, hogy a diff tenyleg nala legyen?
#
# review-csomag.sh <os|commerce|marveen|ai|cap|barka|live|ondemand> <PR> <task_id> [cimke]
#   -> review-csomagok/pr-<PR> (os), pr-c<PR> (commerce), pr-marveen<PR> (a flotta
#      repoja, KratoBal/acroveliq, 2026-10-15 elott KratoBal/marveen) vagy pr-ai<PR> (KratoBal/acropora-ai-agent), vagy pr-cap<PR> (KratoBal/caparium-napplo), vagy pr-barka<PR> (KratoBal/Barka), vagy pr-live<PR> (KratoBal/acropora-live): diff.patch + README.md
#      (pr: owner/repo#N, task_id, fej, merge-base, origin/main). Ha a mappa mar letezik, diff-vN.patch-et ir,
#      a kovetkezo szabad N-nel, a README-hez egy sort fuz.
#   A diff a PR SAJAT alap-agahoz mer (task review-csomag-alap, acrobot 88730): egymasra epulo PR-nal a main-hez
#   meres a szulo PR fajljait is a csomagba tette, es a review-fej-diff.py (ami a PR alapjahoz mer) ELTER-t adott
#   ra (#3876). Nem main alapnal a README egy `base: <ag> <sha>` sort (a kesobbi koroknel `base <ag> <sha>` reszt)
#   is kap; main alapnal a csomag valtozatlan.
#   Ha a pr-<N> mappa egy MASIK csomagoloe (atvett PR, kartya efdce058), a kor egy sajat testver-mappaba
#   kerul: pr-<N>.r<K>, ahol K a PR kovetkezo kore az osszes mappaja felett (scripts/lib/review-kor.sh).
#   A task_id KOTELEZO (TC-Lite L4): barracuda a verdict esemenyt erre irja, es eddig
#   visszakerdezett, ha a kerdesben nem allt.
#
# review-csomag.sh docs <fajl> <task_id> [cimke]
#   -> review-csomagok/doc-<task_id>: a fajl MASOLATA (v1-<nev>, a kovetkezo korben v2-<nev>)
#      + README.md (fajl: az ut a flotta gyokere alatt, task_id, sha256: a masolate).
#
# WHY docs (task review-docs-verdict, acrobot 2026-10-14, msg 30226): a docs or ops task is
# reviewed as a file, and barracuda could not record that verdict, because
# review-ellenoriz.sh took pr-<N> packets only (30212). The copy is what was reviewed: the
# file itself may change after packaging, its sha256 in the README pins the version, and
# the verdict's ref carries the path, which the Task Core takes for a docs/ops profile.
# The copy lands in a zone every fleet user reads, so it may not widen who reads the file:
# the fleet must reach it ALREADY, every folder from the root down o+x (or g+x with the
# fleet group) and the file o+r (or g+r with the fleet group). Asking only whether the file
# is "readable beyond its owner" let a 640 file of another group, or a 644 file under an
# agent's 750 folder, through (barracuda, #106 review). Nothing under store/ or behind a
# dot-component (.env, .claude) either, as a second layer.
# The path must be the real one: a symlink on it is refused, so the ref names what was copied.
#
# WHY: 2026-10-07 este negyszer kertem reviewt csomag nelkul (#529, #1586 v3, #1592),
# es barracuda mindegyiknel egy korbe kerult, hogy jelezze: nincs nala a diff.
#
# B45 (2026-10-13): the packet no longer goes into agents/barracuda/. Writing there
# needed every agent to be able to write barracuda's whole tree. The shared zone is
# /home/marveen/marveen/review-csomagok, created by root as 3775 marveen:fleet (sticky:
# nobody can rename or delete another packager's folder). The sticky bit does not stop
# someone from creating pr-<N> FIRST and then swapping diff.patch before barracuda reads
# it, so this script refuses a folder that is not its own, or that is a symlink.
#
# Who can run it (measured 2026-10-13, B1 zone probe): the default clone under
# /home/marveen/work is marveen-owned, so an AGENT cannot fetch into it and the run
# failed with "FAIL: fetch". An agent passes its OWN clone: REVIEW_CSOMAG_REPO=<path>.
# The clone is checked BEFORE the packet folder is created, so a failed run leaves
# nothing behind, and git's own error is shown instead of being swallowed.
#
# umask 022 first: the packet must not be group-writable even when the caller's
# session still runs with the old 002 (every agent's primary group is `fleet`, so a
# 664 diff.patch could be swapped by any agent before review; barracuda, 2026-10-13).
umask 022
set -uo pipefail
# fixed places, one line each: tests replace them in a copy
GIT_AUTH=/home/marveen/marveen/scripts/git-auth.sh
GH_API=https://api.github.com
# The script's own folder, ABSOLUTE and resolved here, before the `cd "$REPO"` below: a relative call
# (`bash scripts/review-csomag.sh`) would otherwise look for lib/ inside the clone after the cd, and only the
# fleet repo's clone happens to carry one (measured 2026-12-06 on acropora-os #3261: "a diff nem irhato").
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" || exit 1
. "$HERE/lib/github-token.sh"   # github_token <owner/repo> <role> (FLEET_GITHUB_APP)
. "$HERE/lib/review-kor.sh"     # kor_kovetkezo: a PR rounds across its folders (card efdce058)
declare -F kor_legutobbi >/dev/null || { echo "FAIL: a kor-segedfuggvenyek nem toltodtek be (scripts/lib/review-kor.sh)" >&2; exit 1; }
# the caller's uid, one line: the takeover test replaces it in a copy (a second real uid is not available there)
ME_UID="$(id -u)"
USAGE="usage: [REVIEW_CSOMAG_REPO=<sajat klon>] [REVIEW_CSOMAG_FEJ=<a pusholt fej>] review-csomag.sh <os|commerce|marveen|ai|cap|barka|live|ondemand> <PR> <task_id> [cimke]
       review-csomag.sh docs <fajl> <task_id> [cimke]"
ZONA="${REVIEW_CSOMAG_DIR:-/home/marveen/marveen/review-csomagok}"

# The packet folder in the shared zone: created here, or this caller's own from an earlier
# round. A symlink or a file is refused. A folder someone else owns returns 3: for a PR packet the
# caller's round then goes into a sibling folder of its own (a taken-over PR, card efdce058); a
# document packet still refuses it.
claim_folder() {
  local d="$1"
  if [ ! -d "$ZONA" ] || [ -L "$ZONA" ]; then
    echo "FAIL: nincs atadasi zona ($ZONA). Root hozza letre: install -d -m 3775 -o marveen -g fleet $ZONA" >&2
    return 1
  fi
  if [ -L "$d" ]; then
    echo "FAIL: $d symlink. Nem irok bele: valaki mas tette oda." >&2; return 1
  fi
  if [ -e "$d" ]; then
    if [ ! -d "$d" ]; then
      echo "FAIL: $d mar letezik, es nem mappa. Nem irok bele: szolj acrobotnak." >&2
      return 1
    fi
    [ "$(stat -c %u "$d")" = "$ME_UID" ] || return 3
  else
    mkdir -m 755 "$d" || { echo "FAIL: $d nem hozhato letre (kozben letrejott?)" >&2; return 1; }
  fi
}

if [ "${1:-}" = docs ]; then
  ROOT="${REVIEW_CSOMAG_ROOT:-/home/marveen/marveen}"
  F="${2:-}"; TASK="${3:-}"; LABEL="${4:-}"
  if ! [[ "$TASK" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$ ]]; then
    echo "FAIL: a harmadik hely a task_id (kotelezo, feladat-azonosito), ez erkezett: '${TASK}'" >&2
    echo "$USAGE" >&2
    exit 2
  fi
  REL="${F#"$ROOT"/}"
  SEG='[A-Za-z0-9_][A-Za-z0-9._-]*'
  if ! [[ "$REL" =~ ^$SEG(/$SEG)+$ ]]; then
    echo "FAIL: a fajl a flotta gyokere ($ROOT) alatti ut legyen, legalabb egy mappaval, pont-kezdetu resz es szokoz nelkul: '$F'" >&2
    exit 2
  fi
  case "$REL" in store/*) echo "FAIL: a store/ alol nem csomagolok (titkok, adatbazis): $REL" >&2; exit 1 ;; esac
  RROOT="$(realpath -e -- "$ROOT")" || { echo "FAIL: a gyoker nem letezik: $ROOT" >&2; exit 1; }
  REAL="$(realpath -e -- "$RROOT/$REL" 2>/dev/null)" || { echo "FAIL: nincs ilyen fajl: $ROOT/$REL" >&2; exit 1; }
  [ "$REAL" = "$RROOT/$REL" ] || { echo "FAIL: az ut symlinken at vezet ($REL -> $REAL): a ref mast nevezne meg, mint amit masolok" >&2; exit 1; }
  { [ -f "$REAL" ] && [ -r "$REAL" ]; } || { echo "FAIL: nem olvashato rendes fajl: $REL" >&2; exit 1; }
  FLEET_GROUP="${REVIEW_CSOMAG_GROUP:-fleet}"
  # reaches <path> <other bits> <group bits>: the fleet gets there without this packet
  reaches() { local m g; m="$(stat -c %a "$1")"; g="$(stat -c %G "$1")"
    (( 8#$m & $2 )) && return 0; [ "$g" = "$FLEET_GROUP" ] && (( 8#$m & $3 )) && return 0; return 1; }
  DIR="$RROOT"
  reaches "$DIR" 8#001 8#010 || { echo "FAIL: a flotta nem jut be ide: $DIR (a csomagolas tagitana, ki olvassa)" >&2; exit 1; }
  IFS=/ read -ra PARTS <<< "${REL%/*}"
  for part in "${PARTS[@]}"; do
    DIR="$DIR/$part"
    reaches "$DIR" 8#001 8#010 || { echo "FAIL: a flotta nem jut be ide: $DIR ($(stat -c '%a %U:%G' "$DIR")); a csomagolas tagitana, ki olvassa" >&2; exit 1; }
  done
  reaches "$REAL" 8#004 8#040 || { echo "FAIL: a flotta nem olvassa a fajlt ($(stat -c '%a %U:%G' "$REAL")); a csomagolas tagitana, ki olvassa" >&2; exit 1; }
  SIZE="$(stat -c %s "$REAL")"
  { [ "$SIZE" -gt 0 ] && [ "$SIZE" -le 1048576 ]; } || { echo "FAIL: a fajl merete $SIZE bajt (1 es 1048576 kozott lehet)" >&2; exit 1; }
  D="$ZONA/doc-$TASK"
  claim_folder "$D"; rc=$?
  if [ "$rc" = 3 ]; then
    echo "FAIL: $D mar letezik, es nem az enyem ($(stat -c %U "$D")). Elofoglalt csomag-mappa: nem irok bele, szolj acrobotnak." >&2
    exit 1
  fi
  [ "$rc" = 0 ] || exit 1
  [ "${REVIEW_CSOMAG_GUARD_ONLY:-0}" = 1 ] && { echo "ok: $D fajl: $REL umask=$(umask)"; exit 0; }
  n=1; while compgen -G "$D/v$n-*" > /dev/null; do n=$((n + 1)); done
  OUT="$D/v$n-${REL##*/}"
  cat -- "$REAL" > "$OUT" || { echo "FAIL: a masolat nem irhato: $OUT" >&2; exit 1; }
  # the hash is the COPY's: that is what the reviewer reads, whatever the file does next
  H="$(sha256sum < "$OUT")"; H="${H%% *}"
  if [ "$n" = 1 ]; then
    printf "docs %s %s\ntask_id: %s\nfajl: %s\nsha256: %s\n" "$REL" "$LABEL" "$TASK" "$REL" "$H" > "$D/README.md"
  else
    printf "v%s: task_id %s, fajl %s, sha256 %s %s\n" "$n" "$TASK" "$REL" "$H" "$LABEL" >> "$D/README.md"
  fi
  echo "$OUT (sha256 $H, $(stat -c %s "$OUT") bajt)"
  exit 0
fi

case "${1:-}" in
  os) DEFAULT_REPO=/home/marveen/work/acropora-os; PFX="pr-"; SLUG=KratoBal/acropora-os ;;
  commerce) DEFAULT_REPO=/home/marveen/work/acropora-commerce; PFX="pr-c"; SLUG=KratoBal/acropora-commerce ;;
  # The fleet's own repo. Until 2026-10-13 these packets were made by hand, with three
  # README shapes (task_id:, task:, "task X" in the title): review-ellenoriz.sh binds a
  # verdict to the task the README names, so the shape now comes from here.
  marveen) DEFAULT_REPO=/home/marveen/marveen; PFX="pr-marveen"; SLUG=KratoBal/acroveliq; SLUG_OLD=KratoBal/marveen ;;
  # the AI service (acrobot, 2026-10-14, msg 30257: pr-ai37 was made by hand, and the
  # reviewer's two scripts did not know the prefix; barracuda 30249)
  ai) DEFAULT_REPO=/home/marveen/work/acropora-ai-agent-or; PFX="pr-ai"; SLUG=KratoBal/acropora-ai-agent ;;
  # the first customer project (Cápárium nAPPló, acrobot 32393, 2026-10-19): pr-cap<N>
  cap) DEFAULT_REPO=/home/marveen/work/caparium-napplo; PFX="pr-cap"; SLUG=KratoBal/caparium-napplo ;;
  # Barka (acrobot 60141, 2026-11-23: the Next security fix was its first PR): pr-barka<N>
  barka) DEFAULT_REPO=/home/marveen/work/Barka; PFX="pr-barka"; SLUG=KratoBal/Barka ;;
  # Acropora Live Studio (Balázs 2026-12-22, card c58fe883; barracuda 78192): pr-live<N>
  live) DEFAULT_REPO=/home/marveen/work/acropora-live; PFX="pr-live"; SLUG=KratoBal/acropora-live ;;
  # Acropora OnDemand, the training and course service (card 2384ba20): pr-ondemand<N>
  ondemand) DEFAULT_REPO=/home/marveen/work/acropora-ondemand; PFX="pr-ondemand"; SLUG=KratoBal/acropora-ondemand ;;
  *) echo "$USAGE" >&2; exit 2 ;;
esac
REPO="${REVIEW_CSOMAG_REPO:-$DEFAULT_REPO}"
PR="${2:?PR szam}"; TASK="${3:-}"; LABEL="${4:-}"
case "$PR" in ''|0*|*[!0-9]*) echo "FAIL: a PR szam csak szamjegy lehet, nullaval nem kezdodik: $PR" >&2; exit 2 ;; esac
if ! [[ "$TASK" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$ ]]; then
  echo "FAIL: a harmadik hely a task_id (kotelezo, feladat-azonosito), ez erkezett: '${TASK}'" >&2
  echo "$USAGE" >&2
  exit 2
fi
PRREF="$SLUG#$PR"
D="$ZONA/${PFX}${PR}"
if [ ! -d "$REPO/.git" ] || [ ! -w "$REPO/.git" ]; then
  echo "FAIL: a klon ($REPO) nem git-klon, vagy nem irhato ennek a felhasznalonak ($(id -un)). Agenskent a sajat klonodat add meg: REVIEW_CSOMAG_REPO=<ut>" >&2
  exit 1
fi
# The README names the PR as owner/repo#N (card f1e388e5): a bare "PR 77" exists in two
# repos, and review-ellenoriz.sh writes this name into the verdict's ref, where the
# Task Core binds it to the merge (#78). The name comes from the mode, so the clone must
# BE that repo: a clone of another repo would fetch another repo's PR under this name.
ORIGIN="$(git -C "$REPO" remote get-url origin 2>/dev/null || true)"
# the fleet repo was renamed (KratoBal/marveen -> KratoBal/acroveliq, 2026-10-15); a clone made before
# still has the old origin, which GitHub redirects: either name is this repo
if ! [[ "$ORIGIN" =~ ^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)${SLUG}(\.git)?/?$ ]] \
   && ! { [ -n "${SLUG_OLD:-}" ] && [[ "$ORIGIN" =~ ^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)${SLUG_OLD}(\.git)?/?$ ]]; }; then
  echo "FAIL: a klon ($REPO) origin-ja nem a $SLUG repo: '${ORIGIN}'" >&2
  exit 1
fi
claim_folder "$D"; rc=$?
# a taken-over PR (card efdce058): the folder is another packager's, this round goes into a sibling of the caller's own;
# the sibling is made only when the round is written, so a run that stops before leaves nothing behind
ATVETEL=0
if [ "$rc" = 3 ]; then ATVETEL=1; ELSO="$(stat -c %U "$D")"
elif [ "$rc" != 0 ]; then exit 1; fi
[ "${REVIEW_CSOMAG_GUARD_ONLY:-0}" = 1 ] && { echo "ok: $D$([ "$ATVETEL" = 1 ] && echo " atvetel (az elso korok: $ELSO, a kovetkezo kor: $D.r$(kor_kovetkezo "$ZONA" "${PFX}${PR}"))") pr: $PRREF umask=$(umask)"; exit 0; }
cd "$REPO" || exit 1
# The fetched head must be the PR's head NOW (task review-csomag-fej-egyezes, acrobot 30276).
# Right after a push GitHub's pull/<N>/head ref can still name the previous commit: #106 v2
# (2026-10-14) was packaged from 73f560c while the PR stood at 857d6ca, its README named the
# old head, and the stale diff looked like a fresh round. The API's head.sha usually follows the
# branch at once, so the two are compared, and a difference stops BEFORE anything is written.
# The token comes from github_token (lib/github-token.sh) into python through the environment,
# and goes to curl on stdin: not on any command line (P0-1).
#
# WAITING, AND THE PACKAGER'S OWN HEAD (barracuda, acrobot 69463; murena 69461, 2026-12-09): a stale
# pull ref is a matter of seconds, so a difference is asked again (REVIEW_CSOMAG_FEJ_PROBA times,
# REVIEW_CSOMAG_FEJ_VAR seconds apart, 6 x 5 s by default) before it stops. And right after a push the
# API's head.sha can be the old one TOO: the two agree on a stale head, and the old guard let it
# through. The packager knows the head it pushed (`git rev-parse HEAD`): with REVIEW_CSOMAG_FEJ=<sha>
# (a full id or a prefix of at least 7) the fetched head and the API's must both be that one.
if ! GH_TOK="$(github_token "$SLUG" olvas)"; then
  echo "FAIL: a PR fejet nem tudom ellenorizni: nincs olvaso token a(z) $SLUG repohoz" >&2
  rmdir "$D" 2>/dev/null; exit 1
fi
VART="${REVIEW_CSOMAG_FEJ:-}"
if [ -n "$VART" ] && ! [[ "$VART" =~ ^[0-9a-f]{7,40}$ ]]; then
  echo "FAIL: a REVIEW_CSOMAG_FEJ egy commit-azonosito legyen (7-40 kisbetus hex): '$VART'" >&2
  rmdir "$D" 2>/dev/null; exit 1
fi
PROBA="${REVIEW_CSOMAG_FEJ_PROBA:-6}"; VAR="${REVIEW_CSOMAG_FEJ_VAR:-5}"
[[ "$PROBA" =~ ^[1-9][0-9]?$ ]] || PROBA=6
[[ "$VAR" =~ ^[0-9]{1,2}$ ]] || VAR=5
fej_olvas() {  # fetches the pull ref and reads the API's head: H, M, B, API_HEAD, PR_AUTHOR; 1 when either cannot be read
  if ! ferr=$(bash "$GIT_AUTH" fetch origin main "pull/$PR/head:pr-$PR" -f 2>&1 >/dev/null); then
    echo "FAIL: fetch ($REPO): $ferr" >&2; return 2
  fi
  H=$(git rev-parse "pr-$PR"); M=$(git rev-parse origin/main); B=$(git merge-base "$M" "$H")
  API_HEAD="$(GH_TOK="$GH_TOK" URL="$GH_API/repos/$SLUG/pulls/$PR" python3 -c '
import json, os, subprocess, sys
tok = os.environ.pop("GH_TOK", "").strip()
r = subprocess.run(["curl", "-s", "-H", "@-", "-H", "Accept: application/vnd.github+json", os.environ["URL"]],
                   input="Authorization: Bearer " + tok + chr(10), capture_output=True, text=True)
try:
    pr = json.loads(r.stdout)
    sha = pr["head"]["sha"]
except Exception:
    sys.exit(1)
print(sha)
# B44: the author of the PR (a login or empty) is the second line; the first line stays the head the checks below compare
print(((pr.get("user") or {}).get("login") or "").replace(chr(10), " ")[:80])
# the base branch of the PR (or empty) is the third line: the diff of a stacked PR is measured against it
print(str((pr.get("base") or {}).get("ref") or "").replace(chr(10), " ")[:200])
')"
  PR_AUTHOR="" BASE_REF=""
  if [[ "$API_HEAD" == *$'\n'* ]]; then PR_AUTHOR="${API_HEAD#*$'\n'}"; fi
  if [[ "$PR_AUTHOR" == *$'\n'* ]]; then BASE_REF="${PR_AUTHOR#*$'\n'}"; PR_AUTHOR="${PR_AUTHOR%%$'\n'*}"; fi
  API_HEAD="${API_HEAD%%$'\n'*}"
  if ! [[ "$API_HEAD" =~ ^[0-9a-f]{40}$ ]]; then
    echo "FAIL: a PR fejet nem tudom ellenorizni: az API nem adott head.sha-t ($SLUG#$PR)" >&2; return 2
  fi
  # A STACKED PR: the merge base is with ITS base branch, not with main. An answer without a base is main, as
  # before: at worst the packet holds more than the PR's diff, and review-fej-diff.py refuses that.
  BASE_SHA=""
  if [ -n "$BASE_REF" ] && [ "$BASE_REF" != main ]; then
    if ! [[ "$BASE_REF" =~ ^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$ ]] || [[ "$BASE_REF" == *..* ]]; then
      echo "FAIL: a PR alap-aga nem olvashato alaku ($SLUG#$PR): nem csomagolok" >&2; return 2
    fi
    if ! ferr=$(bash "$GIT_AUTH" fetch origin "+refs/heads/$BASE_REF:refs/remotes/origin/$BASE_REF" 2>&1 >/dev/null); then
      echo "FAIL: fetch, a PR alap-aga $BASE_REF ($REPO): $ferr" >&2; return 2
    fi
    BASE_SHA=$(git rev-parse --verify -q "refs/remotes/origin/$BASE_REF") && B=$(git merge-base "$BASE_SHA" "$H") \
      || { echo "FAIL: a PR alap-agahoz ($BASE_REF) nincs merge-base" >&2; return 2; }
  fi
  return 0
}
fej_rendben() {  # the fetched head is the API's, and the packager's own when it named one
  [ "$H" = "$API_HEAD" ] || return 1
  [ -z "$VART" ] || [ "${H#"$VART"}" != "$H" ]
}
kor=1
while :; do
  fej_olvas; rc=$?
  [ "$rc" = 2 ] && { rmdir "$D" 2>/dev/null; exit 1; }
  fej_rendben && break
  if [ "$kor" -ge "$PROBA" ]; then
    if [ "$H" != "$API_HEAD" ]; then
      echo "FAIL: a letoltott fej ($H) nem a PR mostani feje ($API_HEAD): a GitHub pull refje $PROBA probalkozas utan sem frissult. Nem csomagolok elavult diffet; probald ujra kesobb." >&2
    else
      echo "FAIL: a PR feje ($H) nem a vart fej ($VART): a GitHub (a pull ref es az API is) $PROBA probalkozas utan is a regit mondja, vagy a push nem ment ki. Nem csomagolok elavult diffet." >&2
    fi
    rmdir "$D" 2>/dev/null; exit 1
  fi
  echo "varok: a PR feje meg nem a vart ($kor/$PROBA; letoltve ${H:0:12}, API ${API_HEAD:0:12}${VART:+, vart ${VART:0:12}})" >&2
  sleep "$VAR"; kor=$((kor + 1))
done
# empty for a PR on main: the README is then what it always was
ALAP_SOR="" ALAP_RESZ=""
if [ -n "$BASE_SHA" ]; then ALAP_SOR="base: $BASE_REF $BASE_SHA"$'\n'; ALAP_RESZ="base $BASE_REF $BASE_SHA "; fi
if [ "$ATVETEL" = 1 ]; then
  # the round number is the PR's next over every folder; mkdir refuses an existing name, so a round taken
  # by someone else in the meantime is not written over
  n="$(kor_kovetkezo "$ZONA" "${PFX}${PR}")"
  DK="$D.r$n"
  mkdir -m 755 "$DK" || { echo "FAIL: $DK nem hozhato letre (kozben letrejott?)" >&2; exit 1; }
  OUT="$DK/diff-v$n.patch"
  printf "%s PR %s %s. kor, atvett csomag (az elso korok: %s, %s) %s\npr: %s\nv%s: task_id %s, fej %s, merge-base %s, origin/main %s %s%s\n" \
    "$1" "$PR" "$n" "${D##*/}" "$ELSO" "$LABEL" "$PRREF" "$n" "$TASK" "$H" "$B" "$M" "$ALAP_RESZ" "$LABEL" > "$DK/README.md"
elif [ -e "$D/diff.patch" ]; then
  # the next round over every folder: a sibling (a takeover's round) holds its number too
  n="$(kor_kovetkezo "$ZONA" "${PFX}${PR}")"
  OUT="$D/diff-v$n.patch"
  printf "v%s: task_id %s, fej %s, merge-base %s, origin/main %s %s%s\n" "$n" "$TASK" "$H" "$B" "$M" "$ALAP_RESZ" "$LABEL" >> "$D/README.md"
else
  OUT="$D/diff.patch"
  printf "%s PR %s %s\npr: %s\ntask_id: %s\nfej: %s\nmerge-base: %s\norigin/main: %s\n%s" "$1" "$PR" "$LABEL" "$PRREF" "$TASK" "$H" "$B" "$M" "$ALAP_SOR" > "$D/README.md"
fi
# --full-index: a binary file's content is its blob ids, and review-fej-diff.py accepts only full, 40 hex ids
# B44 (task b44-github-boritek): the diff is the PR author's text, and the repositories are public. The frame (header lines before
# the first `diff --git`, a closing tag as the last line) names the author, own or external; the diff's own bytes stay as git made
# them, because review-fej-diff.py compares them with GitHub's diff of the head. A failed frame stops the packet, not the frame.
ENVELOPE_LIB="$HERE/lib/untrusted_envelope.py"
{ python3 "$ENVELOPE_LIB" diff-head "$PR_AUTHOR" && git diff --full-index "$B" "$H" && python3 "$ENVELOPE_LIB" diff-foot; } > "$OUT" \
  || { echo "FAIL: a diff nem irhato ($OUT)" >&2; rm -f "$OUT"; exit 1; }
echo "$OUT ($(git diff --shortstat "$B" "$H"))"
[ -z "$BASE_SHA" ] || echo "FIGYELEM: a PR alapja $BASE_REF, nem main: a diff ahhoz mer. A gepi jovahagyas (root rekord, GitHub-review) csak main alapu PR-re keszul: a main-re allitas utan uj csomag es uj itelet kell."
