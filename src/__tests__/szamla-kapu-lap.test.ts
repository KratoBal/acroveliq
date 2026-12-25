// The billing UI gate writes the machine page (scripts/szamla-ui/kapu-lap.mjs), the night run and the release read it
// (scripts/lib/szamla_kapu.py). Each side has its own tests with a page made up by itself. WHAT TURNS THIS RED: a field, a sentence or a
// time format changed on one side only, so that a green run is taken for a cut one, a moved test for a fault, or a red one for a green.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

type Result = { step: string; ok: boolean }
type Lap = {
  FULL: number[]
  startPage: (startedAt: string) => object
  endPage: (o: { startedAt: string; finishedAt: string; commitBefore?: string; commitAfter?: string; results: Result[] }) => object
  writePage: (page: object, file: string) => void
}
const dir = mkdtempSync(join(tmpdir(), 'szamla-lap-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const S = 'a'.repeat(40)
const FROM = '2026-12-25T01:00:00.000Z' // the night script's clock before the gate starts
const ENV: Result = { step: '9.3 KÖRNYEZET: a teszt OS a Számlázz.hu teszt-fiókján fut', ok: false }

describe('the page of the billing UI gate, read by the night run', async () => {
  const lap = (await import(pathToFileURL(join(process.cwd(), 'scripts/szamla-ui/kapu-lap.mjs')).href)) as Lap
  const all = [...lap.FULL.map((k) => ({ step: `${k}.1 állítás`, ok: true })), ENV]
  const file = join(dir, 'utolso-kapu.json')
  /** What the night run makes of the page: [kind, red steps]. */
  const read = (page: object) => {
    lap.writePage(page, file)
    const run = spawnSync('python3', [join(process.cwd(), 'scripts/lib/szamla_kapu.py'), 'futas', file, S, FROM], { encoding: 'utf-8' })
    expect(run.stderr).toBe('')
    const [kind, , red] = run.stdout.split('\n')
    return [kind, red]
  }
  const end = (over: object = {}) =>
    lap.endPage({ startedAt: '2026-12-25T01:00:02.000Z', finishedAt: '2026-12-25T01:09:00.000Z', commitBefore: S, commitAfter: S, results: all, ...over })

  it('SZAMLA-LAP-KINDS: a full run is green with the known environment line alone; a red step, a moved test, a cut and an old run are what they are', () => {
    const red = { step: '4.2 a sztornó számla', ok: false }
    expect(
      {
        green: read(end()),
        red: read(end({ results: [...all, red] })),
        realNineThree: read(end({ results: [...all, { step: '9.3 a kiállított előlegszámla PDF-jén', ok: false }] })),
        stepMissing: read(end({ results: all.filter((r) => !r.step.startsWith('13.')) })),
        moved: read(end({ commitAfter: 'c'.repeat(40), results: [...all, red] })),
        otherCommit: read(end({ commitBefore: 'c'.repeat(40), commitAfter: 'c'.repeat(40) })),
        unreadable: read(end({ commitBefore: undefined, commitAfter: undefined })),
        cut: read(lap.startPage('2026-12-25T01:00:02.000Z')),
        yesterday: read(end({ startedAt: '2026-12-24T19:00:00.000Z' })),
      },
      'SZAMLA-LAP-KINDS',
    ).toEqual({
      green: ['zold', '-'],
      red: ['piros', '4.2 a sztornó számla'],
      realNineThree: ['piros', '9.3 a kiállított előlegszámla PDF-jén'],
      stepMissing: ['piros', '-'],
      moved: ['mozdult', '4.2 a sztornó számla'],
      otherCommit: ['mozdult', '-'],
      unreadable: ['piros', '-'],
      cut: ['felbeszakadt', '-'],
      yesterday: ['felbeszakadt', '-'],
    })
  })
})
