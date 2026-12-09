#!/usr/bin/env bash
# ANSWERS: Kell-e felebreszteni az ELES gep lemez-takaritasat (van-e mit takaritani vagy jelezni)?
#
# lemez-kapu.sh eles
#
# Scheduler preCheck of `eles-lemez-takaritas` (card fde4acc2, task t-20261114-lemez-kapu; D-004 Balazs 2026-09-28
# 12:52 UTC is the model for SKIP: no model round when nothing is there to do). SKIP only when EVERY signal is under its
# threshold; any other case wakes the agent with the measurement as a prefix, including an unreachable host (ssh
# failure exits non-zero and the runner fails open).
#
# WHY ONLY THE PROD MACHINE: the test machine's cleanup (`stage-lemez-takaritas`) stays UNCONDITIONAL, every round,
# with no threshold. Balazs, 2026-11-04 18:42/18:45 UTC (main channel, msg 1567610781254811670), word for word: "azert
# mert van hely naponta ketszer torold ami nem kell. nem kell megvarni amig felmegy 80%-ra". So `stage` is refused
# here (exit 2): a gate in front of that cleanup would override the owner. The old, separate gate of the DISABLED
# `stage-gyorsitotar-orjarat` is scripts/precheck/stage-gyorsitotar.sh, unchanged.
#
# WHY A GATE ON PROD: measured 2026-11-14 (exchange/lemez-kapu-meres-2026-11-14.txt), every round of the prod cleanup
# (`50 */6 * * *`) was builder-prune 0 B, the Docker disk 31 percent before and after, Build Cache 0 B: four full
# model-context re-reads a day for nothing. The prod images are NOT a signal (3.1 GB reclaimable, never moves; image
# pruning on prod stays forbidden).
#
# `docker buildx du` is not a fleet-gate operation (refused on the stage host, measured 18:49), so the cache number is
# the `docker system df` Build Cache RECLAIMABLE column (a true number on the stage today: 40.57 GB of 45.06 GB; the 35 MB
# of 2026-09-23 was a momentary state of shared records). If the column ever sticks on the private part, the 80 percent
# disk term still wakes the round.
#
# THRESHOLDS (change them HERE, with the measurement that justifies it):
#   disk            >= 80 percent of the fuller disk (the two disks of the host: / and /var/lib/docker)
#   Build Cache     >= 2 GB reclaimable
#   disk alone      >= 75 percent, when the Build Cache cannot be measured (below)
#
# WHEN `system-df` DOES NOT ANSWER (card 1149b46f, task os-flotta-lemez-kapu-df, acrobot 69738): from 2026-12-07 the prod
# host's `docker system df` did not answer even in 60 s (measured 2026-12-09 20:5x with timeout 60; `df -P` answered in
# 2 s: root 45 percent, Docker disk 70 percent). The 7 s limit cut it every round, the script left with exit 1, and the
# runner woke the agent for nothing: 10 of 11 rounds of week 49 (task_runs: fired 10, skipped 1). Now a failed or
# timed-out `system-df` does not fail the gate: the cache is "not measured", and the decision stands on the disk with
# a lower threshold (it wakes with "cache: nem merve" in its line, and SKIPs under it). A failed `df -P` (an unreachable
# host) still exits 1, and an answer that cannot be parsed still exits 1. The threshold was 70 percent in #511 and is 75
# percent since (acrobot 69750, barracuda 69747): the prod Docker disk moves between 66 and 70 percent (acrobot, 2026-12-09),
# so 70 woke the agent every round with nothing it could do. The wake line also says how the `system-df` call ended
# (no answer in N s, or the exit code it left with): its hanging since 2026-12-07 is a finding of its own.
#
# TIME LIMITS: the runner kills this after 10 s (src/web/schedule-runner.ts runPreCheck), so the two gate operations get
# 2 s (`df -P`) and 7 s (`system-df --format`): 9 s together, one under the runner's. The `system-df` limit was 4 s
# until the first prod run (2026-11-14 19:2x): `docker system df` took 5.07 s on the prod host (measured, timeout 30),
# the 4 s cut it, the script left with exit 1 and the agent was woken without a measurement; the second run fitted and
# read 6.30 GB of cache. A failure is open (never a wrong SKIP) but a SKIP that cannot be trusted saves nothing.
#
# EXIT CODES: 0 SKIP or a wake line; 1 any failed gate call (an unreachable host, a refusal by the gate, a timeout)
# or an answer it cannot parse, and the runner wakes the agent; 2 only a bad argument or `stage`.
set -uo pipefail

