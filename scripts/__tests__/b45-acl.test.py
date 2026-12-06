#!/usr/bin/env python3
"""B45 guard: the ACL target state and the write check (scripts/b45-acl.py,
scripts/b45-jogellenorzo.py).

What this pins (barracuda review of the B45 plan, 2026-10-13):
  1. The target removes group/other WRITE and nothing else: a 0600 file with
     mask::--- (.claude.json, .credentials.json) gets no named entry that
     could open it to anyone.
  2. No NEW default ACL is created where none exists today (home dirs,
     session-env, default-less dirs): a default ACL makes the kernel ignore
     the umask, so a umask-077 program would hand out read.
  3. A foreign-agent-owned entry in a tree goes to the tree owner, EXCEPT a
     multi-link regular file (possibly the same inode as another tree's file).
  4. The shared session-env root gets the sticky bit and keeps group write.
  5. The checker's POSIX.1e evaluation (owner, named user & mask, group
     class, other).

Pure logic: no ACL is read or written, and no fleet user has to exist (CI has
none), so the name lookups are replaced by a fixed table.

Run: python3 -B <thisfile>   Exit 0 = all pass.
"""
import importlib.util
import os
import stat
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)


def load(name, fname):
    spec = importlib.util.spec_from_file_location(name, os.path.join(SCRIPTS, fname))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


acl = load('b45acl', 'b45-acl.py')
chk = load('b45chk', 'b45-jogellenorzo.py')

failed = []


def check(name, ok):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}")
    if not ok:
        failed.append(name)


# --- a fixed user table instead of /etc/passwd -------------------------------
NAMES = {1000: 'marveen', 1003: 'agent-barracuda', 1004: 'agent-murena'}
UIDS = {v: k for k, v in NAMES.items()}
FLEET = 1001


class FakePw:
    def __init__(self, uid):
        self.pw_uid = uid


class FakePwd:
    @staticmethod
    def getpwnam(n):
        return FakePw(UIDS[n])


acl.uname = lambda uid: NAMES.get(uid, str(uid))
GROUPS = {1001: 'fleet', 1102: 'agent-murena-cfg'}
acl.gname = lambda gid: GROUPS.get(gid, str(gid))
acl.pwd = FakePwd


def who(uid, gids):
    w = object.__new__(acl.Who)
    w.uid, w.gids = uid, set(gids)
    return w


ROUTER = who(1000, {1000, FLEET})
OWNERS = {'agent-murena': who(1004, {FLEET}), 'agent-barracuda': who(1003, {FLEET})}
UO, U, GO, G, M, O = acl.UO, acl.U, acl.GO, acl.G, acl.M, acl.O


class St:
    def __init__(self, mode, uid, gid=FLEET, nlink=1):
        self.st_mode, self.st_uid, self.st_gid, self.st_nlink = mode, uid, gid, nlink


TREE = acl.ROOT + '/agents/murena'


def ents(lst, tag):
    return [e for e in lst if e[0] == tag]


def eff_for(entries, gid, w):
    return acl.eff(entries, gid, w)


print('1. a cel csak az irast veszi el')
fleet_acl = [(UO, 0, 6), (GO, 0, 7), (G, FLEET, 7), (M, 0, 6), (O, 0, 4)]
uid, gid, flags, new, newd = acl.transform(
    TREE + '/CLAUDE.md', St(stat.S_IFREG | 0o664, 1004), fleet_acl, None, ROUTER, OWNERS)
other_agent = who(1003, {FLEET})
check('a masik agens nem irhat (fleet csoporton at)', not eff_for(new, gid, other_agent) & 2)
check('a masik agens olvashat, ahogy ma', eff_for(new, gid, other_agent) & 4 == 4)
check('a router nevesitett rw bejegyzest kap', (U, 1000, 6) in new)
check('a tulajdonos valtozatlan', uid == 1004)

