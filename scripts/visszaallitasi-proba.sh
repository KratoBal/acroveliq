#!/usr/bin/env bash
# ANSWERS: Vissza lehet-e TENYLEG tolteni a NAS-on allo mentest, es mi van benne (a heti visszaallitasi proba)?
#
# visszaallitasi-proba.sh -- restore the NEWEST backup FROM THE NAS COPY, check it, throw it away.
#
# WHY (Balazs, 2026-10-07 17:05 UTC, security thread: "Tudunk olyat hogy idonkent lefut egy proba
# visszallitas?"). Until today no backup had ever been restored, apart from one partial load on
# 2026-08-29. A dump that was never loaded is a hope, not a backup.
#
# THE RULE THAT MAKES THIS A TEST: the file is DOWNLOADED FROM THE NAS, never re-dumped. A fresh
# dump proves the database works; only the stored copy proves the backup works.
#
# WHAT IT COVERS TODAY
#   fleet  Acropora_Backup/acrobot-fleet/*.db.gz     sqlite integrity_check, the four tables, row counts vs live,
#                                                    and the newest rows as fresh as live was at the file's time
#   ai     Acropora_Backup/acropora-ai/*.dump        pg_restore into a throwaway postgres:16
#                                                    container on the stage machine, row counts
#                                                    vs the live AI database, then removed; the
#                                                    newest message as fresh as live was at the
#                                                    dump's time (needs the reinstalled host gate)
#   ondemand  Acropora_Backup/acropora-ondemand/*.dump  the same throwaway container (restore-probe ondemand); every table holds no
#                                                    fewer rows than live had when the dump was taken, and no more than today
#   os, commerce, docstore                           NOT restored here: only the RESULT is read
#                    Acropora_Backup/acropora-restore-probe/result-*.json  (the newest one)
#
# WHY THE LAST THREE ARE DIFFERENT. Their files are 0600, owner acropora-backup, and the fleet's
# NAS account (AcroBot) cannot read them (measured again 2026-10-13 23:37; the document-store
# directory cannot even be listed). Balazs, 2026-10-13 17:07:37 UTC (Token thread, msg
# 1559613596789383233): the fleet's rights do NOT grow for this. So the restore runs on the
# production host under the backups' own identity (scripts/host/acropora-restore-probe.sh,
# weekly, Sunday 04:40) and the fleet reads its JSON, through scripts/visszaallitasi-proba-eredmeny.py.
# A result older than PROBA_RESULT_MAX_AGE_H (default 192, eight days) is a stopped probe.
#
# USAGE   bash scripts/visszaallitasi-proba.sh [fleet|ai|ondemand|os|commerce|docstore|host|all]   (default: all)
#         host = os + commerce + docstore
# EXIT 0 only if every covered backup restored and passed its checks.
#
# THE RESTORE TIME IS PART OF THE LAST LINE (Security Baseline B37, task b37-rto-meres, acrobot 67377): mentes-cron.sh
# writes only that line to its log, so the measured time of each kind lives where the weekly result is read, not in an
# output nobody keeps. Per kind: the download from the NAS, the restore (fleet: unpack and check; ai: the throwaway
# pg_restore on the stage), and the file's size.
# A MISSING or a ZERO value is shown as such on that line (D12, acrobot 67950): "NEM MERT" for a missing time or size, "NULLA" for a zero one. This is the RESTORE into an empty database with the dump at hand, the
# RTO's base, NOT a full recovery (new machine, image, DNS, secrets): that one is not measured here. The host-side kinds
# (os, commerce, docstore) carry the dump's size (the result JSON's file_bytes, remote_bytes for the document store) and NO time:
# the host script's result JSON has none ("ido NEM MERT" on the line, with the reason), and it may not change in this tree
# alone, because this probe fails any host result whose script hash is not this tree's file (the line "the installed
# host script must be the one in this tree" below), and the host is reinstalled only by a root step.

set -uo pipefail
ROOT=/home/marveen/marveen
# PROBA_ROOT points the probe at the vitest fake tree, and ONLY together with PROBA_TESZT=1 (barracuda, review of #452): this
# is a proving script, and an environment variable that quietly moved it onto another tree would prove that tree instead.
# Set without the switch, the probe stops (exit 2) and says so, rather than measuring anything. (The shell test seds the
# literal ROOT line above, so that line stays as it is.)
if [ -n "${PROBA_ROOT:-}" ]; then
  if [ "${PROBA_TESZT:-}" != 1 ]; then
    echo "HIBA: PROBA_ROOT be van allitva PROBA_TESZT=1 nelkul: a proba nem mer mas fat, mint $ROOT (kilepes 2)"
    exit 2
  fi
  ROOT="$PROBA_ROOT"
