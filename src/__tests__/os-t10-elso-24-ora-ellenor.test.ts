// scripts/os-t10-elso-24-ora-ellenor.py (switchover plan T10, acrobot 77337): the first hours after the switchover in one line.
// WHAT TURNS THIS RED: an order whose own mail failed, or is missing after 10 minutes, answered OK (or one still inside the 10 minutes
// answered RIASZT); the pickup half of a mixed cart or a split-off order asked for a confirmation of its own (they have none by design);
// an unreadable stuck-mail list hiding the rest of the verdict, or answered OK; a mail that went to the collector answered OK on the live shop (or RIASZT on the test shop, where collecting is the
// rule); a shipped card order that was not charged, or a failed card payment on an open order, answered OK (or a canceled payment of an
// order closed as unsuccessful answered RIASZT); a stuck mail, a cut list or a Medusa order the OS never got answered OK; a paid order
// without an invoice answered RIASZT instead of a warning; an unreadable source answered OK or RIASZT instead of exit 2; a name or an
// e-mail address in the line; the live path not logging in first, reading anything else than its routes, or writing.
// AND (barracuda, #552): a secret taken along a redirect; text anybody can send (a CSP directive, a time) written into the line.
// AND (acrobot 78759): card money with no order answered OK; a part of it that could not be asked, or an answer without a number, read
// as zero; a switch that is not set, or a shop that does not know the route yet, silently left out of the line; a CSP report raising an
// alert (anybody can post one); the two secrets sent to the wrong side, or the storefront access sent without https.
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
    expect(r.out).toMatch(/ \| NEM FEDI: rendeles nelkuli fizetes \(az OS meg nem mondja\); CSP-jelentesek \(nincs kirakat-cim vagy hozzaferes\)$/)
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

  it('shipped and never charged: seen two weeks back on the list row, whatever the window; given back is not uncharged', () => {
    const shipped = (n: number, hours: number, state: string, method = 'Stripe') =>
      order(n, { createdAt: minutesBefore(hours * 60), status: { code: 'out_for_delivery' }, payment: { method, state } })
    const r = run([shipped(1, 60, 'AUTHORIZED'), shipped(2, 13 * 24, 'CANCELED'), shipped(3, 15 * 24, 'AUTHORIZED'), shipped(4, 60, 'CAPTURED')])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^RIASZT T10 TESZT 24 ora: #1: kartyas rendeles out_for_delivery allapotban, de a kartya NINCS terhelve \(AUTHORIZED\); #2: [^;|]* \| 0 rendeles /)
    expect(run([shipped(5, 60, 'REFUNDED'), shipped(6, 2, 'PARTIALLY_REFUNDED'), shipped(7, 60, 'AWAITING', 'Utánvét')]).code).toBe(0)
  })

  it('a stuck mail and a cut list alert; an older part that could not be read is only a remark', () => {
    expect(run([], { outbox: { count: 2 } }).out).toMatch(/^RIASZT .*elakadt level az OS-ben: 2/)
    expect(run([], { truncated: true }).code).toBe(1)
    const older = run([], { olderCut: true })
    expect([older.code, /FIGYELEM: a kiszallitott, nem terhelt rendeleseket nem tudta 14 napra visszanezni/.test(older.out)]).toEqual([0, true])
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

  const none = { found: [], unread: 0, truncated: false }
  const held = { status: 'requires_capture', at: '2026-12-21T15:00:00.000Z', amount: 4700, currency: 'huf' }

  it('card money with no order alerts, with the amount and whether it is taken or held; none of it is said as 0', () => {
    const r = run([], { unmatched: { ...none, found: [held, { ...held, status: 'succeeded', amount: 1000 }] } })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^RIASZT .*rendeles nelkuli fizetes: 4700 HUF zarolva, a kosar fizetesenek kezdete 2026-12-21T15:00Z/)
    expect(r.out).toMatch(/rendeles nelkuli fizetes: 1000 HUF terhelve/)
    // the two harmless reasons stand next to the alert, once
    expect(r.out.match(/lehet egy epp most fizeto vevo is, egyetlen riasztasnal a kovetkezo futast is nezd meg; a Stripe-ban kezzel visszateritett fizetes az ablak vegeig riaszt/g)).toHaveLength(1)
    const quiet = run([], { unmatched: none })
    expect(quiet.code).toBe(0)
    expect(quiet.out).not.toMatch(/epp most fizeto/)
    expect(quiet.out).toMatch(/; rendeles nelkuli fizetes 0 \(az utolso 72 oraban megnyitott fizetesekbol\) \| NEM FEDI: CSP-jelentesek/)
  })

  it('a part that could not be asked is not a zero: exit 2 and named; next to a found one the alert stays', () => {
    const unread = run([], { unmatched: { ...none, unread: 2 } })
    expect(unread.code).toBe(2)
    expect(unread.out).toMatch(/NEM MERT: rendeles nelkuli fizetes egy resze \(2 fizetesre nem jott valasz\)/)
    expect(run([], { unmatched: { ...none, truncated: true } }).code).toBe(2)
    expect(run([], { unmatched: { unreadable: '/admin/x: HTTP 401' } }).out).toMatch(/^NEM MERHETO .*NEM MERT: rendeles nelkuli fizetes \(\/admin\/x: HTTP 401\)/)
    expect(run([], { unmatched: { found: [held], unread: 1, truncated: false } }).code).toBe(1)
  })

  it('a shop that does not know the routes yet is named as not covered, without exit 2', () => {
    const r = run([], { unmatched: { old: true }, csp: { old: true } })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/NEM FEDI: rendeles nelkuli fizetes \(az OS meg nem mondja\); CSP-jelentesek \(a kirakat meg nem mondja\)$/)
  })

  it('CSP: an enforced block is a warning, a report-only one just a number; both say since when', () => {
    const csp = { enforced: 0, reportOnly: 12, since: '2026-12-21T05:30:00.000Z', enforcedBy: {} }
    const quiet = run([], { unmatched: none, csp })
    expect(quiet.code).toBe(0)
    expect(quiet.out).toMatch(/CSP-jelentes 0 letiltott, 12 csak jelentett \(2026-12-21T05:30Z ota\)$/)
    const blocked = run([], { csp: { ...csp, enforced: 3, enforcedBy: { 'frame-src': 3 } } })
    expect(blocked.code).toBe(0)
    expect(blocked.out).toMatch(/^OK .*FIGYELEM: a kirakat CSP-szabalya letiltott valamit \(frame-src\)/)
    expect(run([], { csp: { unreadable: '/api/csp-jelentes: HTTP 401' } }).code).toBe(2)
  })

  it('text anybody can send never reaches the line: a made-up directive is a number, a time that is not one is not printed', () => {
    const names = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`kitalalt-${i}\nRIASZT hamis`, 2]))
    const r = run([], { csp: { enforced: 1201, reportOnly: 0, since: 'RIASZT hamis\n', enforcedBy: { ...names, 'img-src': 1 } } })
    expect(r.code).toBe(0)
    expect(r.out).not.toMatch(/hamis|kitalalt/)
    expect(r.out.split('\n')).toHaveLength(1)
    expect(r.out).toMatch(/letiltott valamit \(img-src, egyeb nev alatt 1200\)/)
    expect(r.out).toMatch(/\(ismeretlen idopont ota\)/)
    const pay = run([], { unmatched: { ...none, found: [{ status: 'succeeded', at: 'hamis\n', amount: 'hamis', currency: 'huf' }, { ...held, currency: 'hamis\n' }] } })
    expect(pay.out).not.toMatch(/hamis/i)
    expect(pay.out).toMatch(/fizetes: ismeretlen osszeg terhelve, a kosar fizetesenek kezdete ismeretlen idopont/)
  })

  it('many payments without an order: five written out, the rest a number; the line says how far back it asked: 72 hours at least, 168 at most', () => {
    const r = run([], { unmatched: { ...none, found: Array.from({ length: 12 }, () => held) } })
    expect(r.out.match(/4700 HUF/g)).toHaveLength(5)
    expect(r.out).toMatch(/es meg 7 rendeles nelkuli fizetes/)
    for (const [hours, asked] of [['6', 72], ['24', 72], ['72', 72], ['100.5', 101], ['200', 168]] as const)
      expect(run([], { unmatched: none }, ['--orak', hours]).out).toContain(`rendeles nelkuli fizetes 0 (az utolso ${asked} oraban megnyitott fizetesekbol)`)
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
  let health: { status: number; body: unknown } = { status: 200, body: { stuck: 0 } }
  // an OS from before the two questions (404) is the starting state
  let unmatched: { status: number; body: unknown } = { status: 404, body: {} }
  let orderIds: { status: number; body: unknown } = { status: 404, body: {} }
  let csp: { status: number; body: unknown } = { status: 405, body: {} }
  let placedAfterTheList = false
  const auths: Record<string, string | undefined> = {}
  /** The list's pages, when a test needs its own; each row as [number, hours since it was placed]. */
  let list: { pages: [number, number][][]; truncated: boolean } | null = null
  // the live path measures its window from the REAL clock: an order dated from the fixed NOW falls out of it a day later
  const liveOrder = () => order(5, { createdAt: new Date(Date.now() - 60 * 60_000).toISOString() })
  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`)
      const answer = (a: { status: number; body: unknown }) => {
        res.statusCode = a.status
        auths[req.url!.split('?')[0]] = req.headers.authorization
        return res.end(JSON.stringify(a.body))
      }
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/auth/login/password') {
        res.statusCode = loginStatus
        res.setHeader('Set-Cookie', 'session=x; Path=/')
        return res.end('{}')
      }
      if (req.url?.startsWith('/webshop-orders?') && list) {
        const rows = list.pages[Number(new URL(req.url, base).searchParams.get('page')) - 1] ?? []
        const items = rows.map(([n, hours]) => order(n, { createdAt: new Date(Date.now() - hours * 3600_000).toISOString() }).item)
        return res.end(JSON.stringify({ items, truncated: list.truncated }))
      }
      if (list && /^\/webshop-orders\/order_\d+$/.test(req.url ?? '')) return res.end(JSON.stringify(liveOrder().detail))
      if (req.url?.startsWith('/webshop-orders?')) {
        res.end(JSON.stringify({ items: [liveOrder().item] }))
        // an order placed after the list was read: from here on the shop knows one more
        if (placedAfterTheList) orderIds = { status: 200, body: { ids: ['order_5', 'order_6'] } }
        return
      }
      if (req.url === '/webshop-orders/order_5') return res.end(JSON.stringify(liveOrder().detail))
      if (req.url === '/health/webshop-mail-outbox') return answer(health)
      if (req.url?.startsWith('/health/webshop-unmatched-payments?')) return answer(unmatched)
      if (req.url?.startsWith('/health/webshop-order-ids?')) return answer(orderIds)
      if (req.url === '/api/csp-jelentes') return answer(csp)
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
  const live = (extra: string[] = [], env: Record<string, string> = {}) => {
    const pw = join(dir, 'jelszo')
    writeFileSync(pw, 'titok')
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) =>
      execFile(
        'python3',
        [SCRIPT, ...extra],
        { env: { ...process.env, OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: pw, OS_FLOTTA_EMAIL: 'flotta@example.test', KIRAKAT_BASE: '', ...env } },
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
    expect(calls.slice(1).map((c) => c.split('?')[0])).toEqual(['GET /health/webshop-order-ids', 'GET /webshop-orders', 'GET /webshop-orders/order_5', 'GET /health/webshop-mail-outbox', 'GET /health/webshop-unmatched-payments'])
  })

  it('reads the list two weeks back, asks the detail of the window only, and a list cut below the window is not an alert', async () => {
    const page = (from: number, hours: number): [number, number][] => Array.from({ length: 100 }, (_, i) => [from + i, hours])
    const asked = async (pages: [number, number][][], truncated: boolean) => {
      list = { pages, truncated }
      calls.length = 0
      const r = await live()
      list = null
      return { code: r.status, lists: calls.filter((c) => c.includes('?view=all')).length, details: calls.filter((c) => /order_\d+$/.test(c)).length, out: r.stdout }
    }
    const whole = await asked([[[1, 1], ...page(100, 30).slice(1)], page(200, 200), page(300, 340), page(400, 400)], true)
    expect(whole).toMatchObject({ code: 0, lists: 3, details: 1 })
    expect(whole.out).not.toMatch(/CSONKA|visszanezni/)
    const short = await asked([[[1, 1], [2, 30]]], true)
    expect(short).toMatchObject({ code: 0, lists: 1, details: 1 })
    expect(short.out).toMatch(/nem tudta 14 napra visszanezni/)
    const cut = await asked([[[1, 1], [2, 2]]], true)
    expect(cut).toMatchObject({ code: 1, details: 2 })
    expect(cut.out).toMatch(/CSONKA: az ablakbol hianyozhat rendeles/)
  })

  it('a stuck-mail list the account may not read (403) does not stop the verdict: exit 2, the line says what was not measured', async () => {
    loginStatus = 200
    outboxStatus = 403
    health = { status: 404, body: {} }
    const r = await live()
    outboxStatus = 200
    health = { status: 200, body: { stuck: 0 } }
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
    expect(calls.filter((c) => c.includes('webshop-mail-outbox'))).toEqual([])
    expect(r.stdout).toMatch(/^OK T10 ELES 24 ora: .*elakadt - \| KIHAGYVA: elakadt levelek \(--elakadt-nelkul\)/)
    expect(r.stdout).not.toMatch(/NEM MERT/)
  })

  it('the stuck mails come from the count-only route; an answer without a number, or a 503, is not a zero', async () => {
    loginStatus = 200
    health = { status: 200, body: { stuck: 3 } }
    expect((await live()).stdout).toMatch(/^RIASZT .*elakadt level az OS-ben: 3/)
    for (const bad of [{ status: 200, body: {} }, { status: 200, body: { stuck: '0' } }, { status: 503, body: {} }]) {
      health = bad
      calls.length = 0
      const r = await live()
      expect(r.status, r.stdout).toBe(2)
      expect(r.stdout).toMatch(/NEM MERT: elakadt levelek \(\/health\/webshop-mail-outbox: /)
      // only a 404 (an older OS) falls back to the list
      expect(calls).not.toContain('GET /webshop-mail-outbox')
    }
    health = { status: 200, body: { stuck: 0 } }
  })

  it('the shop through the OS and the storefront with its own access: what they say is in the line', async () => {
    loginStatus = 200
    const access = join(dir, 'hozzaferes')
    writeFileSync(access, 'nev:jelszo\n')
    const env = { KIRAKAT_BASE: base, KIRAKAT_HOZZAFERES: access }
    const basic = (t: string) => `Basic ${Buffer.from(t).toString('base64')}`

    // an older OS and storefront: said, no exit 2
    const old = await live([], env)
    expect(old.status, old.stdout).toBe(0)
    expect(old.stdout).toMatch(/NEM FEDI: rendeles nelkuli fizetes \(az OS meg nem mondja\); CSP-jelentesek \(a kirakat meg nem mondja\)/)

    unmatched = {
      status: 200,
      body: { hours: 72, unmatched: [{ payment_intent: 'pi_1', status: 'requires_capture', session_created_at: '2026-12-21T15:00:00.000Z', amount: 4700, currency: 'huf' }], unread: 0, truncated: false },
    }
    csp = { status: 200, body: { since: '2026-12-21T05:30:00.000Z', enforced: { total: 1, by_directive: { 'frame-src': 1 } }, report_only: { total: 2, by_directive: {} } } }
    calls.length = 0
    const r = await live(['--orak', '1.5'], env)
    expect(r.status, r.stdout).toBe(1)
    expect(r.stdout).toMatch(/rendeles nelkuli fizetes: 4700 HUF zarolva/)
    expect(r.stdout).toMatch(/CSP-jelentes 1 letiltott, 2 csak jelentett/)
    expect(r.stdout).not.toMatch(/NEM FEDI|jelszo/)
    expect(calls).toContain('GET /health/webshop-unmatched-payments?hours=72&grace_minutes=30')
    expect(auths['/api/csp-jelentes']).toBe(basic('nev:jelszo'))

    // an answer in another shape is not a zero
    unmatched = { status: 200, body: { unmatched: ['x'], unread: 0, truncated: false } }
    expect((await live([], env)).stdout).toMatch(/^NEM MERHETO .*NEM MERT: rendeles nelkuli fizetes \(.*alakja ismeretlen\)/)
    unmatched = { status: 200, body: { unmatched: [] } }
    csp = { status: 200, body: { status: 'ok' } }
    const odd = await live([], env)
    expect(odd.status, odd.stdout).toBe(2)
    expect(odd.stdout).toMatch(/NEM MERT: rendeles nelkuli fizetes \(.*alakja ismeretlen\); CSP-jelentesek \(.*alakja ismeretlen\)/)

    unmatched = { status: 404, body: {} }
    csp = { status: 405, body: {} }

    // the access goes out over https only
    const plain = await live([], { KIRAKAT_BASE: 'http://kirakat.invalid', KIRAKAT_HOZZAFERES: access })
    expect(plain.stdout).toMatch(/NEM MERT: CSP-jelentesek \(\/api\/csp-jelentes: a cim nem https/)
    const plainOs = await live([], { OS_FLOTTA_BASE: 'http://os.invalid' })
    expect(plainOs.status).toBe(2)
    expect(plainOs.stdout).toMatch(/^NEM MERHETO .*OS belepes: a cim nem https/)
  })

  it('the shop\'s own order list, through the OS: one more order alerts; what cannot be read is said and hides no alert', async () => {
    loginStatus = 200
    orderIds = { status: 200, body: { ids: ['order_5'] } }
    calls.length = 0
    const same = await live()
    expect(same.status, same.stdout).toBe(0)
    expect(same.stdout).toMatch(/^OK .*1 rendeles \(Medusa 1\)/)
    const asked = new URL(calls.find((c) => c.includes('webshop-order-ids'))!.slice(4), base).searchParams.get('since')!
    expect(Math.abs(Date.now() - 24 * 3600_000 - Date.parse(asked))).toBeLessThan(60_000)
    orderIds = { status: 200, body: { ids: ['order_5', 'order_6'] } }
    expect((await live()).stdout).toMatch(/^RIASZT .*a Medusa 1 rendelessel tobbet ad/)
    orderIds = { status: 200, body: { ids: ['order_5'] } }
    placedAfterTheList = true
    const meanwhile = await live()
    placedAfterTheList = false
    expect(meanwhile.status, meanwhile.stdout).toBe(0)
    for (const bad of [{ status: 503, body: {} }, { status: 200, body: {} }, { status: 200, body: { ids: [5] } }]) {
      orderIds = bad
      const r = await live()
      expect(r.status, r.stdout).toBe(2)
      expect(r.stdout).toMatch(/NEM MERT: a bolt sajat rendeleslistaja \(\/health\/webshop-order-ids: /)
    }
    health = { status: 200, body: { stuck: 3 } }
    const both = await live()
    health = { status: 200, body: { stuck: 0 } }
    orderIds = { status: 404, body: {} }
    expect(both.status).toBe(1)
    expect(both.stdout).toMatch(/^RIASZT .*elakadt level az OS-ben: 3.*NEM MERT: a bolt sajat rendeleslistaja/)
  })

  it('a secret follows no redirect: the other address gets no request, and the answer is not measured', async () => {
    loginStatus = 200
    const seen: string[] = []
    const other = createServer((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization}`)
      res.setHeader('Content-Type', 'application/json')
      res.end('{}')
    })
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    const otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
    const paths: string[] = []
    const moved = createServer((req, res) => {
      paths.push(req.url!.split('?')[0])
      res.statusCode = 302
      res.setHeader('Location', otherBase + req.url)
      res.end()
    })
    await new Promise<void>((resolve) => moved.listen(0, '127.0.0.1', resolve))
    const movedBase = `http://127.0.0.1:${(moved.address() as AddressInfo).port}`
    const secret = join(dir, 'titok')
    writeFileSync(secret, 'nev:jelszo\n')
    const r = await live([], { KIRAKAT_BASE: movedBase, KIRAKAT_HOZZAFERES: secret })
    const login = await live([], { OS_FLOTTA_BASE: movedBase })
    other.close()
    moved.close()
    expect(paths).toEqual(['/api/csp-jelentes', '/auth/login/password'])
    expect(seen).toEqual([])
    expect([r.status, login.status], r.stdout).toEqual([2, 2])
    expect(r.stdout).toMatch(/NEM MERT: CSP-jelentesek \(.*HTTP 302\)/)
    expect(login.stdout).toMatch(/OS belepes: HTTP 302/)
  })

  it('a refused login is exit 2', async () => {
    loginStatus = 401
    const r = await live()
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/NEM MERHETO .*OS belepes: HTTP 401/)
  })
})
