// scripts/bolt-el-or.py, the five-minute guard of the open shop. WHAT TURNS THIS RED: one failed round told; two failed rounds in a row not
// told, or told every round; no word at recovery; a failed Discord send counted as told; an outage read as fine: an error page or an empty page
// with HTTP 200, a redirect, a hanging or cut answer, no price, no card payment, a login left on; a sold-out or just deleted product read as an outage; more
// than ten requests, a button or a cart judged by words that can be rewritten in the OS, a related product's button taken for the product's own,
// bad settings or a failure of the guard itself that nobody hears of, a dripping page that holds the guard, a request that is not a GET, a cookie sent back; the storefront's password sent anywhere else; the cron line changed in anything but its switch.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPT = join(process.cwd(), 'scripts', 'bolt-el-or.py')
const T0 = 1798290000 // 2026-12-26 13:00:00 UTC, 14:00 in Budapest
const ROUND = 300
const page = (h1: string, body = '') => `<html><nav>Kosár</nav><h1 class="x"><span>${h1}</span></h1>${body}<script>"Kosárba" <button data-testid="add-product-button" data-elerhetoseg="KAPHATO"> <div data-testid="empty-cart-message"></script></html>`
// as the storefront serves them (measured on the test shop 2026-12-26): the product's own button, a related product's card, the empty cart
const button = (state = 'KAPHATO', words = 'Kosárba') => `<button class="b" data-testid="add-product-button" data-elerhetoseg="${state}">${words}</button>`
const CARD = '<button class="k" data-testid="gyors-kosar">Kosárba</button>'
const EMPTY = '<div class="e" data-testid="empty-cart-message">x</div>'
const product = (name: string, pieces: number) => ({
  handle: name, title: `Teszt ${name}`, variants: [{ manage_inventory: true, inventory_quantity: pieces, calculated_price: { calculated_amount: 1000 } }],
})
type Answer = { status?: number; body?: string; location?: string; hang?: boolean; cut?: boolean; drip?: boolean }

