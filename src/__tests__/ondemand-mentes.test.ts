// The OnDemand database's backup (scripts/ai-db-nas-mentes.sh ondemand, scripts/mentes-megorzes.py) and its weekly restore check
// (scripts/visszaallitasi-proba-ondemand.py, the ondemand branch of scripts/visszaallitasi-proba.sh), with stand-ins of ssh and
// sftp on the PATH and a folder in the NAS's place: nothing leaves the machine.
// WHAT TURNS THIS RED: the ondemand run dumping the AI database or storing under its folder, and the other way round; a copy of the
// last 48 hours removed, an older day left with none or with more than its last one, anything beyond 30 days kept, another
// file's name removed; a removal when the upload did not arrive whole; a restored dump that misses a row passing; an empty
// database failing; a backup that stopped half a day ago passing.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = process.cwd()
const base = mkdtempSync(join(tmpdir(), 'ondemand-mentes-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const pad = (n: number) => String(n).padStart(2, '0')
const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
const name = (d: Date) => `acropora-ondemand-${stamp(d)}.dump`
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000)

describe('mentes-megorzes.py: which copies may go', () => {
  const removable = (names: string[], stored: string) => {
    const r = spawnSync('python3', [join(ROOT, 'scripts', 'mentes-megorzes.py'), stored], { input: names.join('\n'), encoding: 'utf-8' })
    return { code: r.status, out: r.stdout.split('\n').filter(Boolean) }
  }
  const at = (day: string, h: number) => `acropora-ondemand-${day}_${pad(h)}-10-00.dump`
  const stored = at('2026-12-25', 20)
  /** the twelve newest, which always stay */
  const RECENT = [24, 25].flatMap((d) => [0, 4, 8, 12, 16, 19].map((h) => at(`2026-12-${d}`, h)))

  it('a month and more of a copy every 4 hours: all of 48 hours, then the last of each day, nothing older than 30 days', () => {
    const all: string[] = []
    for (let d = 0; d < 40; d += 1) {
      const day = new Date(Date.UTC(2026, 11, 25 - d)).toISOString().slice(0, 10)
      for (const h of [0, 4, 8, 12, 16, 20]) all.push(at(day, h))
    }
    const { code, out } = removable(all.filter((n) => n !== stored), stored)
    const kept = all.filter((n) => !out.includes(n)).sort()
    expect(code).toBe(0)
    // 12-23 20:10 is exactly 48 hours old and still in; its day's earlier copies are not
    const recent = kept.filter((n) => n >= at('2026-12-23', 20))
    expect(recent).toEqual([at('2026-12-23', 20), ...['24', '25'].flatMap((d) => [0, 4, 8, 12, 16, 20].map((h) => at(`2026-12-${d}`, h)))])
    const older = kept.filter((n) => n < at('2026-12-23', 20))
    expect(older).toHaveLength(28)
    expect(older.every((n) => n.endsWith('_20-10-00.dump'))).toBe(true)
    expect(older[0]).toBe(at('2026-11-25', 20))
  })

  it('keeps the day\'s last copy even if it is an early one, and never names a file it cannot read a time from', () => {
    const { out } = removable([...RECENT, at('2026-12-10', 4), at('2026-12-10', 0), 'acropora-ondemand-kezi.dump', 'acropora-ondemand-2026-13-40_00-00-00.dump'], stored)
    expect(out).toEqual([at('2026-12-10', 0)])
  })

  it('after an outage of two months the first new copy leaves the newest twelve of the old ones', () => {
    const old = [1, 2, 3].flatMap((d) => [0, 4, 8, 12, 16, 20].map((h) => at(`2026-10-0${d}`, h)))
    const { out } = removable(old, stored)
    expect(out.sort()).toEqual(old.slice(0, 6))
    expect(removable(old.slice(6), stored).out).toEqual([])
  })

  it('without a time in the stored name it fails and names nothing', () => {
    const r = removable([at('2026-01-01', 0)], 'valami.dump')
    expect([r.code === 0, r.out]).toEqual([false, []])
  })
})

/** A NAS folder, a host that dumps, and the script's own copy of the tree. */
let nas = ''
let env: Record<string, string> = {}
let calls = ''
beforeEach(() => {
  const dir = mkdtempSync(join(base, 'w-'))
  nas = join(dir, 'nas')
  calls = join(dir, 'ssh.log')
  const bin = join(dir, 'bin')
  mkdirSync(join(nas, 'Acropora_Backup'), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash
args=("$@"); for i in "\${!args[@]}"; do case "\${args[$i]}" in fleet@*) host="\${args[$i]}"; cmd="\${args[*]:$((i + 1))}" ;; esac; done
echo "$host $cmd" >> "${calls}"
case "$cmd" in
  pg-dump*) printf 'DUMP-OF %s' "$cmd" ;;
  pg-restore-list*) cat > /dev/null; printf '1; TABLE DATA a\\n2; TABLE DATA b\\n' ;;
  "restore-probe ondemand") cat > /dev/null; [ -z "$T_RESTORE_FAILS" ] || { echo boom >&2; exit 1; }; echo "$T_GOT" ;;
  ondemand-counts*) echo "$T_LIVE" ;;
  *) exit 2 ;;
