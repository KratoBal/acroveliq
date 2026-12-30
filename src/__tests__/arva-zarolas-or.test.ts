// scripts/arva-zarolas-or.py, the hourly guard of card money without an order. WHAT TURNS THIS RED: a payment told on one look only (a
// customer paying just now); one that stands and is not told, or is told every hour; a failed Discord send counted as told; an unmeasured
// hour, a connection cut without an answer or an unexpected failure read as "none"; a lost, damaged or unwritable state file that stays silent; a write to the shop; a name, a card or an odd id in a
// message; the cron line changed in anything but its switch.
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
  let shop: { status: number; body: unknown; cut?: 'before' | 'during' }
  let discord = 200
  let login = 200
  /** Set when the OS answers another window than the asked one. */
  let shift = 0
  const logins: unknown[] = []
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
        if (req.url === '/auth/login/password') {
          logins.push(JSON.parse(sent))
          if (!login) return void req.socket.destroy()
          res.statusCode = login
          res.setHeader('Set-Cookie', 'session=x; Path=/')
          return res.end('{}')
        }
        asked.push(`${req.method} ${req.url} ${req.headers.cookie}`)
        if (shop.cut === 'before') return void req.socket.destroy()
        if (shop.cut === 'during') return void (res.writeHead(200, { 'Content-Length': 999 }), res.write('{"unmatched":[', () => req.socket.destroy()))
        res.statusCode = shop.status
        // the OS says which window it measured
        const { body } = shop
        const says = body && !Array.isArray(body) && 'hours' in (body as object) ? { ...(body as object), hours: Number(new URL(req.url!, base).searchParams.get('hours')) + shift } : body
        res.end(JSON.stringify(says))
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
    writeFileSync(join(dir, 'jelszo'), 'titok_minta\n')
    writeFileSync(join(dir, 'discord.env'), 'DISCORD_BOT_TOKEN=minta\n')
    writeFileSync(join(dir, 'msg.sh'), `#!/bin/bash\n[ -e "${dir}/msg-rossz" ] && exit 1\necho "== $1 $2" >>"${dir}/uzenetek"; cat >>"${dir}/uzenetek"\n`)
    writeFileSync(state(), JSON.stringify({ base, lastGood: T0 - HOUR, blindTold: null, payments: {} }))
    asked.length = posts.length = logins.length = 0
    discord = login = 200
    shift = 0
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
            ...process.env, OS_FLOTTA_BASE: base, OS_FLOTTA_EMAIL: 'flotta@example.test', OS_FLOTTA_JELSZO: join(dir, 'jelszo'), ARVA_ZAROLAS_STATE: state(), ARVA_ZAROLAS_MSG: join(dir, 'msg.sh'),
            ARVA_ZAROLAS_NOW: String(at), ALERT_DISCORD_CHANNEL_ID: '42', DISCORD_API_BASE: base, DISCORD_ENV_FILE: join(dir, 'discord.env'), ...env,
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 99) : 0, out: stdout + stderr }),
      ),
    )

  it('nothing found: exit 0, no message, one login and one GET with the shop\'s largest window, and the line says window and grace', async () => {
    const r = await run(T0)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('ablak 168 ora, turelem 30 perc: 0 rendeles nelkuli fizetes')
    expect(logins).toEqual([{ email: 'flotta@example.test', password: 'titok_minta' }])
    expect(asked).toEqual(['GET /health/webshop-unmatched-payments?hours=168&grace_minutes=30 session=x'])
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
    expect(posts[0]).not.toMatch(/Minta|example\.test|titok_minta|—| -- /)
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
    expect(fleet()).toContain('az OS meg nem ismeri a kerdest (404)')
  })

  it('a connection cut before or in the middle of the answer is an unmeasured hour like any other, not a found payment', async () => {
    for (const cut of ['before', 'during'] as const) {
      writeFileSync(state(), JSON.stringify({ base, lastGood: T0 - HOUR, blindTold: null, payments: {} }))
      rmSync(join(dir, 'uzenetek'), { force: true })
      shop = { status: 200, body: none, cut }
      const r = await run(T0)
      expect([r.code, r.out.includes('NEM MERT: /health/webshop-unmatched-payments: ')], cut + r.out).toEqual([2, true])
      expect(fleet()).toBe('')
      expect((await run(T0 + 2 * HOUR)).code).toBe(2)
      expect(fleet(), cut).toContain('3 oraja nincs teljes meres')
    }
  })

  it('a password file that is not text is unmeasured; anything nobody thought of reaches acrobot by its type, exit 2', async () => {
    writeFileSync(join(dir, 'jelszo'), Buffer.from([0xff, 0xfe, 0x00]))
    expect((await run(T0)).out).toContain('a jelszofajl nem olvashato (UnicodeDecodeError)')
    expect(fleet()).toBe('')
    const r = await run(T0, [], { ARVA_ZAROLAS_NOW: 'nem szam' })
    expect(r.code, r.out).toBe(2)
    expect(fleet()).toMatch(/varatlan hibaval leallt: ValueError \(arva-zarolas-or\.py:\d+\)/)
    expect(fleet()).not.toContain('nem szam')
    rmSync(join(dir, 'uzenetek'))
    expect((await run(T0, ['--nem-kuld'], { ARVA_ZAROLAS_NOW: 'nem szam' })).code).toBe(2)
    expect(fleet()).toBe('')
  })

  it('an empty time zone file does not take the message with it: the time is said in UTC', async () => {
    mkdirSync(join(dir, 'zona', 'Europe'), { recursive: true })
    writeFileSync(join(dir, 'zona', 'Europe', 'Budapest'), '')
    has(held)
    await run(T0)
    await run(T0 + HOUR, [], { PYTHONTZPATH: join(dir, 'zona') })
    expect(posts[0]).toContain('a fizetési lépés megnyitva: 2026.12.26 04:12 UTC')
  })

  it('in the last two hours of the window one look is enough, and once', async () => {
    const opened = (h: number) => new Date((T0 - h * HOUR) * 1000).toISOString()
    has({ ...held, session_created_at: opened(165) })
    await run(T0)
    expect(posts).toEqual([])
    has({ ...taken, session_created_at: opened(166.5) })
    await run(T0 + 60)
    expect(posts).toHaveLength(1)
    await run(T0 + HOUR)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toContain('pi_3Terhelt0000002')
  })

  it('never measured yet: said at the first run, not three hours later', async () => {
    writeFileSync(state(), JSON.stringify({ base, lastGood: null, blindTold: null, payments: {} }))
    const r = await run(T0, [], { OS_FLOTTA_JELSZO: join(dir, 'nincs-ilyen') })
    expect([r.code, r.out.includes('a jelszofajl nem olvashato')]).toEqual([2, true])
    expect(fleet()).toContain('meg egy teljes meres sem volt')
    expect([logins, asked]).toEqual([[], []])
  })

  it('a refused login, and an answer for another window, are unmeasured, not a zero', async () => {
    login = 401
    const refused = await run(T0)
    expect([refused.code, refused.out.includes('NEM MERT: OS belepes: HTTP 401'), asked.length]).toEqual([2, true, 0])
    login = 0 // the connection is cut without an answer
    const cut = await run(T0)
    expect([cut.code, cut.out.includes('NEM MERT: OS belepes: '), cut.out.includes('VARATLAN')]).toEqual([2, true, false])
    login = 200
    shift = -144
    const other = await run(T0)
    expect([other.code, other.out.includes('nem a kert ablakot merte')]).toEqual([2, true])
  })

  it('the password goes out over https only, and nothing is asked before it', async () => {
    const r = await run(T0, ['--nem-kuld'], { OS_FLOTTA_BASE: 'http://os.invalid' })
    expect([r.code, r.out.includes('a cim nem https')]).toEqual([2, true])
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
      has(held)
      rmSync(join(dir, 'uzenetek'), { force: true })
      expect((await run(T0)).code, says).toBe(3)
      expect(fleet()).toContain(says)
      expect(fleet()).toContain('latott arva fizetes: 1.')
      has()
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

  // off until the shop opens; acrobot takes the mark away then, and nothing else of the line changes
  it('the cron line is there, whether switched on or still off', () => {
    const lines = readFileSync(join(process.cwd(), 'scripts', 'crontab', 'marveen.cron'), 'utf-8').split('\n').filter((l) => l.includes('/scripts/arva-zarolas-or.py'))
    expect(lines.map((l) => l.replace(/^#KIKAPCSOLVA /, ''))).toEqual([
      '45 * * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /usr/bin/python3 /home/marveen/marveen/scripts/arva-zarolas-or.py >>/home/marveen/marveen/store/arva-zarolas-or.log 2>&1',
    ])
    expect(statSync(SCRIPT).mode & 0o100).not.toBe(0)
  })
})
