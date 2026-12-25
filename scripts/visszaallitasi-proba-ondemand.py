#!/usr/bin/env python3
"""ANSWERS: A NAS-rol visszatoltott OnDemand-mentesben megvan-e minden sor, ami a mentes pillanataban az elo adatbazisban allt?

visszaallitasi-proba-ondemand.py "<visszatoltve>" "<elo>" -- the OnDemand branch of scripts/visszaallitasi-proba.sh.

Restored: "Film=3 ..." (the gate's restore-probe ondemand). Live: "Film=3/4 ..." = the rows that existed when the dump was taken, and
the rows today (ondemand-counts). These tables only grow, so a whole dump holds no fewer than the first number and no more than the
second. An empty database (before the first film) passes and is said to be empty. Exit 0 when every table passes, 1 otherwise.
"""
import sys

TABLES = ("Film", "ScriptImport", "ScriptBlock", "BlockRevision", "Shot", "ShotOperation")


def parse(line):
    return dict(kv.split("=", 1) for kv in line.split() if "=" in kv)


def main(got, live):
    g, l = parse(got), parse(live)
    fails, rows = [], 0
    for t in TABLES:
        then, _, today = l.get(t, "").partition("/")
        have = g.get(t, "")
        if not (have.isdigit() and then.isdigit() and today.isdigit()):
            fails.append("%s: nem merheto (visszatoltve %s, elo %s)" % (t, have or "nincs", l.get(t) or "nincs"))
        elif not int(then) <= int(have) <= int(today):
            fails.append("%s: a visszatoltott mentesben %s sor van, a mentes idejen %s volt, most %s" % (t, have, then, today))
        else:
            rows += int(have)
    for f in fails:
        print("FAIL[ondemand]: %s" % f)
    if not fails:
        print("   minden tabla teljes, %d sor" % rows if rows else "   az adatbazis meg ures, a szerkezete visszatoltheto")
    return 1 if fails else 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print('usage: visszaallitasi-proba-ondemand.py "<visszatoltve>" "<elo>"', file=sys.stderr)
        sys.exit(2)
    sys.exit(main(*sys.argv[1:3]))
