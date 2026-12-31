#!/usr/bin/env python3
"""ANSWERS: which files did a compare B...S change, when GitHub's own answer is cut?

GitHub gives at most 300 files for a compare. The release (eles-napi-felhozas.sh) and the night run of the billing gate read that
list, and rightly stop on a cut one: a migration past the 300th file would go out unread. A few days of work reach it (2026-12-31:
376 files), so the list is then taken from a local clone instead.

    python3 -B scripts/lib/compare_teljes.py <clone> <base> <head> <file: GitHub's compare base...head>
    fewer than 300 files, or no file list at all: the answer stays as it is (its reader judges it), exit 0
    300 files: its "files" are replaced by git's whole list, marked "files_from": "git", exit 0
    the whole list cannot be told: the answer stays as it is, the reason on stderr, exit 1; the caller stops

The clone is only fetched into and read. Two things must hold, or the list is not believed: base is an ancestor of head (so the
two-dot diff is what the compare means), and every file GitHub did name is in git's list.
Renames are not looked for: a moved file is one removed and one added, so its old name is seen too, and a moved migration still stops.
"""
import json
import subprocess
import sys

FILE_LIMIT = 300
STATUS = {"A": "added", "M": "modified", "D": "removed", "T": "changed"}
PATCHED = ".env.production.example"  # the only file whose text is read out of a compare


class Unknown(Exception):
    pass


def git(clone, *args):
    run = subprocess.run(["git", "-C", clone, *args], capture_output=True, timeout=120)
    if run.returncode:
        raise Unknown(f"git {args[0]}: {run.stderr.decode(errors='replace').strip()[:200] or run.returncode}")
    return run.stdout.decode("utf-8", errors="surrogateescape")


def whole_list(clone, base, head):
    git(clone, "fetch", "-q", "--no-prune", "--no-tags", "origin", base, head)
    if git(clone, "merge-base", base, head).strip() != git(clone, "rev-parse", "--verify", base + "^{commit}").strip():
        raise Unknown("the base is not an ancestor of the head")
    parts = git(clone, "diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", base, head).split("\0")[:-1]
    files = []
    for status, name in zip(parts[::2], parts[1::2]):
        if status not in STATUS:
            raise Unknown(f"unknown state {status!r} of {name!r}")
        entry = {"filename": name, "status": STATUS[status]}
        if name.endswith(PATCHED):
            entry["patch"] = git(clone, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", base, head, "--", ":(literal)" + name)
        files.append(entry)
    return files


def main(clone, base, head, path):
    with open(path, encoding="utf-8") as f:
        try:
            answer = json.load(f)
        except ValueError:
            return
    named = answer.get("files") if isinstance(answer, dict) else None
    if not isinstance(named, list) or len(named) < FILE_LIMIT:
        return
    files = whole_list(clone, base, head)
    missing = {f.get("filename") for f in named if isinstance(f, dict)} - {f["filename"] for f in files}
    if missing:
        raise Unknown(f"GitHub names {len(missing)} files that git does not, e.g. {sorted(map(str, missing))[0]}")
    answer.update(files=files, files_from="git")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(answer, f)


if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    try:
        main(*sys.argv[1:])
    except (Unknown, OSError, subprocess.TimeoutExpired) as error:
        print(str(error).replace("\n", " ")[:400], file=sys.stderr)
        sys.exit(1)
