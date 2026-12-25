#!/usr/bin/env python3
"""Heavy runs (jest, vitest, tsc, turbo, next build, medusa build) as PROCESSES, however they were started; and stopping one.

Shared by scripts/nehez-futas-or.py (an agent's own watcher) and scripts/memoria-or.py (the minute guard). On 2026-12-25
about 11:20 a jest started from a script file froze the box: the gate on the command line (heavy-run-gate.py) cannot see
such a run, the process table can. Reads /proc only and starts no process: under memory pressure a new one may not start.

A RUN is what ends together: the process group of the tool, which in this fleet is one Bash command of an agent, script
and all. Where the group also holds something that must stay (claude, tmux, this watcher), or the run is inside futtat
(which reports the end of its own command), it is only the tool and its descendants.
"""
from __future__ import annotations

import os
import signal
import time

TOOLS = {"tsc": "tsc", "tsc.js": "tsc", "jest": "jest", "jest.js": "jest", "vitest": "vitest", "vitest.mjs": "vitest", "turbo": "turbo"}
# node's options that take the next word as their value
NODE_VALUE_FLAGS = {"-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions"}
RUNNER = "futtat.py"
WATCHER = "nehez-futas-or.py"


class Process:
    __slots__ = ("pid", "ppid", "pgid", "start", "uid", "comm", "mb")

    def __init__(self, pid, ppid, pgid, start, uid, comm, mb):
        self.pid, self.ppid, self.pgid, self.start, self.uid, self.comm, self.mb = pid, ppid, pgid, start, uid, comm, mb


