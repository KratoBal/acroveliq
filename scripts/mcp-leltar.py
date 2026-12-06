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


FOUND = []  # (line, name, cfg): the raw entries, for --ellenoriz only (never printed whole)


def servers(agent, source, block, out):
    if isinstance(block, dict):
        for name, cfg in sorted(block.items()):
            kind, w = what(cfg)
            line = f'{agent} {source} {name} {kind} {w}'
            out.append(line)
            FOUND.append((line, name, cfg))


def covered(name, cfg, policy):
    """True when the managed policy names this server: denied by name or URL, or allowed by exact command array or URL."""
    url = cfg.get('url') if isinstance(cfg, dict) else None
    cmd = [cfg.get('command')] + list(cfg.get('args') or []) if isinstance(cfg, dict) and cfg.get('command') else None
    for e in policy.get('deniedMcpServers') or []:
        if e.get('serverName') == name or (url and e.get('serverUrl') == url.split('?')[0]) or (url and e.get('serverUrl') == url):
            return True
    for e in policy.get('allowedMcpServers') or []:
        if cmd is not None and e.get('serverCommand') == cmd:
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
    for sf in settings_files:
        s = read_json(sf) or {}
        for key in ('enableAllProjectMcpServers', 'enabledMcpjsonServers', 'enabledPlugins'):
            if key in s:
                out.append(f'{agent} kapcsolo {sf} {key}={json.dumps(s[key], sort_keys=True)}')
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
                servers(agent, f'plugin:{plugin}', block, out)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--gyoker', default='/home/marveen/marveen')
    ap.add_argument('--router-config', default='/home/marveen/.claude.json')
    ap.add_argument('--ellenoriz', metavar='MANAGED_SETTINGS')
    a = ap.parse_args(argv)
    FOUND.clear()
    failed.clear()
    lines = []
    router_dir = os.path.dirname(a.router_config)
    lines += agent_lines('acrobot', a.router_config, os.path.join(a.gyoker, '.mcp.json'),
                         os.path.join(router_dir, '.claude', 'plugins', 'installed_plugins.json'),
                         [os.path.join(router_dir, '.claude', 'settings.json'), os.path.join(a.gyoker, '.claude', 'settings.json')])
    agents = os.path.join(a.gyoker, 'agents')
    for name in sorted(os.listdir(agents)):
        d = os.path.join(agents, name)
        if os.path.islink(d) or not os.path.isdir(os.path.join(d, '.claude-config')):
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