secret_acl = [(UO, 0, 6), (GO, 0, 7), (G, FLEET, 7), (M, 0, 0), (O, 0, 0)]
uid, gid, flags, new, newd = acl.transform(
    TREE + '/.claude-config/.claude.json', St(stat.S_IFREG | 0o600, 1004), secret_acl, None, ROUTER, OWNERS)
check('600 + mask::--- : a routernek nincs bejegyzese', not ents(new, U))
check('600 + mask::--- : a maszk --- marad', ents(new, M) == [(M, 0, 0)])
check('600 + mask::--- : a masik agens nem olvas', eff_for(new, gid, other_agent) == 0)

plain = None   # no ACL today, mode 0640
uid, gid, flags, new, newd = acl.transform(
    TREE + '/key.env', St(stat.S_IFREG | 0o640, 1000), plain, None, ROUTER, OWNERS)
check('640 ACL nelkul: a csoport olvas, nem ir', eff_for(new, gid, other_agent) == 4)

open_private = [(UO, 0, 6), (GO, 0, 7), (G, FLEET, 7), (M, 0, 6), (O, 0, 0)]
uid, gid, flags, new, newd = acl.transform(
    TREE + '/.claude-config/.claude.json', St(stat.S_IFREG | 0o660, 1000), open_private, None, ROUTER, OWNERS)
check('.claude.json 660 fleet: a masik agens nem olvas', eff_for(new, gid, other_agent) == 0)
check('.claude.json 660 fleet: a router sem kap bejegyzest', not ents(new, U))
check('.claude.json 660 fleet: a maszk ---', ents(new, M) == [(M, 0, 0)])
uid, gid, flags, new, newd = acl.transform(
    TREE + '/.claude-config/.credentials.json', St(stat.S_IFREG | 0o640, 1004), None, None, ROUTER, OWNERS)
check('.credentials.json 640 ACL nelkul: csoport 0', ents(new, GO) == [(GO, 0, 0)])

own_cfg = [(UO, 0, 6), (GO, 0, 6), (O, 0, 0)]
uid, gid, flags, new, newd = acl.transform(
    TREE + '/.claude-config/.claude.json', St(stat.S_IFREG | 0o660, 1000, gid=1102), None, None, ROUTER, OWNERS)
murena_cfg = who(1004, {FLEET, 1102})
check('.claude.json a sajat -cfg csoporttal: a csoport rw marad', ents(new, GO) == [(GO, 0, 6)])
check('.claude.json a sajat -cfg csoporttal: az agens olvas', eff_for(new, gid, murena_cfg) == 6)
check('.claude.json a sajat -cfg csoporttal: a masik agens nem', eff_for(new, gid, other_agent) == 0)

print('2. uj default ACL sehol')
uid, gid, flags, new, newd = acl.transform(
    '/home/agent-murena/.npm', St(stat.S_IFDIR | 0o775, 1004), None, None, ROUTER, OWNERS)
check('home konyvtar: default nem keletkezik', newd is None)
check('home konyvtar: a csoport irasa elveszik', ents(new, GO) == [(GO, 0, 5)])
uid, gid, flags, new, newd = acl.transform(
    TREE + '/marveen-upstream-test', St(stat.S_IFDIR | 0o2775, 1004), None, None, ROUTER, OWNERS)
check('default nelkuli konyvtar a faban: default nem keletkezik', newd is None)
dfl = [(UO, 0, 7), (GO, 0, 7), (G, FLEET, 7), (M, 0, 7), (O, 0, 5)]
uid, gid, flags, new, newd = acl.transform(
    TREE + '/skills', St(stat.S_IFDIR | 0o2775, 1004), fleet_acl[:2] + [(G, FLEET, 7), (M, 0, 7), (O, 0, 5)],
    dfl, ROUTER, OWNERS)
check('meglevo default: a fleet irasa elveszik', (G, FLEET, 5) in newd)
check('meglevo default: a router nevesitett rwx-et kap', (U, 1000, 7) in newd)
check('meglevo default: a setgid megmarad', flags & stat.S_ISGID == stat.S_ISGID)

