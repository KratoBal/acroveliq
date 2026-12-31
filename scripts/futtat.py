#!/usr/bin/env python3
"""futtat: structured command runner (acrovelIQ token brief, item 2, 2026-10-12).

A big-output command (test, build, typecheck, diff, a large search) should not
pour into the agent's context, and nothing may be lost. So:

  - the FULL output goes to logs/<project>/<task>/<timestamp>-<kind>.log,
    masked for secrets and personal data BEFORE it is written;
  - the context gets a SUMMARY: exit code, duration, a kind-specific excerpt
    (failed tests and their first error; error locations; diff statistics),
    and always the log path and the number of lines left out. On a failure the
    first error line and the N lines before it are always in.

Subcommands:
  futtat.py run --projekt P --feladat T [--fajta K] [--kontextus N] [--magok N] -- CMD...
  futtat.py olvas LOG --sorok A-B          a line range of a log
  futtat.py keres LOG REGEX [--kontextus N] matches with context
  futtat.py lenyomat-hozzaad               secret VALUES on stdin -> their sha256 to the hash list
  futtat.py takarit [--napok 30]           delete logs older than N days (summaries stay)

Masking, in order:
  1. known secret values, by a ONE-WAY hash list (FUTTAT_SECRET_HASHES): the
     runner never stores a secret, it hashes candidate tokens of the output and
     replaces the ones whose hash is on the list;
  2. secret-shaped patterns (tokens, keys, connection-string passwords);
  3. personal data (e-mail, phone, Hungarian tax number, IBAN).
The log header carries the number of replacements.

Access: the project's own group (logs-<project>), not `fleet`: directories
2750, files 0640. If the group does not exist, the runner falls back to
owner-only (0700/0600) and says so: stricter, never looser.
"""

from __future__ import annotations

import argparse
import fcntl
import bisect
import grp
import hashlib
import importlib.util
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
LOG_ROOT = Path(os.environ.get("FUTTAT_LOG_ROOT", REPO / "logs"))
HASH_LIST = Path(os.environ.get("FUTTAT_SECRET_HASHES", REPO / "store" / "secret-hashes.txt"))
RETENTION_DAYS = 30
# The hash list is required (Balázs, 2026-10-12): a run without it would hide
# only the shapes the patterns know. Only this variable, set to exactly "1",
# lets a run go on without it, and the run says so (tests).
HASH_LIST_OPTIONAL_ENV = "FUTTAT_LENYOMAT_NEM_KOTELEZO"
HASH_LIST_STOP_CODE = 3
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
# Heavy kinds run one at a time across the whole fleet (Balázs, 2026-11-04 18:45 UTC:
# "megint olyan volt mintha befagyott volna a gep"; measured: 4 cores, 8 GB, load 35,
# a tsc and a multi-worker vitest of two agents at once). The lock file is shared by
# every agent user, so it is opened read-only: flock works on a read-only descriptor.
HEAVY_KINDS = {"test", "build", "typecheck"}
# Set in the child's environment while this run holds the heavy lock. A script that
# takes the lock itself must skip its own flock when this is "1" (see cmd_run).
HEAVY_LOCK_HELD_ENV = "FLOTTA_NEHEZ_ZAR_TARTVA"
HEAVY_LOCK = Path(os.environ.get("FUTTAT_NEHEZ_ZAR", "/tmp/flotta-nehez.lock"))
# THE WAIT HAS A CEILING (barracuda #339, card 744ceb69): a holder that never lets go (a shell that
# flocked the lock and then started futtat under it, nautilus 2026-11-10; a hung build) used to keep
# every heavy run in the fleet waiting with no end and no name. Past the ceiling the run does not start,
# says who holds the lock, and exits with HEAVY_LOCK_TIMEOUT_EXIT. Seconds; 0 waits without a ceiling.
HEAVY_LOCK_MAX_ENV = "FUTTAT_NEHEZ_ZAR_MAX_MP"
HEAVY_LOCK_MAX_DEFAULT = 1800
HEAVY_LOCK_TIMEOUT_EXIT = 75  # EX_TEMPFAIL: try again later, nothing ran
HEAVY_LOCK_POLL_SECONDS = 1.0
# A heavy run's heap ceiling (task flotta-memoria-or, acrobot 44384; card 91ab6ff0). Measured 2026-12-24 on acropora-os
# in the 8 GB fleet container: the database tsc dies at 1792 MB and passes at 2048; the api build dies at 2560; the api
# typecheck dies at 4096 and passes at 4608 (its package script asks for 6144). The ceiling is what is free above the
# watchdog's line at the start, at most HEAP_CEILING_MB, and never below HEAP_FLOOR_MB (a run that cannot fit should
# fail fast, not swap the fleet to a halt). It goes into NODE_OPTIONS, and a larger heap flag somebody wrote, on the
# command line or inside a package script, is lowered to it.
HEAP_CEILING_MB = 5120
HEAP_FLOOR_MB = 512
# the ceiling of a run whose free memory cannot be read: nobody watches it, so the old, careful number holds
HEAP_BLIND_MB = 1536
MEMINFO = Path(os.environ.get("FUTTAT_MEMINFO", "/proc/meminfo"))
# the container's own limit: /proc/meminfo is the HOST's (scripts/kontener_memoria.py)
CGROUP = Path(os.environ.get("FUTTAT_CGROUP", "/sys/fs/cgroup"))
# THE WATCHDOG (card 91ab6ff0). A heap ceiling is per process, and a run is many processes (turbo tasks, vitest
# workers), so it alone cannot keep the container up. While the command runs, the free memory is sampled; below
# WATCHDOG_FLOOR_MB, with the run's own tree holding at least WATCHDOG_RUN_MB, on WATCHDOG_STRIKES samples in a row the
# whole tree is killed. The floor is the memory guard's own "pressure" line, so a heavy run goes before an idle agent is
# stopped for it. A small run is left alone: killing a git step or a migration because somebody else filled the
# container frees nothing.
WATCHDOG_FLOOR_MB = 1024
WATCHDOG_RUN_MB = 512
WATCHDOG_STRIKES = 2
WATCHDOG_SECONDS = 1.0
WATCHDOG_EXIT = 137
# A run's core limit (acrobot 78976, 2026-12-23): the fleet container shares the live machine with the OS, and one full
# commerce suite took its load to 8 and above on 8 cores. The run and every process it starts stay on the same few cores
# (the highest-numbered ones this process may use), so two runs at once share them instead of taking twice as many.
CORE_LIMIT = 3
HEAP_FLAG = re.compile(r"--max[-_]old[-_]space[-_]size=(\d+)")

