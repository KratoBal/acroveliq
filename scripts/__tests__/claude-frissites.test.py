#!/usr/bin/env python3
"""Guard for scripts/claude-frissites.sh and the main agent's DISABLE_AUTOUPDATER in scripts/channels.sh (B53, acrobot 67922).

What this pins: the order (CLI, marketplace, each plugin, then the allowlist guard); `claude update` runs WITHOUT
DISABLE_AUTOUPDATER in its env; `plugin update` never gets -y (a changed install command needs a person); exit 0 and
"Ujraindulhatsz" only on the guard's 0; exit 3 with the plugins' paths on the guard's 3; exit 1 and no guard call when an
update fails; exit 1 on an incomplete inventory; and channels.sh exports DISABLE_AUTOUPDATER on every host, not only on
AVX-less ones. Run: python3 -B <thisfile>
"""
import os
import re
import stat
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, '..', 'claude-frissites.sh')
CHANNELS = os.path.join(HERE, '..', 'channels.sh')
failed = []


def check(name, ok, got=None):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else f' -- got {got!r}'}")
    if not ok:
        failed.append(name)


def world(leltar_rc=0, fail_on=None, bump=''):
    root = tempfile.mkdtemp(dir='/tmp')
    log = os.path.join(root, 'calls.log')
    os.makedirs(os.path.join(root, 'scripts'))
    fake = os.path.join(root, 'claude')
    with open(fake, 'w') as fh:
        fh.write(f'''#!/bin/bash
if [ "$1" = "--version" ]; then [ -f "{root}/frissult" ] && echo "2.1.400 (Claude Code)" || echo "2.1.301 (Claude Code)"; exit 0; fi
echo "claude $* AUTOUPDATER=${{DISABLE_AUTOUPDATER:-nincs}}" >> "{log}"
[ "$1" = "update" ] && [ -n "{bump}" ] && touch "{root}/frissult"
[ "$*" = "{fail_on or '-'}" ] && exit 1
exit 0
''')
    os.chmod(fake, 0o755)
    with open(os.path.join(root, 'scripts', 'mcp-leltar.py'), 'w') as fh:
        fh.write(f'''import sys
with open("{log}", "a") as f:
    f.write("leltar " + " ".join(sys.argv[1:]) + "\\n")
if "--ellenoriz" in sys.argv:
    sys.exit({leltar_rc})
print("acrobot plugin:discord@claude-plugins-official helye /uj/ut/discord/0.0.7 tulajdonos marveen")
print("acrobot user slack sse mcp.slack.com")
''')
    return root, fake, log


def run(root, fake, env_extra=None):
    env = dict(os.environ, FLEET_ROOT=root, CLAUDE_BIN=fake, MANAGED_SETTINGS=os.path.join(root, 'managed.json'), DISABLE_AUTOUPDATER='1')
    env.update(env_extra or {})
    r = subprocess.run(['bash', SCRIPT], env=env, capture_output=True, text=True, timeout=30)
    return r.returncode, r.stdout + r.stderr


def calls(log):
    return open(log).read().splitlines() if os.path.exists(log) else []


print('claude-frissites')
root, fake, log = world(0)
code, out = run(root, fake)
c = calls(log)
check('the order: update, marketplace, each plugin, then the guard', [x.split(' AUTOUPDATER')[0] for x in c] == [
    'claude update', 'claude plugin marketplace update claude-plugins-official',
    'claude plugin update discord@claude-plugins-official', 'claude plugin update telegram@claude-plugins-official',
    'leltar --csak acrobot --csak acrobot-worker --ellenoriz ' + os.path.join(root, 'managed.json')], c)
check('claude update runs WITHOUT DISABLE_AUTOUPDATER (the caller has it set)', c[0].endswith('AUTOUPDATER=nincs'), c[0])
check('plugin update never gets -y', not any(' -y' in x or '--yes' in x for x in c), c)
check('guard 0 -> exit 0, ujraindulhatsz', code == 0 and 'Ujraindulhatsz' in out, out)

root, fake, log = world(3)
code, out = run(root, fake)
check('guard 3 -> exit 3, the plugin paths printed, restart only after the allowlist', code == 3 and '/uj/ut/discord/0.0.7' in out
      and 'UTANA az ujrainditas' in out and 'Ujraindulhatsz' not in out, out)
check('... the non-plugin inventory lines are not dumped', 'mcp.slack.com' not in out, out)

root, fake, log = world(0, fail_on='plugin update discord@claude-plugins-official')
code, out = run(root, fake)
check('a failed plugin update -> exit 1, no ujraindulhatsz; the guard still runs and the restart waits for its 0',
      code == 1 and any(x.startswith('leltar') and '--ellenoriz' in x for x in calls(log)) and 'Ujraindulhatsz' not in out
      and 'NE indulj ujra, amig az MCP-or 0-t nem ad (most: 0)' in out, out)

root, fake, log = world(0, bump='1')
code, out = run(root, fake)
check('a new, unmeasured CLI version: both versions printed, and the guard-model warning', 'CLI: 2.1.301 (Claude Code) -> 2.1.400 (Claude Code)' in out
      and '2.1.400 verzioja nincs a mert verziok kozott' in out and code == 0, out)
root, fake, log = world(0)
code, out = run(root, fake)
check('a measured version, unchanged: no warning', 'CLI: 2.1.301 (Claude Code) -> 2.1.301 (Claude Code)' in out and 'nincs a mert verziok kozott' not in out, out)
code, out = run(root, fake, {'MERT_VERZIOK': '2.1.337'})
check('an UNCHANGED but unmeasured version still warns (an earlier jump must not go silent)', 'CLI: 2.1.301 (Claude Code) -> 2.1.301 (Claude Code)' in out
      and '2.1.301 verzioja nincs a mert verziok kozott' in out, out)

root, fake, log = world(1)
code, out = run(root, fake)
check('an incomplete inventory (guard 1) -> exit 1, never a restart', code == 1 and 'Ujraindulhatsz' not in out, out)

src = open(CHANNELS).read()
check('channels.sh: DISABLE_AUTOUPDATER exported on every host (top level, not under an AVX test)',
      re.search(r'^export DISABLE_AUTOUPDATER=1$', src, re.M) is not None and not re.search(r'avx[^\n]*\n\s+export DISABLE_AUTOUPDATER', src), None)

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
