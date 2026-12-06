#!/usr/bin/env python3
"""B53 part 2 (task b53-2-webolvaso-konfig-nevek; acrobot 67833): in a web reader's .claude-config, the names Claude Code
reads as USER-level instructions and definitions belong to the router, so the agent can neither swap nor create them.

After #485 .claude-config is router-owned and sticky, and the agent keeps a named rwx (Claude Code rewrites its own
.claude.json there). In a sticky directory an entry can be renamed or deleted only by its owner, so:

  the links  agents, skills, hooks   are lchown-ed to the router (today they are the agent's own: it could re-point them)
  the names  CLAUDE.md (file), commands/, output-styles/, rules/ (dirs; rules/ is read at startup too)   are created empty, router-owned, 0644 / 0755, when absent
             (absent, the agent could create them: user memory, slash commands, output styles of its next session)

Nothing is followed: the .claude-config directory is opened from / with O_NOFOLLOW per component, every entry is handled
through that directory fd (lstat / lchown / O_CREAT|O_EXCL|O_NOFOLLOW / mkdir), and the run refuses when the directory is
not yet router-owned and sticky (run the #485 ACL step first) or when a name is something else than expected: an
agent-owned CLAUDE.md that already exists is reported, not overwritten and not read.

  python3 -B konfig-nevek-zar.py --agens barracuda korall polip --mentes FILE   (root; the old owners first into FILE)
  python3 -B konfig-nevek-zar.py --vissza FILE
Exit 0 done, 1 refused or failed (the line says why; the backup holds what was already changed).
"""
import argparse
import os
import pwd
import stat
import sys

LINKS = ('agents', 'skills', 'hooks')
CREATE = (('CLAUDE.md', 'file'), ('commands', 'dir'), ('output-styles', 'dir'), ('rules', 'dir'))


def open_dir_nofollow(path):
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    for comp in [x for x in os.path.abspath(path).split('/') if x]:
        try:
            nfd = os.open(comp, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        finally:
            os.close(fd)
        fd = nfd
    return fd


def lock_agent(cfg, router, log):
    """Lock one .claude-config; append 'link <path> <uid> <gid>' / 'created <path> <kind>' rows to `log` BEFORE each change."""
    fd = open_dir_nofollow(cfg)
    try:
        st = os.fstat(fd)
        if st.st_uid != router.pw_uid or not st.st_mode & stat.S_ISVTX:
            raise OSError(f'{cfg}: nem a router tulajdona vagy nem sticky (elobb a #485 ACL-lepese)')
        for name in LINKS:
            try:
                ls = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            if not stat.S_ISLNK(ls.st_mode):
                raise OSError(f'{cfg}/{name}: nem link, nem nyulok hozza')
            if ls.st_uid == router.pw_uid:
                continue
            log(f'link {cfg}/{name} {ls.st_uid} {ls.st_gid}')
            os.chown(name, router.pw_uid, ls.st_gid, dir_fd=fd, follow_symlinks=False)
        for name, kind in CREATE:
            try:
                ls = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                ls = None
            if ls is not None:
                want = stat.S_ISREG(ls.st_mode) if kind == 'file' else stat.S_ISDIR(ls.st_mode)
                if ls.st_uid == router.pw_uid and want:
                    continue
                raise OSError(f'{cfg}/{name}: mar letezik, nem a router {kind}-ja: nezze meg ember, mielott torlodik')
            log(f'created {cfg}/{name} {kind}')
            if kind == 'file':
                f = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=fd)
                try:
                    os.fchown(f, router.pw_uid, st.st_gid)
                    os.fchmod(f, 0o644)
                finally:
                    os.close(f)
            else:
                os.mkdir(name, 0o755, dir_fd=fd)
                d = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                try:
                    os.fchown(d, router.pw_uid, st.st_gid)
                    os.fchmod(d, 0o755)
                finally:
                    os.close(d)
    finally:
        os.close(fd)


def restore(mentes):
    n = 0
    with open(mentes, encoding='utf-8') as fh:
        rows = [line.rstrip('\n').split(' ') for line in fh if line.strip()]
    for row in reversed(rows):
        parent, name = os.path.split(row[1])
        fd = open_dir_nofollow(parent)
        try:
            if row[0] == 'link':
                os.chown(name, int(row[2]), int(row[3]), dir_fd=fd, follow_symlinks=False)
            elif row[2] == 'file':
                os.unlink(name, dir_fd=fd)
            else:
                os.rmdir(name, dir_fd=fd)  # only an empty one: anything put in it since stays, with an error
        finally:
            os.close(fd)
        n += 1
    return n


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--gyoker', default='/home/marveen/marveen')
    ap.add_argument('--agens', nargs='+', default=[])
    ap.add_argument('--router', default='marveen')
    ap.add_argument('--mentes')
    ap.add_argument('--vissza')
    a = ap.parse_args(argv)
    if a.vissza:
        print(f'vissza: {restore(a.vissza)} bejegyzes')
        return 0
    if not a.agens or not a.mentes:
        print('konfig-nevek-zar: --agens <nev> ... --mentes FILE kell', file=sys.stderr)
        return 1
    router = pwd.getpwnam(a.router)
    with open(a.mentes, 'x', encoding='utf-8') as fh:
        def log(row):
            fh.write(row + '\n')
            fh.flush()
        for name in a.agens:
            cfg = os.path.join(a.gyoker, 'agents', name, '.claude-config')
            try:
                lock_agent(cfg, router, log)
            except OSError as e:
                print(f'konfig-nevek-zar: {e}', file=sys.stderr)
                return 1
            print(f'zarva: {cfg}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
