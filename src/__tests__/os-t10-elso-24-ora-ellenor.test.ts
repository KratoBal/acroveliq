// scripts/os-t10-elso-24-ora-ellenor.py (switchover plan T10, acrobot 77337): the first hours after the switchover in one line.
// WHAT TURNS THIS RED: an order whose own mail failed, or is missing after 10 minutes, answered OK (or one still inside the 10 minutes
// answered RIASZT); the pickup half of a mixed cart or a split-off order asked for a confirmation of its own (they have none by design);
// an unreadable stuck-mail list hiding the rest of the verdict, or answered OK; a mail that went to the collector answered OK on the live shop (or RIASZT on the test shop, where collecting is the
// rule); a shipped card order that was not charged, or a failed card payment on an open order, answered OK (or a canceled payment of an
// order closed as unsuccessful answered RIASZT); a stuck mail, a cut list or a Medusa order the OS never got answered OK; a paid order
// without an invoice answered RIASZT instead of a warning; an unreadable source answered OK or RIASZT instead of exit 2; a name or an
// e-mail address in the line; the live path not logging in first, reading anything else than its four routes, or writing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'os-t10-elso-24-ora-ellenor.py')
const NOW = '2026-12-21T18:00:00.000Z'
const minutesBefore = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString()

type Order = Record<string, unknown>
/** An order as the list gives it; its detail carries the history and a customer (the PII the line must never show). */
const order = (n: number, over: Order = {}, mail: Record<string, unknown> | null = { status: 'sent', at: minutesBefore(60) }) => ({
  item: {
    id: `order_${n}`,
    displayId: n,
    createdAt: minutesBefore(60),
    status: { code: 'confirmed', stale: false },
    payment: { method: 'Stripe', state: 'AUTHORIZED' },
    invoiceNumber: null,
    ...over,
  },
  detail: {
    customer: { name: 'Teszt Elek', email: 'elek@example.test' },
    history: [{ at: minutesBefore(60), text: 'Rendelés létrejött', mail }],
  },
})

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 't10-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (orders: ReturnType<typeof order>[], extra: Record<string, unknown> = {}, args: string[] = []) => {
  const file = join(dir, `minta-${Math.random().toString(36).slice(2)}.json`)
  writeFileSync(
    file,
    JSON.stringify({
      items: orders.map((o) => o.item),
      details: Object.fromEntries(orders.map((o) => [o.item.id, o.detail])),
      outbox: { count: 0 },
      ...extra,
    }),
  )
  const r = spawnSync('python3', [SCRIPT, '--minta', file, '--most', NOW, ...args], { encoding: 'utf8' })
  return { code: r.status, out: r.stdout.trim(), err: r.stderr }
}

