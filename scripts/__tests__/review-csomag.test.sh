#!/usr/bin/env bash
# B45 guard for scripts/review-csomag.sh: the packet goes into the shared zone,
# and a folder that is not the packager's own (pre-claimed, a symlink, a file)
# is refused BEFORE anything is fetched or written.
#
# The foreign-OWNER case needs a second uid and is not reproducible here; the
# B45 step sheet probes it with runuser. Everything else runs in a tmp zone via
# REVIEW_CSOMAG_DIR, and REVIEW_CSOMAG_GUARD_ONLY=1 stops right after the guard.
#
# Run: bash scripts/__tests__/review-csomag.test.sh   Exit 0 = all pass.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
S="$HERE/../review-csomag.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
fails=0
check() {  # name, expected rc, actual rc
  if [ "$2" = "$3" ]; then echo "  [PASS] $1"; else echo "  [FAIL] $1 (rc $3, want $2)"; fails=$((fails + 1)); fi
}
git init -q "$T/repo"; git -C "$T/repo" remote add origin https://github.com/KratoBal/acropora-os.git
git init -q "$T/mrepo"; git -C "$T/mrepo" remote add origin git@github.com:KratoBal/marveen.git
# the fleet repo renamed KratoBal/marveen -> KratoBal/acroveliq (2026-10-15): a fresh clone has the new origin
git init -q "$T/arepo"; git -C "$T/arepo" remote add origin https://github.com/KratoBal/acroveliq.git
run() { REVIEW_CSOMAG_REPO="$T/repo" REVIEW_CSOMAG_DIR="$1" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" os "$2" tcl-proba >/dev/null 2>&1; echo $?; }
# TC-Lite L4: the third place is a task id, mandatory, checked before the zone is touched
run3() { REVIEW_CSOMAG_REPO="$T/repo" REVIEW_CSOMAG_DIR="$1" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" os "$2" "$3" >/dev/null 2>&1; echo $?; }

check 'no zone -> refuse' 1 "$(run "$T/nincs" 101)"
mkdir -m 3775 "$T/zona"
check 'non-numeric PR -> usage error' 2 "$(run "$T/zona" '12/../x')"
check 'PR 0 -> usage error' 2 "$(run "$T/zona" 0)"
check 'a leading zero -> usage error' 2 "$(run "$T/zona" 0101)"
check 'no task_id -> usage error' 2 "$(run3 "$T/zona" 108 '')"
check 'a label in the task_id place -> usage error' 2 "$(run3 "$T/zona" 108 'B1 proba')"
check 'a refused task_id creates no folder' 1 "$([ -e "$T/zona/pr-108" ]; echo $?)"
check 'fresh folder -> created' 0 "$(run "$T/zona" 102)"
m=$(stat -c %a "$T/zona/pr-102")
check 'fresh folder is not group-writable' 0 "$(( 0$m & 020 ))"
check 'own existing folder -> accepted' 0 "$(run "$T/zona" 102)"
ln -s "$T" "$T/zona/pr-103"
check 'symlink folder -> refuse' 1 "$(run "$T/zona" 103)"
: > "$T/zona/pr-104"
check 'a file in place of the folder -> refuse' 1 "$(run "$T/zona" 104)"
ln -s "$T/zona" "$T/zona-link"
check 'zone itself a symlink -> refuse' 1 "$(run "$T/zona-link" 105)"

echo 'reviewer-profil: the fleet repo gets its own prefix'
check 'marveen -> accepted' 0 "$(REVIEW_CSOMAG_REPO="$T/mrepo" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" marveen 109 tcl-proba >/dev/null 2>&1; echo $?)"
check '... into pr-marveen<N>' 0 "$([ -d "$T/zona/pr-marveen109" ]; echo $?)"
check 'an unknown repo name -> usage error' 2 "$(REVIEW_CSOMAG_REPO="$T/mrepo" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" nincs 110 tcl-proba >/dev/null 2>&1; echo $?)"

echo 'B45 B1 follow-up: the clone and the umask'
check 'not a writable git clone -> refuse' 1 "$(REVIEW_CSOMAG_REPO="$T/nincs" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" os 106 tcl-proba >/dev/null 2>&1; echo $?)"
check '... and no packet folder left behind' 1 "$([ -e "$T/zona/pr-106" ] && echo 0 || echo 1)"
out="$(umask 002; REVIEW_CSOMAG_REPO="$T/repo" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" os 107 tcl-proba 2>&1)"
check 'caller with umask 002: the script runs with 0022' 'umask=0022' "${out##* }"

