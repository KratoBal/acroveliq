#!/usr/bin/env python3
"""B45 (task b53-b45-webolvaso-szukites; Balazs 2026-12-06 20:31:57 UTC, "webolvasok mehet"): a web-reading agent writes
only into its own folder of exchange/, never into another agent's or the router's file there.

Measured 2026-12-06 (agents/nautilus/atadas/b45-exchange-meres-2026-12-06.md): 54 files of other owners writable in place
and 24 non-sticky writable dirs, so a web reader could change, or swap, a file someone else runs or reads under its
author's name. This script fixes exactly what the B45 write check (b45-jogellenorzo.py Checker, ACLs included) reports
writable by a NAMED web reader that does not own it:

  a file   chmod go-w   (on an ACL file the group bits are the mask: named entries lose write with it, which is the
                         point: the web reader's write came through the group class)
  a dir    chmod +t     (creating stays possible, swapping or deleting another's entry does not)

and creates each web reader's own folder, exchange/webolvasok/<agent> (owner the agent, 2755: the fleet reads it, only the
agent writes; it is read through the karanten-olvaso, docs and the B45 measurement).

Nothing else is touched: a file only the router or its owner can write stays as it is.

  python3 -B exchange-szukites.py --webolvaso barracuda korall polip                  plan (the default, writes nothing)
  python3 -B exchange-szukites.py --webolvaso ... --alkalmaz --mentes FILE           apply, the old modes into FILE first
  python3 -B exchange-szukites.py --vissza FILE                                      put the recorded modes back

Run as root (the files have several owners). Exit 0 done, 1 an error, 2 a blind spot (an unlistable dir: no promise).
"""
import argparse
import importlib.util
import os
import pwd
import stat
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))


def checker_module():
    spec = importlib.util.spec_from_file_location('jog', os.path.join(HERE, 'b45-jogellenorzo.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def plan(root, readers, jog=None, principal=None):
    """[(path, kind, old_mode, new_mode)] for every entry a named web reader may write but does not own; and the blind list."""
    jog = jog or checker_module()
    principal = principal or jog.Principal
    c = jog.Checker(types.SimpleNamespace(root=root, dropzone=[], feltetelezett=None))
    who = [principal('agent-' + r) for r in readers]
    out = []
    top = os.path.join(root, 'exchange')
    own = os.path.join(top, 'webolvasok')
    for p in c.walk(top):
        if p == own or p.startswith(own + '/'):
            continue
        st, _ = c.meta(p)
        if st is None or stat.S_ISLNK(st.st_mode):
            continue
        mode = stat.S_IMODE(st.st_mode)
        is_dir = stat.S_ISDIR(st.st_mode)
        if is_dir and mode & stat.S_ISVTX:
            continue
        want = (jog.W | jog.X) if is_dir else jog.W
        if not any(w.uid != st.st_uid and c.can(p, w, want) for w in who):
            continue
        out.append((p, 'dir' if is_dir else 'file', mode, (mode | stat.S_ISVTX) if is_dir else (mode & ~0o022)))
    return out, c.blind


def chmod_nofollow(path, mode, kind):
    """chmod as root WITHOUT following a symlink anywhere on the path (barracuda, B45 review 2026-10-13, blocker 2): the
    entries are writable by agents until this runs, so one could be swapped for a link (to /etc, say) between the plan and
    the change. Every component is opened from / with O_NOFOLLOW (directories with O_DIRECTORY); the last one with
    O_NONBLOCK too (a FIFO swapped in must not hang the run); its type must still be the planned one; fchmod on the fd.
    A swapped entry raises: the run stops there, the backup already holds every old mode."""
    parts = [x for x in os.path.abspath(path).split('/') if x]
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for comp in parts[:-1]:
            nfd = os.open(comp, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nfd
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | (os.O_DIRECTORY if kind == 'dir' else 0)
        last = os.open(parts[-1], flags, dir_fd=fd)
        try:
            st = os.fstat(last)
            if (kind == 'dir') != stat.S_ISDIR(st.st_mode) or (kind == 'file' and not stat.S_ISREG(st.st_mode)):
                raise OSError(f'not the planned {kind} any more: {path}')
            os.fchmod(last, mode)
        finally:
            os.close(last)
    finally:
        os.close(fd)


def apply_rows(rows, mentes):
    """The old modes into `mentes` FIRST (it must not exist), then the new ones, never through a symlink."""
    with open(mentes, 'x', encoding='utf-8') as fh:
        for p, kind, old, _ in rows:
            fh.write(f'{oct(old)[2:]} {kind} {p}\n')
    for p, kind, _, new in rows:
        chmod_nofollow(p, new, kind)


def restore(mentes):
    n = 0
    with open(mentes, encoding='utf-8') as fh:
        for line in fh:
            mode, kind, path = line.rstrip('\n').split(' ', 2)
            chmod_nofollow(path, int(mode, 8), kind)
            n += 1
    return n


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--gyoker', default='/home/marveen/marveen')
    ap.add_argument('--webolvaso', nargs='+', default=[])
    ap.add_argument('--alkalmaz', action='store_true')
    ap.add_argument('--mentes')
    ap.add_argument('--vissza')
    a = ap.parse_args(argv)

    if a.vissza:
        print(f'vissza: {restore(a.vissza)} bejegyzes')
        return 0
    if not a.webolvaso:
        print('exchange-szukites: --webolvaso <agens> ... kell', file=sys.stderr)
        return 1
    rows, blind = plan(a.gyoker, a.webolvaso)
    for p, kind, old, new in rows:
        print(f'{kind} {oct(old)} -> {oct(new)} {p}')
    print(f'osszesen: {sum(1 for r in rows if r[1] == "file")} fajl go-w, {sum(1 for r in rows if r[1] == "dir")} mappa +t')
    own = os.path.join(a.gyoker, 'exchange', 'webolvasok')
    print(f'sajat mappak: {own}/<{",".join(a.webolvaso)}> (az agense, 2755)')
    if blind:
        for d, e in blind[:20]:
            print(f'VAKFOLT {e}: {d}', file=sys.stderr)
        return 2
    if not a.alkalmaz:
        print('terv: semmi nem valtozott (--alkalmaz --mentes FILE irja at)')
        return 0
    if not a.mentes:
        print('exchange-szukites: --alkalmaz csak --mentes FILE-lal (a visszaallitas forrasa)', file=sys.stderr)
        return 1
    apply_rows(rows, a.mentes)
    # the folders: an existing entry must be a real directory (a link planted there is refused, not followed)
    for d in [own] + [os.path.join(own, r) for r in a.webolvaso]:
        if os.path.lexists(d):
            if not stat.S_ISDIR(os.lstat(d).st_mode):
                print(f'exchange-szukites: {d} nem mappa (symlink?), nem nyulok hozza', file=sys.stderr)
                return 1
        else:
            os.mkdir(d)
    chmod_nofollow(own, 0o2755, 'dir')
    for r in a.webolvaso:
        d = os.path.join(own, r)
        pw = pwd.getpwnam('agent-' + r)
        os.chown(d, pw.pw_uid, pw.pw_gid, follow_symlinks=False)
        chmod_nofollow(d, 0o2755, 'dir')
    print(f'alkalmazva: {len(rows)} bejegyzes, a regi modok: {a.mentes}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
