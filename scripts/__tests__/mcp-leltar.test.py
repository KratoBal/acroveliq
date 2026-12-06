#!/usr/bin/env python3
"""B53 part 2 guard for scripts/mcp-leltar.py (task b53-2-webolvaso-konfig-nevek).

What this pins: every place a server can come from is listed (user, project, .mcp.json, an installed plugin), with its type
and only the command's basename or the URL's host: never an argument, an env value or a header; the switches that start
.mcp.json servers are shown; a plugin line says where its code comes from and who owns it; a symlinked config file is an
error line, not read through; exit 1 then. Run: python3 -B <thisfile>
"""
import importlib.util
import io
import json
import os
import sys
import tempfile
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('leltar', os.path.join(HERE, '..', 'mcp-leltar.py'))
leltar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(leltar)

failed = []


def check(name, ok, got=None):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else f' -- got {got!r}'}")
    if not ok:
        failed.append(name)


def put(path, doc):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as fh:
        json.dump(doc, fh)


print('mcp-leltar')
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    g = os.path.join(root, 'marveen')
    router = os.path.join(root, 'home', '.claude.json')
    put(router, {'mcpServers': {'slack': {'type': 'sse', 'url': 'https://mcp.slack.com/mcp?token=TITOK1'}}})
    a = os.path.join(g, 'agents', 'proba')
    plug = os.path.join(root, 'plugcache', 'discord')
    put(os.path.join(plug, '.mcp.json'), {'mcpServers': {'discord': {'command': 'bun', 'args': ['run', 'TITOK2']}}})
    put(os.path.join(a, '.claude-config', '.claude.json'), {
        'mcpServers': {'kezi': {'command': '/usr/local/bin/sajat-szerver --kulcs TITOK3', 'env': {'K': 'TITOK4'}}},
        'projects': {'/x': {'mcpServers': {'proj': {'type': 'http', 'url': 'https://pelda.hu/mcp', 'headers': {'A': 'TITOK5'}}},
                            'enabledMcpjsonServers': ['github']}},
    })
    put(os.path.join(a, '.mcp.json'), {'mcpServers': {'github': {'command': 'vault-env-wrapper.sh', 'args': ['TITOK6']}}})
    put(os.path.join(a, '.claude-config', 'settings.json'), {'enabledPlugins': {'discord@x': False}})
    put(os.path.join(a, '.claude-config', 'plugins', 'installed_plugins.json'), {'plugins': {'discord@x': [{'installPath': plug}]}})
    b = os.path.join(g, 'agents', 'link')
    os.makedirs(os.path.join(b, '.claude-config'))
    os.symlink(router, os.path.join(b, '.claude-config', '.claude.json'))
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = leltar.main(['--gyoker', g, '--router-config', router, '--worker-config', os.path.join(root, 'nincs-worker')])
    out = buf.getvalue()
    lines = out.splitlines()
    check('the router user server: type and host only', 'acrobot user slack sse mcp.slack.com' in lines, out)
    check('a user stdio server: the basename of the command only', 'proba user kezi stdio sajat-szerver' in lines, out)
    check('a project server', 'proba project:/x proj http pelda.hu' in lines, out)
    check('the .mcp.json server', 'proba mcpjson github stdio vault-env-wrapper.sh' in lines, out)
    check('the project switch', any(l.startswith('proba kapcsolo project:/x enabledMcpjsonServers=') for l in lines), out)
    check('the settings switch (enabledPlugins)', any('enabledPlugins={"discord@x": false}' in l for l in lines), out)
    check('the plugin: where its code is and who owns it', any(l.startswith(f'proba plugin:discord@x helye {plug} tulajdonos ') for l in lines), out)
    check('the plugin server itself, marked as off (its full id is false in settings)', 'proba plugin:discord@x discord stdio bun (kikapcsolt plugin, nem indul)' in lines, out)
    check('no argument, env, header or URL query ever printed', 'TITOK' not in out, out)
    check('a symlinked .claude.json is an error line, not read through', any(l.startswith('HIBA ') and '/link/' in l for l in lines)
          and not any(l.startswith('link user') for l in lines), out)
    check('exit 1 when a file could not be read', code == 1, code)