def read_process(pid: int) -> Process | None:
    """From `stat` and `status`, which the kernel answers without touching the process's own (perhaps swapped) memory."""
    try:
        with open(f"/proc/{pid}/stat", "rb") as fh:
            head, tail = fh.read().rsplit(b")", 1)
        fields = tail.split()
        values = {}
        with open(f"/proc/{pid}/status", "rb") as fh:
            for line in fh:
                key, _, value = line.partition(b":")
                if key in (b"Uid", b"RssAnon", b"VmSwap"):
                    values[key] = int(value.split()[0])
    except (OSError, ValueError, IndexError):
        return None
    if fields[0] == b"Z":
        return None
    return Process(pid, int(fields[1]), int(fields[2]), int(fields[19]), values.get(b"Uid", -1),
                   head.split(b"(", 1)[1].decode("utf-8", "replace"),
                   (values.get(b"RssAnon", 0) + values.get(b"VmSwap", 0)) // 1024)


def table(uid: int | None = None) -> dict[int, Process]:
    """Every process, or one user's."""
    out = {}
    for entry in os.listdir("/proc"):
        if entry.isdigit():
            p = read_process(int(entry))
            if p is not None and (uid is None or p.uid == uid):
                out[p.pid] = p
    return out


def read_argv(pid: int) -> list[str]:
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as fh:
            return fh.read(4096).decode("utf-8", "replace").split("\0")[:12]
    except OSError:
        return []


def classify(argv: list[str]) -> str:
    """"jest", "vitest", "tsc", "turbo", "next build", "medusa build", "futtat", "watcher" or "". Only the program itself counts, never a word further on: a
    `bash -c "npx jest"` or a `grep jest` names a tool and is not one."""
    if not argv or not argv[0]:
        return ""
    title = argv[0]
    if title.startswith("node (vitest"):
        return "vitest"
    if title.startswith("next-build") or title.startswith("next build"):
        return "next build"
    name = os.path.basename(title.split(" ")[0])
    rest = argv[1:]
    if name in ("node", "nodejs"):
        while rest and rest[0].startswith("-"):
            rest = rest[2:] if rest[0] in NODE_VALUE_FLAGS else rest[1:]
        if not rest:
            return ""
        path, rest = rest[0], rest[1:]
        if "/jest-worker/" in path:
            return "jest"
        if "/vitest/dist/" in path or "/tinypool/dist/" in path:
            return "vitest"
        name = "medusa" if "/@medusajs/cli/" in path else os.path.basename(path)
    elif name.startswith("python3"):
        script = next((os.path.basename(a) for a in rest if a and not a.startswith("-")), "")
        return "futtat" if script == RUNNER else "watcher" if script == WATCHER else ""
    if name in ("next", "medusa"):
        return f"{name} build" if "build" in rest[:3] else ""
    return TOOLS.get(name, "")


class Kinds:
    """classify(), once per process AND name: reading a command line can wait on swapped memory, so it is not repeated. Holds only
    the living. The name is in the key because a shell runs its last command in its own place (`bash -c "sleep 20 && node tsc.js"`):
    the pid and the start time stay the shell's, only the name tells that another program stands there (barracuda 81830)."""

    def __init__(self, argv=read_argv):
        self.argv = argv
        self.known: dict[tuple[int, int, str], str] = {}

    def of(self, procs: dict[int, Process]) -> dict[int, str]:
        kept, out = {}, {}
        for p in procs.values():
            if not p.comm.startswith(CANDIDATES):
                out[p.pid] = ""
                continue
            key = (p.pid, p.start, p.comm)
            # a process between fork and exec still carries its parent's command line: a very young one is asked again
            kind = self.known.get(key)
            out[p.pid] = kept[key] = classify(self.argv(p.pid)) if kind is None or not kind and young(p) else kind
        self.known = kept
        return out


# the names under which a tool, a runner or a watcher can stand in the process table
CANDIDATES = ("node", "Main", "python3", "turbo", "tsc", "jest", "vitest", "next", "medusa")
TICKS = os.sysconf("SC_CLK_TCK")


def young(p: Process) -> bool:
    try:
        with open("/proc/uptime", encoding="utf-8") as fh:
            return float(fh.read().split()[0]) - p.start / TICKS < 15
    except (OSError, ValueError):
        return True


def is_protected(p: Process, kind: str) -> bool:
    return p.comm == "claude" or p.comm.startswith("tmux") or kind == "watcher" or p.pid == os.getpid()


def descendants(root: int, procs: dict[int, Process], kinds: dict[int, str]) -> list[int]:
    """`root` and what it started, without the protected ones and what those started."""
    children: dict[int, list[int]] = {}
    for p in procs.values():
        children.setdefault(p.ppid, []).append(p.pid)
    found, queue = [], [root]
    while queue:
        pid = queue.pop()
        if pid in procs and not is_protected(procs[pid], kinds.get(pid, "")):
            found.append(pid)
            queue += children.get(pid, [])
    return found


class Run:
    __slots__ = ("kind", "uid", "root", "pgid", "in_runner", "members", "mb")

    def __init__(self, kind, uid, root, pgid, in_runner, members, mb):
        self.kind, self.uid, self.root, self.pgid, self.in_runner, self.members, self.mb = kind, uid, root, pgid, in_runner, members, mb


HEAVY = {"jest", "vitest", "tsc", "turbo", "next build", "medusa build"}


def runs(procs: dict[int, Process], kinds: dict[int, str]) -> list[Run]:
    """The heavy runs, the largest first."""
    found: dict[object, Run] = {}
    for p in procs.values():
        if kinds.get(p.pid) not in HEAVY:
            continue
        above, top, in_runner, seen = procs.get(p.ppid), p, False, {p.pid}
        while above is not None and above.pid not in seen:
            seen.add(above.pid)
            if above.pgid != p.pgid:
                break  # another command: what it started in a group of its own is a run of its own
            if kinds.get(above.pid) in HEAVY:
                top = above
            in_runner = in_runner or kinds.get(above.pid) == "futtat"
            above = procs.get(above.ppid)
        group = [q for q in procs.values() if q.pgid == top.pgid and q.uid == top.uid]
        whole = not in_runner and not any(is_protected(q, kinds.get(q.pid, "")) for q in group)
        key = ("group", top.pgid) if whole else ("tree", top.pid)
        if key in found:
            continue
        members = set(descendants(top.pid, procs, kinds))
        if whole:
            for q in group:
                members.update(descendants(q.pid, procs, kinds))
        found[key] = Run(kinds[top.pid], top.uid, top.pid, top.pgid if whole else None, in_runner,
                         {pid: procs[pid].start for pid in members}, sum(procs[pid].mb for pid in members))
    return sorted(found.values(), key=lambda r: -r.mb)


def _send(run: Run, signum: int) -> int:
    """The signal to every member that is still the same process, and to what they started since. How many got it."""
    procs = table(run.uid)
    kinds = {p.pid: classify(read_argv(p.pid)) if p.comm.startswith("python3") else "" for p in procs.values()}
    alive = {pid for pid, start in run.members.items() if pid in procs and procs[pid].start == start}
    for pid in list(alive):
        alive.update(descendants(pid, procs, kinds))
    if run.pgid is not None:
        alive.update(p.pid for p in procs.values() if p.pgid == run.pgid and not is_protected(p, kinds[p.pid]))
    sent = 0
    for pid in alive:
        run.members.setdefault(pid, procs[pid].start)
        try:
            os.kill(pid, signum)
            sent += 1
        except OSError:
            pass
    return sent


def stop(run: Run, grace: float = 3.0) -> bool:
    """SIGTERM, a short wait, then SIGKILL for whatever is left. True when nothing of it lives."""
    if not _send(run, signal.SIGTERM):
        return True
    until = time.monotonic() + grace
    while time.monotonic() < until:
        time.sleep(0.2)
        if not _send(run, 0):
            return True
    for _ in range(10):
        if not _send(run, signal.SIGKILL):
            return True
        time.sleep(0.2)
    return False