print('3. idegen tulajdonos es hardlink')
acl.HARDLINK_HELD.clear()
uid, *_ = acl.transform(TREE + '/skills/x/SKILL.md', St(stat.S_IFREG | 0o664, 1003), fleet_acl, None, ROUTER, OWNERS)
check('idegen agens fajlja a gazdahoz kerul', uid == 1004)
uid, gid, flags, new, newd = acl.transform(
    TREE + '/linked', St(stat.S_IFREG | 0o664, 1003, nlink=2), fleet_acl, None, ROUTER, OWNERS)
check('tobbszorosen linkelt idegen fajl: nincs chown', uid == 1003)
check('tobbszorosen linkelt idegen fajl: nincs gazda-bejegyzes', (U, 1004, 6) not in new)
check('tobbszorosen linkelt idegen fajl: listazva', acl.HARDLINK_HELD == [TREE + '/linked'])

print('4. session-env gyoker')
uid, gid, flags, new, newd = acl.transform(
    acl.SESSION_ENV, St(stat.S_IFDIR | 0o775, 1000), None, None, ROUTER, OWNERS)
check('sticky bit', flags & stat.S_ISVTX == stat.S_ISVTX)
check('a csoport tovabbra is letrehozhat', ents(new, GO) == [(GO, 0, 7)])
check('default nem keletkezik', newd is None)

print('5. az ellenorzo POSIX.1e szamitasa')
P = chk.Principal.__new__(chk.Principal)
P.uid, P.gids = 1003, {FLEET}
A = chk.ACL_USER_OBJ, chk.ACL_USER, chk.ACL_GROUP_OBJ, chk.ACL_GROUP, chk.ACL_MASK, chk.ACL_OTHER
fs = chk.FakeStat(stat.S_IFREG | 0o664, 1004, FLEET)
ro = [(A[0], 6, 0), (A[2], 5, 0), (A[3], 5, FLEET), (A[4], 7, 0), (A[5], 4, 0)]
rw = [(A[0], 6, 0), (A[2], 7, 0), (A[3], 7, FLEET), (A[4], 6, 0), (A[5], 4, 0)]
check('csoport r-x: nem ir', not chk.allowed(fs, ro, P, chk.W))
check('csoport rwx, maszk rw: ir', chk.allowed(fs, rw, P, chk.W))
masked = [(A[0], 6, 0), (A[1], 6, 1003), (A[2], 4, 0), (A[4], 4, 0), (A[5], 0, 0)]
check('nevesitett rw, maszk r: nem ir', not chk.allowed(fs, masked, P, chk.W))
check('nevesitett rw, maszk r: olvas', chk.allowed(fs, masked, P, chk.R))
owner = chk.FakeStat(stat.S_IFREG | 0o600, 1003, FLEET)
check('tulajdonos: a user:: dont, nem a maszk', chk.allowed(owner, None, P, chk.W))
nogroup = chk.FakeStat(stat.S_IFREG | 0o604, 1004, 1015)
check('csoport-egyezes nelkul az other dont', chk.allowed(nogroup, None, P, chk.R)
      and not chk.allowed(nogroup, None, P, chk.W))

