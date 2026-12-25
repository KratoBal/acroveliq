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
  A HEAVY RUN GOES FIRST (acrobot 81712, 81737, 81739; the box froze on 2026-12-25 about 11:20 under a jest started from a
    script). Under pressure, before any panel is read: marveen's own largest heavy run of at least 512 MB is stopped here
    (scripts/nehez_futas.py). An agent's run is stopped by that agent's own watcher (scripts/nehez-futas-or.py), because
    marveen may not signal another user (EPERM, measured 2026-12-25 12:02): this guard waits one round for it, then, or at
    once when that watcher is not alive, stops the AGENT the largest run belongs to, busy or not, by the same stop call.
    Only below 1 GB: a lasting swap-in with room left (3 GB free was measured beside it) is no reason to stop somebody's
    work, there only the idle agents go (barracuda 81830). A refused stop is not asked again for 10 minutes, so the guard
    goes on to the next one.
    That takes the run along: measured on an offline Claude Code 2.1.353, a background command was gone within a second
    of the kill-session; what detached itself is stopped by the watcher once claude is gone.
  THE WATCHERS ARE WATCHED: every minute, a running agent whose watcher gave no sign for 3 minutes is named in the log.
    The agent's next Bash call starts it. It goes to acrobot only while that agent has a heavy run.
  WHO IS TOLD (card df59b0a5; Balazs 2026-12-25 16:52, msg 1586048903743017085, to a message about a silent watcher: "? Mit
    kell csinalnom?"). DISCORD, with no language model (scripts/lib/send-discord.sh into ALERT_DISCORD_CHANNEL_ID, set in the
    crontab): only what was really stopped and whose it was, and every message ends by saying that he has nothing to do.
    ACROBOT (scripts/agent-msg.sh), who can act: a running agent without its watcher; pressure that lasts three minutes while
    nothing could be stopped, for whatever reason; a run that did not die; an agent that cannot be started back, or that
    stands for half an hour because the memory is neither short nor free enough. Limited per cause (ALERT_LIMITS), a silent
    watcher per agent; what falls between two messages goes out together in the next one, a failed send is tried again.
    WHEN ACROBOT CANNOT BE TOLD for five minutes (the message queue is the dashboard, the same one the stops and starts go
    through, barracuda 82124) the message goes to Discord too, and says so; acrobot still gets it once the queue is back. A
    message the queue took counts as told: whether acrobot's session reads it, this guard cannot see.
    What is told later than two minutes carries the time it happened. A silent watcher is told only while it is silent: the
    message of 14:24 that day had been waiting for its hour since 13:24, and the watcher had been alive since 13:33.
  A RUN IS OVER IN 55 SECONDS: every wait is cut to what is left, so the next minute starts clean. A panel that was silent
    is asked last in the next round, or the same slow one would use up every round.
  THE MINUTE LINE (store/memoria-naplo.log, one line a minute, two files of 5 MB): the free room, what the container uses,
    swap, the stall figure, the three largest processes. After the freeze nobody could say what had taken the memory.
Every stop and start is recorded in store/memoria-or.state and goes to acrobot's daily log as one line (not a
message: a message would wake a language-model turn under memory pressure; the few that go to acrobot are the ones only
acrobot can act on). Idempotent: an agent already stopped
by it is not stopped again; one it did not stop is never started.
MEMORIA_OR_DRY_RUN=on: it measures and says what it would do, and touches neither an agent nor the state's list.

