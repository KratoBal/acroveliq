#!/usr/bin/env python3
"""B45 guard: the write check (scripts/b45-jogellenorzo.py) covers the shared exchange/ tree.

Measured 2026-12-06 (agents/nautilus/atadas/b45-exchange-meres-2026-12-06.md): 54 files of other
agents were writable in place in exchange/ and 24 non-sticky dirs let any agent swap an entry, so a
web-reading agent could put its text, or a script someone runs, under another agent's name. The
daily check did not look at exchange/ at all.

What this pins, through main() (the daily wrapper's call), on a fake tree:
  1. another agent's file writable (mode bits, and a named ACL entry) is a finding, with the OWNER
     as the victim;
  2. a writable, non-sticky dir someone else owns is a finding (swap/rename);
  3. the agent's own file and dir are not; a sticky shared dir is not (its entries still are
     checked); a read-only file is not; a symlink is not followed; a --dropzone is not scanned;
  4. the run exits 1 on a finding, and reports zero findings when exchange/ is clean.

No fleet user has to exist: owner, group and mode come from the check's own what-if overlay
(--feltetelezett, getfacl format), and the agent users from a fake passwd. Run: python3 -B <thisfile>
"""
import grp as real_grp
import importlib.util
import io
import json
import os
import pwd as real_pwd
import sys
import tempfile
import types
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
CHECK = os.path.join(os.path.dirname(HERE), 'b45-jogellenorzo.py')

failed = []


def check(name, ok, extra=''):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else ' -- ' + str(extra)}")
    if not ok:
        failed.append(name)


FLEET = 60000
USERS = {'agent-alfa': 60001, 'agent-beta': 60002, 'agent-gamma': 60003}
ROUTER_UID = 60099


class FakePwd:
    @staticmethod
    def getpwall():
        return [types.SimpleNamespace(pw_name=n, pw_uid=u, pw_gid=FLEET) for n, u in USERS.items()]

    @staticmethod
    def getpwnam(name):
        if name in USERS:
            return types.SimpleNamespace(pw_name=name, pw_uid=USERS[name], pw_gid=FLEET)
        if name == 'marveen':   # the router principal main() builds; the CI runner has no such user
            return types.SimpleNamespace(pw_name=name, pw_uid=ROUTER_UID, pw_gid=ROUTER_UID)
        return real_pwd.getpwnam(name)

    @staticmethod
    def getpwuid(uid):
        for n, u in USERS.items():
            if u == uid:
                return types.SimpleNamespace(pw_name=n, pw_uid=u, pw_gid=FLEET)
        if uid == 0:
            return types.SimpleNamespace(pw_name='root', pw_uid=0, pw_gid=0)
        return real_pwd.getpwuid(uid)


class FakeGrp:
    @staticmethod
    def getgrall():
        return []

    getgrgid = staticmethod(real_grp.getgrgid)
    getgrnam = staticmethod(real_grp.getgrnam)


def acl_block(path, owner, group, flags, lines):
    return '\n'.join([f'# file: {path}', f'# owner: {owner}', f'# group: {group}', f'# flags: {flags}'] + lines) + '\n\n'


def mode_lines(m):
    bits = lambda v: ('r' if v & 4 else '-') + ('w' if v & 2 else '-') + ('x' if v & 1 else '-')
    return [f'user::{bits(m >> 6 & 7)}', f'group::{bits(m >> 3 & 7)}', f'other::{bits(m & 7)}']


def build(tmp, clean=False):
    """A fake root: exchange/ with every case, owners and modes in the overlay."""
    root = os.path.join(tmp, 'root')
    ex = os.path.join(root, 'exchange')
    for d in ('alfa-sajat', 'kozos-irhato', 'ragados', 'zart', 'acl', 'dropzone'):
        os.makedirs(os.path.join(ex, d))
    os.makedirs(os.path.join(root, 'agents'))
    files = {
        'alfa-sajat/jelentes.md': (USERS['agent-alfa'], 0o664 if not clean else 0o644),
        'kozos-irhato/szkript.mjs': (0, 0o644),
        'ragados/beta-fajl.md': (USERS['agent-beta'], 0o644),
        'ragados/gamma-irhato.txt': (USERS['agent-gamma'], 0o664 if not clean else 0o644),
        'zart/olvas.md': (USERS['agent-alfa'], 0o644),
        'acl/acl-fajl.md': (USERS['agent-alfa'], 0o644),
        'dropzone/barki.md': (0, 0o666),
    }
    for rel in files:
        open(os.path.join(ex, rel), 'w').write('x\n')
    os.symlink(os.path.join(ex, 'alfa-sajat', 'jelentes.md'), os.path.join(ex, 'zart', 'link'))
    ov = ''
    # every ancestor of the fake root (the temp dir may be 0700): searchable by all
    d = root
    while True:
        ov += acl_block(d, 0, 0, '---', mode_lines(0o755))
        if d == '/':
            break
        d = os.path.dirname(d)
    dirs = {
        'exchange': (0, 0o755, '---'),
        'exchange/alfa-sajat': (USERS['agent-alfa'], 0o775 if not clean else 0o755, '-s-'),
        'exchange/kozos-irhato': (0, 0o775 if not clean else 0o755, '-s-'),
        'exchange/ragados': (0, 0o775, '-st'),
        'exchange/zart': (0, 0o755, '---'),
        'exchange/acl': (0, 0o755, '---'),
        'exchange/dropzone': (0, 0o777, '---'),
        'agents': (0, 0o755, '---'),
    }
    for rel, (owner, m, flags) in dirs.items():
        ov += acl_block(os.path.join(root, rel), owner, FLEET, flags, mode_lines(m))
    for rel, (owner, m) in files.items():
        if rel == 'acl/acl-fajl.md':
            grant = 'rw-' if not clean else 'r--'
            ov += acl_block(os.path.join(ex, rel), owner, FLEET, '---',
                            ['user::rw-', f'user:{USERS["agent-beta"]}:{grant}', 'group::r--', 'mask::rw-', 'other::r--'])
        else:
            ov += acl_block(os.path.join(ex, rel), owner, FLEET, '---', mode_lines(m))
    path = os.path.join(tmp, 'overlay.acl')
    open(path, 'w').write(ov)
    return root, path