describe('the verdict on sample data', () => {
  it('a clean window: OK, the counts, and what it does not cover', () => {
    const r = run([order(1, { payment: { method: 'Stripe', state: 'CAPTURED' }, invoiceNumber: 'E-1' })])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/^OK T10 TESZT 24 ora: 1 rendeles \(Medusa-egyeztetes nem mert\); kartya terhelt 1, zarolt 0; fizetett 1, szamlazott 1/)
    expect(r.out).toMatch(/NEM FEDI: rendeles nelkuli fizetes, CSP-jelentesek/)
  })

  it("the order's own mail: failed or missing after 10 minutes alerts, inside the 10 minutes it does not", () => {
    expect(run([order(1, {}, { status: 'failed', at: minutesBefore(60) })]).code).toBe(1)
    const missing = run([order(2, {}, null)])
    expect(missing.code).toBe(1)
    expect(missing.out).toMatch(/#2: a rendeles-visszaigazolo level nincs 60 perc utan/)
    expect(run([order(3, { createdAt: minutesBefore(5) }, null)]).code).toBe(0)
  })

  it('a collected mail: the rule on the test shop, an alert on the live shop', () => {
    const collected = [order(1, {}, { status: 'collected', at: minutesBefore(60) })]
    expect(run(collected).code).toBe(0)
    const live = run(collected, {}, ['--eles'])
    expect(live.code).toBe(1)
    expect(live.out).toMatch(/GYUJTOBE ment az eles bolton/)
  })

  it('card payments: shipped without a charge alerts, a failed payment of an open order alerts, of a lost order not', () => {
    expect(run([order(1, { status: { code: 'out_for_delivery' }, payment: { method: 'Stripe', state: 'AUTHORIZED' } })]).code).toBe(1)
    expect(run([order(2, { payment: { method: 'Stripe', state: 'CANCELED' } })]).code).toBe(1)
    expect(run([order(3, { status: { code: 'closed_unsuccessfully' }, payment: { method: 'Stripe', state: 'CANCELED' } })]).code).toBe(0)
  })

  it('a 3DS step the customer has to finish: inside 30 minutes it waits, after it alerts', () => {
    const waiting = (minutes: number) => order(4, { createdAt: minutesBefore(minutes), payment: { method: 'Stripe', state: 'REQUIRES_ACTION' } }, { status: 'sent', at: minutesBefore(minutes) })
    expect(run([waiting(20)]).code).toBe(0)
    const late = run([waiting(45)])
    expect(late.code).toBe(1)
    expect(late.out).toMatch(/#4: a kartyas fizetes 45 perce var a vevo 3DS-lepesere/)
  })

  it('a stuck mail, a cut list and the page limit alert', () => {
    expect(run([], { outbox: { count: 2 } }).out).toMatch(/^RIASZT .*elakadt level az OS-ben: 2/)
    expect(run([], { truncated: true }).code).toBe(1)
    expect(run([], { pageLimitHit: true }).code).toBe(1)
  })

  it('the Medusa side: an order the OS never got alerts; all of them there is OK with the count', () => {
    const one = [order(1, { invoiceNumber: 'E-1' })]
    const missing = run(one, { medusaIds: ['order_1', 'order_9'] })
    expect(missing.code).toBe(1)
    expect(missing.out).toMatch(/a Medusa 1 rendelessel tobbet ad az ablakra, mint az OS listaja/)
    expect(run(one, { medusaIds: ['order_1'] }).out).toMatch(/^OK .*1 rendeles \(Medusa 1\)/)
  })

  it('a paid order without an invoice after 6 hours is a warning, not an alert', () => {
    const r = run([order(1, { createdAt: minutesBefore(7 * 60), payment: { method: 'Stripe', state: 'CAPTURED' } }, { status: 'sent', at: minutesBefore(7 * 60) })])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/FIGYELEM: #1: fizetve, de 6 ora utan sincs szamlaja/)
  })

  it('the line names no customer', () => {
    const r = run([order(1, {}, { status: 'failed', at: minutesBefore(60) })])
    expect(r.out).not.toMatch(/Teszt Elek|elek@example\.test/)
  })

  it('no confirmation of its own: the pickup half of a mixed cart and a split-off order are not asked; the shipped half still is', () => {
    const pickupHalf = order(7, { relatedOrder: { id: 'order_8', role: 'parent' } }, null)
    expect(run([pickupHalf]).out).toMatch(/^OK T10/)
    const shippedHalf = order(8, { relatedOrder: { id: 'order_7', role: 'pickup' } }, null)
    expect(run([shippedHalf]).out).toMatch(/^RIASZT .*#8: a rendeles-visszaigazolo level nincs 60 perc utan/)
    const splitOff = order(9, {}, null)
    splitOff.detail = { ...splitOff.detail, split: { from: { id: 'order_6', displayId: 6 }, into: [] } } as never
    expect(run([splitOff]).out).toMatch(/^OK T10/)
    const splitParent = order(6, {}, null)
    splitParent.detail = { ...splitParent.detail, split: { from: null, into: [{ id: 'order_9', displayId: 9 }] } } as never
    expect(run([splitParent]).out).toMatch(/^RIASZT .*#6: a rendeles-visszaigazolo level nincs/)
  })

  it('an unreadable stuck-mail list is named, and the rest of the verdict still runs: exit 2 without an alert, 1 with one', () => {
    const outbox = { outbox: { unreadable: '/webshop-mail-outbox: HTTP 403' } }
    const quiet = run([order(5)], outbox)
    expect(quiet.code).toBe(2)
    expect(quiet.out).toMatch(/^NEM MERHETO T10 TESZT 24 ora \(reszben\): .*elakadt \?.* \| NEM MERT: elakadt levelek \(\/webshop-mail-outbox: HTTP 403\)/)
    const alerting = run([order(5, {}, { status: 'failed', at: minutesBefore(60) })], outbox)
    expect(alerting.code).toBe(1)
    expect(alerting.out).toMatch(/^RIASZT .*#5: a rendeles-visszaigazolo level NEM ment ki .* \| NEM MERT: elakadt levelek/)
  })

  it('--elakadt-nelkul on sample data: a stuck count is not judged, an alert still alerts (1), a clean window is OK (0)', () => {
    const quiet = run([order(5)], { outbox: { count: 3 } }, ['--elakadt-nelkul'])
    expect(quiet.code, quiet.out).toBe(0)
    expect(quiet.out).toMatch(/KIHAGYVA: elakadt levelek \(--elakadt-nelkul\)/)
    const alerting = run([order(5, {}, { status: 'failed', at: minutesBefore(60) })], {}, ['--elakadt-nelkul'])
    expect(alerting.code).toBe(1)
    expect(alerting.out).toMatch(/^RIASZT .*#5: a rendeles-visszaigazolo level NEM ment ki .*KIHAGYVA: elakadt levelek/)
  })

  it('an unreadable sample is exit 2, not OK or RIASZT', () => {
    const r = spawnSync('python3', [SCRIPT, '--minta', join(dir, 'nincs.json')], { encoding: 'utf8' })
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO/)
  })
})

describe('the live path against a stand-in OS', () => {
  let server: Server
  let base = ''
  const calls: string[] = []
  let loginStatus = 200
  let outboxStatus = 200
  // the live path measures its window from the REAL clock: an order dated from the fixed NOW falls out of it a day later
  const liveOrder = () => order(5, { createdAt: new Date(Date.now() - 60 * 60_000).toISOString() })
  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`)
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/auth/login/password') {
        res.statusCode = loginStatus
        res.setHeader('Set-Cookie', 'session=x; Path=/')
        return res.end('{}')
      }
      if (req.url?.startsWith('/webshop-orders?')) return res.end(JSON.stringify({ items: [liveOrder().item] }))
      if (req.url === '/webshop-orders/order_5') return res.end(JSON.stringify(liveOrder().detail))
      if (req.url === '/webshop-mail-outbox') {
        res.statusCode = outboxStatus
        return res.end(JSON.stringify(outboxStatus === 200 ? { count: 0 } : { message: 'Forbidden' }))
      }
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server.close())

  // execFile, not spawnSync: a synchronous child would block this process, and the stand-in server here could not answer it
  const live = (extra: string[] = []) => {
    const pw = join(dir, 'jelszo')
    writeFileSync(pw, 'titok')
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) =>
      execFile(
        'python3',
        [SCRIPT, ...extra],
        { env: { ...process.env, OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: pw, OS_FLOTTA_EMAIL: 'flotta@example.test' } },
        (error, stdout, stderr) => resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr }),
      ),
    )
  }

  it('logs in first, then only GETs its routes, and writes nothing', async () => {
    calls.length = 0
    loginStatus = 200
    const r = await live()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(calls[0]).toBe('POST /auth/login/password')
    expect(calls.slice(1).every((c) => c.startsWith('GET '))).toBe(true)
    expect(calls.slice(1).map((c) => c.split('?')[0])).toEqual(['GET /webshop-orders', 'GET /webshop-orders/order_5', 'GET /webshop-mail-outbox'])
  })

  it('a stuck-mail list the account may not read (403) does not stop the verdict: exit 2, the line says what was not measured', async () => {
    loginStatus = 200
    outboxStatus = 403
    const r = await live()
    outboxStatus = 200
    expect(r.status, r.stdout + r.stderr).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO T10 ELES 24 ora \(reszben\): 1 rendeles .* NEM MERT: elakadt levelek \(\/webshop-mail-outbox: HTTP 403\)/)
  })

  it('--elakadt-nelkul: the stuck-mail list is not even asked, the line says it was skipped, and the exit is 0 or 1, never 2 for it', async () => {
    calls.length = 0
    loginStatus = 200
    outboxStatus = 403
    const r = await live(['--elakadt-nelkul'])
    outboxStatus = 200
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(calls.map((c) => c.split('?')[0])).not.toContain('GET /webshop-mail-outbox')
    expect(r.stdout).toMatch(/^OK T10 ELES 24 ora: .*elakadt - \| KIHAGYVA: elakadt levelek \(--elakadt-nelkul\)/)
    expect(r.stdout).not.toMatch(/NEM MERT/)
  })

  it('a refused login is exit 2', async () => {
    loginStatus = 401
    const r = await live()
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/NEM MERHETO .*OS belepes: HTTP 401/)
  })
})