esac
`)
  writeFileSync(join(bin, 'sftp'), `#!/bin/bash
cd "${nas}" || exit 1
batch=/dev/stdin; prev=""; for a in "$@"; do [ "$prev" = -b ] && batch="$a"; prev="$a"; done
while read -r cmd a b; do case "$cmd" in
  -mkdir) mkdir -p "$a" ;;
  put) if [ -n "$T_SHORT" ]; then head -c 3 "$a" > "$b"; else cp "$a" "$b"; fi ;;
  get) cp "$a" "$b" ;;
  rm) rm "$a" || exit 1 ;;
  ls) if [ "$a" = -1 ]; then ls -1 "$b"; else ls -l "$b" | tail -n +2; fi ;;
esac; done < "$batch"
`)
  for (const b of ['ssh', 'sftp']) chmodSync(join(bin, b), 0o755)
  env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, FLEET_ROOT: dir, T_SHORT: '', T_GOT: '', T_LIVE: '', T_RESTORE_FAILS: '' }
})
const backup = (...args: string[]) => {
  const r = spawnSync('bash', [join(ROOT, 'scripts', 'ai-db-nas-mentes.sh'), ...args], { env, encoding: 'utf-8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const stored = (what: string) => (existsSync(join(nas, 'Acropora_Backup', what)) ? readdirSync(join(nas, 'Acropora_Backup', what)).sort() : [])
const seed = (names: string[]) => {
  mkdirSync(join(nas, 'Acropora_Backup', 'acropora-ondemand'), { recursive: true })
  for (const n of names) writeFileSync(join(nas, 'Acropora_Backup', 'acropora-ondemand', n), 'x')
}

describe('ai-db-nas-mentes.sh: which database goes where', () => {
  it('ondemand: the OnDemand database of the production host, under its own folder', () => {
    const r = backup('ondemand')
    expect(r.code, r.out).toBe(0)
    const files = stored('acropora-ondemand')
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^acropora-ondemand-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.dump$/)
    expect(readFileSync(join(nas, 'Acropora_Backup', 'acropora-ondemand', files[0]!), 'utf-8')).toMatch(/^DUMP-OF pg-dump \S+ ondemand ondemand$/)
    expect(stored('acropora-ai')).toEqual([])
    expect(readFileSync(calls, 'utf-8')).not.toMatch(/100\.88\.199\.87/)
  })

  it('without a word, or with ai: the AI database as before', () => {
    for (const args of [[], ['ai']]) {
      const r = backup(...args)
      expect(r.code, r.out).toBe(0)
    }
    expect(stored('acropora-ai').length).toBeGreaterThan(0)
    expect(stored('acropora-ondemand')).toEqual([])
    expect(readFileSync(calls, 'utf-8')).toMatch(/^fleet@100\.88\.199\.87 pg-dump cpnjvtte02yakzs9vb0jffky acropora_ai acropora_ai$/m)
    expect(readFileSync(calls, 'utf-8')).not.toMatch(/ondemand/)
  })

  it('another word is refused and nothing is dumped', () => {
    for (const args of [['os'], ['ondemand', 'os'], ['--Local']]) expect(backup(...args).code, args.join(' ')).toBe(2)
    expect(existsSync(calls)).toBe(false)
  })

  it('ondemand: an old day keeps its last copy, a two-month-old copy goes, a foreign file stays', () => {
    const day = hoursAgo(24 * 10)
    const early = new Date(day); early.setHours(4, 0, 0)
    const late = new Date(day); late.setHours(20, 0, 0)
    const recent = Array.from({ length: 12 }, (_, i) => name(hoursAgo(1 + i)))
    seed([name(early), name(late), name(hoursAgo(24 * 60)), ...recent, 'kezi.dump'])
    const r = backup('ondemand')
    expect(r.code, r.out).toBe(0)
    const left = stored('acropora-ondemand')
    expect(left).toHaveLength(15)
    expect(left).toEqual(expect.arrayContaining([name(late), ...recent, 'kezi.dump']))
    expect(left).not.toContain(name(early))
  })

  it('an upload that did not arrive whole is a failure, and nothing is removed', () => {
    env.T_SHORT = '1'
    const old = name(hoursAgo(24 * 60))
    seed([old])
    const r = backup('ondemand')
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/a meret NEM egyezik \(helyi \d+, tavoli 3\)/)
    expect(stored('acropora-ondemand')).toContain(old)
  })
})

describe('visszaallitasi-proba.sh ondemand: the copy on the NAS holds every row', () => {
  const GOOD = 'Film=2 ScriptImport=1 ScriptBlock=9 BlockRevision=30 Shot=4 ShotOperation=7'
  const LIVE = 'Film=2/2 ScriptImport=1/1 ScriptBlock=9/9 BlockRevision=29/31 Shot=4/5 ShotOperation=7/7'
  const probe = (got: string, live: string, age = 1) => {
    seed([name(hoursAgo(age))])
    const root = env.HOME!
    mkdirSync(join(root, 'scripts'), { recursive: true })
    writeFileSync(join(root, 'scripts', 'visszaallitasi-proba-ondemand.py'), readFileSync(join(ROOT, 'scripts', 'visszaallitasi-proba-ondemand.py')))
    const r = spawnSync('bash', [join(ROOT, 'scripts', 'visszaallitasi-proba.sh'), 'ondemand'], { env: { ...env, T_GOT: got, T_LIVE: live, PROBA_ROOT: root, PROBA_TESZT: '1' }, encoding: 'utf-8' })
    return { code: r.status, out: r.stdout + r.stderr, last: r.stdout.trim().split('\n').at(-1) }
  }

  it('whole: passes, with the measured time on the last line, and asks live about the moment in the file\'s name', () => {
    const r = probe(GOOD, LIVE)
    expect(r.code, r.out).toBe(0)
    expect(r.last).toMatch(/^KESZ\. minden lefedett mentes visszatoltheto \(ondemand\) \| visszatoltes: ondemand \S+/)
    const asked = Number(/ondemand-counts (\d{10})$/m.exec(readFileSync(calls, 'utf-8'))?.[1])
    expect(Math.abs(asked - hoursAgo(1).getTime() / 1000)).toBeLessThan(30)
  })

  it('one table one row short of what live had then, or above what it has today: fails and names the table', () => {
    for (const [got, table] of [[GOOD.replace('BlockRevision=30', 'BlockRevision=28'), 'BlockRevision'], [GOOD.replace('Shot=4', 'Shot=6'), 'Shot'], [GOOD.replace('Film=2 ', ''), 'Film']] as const) {
      const r = probe(got, LIVE)
      expect(r.code, table).toBe(1)
      expect(r.out).toContain(`FAIL[ondemand]: ${table}: `)
    }
  })

  it('live not readable: fails, it does not pass unmeasured', () => {
    expect(probe(GOOD, '').code).toBe(1)
  })

  it('empty, before the first film: passes and says so', () => {
    const r = probe(GOOD.replace(/\d+/g, '0'), LIVE.replace(/\d+\/\d+/g, '0/0'))
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('meg ures')
  })

  it('a last copy half a day old is a stopped backup; a failed restore and a missing file fail too', () => {
    expect(probe(GOOD, LIVE, 12).out).toMatch(/FAIL\[ondemand\]: a legujabb mentes 12 oras/)
    env.T_RESTORE_FAILS = '1'
    expect(probe(GOOD, LIVE).last).toMatch(/^FAIL\. 1 hiba/)
    rmSync(join(nas, 'Acropora_Backup', 'acropora-ondemand'), { recursive: true })
    const r = spawnSync('bash', [join(ROOT, 'scripts', 'visszaallitasi-proba.sh'), 'ondemand'], { env: { ...env, PROBA_ROOT: env.HOME!, PROBA_TESZT: '1' }, encoding: 'utf-8' })
    expect([r.status, r.stdout.includes('nincs fajl a NAS-on')]).toEqual([1, true])
  })
})
