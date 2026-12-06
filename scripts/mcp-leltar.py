#!/usr/bin/env python3
"""B53 part 2 (task b53-2-webolvaso-konfig-nevek; acrobot 67833): which MCP servers can start in each agent's session today,
read-only, for the managed allowedMcpServers list. Run as root (the agents' .claude.json files are 0600).

  python3 -B mcp-leltar.py [--gyoker /home/marveen/marveen] [--router-config /home/marveen/.claude.json]

One line per server:  <agent> <source> <name> <type> <what>
  source  user (.claude.json top level), project:<dir> (.claude.json projects), mcpjson (<agent>/.mcp.json),
          plugin:<plugin> (an installed plugin's own servers)
  what    stdio: the command's basename; http/sse: the URL's host. NEVER the arguments, the env or the headers: they can
          carry tokens. A plugin line also says where its code is loaded from and who owns that place, because the
          agent's own installed_plugins.json names it (an agent-owned installPath is code the agent chose).
Plus, per agent, the switches that decide which .mcp.json servers start (enableAllProjectMcpServers, enabledMcpjsonServers).

  python3 -B mcp-leltar.py --ellenoriz <managed-settings.json>
    the guard before the allowlist is written: every server found must be covered by the file's allowedMcpServers
    (a stdio server by its EXACT command array, unexpanded, as the config holds it; a remote one by its URL) or be named by
    its deniedMcpServers. An uncovered one is printed (basename or host only) and the exit is 3: writing that allowlist
    would cut it off at its agent's next start (acrobot's channel plugins included: the file holds for the whole container).

Never follows a symlink out of a tree: every file is opened with O_NOFOLLOW on its last component, and a file that is not a
regular file is reported, not read. Exit 0, or 1 when a file could not be read (the line says which; the rest still prints).
"""
import argparse
import json
import os
import pwd
import stat
import sys
from urllib.parse import urlsplit

failed = []


