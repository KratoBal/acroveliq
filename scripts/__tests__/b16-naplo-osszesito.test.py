#!/usr/bin/env python3
"""B16 guard for scripts/host/b16-naplo-osszesito.py (task b16-privat-halo-tuzfal).

What this pins: the three verdicts and their exit codes (MEHET 0 only when both chains are hooked in, saw traffic and
logged nothing; NEZZUK MEG 1 on any logged connection, or on chains that saw nothing at all; ERVENYTELEN 2 when a chain
is missing or unreferenced); the flows grouped by direction, source, destination and protocol/port; the busiest minute
flagged at the limit; the kernel's LOG count against the journal's lines. Run: python3 -B <thisfile>
"""
import importlib.util
import io
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('osszesito', os.path.join(HERE, '..', 'host', 'b16-naplo-osszesito.py'))
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)

failed = []


def check(name, ok, got=None):
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}{'' if ok else f' -- got {got!r}'}")
    if not ok:
        failed.append(name)


def counters(in_refs=1, fwd_refs=1, in_seen=500, in_log=0, fwd_seen=40, fwd_log=0, only_in=False):
    t = f"""Chain B16-PRIV-IN ({in_refs} references)
    pkts      bytes target     prot opt in     out     source               destination
     {in_seen - in_log}    90000 RETURN     0    --  *      *       0.0.0.0/0            0.0.0.0/0            ctstate RELATED,ESTABLISHED
       0        0 RETURN     17   --  *      *       10.20.0.2            0.0.0.0/0            udp dpt:41641
       0        0 RETURN     17   --  *      *       0.0.0.0/0            0.0.0.0/0            udp spt:67 dpt:68
     {in_log}     3000 LOG        0    --  *      *       0.0.0.0/0            0.0.0.0/0            limit: avg 10/min burst 5 LOG flags 0 level 4 prefix "B16-IN "
"""
    if not only_in:
        t += f"""Chain B16-PRIV-FWD ({fwd_refs} references)
    pkts      bytes target     prot opt in     out     source               destination
     {fwd_seen - fwd_log}     4000 RETURN     0    --  *      *       0.0.0.0/0            0.0.0.0/0            ctstate RELATED,ESTABLISHED
     {fwd_log}      300 LOG        0    --  *      *       0.0.0.0/0            0.0.0.0/0            limit: avg 10/min burst 5 LOG flags 0 level 4 prefix "B16-FWD "
"""
    return t


def line(minute, prefix, src, dst, proto, dpt=None, sec='01'):
    port = f' SPT=51234 DPT={dpt}' if dpt else ''
    return (f'{minute}:{sec}+0100 acropora-ai-stage-01 kernel: {prefix} IN=enp7s0 OUT= MAC=aa SRC={src} DST={dst} LEN=60 '
            f'TOS=0x00 PREC=0x00 TTL=64 ID=1 DF PROTO={proto}{port} WINDOW=64240 RES=0x00 SYN URGP=0\n')


def run(journal, szamlalo, up=100.0):
    out = io.StringIO()
    code = o.main(io.StringIO(journal), {'B16_SZAMLALO': szamlalo}, out, up)
    return code, out.getvalue()


print('b16-naplo-osszesito')
noise = '2026-12-07T10:00:00+0100 acropora-ai-stage-01 kernel: eth0: link up\n'
code, out = run(noise, counters())
check('quiet, hooked in, traffic seen -> MEHET A DROP, 0', code == 0 and 'MEHET A DROP' in out, out)

j = (line('2026-12-07T10:05', 'B16-IN', '10.20.0.2', '10.20.0.3', 'TCP', 8000)
     + line('2026-12-07T10:05', 'B16-IN', '10.20.0.2', '10.20.0.3', 'TCP', 8000, '02')
     + line('2026-12-07T11:00', 'B16-FWD', '10.20.0.2', '10.20.0.3', 'TCP', 3001)
     + line('2026-12-07T12:00', 'B16-IN', '10.20.0.2', '10.20.0.3', 'ICMP'))
code, out = run(j, counters(in_log=3, fwd_log=1))
check('logged connections -> NEZZUK MEG, 1', code == 1 and 'NEZZUK MEG' in out, out)
check('... grouped by direction, source, destination, protocol/port, with counts', '     2  IN   10.20.0.2 -> 10.20.0.3  TCP/8000' in out
      and '     1  FWD  10.20.0.2 -> 10.20.0.3  TCP/3001' in out and '     1  IN   10.20.0.2 -> 10.20.0.3  ICMP' in out, out)
check('... the busiest minute, under the limit', 'legsurubb perc: 2026-12-07T10:05 (2 sor; a korlat alatt)' in out, out)

burst = ''.join(line('2026-12-07T10:05', 'B16-IN', '10.20.0.2', '10.20.0.3', 'TCP', 22, f'{s:02d}') for s in range(12))
code, out = run(burst, counters(in_log=12))
check('a minute at the limit is flagged as saturated', 'a korlat telitodott' in out, out)

code, out = run(line('2026-12-07T10:05', 'B16-IN', '10.20.0.2', '10.20.0.3', 'TCP', 22), counters(in_log=5))
check('fewer journal lines than the kernel logged is said', 'a kernel 5 sort naplozott, a naplobol 1 jott vissza' in out, out)

code, out = run(noise, counters(only_in=True))
check('a missing chain -> ERVENYTELEN, 2, never MEHET', code == 2 and 'ERVENYTELEN' in out and 'B16-PRIV-FWD' in out.split('ITELET')[1], out)
code, out = run(noise, counters(in_refs=0))
check('an unreferenced chain (not hooked in) -> ERVENYTELEN, 2', code == 2 and 'ERVENYTELEN' in out, out)
code, out = run(noise, '')
check('no counters at all -> ERVENYTELEN, 2', code == 2, out)
code, out = run(noise, counters(in_seen=0, fwd_seen=0))
check('hooked in but zero packets seen -> NEZZUK MEG, 1 (a wrong interface looks like silence)', code == 1 and 'rossz interfeszen' in out, out)

# barracuda, #491 review: the kernel logged, the journal lost the lines -> never MEHET
code, out = run(noise, counters(in_log=5))
check('kernel logged 5, journal 0 -> NEZZUK MEG, 1, never MEHET', code == 1 and 'MEHET' not in out.split('ITELET')[1] and 'egy sor sem jott vissza' in out, out)
code, out = run(noise, counters(), up=6.0)
check('the host up for less than the window -> NEZZUK MEG, 1 (a reboot and a re-run start a shorter window)', code == 1 and 'kevesebb, mint 24' in out.split('ITELET')[1], out)
code, out = run(noise, counters(), up=-1.0)
check('an uptime below the window, even an odd one, never gives MEHET', code == 1, out)

print(f'{len(failed)} failed')
sys.exit(1 if failed else 0)
