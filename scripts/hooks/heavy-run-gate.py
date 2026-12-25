#!/usr/bin/env python3
"""PreToolUse hook (Bash): a heavy run (tsc, a full vitest or jest, turbo/pnpm test, build, typecheck) only through futtat.

WIRED by src/web/agent-scaffold.ts (injectHeavyRunGate) into every agent but the main one, the way the deny gate is.
Balazs approved this one wiring on 2026-12-25 10:37:00 UTC (Discord msg 1585969608731656224, answering msg
1585969408050987090: heavy runs only through the limited runner); it covers no other right. A running session reads its
hooks at its next start.

WHY (task flotta-memoria-or, acrobot 44384): on 2026-11-06 12:1x the fleet box ran out of memory (144 MB free,
3.4 GB swap, si/so 30-60k/s, load 100) after a `tsc` with `--max-old-space-size=3072` started OUTSIDE the futtat
lock, beside six claude sessions; 2026-10-20 four OOM kills, 2026-11-04 a freeze. The futtat lock queues heavy runs
one at a time and (since this task) caps their heap, but nothing made a run go through it. On 2026-12-25 about 11:20 the
box froze during a full `npx jest` started outside futtat; the gate did not know jest, and it was not wired.

WHAT IT DOES: it takes the call apart with the deny gate's own normaliser (scripts/hooks/deny-normalizing-gate.py:
`bash -c`, `env`, `$(...)`, `&&`, `;`, absolute paths unwrapped), and denies a simple command that is a heavy run:
  - `tsc` (any project compile; `--version`/`--help` stay allowed), also as `node .../tsc`, `npx tsc`, `pnpm exec tsc`;
  - `vitest` with no file filter (a run whose every filter is a named file stays allowed; a folder, a glob, `related` do not);
    a `-t <pattern>` alone is NOT a filter here, and that is deliberate: it filters test NAMES, every file is still
    loaded and transformed, so its memory is the whole run's (barracuda 44438);
  - `jest` with no file filter, by the same rule (a bare word is a name pattern, not a file: it stays denied), and `--findRelatedTests`;
  - `turbo run build|test|typecheck` (and `turbo build|test|typecheck`);
  - `pnpm|npm|yarn [run] test*|build*|typecheck*`, with pnpm's `--filter X`/`-C dir` before the script name.
A heavy run INSIDE futtat is an argument of `futtat.sh run ... --`, not a simple command of its own, so it passes.

WHAT IT DELIBERATELY DOES NOT DO (the same condition as the deny gate: a false block stops an agent): it never
denies what it could not take apart, never allows, never asks. Unreadable input, not a Bash call, an exception:
no output, exit 0, the normal permission flow decides.

NOT COVERED: a heavy run inside a script file the command names (`bash my-build.sh`; the 2026-12-25 run was started this
way), an alias, a variable holding the command, `xargs tsc`, a direct `next build` or `medusa build`. These are stopped as
processes, when the memory runs out, by the agent's watcher (scripts/nehez-futas-or.py), which this hook starts.
"""
import fcntl
import importlib.util
import json
import os
import pwd
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FUTTAT = "bash /home/marveen/marveen/scripts/futtat.sh run --projekt <projekt> --feladat <task_id> --fajta test -- <parancs>"
HEAVY_SCRIPTS = ("test", "build", "typecheck")
INFO_FLAGS = {"--version", "-v", "--help", "-h", "--showConfig"}
TOOLS = ("tsc", "vitest", "jest", "turbo")
# test runner options whose value is a path or a name, but not a filter: `--config x.ts` still runs everything
RUNNER_VALUE_FLAGS = {"--config", "-c", "--root", "--rootDir", "--dir", "--outputFile", "--reporter", "--reporters",
                      "--coverageDirectory", "--cacheDirectory", "--maxWorkers", "-w", "-t", "--testNamePattern",
                      "--globalSetup", "--globalTeardown", "--setupFiles", "--setupFilesAfterEnv", "--project", "--environment",
                      "--exclude", "--testPathIgnorePatterns", "--coveragePathIgnorePatterns", "--modulePathIgnorePatterns",
                      "--watchPathIgnorePatterns", "--selectProjects", "--ignoreProjects", "--shard"}
