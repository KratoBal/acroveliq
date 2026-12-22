// scripts/k21-kivulrol.py (acrobot 77630): the K21 items measurable from outside, over HTTP, one line each.
// WHAT TURNS THIS RED: an open admin UI, an /admin API without a token, a CORS answer that echoes a foreign or localhost Origin (or
// '*'), a missing HSTS or nosniff, a storefront security header missing or doubled, no frame protection, a cookie without Secure or
// SameSite, a dev build marker, a stack trace or an internal path in an error page, the CSP mode against the expected one: any of
// these answered OK; a protected storefront without access answered OK instead of NEM MERT; the access sent to a non-https address
// or printed; anything but GET, HEAD and OPTIONS sent.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'k21-kivulrol.py')

type Setup = {
  adminStatus: number
  corsEcho: string[]
  corsGetEcho: string[]
  backendHeaders: Record<string, string>
  pageHeaders: Record<string, string | string[]>
  cookies: string[]
  homeBody: string
  missingBody: string
  missingStatus: number
  /** the status of the product page /hu/termek/proba-termek (a 3xx is a redirect to elsewhere) */
  productStatus: number
  protectedStorefront: boolean
}
const good = (): Setup => ({
  adminStatus: 404,
  corsEcho: [],
  corsGetEcho: [],
  backendHeaders: { 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff' },
  pageHeaders: {
    'strict-transport-security': 'max-age=31536000',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=()',
    'content-security-policy-report-only': "default-src 'self'",
    'x-frame-options': 'DENY',
  },
  cookies: ['_cache_id=x; Path=/; Secure; HttpOnly; SameSite=Lax'],
  homeBody: '<html><script src="/_next/static/chunks/main.js"></script></html>',
  missingBody: '<html>Nem talalhato</html>',
  missingStatus: 404,
  productStatus: 200,
  protectedStorefront: false,
})
let setup = good()
const methods: string[] = []
const auths: (string | undefined)[] = []
let server: Server
let base = ''
let dir: string

const handler = (req: IncomingMessage, res: ServerResponse) => {
  methods.push(req.method ?? '')
  const url = req.url ?? ''
  // the backend side
  if (url === '/app') return res.writeHead(setup.adminStatus).end('')
  if (url === '/admin/customers') return res.writeHead(401).end('{}')
  if (req.method === 'OPTIONS') {
    const origin = String(req.headers.origin)
    const h: Record<string, string> = {}
    if (setup.corsEcho.includes(origin) || setup.corsEcho.includes('*')) h['access-control-allow-origin'] = setup.corsEcho.includes('*') ? '*' : origin
    return res.writeHead(204, h).end()
  }
  if (url.startsWith('/store/products?')) {
    const origin = req.headers.origin ? String(req.headers.origin) : ''
    const acao: Record<string, string> = setup.corsGetEcho.includes(origin) ? { 'access-control-allow-origin': origin } : {}
    return res
      .writeHead(200, { ...setup.backendHeaders, ...acao, 'content-type': 'application/json' })
      .end(JSON.stringify({ products: [{ handle: 'proba-termek', thumbnail: 'https://kep.example/a.webp' }] }))
  }
  if (url.startsWith('/store/products/')) return res.writeHead(404, setup.backendHeaders).end('{"message":"not found"}')
  // the storefront side
  auths.push(req.headers.authorization)
  if (setup.protectedStorefront && !req.headers.authorization) return res.writeHead(401).end('vedett')
  // as the storefront does (commerce next.config.js redirects, SEO P0 7d): the old /products/ path is a 301 to /termek/
  if (url.startsWith('/hu/products/')) return res.writeHead(301, { location: url.replace('/hu/products/', '/hu/termek/') }).end()
  if (url === '/hu/termek/k21-nincs-ilyen-termek') {
    const h = setup.missingStatus >= 300 && setup.missingStatus < 400 ? { location: '/hu' } : setup.pageHeaders
    return res.writeHead(setup.missingStatus, h as never).end(setup.missingBody)
  }
  if (url === '/hu/termek/proba-termek' && setup.productStatus !== 200) return res.writeHead(setup.productStatus, { location: '/hu' }).end()
  const h: [string, string][] = []
  for (const [k, v] of Object.entries(setup.pageHeaders)) for (const x of [v].flat()) h.push([k, x])
  for (const c of setup.cookies) h.push(['set-cookie', c])
  res.writeHead(200, h.flat() as never)
  return res.end(url === '/hu' ? setup.homeBody : '<html></html>')
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'k21-'))
  writeFileSync(join(dir, 'pk'), 'pk_proba\n')
  writeFileSync(join(dir, 'hozzaferes'), 'vevo:titkos-jelszo\n')
  server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