fi
KEY=/home/marveen/.ssh/id_ed25519_csupor_backup
NAS=AcroBot@100.98.191.44
STAGE=fleet@100.88.199.87
PROD=fleet@162.55.216.28
STAGE_KEY=/home/marveen/.ssh/id_ed25519_acropora_monitor
AI_LIVE=cpnjvtte02yakzs9vb0jffky
WORK="$ROOT/store/backup-work/proba"
WHAT="${1:-all}"
FAILS=0
mkdir -p "$WORK"
# ms_now: milliseconds of a MONOTONIC clock (/proc/uptime, which never steps back); secs <from_ms> <to_ms>: the difference in
# seconds, one decimal. Not `date`: the wall clock can be stepped back while a restore runs, and the CI measured "-0.3s" (#454).
ms_now() { local up _; read -r up _ < /proc/uptime; awk -v u="$up" 'BEGIN { printf "%d", u * 1000 }'; }
secs() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", (b - a) / 1000 }'; }
TIMES=""   # "fleet 2.1s (letoltes 0.4s, 12345 bajt), ai ..." for the last line
add_time() { TIMES="${TIMES:+$TIMES, }$1"; }
# THE TWO FIELDS OF A KIND, SHOWN EVEN WHEN THEY ARE NOT THERE (D12, the RTO's base, acrobot 67950): a restore time and a dump size. A
# missing value reads "NEM MERT" and a zero reads "NULLA", on the last line itself, so neither can pass as a quiet empty or a plain 0.
mezo_ido() {  # $1, $2: the monotonic clock readings in ms (start, end), either may be empty
  [ -n "$1" ] && [ -n "$2" ] || { printf 'ido NEM MERT'; return; }
  # a step that took less than the one decimal shows (under 50 ms) is below the resolution, NOT zero: "<0.1s"; only a non-positive
  # difference (the clock did not move) is NULLA. The clock is /proc/uptime, whose resolution is 10 ms: a step under 10 ms reads NULLA
  # (barracuda, #496), which says the clock did not move, not that the step took no time; a restore or an unpack and check is never that short.
  if [ "$(( $2 - $1 ))" -le 0 ]; then printf '0.0s NULLA'
  elif [ "$(( $2 - $1 ))" -lt 50 ]; then printf '<0.1s'
  else printf '%ss' "$(secs "$1" "$2")"; fi
}
mezo_meret() {  # $1: bytes, or empty
  [ -n "$1" ] || { printf 'meret NEM MERT'; return; }
  if [ "$1" -gt 0 ] 2>/dev/null; then printf '%s bajt' "$1"; else printf '%s bajt NULLA' "$1"; fi
}

