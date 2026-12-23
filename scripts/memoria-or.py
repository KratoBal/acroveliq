#!/usr/bin/env python3
"""ANSWERS: Fogy-e a flotta gepenek memoriaja, es ha igen, melyik TETLEN agenst lehet leallitani, amig helyre nem all?

memoria-or.py   (cronbol percenkent, marveen-kent, a tetlen-or mellett; nem LLM)

WHY (task flotta-memoria-or, acrobot 44384; Balazs 2026-11-06 12:14 UTC: "Ez azert eleg ilyeszto... es egyre
gyakrabban fordul elo"): 12:1x a gep kifogyott a memoriabol (144 MB szabad, 3,4 GB swap, si/so 30-60k/s, load 100),
egy futtaton kivul inditott 3 GB-os tsc hat claude munkamenet mellett. 2026-10-20 negy OOM-gyilkossag, 11-04 fagyas.
A futtat zarja csak sorba allit, a memoriat nem vedi.

WHAT IT DOES, one step per run (a step changes the memory, the next run measures again):
  PRESSURE = available memory < 1 GB, or the swap-in rate above 2500 pages/s on two runs in a row (sustained).
    AVAILABLE is the smaller of the host's MemAvailable and the container's own room (cgroup memory.max minus what is
    used and cannot be given back). Measured 2026-12-23 23:39-23:48: the container stood still at its 8 GB limit, the
    external watcher mailed Balazs, and this guard saw a host with gigabytes free: /proc/meminfo is the HOST's.
    A run that finds the previous one still working leaves at once, and a panel that does not answer in 30 s is
    skipped: that night the runs piled up and died on korall's panel, so nobody was stopped. A stop that does not
    answer in time counts as done: the dashboard takes the agent off its own list first, so nobody else would bring it
    back; if it still runs after all, the start branch takes it off (barracuda 79841). Under pressure the line carries
    the time and the container's own stall figure (memory.pressure "full"), so a later threshold can be measured.
    Under pressure it stops ONE idle agent, lowest priority first (korall, polip, picasso, barracuda, murena,
    nautilus; never acrobot), through the dashboard (POST /api/agents/<name>/stop, acrobot's token: the access
    matrix's agent-lifecycle group already grants the main agent this). IDLE is what the panel says: the idle footer
    and no busy marker (a turn, a token counter, a still-running shell). A panel without the footer is a modal (a
    permission prompt): never stopped. An agent it cannot reach is skipped.
  RECOVERED = available > 2.5 GB, continuously for 10 minutes. Then it starts back ONE agent IT stopped
    (POST /start, not fresh: the agent continues its conversation), the highest priority first, and only those; and
    the clock starts again: the next start needs another 10 measured minutes (barracuda 44438: a resumed session loads
    its whole conversation, so one start a minute would bring the peak back and stop somebody again).
Every stop and start is recorded in store/memoria-or.state and goes to acrobot's daily log as one line (not a
message: a message would wake a language-model turn under memory pressure). Idempotent: an agent already stopped
by it is not stopped again; one it did not stop is never started.
MEMORIA_OR_DRY_RUN=on: it measures and says what it would do, and touches neither an agent nor the state's list.

The test hands in a fake tree and a fake /proc (MEMORIA_OR_ROOT, MEMORIA_OR_MEMINFO, MEMORIA_OR_VMSTAT, MEMORIA_OR_CGROUP,
MEMORIA_OR_NOW, MEMORIA_OR_CURL); in production all are empty.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import subprocess
import sys
import time

ROOT = os.environ.get("MEMORIA_OR_ROOT") or "/home/marveen/marveen"
MEMINFO = os.environ.get("MEMORIA_OR_MEMINFO") or "/proc/meminfo"
VMSTAT = os.environ.get("MEMORIA_OR_VMSTAT") or "/proc/vmstat"
CGROUP = os.environ.get("MEMORIA_OR_CGROUP") or "/sys/fs/cgroup"
CURL = os.environ.get("MEMORIA_OR_CURL") or "curl"
API = os.environ.get("MEMORIA_OR_API") or "http://localhost:3420"
PANE_WAIT_S = float(os.environ.get("MEMORIA_OR_PANE_WAIT_S") or 30)
API_WAIT_S = float(os.environ.get("MEMORIA_OR_API_WAIT_S") or 60)
STATE = os.path.join(ROOT, "store", "memoria-or.state")
TOKEN = os.path.join(ROOT, "store", "tokens", "acrobot.token")
DRY_RUN = (os.environ.get("MEMORIA_OR_DRY_RUN") or "").strip().lower() == "on"

LOW_KB = 1024 * 1024  # 1 GB
HIGH_KB = 2560 * 1024  # 2.5 GB
RECOVER_SECONDS = 600
SWAPIN_PAGES_PER_S = 2500  # about 10 MB/s with 4 kB pages; 12:1x showed 30-60k kB/s
# lowest priority first; acrobot is never on it
PRIORITY = ["korall", "polip", "picasso", "barracuda", "murena", "nautilus"]

# a background task keeps an agent busy behind an idle footer (barracuda 44438): measured 2026-11-06 on a pane with a
# run_in_background shell, the footer reads "bypass permissions on · 1 shell"; a background agent or monitor the same way
BUSY = re.compile(r"esc to interrupt|\(\d+s (·|\.)|still running|\b\d+ (shells?|agents?|monitors?|tasks?)\b")
IDLE_FOOTER = ("bypass permissions on", "? for shortcuts")


def now() -> int:
    value = os.environ.get("MEMORIA_OR_NOW")
    return int(value) if value else int(time.time())


def read_kv(path: str, sep: str) -> dict[str, int]:
    out: dict[str, int] = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            key, _, rest = line.partition(sep)
            parts = rest.split()
            if parts and parts[0].isdigit():
                out[key.strip()] = int(parts[0])
    return out


def container_available_kb() -> int | None:
    """What the container can still take before its own limit, in kB; None without a cgroup v2 limit. File cache and
    reclaimable slab are given back under pressure, so they count as room; shared memory is in "file" but is not."""
    try:
        with open(os.path.join(CGROUP, "memory.max"), encoding="utf-8") as fh:
            limit = fh.read().strip()
        with open(os.path.join(CGROUP, "memory.current"), encoding="utf-8") as fh:
            current = int(fh.read())
        stat = read_kv(os.path.join(CGROUP, "memory.stat"), " ")
    except (OSError, ValueError):
        return None
    if not limit.isdigit():
        return None  # "max": no limit
    reclaimable = stat.get("file", 0) - stat.get("shmem", 0) + stat.get("slab_reclaimable", 0)
    return max(0, int(limit) - current + reclaimable) // 1024


def stall() -> str:
    """The "full" line of the container's memory.pressure: how much of the time every process stood still."""
    try:
        with open(os.path.join(CGROUP, "memory.pressure"), encoding="utf-8") as fh:
            return next((line.strip() for line in fh if line.startswith("full")), "")
    except OSError:
        return ""


