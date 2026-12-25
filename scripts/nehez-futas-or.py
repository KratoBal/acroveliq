#!/usr/bin/env python3
"""ANSWERS: elfogy-e a flotta memoriaja egy nehez futas alatt, ami EZE az agense; ha igen, leallitja a futast (nem az agenst).

nehez-futas-or.py   (az agens sajat felhasznalojan fut, egy peldany; a heavy-run-gate.py horog inditja el; nem LLM)

WHY (task flotta-memoria-or, acrobot 81737 and 81739; the box froze on 2026-12-25 about 11:20): a full jest started from a
script file, outside futtat, filled the memory. The gate reads the command line and cannot see such a run; the minute guard
(memoria-or.py) runs as marveen and may not signal another user's process (measured 2026-12-25 12:02: EPERM). This one runs
as the agent, so it needs no new right: it can only stop what the agent itself started.

WHAT IT DOES, once a second: reads the free memory (scripts/kontener_memoria.py, the number futtat's watchdog and
memoria-or use). Below 1 GB on two readings in a row it stops this user's LARGEST heavy run (scripts/nehez_futas.py),
if that holds at least 512 MB: a small one frees nothing. A run inside futtat has its own watchdog and gets six readings.
When claude is gone for 30 seconds the agent was stopped: a heavy run that outlived it is stopped too, then this ends.
It also ends when one of its three files changed: the next Bash call of the agent starts the new version.

FIXED SIZE: nothing grows with time (the known processes are the living ones, the event list holds 20). It starts no
process. WHO WATCHES IT: it touches agents/<name>/.nehez-futas-or.json every 20 seconds, only while it can read the free
memory (without that number it guards nothing); memoria-or.py reads that every minute, says when it goes stale beside a running claude, and sends the events of the file to Discord.

The test hands in NEHEZ_OR_* (folder, fake memory files, times, sizes, the name of claude, and NEHEZ_OR_PGIDS: the only
process groups it may touch, or it would stop the test runner itself); in production all are empty.
"""
from __future__ import annotations

import fcntl
import json
import os
import pwd
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nehez_futas  # noqa: E402
from kontener_memoria import available_kb  # noqa: E402


def versions() -> list[int]:
    """The three files the rules are in: this one, what a heavy run is and how it is stopped, how the free room is read."""
    here = os.path.dirname(os.path.abspath(__file__))
    return [os.stat(os.path.join(here, name)).st_mtime_ns for name in ("nehez-futas-or.py", "nehez_futas.py", "kontener_memoria.py")]


def number(name: str, default: float) -> float:
    return float(os.environ.get(name) or default)


MEMINFO = os.environ.get("NEHEZ_OR_MEMINFO") or "/proc/meminfo"
CGROUP = os.environ.get("NEHEZ_OR_CGROUP") or "/sys/fs/cgroup"
AGENT = os.environ.get("NEHEZ_OR_AGENT_COMM") or "claude"
INTERVAL_S = number("NEHEZ_OR_INTERVAL_S", 1)
HEARTBEAT_S = number("NEHEZ_OR_HEARTBEAT_S", 20)
GONE_S = number("NEHEZ_OR_GONE_S", 30)
ONLY = {int(x) for x in (os.environ.get("NEHEZ_OR_PGIDS") or "").split(",") if x}
FLOOR_MB = 1024
LOOK_MB = 2048  # below this the process table is read, so the command lines are known before the pressure
RUN_MB = int(number("NEHEZ_OR_RUN_MB", 512))
STRIKES = 2
STRIKES_IN_RUNNER = 6
EVENTS = 20


def folder() -> str | None:
    """The agent's own folder; None for a user that is not an agent."""
    if os.environ.get("NEHEZ_OR_DIR"):
        return os.environ["NEHEZ_OR_DIR"]
    user = pwd.getpwuid(os.getuid()).pw_name
    path = os.path.join("/home/marveen/marveen/agents", user[len("agent-"):]) if user.startswith("agent-") else ""
    return path if path and os.path.isdir(path) else None


class State:
    def __init__(self, path: str):
        self.path = path
        self.events: list[dict] = []
        try:
            with open(path, encoding="utf-8") as fh:
                self.events = [e for e in json.load(fh).get("events", []) if isinstance(e, dict)][-EVENTS:]
        except (OSError, ValueError, AttributeError):
            pass

    def save(self) -> None:
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"pid": os.getpid(), "events": self.events}, fh)
        os.chmod(tmp, 0o644)
        os.replace(tmp, self.path)

    def beat(self) -> None:
        try:
            os.utime(self.path)
        except FileNotFoundError:
            self.save()

    def add(self, run: nehez_futas.Run, why: str, free_mb: int | None, done: bool) -> None:
        last = self.events[-1]["id"] if self.events and isinstance(self.events[-1].get("id"), int) else 0
        # the id is the time, moved on when two fall into one second: the reader keeps the last one it has seen
        event = {"id": max(int(time.time()), last + 1), "why": why, "kind": run.kind, "mb": run.mb, "free_mb": free_mb,
                 "in_futtat": run.in_runner, "done": done}
        self.events = (self.events + [event])[-EVENTS:]
        self.save()


def mine(procs: dict, known: dict) -> list:
    return [r for r in nehez_futas.runs(procs, known) if not ONLY or procs[r.root].pgid in ONLY]


def main() -> int:
    home = folder()
    if home is None:
        return 0
    lock = os.open(os.path.join(home, ".nehez-futas-or.lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0
    own = versions()
    state = State(os.path.join(home, ".nehez-futas-or.json"))
    state.save()
    kinds = nehez_futas.Kinds()
    uid = os.getuid()
    strikes = 0
    beat = seen = time.monotonic()
    while True:
        time.sleep(INTERVAL_S)
        clock = time.monotonic()
        kb, _ = available_kb(MEMINFO, CGROUP)
        free = None if kb is None else kb // 1024
        strikes = strikes + 1 if free is not None and free < FLOOR_MB else 0
        minute = clock - beat >= HEARTBEAT_S
        if minute:
            beat = clock
            if free is not None:
                state.beat()
            try:
                if versions() != own:
                    return 0
            except OSError:
                return 0  # taken away: the hook starts what stands there next
        if not (minute or free is not None and free < LOOK_MB or clock - seen >= GONE_S):
            continue
        procs = nehez_futas.table(uid)
        known = kinds.of(procs)
        if any(p.comm == AGENT for p in procs.values()):
            seen = clock
        elif clock - seen >= GONE_S:
            for run in mine(procs, known):
                state.add(run, "arva", free, nehez_futas.stop(run))
            return 0
        if strikes < STRIKES:
            continue
        for run in mine(procs, known):
            if run.mb >= RUN_MB and (not run.in_runner or strikes >= STRIKES_IN_RUNNER):
                state.add(run, "nyomas", free, nehez_futas.stop(run))
                strikes = 0
                break


if __name__ == "__main__":
    sys.exit(main())