# --ellenoriz: the guard before the allowlist is written
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    g = os.path.join(root, 'marveen')
    router = os.path.join(root, 'home', '.claude.json')
    put(router, {'mcpServers': {'slack': {'type': 'sse', 'url': 'https://mcp.slack.com/mcp'}}})
    a = os.path.join(g, 'agents', 'proba')
    put(os.path.join(a, '.mcp.json'), {'mcpServers': {'github': {'command': 'vault-env-wrapper.sh', 'args': ['npx', 'x']}}})
    put(os.path.join(a, '.claude-config', '.claude.json'), {})
    pol = os.path.join(root, 'managed.json')

    def guard(policy):
        put(pol, policy)
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = leltar.main(['--gyoker', g, '--router-config', router, '--worker-config', os.path.join(root, 'nincs-worker'), '--ellenoriz', pol])
        return code, buf.getvalue()
    deny_slack = {'deniedMcpServers': [{'serverUrl': 'https://mcp.slack.com/mcp'}]}
    ok = guard(dict(deny_slack, allowedMcpServers=[{'serverCommand': ['vault-env-wrapper.sh', 'npx', 'x']}]))
    check('--ellenoriz: every server allowed by exact command or denied -> 0', ok[0] == 0 and 'NEM FEDETT' not in ok[1], ok)
    other_args = guard(dict(deny_slack, allowedMcpServers=[{'serverCommand': ['vault-env-wrapper.sh', 'npx', 'MASIK']}]))
    check('--ellenoriz: another argument is not the same command -> 3, the line names it', other_args[0] == 3 and 'NEM FEDETT proba mcpjson github' in other_args[1], other_args)
    by_name = guard(dict(deny_slack, allowedMcpServers=[{'serverName': 'github'}]))
    check('--ellenoriz: an allow by NAME does not cover a stdio server (a name is not a control) -> 3', by_name[0] == 3, by_name)
    no_deny = guard({'allowedMcpServers': [{'serverCommand': ['vault-env-wrapper.sh', 'npx', 'x']}]})
    check('--ellenoriz: a remote server neither allowed nor denied -> 3', no_deny[0] == 3 and 'NEM FEDETT acrobot user slack' in no_deny[1], no_deny)
    os.symlink(router, os.path.join(g, 'agents', 'link'))  # a link as an agent dir is skipped, not read through
    os.makedirs(os.path.join(g, 'agents', 'rossz', '.claude-config'))
    os.symlink(router, os.path.join(g, 'agents', 'rossz', '.claude-config', '.claude.json'))
    blind = guard(dict(deny_slack, allowedMcpServers=[{'serverCommand': ['vault-env-wrapper.sh', 'npx', 'x']}]))
    check('--ellenoriz: an unreadable config makes the inventory incomplete -> 1, never 0', blind[0] == 1, blind)