describe('bolt-el-or.py', () => {
  const servers: Server[] = []
  let front = ''
  let store = ''
  let dir = ''
  let discord = 200
  let pages: Record<string, Answer>
  const asked: { side: string; line: string; auth?: string; key?: string; cookie?: string; agent?: string }[] = []
  const posts: string[] = []

  const serve = (side: string) => async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '').split('?')[0]
    if (path.startsWith('/channels/')) {
      let sent = ''
      for await (const d of req) sent += d
      if (discord === 200) posts.push(JSON.parse(sent).content)
      res.statusCode = discord
      return void res.end(JSON.stringify(discord === 200 ? { id: '123' } : { message: 'no' }))
    }
    asked.push({
      side, line: `${req.method} ${path}`, auth: req.headers.authorization, key: req.headers['x-publishable-api-key'] as string | undefined, cookie: req.headers.cookie,
      agent: req.headers['user-agent'],
    })
    const a = pages[path] ?? { status: 404, body: page('404') }
    if (a.hang) return
    res.setHeader('Set-Cookie', '_medusa_cache_id=1')
    if (a.location) res.setHeader('Location', a.location)
    if (a.cut) return void (res.writeHead(200, { 'Content-Length': 9999 }), res.write(a.body ?? 'x', () => req.socket.destroy()))
    if (a.drip) {
      const drops = setInterval(() => res.write('x'), 100)
      return void res.on('close', () => clearInterval(drops))
    }
    res.statusCode = a.status ?? 200
    res.end(a.body ?? '')
  }
  const listen = async (side: string) => {
    const s = createServer((q, r) => void serve(side)(q, r))
    servers.push(s)
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  }
  beforeAll(async () => {
    front = await listen('front')
    store = await listen('store')
  })
  afterAll(() => servers.forEach((s) => (s.closeAllConnections(), s.close())))

  const products = (...list: unknown[]) => (pages['/store/products'] = { body: JSON.stringify({ products: list }) })
  const providers = (...ids: string[]) => (pages['/store/payment-providers'] = { body: JSON.stringify({ payment_providers: ids.map((id) => ({ id, is_enabled: true })) }) })
  const state = () => join(dir, 'store', 'allapot.json')
  const fleet = () => (existsSync(join(dir, 'uzenetek')) ? readFileSync(join(dir, 'uzenetek'), 'utf-8') : '')
  beforeEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(join(tmpdir(), 'bolt-el-'))
    mkdirSync(join(dir, 'store'))
    writeFileSync(join(dir, 'kulcs'), 'KULCS=pk_minta\n')
    writeFileSync(join(dir, 'belepes'), 'vevo\ntitok\n')
    writeFileSync(join(dir, 'discord.env'), 'DISCORD_BOT_TOKEN=minta\n')
    writeFileSync(join(dir, 'msg.sh'), `#!/bin/bash\n[ -e "${dir}/msg-rossz" ] && exit 1\necho "== $1 $2" >>"${dir}/uzenetek"; cat >>"${dir}/uzenetek"\n`)
    asked.length = posts.length = 0
    discord = 200
    pages = {
      '/hu': { body: page('Acropora', '<link href="/_next/static/a.css"><script src="/_next/static/a.js" async></script><a href="/hu/termek/x">x</a><a href="/hu/categories/halak">h</a>') },
      '/_next/static/a.js': { body: 'js' }, '/_next/static/a.css': { body: 'css' }, '/hu/categories/halak': { body: page('Halak') }, '/hu/cart': { body: page('A kosár még üres', EMPTY) },
      '/hu/termek/egy': { body: page('Teszt egy', button() + CARD) }, '/hu/termek/ketto': { body: page('Teszt ketto', button()) },
      '/hu/termek/elfogyott': { body: page('Teszt elfogyott', button('ELFOGYOTT', 'Nincs raktáron') + CARD) },
      '/store/regions': { body: '{"regions":[{"id":"reg_1"}]}' },
    }
    products(product('egy', 3), product('ketto', 1), product('elfogyott', 0))
    providers('pp_acropora_cod', 'pp_stripe_stripe')
  })

  // execFile, not a synchronous child: the stand-in shop runs in this process
  const run = (at: number, args: string[] = [], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string }>((resolve) =>
      execFile(
        'python3', [SCRIPT, ...args],
        {
          env: {
            ...process.env, KIRAKAT_BASE: front, MEDUSA_STORE_BASE: store, MEDUSA_STORE_KULCS: join(dir, 'kulcs'), BOLT_EL_STATE: state(), BOLT_EL_MSG: join(dir, 'msg.sh'), BOLT_EL_NOW: String(at),
            BOLT_EL_TIMEOUT: '2', ALERT_DISCORD_CHANNEL_ID: '42', DISCORD_API_BASE: store, DISCORD_ENV_FILE: join(dir, 'discord.env'), ...env,
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 99) : 0, out: stdout + stderr }),
      ),
    )
  const look = (env = {}) => run(T0, ['--nem-kuld'], env)

  it('a good shop: exit 0, no message, nine GETs, no cookie sent back, and each secret only to its own side', async () => {
    const r = await run(T0, [], { KIRAKAT_HOZZAFERES: join(dir, 'belepes') })
    expect(r.code, r.out).toBe(0)
    expect(asked.map((a) => a.line)).toEqual([
      'GET /hu', 'GET /_next/static/a.js', 'GET /_next/static/a.css', 'GET /hu/categories/halak', 'GET /store/regions', 'GET /store/products', 'GET /hu/termek/egy', 'GET /hu/cart', 'GET /store/payment-providers',
    ])
    for (const a of asked) {
      expect([a.auth, a.key]).toEqual(a.side === 'front' ? [`Basic ${Buffer.from('vevo:titok').toString('base64')}`, undefined] : [undefined, 'pk_minta'])
      expect([a.cookie, a.agent?.startsWith('acropora-bolt-el-or/')]).toEqual([undefined, true])
    }
    expect([posts, fleet()]).toEqual([[], ''])
  })

  it('one failed round is not told; the second is, once, then again after two hours; the recovery is one sentence', async () => {
    pages['/hu/cart'] = { status: 500 }
    expect((await run(T0)).code).toBe(1)
    expect(posts).toEqual([])
    for (let i = 1; i <= 24; i++) await run(T0 + i * ROUND)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toBe('A webshop hibás (127.0.0.1), 14:00 óta. A vevő számára most:\n• nem nyílik meg a kosár (HTTP 500)')
    await run(T0 + 25 * ROUND)
    expect(posts).toHaveLength(2)
    expect(posts[1]).toContain('MÉG MINDIG hibás')
    pages['/hu/cart'] = { body: page('A kosár még üres', EMPTY) }
    expect((await run(T0 + 26 * ROUND)).code).toBe(0)
    await run(T0 + 27 * ROUND)
    expect(posts.slice(2)).toEqual(['A webshop újra rendben (127.0.0.1). A hiba 14:00 és 16:10 között állt fenn.'])
    expect(fleet()).toBe('')
  })

  it('failed, good, failed: never told, and no recovery sentence either', async () => {
    for (const [i, status] of [500, 200, 500, 200].entries()) {
      pages['/hu/cart'] = { status, body: page('A kosár még üres', EMPTY) }
      await run(T0 + i * ROUND)
    }
    expect([posts, fleet()]).toEqual([[], ''])
  })

  it('a Discord that refuses: acrobot gets it; when that fails too it is not counted as told and goes again in the next round', async () => {
    pages['/hu/cart'] = { status: 500 }
    discord = 500
    writeFileSync(join(dir, 'msg-rossz'), '')
    await run(T0)
    expect((await run(T0 + ROUND)).code).toBe(2)
    rmSync(join(dir, 'msg-rossz'))
    expect((await run(T0 + 2 * ROUND)).code).toBe(1)
    expect(fleet()).toContain('== acrobot acrobot\n[BOLT-EL] A webshop hibás')
  })

  // each: what breaks, and the words the alert has to hold
  const broken: [string, () => void, string][] = [
    ['the home page answers 503', () => (pages['/hu'] = { status: 503 }), 'nem nyílik meg a főoldal (HTTP 503)'],
    ['the home page shows no product', () => (pages['/hu'] = { body: page('Acropora') }), 'nem nyílik meg a főoldal (egyetlen termék sincs rajta)'],
    ['a page sends the buyer elsewhere', () => (pages['/hu'] = { status: 307, location: '/karbantartas' }), 'nem nyílik meg a főoldal (HTTP 307)'],
    ['a page hangs', () => (pages['/hu'] = { hang: true }), 'nem nyílik meg a főoldal (nincs válasz)'],
    ['a page is cut in half', () => (pages['/hu/cart'] = { cut: true, body: page('A kosár még üres', EMPTY) }), 'nem nyílik meg a kosár ('],
    ['a page drips and never ends', () => (pages['/hu/cart'] = { drip: true }), 'nem nyílik meg a kosár (nem töltődött le 2 mp alatt)'],
    ['the script file is gone', () => delete pages['/_next/static/a.js'], 'a gombok nem működnek) (HTTP 404)'],
    ['the style file is empty', () => (pages['/_next/static/a.css'] = { body: '' }), 'nem töltődik be az oldal kinézete (üres fájl)'],
    ['the category is the error page with HTTP 200', () => (pages['/hu/categories/halak'] = { body: page('Hiba történt') }), 'nem nyílik meg a kategóriaoldal (a bolt hibaoldala jött)'],
    ['the cart page is another page, though its menu says Kosár', () => (pages['/hu/cart'] = { body: page('A kosár még üres') }), 'nem nyílik meg a kosár (nem a kosár jött)'],
    ['the shop backend is down', () => (pages['/store/regions'] = { status: 502 }), 'a termékek és az árak listája (HTTP 502)'],
    ['no product in the list', () => products(), 'listája (egyetlen termék sincs benne)'],
    ['no price in the list', () => products({ handle: 'egy', title: 'Teszt egy', variants: [{ inventory_quantity: 3 }] }), 'listája (egyetlen terméknek sincs ára)'],
    ['no button on two products in stock', () => (pages['/hu/termek/egy'] = pages['/hu/termek/ketto'] = { body: page('Teszt egy, Teszt ketto', CARD) }), 'nem lehet terméket kosárba tenni a termékoldalon (nincs rajta a termék kosárgombja)'],
    ['the button says sold out on two products in stock, though a card has a Kosárba', () => (pages['/hu/termek/egy'] = pages['/hu/termek/ketto'] = { body: page('Teszt egy, Teszt ketto', button('ELFOGYOTT') + CARD) }), 'gombja nem enged vásárolni (ELFOGYOTT)'],
    ['the button has no state though there is nothing to choose', () => (pages['/hu/termek/egy'] = pages['/hu/termek/ketto'] = { body: page('Teszt egy, Teszt ketto', button().replace(/ data-elerhetoseg="\w+"/, '')) }), 'gombja nem enged vásárolni (nincs állapota)'],
    ['the product page is another product', () => (pages['/hu/termek/egy'] = pages['/hu/termek/ketto'] = { body: page('Más', button()) }), 'termékoldalon (a termék neve nincs a lapon)'],
    ['card payment is not offered', () => providers('pp_acropora_cod'), 'nem lehet bankkártyával fizetni (a bolt nem kínál bankkártyás fizetést)'],
  ]
  it.each(broken)('an outage: %s', async (_, breakIt, words) => {
    breakIt()
    const r = await look()
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain(words)
    expect(asked.length).toBeLessThanOrEqual(10)
    expect(new Set(asked.map((a) => a.line.split(' ')[0]))).toEqual(new Set(['GET']))
  })

  it('a login left on is an outage without the access file', async () => {
    for (const path of Object.keys(pages)) if (!path.startsWith('/store')) pages[path] = { status: 401 }
    expect((await look()).out).toContain('nem nyílik meg a főoldal (HTTP 401)')
  })

  it('no outage: one product deleted since the list was read, or nothing on stock at all', async () => {
    delete pages['/hu/termek/egy']
    expect((await look()).code).toBe(0)
    expect(asked.map((a) => a.line).filter((l) => l.includes('/termek/'))).toEqual(['GET /hu/termek/egy', 'GET /hu/termek/ketto'])
    products(product('elfogyott', 0))
    expect((await look()).code).toBe(0)
  })

  it('no outage: the button and the cart say something else, or a variant has to be chosen first', async () => {
    pages['/hu/cart'] = { body: page('Még semmit sem választottál', EMPTY) }
    pages['/hu/termek/egy'] = { body: page('Teszt egy', button('KAPHATO', 'Megveszem')) }
    const two = product('valtozatos', 2)
    pages['/hu/termek/valtozatos'] = { body: page('Teszt valtozatos', '<button disabled="" data-testid="add-product-button">Válassz változatot</button>') }
    expect((await look()).out).toContain('RENDBEN')
    products({ ...two, variants: [...two.variants, ...two.variants] })
    expect((await look()).out).toContain('RENDBEN')
    expect(asked.map((a) => a.line).filter((l) => l.includes('/termek/'))).toEqual(['GET /hu/termek/egy', 'GET /hu/termek/valtozatos'])
  })

  it('another product each round', async () => {
    await run(T0, ['--nem-kuld'])
    await run(T0 + ROUND, ['--nem-kuld'])
    expect(asked.map((a) => a.line).filter((l) => l.includes('/termek/'))).toEqual(['GET /hu/termek/egy', 'GET /hu/termek/ketto'])
  })

  it('a damaged state file: said with exit 3, and the outage is still told in the next round', async () => {
    writeFileSync(state(), '{"base":')
    pages['/hu/cart'] = { status: 500 }
    expect((await run(T0)).code).toBe(3)
    await run(T0 + ROUND)
    expect(posts).toHaveLength(1)
  })

  it.skipIf(process.getuid?.() === 0)('a state that cannot be written: acrobot is told at once, then twice an hour, with the fault', async () => {
    pages['/hu/cart'] = { status: 500 }
    chmodSync(join(dir, 'store'), 0o500)
    try {
      for (let i = 0; i < 13; i++) expect((await run(T0 + i * ROUND)).code).toBe(3)
    } finally {
      chmodSync(join(dir, 'store'), 0o700)
    }
    expect(fleet().match(/nem irhato/g)).toHaveLength(3)
    expect(fleet()).toContain('nem nyílik meg a kosár')
  })

  it('an answer the guard cannot digest: exit 2 and acrobot hears of it twice an hour, not told as an outage', async () => {
    products({ handle: 'egy', title: 'Teszt egy', variants: ['nem valtozat'] })
    for (let i = 0; i < 6; i++) expect((await run(T0 + i * ROUND)).code).toBe(2)
    expect(fleet().match(/varatlan hiba/g)).toHaveLength(1)
    expect(posts).toEqual([])
  })

  it('--nem-kuld writes no state and sends nothing; bad settings stop with 2 before any request', async () => {
    pages['/hu/cart'] = { status: 500 }
    await look()
    expect([existsSync(state()), posts, fleet()]).toEqual([false, [], ''])
    asked.length = 0
    writeFileSync(join(dir, 'titkos'), 'sk_minta')
    const bad: [string, string][] = [['KIRAKAT_BASE', 'http://shop.acropora.hu'], ['MEDUSA_STORE_BASE', ''], ['MEDUSA_STORE_KULCS', join(dir, 'nincs')], ['MEDUSA_STORE_KULCS', join(dir, 'titkos')]]
    for (const [name, value] of bad) expect((await run(T0, [], { [name]: value })).code).toBe(2)
    expect(asked).toEqual([])
  })

  it('a key file that went away: acrobot hears of it twice an hour, not as an outage, and never under --nem-kuld', async () => {
    const gone = { MEDUSA_STORE_KULCS: join(dir, 'nincs') }
    expect((await run(T0, ['--nem-kuld'], gone)).code).toBe(2)
    expect(fleet()).toBe('')
    for (let i = 0; i < 7; i++) expect((await run(T0 + i * ROUND, [], gone)).code).toBe(2)
    expect(fleet().match(/rossz beallitas.*egy kulcsfajl nem olvashato/g)).toHaveLength(2)
    expect(posts).toEqual([])
  })

  // off until the shop opens; acrobot takes the mark away then, and nothing else of the line changes
  it('the cron line is there, whether switched on or still off', () => {
    const lines = readFileSync(join(process.cwd(), 'scripts', 'crontab', 'marveen.cron'), 'utf-8').split('\n').filter((l) => l.includes('/scripts/bolt-el-or.py'))
    expect(lines.map((l) => l.replace(/^#KIKAPCSOLVA /, ''))).toEqual([
      '*/5 * * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 KIRAKAT_BASE=https://shop.acropora.hu MEDUSA_STORE_BASE=https://commerce.acropora.hu MEDUSA_STORE_KULCS=/home/marveen/marveen/store/.commerce-prod-publishable-key /usr/bin/python3 /home/marveen/marveen/scripts/bolt-el-or.py >>/home/marveen/marveen/store/bolt-el-or.log 2>&1',
    ])
    expect(statSync(SCRIPT).mode & 0o100).not.toBe(0)
  })
})
