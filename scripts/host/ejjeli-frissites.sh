#!/bin/bash
# fleet-ejjeli-frissites -- the supervised nightly update and reboot of an Acropora host
# (acropora-prod-01, acropora-ai-stage-01), run by root from ejjeli-frissites.timer.
#
# WHAT BALÁZS DECIDED (OS thread, 2026-12-11 10:27:33 UTC, msg 1580893800711196763, "mehet" to the
# proposal of msg 1580893609387884545): the two hosts are updated and rebooted SUPERVISED, at night,
# and ONLY on his yes for that day. There is no unattended-upgrades and no automatic reboot without
# a marker.
#
# THE MARKER (the only input that lets this script work): /var/lib/fleet-frissites/jovahagyas,
# written by the fleet user through the gate (`frissites-jovahagy <ÉÉÉÉ-HH-NN>`, docs/fleet-gate.md).
# One line: the date of the RUN in Europe/Budapest. The script works ONLY IF the marker is a regular
# file (not a symlink), owned by the fleet user, at most 64 bytes, and holds exactly today's
# Budapest date. Anything else: one log line, exit 0, nothing else happens. On a match the marker is
# CONSUMED (renamed to jovahagyas.felhasznalt-<date>) BEFORE any work, so one yes is one night: if
# the update or the reboot goes wrong, nothing runs again by itself the next night.
#
# THE WORK: the dpkg/apt locks must be free (else: a log line, exit 0, the marker stays consumed);
# `apt-get update`; `apt-get -y -o Dpkg::Options::=--force-confold --with-new-pkgs upgrade` (NOT
# full-upgrade: no package is removed); then `systemctl reboot` only if /var/run/reboot-required
# exists. The log is /var/log/fleet-frissites.log (0644): a timestamp, the result, the number of
# packages upgraded, the exit codes and whether the host rebooted.
#
# BEFORE THE UPDATE (acrobot 70421, barracuda's review of #517): `dpkg --audit` must be clean. A half-installed or
# half-configured package means a run on a broken package database: it logs, does nothing, the marker stays consumed.
# THE APT OUTPUT stays on the host: the last 200 lines of `apt-get update` and of `apt-get upgrade` go to
# /var/log/fleet-frissites-apt-<day>.log (0600, root): the diagnosis file. The gate's `frissites-allapot` reads only the main
# log, never this one.
#
# WHAT IT NEVER DOES: take a path, a command or a date from anything but the marker's date check;
# reboot without reboot-required; remove a package; run twice for one marker.
#
# USAGE   ejjeli-frissites.sh                       (the timer; no arguments)
#         ejjeli-frissites.sh --test-env <file>     (tests only: the file overrides the paths below)
# INSTALL /usr/local/sbin/fleet-ejjeli-frissites (root:root 0750) with ejjeli-frissites.service and
#         .timer from this directory; the steps: docs/fleet-gate.md, "Éjszakai frissítés".
set -uo pipefail
umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C

MARKER_DIR=/var/lib/fleet-frissites
MARKER="$MARKER_DIR/jovahagyas"
MARKER_OWNER=fleet
MARKER_MAX_BYTES=64
LOG=/var/log/fleet-frissites.log
APT_GET=/usr/bin/apt-get
FUSER=/usr/bin/fuser
DPKG=/usr/bin/dpkg
# the diagnosis file of the day: the tail of apt's own output, root only (the fleet's `frissites-allapot` never reads it)
APT_LOG_PREFIX=/var/log/fleet-frissites-apt-
APT_LOG_TAIL_LINES=200
SYSTEMCTL=/usr/bin/systemctl
REBOOT_FILE=/var/run/reboot-required
# the locks apt and dpkg take; a held one means another package run is on
LOCK_FILES="/var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock"
TODAY=""   # empty: today in Europe/Budapest (a test sets it)

# Tests only. The timer runs the script with no arguments; this is reachable only from a shell.
if [ "${1:-}" = "--test-env" ] && [ -n "${2:-}" ]; then
  # shellcheck disable=SC1090
  . "$2"
  shift 2
fi
[ -n "$TODAY" ] || TODAY="$(TZ=Europe/Budapest date +%F)"

note() {
  # one line per fact: timestamp, then the text; the log is created 0644
  [ -e "$LOG" ] || : > "$LOG" 2>/dev/null
  printf '%s %s\n' "$(date '+%F %T %z')" "$*" >> "$LOG" 2>/dev/null || true
  printf '%s\n' "$*"
}

# ---- 1. the marker: every doubt is "no approval" --------------------------------
if [ ! -e "$MARKER" ] && [ ! -L "$MARKER" ]; then
  note "nincs jovahagyas (nap: $TODAY)"
  exit 0