print('6. --zart-konfig: a webolvaso sajat konfigja a routere, az agens csak olvas (B53, b53-b45-webolvaso-szukites)')
BTREE = acl.ROOT + '/agents/barracuda'
LOCK = frozenset({'barracuda'})
barra = OWNERS['agent-barracuda']
# the live shape (measured 2026-12-06): settings.json marveen:fleet, the agent's NAMED rwx entry, mask rw-
live_settings = [(UO, 0, 6), (U, 1000, 7), (U, 1003, 7), (GO, 0, 5), (G, FLEET, 5), (M, 0, 6), (O, 0, 4)]
for rel in ('.claude/settings.json', '.claude/settings.local.json', '.mcp.json'):
    uid, gid, flags, new, newd = acl.transform(BTREE + '/' + rel, St(stat.S_IFREG | 0o664, 1000), live_settings, None, ROUTER, OWNERS, LOCK)
    check(f'{rel}: a tulajdonos a router', uid == 1000)
    check(f'{rel}: az agens olvas, nem ir', eff_for(new, gid, barra) == 4)
    check(f'{rel}: a router ir (tulajdonoskent)', ents(new, UO) == [(UO, 0, 6)])
    check(f'{rel}: a masik agens (murena) nem ir', not eff_for(new, gid, OWNERS['agent-murena']) & 2)
# the .claude directory: today agent-barracuda owns it (rwx); without its write no rename replaces a file in it
live_dir = [(UO, 0, 7), (U, 1000, 7), (GO, 0, 5), (G, FLEET, 5), (M, 0, 7), (O, 0, 5)]
uid, gid, flags, new, newd = acl.transform(BTREE + '/.claude', St(stat.S_IFDIR | 0o2775, 1003), live_dir, None, ROUTER, OWNERS, LOCK)
check('.claude: a tulajdonos a router', uid == 1000)
check('.claude: az agens belep es olvas, nem ir (nincs atnevezes benne)', eff_for(new, gid, barra) == 5)
check('.claude: a setgid megmarad', flags & stat.S_ISGID)
# the USER settings (CLAUDE_CONFIG_DIR, barracuda #485 review): the measured live ACL, from the dir's default ACL
uid, gid, flags, new, newd = acl.transform(BTREE + '/.claude-config/settings.json', St(stat.S_IFREG | 0o664, 1000), live_settings, None, ROUTER, OWNERS, LOCK)
check('.claude-config/settings.json: a tulajdonos a router', uid == 1000)
check('.claude-config/settings.json: az agens olvas, nem ir', eff_for(new, gid, barra) == 4)
m = next(p for t, _, p in new if t == M)
check('.claude-config/settings.json: a maszk (a csoport-bitek) nem ad irast, igy az ujrairas regi modja sem', not m & 2)
# the dashboard's rewrite (writeJsonAtomic: new inode, the old mode): the default ACL hands the agent a named rwx again,
# the mode's group bits cap it (POSIX.1e: the new file's mask = default mask AND the mode's group bits)
live_dfl = [(UO, 0, 7), (U, 1000, 7), (U, 1003, 7), (GO, 0, 5), (G, FLEET, 5), (M, 0, 7), (O, 0, 5)]
rewritten = [(t, i, (p & m) if t == M else p) for t, i, p in live_dfl if t != UO] + [(UO, 0, 6)]
check('... az ujrairt fajlon is: az orokolt nevre szolo rwx-et a regi mod maszkja olvasasra vagja', not eff_for(rewritten, gid, barra) & 2)
# .claude-config: the router owns it, sticky, the agent keeps rwx (Claude Code rewrites its own .claude.json there)
live_cfg = [(UO, 0, 7), (U, 1000, 7), (GO, 0, 5), (G, FLEET, 5), (M, 0, 7), (O, 0, 5)]
uid, gid, flags, new, newd = acl.transform(BTREE + '/.claude-config', St(stat.S_IFDIR | 0o2775, 1003), live_cfg, live_dfl, ROUTER, OWNERS, LOCK)
check('.claude-config: a tulajdonos a router', uid == 1000)
check('.claude-config: sticky (a routere csereje, torlese nem megy) es a setgid marad', flags & stat.S_ISVTX and flags & stat.S_ISGID)
check('.claude-config: az agens ir benne (a sajat .claude.json-ja)', eff_for(new, gid, barra) == 7)
check('.claude-config: a masik agens (murena) nem ir benne', not eff_for(new, gid, OWNERS['agent-murena']) & 2)
check('a .claude-config/.claude.json nem zarul (a Claude Code futas kozben irja)', acl.locked_rel(BTREE + '/.claude-config/.claude.json', LOCK) is None)
check('a .claude-config/plugins nem zarul', acl.locked_rel(BTREE + '/.claude-config/plugins', LOCK) is None)
# B53 part 2: .claude/agents (the quarantine-reader definition) and the agent's own skills tree
live_def = [(UO, 0, 6), (U, 1000, 7), (U, 1003, 7), (GO, 0, 5), (G, FLEET, 5), (M, 0, 7), (O, 0, 4)]
for rel in ('.claude/agents/quarantine-reader.md', 'skills/sajat/SKILL.md'):
    uid, gid, flags, new, newd = acl.transform(BTREE + '/' + rel, St(stat.S_IFREG | 0o664, 1000), live_def, None, ROUTER, OWNERS, LOCK)
    check(f'{rel}: a router tulajdona, az agens olvas, nem ir', uid == 1000 and eff_for(new, gid, barra) == 4)
