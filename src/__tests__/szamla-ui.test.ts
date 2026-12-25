// scripts/szamla-ui, the billing UI gate that runs against the test OS (author: barracuda; card 8397a6af). It cannot run here: it needs
// the test OS and its passwords. WHAT TURNS THIS RED: a file of it that does not parse or imports one that is not here; a broken rule of
// the page the release reads (its own kapu-lap.test.mjs).
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(process.cwd(), 'scripts/szamla-ui')
const files = readdirSync(DIR).filter((f) => f.endsWith('.mjs'))

describe('szamla-ui, the billing UI gate', () => {
  it('SZAMLA-UI-WHOLE: every file parses, and every file it imports is here', () => {
    expect(files, 'SZAMLA-UI-WHOLE-ENTRY').toEqual(expect.arrayContaining(['kapu.mjs', 'kozos.mjs', 'kapu-lap.mjs', 'kapu-lap.test.mjs']))
    const broken = files.filter((f) => spawnSync(process.execPath, ['--check', join(DIR, f)]).status !== 0)
    const missing = files.flatMap((f) =>
      [...readFileSync(join(DIR, f), 'utf-8').matchAll(/(?:from|import\()\s*["'`](\.\/[^"'`]+)/g)].map((m) => m[1]!).filter((to) => !existsSync(join(DIR, to))).map((to) => `${f} -> ${to}`),
    )
    expect({ broken, missing }, 'SZAMLA-UI-WHOLE').toEqual({ broken: [], missing: [] })
  }, 60_000)

  it('SZAMLA-UI-PAGE: the rules of the machine page hold', () => {
    const run = spawnSync(process.execPath, ['--test', join(DIR, 'kapu-lap.test.mjs')], { encoding: 'utf-8', env: { ...process.env, NODE_OPTIONS: '' } })
    const passed = Number((run.stdout.match(/^(?:#|ℹ) pass (\d+)/m) ?? [])[1])
    expect({ code: run.status, some: passed > 5 }, `SZAMLA-UI-PAGE\n${run.stdout.slice(-1500)}`).toEqual({ code: 0, some: true })
  }, 60_000)
})
