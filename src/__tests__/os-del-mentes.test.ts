// scripts/os-del-mentes.sh, the OS database's second daily point (D12, card 31f77220: RPO 12 hours), against a stand-in
// of the two hosts' fleet-gate (an ssh on PATH that answers backup-db, backup-sum, backup-get, backup-put and df the way the
// gate does) and a local fake of the Discord REST API (nothing leaves the machine).
// WHAT TURNS THIS RED: futtat calling the morning dump instead of the midday one (no `del`), or reporting KESZ when the
// stage copy failed or came out a different size; a second run the same day dumping again or reported as a failure;
// the guard staying green when today's midday file is missing on production, when the run's KESZ line is missing from
// the log, or when only yesterday's line is there; the guard alerting on a complete day; the alert text holding a dash
// the outbound gate refuses; the crontab lines missing or pointing at a script that is not in the repo. For the shop's
// database: the run or the guard touching the OS's dump, the guard content with the OS's own KESZ line, an unknown target.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = process.cwd()
const SCRIPT = join(ROOT, 'scripts', 'os-del-mentes.sh')
const DAY = '2026-12-07'
const OK_CHANNEL = '1111'

let server: Server
let base = ''
let dir = ''
const posts: string[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'os-del-mentes-'))
  writeFileSync(join(dir, 'discord.env'), 'DISCORD_BOT_TOKEN="tok-for-the-test"\n')
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      posts.push(JSON.parse(body).content)
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"555"}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

