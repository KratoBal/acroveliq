// scripts/rendeles-or.py, the 15 minute guard of the new shop's orders, on the real check (os-t10-elso-24-ora-ellenor.py) with its sample
// files. WHAT TURNS THIS RED: a mail that never went out and nobody told; the same one told every 15 minutes, or never again; a stuck mail
// that joined the others not told; one failed reading told at once, or an hour of them not told; a reading that failed shown as quiet; an
// alert whose message did not go out counted as told; an outage whose orders are never looked at; a damaged state file that stays silent;
// a sample's alert sent out; a buyer's name or address in the message; --allapot calling an old run fresh.
import { beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPT = join(process.cwd(), 'scripts', 'rendeles-or.py')
const T0 = 1798700000 // 2026-12-31 05:33:20 UTC
const MIN = 60
const HOUR = 3600
const iso = (at: number) => new Date(at * 1000).toISOString()

describe('rendeles-or.py', () => {
  let dir = ''
  beforeEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(join(tmpdir(), 'rendeles-or-'))
    mkdirSync(join(dir, 'store'))
    writeFileSync(join(dir, 'msg.sh'), `#!/bin/bash\n[ -e "${dir}/msg-rossz" ] && exit 1\necho "== $1 $2" >>"${dir}/uzenetek"; cat >>"${dir}/uzenetek"\n`)
  })
  const statePath = () => join(dir, 'store', 'allapot.json')
  const state = () => JSON.parse(readFileSync(statePath(), 'utf-8'))
  const told = () => (existsSync(join(dir, 'uzenetek')) ? readFileSync(join(dir, 'uzenetek'), 'utf-8') : '')
  const messages = () => told().split('== ').length - 1

  /** One order as the OS gives it; `mail` is the letter of its first row, the one sent when it was placed. */
  const order = (n: number, placed: number, mail: unknown) => ({
    item: { id: `order_${n}`, displayId: n, createdAt: iso(placed), status: { code: 'stocking' }, payment: { method: 'Stripe', state: 'AUTHORIZED' }, invoiceNumber: null },
    detail: { customer: { name: 'Teszt Elek', email: 'elek@example.test' }, history: [{ at: iso(placed), text: 'Rendelés létrejött', mail }] },
  })
  const run = (at: number, orders: ReturnType<typeof order>[], more: Record<string, unknown> = {}, args: string[] = [], raw?: string) => {
    const file = join(dir, 'minta.json')
    const data = { items: orders.map((o) => o.item), details: Object.fromEntries(orders.map((o) => [o.item.id, o.detail])), outbox: { count: 0 }, ...more }
    writeFileSync(file, raw ?? JSON.stringify(data))
    const r = spawnSync('python3', [SCRIPT, '--minta', file, ...args], {
      encoding: 'utf8',
      env: { ...process.env, RENDELES_OR_STATE: statePath(), RENDELES_OR_MSG: join(dir, 'msg.sh'), RENDELES_OR_NOW: String(at) },
    })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  const sent = { status: 'sent', at: iso(T0) }

  it('no order, or an order whose letter went: silent, and the run is remembered', () => {
    expect(run(T0, []).code).toBe(0)
    expect(run(T0 + 15 * MIN, [order(1, T0, sent)]).code).toBe(0)
    expect(told()).toBe('')
    expect(state()).toMatchObject({ lastGood: T0 + 15 * MIN, lastRead: T0 + 15 * MIN, blindRuns: 0 })
  })

  it('a letter that never went out, on an order already moved on: told once, with the number and no name, then once a day', () => {
    const one = [order(7, T0 - HOUR, null)]
    expect(run(T0, one).code).toBe(1)
    expect(told()).toMatch(/== acrobot acrobot\n\[RENDELES-OR\] .*1 riasztás/)
    expect(told()).toMatch(/- #7: a rendeles-visszaigazolo level nincs 60 perc utan/)
    expect(told()).not.toMatch(/Elek|example\.test/)
    for (let i = 1; i < 95; i++) if (i % 19 === 0) expect(run(T0 + i * 15 * MIN, one).code).toBe(1)
    expect(messages()).toBe(1)
    run(T0 + 24 * HOUR, one)
    expect(messages()).toBe(2)
  })

  it('the same order with another reason, and another order with the same one, are told at once; the old one is not repeated', () => {
    run(T0, [order(7, T0 - HOUR, null)])
    run(T0 + 15 * MIN, [order(7, T0 - HOUR, { status: 'failed' }), order(8, T0 - HOUR, null)])
    expect(messages()).toBe(2)
    run(T0 + 30 * MIN, [order(7, T0 - HOUR, null), order(8, T0 - HOUR, null)])
    expect(messages()).toBe(2)
  })

  it('stuck mails: told, told again when one joins, also after the number fell, and not when it only stands or falls', () => {
    const counts = [2, 2, 3, 1, 1, 2]
    const after = counts.map((count, i) => (run(T0 + i * 15 * MIN, [], { outbox: { count } }), messages()))
    expect(after).toEqual([1, 1, 2, 2, 2, 3])
  })

  it('not measured: three runs are silent and not a success, the fourth is told, then once a day; a full one starts the count again', () => {
    run(T0, [])
    const codes = [1, 2, 3, 4, 5].map((i) => run(T0 + i * 15 * MIN, [], {}, [], 'nem json').code)
    expect(codes).toEqual([2, 2, 2, 2, 2])
    expect(messages()).toBe(1)
    expect(told()).toMatch(/4 futása óta nem tudott mindent megmérni/)
    expect(state()).toMatchObject({ lastGood: T0, lastRead: T0, blindRuns: 5 })
    run(T0 + 2 * HOUR, [])
    for (const i of [1, 2, 3]) run(T0 + 2 * HOUR + i * 15 * MIN, [], {}, [], 'nem json')
    expect(messages()).toBe(1)
  })

  it('a part not measured beside an alert: the alert is told at once, and the run does not count as a full one', () => {
    const r = run(T0, [order(7, T0 - HOUR, null)], { outbox: { unreadable: 'HTTP 403' } })
    expect(r.code).toBe(2)
    expect(messages()).toBe(1)
    expect(state()).toMatchObject({ lastGood: null, lastRead: T0, blindRuns: 1 })
  })

  it('a message that did not go out is tried again at the next run', () => {
    writeFileSync(join(dir, 'msg-rossz'), '')
    expect(run(T0, [order(7, T0 - HOUR, null)]).code).toBe(2)
    rmSync(join(dir, 'msg-rossz'))
    run(T0 + 15 * MIN, [order(7, T0 - HOUR, null)])
    expect(messages()).toBe(1)
  })

  it('after an outage it looks back over all of it; 48 hours otherwise; what is too old to read back is said', () => {
    const old = [order(7, T0 + 2 * HOUR, null)]
    run(T0, [])
    expect(run(T0 + 60 * HOUR, old).out).toMatch(/ 84 ora: /)
    expect(told()).toMatch(/#7: /)
    expect(run(T0 + 60 * HOUR + 15 * MIN, old).out).toMatch(/ 48 ora: /)
    expect(messages()).toBe(1)
    run(T0 + 60 * HOUR + 15 * MIN + 40 * 24 * HOUR, [])
    expect(told()).toMatch(/40 napja nem olvasta a rendeleseket, csak az utolso 30 napot nezte at/)
  })

  it('a damaged state file: said, and the run still tells what it found', () => {
    writeFileSync(statePath(), '{"told":')
    expect(run(T0, [order(7, T0 - HOUR, null)]).code).toBe(3)
    expect(told()).toMatch(/#7: /)
    expect(told()).toMatch(/allapotfajl nem olvashato vagy serult/)
    expect(run(T0 + 15 * MIN, []).code).toBe(0)
  })

  it('--nem-kuld shows the message, sends nothing and leaves no state; a sample without it is refused where the real state is', () => {
    const r = run(T0, [order(7, T0 - HOUR, null)], {}, ['--nem-kuld'])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/ezt kuldene:\n.*\n- #7: /)
    expect([told(), existsSync(statePath())]).toEqual(['', false])
    const bare = spawnSync('python3', [SCRIPT, '--minta', join(dir, 'minta.json')], { encoding: 'utf8', env: { ...process.env, RENDELES_OR_STATE: '', RENDELES_OR_MSG: join(dir, 'msg.sh') } })
    expect(bare.status).toBe(2)
    expect(told()).toBe('')
  })

  it('--allapot: 0 within half an hour of a full measurement, 1 after it and before the first', () => {
    expect(run(T0, [], {}, ['--allapot']).code).toBe(1)
    run(T0, [])
    expect(run(T0 + 30 * MIN, [], {}, ['--allapot']).code).toBe(0)
    expect(run(T0 + 31 * MIN, [], {}, ['--allapot']).code).toBe(1)
  })
})
