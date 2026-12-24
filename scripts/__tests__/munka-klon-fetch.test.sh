#!/usr/bin/env bash
# Guard for scripts/munka-klon-fetch.sh: origin/main is refreshed in every clone, PR heads only in the listed ones,
# and no work tree or HEAD moves. Run: bash scripts/__tests__/munka-klon-fetch.test.sh   Exit 0 = all pass.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "  [PASS] $1"; else echo "  [FAIL] $1: expected '$2', got '$3'"; fails=$((fails + 1)); fi; }
g() { git -C "$1" -c user.name=t -c user.email=t@t -c init.defaultBranch=main "${@:2}"; }

git init -q -b main "$T/origin"
g "$T/origin" commit -q --allow-empty -m first
git clone -q "$T/origin" "$T/plain"; git clone -q "$T/origin" "$T/withpr"
g "$T/origin" commit -q --allow-empty -m second
MAIN="$(g "$T/origin" rev-parse HEAD)"
PRHEAD="$(g "$T/origin" commit-tree "HEAD^{tree}" -p HEAD -m pr)"
g "$T/origin" update-ref refs/pull/7/head "$PRHEAD"
printf '#!/bin/sh\nexec git "$@"\n' > "$T/auth.sh"
BEFORE="$(g "$T/withpr" rev-parse HEAD)"

MUNKA_KLONOK="$T/plain $T/withpr" MUNKA_KLON_PR_KLONOK="$T/withpr" MUNKA_KLON_GIT_AUTH="$T/auth.sh" \
  bash "$HERE/../munka-klon-fetch.sh" > "$T/out" 2>&1
check 'exit code' 0 "$?"
check 'main refreshed in the plain clone' "$MAIN" "$(g "$T/plain" rev-parse origin/main)"
check 'main refreshed in the PR clone' "$MAIN" "$(g "$T/withpr" rev-parse origin/main)"
check 'the PR head is readable in the listed clone' "$PRHEAD" "$(g "$T/withpr" rev-parse refs/remotes/pull/7)"
check 'no PR head in the other clone' 1 "$(g "$T/plain" cat-file -e "$PRHEAD" 2>/dev/null; [ $? -ne 0 ] && echo 1)"
check 'HEAD did not move' "$BEFORE" "$(g "$T/withpr" rev-parse HEAD)"

echo
[ "$fails" = 0 ] && { echo 'all pass'; exit 0; }
echo "FAILED: $fails"; exit 1