fi
if [ -L "$MARKER" ]; then note "ervenytelen jovahagyas: szimbolikus link"; exit 0; fi
if [ ! -f "$MARKER" ]; then note "ervenytelen jovahagyas: nem rendes fajl"; exit 0; fi
OWNER="$(stat -c %U -- "$MARKER" 2>/dev/null || echo ?)"
if [ "$OWNER" != "$MARKER_OWNER" ]; then note "ervenytelen jovahagyas: a tulajdonos nem $MARKER_OWNER"; exit 0; fi
SIZE="$(stat -c %s -- "$MARKER" 2>/dev/null || echo 99999)"
if [ "$SIZE" -gt "$MARKER_MAX_BYTES" ]; then note "ervenytelen jovahagyas: tul nagy ($SIZE bajt)"; exit 0; fi
# exactly the date, with at most one line end: `$(...)` strips only line ends, so the size check above is what keeps
# a longer file out (10 characters, plus one newline at most)
CONTENT="$(head -c "$MARKER_MAX_BYTES" -- "$MARKER" 2>/dev/null)"
if [ "$CONTENT" != "$TODAY" ] || [ "$SIZE" -gt 11 ]; then
  note "ervenytelen jovahagyas: nem a mai nap ($TODAY)"
  exit 0
fi

# ---- 2. one yes is one night: consume the marker BEFORE any work -----------------
# -T: the target is a file name, never a directory to move into (the marker's directory is the fleet user's)
if ! mv -T -- "$MARKER" "$MARKER.felhasznalt-$TODAY" 2>/dev/null; then
  note "a jovahagyas nem fogyaszthato el, nem dolgozom (nap: $TODAY)"
  exit 1
fi
note "jovahagyas elfogadva es elfogyasztva ($TODAY), a frissites indul"

# ---- 3. the update -------------------------------------------------------------------
for lockfile in $LOCK_FILES; do
  [ -e "$lockfile" ] || continue
  if "$FUSER" -s "$lockfile" >/dev/null 2>&1; then
    note "a dpkg/apt zar foglalt ($lockfile): nem frissitek, a jovahagyas elfogyott, ujrainditas: nem"
    exit 0
  fi
done

# a half-installed package is a broken database: nothing runs on it (`dpkg --audit` prints the broken ones, and nothing when clean)
AUDIT_OUT="$("$DPKG" --audit 2>&1)"
AUDIT_RC=$?
if [ -n "$AUDIT_OUT" ] || [ "$AUDIT_RC" -ne 0 ]; then
  note "a dpkg --audit nem tiszta (kilepesi kod $AUDIT_RC, $(printf '%s\n' "$AUDIT_OUT" | grep -c .) sor): nem frissitek, a jovahagyas elfogyott, ujrainditas: nem"
  exit 0
fi

# the diagnosis file: created 0600 root before anything is written to it
APT_LOG="$APT_LOG_PREFIX$TODAY.log"
( umask 077; : >> "$APT_LOG" ) 2>/dev/null
chmod 0600 -- "$APT_LOG" 2>/dev/null || true
apt_note() {
  # $1 title, $2 exit code, $3 the output: only its tail is kept
  {
    printf '== %s (%s, kilepesi kod %s) ==\n' "$1" "$(date '+%F %T %z')" "$2"
    printf '%s\n' "$3" | tail -n "$APT_LOG_TAIL_LINES"
  } >> "$APT_LOG" 2>/dev/null || true
}

export DEBIAN_FRONTEND=noninteractive
UPDATE_OUT="$("$APT_GET" update 2>&1)"
UPDATE_RC=$?
apt_note "apt-get update" "$UPDATE_RC" "$UPDATE_OUT"
if [ "$UPDATE_RC" -ne 0 ]; then
  note "apt-get update hiba: kilepesi kod $UPDATE_RC, nem frissitek, ujrainditas: nem"
  exit 0
fi
UPGRADE_OUT="$("$APT_GET" -y -o Dpkg::Options::=--force-confold --with-new-pkgs upgrade 2>&1)"
UPGRADE_RC=$?
apt_note "apt-get upgrade" "$UPGRADE_RC" "$UPGRADE_OUT"
UPGRADED="$(printf '%s\n' "$UPGRADE_OUT" | sed -n 's/^\([0-9][0-9]*\) upgraded.*/\1/p' | tail -n 1)"
[ -n "$UPGRADED" ] || UPGRADED="ismeretlen"
if [ "$UPGRADE_RC" -ne 0 ]; then
  note "apt-get upgrade hiba: kilepesi kod $UPGRADE_RC, frissitett csomag: $UPGRADED, ujrainditas: nem"
  exit 0
fi

# ---- 4. the reboot, only when the system asks for it ------------------------------
if [ -e "$REBOOT_FILE" ]; then
  note "kesz: kilepesi kod 0, frissitett csomag: $UPGRADED, ujrainditas: igen (reboot-required)"
  exec "$SYSTEMCTL" reboot
fi
note "kesz: kilepesi kod 0, frissitett csomag: $UPGRADED, ujrainditas: nem (nincs reboot-required)"
exit 0