def read_json(path):
    """The JSON of a regular file, opened without following a final symlink; None when absent; reported when odd."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    except OSError as e:
        failed.append(path)
        print(f'HIBA {path}: {e.strerror}')
        return None
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            failed.append(path)
            print(f'HIBA {path}: nem szabalyos fajl')
            return None
        with os.fdopen(os.dup(fd), 'rb') as fh:
            return json.loads(fh.read())
    except ValueError as e:
        failed.append(path)
        print(f'HIBA {path}: nem JSON ({e.__class__.__name__})')
        return None
    finally:
        os.close(fd)


def what(cfg):
    if not isinstance(cfg, dict):
        return '?', '?'
    kind = cfg.get('type') or ('stdio' if 'command' in cfg else 'http' if 'url' in cfg else '?')
    if kind == 'stdio':
        cmd = str(cfg.get('command') or '?')
        return kind, os.path.basename(cmd.split()[0]) if cmd.strip() else '?'
    return kind, urlsplit(str(cfg.get('url') or '')).hostname or '?'


FOUND = []  # (line, name, cfg): the entries as Claude Code will match them, for --ellenoriz only (never printed whole)


def plugin_expanded(cfg, root):
    """A plugin's server as Claude Code checks it: ${CLAUDE_PLUGIN_ROOT} is replaced by the plugin's path in the command
    and in every argument when the plugin loads (2.1.301, the plugin MCP loader), BEFORE the policy check."""
    if not isinstance(cfg, dict) or not root:
        return cfg
    sub = lambda v: v.replace('${CLAUDE_PLUGIN_ROOT}', root) if isinstance(v, str) else v
    out = dict(cfg)
    if 'command' in out:
        out['command'] = sub(out['command'])
    if isinstance(out.get('args'), list):
        out['args'] = [sub(x) for x in out['args']]
    return out


def servers(agent, source, block, out, checked=True, root=None):
    """`checked`: the server can start (a plugin only when it is enabled), so the guard must find it covered."""
    if isinstance(block, dict):
        for name, cfg in sorted(block.items()):
            kind, w = what(cfg)
            line = f'{agent} {source} {name} {kind} {w}' + ('' if checked else ' (kikapcsolt plugin, nem indul)')
            out.append(line)
            if checked:
                FOUND.append((line, name, plugin_expanded(cfg, root)))


def covered(name, cfg, policy):
    """True when the managed policy names this server: denied by name or URL, or allowed by exact command array or URL."""
    url = cfg.get('url') if isinstance(cfg, dict) else None
    cmd = [cfg.get('command')] + list(cfg.get('args') or []) if isinstance(cfg, dict) and cfg.get('command') else None
    for e in policy.get('deniedMcpServers') or []:
        if e.get('serverName') == name or (url and e.get('serverUrl') == url.split('?')[0]) or (url and e.get('serverUrl') == url):
            return True
    for e in policy.get('allowedMcpServers') or []:
        allowed = e.get('serverCommand')
        # Claude Code expands an entry's ${...} from the session's env, which holds no CLAUDE_PLUGIN_ROOT (and the guard
        # does not know the rest): an entry with a variable is never counted as a match (2.1.301, the policy check)
        if cmd is not None and isinstance(allowed, list) and not any('${' in str(x) for x in allowed) and allowed == cmd:
            return True
        if url and e.get('serverUrl') in (url, url.split('?')[0]):
            return True
    return False


def owner(path):
    try:
        return pwd.getpwuid(os.lstat(path).st_uid).pw_name
    except (OSError, KeyError):
        return '?'


def agent_lines(agent, home_cfg, project_mcp, plugins_json, settings_files):
    out = []
    doc = read_json(home_cfg) or {}
    servers(agent, 'user', doc.get('mcpServers'), out)
    for proj, entry in sorted((doc.get('projects') or {}).items()):
        if isinstance(entry, dict):
            servers(agent, f'project:{proj}', entry.get('mcpServers'), out)
            for key in ('enableAllProjectMcpServers', 'enabledMcpjsonServers'):
                if entry.get(key):
                    out.append(f'{agent} kapcsolo project:{proj} {key}={json.dumps(entry[key])}')
    servers(agent, 'mcpjson', (read_json(project_mcp) or {}).get('mcpServers'), out)
    enabled = {}  # plugin -> on/off by its full id; a later settings file (project over user, local over project) wins
    for sf in settings_files:
        s = read_json(sf) or {}
        for key in ('enableAllProjectMcpServers', 'enabledMcpjsonServers', 'enabledPlugins'):
            if key in s:
                out.append(f'{agent} kapcsolo {sf} {key}={json.dumps(s[key], sort_keys=True)}')
        if isinstance(s.get('enabledPlugins'), dict):
            enabled.update({k: bool(v) for k, v in s['enabledPlugins'].items()})
    inst = (read_json(plugins_json) or {}).get('plugins') or {}
    for plugin, entries in sorted(inst.items()):
        for e in entries if isinstance(entries, list) else []:
            path = str(e.get('installPath') or '')
            out.append(f'{agent} plugin:{plugin} helye {path or "?"} tulajdonos {owner(path) if path else "?"}')
            for f in ('.mcp.json', os.path.join('.claude-plugin', 'plugin.json')):
                d = read_json(os.path.join(path, f)) if path else None
                if not isinstance(d, dict):
                    continue
                block = d.get('mcpServers', d if f == '.mcp.json' else None)
                if isinstance(block, str):  # plugin.json may name a file instead of listing servers
                    block = (read_json(os.path.join(path, block)) or {})
                    block = block.get('mcpServers', block)
                # skipped only when its FULL id is explicitly off: the main agent's worker config runs discord while its
                # settings name no such key (measured 2026-12-06), so an unknown plugin is checked, never assumed off
                servers(agent, f'plugin:{plugin}', block, out, checked=enabled.get(plugin, True), root=path)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--gyoker', default='/home/marveen/marveen')
    ap.add_argument('--router-config', default='/home/marveen/.claude.json')
    ap.add_argument('--ellenoriz', metavar='MANAGED_SETTINGS')
    ap.add_argument('--worker-config', default='/home/marveen/.acrobot-worker/.claude-config',
                    help="the main agent's second Claude Code config directory (its channel worker), when it exists")
    ap.add_argument('--csak', action='append', default=[], metavar='NEV',
                    help='only these (acrobot, acrobot-worker, an agent name): the router can then check its own without root')
    a = ap.parse_args(argv)
    want = (lambda n: n in a.csak) if a.csak else (lambda n: True)
    FOUND.clear()
    failed.clear()
    lines = []
    router_dir = os.path.dirname(a.router_config)
    if want('acrobot'):
        lines += agent_lines('acrobot', a.router_config, os.path.join(a.gyoker, '.mcp.json'),
                         os.path.join(router_dir, '.claude', 'plugins', 'installed_plugins.json'),
                             [os.path.join(router_dir, '.claude', 'settings.json'), os.path.join(a.gyoker, '.claude', 'settings.json'),
                              os.path.join(a.gyoker, '.claude', 'settings.local.json')])
    w = a.worker_config
    if want('acrobot-worker') and os.path.isdir(w):
        lines += agent_lines('acrobot-worker', os.path.join(w, '.claude.json'), os.path.join(os.path.dirname(w), '.mcp.json'),
                             os.path.join(w, 'plugins', 'installed_plugins.json'),
                             # user, then the worker's own project level (its working directory is the config's parent):
                             # a higher level that turns a plugin on must not be missed (barracuda, #492 review)
                             [os.path.join(w, 'settings.json'), os.path.join(os.path.dirname(w), '.claude', 'settings.json'),
                              os.path.join(os.path.dirname(w), '.claude', 'settings.local.json')])
    agents = os.path.join(a.gyoker, 'agents')
    for name in sorted(os.listdir(agents)):
        d = os.path.join(agents, name)
        if os.path.islink(d) or not os.path.isdir(os.path.join(d, '.claude-config')) or not want(name):
            continue
        cfg = os.path.join(d, '.claude-config')
        lines += agent_lines(name, os.path.join(cfg, '.claude.json'), os.path.join(d, '.mcp.json'),
                             os.path.join(cfg, 'plugins', 'installed_plugins.json'),
                             [os.path.join(cfg, 'settings.json'), os.path.join(d, '.claude', 'settings.json'),
                              os.path.join(d, '.claude', 'settings.local.json')])
    if a.ellenoriz:
        policy = read_json(a.ellenoriz) or {}
        bad = [line for line, name, cfg in FOUND if not covered(name, cfg, policy)]
        for line in bad:
            print(f'NEM FEDETT {line}')
        if failed:
            print('A leltar hianyos (HIBA sorok): az engedelylista nem irhato')
            return 1
        print(f'fedett: {len(FOUND) - len(bad)}, nem fedett: {len(bad)}')
        return 3 if bad else 0
    for line in lines:
        print(line)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