def load_state() -> dict:
    try:
        with open(STATE, encoding="utf-8") as fh:
            state = json.load(fh)
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(state: dict) -> None:
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(state, fh, sort_keys=True)
    os.replace(tmp, STATE)


def pane_state(agent: str) -> str:
    """idle | busy | modal | unreachable, from the agent's panel as agent-pane.sh reads it."""
    try:
        result = subprocess.run(["bash", os.path.join(ROOT, "scripts", "agent-pane.sh"), agent],
                                capture_output=True, text=True, timeout=PANE_WAIT_S)
    except subprocess.TimeoutExpired:
        return "unreachable"
    if result.returncode != 0:
        return "unreachable"
    pane = "\n".join(result.stdout.splitlines()[-25:])
    if not pane.strip():
        return "unreachable"
    if BUSY.search(pane):
        return "busy"
    if any(footer in pane for footer in IDLE_FOOTER):
        return "idle"
    return "modal"


def lifecycle(agent: str, action: str) -> str:
    """POST /api/agents/<agent>/<action> with acrobot's token: "ok" on a 2xx, "timeout" without an answer, "refused". The token goes in a header file
    descriptor (curl -H @-), never on a command line."""
    try:
        with open(TOKEN, encoding="utf-8") as fh:
            token = fh.read().strip()
    except OSError:
        print(f"FAIL: no readable token ({TOKEN})")
        return "refused"
    try:
        result = subprocess.run(
            [CURL, "-s", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", "-H", "@-",
             "-H", "Content-Type: application/json", "--data", "{}", f"{API}/api/agents/{agent}/{action}"],
            input=f"Authorization: Bearer {token}\n", capture_output=True, text=True, timeout=API_WAIT_S)
    except subprocess.TimeoutExpired:
        print(f"FAIL: {action} {agent} did not answer in {API_WAIT_S:g} s")
        return "timeout"
    code = result.stdout.strip()
    ok = result.returncode == 0 and code.startswith("2")
    if not ok:
        print(f"FAIL: {action} {agent} answered HTTP {code or '-'} (curl {result.returncode})")
    return "ok" if ok else "refused"