case "${1:-}" in
  eles)  HOST=fleet@162.55.216.28 ;;
  stage) echo "lemez-kapu.sh: the stage cleanup is unconditional (Balazs 2026-11-04, msg 1567610781254811670): no gate in front of it" >&2; exit 2 ;;
  *) echo "usage: lemez-kapu.sh eles" >&2; exit 2 ;;
esac
DISK_PCT=80
CACHE_GB=2
DISK_PCT_NO_CACHE=75

# $1: the time limit in seconds, the rest is the gate operation
gate() { local t="$1"; shift; timeout "$t" ssh -o BatchMode=yes -o ConnectTimeout=3 -i /home/marveen/.ssh/id_ed25519_acropora_monitor "$HOST" "$@"; }
# (df's header line has no "%", so the parser below skips it)
m=$(gate 2 df -P) || exit 1
# the cache's call may fail or time out on its own (see WHEN `system-df` DOES NOT ANSWER): then the disk decides alone
t0=$(date +%s)
if c=$(gate 7 system-df --format); then
  m="$m"$'\n'"$c"; CACHE=measured; CACHE_NOTE=""
else
  rc=$?; CACHE=unmeasured
  # 124: `timeout` cut it (the limit, as measured); anything else: the call itself failed, with that code
  if [ "$rc" -eq 124 ]; then CACHE_NOTE="a system-df $(( $(date +%s) - t0 )) s alatt nem valaszolt"; else CACHE_NOTE="a system-df hibaval tert vissza (exit $rc)"; fi
fi
printf '%s\n' "$m" | WHICH="$1" DISK_PCT="$DISK_PCT" CACHE_GB="$CACHE_GB" DISK_PCT_NO_CACHE="$DISK_PCT_NO_CACHE" CACHE="$CACHE" CACHE_NOTE="$CACHE_NOTE" python3 -c '
import os, re, sys
lines = sys.stdin.read().splitlines()
units = {"B": 1, "kB": 1e3, "KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12}
def size(v):
    m = re.match(r"\s*([\d.]+)\s*([kKMGT]?B)", v)
    if not m: raise SystemExit(1)
    return float(m.group(1)) * units[m.group(2)]
disks = []
cache = None
for l in lines:
    if l.startswith("Build Cache|"): cache = size(l.split("|")[2])
    elif "%" in l and not "|" in l: disks.append(int(re.search(r"(\d+)%", l).group(1)))
measured = os.environ["CACHE"] == "measured"
if not disks or (measured and cache is None): raise SystemExit(1)
disk = max(disks)
reasons = []
if not measured:
    if disk >= int(os.environ["DISK_PCT_NO_CACHE"]): reasons.append("lemez %d%% >= %s%% (a cache nem merheto)" % (disk, os.environ["DISK_PCT_NO_CACHE"]))
else:
    if disk >= int(os.environ["DISK_PCT"]): reasons.append("lemez %d%% >= %s%%" % (disk, os.environ["DISK_PCT"]))
    if cache >= float(os.environ["CACHE_GB"]) * 1e9: reasons.append("Build Cache visszanyerheto %.2f GB >= %s GB" % (cache / 1e9, os.environ["CACHE_GB"]))
if not reasons: print("SKIP")
else:
    cache_text = "Build Cache visszanyerheto %.2f GB" % (cache / 1e9) if measured else "cache: nem merve (%s)" % os.environ["CACHE_NOTE"]
    print("[preCheck meres, %s] lemez %d%% (gyoker es Docker-lemez kozul a telebb: %s), %s: %s" % (
        os.environ["WHICH"], disk, "/".join(map(str, disks)), cache_text, "; ".join(reasons)))
'