nas_ls() { timeout 120 sftp -o BatchMode=yes -o ConnectTimeout=15 -i "$KEY" "$NAS" <<<"ls -1 $1" 2>/dev/null | /bin/grep -v '^sftp>'; }
nas_lsl() { timeout 120 sftp -o BatchMode=yes -o ConnectTimeout=15 -i "$KEY" "$NAS" <<<"ls -ln $1" 2>/dev/null | /bin/grep -v '^sftp>'; }
nas_get() { timeout 900 sftp -o BatchMode=yes -o ConnectTimeout=15 -i "$KEY" "$NAS" <<<"get $1 $2" >/dev/null 2>&1; }
sssh() { timeout "${T:-300}" ssh -o BatchMode=yes -o ConnectTimeout=10 -i "$STAGE_KEY" "$STAGE" "$@"; }
fail() { echo "FAIL[$1]: $2"; FAILS=$((FAILS + 1)); }
# A backup older than this is a stopped backup, even if it restores fine.
MAX_AGE_H="${PROBA_MAX_AGE_H:-36}"
age_ok() {  # $1 label, $2 file name with YYYY-MM-DD_HH-MM-SS
  local ts; ts=$(printf '%s' "$2" | /bin/grep -o '[0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}_[0-9]\{2\}-[0-9]\{2\}' | head -1)
  local e; e=$(date -d "$(printf '%s' "${ts%_*} ${ts#*_}" | sed 's/-\([0-9][0-9]\)$/:\1/')" +%s 2>/dev/null || echo 0)
  local h=$(( ($(date +%s) - e) / 3600 ))
  echo "   kor: $h ora"
  [ "$e" -gt 0 ] && [ "$h" -le "$MAX_AGE_H" ] || fail "$1" "a legujabb mentes $h oras (hatar $MAX_AGE_H): a mentes leallhatott"
}
# The throwaway container is the fleet-gate's (B8): its restore-probe starts it,
# sweeps earlier leftovers and removes it on any exit, on the stage host.

if [ "$WHAT" = all ] || [ "$WHAT" = fleet ]; then
  echo "== flotta"
  F=$(nas_ls Acropora_Backup/acrobot-fleet | /bin/grep -o 'acrobot-fleet-[0-9_-]*\.db\.gz' | sort | tail -1)
  if [ -z "$F" ]; then fail fleet "nincs fajl a NAS-on"; else
    age_ok fleet "$F"
    rm -f "$WORK/fleet.db.gz" "$WORK/fleet.db"
    T0=$(ms_now)
    nas_get "Acropora_Backup/acrobot-fleet/$F" "$WORK/fleet.db.gz"
    T1=$(ms_now); SIZE=$(stat -c %s "$WORK/fleet.db.gz" 2>/dev/null)
    if ! gunzip -c "$WORK/fleet.db.gz" > "$WORK/fleet.db" 2>/dev/null; then fail fleet "$F nem bonthato ki"; add_time "fleet nem merheto (nem bonthato ki)"; else
      # integrity, the four tables, their counts against live, and (card 1c3b73dc) the content's freshness against what the live
      # database held at the file's time: scripts/visszaallitasi-proba-flotta.py
      python3 "$ROOT/scripts/visszaallitasi-proba-flotta.py" "$WORK/fleet.db" "$ROOT/store/claudeclaw.db" "$F" || FAILS=$((FAILS + 1))
      T2=$(ms_now)
      echo "   ido: letoltes $(secs "$T0" "$T1")s, kibontas es ellenorzes $(secs "$T1" "$T2")s, $(mezo_meret "$SIZE")"
      add_time "fleet $(mezo_ido "$T1" "$T2") (letoltes $(secs "$T0" "$T1")s, $(mezo_meret "$SIZE"))"
    fi
    rm -f "$WORK/fleet.db.gz" "$WORK/fleet.db"
  fi
fi

if [ "$WHAT" = all ] || [ "$WHAT" = ai ]; then
  echo "== AI adatbazis"
  F=$(nas_ls Acropora_Backup/acropora-ai | /bin/grep -o 'acropora-ai-[0-9_-]*\.dump' | sort | tail -1)
  if [ -z "$F" ]; then fail ai "nincs fajl a NAS-on"; else
    age_ok ai "$F"
    rm -f "$WORK/ai.dump"; T0=$(ms_now); nas_get "Acropora_Backup/acropora-ai/$F" "$WORK/ai.dump"
    T1=$(ms_now); SIZE=$(stat -c %s "$WORK/ai.dump" 2>/dev/null)
    # EXACT counts, not pg_stat n_live_tup: the statistics are estimates, and on 2026-10-07 the
    # live database reported 6 messages where count(*) gave hundreds (never analyzed). The
    # restore-probe runs this same query on the restored copy (the query is fixed in the gate).
    # newest= (card f7d08f28): the newest live message AT the dump's time (its name, local time, taken before the dump); the gate
    # prints the restored copy's newest. Measured against live, as on the fleet branch, so a quiet AI does not fail a good dump.
    FT=$(python3 -c 'import re,sys,time
m = re.search(r"(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})", sys.argv[1])
print(int(time.mktime(time.strptime("%s %s:%s:%s" % m.groups(), "%Y-%m-%d %H:%M:%S"))) if m else "")' "$F")
    # a name without a time would compare against nothing and pass in silence (to_timestamp(0) has no live row before it)
    [ -n "$FT" ] || fail ai "a fajlnevbol nem olvashato ki az ido: $F"
    # The counts and the newest are TWO queries (2026-11-29, rc=1 with an empty live line): fleet_ro reads one column per table
    # on the AI database, count(*) needs any one of them but max(created_at) needs that column, and one select fails as a whole.
    # So a refused newest leaves the counts measured and reaches the checker as newest=nemmert (NOT MEASURED, not a FAIL);
    # the fix is here, not a wider grant (fleet_ro's rights are a permission_change).
    QC="select 'conversations='||(select count(*) from conversations)||' messages='||(select count(*) from messages)||' answer_ratings='||(select count(*) from answer_ratings)"
    QN="select 'newest='||coalesce((select extract(epoch from max(created_at))::bigint from messages where created_at <= to_timestamp(${FT:-0}))::text, 'none')"
    if ! GOT=$(T=900 sssh restore-probe < "$WORK/ai.dump" 2> "$WORK/ai-restore.err"); then
      fail ai "a visszatoltes hibaval tert vissza: $(head -c 300 "$WORK/ai-restore.err")"
      add_time "ai nem merheto (a visszatoltes hibaval tert vissza)"
    else
      T2=$(ms_now)
      echo "   ido: letoltes $(secs "$T0" "$T1")s, visszatoltes $(secs "$T1" "$T2")s, $(mezo_meret "$SIZE")"
      add_time "ai $(mezo_ido "$T1" "$T2") (letoltes $(secs "$T0" "$T1")s, $(mezo_meret "$SIZE"))"
    fi
    LIVE=$(printf '%s;\n' "$QC" | sssh psql-ro "$AI_LIVE" acropora_ai tuples)
    LIVE_N=$(printf '%s;\n' "$QN" | sssh psql-ro "$AI_LIVE" acropora_ai tuples 2> "$WORK/ai-newest.err")
    case "$LIVE_N" in
      newest=*) LIVE="$LIVE $LIVE_N" ;;
      *) echo "   elo newest nem olvashato: $(head -c 200 "$WORK/ai-newest.err" | /bin/tr '\n' ' ')"
         [ -n "$LIVE" ] && LIVE="$LIVE newest=nemmert" ;;
    esac
    rm -f "$WORK/ai-newest.err"
    echo "   $F"; echo "   visszatoltve: $GOT"; echo "   elo:          $LIVE"
    # Every count must be a positive number and not above the live one; an empty or schema-only
    # restore prints "conversations=0 ..." which is not an empty string (barracuda's review).
    python3 "$ROOT/scripts/visszaallitasi-proba-ai.py" "$GOT" "$LIVE" "$F" || FAILS=$((FAILS + 1))
    rm -f "$WORK/ai.dump"
  fi
fi

if [ "$WHAT" = all ] || [ "$WHAT" = ondemand ]; then
  echo "== OnDemand adatbazis"
  F=$(nas_ls Acropora_Backup/acropora-ondemand | /bin/grep -o 'acropora-ondemand-[0-9_-]*\.dump' | sort | tail -1)
  FT=$(python3 -c 'import re,sys,time
m = re.search(r"(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})", sys.argv[1])
print(int(time.mktime(time.strptime("%s %s:%s:%s" % m.groups(), "%Y-%m-%d %H:%M:%S"))) if m else "")' "$F")
  if [ -z "$FT" ]; then fail ondemand "nincs fajl a NAS-on (vagy a neveben nincs ido): ${F:-ures}"; else
    # it is taken every 4 hours: two missed ones are a stopped backup
    MAX_AGE_H=9 age_ok ondemand "$F"
    rm -f "$WORK/ondemand.dump"; T0=$(ms_now); nas_get "Acropora_Backup/acropora-ondemand/$F" "$WORK/ondemand.dump"
    T1=$(ms_now); SIZE=$(stat -c %s "$WORK/ondemand.dump" 2>/dev/null)
    if ! GOT=$(T=900 sssh restore-probe ondemand < "$WORK/ondemand.dump" 2> "$WORK/ondemand-restore.err"); then
      fail ondemand "a visszatoltes hibaval tert vissza: $(head -c 300 "$WORK/ondemand-restore.err")"
      add_time "ondemand nem merheto (a visszatoltes hibaval tert vissza)"
    else
      T2=$(ms_now)
      add_time "ondemand $(mezo_ido "$T1" "$T2") (letoltes $(secs "$T0" "$T1")s, $(mezo_meret "$SIZE"))"
      LIVE=$(timeout 300 ssh -o BatchMode=yes -o ConnectTimeout=10 -i "$STAGE_KEY" "$PROD" ondemand-counts "$FT" < /dev/null)
      echo "   $F"; echo "   visszatoltve: $GOT"; echo "   elo (akkor/ma): $LIVE"
      python3 "$ROOT/scripts/visszaallitasi-proba-ondemand.py" "$GOT" "$LIVE" || FAILS=$((FAILS + 1))
    fi
    rm -f "$WORK/ondemand.dump" "$WORK/ondemand-restore.err"
  fi
fi

HOST_KINDS=""
case "$WHAT" in all|host) HOST_KINDS="os commerce docstore" ;; os|commerce|docstore) HOST_KINDS="$WHAT" ;; esac
if [ -n "$HOST_KINDS" ]; then
  echo "== host-oldali proba (eles gep): $HOST_KINDS"
  # WHO OWNS THE FOLDER decides whether its PASS means anything. Our own account (AcroBot) can
  # create folders in Acropora_Backup (it owns acrobot-fleet and acropora-ai, made by our
  # scripts' mkdir; acrobot's listing 2026-10-13 23:37), so it could also pre-create this one and
  # put a fake PASS there. The folder must be the backup account's and not writable by others.
  # Mode bits are what sftp shows; a Synology ACL is checked once by hand (step sheet, step 3).
  OWNER_UID="${PROBA_RESULT_OWNER_UID:-1032}"
  DIRLINE=$(nas_lsl Acropora_Backup | /bin/grep -E ' Acropora_Backup/acropora-restore-probe$')
  F=$(nas_ls Acropora_Backup/acropora-restore-probe | /bin/grep -o 'result-[0-9_-]*\.json' | sort | tail -1)
  # Fail closed: a result whose folder could not be measured (the listing failed, or printed
  # another shape than this grep expects) is not trusted (barracuda, #93). The shape with the
  # "Acropora_Backup/" prefix is acrobot's real listing of 2026-10-13 23:37.
  if [ -n "$F" ] && [ -z "$DIRLINE" ]; then
    for k in $HOST_KINDS; do fail "$k" "van eredmeny, de az eredmeny-mappa tulajdonosa nem merheto (az ls -ln sora hianyzik)"; done
    HOST_KINDS=""
  elif [ -n "$DIRLINE" ] && ! printf '%s\n' "$DIRLINE" | awk -v u="$OWNER_UID" '$1 == "drwxr-xr-x" && $3 == u { f = 1 } END { exit !f }'; then
    for k in $HOST_KINDS; do fail "$k" "az eredmeny-mappa joga vagy tulajdonosa nem a varhato (drwxr-xr-x, uid $OWNER_UID): $(printf '%s' "$DIRLINE" | /bin/tr -s ' ' | cut -d' ' -f1,3,4)"; done
    HOST_KINDS=""
  fi
  if [ -z "$HOST_KINDS" ]; then
    :
  elif [ -z "$F" ]; then
    for k in $HOST_KINDS; do fail "$k" "nincs eredmeny a NAS-on (Acropora_Backup/acropora-restore-probe): a host-oldali proba nem fut"; done
  else
    rm -f "$WORK/host-result.json"; nas_get "Acropora_Backup/acropora-restore-probe/$F" "$WORK/host-result.json"
    echo "   $F"
    # the installed host script must be the one in this tree: an outdated or edited copy fails
    WANT=$(sha256sum "$ROOT/scripts/host/acropora-restore-probe.sh" 2>/dev/null | cut -d' ' -f1)
    [ -n "$WANT" ] || WANT=missing
    for k in $HOST_KINDS; do
      echo "   -- $k"
      # the checker's own lines are shown as before; its `MERET <kind> <bytes>` line is the dump's size from the host result
      OUT=$(python3 "$ROOT/scripts/visszaallitasi-proba-eredmeny.py" "$WORK/host-result.json" "$k" "${PROBA_RESULT_MAX_AGE_H:-192}" "$WANT"); RC=$?
      printf '%s\n' "$OUT" | /bin/grep -v '^MERET '
      [ "$RC" -eq 0 ] || FAILS=$((FAILS + 1))
      HSIZE=$(printf '%s\n' "$OUT" | sed -n "s/^MERET $k //p" | head -1)
      # the host result carries NO restore time (the host script may not change in this tree alone, see above): said on the line, not left out
      add_time "$k ido NEM MERT (a hosti eredmeny nem ad idot), $(mezo_meret "$HSIZE")"
    done
    rm -f "$WORK/host-result.json"
  fi
fi

echo
SUFFIX="${TIMES:+ | visszatoltes: $TIMES}"
if [ "$FAILS" -eq 0 ]; then echo "KESZ. minden lefedett mentes visszatoltheto ($WHAT)$SUFFIX"; else echo "FAIL. $FAILS hiba$SUFFIX"; exit 1; fi
