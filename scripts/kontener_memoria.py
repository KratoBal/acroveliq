#!/usr/bin/env python3
"""How much memory is really free: the smaller of the host's and the container's own.

/proc/meminfo inside the fleet container is the HOST's. Measured 2026-12-23 23:39-23:48: the container stood still at
its 8 GB limit while the host had gigabytes free. The container's own limit is in its cgroup (v2).

Shared by scripts/memoria-or.py (the guard that stops idle agents) and scripts/futtat.py (the heavy-run ceiling and
watchdog), so both see the same number.
"""
from __future__ import annotations

import os


def read_kv(path: str, sep: str) -> dict[str, int]:
    """`Name: 123 kB` (/proc/meminfo) or `name 123` (/proc/vmstat, memory.stat); empty when unreadable."""
    out: dict[str, int] = {}
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                parts = line.split(sep, 1)
                if len(parts) == 2 and parts[1].split():
                    value = parts[1].split()[0]
                    if value.isdigit():
                        out[parts[0].strip()] = int(value)
    except OSError:
        pass
    return out


def container_available_kb(cgroup: str) -> int | None:
    """What the container can still take before its own limit, in kB; None without a cgroup v2 limit. File cache and
    reclaimable slab are given back under pressure, so they count as room; shared memory is in "file" but is not."""
    try:
        with open(os.path.join(cgroup, "memory.max"), encoding="utf-8") as fh:
            limit = fh.read().strip()
        with open(os.path.join(cgroup, "memory.current"), encoding="utf-8") as fh:
            current = int(fh.read())
        stat = read_kv(os.path.join(cgroup, "memory.stat"), " ")
    except (OSError, ValueError):
        return None
    if not limit.isdigit():
        return None  # "max": no limit
    reclaimable = stat.get("file", 0) - stat.get("shmem", 0) + stat.get("slab_reclaimable", 0)
    return max(0, int(limit) - current + reclaimable) // 1024


def available_kb(meminfo: str, cgroup: str) -> tuple[int | None, str]:
    """(free memory in kB, where the number came from); (None, "") when neither can be read."""
    host = read_kv(meminfo, ":").get("MemAvailable")
    container = container_available_kb(cgroup)
    if container is not None and (host is None or container < host):
        return container, "a kontener szabad memoriaja"
    return host, "MemAvailable" if host is not None else ""
