#!/usr/bin/env python3
"""B53 #3 (task b53-b45-webolvaso-szukites; Balazs 2026-12-06 20:31:57 UTC, "webolvasok mehet"): take one MCP server out of
a Claude Code user config (.claude.json): the top-level mcpServers and every projects.<dir>.mcpServers.

  python3 -B mcp-szerver-torles.py <server name> <.claude.json> ...

Run as root on an agent's own file, so the path is never followed through a symlink (the agent owns the file and its
directory and could have swapped either for a link to /etc): every component is opened from / with O_NOFOLLOW, the file
must be a regular one, and it is read and rewritten through that one fd (same inode: owner, mode and ACL stay).
A file without the server is left byte for byte as it was. Exit 0 done, 1 an error (the run stops at that file).
"""
import json
import os
import stat
import sys


def open_nofollow(path):
    parts = [x for x in os.path.abspath(path).split('/') if x]
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for comp in parts[:-1]:
            nfd = os.open(comp, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nfd
        last = os.open(parts[-1], os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    finally:
        os.close(fd)
    if not stat.S_ISREG(os.fstat(last).st_mode):
        os.close(last)
        raise OSError(f'not a regular file: {path}')
    return last


def drop(doc, name):
    """How many mcpServers maps held `name` (each one loses it)."""
    n = 0
    maps = [doc.get('mcpServers')] + [p.get('mcpServers') for p in (doc.get('projects') or {}).values() if isinstance(p, dict)]
    for m in maps:
        if isinstance(m, dict) and name in m:
            del m[name]
            n += 1
    return n


def remove(path, name):
    fd = open_nofollow(path)
    try:
        with os.fdopen(os.dup(fd), 'rb') as fh:
            doc = json.loads(fh.read())
        n = drop(doc, name)
        if n:
            data = (json.dumps(doc, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
            os.lseek(fd, 0, os.SEEK_SET)
            os.ftruncate(fd, 0)
            view = memoryview(data)
            while view:
                view = view[os.write(fd, view):]
        return n
    finally:
        os.close(fd)


def main(argv):
    if len(argv) < 2:
        print('mcp-szerver-torles: <szerver> <.claude.json> ... kell', file=sys.stderr)
        return 1
    name, files = argv[0], argv[1:]
    for p in files:
        try:
            n = remove(p, name)
        except (OSError, ValueError) as e:
            print(f'mcp-szerver-torles: {p}: {e}', file=sys.stderr)
            return 1
        print(f'{p}: {name} torolve {n} helyrol')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