type World = { dumpFails?: boolean; putTruncates?: boolean; putFull?: boolean }
let n = 0
// one world: the two hosts' backup roots, a call log, and the stand-in ssh
const world = (w: World = {}) => {
  const d = join(dir, `vilag-${(n += 1)}`)
  const bin = join(d, 'bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(d, 'eles'), { recursive: true })
  mkdirSync(join(d, 'stage'), { recursive: true })
  const ssh = `#!/bin/bash
# skip the options; the first other word is the host, the rest is the gate command
while [ $# -gt 0 ]; do case "$1" in -i|-o) shift 2 ;; -*) shift ;; *) break ;; esac; done
host="$1"; shift
case "$host" in fleet@162.55.216.28) h='${d}/eles' ;; fleet@100.88.199.87) h='${d}/stage' ;; *) echo "unknown host $host" >&2; exit 255 ;; esac
echo "$host $*" >> '${d}/calls.txt'
deny() { echo "fleet-gate: elutasítva: $1" >&2; exit 2; }
case "$1" in
  backup-db)
    case "$2 $3 $4" in "iwm34jaqp9xmwb72qkrqkwhy acropora acropora"|"xdfswedgxuehokvymhjotpfs medusa postgres") ;; *) deny "nincs a listán" ;; esac
    f="$h/$3/${DAY}\${5:+-$5}.dump"; mkdir -p "$h/$3"
    if [ -f "$f" ]; then echo "fleet-gate: a mai mentés már megvan és ép, nem írom felül" >&2; echo "$3 $(stat -c %s "$f") 42"; exit 0; fi
    ${w.dumpFails ? 'echo "fleet-gate: a pg_dump hibával tért vissza" >&2; exit 1' : ''}
    head -c 4096 /dev/urandom > "$f"; echo "$3 4096 42" ;;
  backup-sum)
    f="$h/$3/$4\${5:+-$5}.dump"; [ -f "$f" ] || deny "'backup-sum': nincs ilyen mentés"
    echo "$(sha256sum < "$f" | cut -d' ' -f1) $(stat -c %s "$f")" ;;
  backup-get)
    f="$h/$3/$4\${5:+-$5}.dump"; [ -f "$f" ] || deny "'backup-get': nincs ilyen mentés"
    ${w.putTruncates ? 'head -c 100 "$f"' : 'cat "$f"'} ;;
  backup-put)
    [ "$5" = del ] || deny "the test expects the midday point"
    ${w.putFull ? 'deny "\'backup-put\': kevés a szabad hely (kell: a korlát kétszerese)"' : ''}
    f="$h/tavoli/$3/$4-del.dump"; [ ! -e "$f" ] || deny "'backup-put': ez a távoli mentés már létezik"
    mkdir -p "$(dirname "$f")"; cat > "$f.part"
    [ "$(sha256sum < "$f.part" | cut -d' ' -f1)" = "$6" ] || { rm -f "$f.part"; echo "fleet-gate: a kapott másolat sha256-ja nem a forrásé (csonka vagy sérült), eldobva" >&2; exit 1; }
    mv "$f.part" "$f"; echo "dump:$3 $(stat -c %s "$f")" ;;
  df)
    echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
    case "$h" in *eles) echo "/dev/sda1 157286400 52428800 104857600 34% /" ;; *) echo "/dev/sda1 78643200 26214400 52428800 34% /" ;; esac
    echo "/dev/sdb 10485760 1048576 9437184 10% /var/lib/docker" ;;
  *) deny "unknown op $1" ;;
esac
`
  writeFileSync(join(bin, 'ssh'), ssh)
  chmodSync(join(bin, 'ssh'), 0o755)
  const log = join(d, 'mentes-cron.log')
  writeFileSync(log, '')
  return { d, bin, log }
}

const sh = (w: ReturnType<typeof world>, mode: string | string[], extra: Record<string, string> = {}) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((resolve) =>
    execFile(
      '/bin/bash',
      [SCRIPT, ...[mode].flat()],
      {
        env: {
          PATH: `${w.bin}:/usr/bin:/bin`,
          HOME: dir,
          OS_DEL_DAY: DAY,
          OS_DEL_LOG: w.log,
          DISCORD_ENV_FILE: join(dir, 'discord.env'),
          DISCORD_API_BASE: base,
          ...extra,
        },
        timeout: 60_000,
      },
      (err, stdout, stderr) => resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    ),
  )
const calls = (w: ReturnType<typeof world>) =>
  existsSync(join(w.d, 'calls.txt')) ? readFileSync(join(w.d, 'calls.txt'), 'utf-8').trim().split('\n') : []
const last = (s: string) => s.trim().split('\n').pop()
// the line mentes-cron.sh writes after a run
const logLine = (day: string, tail: string, kind = 'osdel') => `${day} 13:00:41 +0100 ${kind} rc=0 ${tail}\n`

describe('os-del-mentes.sh futtat', () => {
  it('OS-DEL-FUTTAT: the midday dump on production, its copy on stage with the same size, the free space of both', async () => {
    const w = world()
    const r = await sh(w, 'futtat')
    expect(
      {
        status: r.status,
        last: last(r.stdout)?.replace(/sha256 [0-9a-f]{12}/, 'sha256 X'),
        copy: existsSync(join(w.d, 'stage', 'tavoli', 'acropora', `${DAY}-del.dump`)),
        morningUntouched: existsSync(join(w.d, 'eles', 'acropora', `${DAY}.dump`)),
        // get and put run together in one pipe: their order in the call log is a race, so the pair is sorted
        ops: ((o) => [...o.slice(0, 2), ...o.slice(2, 4).sort(), ...o.slice(4)])(calls(w).map((c) => c.split(' ').slice(0, 2).join(' '))),
        db: calls(w)[0],
      },
      'OS-DEL-FUTTAT',
    ).toEqual({
      status: 0,
      last: `KESZ. del ${DAY}: eles 4096 bajt toc 42, stage 4096 bajt, sha256 X; szabad: eles 100.0 GiB, stage 50.0 GiB`,
      copy: true,
      morningUntouched: false,
      ops: [
        'fleet@162.55.216.28 backup-db',
        'fleet@162.55.216.28 backup-sum',
        'fleet@100.88.199.87 backup-put',
        'fleet@162.55.216.28 backup-get',
        'fleet@162.55.216.28 df',
        'fleet@100.88.199.87 df',
      ],
      db: 'fleet@162.55.216.28 backup-db iwm34jaqp9xmwb72qkrqkwhy acropora acropora del',
    })
  })

  it('OS-DEL-MASODIK-FUTAS: a second run the same day dumps nothing new and finds the stage copy already there: still KESZ', async () => {
    const w = world()
    await sh(w, 'futtat')
    const before = readFileSync(join(w.d, 'eles', 'acropora', `${DAY}-del.dump`))
    const r = await sh(w, 'futtat')
    expect(
      {
        status: r.status,
        sameFile: before.equals(readFileSync(join(w.d, 'eles', 'acropora', `${DAY}-del.dump`))),
        last: last(r.stdout)?.replace(/sha256 [0-9a-f]{12}/, 'sha256 X'),
      },
      'OS-DEL-MASODIK-FUTAS',
    ).toEqual({
      status: 0,
      sameFile: true,
      last: `KESZ. del ${DAY}: eles 4096 bajt toc 42, stage masolat: mar megvolt, sha256 X; szabad: eles 100.0 GiB, stage 50.0 GiB`,
    })
  })

  it('OS-DEL-FUTTAT-HIBA: a failed dump, a truncated copy and a full stage disk each end in FAIL, exit 1, no KESZ', async () => {
    const runs = await Promise.all(
      [{ dumpFails: true }, { putTruncates: true }, { putFull: true }].map(async (w) => {
        const r = await sh(world(w), 'futtat')
        const l = last(r.stdout) ?? ''
        return { status: r.status, step: l.split(':')[1]?.trim().replace(/get rc \d+/, 'get rc N'), why: /pg_dump|sha256-ja nem a forrásé|kevés a szabad hely/.exec(l)?.[0], kesz: r.stdout.includes('KESZ.') }
      }),
    )
    expect(runs, 'OS-DEL-FUTTAT-HIBA').toEqual([
      { status: 1, step: 'a backup-db del nem sikerult', why: 'pg_dump', kesz: false },
      { status: 1, step: 'a stage masolat nem keszult el (get rc N, put rc 1)', why: 'sha256-ja nem a forrásé', kesz: false },
      { status: 1, step: 'a stage masolat nem keszult el (get rc N, put rc 2)', why: 'kevés a szabad hely', kesz: false },
    ])
  })
})

describe('os-del-mentes.sh ellenoriz', () => {
  it('OS-DEL-OR-ZOLD: today\'s midday file on production and today\'s KESZ line: one log line, no alert, exit 0', async () => {
    const w = world()
    const run = await sh(w, 'futtat')
    writeFileSync(w.log, logLine('2026-12-06', 'KESZ. del 2026-12-06: regi') + logLine(DAY, last(run.stdout) ?? ''))
    posts.length = 0
    const r = await sh(w, 'ellenoriz', { ALERT_DISCORD_CHANNEL_ID: OK_CHANNEL })
    expect({ status: r.status, posts: posts.length, line: /\[os-del-mentes\] rendben: KESZ\. del 2026-12-07: /.test(r.stdout) }, 'OS-DEL-OR-ZOLD').toEqual({
      status: 0,
      posts: 0,
      line: true,
    })
  })

  it('OS-DEL-OR-PIROS: a missing midday file, a missing KESZ line, only yesterday\'s line, or a FAIL line: red, one alert each', async () => {
    const cases: { run: boolean; log: string; drop?: boolean }[] = [
      // the run never happened: no file, no line
      { run: false, log: '' },
      // the file is there, the run's line is not (the stage copy is not proven)
      { run: true, log: '' },
      // only yesterday's line
      { run: true, log: logLine('2026-12-06', 'KESZ. del 2026-12-06: tegnapi') },
      // today's run failed after the dump (rc=1, FAIL)
      { run: true, log: `${DAY} 13:00:41 +0100 osdel rc=1 FAIL: a stage masolat nem keszult el\n` },
      // today's KESZ line, but the production file is gone (the gate is asked, the log is not trusted alone)
      { run: true, log: logLine(DAY, `KESZ. del ${DAY}: eles 4096 bajt toc 42`), drop: true },
    ]
    const out = []
    for (const c of cases) {
      const w = world()
      if (c.run) await sh(w, 'futtat')
      if (c.drop) rmSync(join(w.d, 'eles', 'acropora', `${DAY}-del.dump`))
      writeFileSync(w.log, c.log)
      posts.length = 0
      const r = await sh(w, 'ellenoriz', { ALERT_DISCORD_CHANNEL_ID: OK_CHANNEL })
      out.push({
        status: r.status,
        posts: posts.length,
        fileMissing: (posts[0] ?? '').includes(`nincs meg a mai déli mentés (${DAY}-del.dump)`),
        lineMissing: (posts[0] ?? '').includes('a déli futás mai KESZ sora hiányzik'),
        dash: /—| -- /.test(posts[0] ?? ''),
      })
    }
    expect(out, 'OS-DEL-OR-PIROS').toEqual([
      { status: 1, posts: 1, fileMissing: true, lineMissing: true, dash: false },
      { status: 1, posts: 1, fileMissing: false, lineMissing: true, dash: false },
      { status: 1, posts: 1, fileMissing: false, lineMissing: true, dash: false },
      { status: 1, posts: 1, fileMissing: false, lineMissing: true, dash: false },
      { status: 1, posts: 1, fileMissing: true, lineMissing: false, dash: false },
    ])
  })

  it('without ALERT_DISCORD_CHANNEL_ID the red is a log line and exit 1, nothing is posted', async () => {
    const w = world()
    posts.length = 0
    const r = await sh(w, 'ellenoriz')
    expect({ status: r.status, posts: posts.length, red: r.stdout.includes('PIROS: ') }).toEqual({ status: 1, posts: 0, red: true })
  })
})

describe('os-del-mentes.sh, the shop (bolt)', () => {
  it('BOLT-DEL-FUTTAT: the shop database dumped and copied under its own name, nothing of the OS touched', async () => {
    const w = world()
    const r = await sh(w, ['futtat', 'bolt'])
    expect(
      {
        status: r.status,
        kesz: /^KESZ\. del 2026-12-07: eles 4096 bajt toc 42, stage 4096 bajt, /.test(last(r.stdout) ?? ''),
        copy: existsSync(join(w.d, 'stage', 'tavoli', 'medusa', `${DAY}-del.dump`)),
        os: existsSync(join(w.d, 'eles', 'acropora')),
        db: calls(w)[0],
      },
      'BOLT-DEL-FUTTAT',
    ).toEqual({
      status: 0,
      kesz: true,
      copy: true,
      os: false,
      db: 'fleet@162.55.216.28 backup-db xdfswedgxuehokvymhjotpfs medusa postgres del',
    })
  })

  it('BOLT-DEL-OR: green on its own KESZ line only; the OS having run is not the shop having run', async () => {
    const green = world()
    const run = await sh(green, ['futtat', 'bolt'])
    writeFileSync(green.log, logLine(DAY, last(run.stdout) ?? '', 'boltdel'))
    const osOnly = world()
    writeFileSync(osOnly.log, logLine(DAY, last((await sh(osOnly, 'futtat')).stdout) ?? ''))
    posts.length = 0
    const a = await sh(green, ['ellenoriz', 'bolt'], { ALERT_DISCORD_CHANNEL_ID: OK_CHANNEL })
    const greenPosts = posts.length
    const b = await sh(osOnly, ['ellenoriz', 'bolt'], { ALERT_DISCORD_CHANNEL_ID: OK_CHANNEL })
    const text = posts.at(-1) ?? ''
    expect(
      {
        green: [a.status, greenPosts, /rendben: KESZ\. del 2026-12-07: /.test(a.stdout)],
        red: [b.status, posts.length],
        names: [text.includes('bolt adatbázisának déli mentése'), text.includes('mentes-cron.sh boltdel')],
        both: [text.includes(`nincs meg a mai déli mentés (${DAY}-del.dump)`), text.includes('mai KESZ sora hiányzik')],
        dash: /—| -- /.test(text),
      },
      'BOLT-DEL-OR',
    ).toEqual({ green: [0, 0, true], red: [1, 1], names: [true, true], both: [true, true], dash: false })
  })

  it('an unknown target is refused before anything is called', async () => {
    const w = world()
    const r = await sh(w, ['futtat', 'masik'])
    expect({ status: r.status, calls: calls(w) }).toEqual({ status: 2, calls: [] })
  })
})

describe('marveen.cron, the midday lines', () => {
  it('MARVEEN-CRON-OS-DEL: the midday runs through mentes-cron.sh, each with its guard to the fleet thread', () => {
    const live = readFileSync(join(ROOT, 'scripts', 'crontab', 'marveen.cron'), 'utf-8')
      .split('\n')
      .filter((l) => /osdel|boltdel|os-del-mentes/.test(l) && !l.startsWith('#'))
    expect(
      {
        live,
        script: existsSync(SCRIPT),
        kinds: readFileSync(join(ROOT, 'scripts', 'mentes-cron.sh'), 'utf-8')
          .split('\n')
          .filter((l) => l.includes('os-del-mentes.sh" '))
          .map((l) => l.trim()),
      },
      'MARVEEN-CRON-OS-DEL',
    ).toEqual({
      live: [
        '0 13 * * * /home/marveen/marveen/scripts/mentes-cron.sh osdel',
        '50 13 * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /home/marveen/marveen/scripts/os-del-mentes.sh ellenoriz >>/home/marveen/marveen/store/os-del-mentes-or.log 2>&1',
        '20 13 * * * /home/marveen/marveen/scripts/mentes-cron.sh boltdel',
        '55 13 * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /home/marveen/marveen/scripts/os-del-mentes.sh ellenoriz bolt >>/home/marveen/marveen/store/os-del-mentes-or.log 2>&1',
      ],
      script: true,
      kinds: [
        'osdel) CMD=(bash "$ROOT/scripts/os-del-mentes.sh" futtat) ;;',
        'boltdel) CMD=(bash "$ROOT/scripts/os-del-mentes.sh" futtat bolt) ;;',
      ],
    })
  })
})