def run(root, overlay, extra=()):
    spec = importlib.util.spec_from_file_location('jog', CHECK)
    jog = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(jog)
    jog.pwd, jog.grp = FakePwd, FakeGrp
    summ = os.path.join(os.path.dirname(overlay), 'summary.json')
    full = os.path.join(os.path.dirname(overlay), 'full.json')
    argv = sys.argv
    sys.argv = [CHECK, '--root', root, '--feltetelezett', overlay, '--osszegzes', summ, '--json', full,
                '--backup', os.path.join(root, 'nincs-mentes'), *extra]
    out, code = io.StringIO(), None
    try:
        with redirect_stdout(out):
            jog.main()
    except SystemExit as e:
        code = e.code
    finally:
        sys.argv = argv
    findings = [f for f in json.load(open(full))['findings'] if f[0] == 'exchange']
    return code, findings, out.getvalue()


def rel(root, f):
    return os.path.relpath(f[3], os.path.join(root, 'exchange'))


print('B45 jogellenorzo: the exchange/ tree')
with tempfile.TemporaryDirectory() as tmp:
    root, ov = build(tmp)
    code, fs, out = run(root, ov, ['--dropzone', os.path.join(root, 'exchange', 'dropzone')])
    got = {(f[1], f[2], rel(root, f), f[4]) for f in fs}

    check('EXCH-FILE: another agent\'s group-writable file is a finding, the OWNER is the victim',
          ('agent-beta', 'agent-alfa', 'alfa-sajat/jelentes.md', 'fajl irhato') in got
          and ('agent-gamma', 'agent-alfa', 'alfa-sajat/jelentes.md', 'fajl irhato') in got, got)
    check('EXCH-OWN: the agent\'s own file and dir are not findings',
          not any(a == 'agent-alfa' and r.startswith('alfa-sajat') for a, _, r, _ in got), got)
    check('EXCH-DIR: a writable, non-sticky dir someone else owns is a swap finding',
          ('agent-beta', 'agent-alfa', 'alfa-sajat', 'konyvtar irhato (csere/atnevezes)') in got
          and ('agent-alfa', 'root', 'kozos-irhato', 'konyvtar irhato (csere/atnevezes)') in got, got)
    check('EXCH-DIR-SWAP: the router-owned file in it is not writable itself (the dir is the finding)',
          not any(r == 'kozos-irhato/szkript.mjs' for _, _, r, _ in got), got)
    check('EXCH-STICKY: a sticky shared dir is not a finding, but its entries are checked',
          not any(r == 'ragados' for _, _, r, _ in got)
          and ('agent-alfa', 'agent-gamma', 'ragados/gamma-irhato.txt', 'fajl irhato') in got
          and not any(r == 'ragados/beta-fajl.md' for _, _, r, _ in got), got)
    check('EXCH-ACL: a named ACL entry granting write is a finding, only for that user',
          ('agent-beta', 'agent-alfa', 'acl/acl-fajl.md', 'fajl irhato') in got
          and not any(r == 'acl/acl-fajl.md' and a != 'agent-beta' for a, _, r, _ in got), got)
    check('EXCH-RO: a read-only file and its 0755 dir are not findings',
          not any(r.startswith('zart') for _, _, r, _ in got), got)
    check('EXCH-DROPZONE: the --dropzone is not scanned',
          not any(r.startswith('dropzone') for _, _, r, _ in got), got)
    check('EXCH-EXIT: a finding exits 1 and is printed under its category', code == 1 and ' exchange ' in out and 'LELET osszesen: 0 ' not in out, (code, out[-400:]))

    code2, fs2, _ = run(root, ov)
    check('EXCH-DROPZONE-CONTROL: without --dropzone the same 0777 dir IS a finding',
          any(rel(root, f) == 'dropzone' for f in fs2), [rel(root, f) for f in fs2])

with tempfile.TemporaryDirectory() as tmp:
    root, ov = build(tmp, clean=True)
    code, fs, out = run(root, ov, ['--dropzone', os.path.join(root, 'exchange', 'dropzone')])
    # the exit code also carries the host's own positive probes (/home/marveen/.claude/session-env exists on the
    # fleet host, not in CI), so the clean verdict is read from the findings line, not from the code alone
    check('EXCH-CLEAN: nothing writable across owners: no exchange finding, zero findings in the report',
          not fs and 'LELET osszesen: 0 ' in out and code in (0, 1), (code, fs, out[-300:]))

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
