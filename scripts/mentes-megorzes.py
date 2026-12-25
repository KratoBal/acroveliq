#!/usr/bin/env python3
"""ANSWERS: Melyik regi mentes torolheto, ha 48 oraig mind marad, utana 30 napig naponta egy?

mentes-megorzes.py <the copy just stored> < names -- prints the names that may go, one per line (scripts/ai-db-nas-mentes.sh ondemand).

The moment is the just stored copy's own name, not the clock: an old copy only goes when a newer one is there.
Kept: every copy of the last 48 hours; of an older day its last copy, for 30 days; and the newest 12 whatever their age, so that the
first copy after a long outage, or a clock that jumped ahead, does not take every good one with it (barracuda 82372). A name without a readable time is never printed.
"""
import re
import sys
from datetime import datetime, timedelta

ALL = timedelta(hours=48)
DAILY = timedelta(days=30)
ALWAYS = 12


def moment(name):
    m = re.fullmatch(r"[a-z-]+-(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})\.dump", name)
    try:
        return datetime.strptime(m.group(1), "%Y-%m-%d_%H-%M-%S") if m else None
    except ValueError:
        return None


def removable(names, stored):
    newest = moment(stored)
    if newest is None:
        raise ValueError("no time in the stored copy's name: %s" % stored)
    dated = sorted(((moment(n), n) for n in set(names) if moment(n)), reverse=True)
    out, days = [], set()
    for place, (taken, name) in enumerate(dated):
        age = newest - taken
        if age <= ALL or place < ALWAYS:
            days.add(taken.date())
        elif age > DAILY or taken.date() in days:
            out.append(name)
        else:
            days.add(taken.date())
    return out


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: mentes-megorzes.py <the copy just stored> < names", file=sys.stderr)
        sys.exit(2)
    for name in removable(sys.stdin.read().split(), sys.argv[1]):
        print(name)
