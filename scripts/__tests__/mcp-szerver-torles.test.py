#!/usr/bin/env python3
"""B53 #3 guard for scripts/mcp-szerver-torles.py (task b53-b45-webolvaso-szukites).

What this pins: the named server leaves the top-level mcpServers and every project's, the other servers and keys stay;
the file keeps its inode (so its owner, mode and ACL); a file without the server is not rewritten; a link in place of
the file, or of a directory on its path, is refused and its target is untouched. Run: python3 -B <thisfile>
"""
import importlib.util
import json
import os
import stat
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('torles', os.path.join(HERE, '..', 'mcp-szerver-torles.py'))
torles = importlib.util.module_from_spec(spec)
spec.loader.exec_module(torles)

failed = []


def check(name, ok, got=None):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else f' -- got {got!r}'}")
    if not ok:
        failed.append(name)


DOC = {
    'numStartups': 7,
    'mcpServers': {'slack': {'type': 'http', 'url': 'https://mcp.slack.com/mcp'}, 'github': {'command': 'gh-mcp'}},
    'projects': {
        '/a': {'mcpServers': {'slack': {'type': 'http'}}, 'allowedTools': []},
        '/b': {'mcpServers': {'other': {}}},
        '/c': {},
    },
}

print('mcp-szerver-torles')
with tempfile.TemporaryDirectory(dir='/tmp') as root:
    conf = os.path.join(root, 'cfg'); os.mkdir(conf)
    p = os.path.join(conf, '.claude.json')
    with open(p, 'w') as fh:
        json.dump(DOC, fh, indent=8)  # longer than the rewrite (indent 2): a missing truncate leaves a tail
    os.chmod(p, 0o600)
    ino = os.stat(p).st_ino
    n = torles.remove(p, 'slack')
    try:
        got = json.load(open(p))
    except ValueError as e:
        check('the rewritten file is valid JSON (no tail of the longer original)', False, str(e))
        got = {'numStartups': None, 'mcpServers': None, 'projects': {'/a': None, '/b': None, '/c': None}}
    check('two maps held it, both counted', n == 2, n)
    check('gone from the top level, github stays', got['mcpServers'] == {'github': {'command': 'gh-mcp'}}, got['mcpServers'])
    check('gone from project /a, its other keys stay', got['projects']['/a'] == {'mcpServers': {}, 'allowedTools': []}, got['projects']['/a'])
    check('project /b and /c untouched, other keys untouched',
          got['projects']['/b'] == {'mcpServers': {'other': {}}} and got['projects']['/c'] == {} and got['numStartups'] == 7)
    check('same inode and mode (owner and ACL go with the inode)', os.stat(p).st_ino == ino and stat.S_IMODE(os.stat(p).st_mode) == 0o600)
    check('valid JSON with no leftover tail', open(p).read().endswith('}\n'))

    before = open(p, 'rb').read()
    check('a second run finds nothing', torles.remove(p, 'slack') == 0)
    check('and leaves the file byte for byte', open(p, 'rb').read() == before)

    victim = os.path.join(root, 'aldozat.json')
    with open(victim, 'w') as fh:
        json.dump({'mcpServers': {'slack': {}}}, fh)
    vbefore = open(victim, 'rb').read()
    link = os.path.join(conf, 'link.json'); os.symlink(victim, link)
    try:
        torles.remove(link, 'slack')
        check('a link in place of the file is refused', False)
    except OSError:
        check('a link in place of the file is refused, the target untouched', open(victim, 'rb').read() == vbefore)
    ldir = os.path.join(root, 'cfg-link'); os.symlink(root, ldir)
    try:
        torles.remove(os.path.join(ldir, 'aldozat.json'), 'slack')
        check('a link as a directory on the path is refused', False)
    except OSError:
        check('a link as a directory on the path is refused, the target untouched', open(victim, 'rb').read() == vbefore)
    fifo = os.path.join(conf, 'fifo.json'); os.mkfifo(fifo)
    try:
        torles.remove(fifo, 'slack')
        check('a FIFO is refused (and does not hang)', False)
    except OSError:
        check('a FIFO is refused (and does not hang)', True)
    check('the CLI exits 1 on a refused file', torles.main(['slack', link]) == 1)

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