echo 'card f1e388e5: the packet names its PR as owner/repo#N, and the clone must be that repo'
g() { REVIEW_CSOMAG_REPO="$1" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$S" "$2" "$3" tcl-proba 2>&1; }
check 'os -> KratoBal/acropora-os#N' 1 "$(g "$T/repo" os 111 | grep -c ' pr: KratoBal/acropora-os#111 umask=')"
check 'marveen, a clone with the old origin -> KratoBal/acroveliq#N' 1 "$(g "$T/mrepo" marveen 112 | grep -c ' pr: KratoBal/acroveliq#112 umask=')"
check 'marveen, a clone with the new origin -> KratoBal/acroveliq#N' 1 "$(g "$T/arepo" marveen 116 | grep -c ' pr: KratoBal/acroveliq#116 umask=')"
# every lib/ path is resolved ABSOLUTE before the `cd "$REPO"`: a relative call looked for lib/ inside the clone
# after the cd (2026-12-06, acropora-os #3261). The packet run needs GitHub, so this is checked on the source.
cdline="$(grep -n '^cd "\$REPO"' "$S" | head -1 | cut -d: -f1)"
hereline="$(grep -n '^HERE="\$(cd "\$(dirname "\${BASH_SOURCE\[0\]}")" && pwd)"' "$S" | head -1 | cut -d: -f1)"
check 'the script folder is resolved absolute before the cd' 1 "$([ -n "$hereline" ] && [ -n "$cdline" ] && [ "$hereline" -lt "$cdline" ] && echo 1 || echo 0)"
check 'no lib/ path is taken from BASH_SOURCE after that' 0 "$(grep -c 'dirname "\${BASH_SOURCE\[0\]}")/lib/' "$S")"
check 'every lib/ path built from a variable goes through HERE' 0 "$(grep -E '"\$[^"]*/lib/' "$S" | grep -vc '"\$HERE/lib/')"
check 'the README line review-ellenoriz.sh reads' 1 "$(grep -c '"%s PR %s %s\\npr: %s\\ntask_id: %s' "$S")"
check 'a clone of another repo for the mode -> refuse' 1 "$(g "$T/repo" marveen 113 >/dev/null; echo $?)"
check '... and no packet folder left behind' 1 "$([ -e "$T/zona/pr-marveen113" ] && echo 0 || echo 1)"
k=0
for u in https://github.com/KratoBal/acropora-os-fork.git https://github.com/evil/KratoBal/acropora-os.git https://evil.example/KratoBal/acropora-os.git; do
  git init -q "$T/r-$((++k))"; git -C "$T/r-$k" remote add origin "$u"
  check "a lookalike origin ($u) -> refuse" 1 "$(g "$T/r-$k" os 114 >/dev/null; echo $?)"
done
git init -q "$T/noorigin"
check 'a clone with no origin -> refuse' 1 "$(g "$T/noorigin" os 115 >/dev/null; echo $?)"
check 'no refused clone left a folder' 0 "$(ls "$T/zona" | grep -cE '^pr-(marveen)?11[345]$')"

echo 'the AI service (acrobot 30257): its own prefix and repo'
git init -q "$T/airepo"; git -C "$T/airepo" remote add origin https://github.com/KratoBal/acropora-ai-agent.git
check 'ai -> KratoBal/acropora-ai-agent#N in pr-ai<N>' 1 "$(g "$T/airepo" ai 116 | grep -c 'pr-ai116 pr: KratoBal/acropora-ai-agent#116 umask=')"
# the default clone is the one the reviewer's git-olvas.sh reads (card b07ef3c7): two different trees would hide a head from one
check 'the ai default clone is the git-olvas ai tree' 1 "$(grep -c "DEFAULT_REPO=$(sed -n 's/^TREES=.* ai=\([^ "]*\).*/\1/p' "$HERE/../git-olvas.sh"); PFX=\"pr-ai\"" "$HERE/../review-csomag.sh")"
check 'ai with a clone of another repo -> refuse' 1 "$(g "$T/repo" ai 117 >/dev/null; echo $?)"

echo 'the first customer project (acrobot 32393): pr-cap<N> is KratoBal/caparium-napplo#N'
git init -q "$T/caprepo"; git -C "$T/caprepo" remote add origin https://github.com/KratoBal/caparium-napplo.git
check 'cap -> KratoBal/caparium-napplo#N in pr-cap<N>' 1 "$(g "$T/caprepo" cap 3 | grep -c 'pr-cap3 pr: KratoBal/caparium-napplo#3 umask=')"
echo 'the live-show studio (barracuda 78192): pr-live<N> is KratoBal/acropora-live#N'
git init -q "$T/liverepo"; git -C "$T/liverepo" remote add origin https://github.com/KratoBal/acropora-live.git
check 'live -> KratoBal/acropora-live#N in pr-live<N>' 1 "$(g "$T/liverepo" live 1 | grep -c 'pr-live1 pr: KratoBal/acropora-live#1 umask=')"
echo 'OnDemand (card 2384ba20): pr-ondemand<N> is KratoBal/acropora-ondemand#N'
git init -q "$T/odrepo"; git -C "$T/odrepo" remote add origin https://github.com/KratoBal/acropora-ondemand.git
check 'ondemand -> KratoBal/acropora-ondemand#N in pr-ondemand<N>' 1 "$(g "$T/odrepo" ondemand 2 | grep -c 'pr-ondemand2 pr: KratoBal/acropora-ondemand#2 umask=')"
check 'cap with a clone of another repo -> refuse' 1 "$(g "$T/repo" cap 4 >/dev/null; echo $?)"

echo 'Barka (acrobot 60141): pr-barka<N> is KratoBal/Barka#N'
git init -q "$T/barkarepo"; git -C "$T/barkarepo" remote add origin https://github.com/KratoBal/Barka.git
check 'barka -> KratoBal/Barka#N in pr-barka<N>' 1 "$(g "$T/barkarepo" barka 1 | grep -c 'pr-barka1 pr: KratoBal/Barka#1 umask=')"
check 'barka with a clone of another repo -> refuse' 1 "$(g "$T/repo" barka 2 >/dev/null; echo $?)"

echo 'a document packet (task review-docs-verdict): a copy and its sha256, nothing private'
R="$T/root"; mkdir -p "$R/exchange/acroveliq" "$R/store" "$R/agents/x/.claude" "$R/elo"
printf 'terv\n' > "$R/exchange/acroveliq/terv.md"
# the fleet group is pinned: on a fleet machine the test user's own group IS fleet, and the
# group-readable case below would pass for the wrong reason
d() { REVIEW_CSOMAG_ROOT="$R" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GROUP="${GRP:-nincs-ilyen-csoport}" bash "$S" docs "$@" 2>&1; }
dr() { d "$@" >/dev/null; echo $?; }
check 'a file under the root -> 0' 0 "$(dr exchange/acroveliq/terv.md doc-proba)"
P="$T/zona/doc-doc-proba"
check '... the copy is v1-<name>, byte-equal' 0 "$(cmp -s "$R/exchange/acroveliq/terv.md" "$P/v1-terv.md"; echo $?)"
H="$(sha256sum < "$P/v1-terv.md")"; H="${H%% *}"
check '... the README names the task, the path and the copy hash (one line each)' 111 \
  "$(grep -c "^task_id: doc-proba\$" "$P/README.md")$(grep -c "^fajl: exchange/acroveliq/terv.md\$" "$P/README.md")$(grep -c "^sha256: $H\$" "$P/README.md")" 
check '... nothing in it is group-writable' 0 "$(find "$P" -perm /022 | wc -l)"
printf 'terv v2\n' > "$R/exchange/acroveliq/terv.md"
check 'a second round -> 0' 0 "$(dr "$R/exchange/acroveliq/terv.md" doc-proba masodik)"
H2="$(sha256sum < "$P/v2-terv.md")"; H2="${H2%% *}"
check '... v2 copy and a vN: line with its hash (an absolute path under the root is taken as relative)' 1 \
  "$(grep -c "^v2: task_id doc-proba, fajl exchange/acroveliq/terv.md, sha256 $H2 masodik\$" "$P/README.md")"
check '... the first copy is untouched' 0 "$(printf 'terv\n' | cmp -s - "$P/v1-terv.md"; echo $?)"
printf 's\n' > "$R/store/x.md"; printf 's\n' > "$R/agents/x/.claude/s.md"; printf 'p\n' > "$R/elo/privat.md"; chmod 600 "$R/elo/privat.md"
: > "$R/elo/ures.md"; printf 't\n' > "$R/teteje.md"; ln -s "$R/exchange/acroveliq/terv.md" "$R/elo/link.md"
ln -s "$R/exchange" "$R/linkdir"
check 'under store/ -> 1' 1 "$(dr store/x.md t1)"
check 'a dot-component -> 2' 2 "$(dr agents/x/.claude/s.md t2)"
check '.. in the path -> 2' 2 "$(dr exchange/../store/x.md t3)"
check 'a file only its owner reads -> 1' 1 "$(dr elo/privat.md t4)"
check 'an empty file -> 1' 1 "$(dr elo/ures.md t5)"
check 'no folder in the path (the Task Core reads no path there) -> 2' 2 "$(dr teteje.md t6)"
check 'a symlinked file -> 1' 1 "$(dr elo/link.md t7)"
check 'a symlinked folder on the path -> 1' 1 "$(dr linkdir/acroveliq/terv.md t8)"
check 'a missing file -> 1' 1 "$(dr elo/nincs.md t9)"
check 'an absolute path outside the root -> 2' 2 "$(dr /etc/passwd t10)"
check 'a path with a space -> 2' 2 "$(dr 'elo/a b.md' t11)"
check 'no task_id -> 2' 2 "$(dr exchange/acroveliq/terv.md '')"

echo '... and the copy may not widen who reads the file (barracuda, #106 review)'
mkdir -p "$R/csoport" "$R/zart"; chmod 755 "$R/csoport"; chmod 750 "$R/zart"
printf 'c\n' > "$R/csoport/negyven.md"; chmod 640 "$R/csoport/negyven.md"
printf 'z\n' > "$R/zart/nyitott.md"; chmod 644 "$R/zart/nyitott.md"
check 'a 640 file whose group is not the fleet -> 1' 1 "$(dr csoport/negyven.md t12)"
check '... and says the packet would widen it' 1 "$(d csoport/negyven.md t12 | grep -c 'tagitana, ki olvassa')"
check 'a 644 file under a 750 folder -> 1' 1 "$(dr zart/nyitott.md t13)"
check '... and names the folder' 1 "$(d zart/nyitott.md t13 | grep -c "be ide: $R/zart ")"
check 'the same 640 file when its group IS the fleet -> 0' 0 "$(GRP="$(id -gn)" dr csoport/negyven.md t14)"
check 'the same 750 folder when its group IS the fleet -> 0' 0 "$(GRP="$(id -gn)" dr zart/nyitott.md t15)"
check 'no refused document left a packet' 0 "$(ls "$T/zona" | grep -cE '^doc-(t([0-9]|1[0-3]))?$')"
echo 'task review-csomag-fej-egyezes: the fetched head must be the PR head the API names'
# a copy whose three fixed places point here: git-auth is a stub that "fetches" local
# commits, the API is a file:// tree, the token a file
F="$T/frepo"; git init -q "$F"; git -C "$F" remote add origin https://github.com/KratoBal/marveen.git
gc() { git -C "$F" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$1"; git -C "$F" rev-parse HEAD; }
printf 'a\n' > "$F/a.txt"; git -C "$F" add a.txt; C1="$(gc egy)"
printf 'b\n' >> "$F/a.txt"; git -C "$F" add a.txt; C2="$(gc ketto)"
C3="$(gc harom)"
cat > "$T/git-auth-stub.sh" <<STUB
#!/usr/bin/env bash
# fetch origin main pull/<N>/head:pr-<N> -f  ->  origin/main = C1, pr-<N> = the commit in fetched-head
n="\${4#pull/}"; n="\${n%%/*}"
# a sequence of heads, one per fetch (the pull ref catching up between tries): the first line is taken
if [ -s $T/fetched-seq ]; then head -n1 $T/fetched-seq > $T/fetched-head; sed -i 1d $T/fetched-seq; fi
git update-ref refs/remotes/origin/main $C1 && git branch -f "pr-\$n" "\$(cat $T/fetched-head)" >/dev/null
STUB
printf 'titok\n' > "$T/tok"
api() { mkdir -p "$T/api/repos/KratoBal/acroveliq/pulls"; printf '%s' "$2" > "$T/api/repos/KratoBal/acroveliq/pulls/$1"; }
sed -e "s|^GIT_AUTH=.*|GIT_AUTH=$T/git-auth-stub.sh|" -e "s|^GH_API=.*|GH_API=file://$T/api|" "$S" > "$T/csomag.sh"
# the token comes from lib/github-token.sh next to the script (the owner token's retirement, PR 1): the
# copy gets its own copy of the helper, its owner token file pointed here, the switch explicitly off
# (the default is the broker since 2026-10-16), and the broker at a path that does not exist: a test must
# never mint a real token where the real broker and its sudo rule are installed
mkdir -p "$T/lib"
sed -e "s|^GITHUB_OWNER_TOKEN_FILE=.*|GITHUB_OWNER_TOKEN_FILE=$T/tok|" -e "s|^GITHUB_TOKEN_BROKER=.*|GITHUB_TOKEN_BROKER=$T/nincs-broker|" \
  "$HERE/../lib/github-token.sh" > "$T/lib/github-token.sh"
cp "$HERE/../lib/review-kor.sh" "$T/lib/review-kor.sh"   # the rounds across folders (card efdce058), sourced next to the script
cp "$HERE/../lib/untrusted_envelope.py" "$T/lib/untrusted_envelope.py"   # the author frame of the packet diff (B44), loaded next to the script
check 'the copy points at the stubs' 2 "$(grep -cE "^(GIT_AUTH=$T/git-auth-stub.sh|GH_API=file://$T/api)\$" "$T/csomag.sh")"
check '... and its helper at the test token, the broker nowhere' 2 "$(grep -cE "^(GITHUB_OWNER_TOKEN_FILE=$T/tok|GITHUB_TOKEN_BROKER=$T/nincs-broker)\$" "$T/lib/github-token.sh")"
# no waiting between the tries here (REVIEW_CSOMAG_FEJ_VAR=0), two tries: a stale head is asked once more, then refused
pk() { FLEET_GITHUB_APP=off REVIEW_CSOMAG_FEJ_VAR=0 REVIEW_CSOMAG_FEJ_PROBA=2 REVIEW_CSOMAG_REPO="$F" REVIEW_CSOMAG_DIR="$T/zona" bash "$T/csomag.sh" marveen "$1" tcl-proba 2>&1; }
pkr() { pk "$@" >"$T/pk.out"; echo $?; }
printf '%s' "$C2" > "$T/fetched-head"
api 120 "{\"head\":{\"sha\":\"$C2\"}}"
check 'the fetched head is the API head -> 0' 0 "$(pkr 120)"
check '... the README names that head' 1 "$(grep -c "^fej: $C2\$" "$T/zona/pr-marveen120/README.md")"
check '... and the diff is written' 0 "$([ -s "$T/zona/pr-marveen120/diff.patch" ]; echo $?)"
api 121 "{\"head\":{\"sha\":\"$C3\"}}"
check 'the pull ref still names the old commit -> 1' 1 "$(pkr 121)"
check '... and says it does not package a stale diff' 1 "$(grep -c 'Nem csomagolok elavult diffet' "$T/pk.out")"
check '... and a first round leaves no folder' 1 "$([ -e "$T/zona/pr-marveen121" ] && echo 0 || echo 1)"
api 120 "{\"head\":{\"sha\":\"$C3\"}}"
check 'a later round with a stale pull ref -> 1' 1 "$(pkr 120)"
check '... writes no diff-v2 and no README line' '0 0' "$([ -e "$T/zona/pr-marveen120/diff-v2.patch" ] && echo 1 || echo 0) $(grep -c '^v2:' "$T/zona/pr-marveen120/README.md")"
check '... and keeps the folder of the earlier round' 0 "$([ -s "$T/zona/pr-marveen120/diff.patch" ]; echo $?)"
printf '%s' "$C3" > "$T/fetched-head"
check 'once the pull ref caught up -> 0, a v2 round' 0 "$(pkr 120)"
check '... with the new head' 1 "$(grep -c "^v2: task_id tcl-proba, fej $C3," "$T/zona/pr-marveen120/README.md")"
echo 'the waiting and the head the packager pushed (barracuda, acrobot 69463; murena 69461)'
# the pull ref catches up on the second fetch: the packet is made, from the fresh head, after one wait line
printf '%s\n%s\n' "$C2" "$C3" > "$T/fetched-seq"
api 124 "{\"head\":{\"sha\":\"$C3\"}}"
check 'a stale pull ref that catches up on the next try -> 0' 0 "$(pkr 124)"
check '... the README names the fresh head' 1 "$(grep -c "^fej: $C3\$" "$T/zona/pr-marveen124/README.md")"
check '... and it said it waited once' 1 "$(grep -c '^varok: a PR feje meg nem a vart (1/2' "$T/pk.out")"
# the pull ref AND the API both still name the old head (the case the old guard let through): the packager's head stops it
printf '%s' "$C2" > "$T/fetched-head"
api 125 "{\"head\":{\"sha\":\"$C2\"}}"
check 'both stale, the packager names its pushed head -> 1' 1 "$(REVIEW_CSOMAG_FEJ="$C3" pkr 125)"
check '... says the head is not the expected one' 1 "$(grep -c 'nem a vart fej' "$T/pk.out")"
check '... asked twice, waited once' 1 "$(grep -c '^varok:' "$T/pk.out")"
check '... and leaves no folder' 1 "$([ -e "$T/zona/pr-marveen125" ] && echo 0 || echo 1)"
check 'without the pushed head the same stale pair passes (the guard can only compare what it is given)' 0 "$(pkr 125)"
printf '%s' "$C3" > "$T/fetched-head"
api 126 "{\"head\":{\"sha\":\"$C3\"}}"
check 'the pushed head as a 12-character prefix, matching -> 0' 0 "$(REVIEW_CSOMAG_FEJ="${C3:0:12}" pkr 126)"
check 'a REVIEW_CSOMAG_FEJ that is no commit id -> 1, before any fetch' 1 "$(REVIEW_CSOMAG_FEJ='HEAD~1' pkr 127)"
check '... says what it must be, and leaves no folder' '1 1' "$(grep -c '7-40 kisbetus hex' "$T/pk.out") $([ -e "$T/zona/pr-marveen127" ] && echo 0 || echo 1)"
api 122 '{"message":"Not Found"}'
check 'the API names no head -> 1' 1 "$(pkr 122)"
check '... and says it cannot check' 1 "$(grep -c 'nem adott head.sha-t' "$T/pk.out")"
chmod 000 "$T/tok"
if [ -r "$T/tok" ]; then echo '  [SKIP] an unreadable token (this user reads a 000 file: root)'; else
  check 'an unreadable token -> 1, no packet' 1 "$(pkr 123)"
  check '... no folder' 1 "$([ -e "$T/zona/pr-marveen123" ] && echo 0 || echo 1)"
  check '... and names the token as the reason (the API branch would close it too, but say why)' 1 "$(grep -c 'nincs olvaso token' "$T/pk.out")"
fi
chmod 600 "$T/tok"
check 'the token is not on the command line: read inside python, sent on stdin' 1 \
  "$(grep -c '"curl", "-s", "-H", "@-"' "$S")"

echo 'card efdce058: a taken-over PR, the next round in a sibling folder of the caller'
# the second packager: a copy that believes its uid is another (a second real uid is not available here)
sed -e 's|^ME_UID=.*|ME_UID=999999|' "$T/csomag.sh" > "$T/csomag-masik.sh"
check 'the copy names another uid' 1 "$(grep -cx 'ME_UID=999999' "$T/csomag-masik.sh")"
pkm() { FLEET_GITHUB_APP=off REVIEW_CSOMAG_REPO="$F" REVIEW_CSOMAG_DIR="$T/zona" bash "$T/csomag-masik.sh" marveen "$1" "${2:-tcl-atvett}" >"$T/pk.out" 2>&1; echo $?; }
B120="$(cat "$T/zona/pr-marveen120/README.md")"
check 'the guard alone on a foreign pr-N: a takeover, the next round named' 1 \
  "$(FLEET_GITHUB_APP=off REVIEW_CSOMAG_REPO="$F" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GUARD_ONLY=1 bash "$T/csomag-masik.sh" marveen 120 tcl-atvett 2>&1 | grep -c "atvetel (az elso korok: $(id -un), a kovetkezo kor: $T/zona/pr-marveen120.r3)")"
check '... and makes no folder' 1 "$([ -e "$T/zona/pr-marveen120.r3" ] && echo 0 || echo 1)"
printf '%s' "$C3" > "$T/fetched-head"; api 120 "{\"head\":{\"sha\":\"$C3\"}}"
check 'a takeover round -> 0' 0 "$(pkm 120)"
check '... into pr-marveen120.r3, its own folder' 0 "$([ -d "$T/zona/pr-marveen120.r3" ] && [ -s "$T/zona/pr-marveen120.r3/diff-v3.patch" ]; echo $?)"
check '... the README names the round, the first packager, the PR and the task' 3 "$(grep -cE "^(marveen PR 120 3\. kor, atvett csomag \(az elso korok: pr-marveen120, $(id -un)\) |pr: KratoBal/acroveliq#120$|v3: task_id tcl-atvett, fej $C3, )" "$T/zona/pr-marveen120.r3/README.md")"
check '... and its folder is not group-writable' 0 "$(find "$T/zona/pr-marveen120.r3" -perm /022 | wc -l)"
check '... the first packager folder is untouched' 0 "$([ "$(cat "$T/zona/pr-marveen120/README.md")" = "$B120" ] && [ ! -e "$T/zona/pr-marveen120/diff-v3.patch" ]; echo $?)"
check 'a second takeover round -> pr-marveen120.r4' 0 "$(pkm 120 >/dev/null; [ -s "$T/zona/pr-marveen120.r4/diff-v4.patch" ]; echo $?)"
check 'the first packager next round counts the siblings: diff-v5 in its own folder' 1 \
  "$(pkr 120 >/dev/null; grep -c "^v5: task_id tcl-proba, fej $C3," "$T/zona/pr-marveen120/README.md")"
mkdir "$T/zona/pr-marveen120.r6"
check 'a sibling name taken (even empty) holds its number: the next takeover is r7' 0 "$(pkm 120 >/dev/null; [ -s "$T/zona/pr-marveen120.r7/diff-v7.patch" ]; echo $?)"
sed -e 's|^ME_UID=.*|ME_UID=999999|' "$S" > "$T/doc-masik.sh"
check 'a document packet of another is still refused (the earlier doc-doc-proba)' '0 1' \
  "$([ -d "$T/zona/doc-doc-proba" ]; echo $?) $(REVIEW_CSOMAG_ROOT="$R" REVIEW_CSOMAG_DIR="$T/zona" REVIEW_CSOMAG_GROUP=nincs-ilyen-csoport bash "$T/doc-masik.sh" docs exchange/acroveliq/terv.md doc-proba >"$T/pk.out" 2>&1; echo $?)"
check '... with the old message' 1 "$(grep -c 'mar letezik, es nem az enyem' "$T/pk.out")"

echo 'B44 (task b44-github-boritek): the packet diff carries the PR author frame, and the diff bytes inside are git'"'"'s own'
printf '%s' "$C2" > "$T/fetched-head"
api 130 "{\"head\":{\"sha\":\"$C2\"},\"user\":{\"login\":\"kitalalt-idegen-szerzo\"}}"
api 131 "{\"head\":{\"sha\":\"$C2\"},\"user\":{\"login\":\"acropora-flotta[bot]\"}}"
api 132 "{\"head\":{\"sha\":\"$C2\"}}"
check 'a packet of an external author -> 0' 0 "$(pkr 130)"
P130="$T/zona/pr-marveen130/diff.patch"
check '... the first line is the envelope, the source names the author and says external' '<untrusted source="github:diff:kitalalt-idegen-szerzo:external">' "$(head -n 1 "$P130")"
check '... the last line closes it' '</untrusted>' "$(tail -n 1 "$P130")"
check '... the header says it is NOT the fleet account and that the tags inside are the author text' 2 "$(grep -cE 'NEM a flotta fiokja|a szerzo szovegenek olvasd' "$P130")"
GIT_DIFF="$(git -C "$F" diff --full-index "$C1" "$C2")"
check '... the lines between the frame are the diff, unaltered' 0 "$([ "$(sed -n '/^diff --git /,$p' "$P130" | sed '$d')" = "$GIT_DIFF" ]; echo $?)"
check '... git apply still reads the framed patch (the statistics)' 0 "$(git -C "$F" apply --numstat "$P130" >/dev/null 2>&1; echo $?)"
check 'a packet of the fleet App -> 0, the source says own' '0 <untrusted source="github:diff:acropora-flotta[bot]:own">' "$(pkr 131) $(head -n 1 "$T/zona/pr-marveen131/diff.patch")"
check 'a packet of the fleet App: the header says the content is still data' 1 "$(grep -c 'a tartalma ettol meg adat' "$T/zona/pr-marveen131/diff.patch")"
check 'a PR without an author in the answer -> external, never own' '<untrusted source="github:diff:unknown:external">' "$( (pkr 132 >/dev/null); head -n 1 "$T/zona/pr-marveen132/diff.patch")"

echo 'review-csomag-alap: a stacked PR is measured against its own base branch'
# a real repository behind the fleet URL: the fetch stub rewrites the URL to a local bare one, the API is file://
A="$T/alap"; mkdir -p "$A/scripts/lib" "$A/zona" "$A/api/repos/KratoBal/acropora-os/pulls"
cp "$HERE/../lib/review-kor.sh" "$HERE/../lib/untrusted_envelope.py" "$A/scripts/lib/"
printf 'github_token() { echo stub-token; }\n' > "$A/scripts/lib/github-token.sh"
printf '#!/usr/bin/env bash\nexec git -c url.%s.insteadOf=https://github.com/KratoBal/acropora-os.git "$@"\n' "$A/remote.git" > "$A/git-auth.sh"
sed -e "s|^GIT_AUTH=.*|GIT_AUTH=$A/git-auth.sh|" -e "s|^GH_API=.*|GH_API=file://$A/api|" "$S" > "$A/scripts/review-csomag.sh"
git init -q --bare "$A/remote.git"
git init -q -b main "$A/src"
gs() { git -C "$A/src" -c user.email=t@example.com -c user.name=t "$@"; }
commit() { printf '%s\n' "$1" > "$A/src/$1"; gs add "$1"; gs commit -q -m "$1"; gs rev-parse HEAD; }
C0="$(commit main.txt)"
gs checkout -q -b szulo/ag; CP="$(commit szulo.txt)"
gs checkout -q -b gyerek; CC="$(commit gyerek.txt)"
gs push -q "$A/remote.git" main szulo/ag "gyerek:refs/pull/7/head" "szulo/ag:refs/pull/8/head" "gyerek:refs/pull/9/head" "gyerek:refs/pull/10/head"
git init -q "$A/klon"; git -C "$A/klon" remote add origin https://github.com/KratoBal/acropora-os.git
api() { printf '{"head": {"sha": "%s"}, "user": {"login": "acropora-flotta[bot]"}%s}' "$2" "$3" > "$A/api/repos/KratoBal/acropora-os/pulls/$1"; }
pk() { REVIEW_CSOMAG_REPO="$A/klon" REVIEW_CSOMAG_DIR="$A/zona" REVIEW_CSOMAG_PROBA=1 bash "$A/scripts/review-csomag.sh" os "$1" tsk-a >"$A/out" 2>&1; echo $?; }
files() { sed -n 's/^diff --git a\/.* b\///p' "$1" | tr '\n' ' '; }
api 7 "$CC" ', "base": {"ref": "szulo/ag"}'
check 'a stacked PR -> 0' 0 "$(pk 7)"
check '... the diff holds the PR own file only, not the parent one' 'gyerek.txt ' "$(files "$A/zona/pr-7/diff.patch")"
check '... the README names the merge base of the parent branch' "merge-base: $CP" "$(grep '^merge-base:' "$A/zona/pr-7/README.md")"
check '... and the base branch' "base: szulo/ag $CP" "$(grep '^base:' "$A/zona/pr-7/README.md")"
check '... and origin/main stays what it says' "origin/main: $C0" "$(grep '^origin/main:' "$A/zona/pr-7/README.md")"
check '... says no machine approval for it' 1 "$(grep -c '^FIGYELEM: a PR alapja szulo/ag, nem main' "$A/out")"
check 'a second round of it -> 0' 0 "$(pk 7)"
check '... the round line names the base too' 1 "$(grep -c "^v2: task_id tsk-a, fej $CC, merge-base $CP, origin/main $C0 base szulo/ag $CP " "$A/zona/pr-7/README.md")"
api 8 "$CP" ', "base": {"ref": "main"}'
check 'a PR on main -> 0' 0 "$(pk 8)"
check '... the README ends at origin/main, as before' "origin/main: $C0|0" "$(tail -n1 "$A/zona/pr-8/README.md")|$(grep -c '^base' "$A/zona/pr-8/README.md")"
check '... measured against main' "merge-base: $C0" "$(grep '^merge-base:' "$A/zona/pr-8/README.md")"
check '... and no stacked warning' 0 "$(grep -c '^FIGYELEM' "$A/out")"
api 9 "$CC" ''
check 'an answer without a base is main -> 0' 0 "$(pk 9)"
check '... the diff is the whole branch against main' 'gyerek.txt szulo.txt ' "$(files "$A/zona/pr-9/diff.patch")"
api 10 "$CC" ', "base": {"ref": "nincs-ilyen"}'
check 'a base branch that cannot be fetched -> 1' 1 "$(pk 10)"
check '... said, and no packet folder left' '1 1' "$(grep -c '^FAIL: fetch, a PR alap-aga nincs-ilyen' "$A/out") $([ -e "$A/zona/pr-10" ]; echo $?)"
for rossz in '-x' 'a..b' 'a b'; do
  api 10 "$CC" ", \"base\": {\"ref\": \"$rossz\"}"
  check "a base name like '$rossz' is not given to git -> 1, no folder" '1 1 1' "$(pk 10) $(grep -c 'alap-aga nem olvashato alaku' "$A/out") $([ -e "$A/zona/pr-10" ]; echo $?)"
done

echo
[ "$fails" = 0 ] && { echo 'all pass'; exit 0; }
echo "FAILED: $fails"; exit 1