def daily_line(text: str) -> None:
    try:
        subprocess.run(["bash", os.path.join(ROOT, "scripts", "daily-log.sh"), "acrobot", "Memoria-or", text],
                       capture_output=True, text=True, timeout=API_WAIT_S)
    except subprocess.TimeoutExpired:
        print("FAIL: the daily log did not answer, the line above is only here")


def main() -> int:
    # one run at a time: under pressure a run can outlive its minute, and two runs overwrite each other's state
    lock = open(STATE + ".lock", "w", encoding="utf-8")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("az elozo kor meg fut, ez a kor kilep")
        return 0
    t = now()
    mem = read_kv(MEMINFO, ":")
    available = mem.get("MemAvailable")
    if available is None:
        print("FAIL: no MemAvailable in", MEMINFO)
        return 1
    source = "MemAvailable"
    container = container_available_kb()
    if container is not None and container < available:
        available, source = container, "a kontener szabad memoriaja"
    swapin = read_kv(VMSTAT, " ").get("pswpin")
    state = load_state()
    stopped: list[str] = [a for a in state.get("stopped", []) if a in PRIORITY]

    rate = None
    hot = 0
    last = state.get("swap")
    if swapin is not None and isinstance(last, dict) and t > last.get("t", t):
        rate = (swapin - last.get("pswpin", swapin)) / (t - last["t"])
        hot = last.get("hot", 0) + 1 if rate > SWAPIN_PAGES_PER_S else 0
    if swapin is not None:
        state["swap"] = {"pswpin": swapin, "t": t, "hot": hot}

    mb = available // 1024
    measured = f"{source} {mb} MB" + (f", swap-in {rate:.0f} lap/s" if rate is not None else "")
    pressure = available < LOW_KB or hot >= 2
    if pressure:
        measured = f"{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(t))} {measured}" + (f" [{stall()}]" if stall() else "")
    action = None
    said: list[str] = []

    if pressure:
        state.pop("high_since", None)
        for agent in PRIORITY:
            if agent in stopped:
                continue
            where = pane_state(agent)
            if where != "idle":
                continue
            action = ("stop", agent)
            break
        if action is None:
            print(f"{measured}: nyomas, de nincs tetlen agens, amit le lehetne allitani")
    elif available > HIGH_KB:
        since = state.get("high_since")
        if not isinstance(since, int):
            state["high_since"] = t
        elif t - since >= RECOVER_SECONDS and stopped:
            action = ("start", next(a for a in reversed(PRIORITY) if a in stopped))
    else:
        state.pop("high_since", None)

    if action:
        verb, agent = action
        if DRY_RUN:
            print(f"{measured}: DRY RUN, {verb} {agent} lenne")
        elif (answer := lifecycle(agent, verb)) == "ok" or (verb == "stop" and answer == "timeout"):
            if verb == "stop":
                stopped.append(agent)
                state.pop("start_failures", None)
                late = "" if answer == "ok" else ", a valasz nem jott meg idoben"
                line = f"{measured}: leallitottam a tetlen {agent} agenst{late} (leallitva: {', '.join(stopped)})"
            else:
                stopped.remove(agent)
                state["high_since"] = t
                state.pop("start_failures", None)
                line = f"{measured} 10 perce: visszainditottam {agent} agenst (folytatja; meg leallitva: {', '.join(stopped) or 'senki'})"
            print(line)
            said.append(line)
        elif verb == "start" and pane_state(agent) != "unreachable":
            # somebody started it in the meantime: it is not ours to start any more, and must not block the others
            stopped.remove(agent)
            print(f"{agent} mar fut (nem en inditottam), lekerult a listamrol")
        elif verb == "start":
            # the API keeps failing and the agent is still down: said once in the daily log at the fifth try, so a
            # stopped agent does not stay out unseen (barracuda 44438)
            failures = int(state.get("start_failures", 0)) + 1
            state["start_failures"] = failures
            if failures == 5:
                said.append(f"{measured}: {agent} visszainditasa otodszor sem sikerult (az API hibat ad), leallitva marad")
    # a dry run leaves the list as it was
    state["stopped"] = state.get("stopped", []) if DRY_RUN else stopped
    # the list first, the diary after: a diary that hangs must not lose who was stopped
    save_state(state)
    for line in said:
        daily_line(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