The test hands in a fake tree and a fake /proc (MEMORIA_OR_ROOT, MEMORIA_OR_MEMINFO, MEMORIA_OR_VMSTAT, MEMORIA_OR_CGROUP,
MEMORIA_OR_NOW, MEMORIA_OR_CURL) and MEMORIA_OR_PROCS, a file that names the heavy runs and the running agents: without
it a test under pressure would stop the test runner itself. In production all are empty.
"""
from __future__ import annotations

import fcntl
import json
import os
import pwd
import re
import stat
import subprocess
import sys
import time

import nehez_futas
from kontener_memoria import available_kb, read_kv

ROOT = os.environ.get("MEMORIA_OR_ROOT") or "/home/marveen/marveen"
MEMINFO = os.environ.get("MEMORIA_OR_MEMINFO") or "/proc/meminfo"
VMSTAT = os.environ.get("MEMORIA_OR_VMSTAT") or "/proc/vmstat"
CGROUP = os.environ.get("MEMORIA_OR_CGROUP") or "/sys/fs/cgroup"
CURL = os.environ.get("MEMORIA_OR_CURL") or "curl"
API = os.environ.get("MEMORIA_OR_API") or "http://localhost:3420"
PROCS = os.environ.get("MEMORIA_OR_PROCS") or ""
CHANNEL = os.environ.get("ALERT_DISCORD_CHANNEL_ID") or ""
PANE_WAIT_S = float(os.environ.get("MEMORIA_OR_PANE_WAIT_S") or 8)
API_WAIT_S = float(os.environ.get("MEMORIA_OR_API_WAIT_S") or 25)
RUN_LIMIT_S = float(os.environ.get("MEMORIA_OR_RUN_LIMIT_S") or 55)
DEADLINE = time.monotonic() + RUN_LIMIT_S
MINUTE_LOG = os.path.join(ROOT, "store", "memoria-naplo.log")
MINUTE_LOG_BYTES = int(os.environ.get("MEMORIA_OR_NAPLO_BYTES") or 5_000_000)
STATE = os.path.join(ROOT, "store", "memoria-or.state")
TOKEN = os.path.join(ROOT, "store", "tokens", "acrobot.token")
DRY_RUN = (os.environ.get("MEMORIA_OR_DRY_RUN") or "").strip().lower() == "on"

LOW_KB = 1024 * 1024  # 1 GB
HIGH_KB = 2560 * 1024  # 2.5 GB
RECOVER_SECONDS = 600
HEAVY_MB = 512  # a smaller run frees nothing worth a stop
REFUSED_S = 600  # an agent whose stop was refused is left out this long
OWN = "a fő ágens futása:"  # and the main agent's own run that did not die, with the number to look at
WATCHER_FILE_BYTES = 65536  # twenty events are about 3 kB
WATCHER_SILENT_S = 180
# cause: (seconds between two messages, messages a day)
# a cause may name its agent after a colon ("or:murena"): the limit is then that agent's own
ALERT_LIMITS = {"futas": (300, 10), "agens": (300, 10), "nyomas": (3600, 6), "or": (3600, 4), "kezi": (300, 10), "indul": (300, 10), "all": (300, 10)}
TO_ACROBOT = {"nyomas", "or", "kezi", "indul", "all"}  # somebody has to look; the others say what was done, on Discord
NOTHING_TO_DO = "Neked nincs teendőd."
NO_ACROBOT = "Acrobot most nem érhető el, ezért jön ide."
ALERT_LATE_S = 120
QUEUE_DOWN_S = 300
STANDING_S = 1800
ALERT_KEPT_S = 7200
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


def left(want: float) -> float:
    """A wait that still fits into this run."""
    return max(0.1, min(want, DEADLINE - time.monotonic()))


def agent_of(uid: int) -> str | None:
    """"murena" for the user agent-murena; None for marveen and everybody else."""
    try:
        name = pwd.getpwuid(uid).pw_name
    except KeyError:
        return None
    return name[len("agent-"):] if name.startswith("agent-") else None


def look() -> tuple[list[tuple[str | None, nehez_futas.Run]], list[str], str]:
    """The heavy runs with their agents (None: marveen's own), the running agents, the three largest processes."""
    procs = nehez_futas.table()
    if PROCS:
        with open(PROCS, encoding="utf-8") as fh:
            fake = json.load(fh)
        found = [(r["agent"], nehez_futas.Run(r["kind"], -1, 0, None, bool(r.get("in_futtat")), {}, r["mb"])) for r in fake.get("runs", [])]
        groups = fake.get("own_pgids", [])
        found += [(None, r) for r in nehez_futas.runs(procs, nehez_futas.Kinds().of(procs)) if groups and procs[r.root].pgid in groups]
        return sorted(found, key=lambda x: -x[1].mb), fake.get("agents", []), "proba"
    kinds = nehez_futas.Kinds().of(procs)
    me = os.getuid()
    found = [(agent_of(r.uid), r) for r in nehez_futas.runs(procs, kinds) if r.uid == me or agent_of(r.uid)]
    running = sorted({a for p in procs.values() if p.comm == "claude" and (a := agent_of(p.uid))})
    top = sorted(procs.values(), key=lambda p: -p.mb)[:3]
    return found, running, ", ".join(f"{kinds[p.pid] or p.comm} {agent_of(p.uid) or p.uid} {p.mb} MB" for p in top)


def watcher(agent: str) -> tuple[bool, list[dict]]:
    """Is the agent's own watcher alive (its file is touched every 20 s), and what it has stopped. The file is the AGENT's: a
    pipe in its place must not hold this run up, a link must not lead elsewhere, and nothing in it may end the round."""
    path = os.path.join(ROOT, "agents", agent, ".nehez-futas-or.json")
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
        with open(fd, "rb") as fh:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                return False, []
            # a longer file is cut, and so no JSON
            events = json.loads(fh.read(WATCHER_FILE_BYTES)).get("events", [])
        events = [e for e in events[-20:] if isinstance(e, dict) and type(e.get("id")) is int]
        return now() - info.st_mtime < WATCHER_SILENT_S, events
    except Exception as e:  # noqa: BLE001  whatever is in the file, the other agents still have to be looked after
        if not isinstance(e, FileNotFoundError):
            print(f"{agent} orenek fajlja nem olvashato: {type(e).__name__}")
        return False, []


def own_name(run: "nehez_futas.Run") -> str:
    """By its process group; a run inside futtat has none to stop, so by its first process (barracuda 81892)."""
    return f"{OWN} {run.pgid or run.root}"


def run_text(agent: str | None, event: dict) -> str:
    """One stopped run for Discord. The file it comes from is the agent's: only known words and numbers go out."""
    kind = event.get("kind")
    kind = kind if isinstance(kind, str) and kind in nehez_futas.HEAVY else "futás"
    mb, free = (v if type(v) is int and 0 <= v < 10_000_000 else "?" for v in (event.get("mb"), event.get("free_mb")))
    done = bool(event.get("done"))
    whose = f"{agent} nehéz futását" if agent else "a fő ágens nehéz futását"
    number = "" if done or agent else f", {own_name(event['run'])}"
    why = f"{agent} már nem futott, de a futása ottmaradt." if event.get("why") == "arva" else f"A flotta konténerében {free} MB szabad memória maradt."
    end = "" if done else " Nem halt meg minden folyamata: nézd meg, és állítsd le kézzel."
    return f"{'Leállítottam' if done else 'Nem tudtam leállítani'} {whose} ({kind}, {mb} MB{number}). {why}{end}"


def alert(state: dict, cause: str, text: str) -> None:
    state.setdefault("alerts", []).append({"cause": cause, "text": text, "t": now()})


def run_alert(state: dict, event: dict, line: str) -> None:
    """A stopped run is told on Discord; one that did not die needs a hand, and that is acrobot's."""
    alert(state, "futas" if event.get("done") else "kezi", line)


def send_alerts(state: dict) -> None:
    """What is waiting, one message per cause, within the limits. Kept until the send has succeeded."""
    t = now()
    queue = [a for a in state.get("alerts", []) if t - a["t"] < ALERT_KEPT_S]
    sent = {c: kept for c, times in state.get("alerts_sent", {}).items() if (kept := [x for x in times if t - x < 86400])}
    failed = False  # one try a round: a queue that does not answer costs 15 seconds

    def free(cause: str, bucket: str) -> bool:
        gap, a_day = ALERT_LIMITS[cause]
        times = sent.get(bucket, [])
        return len(times) < a_day and not (times and t - times[-1] < gap)

    def words(cause: str, bucket: str, mine: list[dict]) -> str:
        last = {a["text"]: a["t"] for a in mine[-6:]}
        text = "🟠 Memória-őr: " + "\n".join((time.strftime("(%H:%M) ", time.localtime(at)) if t - at > ALERT_LATE_S else "") + line for line, at in last.items())
        if len(mine) > 6:
            text += f"\nEzen kívül még {len(mine) - 6} ilyen eset volt."
        if len(sent.get(bucket, [])) == ALERT_LIMITS[cause][1] - 1:
            text += "\nErről ma több üzenetet nem küldök, a többi a naplóban van."
        return text

    for bucket in sorted({a["cause"] for a in queue}):
        cause = bucket.split(":")[0]
        mine = [a for a in queue if a["cause"] == bucket]
        if cause not in ALERT_LIMITS or not free(cause, bucket):
            continue
        acrobot = cause in TO_ACROBOT
        text = words(cause, bucket, mine) + ("" if acrobot else f"\n{NOTHING_TO_DO}")
        if DRY_RUN or not acrobot and not CHANNEL:
            print(f"{'ACROBOT' if acrobot else 'DISCORD'} {'(proba)' if DRY_RUN else '(nincs csatorna megadva)'}: {text}")
        elif not acrobot:
            if not send(text):
                continue
        elif failed or not tell_acrobot(text):
            failed = True
            since = state.setdefault("queue_down", t)
            # it stays in the queue for acrobot; what is on Discord already is not said there again
            new, there = [a for a in mine if not a.get("on_discord")], f"{bucket}@discord"
            if t - since >= QUEUE_DOWN_S and new and CHANNEL and free(cause, there) and send(f"{words(cause, there, new)}\n{NO_ACROBOT}"):
                sent[there] = [*sent.get(there, []), t]
                for a in new:
                    a["on_discord"] = True
            continue
        queue = [a for a in queue if a["cause"] != bucket]
        sent[bucket] = [*sent.get(bucket, []), t]
    if not failed:
        state.pop("queue_down", None)
    # a cause that comes every minute must not push out one that comes once
    state["alerts"] = [a for b in sorted({a["cause"] for a in queue}) for a in [x for x in queue if x["cause"] == b][-ALERT_KEPT_S // 60:]]
    state["alerts_sent"] = sent


def send(text: str) -> bool:
    script = '. "$1/scripts/lib/send-discord.sh"; t="$(discord_bot_token)"; [ -n "$t" ] || { echo "no bot token"; exit 3; }; send_discord_message "$t" "$2" "$3"'
    try:
        result = subprocess.run(["bash", "-c", script, "memoria-or", ROOT, CHANNEL, text], capture_output=True, text=True, timeout=left(20))
    except subprocess.TimeoutExpired:
        print("FAIL: Discord did not answer, the alert is tried again next minute")
        return False
    if result.returncode != 0:
        print(f"FAIL: Discord alert not sent, tried again next minute: {(result.stderr or result.stdout).strip()[:300]}")
    return result.returncode == 0


def tell_acrobot(text: str) -> bool:
    try:
        result = subprocess.run(["bash", os.path.join(ROOT, "scripts", "agent-msg.sh"), "acrobot", "acrobot", "-"],
                                input=text, capture_output=True, text=True, timeout=left(15))  # Discord may still have to be asked
    except subprocess.TimeoutExpired:
        print("FAIL: the message queue did not answer, acrobot is told next minute")
        return False
    if result.returncode != 0:
        print(f"FAIL: acrobot was not told, tried again next minute: {(result.stderr or result.stdout).strip()[:300]}")
    return result.returncode == 0


def minute_line(t: int, available: int, source: str, top: str) -> None:
    def mb(name: str) -> str:
        try:
            with open(os.path.join(CGROUP, name), encoding="utf-8") as fh:
                value = fh.read().strip()
            return str(int(value) // 1048576) if value.isdigit() else value
        except OSError:
            return "?"
    host = read_kv(MEMINFO, ":")
    swap = (host.get("SwapTotal", 0) - host.get("SwapFree", 0)) // 1024
    try:
        if os.path.exists(MINUTE_LOG) and os.path.getsize(MINUTE_LOG) > MINUTE_LOG_BYTES:
            os.replace(MINUTE_LOG, MINUTE_LOG + ".1")
        with open(MINUTE_LOG, "a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(t))} szabad {available // 1024} MB ({source}) | gep szabad {host.get('MemAvailable', 0) // 1024} MB"
                     f" | kontener {mb('memory.current')}/{mb('memory.max')} MB, swap {mb('memory.swap.current')} MB | gep swap {swap} MB | {stall() or 'nincs nyomas-adat'} | {top}\n")
    except OSError as e:
        print(f"FAIL: the minute line was not written: {e}")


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
                                capture_output=True, text=True, timeout=left(PANE_WAIT_S))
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
            input=f"Authorization: Bearer {token}\n", capture_output=True, text=True, timeout=left(API_WAIT_S))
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
                       capture_output=True, text=True, timeout=left(API_WAIT_S))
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
    available, source = available_kb(MEMINFO, CGROUP)
    if available is None:
        print("FAIL: no MemAvailable in", MEMINFO)
        return 1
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
    short = available < LOW_KB
    pressure = short or hot >= 2
    if pressure:
        measured = f"{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(t))} {measured}" + (f" [{stall()}]" if stall() else "")
    action = None
    said: list[str] = []
    busy_owner: nehez_futas.Run | None = None
    helped = False  # this round something was stopped, or somebody has the round to do it
    refused = {a: at for a, at in state.get("refused", {}).items() if t - at < REFUSED_S}

    standing = state.get("standing", {})  # agent: when it was stopped, and whether acrobot knows that it stands

    try:
        heavy, running, top = look()
    except (OSError, ValueError) as e:
        # the process table is an addition: without it the guard still does what it did before
        print(f"FAIL: the process table cannot be read: {e}")
        heavy, running, top = [], [], "?"
    minute_line(t, available, source, top)
    watchers = {agent: watcher(agent) for agent in running}
    seen = state.setdefault("events_seen", {})
    for agent in sorted(set(running) | set(PRIORITY)):
        events = (watchers.get(agent) or watcher(agent))[1]
        for event in events:
            if event["id"] > seen.get(agent, 0) and abs(t - event["id"]) < ALERT_KEPT_S:
                line = run_text(agent, event)
                print(f"{measured}: {agent} ore: {line}")
                said.append(line)
                run_alert(state, event, line)
                seen[agent] = event["id"]
    silent = sorted(a for a, (alive, _) in watchers.items() if not alive)
    if silent != state.get("no_watcher", []):
        print(f"{measured}: futo agens elo memoria-or nelkul: {', '.join(silent) or 'nincs, mindegyike el'}")
    state["no_watcher"] = silent
    # what waits from an earlier minute is no longer news: it is said again below while it is still so
    state["alerts"] = [a for a in state.get("alerts", []) if a["cause"].split(":")[0] != "or"]
    for agent in {a for a, r in heavy if a in silent and r.mb >= HEAVY_MB}:
        alert(state, f"or:{agent}", f"{agent} nehéz futása mellett nem él a saját memória-őre. A következő Bash-hívása elindítja; ha nem, a kapu bekötését kell megnézni.")

    if pressure:
        state.pop("high_since", None)
        state["pressed"] = state.get("pressed", 0) + 1
        # a heavy run goes only for room: with memory left, a swap-in is not cured by stopping somebody's work
        large = [(a, r) for a, r in heavy if short and r.mb >= HEAVY_MB]
        # one that could not be stopped is left out like a refused agent, by its own number: a newer run of ours is still tried
        own = next((r for a, r in large if a is None and own_name(r) not in refused), None)
        owner, run = next(((a, r) for a, r in large if a in PRIORITY and a not in stopped and a not in refused), (None, None))
        waited = state.get("run_waited", 0) if owner else 0
        state["run_waited"] = waited + 1 if owner else 0
        if own is not None and (run is None or own.mb >= run.mb):
            helped = DRY_RUN or nehez_futas.stop(own)
            if not helped:
                refused[own_name(own)] = t
            event = {"kind": own.kind, "mb": own.mb, "free_mb": mb, "done": helped, "run": own}
            line = run_text(None, event)
            print(f"{measured}: {'DRY RUN, ' if DRY_RUN else ''}{line}")
            if not DRY_RUN:
                said.append(line)
                run_alert(state, event, line)
        elif owner and (waited or owner in silent):
            action, busy_owner = ("stop", owner), run
        elif owner:
            helped = True  # its own watcher has this round
            print(f"{measured}: {owner} nehez futasa ({run.kind}, {run.mb} MB) a legnagyobb, egy korig a sajat orere varok")
        else:
            asked_last = state.get("silent_panels", [])
            for agent in sorted(PRIORITY, key=lambda a: a in asked_last):
                if agent in stopped or agent in refused:
                    continue
                if DEADLINE - time.monotonic() < min(API_WAIT_S, RUN_LIMIT_S / 2):
                    print(f"{measured}: ebbe a korbe tobb panel nem fer bele")
                    break
                where = pane_state(agent)
                if where == "unreachable" and agent not in asked_last:
                    asked_last.append(agent)
                if where != "idle":
                    continue
                action = ("stop", agent)
                break
            state["silent_panels"] = asked_last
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
        for agent in stopped:
            if t - standing.get(agent, {}).get("t", t) >= STANDING_S and not standing[agent].get("told") and agent not in running:
                standing[agent]["told"] = True
                alert(state, "all", f"{agent} ágenst leállítottam, és {(t - standing[agent]['t']) // 60} perce áll. Most {mb} MB szabad, magamtól csak {HIGH_KB // 1024} MB fölött indítom vissza. Ha kell a munkája, indítsd el kézzel.")
    if not pressure:
        for key in ("pressed", "run_waited", "silent_panels", "refused"):
            state.pop(key, None)

    if action:
        verb, agent = action
        if DRY_RUN:
            helped = True
            print(f"{measured}: DRY RUN, {verb} {agent} lenne")
        elif (answer := lifecycle(agent, verb)) == "ok" or (verb == "stop" and answer == "timeout"):
            if verb == "stop":
                helped = True
                stopped.append(agent)
                state.pop("start_failures", None)
                late = "" if answer == "ok" else ", a valasz nem jott meg idoben"
                if busy_owner is None:
                    line = f"{measured}: leallitottam a tetlen {agent} agenst{late} (leallitva: {', '.join(stopped)})"
                    alert(state, "agens", f"Leállítottam {agent} ágenst, mert tétlen volt, és {f'{mb} MB szabad memória maradt' if short else 'a gép erősen lapoz (swap)'}. Ha helyreáll, visszaindítom.")
                else:
                    line = f"{measured}: leallitottam {agent} agenst{late} a nehez futasa miatt ({busy_owner.kind}, {busy_owner.mb} MB; leallitva: {', '.join(stopped)})"
                    alert(state, "agens", f"Leállítottam {agent} ágenst munka közben, mert a nehéz futása ({busy_owner.kind}, {busy_owner.mb} MB) miatt {mb} MB szabad memória maradt, és magától nem állt le. Ha helyreáll, visszaindítom, és folytatja.")
            else:
                stopped.remove(agent)
                state["high_since"] = t
                state.pop("start_failures", None)
                line = f"{measured} 10 perce: visszainditottam {agent} agenst (folytatja; meg leallitva: {', '.join(stopped) or 'senki'})"
            print(line)
            said.append(line)
        elif verb == "stop":
            refused[agent] = t
            print(f"{measured}: {agent} leallitasa nem sikerult, {REFUSED_S // 60} percig a tobbieket nezem")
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
                alert(state, "indul", f"{agent} ágenst leállítottam, és a visszaindítása ötször nem sikerült. Percenként próbálom tovább, de nézd meg, miért nem indul.")
    if pressure:
        state["refused"] = refused
        if not helped and state["pressed"] >= 3:
            what = f"Fogy a flotta memóriája: {state['pressed']} perce tart, most {mb} MB szabad" if short else f"Erősen lapoz a gép (swap): {state['pressed']} perce tart, közben {mb} MB szabad"
            why = f"a leállítás nem sikerült ({', '.join(sorted(refused))})" if refused else "nincs mit leállítanom"
            alert(state, "nyomas", f"{what}, és {why}. A legnagyobbak: {top}.")
    # a dry run leaves the list as it was
    state["stopped"] = state.get("stopped", []) if DRY_RUN else stopped
    state["standing"] = {a: standing.get(a, {"t": t}) for a in state["stopped"]}
    # the list first, the diary after: a diary that hangs must not lose who was stopped
    save_state(state)
    for line in said:
        daily_line(line)
    send_alerts(state)
    save_state(state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
