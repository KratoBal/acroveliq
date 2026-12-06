#!/usr/bin/env python3
"""B45 guard for scripts/exchange-szukites.py (task b53-b45-webolvaso-szukites).

What this pins: an entry a named web reader may write but does not own is planned (a file go-w, a non-sticky dir +t);
a read-only file, a sticky dir, the reader's own entry and anything under exchange/webolvasok are not; the apply writes
the old modes BEFORE it changes one, refuses an existing backup file, and the restore puts them back byte for byte.

No fleet user has to exist: the web reader is a stand-in principal that shares the runner's group, so a group-writable
file of the runner is writable for it exactly as a fleet file is for a fleet agent. Run: python3 -B <thisfile>
"""
import importlib.util
import os
import stat
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('szuk', os.path.join(HERE, '..', 'exchange-szukites.py'))
szuk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(szuk)
jog = szuk.checker_module()

failed = []


def check(name, ok, got=None):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else f' -- got {got!r}'}")
    if not ok:
        failed.append(name)


class Reader:
    """A web reader in the runner's group, with another uid (or the runner's own uid, to stand for an owner)."""
    def __init__(self, uid):
        self.name, self.uid, self.gids = 'agent-proba', uid, {os.getgid()} | set(os.getgroups())


ME = os.getuid()
print('exchange-szukites: the plan and the backup')
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    os.chmod(root, 0o755)
    ex = os.path.join(root, 'exchange')
    paths = {}
    for rel, mode, is_dir in [
        ('exchange', 0o755, True),
        ('exchange/kozos', 0o2775, True),           # group-writable, not sticky: a swap
        ('exchange/kozos/irhato.md', 0o664, False),  # group-writable: in place
        ('exchange/kozos/olvas.md', 0o644, False),
        ('exchange/ragados', 0o1775, True),          # sticky: creating is intended
        ('exchange/ragados/irhato.mjs', 0o664, False),
        ('exchange/webolvasok', 0o2755, True),
        ('exchange/webolvasok/proba', 0o2775, True),
        ('exchange/webolvasok/proba/sajat.md', 0o664, False),
    ]:
        p = os.path.join(root, rel)
        (os.mkdir(p) if is_dir else open(p, 'w').close())
        os.chmod(p, mode)
        paths[rel] = p

    other = lambda name: Reader(ME + 4242)
    rows, blind = szuk.plan(root, ['proba'], jog, other)
    got = {(os.path.relpath(p, root), kind, oct(old), oct(new)) for p, kind, old, new in rows}
    check('a group-writable file of another owner: go-w', ('exchange/kozos/irhato.md', 'file', '0o664', '0o644') in got, got)
    check('a non-sticky writable dir of another owner: +t', ('exchange/kozos', 'dir', '0o2775', '0o3775') in got, got)
    check('a file in a sticky dir is still checked: go-w', ('exchange/ragados/irhato.mjs', 'file', '0o664', '0o644') in got, got)
    check('a read-only file, the sticky dir itself and the root are not planned',
          not any(r[0] in ('exchange/kozos/olvas.md', 'exchange/ragados', 'exchange') for r in got), got)
    check('nothing under exchange/webolvasok is planned', not any(r[0].startswith('exchange/webolvasok') for r in got), got)
    check('no blind spot', blind == [], blind)

    owner = lambda name: Reader(ME)
    rows_own, _ = szuk.plan(root, ['proba'], jog, owner)
    check('the reader\'s own entries are never planned', rows_own == [], rows_own)

    backup = os.path.join(root, 'mentes.txt')
    szuk.apply_rows(rows, backup)
    check('applied: the file is 0644', stat.S_IMODE(os.stat(paths['exchange/kozos/irhato.md']).st_mode) == 0o644)
    check('applied: the dir is sticky', os.stat(paths['exchange/kozos']).st_mode & stat.S_ISVTX)
    lines = open(backup).read().splitlines()
    check('the backup holds the OLD modes', f'664 file {paths["exchange/kozos/irhato.md"]}' in lines and f'2775 dir {paths["exchange/kozos"]}' in lines, lines)
    try:
        szuk.apply_rows(rows, backup)
        check('an existing backup file is refused', False)
    except FileExistsError:
        check('an existing backup file is refused', True)
    n = szuk.restore(backup)
    check('the restore puts every mode back', n == len(rows)
          and stat.S_IMODE(os.stat(paths['exchange/kozos/irhato.md']).st_mode) == 0o664
          and stat.S_IMODE(os.stat(paths['exchange/kozos']).st_mode) == 0o2775)

print('the change never goes through a symlink')
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    os.chmod(root, 0o755)
    target = os.path.join(root, 'celpont')
    open(target, 'w').close(); os.chmod(target, 0o664)
    link = os.path.join(root, 'link.md')
    os.symlink(target, link)
    try:
        szuk.chmod_nofollow(link, 0o600, 'file')
        check('a symlink as the last component is refused', False)
    except OSError:
        check('a symlink as the last component is refused', stat.S_IMODE(os.stat(target).st_mode) == 0o664)
    sub = os.path.join(root, 'valodi'); os.mkdir(sub)
    inner = os.path.join(sub, 'f.md'); open(inner, 'w').close(); os.chmod(inner, 0o664)
    dirlink = os.path.join(root, 'mappa-link'); os.symlink(sub, dirlink)
    try:
        szuk.chmod_nofollow(os.path.join(dirlink, 'f.md'), 0o600, 'file')
        check('a symlinked directory on the path is refused', False)
    except OSError:
        check('a symlinked directory on the path is refused', stat.S_IMODE(os.stat(inner).st_mode) == 0o664)
    fifo = os.path.join(root, 'csere.md'); os.mkfifo(fifo)
    try:
        szuk.chmod_nofollow(fifo, 0o600, 'file')
        check('a FIFO swapped in for a file is refused, without hanging', False)
    except OSError:
        check('a FIFO swapped in for a file is refused, without hanging', True)
    # the race the fd walk exists for: planned as a file, swapped for a link before the apply
    victim = os.path.join(root, 'aldozat'); open(victim, 'w').close(); os.chmod(victim, 0o664)
    planned = os.path.join(root, 'tervezett.md'); open(planned, 'w').close(); os.chmod(planned, 0o664)
    rows = [(planned, 'file', 0o664, 0o644)]
    os.remove(planned); os.symlink(victim, planned)
    try:
        szuk.apply_rows(rows, os.path.join(root, 'mentes2.txt'))
        check('apply_rows: an entry swapped for a link after the plan is refused', False)
    except OSError:
        check('apply_rows: an entry swapped for a link after the plan is refused', stat.S_IMODE(os.stat(victim).st_mode) == 0o664)
    szuk.chmod_nofollow(inner, 0o644, 'file')
    check('a real file on a real path is changed', stat.S_IMODE(os.stat(inner).st_mode) == 0o644)

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