# the plugin as Claude Code checks it (2.1.301): ${CLAUDE_PLUGIN_ROOT} is the plugin's path BEFORE the policy check, and an
# allow entry's ${...} is never expanded to it, so only the expanded path covers an enabled plugin
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    g = os.path.join(root, 'marveen')
    router = os.path.join(root, 'home', '.claude.json')
    put(router, {'mcpServers': {'routere': {'command': 'routerszerver'}}})
    a = os.path.join(g, 'agents', 'proba')
    plug = os.path.join(root, 'plugcache', 'telegram', '0.0.7')
    put(os.path.join(plug, '.mcp.json'), {'mcpServers': {'telegram': {'command': 'bun', 'args': ['run', '--cwd', '${CLAUDE_PLUGIN_ROOT}', 'start']}}})
    plug2 = os.path.join(root, 'plugcache', 'masik')
    put(os.path.join(plug2, '.mcp.json'), {'mcpServers': {'masik': {'command': 'bun', 'args': ['run', '--cwd', '${CLAUDE_PLUGIN_ROOT}', 'start']}}})
    put(os.path.join(a, '.claude-config', '.claude.json'), {})
    put(os.path.join(a, '.claude-config', 'settings.json'), {'enabledPlugins': {'telegram@x': True, 'ki@x': False}})
    put(os.path.join(a, '.claude-config', 'plugins', 'installed_plugins.json'),
        {'plugins': {'telegram@x': [{'installPath': plug}], 'ki@x': [{'installPath': plug2}], 'ismeretlen@x': [{'installPath': plug2}]}})
    pol = os.path.join(root, 'managed.json')

    def guard(policy, extra=()):
        put(pol, policy)
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = leltar.main(['--gyoker', g, '--router-config', router, '--worker-config', os.path.join(root, 'nincs'), '--ellenoriz', pol, *extra])
        return code, buf.getvalue()
    raw = {'allowedMcpServers': [{'serverCommand': ['bun', 'run', '--cwd', '${CLAUDE_PLUGIN_ROOT}', 'start']}]}
    r = guard(raw)
    check('an enabled plugin and a raw ${CLAUDE_PLUGIN_ROOT} entry -> NOT covered, 3 (the 2026-12-06 miss)', r[0] == 3 and 'NEM FEDETT proba plugin:telegram@x telegram' in r[1], r)
    exp = {'allowedMcpServers': [{'serverCommand': ['bun', 'run', '--cwd', plug, 'start']}, {'serverCommand': ['bun', 'run', '--cwd', plug2, 'start']}, {'serverCommand': ['routerszerver']}]}
    r = guard(exp)
    check('the expanded paths cover the enabled one and the one of unknown state -> 0', r[0] == 0, r)
    only_tel = {'allowedMcpServers': [{'serverCommand': ['bun', 'run', '--cwd', plug, 'start']}]}
    r = guard(only_tel)
    check('a plugin not named in enabledPlugins is checked (never assumed off): its uncovered server -> 3', r[0] == 3 and 'plugin:ismeretlen@x' in r[1], r)
    check('... and the explicitly disabled one is not checked', 'plugin:ki@x' not in r[1], r)
    old_version = {'allowedMcpServers': [{'serverCommand': ['bun', 'run', '--cwd', plug.replace('0.0.7', '0.0.6'), 'start']}, {'serverCommand': ['bun', 'run', '--cwd', plug2, 'start']}]}
    r = guard(old_version)
    check('a version change (the path moved) is NOT covered -> 3: the guard says it', r[0] == 3 and 'telegram' in r[1], r)
    home_var = {'allowedMcpServers': [{'serverCommand': ['bun', 'run', '--cwd', '${HOME}/x', 'start']}, {'serverCommand': ['bun', 'run', '--cwd', plug2, 'start']}]}
    r = guard(home_var)
    check('an allow entry with any ${...} never counts as a match', r[0] == 3, r)
    put(os.path.join(a, '.mcp.json'), {'mcpServers': {'valtozos': {'command': 'x', 'args': ['${HOME}/srv']}}})
    same_raw = dict(exp, allowedMcpServers=exp['allowedMcpServers'] + [{'serverCommand': ['x', '${HOME}/srv']}])
    r = guard(same_raw)
    check('a server and an entry identical but with a variable: not counted (the guard cannot expand it as the session would)', r[0] == 3 and 'valtozos' in r[1], r)
    os.remove(os.path.join(a, '.mcp.json'))
    buf = io.StringIO()
    with redirect_stdout(buf):
        leltar.main(['--gyoker', g, '--router-config', router, '--worker-config', os.path.join(root, 'nincs'), '--csak', 'proba'])
    check('--csak proba leaves the router out', 'routere' not in buf.getvalue() and 'proba' in buf.getvalue(), buf.getvalue())
    r = guard(exp, ['--csak', 'acrobot'])
    check('--csak acrobot leaves the agents out (the router checks its own without root)', 'proba' not in r[1] and r[0] == 0, r)

# barracuda, #492 review: a plugin switched off at the user level but on at a project or local level still starts
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    g = os.path.join(root, 'marveen')
    router = os.path.join(root, 'home', '.claude.json')
    put(router, {})
    os.makedirs(os.path.join(g, 'agents'))
    w = os.path.join(root, 'worker', '.claude-config')
    plug = os.path.join(root, 'plugcache', 'discord')
    put(os.path.join(plug, '.mcp.json'), {'mcpServers': {'discord': {'command': 'bun', 'args': ['--cwd', '${CLAUDE_PLUGIN_ROOT}']}}})
    put(os.path.join(w, '.claude.json'), {})
    put(os.path.join(w, 'settings.json'), {'enabledPlugins': {'discord@x': False}})
    put(os.path.join(w, 'plugins', 'installed_plugins.json'), {'plugins': {'discord@x': [{'installPath': plug}]}})
    put(os.path.join(root, 'worker', '.claude', 'settings.local.json'), {'enabledPlugins': {'discord@x': True}})
    put(os.path.join(g, '.claude', 'settings.local.json'), {'enabledPlugins': {'masik@x': True}})
    pol = os.path.join(root, 'managed.json')
    put(pol, {'allowedMcpServers': []})
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = leltar.main(['--gyoker', g, '--router-config', router, '--worker-config', w, '--ellenoriz', pol])
    check("the worker's project-level local settings turn the plugin back on: it is checked, NOT covered -> 3", code == 3 and 'acrobot-worker plugin:discord@x' in buf.getvalue(), buf.getvalue())
    buf = io.StringIO()
    with redirect_stdout(buf):
        leltar.main(['--gyoker', g, '--router-config', router, '--worker-config', w, '--csak', 'acrobot'])
    check("the main agent's project settings.local.json is read", 'settings.local.json enabledPlugins' in buf.getvalue(), buf.getvalue())

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
