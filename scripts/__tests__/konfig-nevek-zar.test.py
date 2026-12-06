#!/usr/bin/env python3
"""B53 part 2 guard for scripts/konfig-nevek-zar.py (task b53-2-webolvaso-konfig-nevek).

What this pins: an agent-owned agents/skills/hooks link is lchown-ed to the router (never its target); CLAUDE.md, commands/
and output-styles/ are created router-owned when absent; the backup holds each change BEFORE it is made; the run refuses
a .claude-config that is not router-owned and sticky, a name that is not a link, a pre-existing agent-owned CLAUDE.md
(left untouched), and a symlinked .claude-config; the restore takes back exactly what was done.

No second user exists here: the router is the runner, and the link's chown (root only) is recorded by a stand-in, which
also proves it is called without following the link. Run: python3 -B <thisfile>
"""
import importlib.util
import os
import pwd
import stat
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('zar', os.path.join(HERE, '..', 'konfig-nevek-zar.py'))
zar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(zar)

failed = []


def check(name, ok, got=None):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else f' -- got {got!r}'}")
    if not ok:
        failed.append(name)


ME = pwd.getpwuid(os.getuid())


class Other:
    """A router that is not the runner: every entry the runner made counts as the agent's."""
    pw_uid = ME.pw_uid + 4242
    pw_name = 'router-proba'


def cfg_dir(root, sticky=True):
    cfg = os.path.join(root, 'agents', 'proba', '.claude-config')
    os.makedirs(cfg)
    os.chmod(cfg, 0o3775 if sticky else 0o2775)
    target = os.path.join(root, 'shared-skills')
    os.makedirs(target, exist_ok=True)
    for name in ('agents', 'skills', 'hooks'):
        os.symlink(target, os.path.join(cfg, name))
    return cfg, target


print('konfig-nevek-zar')
real_chown, real_fstat, real_fchown = os.chown, os.fstat, os.fchown

# 1. the links: lchown to the router, without following (the runner is not root, so the call is recorded)
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    cfg, target = cfg_dir(root)
    calls, rows = [], []
    os.chown = lambda path, uid, gid, dir_fd=None, follow_symlinks=True: calls.append((path, uid, follow_symlinks))
    os.fchown = lambda fd, uid, gid: None  # the created names: their owner is case 2's subject
    # the dir is the runner's: present it as the router's for the owner check
    os.fstat = lambda fd: os.stat_result((stat.S_IFDIR | 0o3775,) + tuple(real_fstat(fd))[1:4] + (Other.pw_uid,) + tuple(real_fstat(fd))[5:])
    try:
        try:
            zar.lock_agent(cfg, Other, rows.append)
            check('the links: every agent-owned one lchown-ed to the router, never followed',
                  sorted(calls) == sorted((n, Other.pw_uid, False) for n in ('agents', 'skills', 'hooks')), calls)
        except OSError as e:
            check('the links: lock ran', False, str(e))
    finally:
        os.chown, os.fstat, os.fchown = real_chown, real_fstat, real_fchown
    check('... each change in the backup first', [r for r in rows if r.startswith('link ')] == [f'link {cfg}/{n} {ME.pw_uid} {os.getgid()}' for n in ('agents', 'skills', 'hooks')], rows)