// execFile, not spawnSync: a synchronous child would block this process, and the stand-in server could not answer it
const run = (s: Setup, extra: string[] = [], kirakat?: string) => {
  setup = s
  methods.length = 0
  auths.length = 0
  return new Promise<{ code: number | null; out: string; line: string }>((resolve) =>
    execFile('python3', [SCRIPT, '--kirakat', kirakat ?? base, '--backend', base, '--publikus-kulcs', join(dir, 'pk'), ...extra], (error, stdout) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout, line: stdout.split('\n')[0]! }),
    ),
  )
}

describe('the K21 items from outside', () => {
  it('a clean pair: OK, every measured item listed, the not-measurable ones named, only GET, HEAD and OPTIONS sent', async () => {
    const r = await run(good())
    expect(r.code, r.out).toBe(0)
    expect(r.line).toMatch(/^OK K21 KIVULROL: OK \d+, HIBA 0, NEM MERT 5, INFO 0 \|/)
    for (const t of ['B1', 'B2', 'B3', 'B4', 'D1', 'D2', 'D3', 'A1', 'C']) expect(r.out).toMatch(new RegExp(`^ {2}OK {7}${t} `, 'm'))
    expect(r.out).toMatch(/NEM MERT A4 webhook kivulrol nem merheto \| a Medusa a \/hooks\/payment-re alairas nelkul is 200-at ad/)
    expect(new Set(methods)).toEqual(new Set(['GET', 'OPTIONS']))
  })

  it('B1 and B3: an open admin UI and an echoed foreign or localhost Origin (or *) alert', async () => {
    expect((await run({ ...good(), adminStatus: 200 })).out).toMatch(/HIBA {5}B1 +admin felulet \/app \(elvart zarva\) \| HTTP 200/)
    const localhost = await run({ ...good(), corsEcho: ['http://localhost:8000'] })
    expect(localhost.code).toBe(1)
    expect(localhost.out).toMatch(/HIBA {5}B3 +CORS \/store\/products <- http:\/\/localhost:8000/)
    expect((await run({ ...good(), corsEcho: ['*'] })).out).toMatch(/HIBA {5}B3 +CORS \/store\/products <- https:\/\/idegen\.example \| ACAO \['\*'\]/)
  })

  it('B3 also on a plain GET (no preflight); B1 against the stated decision (--admin nyitva)', async () => {
    const getOnly = await run({ ...good(), corsGetEcho: ['http://localhost:8000'] })
    expect(getOnly.code).toBe(1)
    expect(getOnly.out).toMatch(/HIBA {5}B3 +CORS GET \/store\/products <- http:\/\/localhost:8000/)
    expect(getOnly.out).toMatch(/OK {7}B3 +CORS \/store\/products <- http:\/\/localhost:8000/)
    expect((await run({ ...good(), adminStatus: 200 }, ['--admin', 'nyitva'])).out).toMatch(/OK {7}B1 +admin felulet \/app \(elvart nyitva\) \| HTTP 200/)
    expect((await run(good(), ['--admin', 'nyitva'])).out).toMatch(/HIBA {5}B1 +admin felulet \/app \(elvart nyitva\) \| HTTP 404/)
  })

  it('a cookie without HttpOnly is an INFO line, not counted as OK', async () => {
    const withFlag = await run(good())
    const without = await run({ ...good(), cookies: ['_cache_id=x; Path=/; Secure; SameSite=Lax'] })
    const ok = (line: string) => Number(/OK (\d+),/.exec(line)![1])
    expect(without.out).toMatch(/^ {2}INFO {5}C +suti _cache_id \(kirakat kezdolap\) HttpOnly nelkul/m)
    expect(ok(without.line)).toBe(ok(withFlag.line))
    expect(without.line).toMatch(/INFO [1-9]/)
  })

  it('B4 and D1: a missing or doubled security header, and no frame protection, alert', async () => {
    const s = good()
    s.backendHeaders = { 'x-content-type-options': 'nosniff' }
    expect((await run(s)).out).toMatch(/HIBA {5}B4 +hatter fejlecei \| hianyzik: strict-transport-security/)
    const doubled = good()
    doubled.pageHeaders = { ...doubled.pageHeaders, 'x-content-type-options': ['nosniff', 'nosniff'] }
    expect((await run(doubled)).out).toMatch(/HIBA {5}D1 +kirakat kezdolap fejlecei \| x-content-type-options 2x/)
    const noFrame = good()
    const { ['x-frame-options']: _drop, ...rest } = noFrame.pageHeaders
    noFrame.pageHeaders = rest
    expect((await run(noFrame)).out).toMatch(/HIBA {5}D1 +kirakat kezdolap fejlecei \| keretezes-tiltas/)
  })

  it('D2: the CSP mode against the expected one; C: a cookie without Secure or SameSite; A1: a dev build marker; D3: a stack trace', async () => {
    expect((await run(good(), ['--csp', 'kikenyszerit'])).out).toMatch(/HIBA {5}D2 +CSP mod \| jelento, az elvart kikenyszerit/)
    expect((await run(good(), ['--csp', 'jelento'])).code).toBe(0)
    expect((await run({ ...good(), cookies: ['_x=1; Path=/; HttpOnly'] })).out).toMatch(/HIBA {5}C +suti _x \(kirakat kezdolap\) \| hianyzik: secure, samesite/)
    expect((await run({ ...good(), homeBody: '<script src="/_next/static/development/_buildManifest.js"></script>' })).out).toMatch(/HIBA {5}A1 /)
    expect((await run({ ...good(), missingBody: 'Error\n    at render (/app/apps/storefront/src/x.ts:10:5)' })).out).toMatch(/HIBA {5}D3 +kirakat: nem letezo termek/)
  })

  it('without a publishable key the product page and the image optimizer come from the home page links', async () => {
    const s = { ...good(), homeBody: '<a href="/hu/termek/link-termek">x</a><img src="/_next/image?url=%2Fa.webp&amp;w=64&amp;q=75">' }
    setup = s
    methods.length = 0
    const r = await new Promise<{ code: number | null; out: string }>((resolve) =>
      execFile('python3', [SCRIPT, '--kirakat', base], (error, stdout) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout })),
    )
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/^ {2}OK {7}D1 +kirakat termekoldal fejlecei/m)
    expect(r.out).toMatch(/^ {2}OK {7}D1 +kirakat kepvago fejlecei/m)
  })

  it('a redirect is not the page: a 3xx product page is D1 NEM MERT, a 3xx or non-404 missing product is not D3 OK (barracuda 77684)', async () => {
    const product = await run({ ...good(), productStatus: 301 })
    expect(product.out).toMatch(/NEM MERT D1 +kirakat termekoldal \| HTTP 301 -> \/hu: atiranyitas, nem a lapot merte/)
    expect(product.out).not.toMatch(/OK {7}D1 +kirakat termekoldal/)
    const missing = await run({ ...good(), missingStatus: 301 })
    expect(missing.out).toMatch(/NEM MERT D3 +kirakat: nem letezo termek \| HTTP 301 -> \/hu: atiranyitas/)
    expect((await run({ ...good(), missingStatus: 500 })).out).toMatch(/HIBA {5}D3 +kirakat: nem letezo termek \| HTTP 500, az elvart 404/)
  })

  it('a home page that links only the old /hu/products/ path gives no product page to measure', async () => {
    setup = { ...good(), homeBody: '<a href="/hu/products/link-termek">x</a>' }
    const r = await new Promise<{ code: number | null; out: string }>((resolve) =>
      execFile('python3', [SCRIPT, '--kirakat', base], (error, stdout) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout })),
    )
    expect(r.out).toMatch(/NEM MERT D1 +kirakat termekoldal \| sem publikus kulcs, sem termek-link a kezdolapon/)
  })

  it('a protected storefront without access is NEM MERT, not OK; the access goes only to https, and is never printed', async () => {
    const r = await run({ ...good(), protectedStorefront: true })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/NEM MERT D1 +kirakat kezdolap \| HTTP 401: a kirakat-vedelem mogott all/)
    const withAccess = await run({ ...good(), protectedStorefront: true }, ['--kirakat-hozzaferes', join(dir, 'hozzaferes')])
    expect(withAccess.code, withAccess.out).toBe(0)
    expect(withAccess.out).toMatch(/^ {2}OK {7}D1 +kirakat kezdolap fejlecei/m)
    expect(new Set(auths)).toEqual(new Set([`Basic ${Buffer.from('vevo:titkos-jelszo').toString('base64')}`]))
    expect(withAccess.out).not.toMatch(/titkos-jelszo/)
    const http = await run(good(), ['--kirakat-hozzaferes', join(dir, 'hozzaferes')], 'http://kirakat.example.test')
    expect(http.code).toBe(2)
    expect(http.line).toBe('NEM MERHETO K21: a kirakat-hozzaferest csak https-cimre kuldom')
    expect(auths).toEqual([])
    expect(http.out).not.toMatch(/titkos-jelszo/)
  })
})