# ---- masking ---------------------------------------------------------------

# A candidate secret: a run of token characters, at least 8 long. Within a run,
# every stretch that starts and ends at a delimiter boundary (=, :, @, /) and is
# at least 8 long is hashed too (barracuda, #17): a secret may itself contain a
# delimiter (a Telegram bot token, `123456:ABC...`), end in base64 padding
# (`KEY=abc==`), or be glued into a path (`/bot<TOKEN>/sendMessage`).
CANDIDATE = re.compile(r"[A-Za-z0-9_\-.+/=:@~]{8,}")
DELIMITERS = "=:@/"
MIN_SECRET = 8
# A run longer than this (a minified bundle line, a data: URI) is only split at
# delimiter boundaries, not windowed per length: millions of hashes otherwise
WINDOW_LIMIT = 4096
# a hash without a length is looked for in stretches up to this long
UNSIZED_MAX = 512

# (label, pattern[, replacement]); without a replacement the match becomes [LABEL]
SECRET_PATTERNS: list[tuple] = [
    ("TITOK", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b")),
    ("TITOK", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{40,}\b")),
    ("TITOK", re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{20,}\b")),
    # Stripe: an underscore after the prefix, not a dash (barracuda, #17)
    ("TITOK", re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b|\bwhsec_[A-Za-z0-9]{16,}\b")),
    ("TITOK", re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b")),
    ("TITOK", re.compile(r"\bxox[abprs]-[A-Za-z0-9\-]{10,}\b")),
    ("TITOK", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("TITOK", re.compile(r"\beyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\b")),
    ("TITOK", re.compile(r"(?i)\b((?:bearer|basic) )[A-Za-z0-9_\-.=+/]{16,}"), r"\1[TITOK]"),
    # the credentials of a connection string: scheme://USER:PASSWORD@host
    ("TITOK", re.compile(r"(?<=://)[^\s/:@]+:[^\s/@]+(?=@)")),
    # KEY=value, KEY: value, "KEY": "value" where the key names a secret, also as
    # the end of an environment-variable name (DB_PASSWORD, API_TOKEN; barracuda, #17)
    ("TITOK", re.compile(r"(?i)\b([A-Z0-9_]*(?:password|passwd|secret|token|api_?key)[\"']?\s*[=:]\s*[\"']?)[^\s'\"&,]{6,}"), r"\1[TITOK]"),
]

PERSONAL_PATTERNS: list[tuple] = [
    ("EMAIL", re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")),
    ("IBAN", re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,4})?\b")),
    ("ADOSZAM", re.compile(r"\b\d{8}-\d-\d{2}\b")),
    # [ /-]: a space, a slash or a hyphen (not the range from space to slash)
    ("TELEFON", re.compile(r"(?<![\w.])(?:\+36|06)[ /-]?(?:1|[2-9]\d)[ /-]?\d{3}[ /-]?\d{3,4}\b")),
]


class HashListUnreadable(Exception):
    """The hash list exists but cannot be read: the known-value layer is OFF."""


class HashListMissing(Exception):
    """There is no hash list, and the caller needs one."""


def load_hashes(path: Path = HASH_LIST, missing_ok: bool = True) -> dict[int | None, set[str]]:
    """The hash list: `<sha256> <length>` per line. The length lets a secret
    be found anywhere inside a run, also glued to other text
    (`/bot<TOKEN>/...`); a line without a length is matched only at delimiter
    boundaries (bucket None)."""
    buckets: dict[int | None, set[str]] = {}
    try:
        text = path.read_text()
    except FileNotFoundError:
        if missing_ok:
            return buckets  # adding the first hash: there is no list yet
        raise HashListMissing(str(path)) from None
    except OSError as error:
        # readable or not is not the same as empty (barracuda, #17): an agent
        # that cannot read the list must be told its first layer is off
        raise HashListUnreadable(str(error)) from error
    for line in text.splitlines():
        parts = line.split()
        if not parts or parts[0].startswith("#"):
            continue
        length = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None
        buckets.setdefault(length, set()).add(parts[0])
    return buckets


def sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


PEM_BEGIN = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
PEM_END = re.compile(r"-----END [A-Z0-9 ]*PRIVATE KEY-----")


class Masker:
    """Masks one line at a time and counts what it replaced. A private key spans
    lines, so from its BEGIN line to its END line every line is masked
    (barracuda, #17: a single-text pattern never matched a real key)."""

    def __init__(self, hashes: dict[int | None, set[str]]):
        self.unsized = hashes.get(None, set())
        self.sized = {length: digests for length, digests in hashes.items() if length is not None}
        self.count = 0
        self.in_key = False

    def _known(self, line: str) -> str:
        if not self.unsized and not self.sized:
            return line

        def replace(match: re.Match[str]) -> str:
            token = match.group(0)
            found: list[tuple[int, int]] = []
            # a known length: every window of that length, anywhere in the run
            for length, digests in (self.sized.items() if len(token) <= WINDOW_LIMIT else ()):
                for a in range(0, len(token) - length + 1):
                    if sha(token[a : a + length]) in digests:
                        found.append((a, a + length))
            # no length known, or a run too long to window: delimiter boundaries,
            # but never every start with every end (barracuda, #17: quadratic on a
            # long base64 run). A known length pairs a start only with the end
            # exactly that far; a length-less hash only with ends within UNSIZED_MAX.
            long_run = len(token) > WINDOW_LIMIT
            if self.unsized or (long_run and self.sized):
                starts = [0] + [i + 1 for i, c in enumerate(token) if c in DELIMITERS]
                ends = [i for i, c in enumerate(token) if c in DELIMITERS] + [len(token)]
                end_set = set(ends)
                if long_run:
                    for length, digests in self.sized.items():
                        found += [(a, a + length) for a in starts if a + length in end_set and sha(token[a : a + length]) in digests]
                # a length-less (legacy) hash only in runs within the limit: on a
                # dense long run even a 512 cap is ~10 million hashes. lenyomat-hozzaad
                # always records the length, so such lines are only old ones.
                if self.unsized and not long_run:
                    for a in starts:
                        for b in ends[bisect.bisect_left(ends, a + MIN_SECRET) : bisect.bisect_right(ends, a + UNSIZED_MAX)]:
                            if sha(token[a:b]) in self.unsized:
                                found.append((a, b))
            spans = sorted(found, key=lambda span: span[0] - span[1])  # the longest first
            taken: list[tuple[int, int]] = []
            for a, b in spans:
                if all(b <= x or a >= y for x, y in taken):
                    taken.append((a, b))
            if not taken:
                return token
            self.count += len(taken)
            out, last = [], 0
            for a, b in sorted(taken):
                out += [token[last:a], "[TITOK]"]
                last = b
            return "".join(out + [token[last:]])

        return CANDIDATE.sub(replace, line)

    def _patterns(self, line: str, patterns: list[tuple]) -> str:
        for label, pattern, *replacement in patterns:
            line, n = pattern.subn(replacement[0] if replacement else f"[{label}]", line)
            self.count += n
        return line

    def line(self, line: str) -> str:
        if self.in_key or PEM_BEGIN.search(line):
            self.in_key = not PEM_END.search(line)
            self.count += 1
            return "[TITOK]"
        line = self._known(line)
        line = self._patterns(line, SECRET_PATTERNS)
        return self._patterns(line, PERSONAL_PATTERNS)


# ---- excerpts --------------------------------------------------------------

# A turbo or pnpm workspace prefix: "@acropora/api:test: " in front of a line.
PREFIX = re.compile(r"^(?:\S+:[\w-]+: )")
ERROR_LINE = re.compile(r"(?:\berror\b|\bError\b|\bFAIL\b|^not ok\b|\bnot ok \d|ERR!|AssertionError|✗|×)")


def strip(line: str) -> str:
    return PREFIX.sub("", line, count=1)


def infer_kind(cmd: list[str]) -> str:
    text = " ".join(cmd)
    if re.search(r"\bgit (?:diff|show)\b", text):
        return "diff"
    if re.search(r"\b(?:typecheck|tsc)\b", text):
        return "typecheck"
    if re.search(r"\bbuild\b", text):
        return "build"
    if re.search(r"\b(?:test|vitest|jest)\b|node --test", text):
        return "test"
    if re.search(r"\b(?:grep|rg|find)\b", text):
        return "kereses"
    return "egyeb"


def excerpt_test(lines: list[str]) -> list[str]:
    """Failed tests by name, each with its first error line."""
    out: list[str] = []
    seen: set[str] = set()
    for index, raw in enumerate(lines):
        line = strip(raw).strip()
        name = None
        m = re.match(r"^(?:#\s*)?not ok \d+ - (.+)$", line)  # node:test TAP, nested or not
        if m:
            name = m.group(1)
        m = re.match(r"^FAIL\s+(.+?)$", line)  # vitest / jest
        if m and ">" in m.group(1):
            name = m.group(1)
        if name is None or name in seen:
            continue
        seen.add(name)
        first_error = ""
        following = lines[index + 1 : index + 40]
        for offset, follow in enumerate(following):
            text = strip(follow).strip()
            if re.search(r"(?:Error|error:|expected|Expected|AssertionError|actual)", text) and "location:" not in text:
                # node:test writes `error: |-` and the message on the next lines
                if re.match(r"^error:\s*[|>][-+]?$", text):
                    text = next((strip(l).strip() for l in following[offset + 1 :] if strip(l).strip()), text)
                first_error = text
                break
        out.append(f"BUKOTT: {name}" + (f"\n    {first_error}" if first_error else ""))
    totals = [strip(l).strip() for l in lines if re.search(r"(?:^# (?:tests|pass|fail) \d+|Tests\s+\d|Test Files\s+\d|Tasks:\s+\d)", strip(l))]
    return out + totals[-6:]


TS_LOCATION = re.compile(r"^(\S+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+)):?\s*(?:-\s*)?error\s+(TS\d+):\s*(.*)$")


def excerpt_compile(lines: list[str]) -> list[str]:
    """Error locations: file:line:col TSxxxx message (tsc, both formats), and build failures."""
    out: list[str] = []
    for raw in lines:
        line = strip(raw).strip()
        m = TS_LOCATION.match(line)
        if m:
            row = m.group(2) or m.group(4)
            col = m.group(3) or m.group(5)
            out.append(f"{m.group(1)}:{row}:{col} {m.group(6)} {m.group(7)}")
        elif re.search(r"(?:Type error:|Failed to compile|Module not found|Build error occurred|Failed:\s+\S)", line):
            out.append(line)
    totals = [strip(l).strip() for l in lines if re.search(r"Tasks:\s+\d|Found \d+ errors?", strip(l))]
    return out + totals[-3:]


def excerpt_diff(lines: list[str]) -> list[str]:
    """Per-file +/- counts from the diff text itself, and a total."""
    files: dict[str, list[int]] = {}
    current = None
    for line in lines:
        m = re.match(r"^diff --git a/(.+?) b/(.+)$", line)
        if m:
            current = m.group(2)
            files[current] = [0, 0]
            continue
        if current is None or line.startswith(("+++", "---")):
            continue
        if line.startswith("+"):
            files[current][0] += 1
        elif line.startswith("-"):
            files[current][1] += 1
    out = [f"{path}: +{add} -{rem}" for path, (add, rem) in files.items()]
    total_add = sum(v[0] for v in files.values())
    total_rem = sum(v[1] for v in files.values())
    out.append(f"{len(files)} fájl, +{total_add} -{total_rem}")
    return out


def first_error(lines: list[str], before: int) -> list[str]:
    for index, raw in enumerate(lines):
        if ERROR_LINE.search(strip(raw)):
            start = max(0, index - before)
            return [f"{n + 1}: {lines[n]}" for n in range(start, index + 1)]
    return []


def summarize(kind: str, lines: list[str], code: int, context: int, max_lines: int = 40) -> list[str]:
    if kind == "test":
        body = excerpt_test(lines)
    elif kind in ("typecheck", "build"):
        body = excerpt_compile(lines)
    elif kind == "diff":
        body = excerpt_diff(lines)
    else:
        body = [f"{n + 1}: {l}" for n, l in enumerate(lines)][-10:]
    body = body[:max_lines]
    if code != 0:
        error = first_error(lines, context)
        if error:
            body = body + ["első hiba (és ami előtte állt):"] + error
    return body


# ---- files, permissions, retention ----------------------------------------

def group_name(project: str) -> str:
    # FUTTAT_GROUP: an install (or a test) whose group is named differently
    return os.environ.get("FUTTAT_GROUP") or f"logs-{project}"


def project_group(project: str) -> int | None:
    try:
        return grp.getgrnam(group_name(project)).gr_gid
    except KeyError:
        return None


def ensure_dir(project_dir: Path, task_dir: Path, gid: int | None) -> None:
    """The project and the task directory get the project's group; the shared
    log root is left alone, because every project's agents create under it."""
    LOG_ROOT.mkdir(parents=True, exist_ok=True)
    for part in (project_dir, task_dir):
        try:
            part.mkdir(exist_ok=True)
        except PermissionError:
            sys.exit(f"FAIL: {part} nem hozható létre (jog). A {group_name(project_dir.name)} csoport tagja vagy?")
        try:
            if gid is not None:
                os.chown(part, -1, gid)
                # 2770: several agents of a project (different OS users) create
                # their task directories here (barracuda, #17); setgid keeps the group
                os.chmod(part, 0o2770)
            else:
                os.chmod(part, 0o700)
        except PermissionError:
            pass  # created by another agent of the project: its owner set it


def protect_file(path: Path, gid: int | None) -> bool:
    """0640 with the project group; 0600 without it, or when the group cannot
    be set (the agent is not a member). Answers whether the group was set."""
    if gid is not None:
        try:
            os.chown(path, -1, gid)
            os.chmod(path, 0o640)
            return True
        except PermissionError:
            pass
    os.chmod(path, 0o600)
    return False


def prune(root: Path, days: int, now: float) -> int:
    """Deletes logs older than `days`; the summaries (.summary.json) stay."""
    removed = 0
    if not root.exists():
        return 0
    for log in root.rglob("*.log"):
        try:
            if now - log.stat().st_mtime > days * 86400:
                log.unlink()
                removed += 1
        except OSError:
            pass
    return removed


# ---- commands ----------------------------------------------------------------

_MEMORY = None


def memory_module():
    """scripts/kontener_memoria.py, loaded once, on use and by path: the permission hooks load this file by path too,
    for its masker alone, and must not need a second module for that."""
    global _MEMORY
    if _MEMORY is not None:
        return _MEMORY
    spec = importlib.util.spec_from_file_location("kontener_memoria", Path(__file__).resolve().with_name("kontener_memoria.py"))
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    _MEMORY = module
    return module


def free_mb() -> int | None:
    """Free memory in MB: the smaller of the host's and the container's own; None when unreadable."""
    try:
        available, _ = memory_module().available_kb(str(MEMINFO), str(CGROUP))
    except Exception:  # a broken reader must not stop a run, or silently end the watchdog: the caller says it is blind
        return None
    return None if available is None else available // 1024


def heap_ceiling() -> tuple[int, int | None]:
    """The heap ceiling in MB, and the free memory it came from (None: unreadable, the careful ceiling holds)."""
    available = free_mb()
    if available is None:
        return HEAP_BLIND_MB, None
    return max(HEAP_FLOOR_MB, min(HEAP_CEILING_MB, available - WATCHDOG_FLOOR_MB)), available


def cap_heap(text: str, ceiling: int) -> str:
    """Every --max-old-space-size above the ceiling lowered to it; a smaller one stays."""
    return HEAP_FLAG.sub(lambda m: f"--max-old-space-size={min(int(m.group(1)), ceiling)}", text)


def capped_node_options(current: str, ceiling: int) -> str:
    """NODE_OPTIONS with a heap flag no larger than the ceiling (added when there is none)."""
    if HEAP_FLAG.search(current):
        return cap_heap(current, ceiling)
    return f"{current} --max-old-space-size={ceiling}".strip()


# A package script's own `node --max-old-space-size=6144 ...` is on a command line this runner never sees, and it
# wins over NODE_OPTIONS (measured 2026-12-23: the acropora-os api typecheck). So a heavy run gets this `node` first on
# its PATH: it lowers the flag, on the arguments and in NODE_OPTIONS, and hands over to the real node.
NODE_SHIM = r"""#!/usr/bin/env bash
# written by scripts/futtat.py for one run
ceiling=@CEILING@
args=()
for a in "$@"; do
  if [[ $a =~ ^--max[-_]old[-_]space[-_]size=([0-9]+)$ ]] && (( 10#${BASH_REMATCH[1]} > ceiling )); then
    a=--max-old-space-size=$ceiling
  fi
  args+=("$a")
done
# NODE_OPTIONS: node takes the LAST heap flag, so every one is lowered (a script may append to the value); a value
# without one (a script that overwrote it) gets the ceiling, or node would fall back to its own default
pattern='--max[-_]old[-_]space[-_]size=([0-9]+)'
rest=${NODE_OPTIONS-}
options=
found=
while [[ $rest =~ $pattern ]]; do
  flag=${BASH_REMATCH[0]}
  found=1
  options+=${rest%%"$flag"*}
  if (( 10#${BASH_REMATCH[1]} > ceiling )); then options+=--max-old-space-size=$ceiling; else options+=$flag; fi
  rest=${rest#*"$flag"}
done
options+=$rest
[[ $found ]] || options="${options:+$options }--max-old-space-size=$ceiling"
export NODE_OPTIONS="$options"
exec @NODE@ "${args[@]}"
"""


def node_shim(ceiling: int, path: str) -> str | None:
    """A directory holding the capping `node`; None when there is no node on `path`."""
    real = shutil.which("node", path=path)
    if real is None:
        return None
    directory = tempfile.mkdtemp(prefix="futtat-node-")
    shim = Path(directory) / "node"
    shim.write_text(NODE_SHIM.replace("@CEILING@", str(ceiling)).replace("@NODE@", shlex.quote(real)))
    shim.chmod(0o700)
    return directory


TMP_PREFIX = "fut-"
TMP_LEFTOVER_SECONDS = 3 * 86400


def own_tmp() -> str:
    """The run's own temp folder. Measured 2026-12-31 on the live machine: 279 659 entries in the shared /tmp, nearly all
    of them folders tests had made and left there. A folder per run goes away with everything in it, whatever the run did.
    A runner that was killed outright leaves its folder: the next run of the same user removes those older than 3 days."""
    base = Path(tempfile.gettempdir())
    for old in base.glob(f"{TMP_PREFIX}*"):
        try:
            entry = old.lstat()
            if entry.st_uid == os.getuid() and time.time() - entry.st_mtime > TMP_LEFTOVER_SECONDS:
                shutil.rmtree(old, ignore_errors=True)
        except OSError:
            continue
    return tempfile.mkdtemp(prefix=TMP_PREFIX)


def process_tree(root: int) -> list[int]:
    """Every living descendant of `root` (not `root` itself), from /proc."""
    children: dict[int, list[int]] = {}
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/stat", "rb") as handle:
                # "pid (name) state ppid ...", and the name may hold spaces and brackets
                parent = int(handle.read().rsplit(b")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            continue
        children.setdefault(parent, []).append(int(entry))
    found, queue = [], [root]
    while queue:
        for child in children.get(queue.pop(), []):
            found.append(child)
            queue.append(child)
    return found


def private_mb(pids: list[int]) -> int:
    pages = 0
    for pid in pids:
        try:
            with open(f"/proc/{pid}/statm", "rb") as handle:
                fields = handle.read().split()
            pages += max(0, int(fields[1]) - int(fields[2]))
        except (OSError, ValueError, IndexError):
            continue
    return pages * os.sysconf("SC_PAGE_SIZE") // (1024 * 1024)


def kill_tree(root: int) -> None:
    """Freeze the tree first, so nothing starts a child while it is being listed, then kill all of it."""
    frozen: set[int] = set()
    while True:
        new = [pid for pid in [root, *process_tree(root)] if pid not in frozen]
        if not new:
            break
        for pid in new:
            frozen.add(pid)
            try:
                os.kill(pid, signal.SIGSTOP)
            except OSError:
                pass
    for pid in frozen:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass


BLIND_NOTE = "memoria: nem mérhető, a memória-őr nem figyel"


class Interrupted(BaseException):
    """futtat itself was told to stop; a BaseException, so no `except Exception` on the way swallows it."""

    def __init__(self, signum: int):
        super().__init__(signum)
        self.signum = signum


def interrupt(signum: int, _frame: object) -> None:
    # once: a second signal must not cut the cleanup that the first one started
    for each in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(each, signal.SIG_IGN)
    raise Interrupted(signum)


class Watchdog(threading.Thread):
    """Samples the free memory while the command runs; kills the command's tree before the container is full."""

    def __init__(self, pid: int):
        super().__init__(daemon=True)
        self.pid = pid
        self.done = threading.Event()
        self.lowest: int | None = None
        self.peak = 0
        self.blind = False
        self.killed_at: int | None = None

    def run(self) -> None:
        strikes = 0
        while not self.done.wait(WATCHDOG_SECONDS):
            free = free_mb()
            if free is None:
                self.blind = True
                strikes = 0
                continue
            self.lowest = free if self.lowest is None else min(free, self.lowest)
            own = private_mb([self.pid, *process_tree(self.pid)])
            self.peak = max(self.peak, own)
            strikes = strikes + 1 if free < WATCHDOG_FLOOR_MB and own >= WATCHDOG_RUN_MB else 0
            if strikes >= WATCHDOG_STRIKES:
                self.killed_at = free
                kill_tree(self.pid)
                return

    def note(self) -> str | None:
        if self.lowest is None:
            return BLIND_NOTE if self.blind else None  # never measured, or over before the first sample
        measured = f"memoria: a parancs csúcsa {self.peak} MB, a legkisebb szabad hely közben {self.lowest} MB"
        # a failed sample does not throw away what the others saw
        return f"{measured}; volt sikertelen mérés, akkor az őr nem figyelt" if self.blind else measured


def limit_cores(limit: int) -> str:
    """Keep this process, and with it every process the command starts, on `limit` cores (0: no limit). A limit that
    already holds (a nested run) is never widened. Returns "used/available" for the log header."""
    try:
        allowed = sorted(os.sched_getaffinity(0))
        kept = allowed[-limit:] if limit > 0 else allowed
        os.sched_setaffinity(0, kept)
    except (AttributeError, OSError) as error:
        print(f"# futtat: a mag-korlát NEM él ({error}), a parancs minden magot használhat", file=sys.stderr)
        return "?"
    return f"{len(kept)}/{len(allowed)}"


class HeavyLockTimeout(Exception):
    """The fleet lock was not free within the ceiling; the message names the holders."""


def heavy_lock_max() -> float:
    """The ceiling in seconds; only an exact "0" waits without one (barracuda, #351): a negative,
    non-numeric or non-finite value falls back to the default, so a typo ("-1") never brings back
    the endless wait this ceiling is for."""
    raw = os.environ.get(HEAVY_LOCK_MAX_ENV, "").strip()
    if raw == "0":
        return 0.0
    try:
        value = float(raw)
    except ValueError:
        return float(HEAVY_LOCK_MAX_DEFAULT)
    return value if value > 0 and value != float("inf") else float(HEAVY_LOCK_MAX_DEFAULT)


def lock_holders(fd: int, locks_path: str = "/proc/locks") -> list[str]:
    """Who holds a flock on the file behind fd: "PID (command)" from /proc/locks, the command when readable.

    A line looks like `1: FLOCK  ADVISORY  WRITE 4242 08:02:131074 0 EOF`; the device and inode
    must be the lock file's. An unreadable /proc/locks names nobody, it does not fail the run.
    """
    st = os.fstat(fd)
    want = f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}"
    holders: list[str] = []
    try:
        with open(locks_path, encoding="utf-8") as locks:
            for line in locks:
                parts = line.split()
                # a blocked waiter's line starts "1: -> FLOCK ..."; only holders count
                if len(parts) < 6 or parts[1] != "FLOCK" or parts[5] != want:
                    continue
                pid = parts[4]
                try:
                    with open(f"/proc/{pid}/cmdline", "rb") as cmd:
                        text = cmd.read().replace(b"\0", b" ").decode("utf-8", "replace").strip()
                except OSError:
                    text = ""
                holders.append(f"{pid} ({text[:120]})" if text else pid)
    except OSError:
        return []
    return holders


def take_heavy_lock(kind: str) -> int | None:
    """Wait for the fleet-wide heavy-run lock; None if the lock file cannot be opened.

    Raises HeavyLockTimeout past the ceiling (`FUTTAT_NEHEZ_ZAR_MAX_MP`), with the lock released.
    """
    # Open WITHOUT O_CREAT first: /tmp is sticky and fs.protected_regular=2, so an
    # O_CREAT open of a file another user owns is refused even when it is 0666
    # (nautilus measured it, 2026-11-04). Create only when it does not exist yet.
    try:
        try:
            fd = os.open(HEAVY_LOCK, os.O_RDONLY)
        except FileNotFoundError:
            fd = os.open(HEAVY_LOCK, os.O_RDONLY | os.O_CREAT, 0o644)
    except OSError as error:
        print(f"# figyelem: a nehéz-futás zár nem nyitható ({error}), zár nélkül fut", file=sys.stderr)
        return None
    ceiling = heavy_lock_max()
    deadline = time.monotonic() + ceiling
    first = True
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            pass
        if first:
            first = False
            holders = ", ".join(lock_holders(fd)) or "ismeretlen (a /proc/locks nem nevezi meg)"
            limit = f"legfeljebb {ceiling:.0f} mp" if ceiling > 0 else "felső határ nélkül"
            print(
                f"# futtat: egy másik {kind}/build/typecheck fut a flottában, várok rá ({HEAVY_LOCK}), {limit}; tartja: {holders}",
                file=sys.stderr,
            )
        if ceiling > 0 and time.monotonic() >= deadline:
            holders = ", ".join(lock_holders(fd)) or "ismeretlen"
            os.close(fd)
            raise HeavyLockTimeout(
                f"FAIL: a nehéz-futás zár ({HEAVY_LOCK}) {ceiling:.0f} mp alatt sem szabadult fel, a parancs NEM indult el. "
                f"Tartja: {holders}. Ha a tartó folyamat beragadt, annak a gazdája állítsa le; "
                f"ha szándékosan tovább várnál: {HEAVY_LOCK_MAX_ENV}=<mp> (0: határ nélkül)."
            )
        time.sleep(HEAVY_LOCK_POLL_SECONDS)


def locks_heavy_lock_itself(command: list[str]) -> str | None:
    """Where the command flocks the fleet lock on its own, or None.

    The command line itself (`flock ... flotta-nehez.lock`, `9</tmp/flotta-nehez.lock`), or a
    script it names that flocks the lock without looking at the held-lock mark. A script that
    reads HEAVY_LOCK_HELD_ENV skips its own flock under futtat, so it is not one of these.
    """
    names = {str(HEAVY_LOCK), HEAVY_LOCK.name}
    line = " ".join(command)
    if "flock" in line and any(name in line for name in names):
        return "a parancssor"
    for token in command:
        path = Path(token)
        try:
            if not path.is_file() or path.stat().st_size > 1_000_000:
                continue
            text = path.read_text(errors="replace")
        except OSError:
            continue
        if "flock" in text and any(name in text for name in names) and HEAVY_LOCK_HELD_ENV not in text:
            return str(path)
    return None


def cmd_run(args: argparse.Namespace) -> int:
    for label, value in (("--projekt", args.projekt), ("--feladat", args.feladat)):
        if not SAFE_NAME.match(value):
            print(f"FAIL: {label} csak betű, szám, pont, kötőjel és aláhúzás lehet: {value!r}", file=sys.stderr)
            return 2
    command = args.cmd[1:] if args.cmd and args.cmd[0] == "--" else args.cmd
    if not command:
        print("FAIL: nincs parancs (futtat.py run --projekt P --feladat T -- PARANCS ...)", file=sys.stderr)
        return 2
    # Before anything is written or run: a required list that is missing or
    # unreadable stops the run, with no log (Balázs, 2026-10-12).
    optional = os.environ.get(HASH_LIST_OPTIONAL_ENV) == "1"
    warnings: list[str] = []
    try:
        hashes = load_hashes(missing_ok=False)
    except (HashListMissing, HashListUnreadable) as error:
        what = "hiányzik" if isinstance(error, HashListMissing) else "nem olvasható"
        if not optional:
            hint = (
                f" Ha most kerültél a {group_name(args.projekt)} csoportba, a tagság a következő indulástól él."
                if isinstance(error, HashListUnreadable)
                else ""
            )
            print(
                f"FAIL: a lenyomat-lista {what} ({error}). A futtató nem fut csökkentett védelemmel: "
                f"nem futtatta a parancsot, és nem írt naplót.{hint}",
                file=sys.stderr,
            )
            return HASH_LIST_STOP_CODE
        hashes = {}
        warnings.append(f"a lenyomat-lista {what} ({error}), csak a minták szűrtek")
    else:
        # an empty list satisfies the requirement, not the protection
        # (barracuda, #23): say so, as loudly as the switch
        if not any(hashes.values()):
            warnings.append("a lenyomat-lista üres, csak a minták szűrtek")
    if optional:
        warnings.insert(0, f"a lenyomat-lista kötelezősége kikapcsolva ({HASH_LIST_OPTIONAL_ENV}=1)")
    hash_warning = "; ".join(warnings)

    kind = args.fajta or infer_kind(command)
    # A command that flocks the fleet lock itself, under a futtat that holds it (a heavy kind,
    # or a nested run), waits on its own parent forever: flock locks per open file description.
    # Measured 2026-11-05: murena stood on it twice (14:00-17:00 and 18:2x-19:5x; acrobot 43759).
    # So it does not start; the message says why and what to run instead.
    if kind in HEAVY_KINDS or os.environ.get(HEAVY_LOCK_HELD_ENV) == "1":
        where = locks_heavy_lock_itself(command)
        if where:
            print(
                f"FAIL: a futtat már zárol ({HEAVY_LOCK}), és a parancs maga is flock-ol rá ({where}): "
                "a saját flock holtpont lenne, ezért nem indítottam el, és naplót sem írtam. "
                f"Futtasd a futtat nélkül, vagy a zár nélküli alakkal (a szkript nézze a {HEAVY_LOCK_HELD_ENV}=1 jelet).",
                file=sys.stderr,
            )
            return 2
    gid = project_group(args.projekt)
    directory = LOG_ROOT / args.projekt / args.feladat
    ensure_dir(LOG_ROOT / args.projekt, directory, gid)
    # milliseconds: two runs of one task in the same second must not overwrite
    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y%m%dT%H%M%S") + f"{now.microsecond // 1000:03d}Z"
    log_path = directory / f"{stamp}-{kind}.log"

    # A nested heavy run (a script that takes the same lock itself, or futtat inside
    # futtat) would wait on its own parent forever: flock locks per open file
    # description, so a second open in the child conflicts with ours. Measured
    # 2026-11-05: a web test run sat 39 minutes on its own lock and queued the fleet.
    # So the holder marks the child's environment, and a holder never re-takes it.
    already_held = os.environ.get(HEAVY_LOCK_HELD_ENV) == "1"
    try:
        lock_fd = take_heavy_lock(kind) if kind in HEAVY_KINDS and not already_held else None
    except HeavyLockTimeout as timeout:
        print(str(timeout), file=sys.stderr)
        return HEAVY_LOCK_TIMEOUT_EXIT
    child_env = dict(os.environ)
    if lock_fd is not None or already_held:
        child_env[HEAVY_LOCK_HELD_ENV] = "1"
    heap_note = None
    shim = None
    if kind in HEAVY_KINDS:
        ceiling, available = heap_ceiling()
        child_env["NODE_OPTIONS"] = capped_node_options(child_env.get("NODE_OPTIONS", ""), ceiling)
        lowered = [cap_heap(part, ceiling) for part in command]
        changed = lowered != command
        command = lowered
        heap_note = (
            f"heap-plafon {ceiling} MB (szabad memória {available if available is not None else '?'} MB)"
            + ("; a parancssor nagyobb --max-old-space-size erteket a plafonra irtam at" if changed else "")
        )
        print(f"# futtat: {heap_note}", file=sys.stderr)
        shim = node_shim(ceiling, child_env.get("PATH", os.defpath))
        if shim:
            child_env["PATH"] = f"{shim}{os.pathsep}{child_env.get('PATH', os.defpath)}"
    cores = limit_cores(args.magok)
    tmp = own_tmp()
    child_env.update(TMPDIR=tmp, TMP=tmp, TEMP=tmp)
    masker = Masker(hashes)
    started = time.monotonic()
    lines: list[str] = []
    blind = free_mb() is None
    interrupted = None
    try:
        # without a handler a SIGTERM or SIGHUP ends futtat on the spot: the command runs on, unwatched, while the
        # fleet lock is free for the next heavy run, and the node directory stays behind
        # a signal the caller had already set to be ignored (nohup, a background shell) stays ignored
        for each in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            if signal.getsignal(each) != signal.SIG_IGN:
                signal.signal(each, interrupt)
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", env=child_env)
        assert process.stdout is not None
        watchdog = Watchdog(process.pid)
        watchdog.start()
        try:
            for raw in process.stdout:
                lines.append(masker.line(raw.rstrip("\n")))
            code = process.wait()
        except Interrupted as stop:
            kill_tree(process.pid)
            process.wait()
            interrupted = stop.signum
            code = 128 + stop.signum
        watchdog.done.set()
        watchdog.join()
    finally:
        if shim:
            shutil.rmtree(shim, ignore_errors=True)
        shutil.rmtree(tmp, ignore_errors=True)
    stopped = None
    if interrupted is not None:
        stopped = f"MEGSZAKÍTVA: a futtató {signal.Signals(interrupted).name} jelet kapott, a parancsot leállította. A parancs NEM fejeződött be."
    elif watchdog.killed_at is not None:
        code = WATCHDOG_EXIT
        stopped = (
            f"MEMÓRIA-ŐR: a futást leállítottam, a szabad memória {watchdog.killed_at} MB-ra esett (határ: {WATCHDOG_FLOOR_MB} MB). "
            "A parancs NEM fejeződött be. Futtasd kisebb darabokban (turbo-nál --concurrency=1), vagy amikor több a szabad memória."
        )
    memory_note = BLIND_NOTE if blind else watchdog.note()
    duration = time.monotonic() - started
    if lock_fd is not None:
        os.close(lock_fd)

    header = [
        f"# futtat: {' '.join(masker.line(part) for part in command)}",
        f"# fajta={kind} kilepes={code} ido={duration:.1f}s sorok={len(lines)} cserek={masker.count} magok={cores}",
    ] + ([f"# figyelem: {hash_warning}"] if hash_warning else []) + ([f"# {heap_note}"] if heap_note else []) + [f"# {note}" for note in (memory_note, stopped) if note]
    log_path.write_text("\n".join(header + lines) + "\n")
    grouped = protect_file(log_path, gid)

    body = summarize(kind, lines, code, args.kontextus)
    shown = sum(1 for line in body if not line.startswith("első hiba"))
    summary = {
        "kilepes": code,
        "ido_mp": round(duration, 1),
        "fajta": kind,
        "naplo": str(log_path),
        "sorok": len(lines),
        "kihagyott_sorok": max(0, len(lines) - shown),
        "cserek": masker.count,
        "figyelmeztetes": hash_warning or None,
        "memoria": memory_note,
        "kivonat": body,
    }
    summary_path = log_path.with_suffix(".summary.json")
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    protect_file(summary_path, gid)
    prune(LOG_ROOT / args.projekt, RETENTION_DAYS, time.time())

    print(f"kilépés {code} · {duration:.1f} s · {kind} · {len(lines)} sor")
    if stopped:
        print(stopped)
    for line in body:
        print(line)
    print(f"napló: {log_path} ({summary['kihagyott_sorok']} sor kihagyva; cserék: {masker.count})")
    if hash_warning:
        print(f"figyelem: {hash_warning}")
    if gid is None:
        print(f"figyelem: nincs {group_name(args.projekt)} csoport, a napló csak a tulajdonosé (0600)")
    elif not grouped:
        print(f"figyelem: a {group_name(args.projekt)} csoport nem állítható be (nem vagy tagja?), a napló csak a tulajdonosé (0600)")
    return code


def read_lines(path: str) -> list[str]:
    return Path(path).read_text().splitlines()


def cmd_olvas(args: argparse.Namespace) -> int:
    m = re.match(r"^(\d+)-(\d+)$", args.sorok)
    if not m:
        print("FAIL: --sorok A-B alakban", file=sys.stderr)
        return 2
    start, end = int(m.group(1)), int(m.group(2))
    lines = read_lines(args.naplo)
    for number in range(max(1, start), min(end, len(lines)) + 1):
        print(f"{number}: {lines[number - 1]}")
    return 0


def cmd_keres(args: argparse.Namespace) -> int:
    pattern = re.compile(args.minta)
    lines = read_lines(args.naplo)
    # the two header lines repeat the command: a search for a word of the
    # command would always "find" it there; line numbers stay the same
    body_start = sum(1 for line in lines[:3] if line.startswith(("# futtat:", "# fajta=", "# figyelem:")))
    hits = [i for i, line in enumerate(lines) if i >= body_start and pattern.search(line)]
    shown: set[int] = set()
    for i in hits[: args.max]:
        for n in range(max(0, i - args.kontextus), min(len(lines), i + args.kontextus + 1)):
            if n not in shown:
                shown.add(n)
                print(f"{n + 1}{':' if n == i else '-'} {lines[n]}")
        print("--")
    print(f"{len(hits)} találat" + (f", az első {args.max} látszik" if len(hits) > args.max else ""))
    return 0 if hits else 1


def cmd_lenyomat(args: argparse.Namespace) -> int:
    values = [line.strip() for line in sys.stdin.read().splitlines() if line.strip()]
    short = [v for v in values if len(v) < 8]
    if short:
        print(f"FAIL: {len(short)} érték 8 karakternél rövidebb, ezt a kimenetben nem lehet biztonságosan keresni", file=sys.stderr)
        return 2
    try:
        known = load_hashes()
    except HashListUnreadable as error:
        print(f"FAIL: a lenyomat-lista nem olvasható: {error}", file=sys.stderr)
        return 1
    new = [v for v in values if sha(v) not in known.get(len(v), set()) | known.get(None, set())]
    HASH_LIST.parent.mkdir(parents=True, exist_ok=True)
    existed = HASH_LIST.exists()
    # A NEW list is created with its final mode at once (no umask window):
    # 0640 with the project group, else 0600. An EXISTING list keeps its group
    # and group bits (acrobot, live run 2026-10-12): the deployment sets 0640
    # with logs-acropora so the agents can read it, and a chmod here undid that.
    gid = None if existed else project_group("acropora")
    fd = os.open(HASH_LIST, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o640 if gid is not None else 0o600)
    with os.fdopen(fd, "a") as handle:
        for value in new:
            handle.write(f"{sha(value)} {len(value)}\n")
    if not existed:
        protect_file(HASH_LIST, gid)
    else:
        # ... but never stays readable by others (barracuda, acrobot 28644): a
        # list left at 0644 by hand loses its world bits, group bits untouched
        mode = HASH_LIST.stat().st_mode & 0o777
        if mode & 0o007:
            try:
                os.chmod(HASH_LIST, mode & ~0o007)
            except OSError as error:
                print(f"figyelem: a lenyomat-lista mások számára olvasható ({oct(mode)}), és nem szűkíthető: {error}", file=sys.stderr)
    print(f"{len(new)} új lenyomat ({len(values) - len(new)} már szerepelt)")
    return 0


def cmd_takarit(args: argparse.Namespace) -> int:
    print(f"{prune(LOG_ROOT, args.napok, time.time())} napló törölve")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="futtat")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--projekt", default="acropora")
    run.add_argument("--feladat", required=True)
    run.add_argument("--fajta", choices=["test", "build", "typecheck", "diff", "kereses", "egyeb"])
    run.add_argument("--kontextus", type=int, default=10)
    run.add_argument("--magok", type=int, default=CORE_LIMIT, help="at most this many cores for the command (0: no limit)")
    run.add_argument("cmd", nargs=argparse.REMAINDER)
    olvas = sub.add_parser("olvas")
    olvas.add_argument("naplo")
    olvas.add_argument("--sorok", required=True)
    keres = sub.add_parser("keres")
    keres.add_argument("naplo")
    keres.add_argument("minta")
    keres.add_argument("--kontextus", type=int, default=3)
    keres.add_argument("--max", type=int, default=20)
    sub.add_parser("lenyomat-hozzaad")
    takarit = sub.add_parser("takarit")
    takarit.add_argument("--napok", type=int, default=RETENTION_DAYS)
    args = parser.parse_args(argv)
    return {
        "run": cmd_run,
        "olvas": cmd_olvas,
        "keres": cmd_keres,
        "lenyomat-hozzaad": cmd_lenyomat,
        "takarit": cmd_takarit,
    }[args.command](args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