# 2. the names: created router-owned (router = the runner), backup, restore
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    cfg, _ = cfg_dir(root)
    m = os.path.join(root, 'mentes.txt')
    code = zar.main(['--gyoker', root, '--agens', 'proba', '--router', ME.pw_name, '--mentes', m])
    made = {n: os.lstat(os.path.join(cfg, n)) for n in ('CLAUDE.md', 'commands', 'output-styles', 'rules')}
    check('run ok', code == 0, code)
    check('CLAUDE.md: an empty router-owned regular file, 0644', stat.S_ISREG(made['CLAUDE.md'].st_mode) and made['CLAUDE.md'].st_size == 0
          and stat.S_IMODE(made['CLAUDE.md'].st_mode) == 0o644 and made['CLAUDE.md'].st_uid == ME.pw_uid)
    check('commands/ and output-styles/: router-owned dirs, 0755', all(stat.S_ISDIR(made[n].st_mode) and stat.S_IMODE(made[n].st_mode) == 0o755 for n in ('commands', 'output-styles', 'rules')))
    check('the backup names the four creations', open(m).read().count('created ') == 4)
    again = os.path.join(root, 'mentes2.txt')
    check('a second run: nothing to do', zar.main(['--gyoker', root, '--agens', 'proba', '--router', ME.pw_name, '--mentes', again]) == 0 and open(again).read() == '')
    zar.main(['--vissza', m])
    check('the restore removes exactly what was created', not any(os.path.lexists(os.path.join(cfg, n)) for n in ('CLAUDE.md', 'commands', 'output-styles', 'rules'))
          and all(os.path.islink(os.path.join(cfg, n)) for n in ('agents', 'skills', 'hooks')))

# 3. the refusals
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    cfg, _ = cfg_dir(root, sticky=False)
    check('a non-sticky .claude-config is refused, nothing created',
          zar.main(['--gyoker', root, '--agens', 'proba', '--router', ME.pw_name, '--mentes', os.path.join(root, 'm')]) == 1
          and not os.path.lexists(os.path.join(cfg, 'CLAUDE.md')))
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    cfg, _ = cfg_dir(root)
    with open(os.path.join(cfg, 'CLAUDE.md'), 'w') as fh:
        fh.write('az agens irta')
    # a CLAUDE.md the runner wrote is not the (other) router's: as an agent-owned one, it must stop the run, for THAT reason
    why = ''
    try:
        os.fstat = lambda fd: os.stat_result((stat.S_IFDIR | 0o3775,) + tuple(real_fstat(fd))[1:4] + (Other.pw_uid,) + tuple(real_fstat(fd))[5:])
        os.chown = lambda *a, **k: None
        os.fchown = lambda *a, **k: None
        try:
            zar.lock_agent(cfg, Other, lambda r: None)
        except OSError as e:
            why = str(e)
    finally:
        os.chown, os.fstat, os.fchown = real_chown, real_fstat, real_fchown
    refused_other = 'CLAUDE.md: mar letezik' in why
    check('an agent-owned CLAUDE.md is refused and left as it was', refused_other and open(os.path.join(cfg, 'CLAUDE.md')).read() == 'az agens irta')
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    cfg, _ = cfg_dir(root)
    os.unlink(os.path.join(cfg, 'hooks'))
    os.mkdir(os.path.join(cfg, 'hooks'))
    why = ''
    try:
        os.fstat = lambda fd: os.stat_result((stat.S_IFDIR | 0o3775,) + tuple(real_fstat(fd))[1:4] + (Other.pw_uid,) + tuple(real_fstat(fd))[5:])
        os.chown = lambda *a, **k: None
        os.fchown = lambda *a, **k: None
        try:
            zar.lock_agent(cfg, Other, lambda r: None)
        except OSError as e:
            why = str(e)
    finally:
        os.chown, os.fstat, os.fchown = real_chown, real_fstat, real_fchown
    r = 'hooks: nem link' in why
    check('a name that is not a link (a real hooks dir) is refused', r)
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    real, _ = cfg_dir(root)
    os.makedirs(os.path.join(root, 'x', 'agents', 'proba'))
    os.symlink(real, os.path.join(root, 'x', 'agents', 'proba', '.claude-config'))
    check('a symlinked .claude-config is refused', zar.main(['--gyoker', os.path.join(root, 'x'), '--agens', 'proba', '--router', ME.pw_name, '--mentes', os.path.join(root, 'm')]) == 1
          and not os.path.lexists(os.path.join(real, 'CLAUDE.md')))

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
