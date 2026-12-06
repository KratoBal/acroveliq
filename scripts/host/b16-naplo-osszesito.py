#!/usr/bin/env python3
"""B16 (task b16-privat-halo-tuzfal; acrobot 67889): the 24-hour read-out of the LOG-only step, in a few lines.

The first step of the private-network firewall (agents/nautilus/atadas/b16-tuzfal-parancs-2026-12-06.md) only logs:
every NEW connection on the private interface that is not Tailscale or DHCP gets a kernel line `B16-IN ...` or
`B16-FWD ...` (at most 10 a minute). Before the DROP step the question is: did anything come, and was the logging
really on the whole time? This answers both, on one host, from

  stdin              `journalctl -k -o short-iso --since -26h --no-pager`
  $B16_SZAMLALO      `iptables -L B16-PRIV-IN -v -n -x; iptables -L B16-PRIV-FWD -v -n -x` (the chains' packet counters)

and prints the flows grouped (direction, source, destination, protocol/port, count), the busiest minute (the limit is
a sample: at 10 a minute a line could have been dropped), and one verdict:

  MEHET A DROP     the chains are hooked in, they saw traffic, the kernel logged nothing, and the host has been up
                   for the whole window (a reboot would have removed the chains, and a re-run starts a shorter one)
  NEZZUK MEG       new connections came (in the journal, or only in the kernel's LOG counter: lines lost), or the
                   chains saw nothing, or the host is up for less than the window: their owner must be named, or read again
  ERVENYTELEN      a chain is missing or not referenced (e.g. a reboot removed it): nothing was measured

Run as root on each host; it only reads. Exit 0 MEHET, 1 NEZZUK MEG, 2 ERVENYTELEN.
"""
import collections
import os
import re
import socket
import sys

LINE = re.compile(r'\b(B16-(?:IN|FWD)) ')
FIELD = re.compile(r'\b(SRC|DST|PROTO|DPT)=(\S+)')
CHAIN = re.compile(r'^Chain (B16-PRIV-(?:IN|FWD)) \((\d+) references?\)')
RULE = re.compile(r'^\s*(\d+)\s+\d+\s+(\S+)')
LIMIT_PER_MIN = 10
WINDOW_HOURS = 24


def chains(text):
    """{chain: (references, packets seen, packets logged)} from `iptables -L <chain> -v -n -x` output."""
    out, cur = {}, None
    for line in (text or '').splitlines():
        m = CHAIN.match(line)
        if m:
            cur = m.group(1)
            out[cur] = [int(m.group(2)), 0, 0]
            continue
        r = RULE.match(line)
        if cur and r:
            pkts, target = int(r.group(1)), r.group(2)
            out[cur][1] += pkts
            if target == 'LOG':
                out[cur][2] += pkts
    return {k: tuple(v) for k, v in out.items()}


def flows(lines):
    groups, per_minute, total = collections.Counter(), collections.Counter(), 0
    for line in lines:
        m = LINE.search(line)
        if not m:
            continue
        total += 1
        f = dict(FIELD.findall(line[m.end():]))
        port = f.get('DPT')
        groups[(m.group(1)[4:], f.get('SRC', '?'), f.get('DST', '?'), f.get('PROTO', '?') + (f'/{port}' if port else ''))] += 1
        per_minute[line[:16]] += 1  # short-iso: 2026-12-07T23:00:01+0100 -> the minute
    return total, groups, per_minute


def uptime_hours(path='/proc/uptime'):
    try:
        with open(path) as fh:
            return float(fh.read().split()[0]) / 3600
    except (OSError, ValueError, IndexError):
        return None


def main(stdin=sys.stdin, env=os.environ, out=sys.stdout, up=None):
    host = socket.gethostname()
    up = uptime_hours() if up is None else up
    total, groups, per_minute = flows(stdin)
    ch = chains(env.get('B16_SZAMLALO', ''))
    p = lambda s='': print(s, file=out)
    p(f'B16 naplo, {host}')
    missing = [c for c in ('B16-PRIV-IN', 'B16-PRIV-FWD') if c not in ch or ch[c][0] < 1]
    for c in ('B16-PRIV-IN', 'B16-PRIV-FWD'):
        if c in ch:
            refs, seen, logged = ch[c]
            p(f'  {c}: {refs} hivatkozas, {seen} csomag ment at rajta, ebbol {logged} naplozva')
        else:
            p(f'  {c}: NINCS (az iptables nem ismeri)')
    p(f'  uj kapcsolat a privat halon (naplo-sor): {total}')
    for (d, src, dst, what), n in groups.most_common(30):
        p(f'    {n:6d}  {d:3s}  {src} -> {dst}  {what}')
    if len(groups) > 30:
        p(f'    ... es meg {len(groups) - 30} kulonbozo')
    logged = sum(v[2] for v in ch.values())
    if logged and total < logged:
        p(f'  FIGYELEM: a kernel {logged} sort naplozott, a naplobol {total} jott vissza (a journald eldobhatott, vagy az ablak rovidebb)')
    if per_minute:
        minute, peak = per_minute.most_common(1)[0]
        tail = 'a korlat telitodott, sor maradhatott ki: egy rovidebb, szurt ablak kell' if peak >= LIMIT_PER_MIN else 'a korlat alatt'
        p(f'  legsurubb perc: {minute} ({peak} sor; {tail})')
    if up is not None:
        p(f'  a gep {up:.1f} oraja fut' + ('' if up >= WINDOW_HOURS else f' (kevesebb, mint {WINDOW_HOURS}: a naplo ablaka rovidebb)'))
    if missing:
        p(f'ITELET: ERVENYTELEN. Hianyzik vagy nincs bekotve: {", ".join(missing)} (ujrainditas utan a naplozo lepest ujra kell futtatni)')
        return 2
    if total == 0 and logged > 0:
        p(f'ITELET: NEZZUK MEG. A kernel {logged} uj kapcsolatot naplozott, de a naplobol egy sor sem jott vissza: rovidebb vagy friss ablakkal kell ujraolvasni.')
        return 1
    if up is None or up < WINDOW_HOURS:
        p(f'ITELET: NEZZUK MEG. A gep kevesebb, mint {WINDOW_HOURS} oraja fut (vagy nem merheto): a naplo nem fedi az egesz ablakot.')
        return 1
    if total == 0 and logged == 0 and sum(v[1] for v in ch.values()) > 0:
        p('ITELET: MEHET A DROP. A lancok bekotve, forgalmat lattak, a kernel semmit nem naplozott, es a gep az egesz ablakban futott.')
        return 0
    if total == 0:
        p('ITELET: NEZZUK MEG. A lancok bekotve, de egyetlen csomag sem ment at rajtuk: vagy tenyleg csend volt, vagy rossz interfeszen allnak.')
        return 1
    p('ITELET: NEZZUK MEG. Uj kapcsolat jott a privat halon: a fenti forgalom gazdajat meg kell nevezni a DROP elott.')
    return 1


if __name__ == '__main__':
    sys.exit(main())
