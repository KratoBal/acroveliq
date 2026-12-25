// scripts/ondemand-mentes-or.sh: the reader of the OnDemand backup's log lines (acrobot 82377). A log and a message stand-in in a
// folder of the test; nothing is sent.
// WHAT TURNS THIS RED: silence when the last good run is over 9 hours old, when only failed runs are there, when there is no line,
// or when the log is missing; a message on a fresh log; another backup's good line taken for this one's; a failed run after a
// good one hiding the good one's age; the same reason said twice a day, a new reason or a new day not said; a message that
// did not go out counted as said.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'ondemand-mentes-or.sh')
const base = mkdtempSync(join(tmpdir(), 'ondemand-or-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0) / 1000
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(base, 'w-'))
  writeFileSync(join(dir, 'msg.sh'), `[ -f "${dir}/refuses" ] && exit 1\n{ echo "== $1 $2 $3"; cat; } >> "${dir}/sent"\necho "OK id=1"\n`)
})
/** A line of mentes-cron.log, so many hours before NOW, written in the zone of the fleet. */
const line = (hours: number, what: string, rc: number) =>
  `${new Date((NOW - hours * 3600 + 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ')} +0100 ${what} rc=${rc} ${rc ? 'FAIL: ures dump.' : 'KESZ. Acropora_Backup/x'}`
const log = (...lines: string[]) => writeFileSync(join(dir, 'log'), lines.map((l) => `${l}\n`).join(''))
const run = (now = NOW) => {
  const r = spawnSync('bash', [SCRIPT], { env: { PATH: '/usr/bin:/bin', TZ: 'Europe/Budapest', ONDEMAND_OR_LOG: join(dir, 'log'), ONDEMAND_OR_STATE: join(dir, 'state'), ONDEMAND_OR_MSG: join(dir, 'msg.sh'), ONDEMAND_OR_NOW: String(now) }, encoding: 'utf-8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const sent = () => (existsSync(join(dir, 'sent')) ? readFileSync(join(dir, 'sent'), 'utf-8').split(/^== /m).filter(Boolean) : [])

describe('ondemand-mentes-or.sh', () => {
  it('a good run within 9 hours: silent, also when a later one failed', () => {
    log(line(20, 'ondemand', 0), line(8.9, 'ondemand', 0), line(1, 'ondemand', 1))
    expect([run().code, sent()]).toEqual([0, []])
  })

  it('the last good run over 9 hours old: one message to acrobot with its age and the last line', () => {
    log(line(13.5, 'ondemand', 0), line(1, 'ondemand', 1), line(0.5, 'ai', 0))
    expect(run().code).toBe(1)
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toMatch(/^acrobot acrobot -\n\[ONDEMAND-MENTES\] Az OnDemand utolso sikeres mentese 13 oras \(hatar: 9 ora\)\. Az utolso sora: .* ondemand rc=1 FAIL: ures dump\.\n/)
  })

  it('only failed runs, and no run at all: said, another backup\'s good line does not count', () => {
    log(line(5, 'ondemand', 1), line(1, 'ondemand', 75), line(0.5, 'fleet', 0))
    expect(run().code).toBe(1)
    expect(sent()[0]).toMatch(/meg egyetlen sikeres mentese sincs .* ondemand rc=75/)
    rmSync(join(dir, 'state'))
    log(line(0.5, 'ai', 0))
    expect(run().code).toBe(1)
    expect(sent()[1]).toMatch(/Az utolso sora: nincs ilyen sor/)
  })

  it('a missing log is said, not passed over', () => {
    expect(run().code).toBe(1)
    expect(sent()[0]).toMatch(/naploja nem olvashato/)
  })

  it('the same reason once a day; the next day again; another reason, and a new stop after a good run, at once', () => {
    log(line(13, 'ondemand', 0))
    expect([run().code, run(NOW + 3600).code]).toEqual([1, 1])
    expect(sent()).toHaveLength(1)
    run(NOW + 24 * 3600)
    expect(sent()).toHaveLength(2)
    rmSync(join(dir, 'log'))
    run(NOW + 24 * 3600)
    expect(sent()).toHaveLength(3)
    log(line(-24, 'ondemand', 0))
    expect(run(NOW + 25 * 3600).code).toBe(0)
    rmSync(join(dir, 'log'))
    run(NOW + 25 * 3600)
    expect(sent()).toHaveLength(4)
  })

  it('a message that did not go out is not counted as said', () => {
    log(line(13, 'ondemand', 0))
    writeFileSync(join(dir, 'refuses'), '')
    expect([run().code, sent()]).toEqual([2, []])
    rmSync(join(dir, 'refuses'))
    expect([run().code, sent().length]).toEqual([1, 1])
  })
})