for rel in ('.claude/agents', 'skills', 'skills/sajat'):
    uid, gid, flags, new, newd = acl.transform(BTREE + '/' + rel, St(stat.S_IFDIR | 0o2775, 1003), live_dir, live_dfl, ROUTER, OWNERS, LOCK)
    check(f'{rel}: a router tulajdona, az agens belep, nem ir', uid == 1000 and eff_for(new, gid, barra) == 5)
    check(f'{rel}: a default ACL sem ad irast az agensnek (a kesobb irt fajl sem lesz az ove)', newd is not None and not eff_for(newd, gid, barra) & 2)
check('a .claude/agents-szel csak kezdodo, de mas nevu mappa nem zarul', acl.locked_rel(BTREE + '/.claude/agents-regi', LOCK) is None
      and acl.locked_rel(BTREE + '/skills-masik/x', LOCK) is None)
# and the .claude dir of #485: its default ACL loses the agent's write now too
uid, gid, flags, new, newd = acl.transform(BTREE + '/.claude', St(stat.S_IFDIR | 0o2775, 1003), live_dir, live_dfl, ROUTER, OWNERS, LOCK)
check('.claude: a default ACL sem ad irast az agensnek', not eff_for(newd, gid, barra) & 2)
# what is NOT locked stays as before: another file in the tree, and the same file of an agent not named
uid, gid, flags, new, newd = acl.transform(BTREE + '/CLAUDE.md', St(stat.S_IFREG | 0o664, 1003), live_settings, None, ROUTER, OWNERS, LOCK)
check('a fa tobbi fajlja nem zarul: az agens ir', eff_for(new, gid, barra) & 2 and uid == 1003)
uid, gid, flags, new, newd = acl.transform(TREE + '/.claude/settings.json', St(stat.S_IFREG | 0o664, 1000), [(UO, 0, 6), (U, 1000, 7), (U, 1004, 7), (GO, 0, 5), (G, FLEET, 5), (M, 0, 6), (O, 0, 4)], None, ROUTER, OWNERS, LOCK)
check('egy nem megnevezett agens (murena) sajat settings.json-ja nem zarul', eff_for(new, gid, OWNERS['agent-murena']) & 2)
check('a .claude/skills alatti fajl nem zarul', acl.locked_rel(BTREE + '/.claude/skills/x/SKILL.md', LOCK) is None)
check('kapcsolo nelkul semmi nem zarul', acl.locked_rel(BTREE + '/.mcp.json', frozenset()) is None)
# a file root (--gyoker <file>): the walk yields it, and it is not a blind spot
import tempfile
with tempfile.NamedTemporaryFile() as tf:
    blind = []
    got = list(acl.walk(tf.name, blind))
    check('fajl-gyoker: maga a fajl, vakfolt nelkul', got == [tf.name] and blind == [])

print()
if failed:
    print(f'FAILED: {len(failed)}')
    sys.exit(1)
print('all pass')