# pnpm/npm/yarn options before the script name that take a value; npm's -w names a workspace, pnpm's is a plain switch
VALUE_FLAGS = {"--filter", "-F", "-C", "--dir", "--prefix", "--workspace", "--reporter"}
NPM_VALUE_FLAGS = VALUE_FLAGS | {"-w"}
VITEST_COMMANDS = {"run", "watch", "dev", "bench"}
NODE_VALUE_FLAGS = {"-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions"}
# `>`, `2>`, `>>`, `&>`, `>&`, `<`, `<<<` and the same joined to their target. The splitter cuts `2>&1` at the `&`, which
# leaves a `2>` without a target at the end.
REDIRECTION = re.compile(r"^(?:\d+|&)?(?:>>|>\||>&|<>|<<<|<<-?|<&|>|<)(.*)$", re.S)
# a redirection joined to its target BEFORE the command (`2>/dev/null npx jest`): the normaliser would take the end of the
# path for the program's name
LEADING = re.compile(r"(^|[;&|(\n])([ \t]*)(?:(?:\d+|&)?(?:>>|>\||>|<)[^\s;&|()<>]+[ \t]+)+")
TEST_FILE = re.compile(r"\.(?:test|spec)\.|\.(?:[cm]?[jt]sx?)$")


def _normaliser():
    spec = importlib.util.spec_from_file_location("deny_normalizing_gate", os.path.join(HERE, "deny-normalizing-gate.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _without_redirections(tokens):
    """`npx jest > /tmp/x.log 2>` -> `npx jest`: the file a run writes into is not a file it is limited to."""
    kept, i = [], 0
    while i < len(tokens):
        found = REDIRECTION.match(tokens[i])
        if found is None:
            kept.append(tokens[i])
        elif not found.group(1):
            i += 1
        i += 1
    return kept


def _launcher_stripped(tokens):
    """`npx tsc`, `pnpm exec vitest`, `corepack pnpm test`, `node path/to/tsc` -> the tool and its arguments."""
    tokens = list(tokens)
    for _ in range(4):
        if not tokens:
            return tokens
        prog = tokens[0]
        if prog == "corepack":
            tokens = tokens[1:]
        elif prog == "flock":
            # `flock [options] <file> <command>`; `flock 9` holds a descriptor and names no command
            rest = tokens[1:]
            while rest and rest[0].startswith("-"):
                rest = rest[2:] if rest[0] in ("-w", "--timeout", "-E") else rest[1:]
            tokens = rest[1:]
        elif prog in ("npx", "bunx"):
            rest = tokens[1:]
            while rest and rest[0].startswith("-"):
                rest = rest[2:] if rest[0] in ("-p", "--package") else rest[1:]
            # `npx jest@29`
            tokens = [rest[0].split("@")[0] or rest[0]] + rest[1:] if rest else rest
        elif prog in ("pnpm", "yarn") and len(tokens) > 1 and tokens[1] in ("exec", "dlx"):
            tokens = tokens[2:]
        elif prog == "node" and len(tokens) > 1:
            rest = tokens[1:]
            while rest and rest[0].startswith("-"):
                rest = rest[2:] if rest[0] in NODE_VALUE_FLAGS else rest[1:]
            if rest and os.path.basename(rest[0]) in (*TOOLS, "vitest.mjs", "tsc.js", "jest.js"):
                tokens = [os.path.basename(rest[0]).split(".")[0]] + rest[1:]
            else:
                return tokens
        else:
            return tokens
    return tokens


def _targeted(args):
    """Is every filter of the test run a named file? An option's own value is not a filter, and a folder (`src/`, `apps/api`)
    is nearly the whole suite: 100 spec files of one folder took 2.7 GB with two jest workers (2026-12-25). The tests
    RELATED to a file may be the whole suite too."""
    named = False
    for before, a in zip([None, *args], args):
        if a in ("related", "--findRelatedTests"):
            return False
        if a.startswith(("--testPathPattern=", "--testPathPatterns=")):
            a = a.split("=", 1)[1]
        elif before in RUNNER_VALUE_FLAGS or a.startswith("-"):
            continue
        if TEST_FILE.search(a) and "*" not in a:
            named = True
        elif a not in VITEST_COMMANDS and not (before or "").startswith("-"):
            return False  # after an option it may be that option's value: let it be
    return named


def _tool_call(args, value_flags):
    """`pnpm [options] exec jest ...` or `pnpm [options] jest ...` -> the tool and its arguments, or None."""
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in value_flags else 1
    if i < len(args) and args[i] in ("exec", "dlx"):
        rest = args[i + 1:]
        return rest[1:] if rest[:1] == ["--"] else rest
    return args[i:] if i < len(args) and args[i] in TOOLS else None


def _script_name(args, value_flags):
    """The script a `pnpm|npm|yarn` call runs: `run X`, or the first plain word after the options."""
    i = 0
    while i < len(args):
        a = args[i]
        if a in value_flags:
            i += 2
            continue
        if a.startswith("-"):
            i += 1
            continue
        if a in ("run", "run-script"):
            return args[i + 1] if i + 1 < len(args) else None
        if a == "workspace":  # yarn workspace <name> <script>
            i += 2
            continue
        return "test" if a in ("t", "tst") else a
    return None


def heavy(tokens):
    """Why this simple command is a heavy run, or None."""
    tokens = _launcher_stripped(_without_redirections(tokens))
    if not tokens:
        return None
    prog, args = tokens[0], tokens[1:]
    if prog == "tsc":
        if args and all(a in INFO_FLAGS for a in args):
            return None
        return "tsc (a teljes projekt forditasa)"
    if prog == "vitest":
        if any(a in INFO_FLAGS for a in args):
            return None
        return None if _targeted(args) else "vitest szuro nelkul (a teljes tesztsor)"
    if prog == "jest":
        if any(a in INFO_FLAGS or a in ("--listTests", "--clearCache") for a in args):
            return None
        return None if _targeted(args) else "jest szuro nelkul (a teljes tesztsor)"
    if prog == "turbo":
        words = [a for a in args if not a.startswith("-")]
        task = words[1] if words[:1] == ["run"] and len(words) > 1 else (words[0] if words else None)
        if task and task.split(":")[0] in HEAVY_SCRIPTS:
            return f"turbo {task}"
        return None
    if prog in ("pnpm", "npm", "yarn"):
        value_flags = NPM_VALUE_FLAGS if prog == "npm" else VALUE_FLAGS
        tool = _tool_call(args, value_flags)
        if tool is not None:
            return heavy(tool)
        name = _script_name(args, value_flags)
        if name and name.split(":")[0] in HEAVY_SCRIPTS:
            return f"{prog} {name}"
    return None


def find_heavy(command: str):
    # the normaliser splits the call itself, and a part it cannot take apart is dropped, never denied on
    for tokens in _normaliser().normalise(LEADING.sub(r"\1\2", command)):
        if tokens and tokens[0] == "flock" and "-c" in tokens[:-1]:
            # `flock <file> -c '<command line>'`
            inner = find_heavy(tokens[tokens.index("-c") + 1])
            if inner:
                return inner
        why = heavy(tokens)
        if why:
            return why, " ".join(tokens)
    return None


def ensure_watcher() -> None:
    """Every Bash call of an agent sees to it that its watcher (scripts/nehez-futas-or.py) runs: it stops what this gate
    cannot see, a heavy run started from a script. One per user, held by a lock; it never delays or changes the call."""
    try:
        user = pwd.getpwuid(os.getuid()).pw_name
        home = os.environ.get("NEHEZ_OR_DIR") or (f"/home/marveen/marveen/agents/{user[len('agent-'):]}" if user.startswith("agent-") else "")
        if not home:
            return
        lock = os.open(os.path.join(home, ".nehez-futas-or.lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return  # it runs
        finally:
            os.close(lock)
        script = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "nehez-futas-or.py")
        # a session of its own: it outlives this hook, and the end of the agent, to stop what the agent left behind
        subprocess.Popen([sys.executable, script], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True, cwd="/")
    except Exception:
        pass  # memoria-or.py says when an agent has no watcher; a Bash call is not held up for it


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return 0
    if not isinstance(payload, dict) or payload.get("tool_name") != "Bash":
        return 0
    ensure_watcher()
    tool_input = payload.get("tool_input")
    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if not isinstance(command, str) or not command.strip():
        return 0
    hit = find_heavy(command)
    if hit is None:
        return 0
    why, normalised = hit
    reason = (
        f"NEHEZ-FUTAS a futtat nelkul: {why} (`{normalised[:160]}`). Nehez futas csak a futtat zaran es "
        f"memoriaplafonjan at mehet, kulonben a flotta gepe kifogy a memoriabol. Igy futtasd: {FUTTAT} "
        "Egy-egy tesztfajl kozvetlenul is mehet, a fajl nevevel: npx jest <ut>/x.spec.ts, "
        "pnpm --filter <csomag> exec vitest run <ut>/x.test.ts"
    )
    sys.stdout.write(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        # any failure degrades to "do not intervene": a false block stops an agent
        sys.exit(0)
