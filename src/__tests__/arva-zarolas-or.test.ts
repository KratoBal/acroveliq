// scripts/arva-zarolas-or.py, the hourly guard of card money without an order. WHAT TURNS THIS RED: a payment told on one look only (a
// customer paying just now); one that stands and is not told, or is told every hour; a failed Discord send counted as told; an unmeasured
// hour read as "none"; a lost, damaged or unwritable state file that stays silent; a write to the shop; a name, a card or an odd id in a
// message; the cron line switched on by this change.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPT = join(process.cwd(), 'scripts', 'arva-zarolas-or.py')
const HOUR = 3600
const T0 = 1798270000 // 2026-12-26 06:26:40 UTC
const held = {
  payment_intent: 'pi_3Zarolt00000001', status: 'requires_capture', session_created_at: '2026-12-26T04:12:00.000Z', currency: 'huf', amount_minor: 470000, amount: 4700,
  customer: 'Minta Vevo', email: 'vevo@example.test',
}
const taken = { ...held, payment_intent: 'pi_3Terhelt0000002', status: 'succeeded', amount: 1000 }

describe('arva-zarolas-or.py', () => {
  let server: Server
  let base = ''
  let dir = ''
  let shop: { status: number; body: unknown }
  let discord = 200
  const asked: string[] = []
  const posts: string[] = []
  const none = { hours: 168, unmatched: [] as unknown[], unread: 0, truncated: false }

  beforeAll(async () => {
    server = createServer((req, res) => {
      let sent = ''
      req.on('data', (d) => (sent += d))
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json')
        if (req.url?.startsWith('/channels/')) {
          if (discord === 200) posts.push(JSON.parse(sent).content)
          res.statusCode = discord
          return res.end(JSON.stringify(discord === 200 ? { id: '123' } : { message: 'no' }))
        }
        asked.push(`${req.method} ${req.url} ${req.headers.authorization}`)
        res.statusCode = shop.status
        res.end(JSON.stringify(shop.body))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server.close())

  const state = () => join(dir, 'store', 'allapot.json')
  const fleet = () => (existsSync(join(dir, 'uzenetek')) ? readFileSync(join(dir, 'uzenetek'), 'utf-8') : '')
  beforeEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(join(tmpdir(), 'arva-'))
    mkdirSync(join(dir, 'store'))
    writeFileSync(join(dir, 'kulcs'), 'sk_minta\n')
    writeFileSync(join(dir, 'discord.env'), 'DISCORD_BOT_TOKEN=minta\n')
    writeFileSync(join(dir, 'msg.sh'), `#!/bin/bash\n[ -e "${dir}/msg-rossz" ] && exit 1\necho "== $1 $2" >>"${dir}/uzenetek"; cat >>"${dir}/uzenetek"\n`)
    writeFileSync(state(), JSON.stringify({ base, lastGood: T0 - HOUR, blindTold: null, payments: {} }))
    asked.length = posts.length = 0
    discord = 200
    shop = { status: 200, body: none }
  })
  const has = (...unmatched: unknown[]) => (shop = { status: 200, body: { ...none, unmatched } })

  // execFile, not a synchronous child: the stand-in server runs in this process
  const run = (at: number, args: string[] = [], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(
        'python3', [SCRIPT, ...args],
        {
          env: {
            ...process.env, MEDUSA_ADMIN_BASE: base, MEDUSA_ADMIN_KULCS: join(dir, 'kulcs'), ARVA_ZAROLAS_STATE: state(), ARVA_ZAROLAS_MSG: join(dir, 'msg.sh'),
            ARVA_ZAROLAS_NOW: String(at), ALERT_DISCORD_CHANNEL_ID: '42', DISCORD_API_BASE: base, DISCORD_ENV_FILE: join(dir, 'discord.env'), ...env,
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 99) : 0, out: stdout + stderr }),
      ),
    )

  it('nothing found: exit 0, no message, one GET with the shop\'s largest window, and the line says window and grace', async () => {
    const r = await run(T0)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('ablak 168 ora, turelem 30 perc: 0 rendeles nelkuli fizetes')
    expect(asked).toEqual([`GET /admin/stripe-settlement/unmatched-payments?hours=168&grace_minutes=30 Basic ${Buffer.from('sk_minta:').toString('base64')}`])
    expect([posts, fleet()]).toEqual([[], ''])
  })

  it('told at the second look, at least 30 minutes later, then once a day while it stands', async () => {
    has(held)
    expect((await run(T0)).code).toBe(1)
    expect((await run(T0 + 29 * 60)).code).toBe(1)
    expect(posts).toEqual([])
    expect((await run(T0 + HOUR)).code).toBe(1)
    expect(posts).toHaveLength(1)
    for (let h = 2; h <= 24; h++) await run(T0 + h * HOUR)
    expect(posts).toHaveLength(1)
    await run(T0 + 25 * HOUR)
    expect(posts).toHaveLength(2)
    expect(fleet()).toBe('')
  })

  it('a customer who was just paying is never told, and a later one starts its own two looks', async () => {
    has(held)
    await run(T0)
    has()
    expect((await run(T0 + HOUR)).code).toBe(0)
    has(held)
    await run(T0 + 2 * HOUR)
    expect(posts).toEqual([])
    await run(T0 + 3 * HOUR)
    expect(posts).toHaveLength(1)
  })

  it('the message holds the amount, the time and the Stripe id, nothing about the customer, and keeps the channel\'s rules', async () => {
    has(held, taken)
    await run(T0)
    await run(T0 + HOUR)
    expect(posts[0]).toContain('• 4700 HUF, zárolva, a fizetési lépés megnyitva: 2026.12.26 05:12, Stripe azonosító: pi_3Zarolt00000001')
    expect(posts[0]).toContain('• 1000 HUF, terhelve,')
    expect(posts[0]).toContain('A pénz a vevő kártyáján zárolva vagy már terhelve van, de a kosarából nem lett rendelés.')
    expect(posts[0]).toContain('az utolsó 168 órában megnyitott fizetések, 30 perc türelemmel')
    expect(posts[0]).not.toMatch(/Minta|example\.test|sk_minta|—| -- /)
  })

  it('many at once: five written out, the rest a number, and all of them count as told', async () => {
    has(...Array.from({ length: 12 }, (_, i) => ({ ...held, payment_intent: `pi_3Zarolt000000${10 + i}` })))
    await run(T0)
    await run(T0 + HOUR)
    expect(posts[0].match(/Stripe azonosító/g)).toHaveLength(5)
    expect(posts[0]).toContain('12 darab')
    expect(posts[0]).toContain('és még 7')
    await run(T0 + 2 * HOUR)
    expect(posts).toHaveLength(1)
  })

  it('without a channel, or when Discord refuses, it goes to acrobot; if neither takes it, exit 2 and the next run tells it', async () => {
    has(held)
    await run(T0)
    discord = 500
    writeFileSync(join(dir, 'msg-rossz'), '')
    expect((await run(T0 + HOUR)).code).toBe(2)
    rmSync(join(dir, 'msg-rossz'))
    expect((await run(T0 + 2 * HOUR)).code).toBe(1)
    expect(fleet()).toMatch(/^== acrobot acrobot\n\[ARVA-ZAROLAS\] Rendelés nélküli kártyás fizetés/)
    has(taken)
    await run(T0 + 3 * HOUR, [], { ALERT_DISCORD_CHANNEL_ID: '' })
    await run(T0 + 4 * HOUR, [], { ALERT_DISCORD_CHANNEL_ID: '' })
    expect(fleet()).toContain('pi_3Terhelt0000002')
    expect(posts).toEqual([])
  })

  it('an hour it could not measure is exit 2; after three such hours acrobot hears of it once a day, and again after a good one', async () => {
    shop = { status: 503, body: {} }
    expect((await run(T0)).code).toBe(2)
    expect(fleet()).toBe('')
    await run(T0 + 2 * HOUR)
    await run(T0 + 3 * HOUR)
    expect(fleet().match(/HTTP 503/g)).toHaveLength(1)
    has()
    expect((await run(T0 + 4 * HOUR)).code).toBe(0)
    shop = { status: 404, body: {} }
    await run(T0 + 5 * HOUR)
    await run(T0 + 7 * HOUR)
    expect(fleet()).toContain('a bolt meg nem ismeri a kerdest (404)')
  })

  it('never measured yet: said at the first run, not three hours later', async () => {
    writeFileSync(state(), JSON.stringify({ base, lastGood: null, blindTold: null, payments: {} }))
    const r = await run(T0, [], { MEDUSA_ADMIN_KULCS: join(dir, 'nincs-ilyen') })
    expect([r.code, r.out.includes('a Medusa-kulcs fajlja nem olvashato')]).toEqual([2, true])
    expect(fleet()).toContain('meg egy teljes meres sem volt')
    expect(asked).toEqual([])
  })

  it('a partial answer is not a good measurement: what was found is told, what vanished from it is not forgotten', async () => {
    has(held)
    await run(T0)
    shop = { status: 200, body: { ...none, unread: 1 } }
    const r = await run(T0 + HOUR)
    expect([r.code, r.out.includes('1 fizetesre a Stripe nem adott valaszt')]).toEqual([2, true])
    shop = { status: 200, body: { ...none, unmatched: [held], truncated: true } }
    expect((await run(T0 + HOUR + 60)).code).toBe(2)
    expect(posts).toHaveLength(1)
  })

  it('an answer that does not say what it could not read is not a zero', async () => {
    for (const body of [{ unmatched: [], truncated: false }, { unmatched: [], unread: 0 }, { unread: 0, truncated: false }, []]) {
      shop = { status: 200, body }
      const r = await run(T0)
      expect([r.code, r.out.includes('a valasz alakja ismeretlen')], JSON.stringify(body)).toEqual([2, true])
    }
  })

  it('an odd id is unmeasured and never printed', async () => {
    has({ ...held, payment_intent: 'pi_x\nhamis sor' })
    const r = await run(T0)
    expect(r.code).toBe(2)
    expect(r.out).toContain('1 talalatnak nincs ertelmes azonositoja')
    expect(r.out + fleet()).not.toContain('hamis')
  })

  it('the state file missing, damaged or another shop\'s: exit 3 and a message, once, and the guard goes on with a new one', async () => {
    for (const [prepare, says] of [
      [() => rmSync(state()), 'nincs allapotfajl'],
      [() => writeFileSync(state(), '{"base": "x'), 'serult'],
      [() => writeFileSync(state(), JSON.stringify({ base, lastGood: 'tegnap', blindTold: null, payments: {} })), 'serult'],
      [() => writeFileSync(state(), JSON.stringify({ base: 'https://masik.example', lastGood: T0, blindTold: null, payments: {} })), 'masik bolte'],
    ] as const) {
      prepare()
      rmSync(join(dir, 'uzenetek'), { force: true })
      expect((await run(T0)).code, says).toBe(3)
      expect(fleet()).toContain(says)
      expect((await run(T0 + HOUR)).code).toBe(0)
    }
  })

  // root writes anywhere, so there the folder's mode says nothing
  it.skipIf(process.getuid?.() === 0)('a state that cannot be written never hides a payment: told at once, exit 3 every time', async () => {
    has(held)
    chmodSync(join(dir, 'store'), 0o500)
    try {
      expect((await run(T0)).code).toBe(3)
      expect((await run(T0 + HOUR)).code).toBe(3)
    } finally {
      chmodSync(join(dir, 'store'), 0o700)
    }
    expect(posts).toHaveLength(2)
    expect(fleet()).toContain('nem irhato')
  })

  it('--nem-kuld: one look, everything on the screen, nothing sent and nothing written', async () => {
    has(held)
    rmSync(state())
    const r = await run(T0, ['--nem-kuld', '--orak', '72'])
    expect([r.code, r.out.includes('pi_3Zarolt00000001'), existsSync(state()), posts, fleet()]).toEqual([1, true, false, [], ''])
    expect(asked[0]).toContain('hours=72')
  })

  it('the cron line is ready but switched off: acrobot turns it on when the shop opens', () => {
    const lines = readFileSync(join(process.cwd(), 'scripts', 'crontab', 'marveen.cron'), 'utf-8').split('\n').filter((l) => l.includes('/scripts/arva-zarolas-or.py'))
    expect(lines).toEqual([
      '#KIKAPCSOLVA 45 * * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 MEDUSA_ADMIN_BASE=https://commerce.acropora.hu MEDUSA_ADMIN_KULCS=/home/marveen/marveen/store/.medusa-admin-key-prod /usr/bin/python3 /home/marveen/marveen/scripts/arva-zarolas-or.py >>/home/marveen/marveen/store/arva-zarolas-or.log 2>&1',
    ])
    expect(statSync(SCRIPT).mode & 0o100).not.toBe(0)
  })
})
