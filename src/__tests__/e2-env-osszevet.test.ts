// scripts/e2-env-osszevet.py (acrobot 77409): the E2 env list against the Coolify env names of the live commerce and OS API.
// WHAT TURNS THIS RED: a required name missing answered OK; a name present only as a preview row counted as present; a test-only name on
// the live shop (or a needed-not name) not reported; a test-only name reported on the test machine; a NEXT_PUBLIC_* that is runtime only
// answered fine; a value rule claimed as measured; a value printed; a secret pair present on one side only not reported; an unknown name
// on the OS reported as superfluous; an unreadable env list answered OK or RIASZT instead of exit 2; the live path writing, reading
// anything else than the envs of the given applications, or sending no Bearer token.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'e2-env-osszevet.py')

type Row = { key: string; is_preview?: boolean; is_build_time?: boolean; is_runtime?: boolean; value?: string }
const env = (key: string, over: Partial<Row> = {}): Row[] => [
  { key, is_preview: false, is_build_time: false, is_runtime: true, ...over },
  { key, is_preview: true, is_build_time: false, is_runtime: true, ...over },
]
const rows = (keys: string[], over: Partial<Row> = {}) => keys.flatMap((k) => env(k, over))

// Every name E2 requires on each application, from murena's list (sections 3, 4 and 5); a complete set answers OK.
const HATTER_KOT = [
  'DATABASE_URL', 'REDIS_URL', 'MEDUSA_FILE_BACKEND_URL', 'STORE_CORS', 'STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'JWT_SECRET', 'COOKIE_SECRET', 'ADMIN_CORS', 'AUTH_CORS', 'NODE_ENV',
  'ACROPORA_PP_ONLINE_CARD', 'ACROPORA_STRIPE_MIXED_CART', 'ACROPORA_SO_PICKUP', 'ACROPORA_SO_GLS_HOME', 'ACROPORA_SO_GLS_POINT',
  'ACROPORA_SO_GLS_HEAVY_HOME', 'ACROPORA_SO_GLS_HEAVY_POINT', 'ACROPORA_SO_FOXPOST', 'ACROPORA_STOREFRONT_URL', 'STOREFRONT_REVALIDATE_SECRET',
  'ORDER_VIEW_SECRET', 'ACROPORA_WEBSHOP_URL', 'ACROPORA_WEBSHOP_MAIL', 'GMAIL_WEBSHOP_CLIENT_ID', 'GMAIL_WEBSHOP_CLIENT_SECRET',
  'GMAIL_WEBSHOP_REFRESH_TOKEN', 'ACROPORA_SHOP_ENV', 'ACROPORA_WEBSHOP_MAIL_RENDERER', 'ACROPORA_OS_MAIL_RENDER_URL', 'ACROPORA_OS_MAIL_TOKEN',
  'ACROPORA_PASSWORD_RESET_MAIL', 'FOGYASZTOBARAT_ENABLED', 'FOGYASZTOBARAT_ID_EN', 'NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED',
]
const KIRAKAT_BUILD = ['NEXT_PUBLIC_MEDUSA_BACKEND_URL', 'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY', 'NEXT_PUBLIC_BASE_URL', 'NEXT_PUBLIC_STRIPE_KEY', 'NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED']
const KIRAKAT_FUTAS = ['KIRAKAT_VEDELEM', 'KIRAKAT_VEDELEM_HOZZAFERES', 'STOREFRONT_REVALIDATE_SECRET', 'ORDER_VIEW_SECRET', 'NODE_ENV']
const OS_KOT = ['MEDUSA_ADMIN_URL', 'MEDUSA_ADMIN_API_KEY', 'MEDUSA_WEBSHOP_MAIL_EVENTS', 'MEDUSA_PROJECT_OMNIBUS']
const full = () => ({
  hatter: [...rows(HATTER_KOT), ...env('APP_GIT_SHA', { is_build_time: true })],
  kirakat: [...rows(KIRAKAT_BUILD, { is_build_time: true, is_runtime: false }), ...rows(KIRAKAT_FUTAS)],
  os: rows([...OS_KOT, 'SOME_OS_OWN_SETTING', 'JWT_SECRET']),
})

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2env-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (data: Record<string, Row[]>, args: string[] = []) => {
  const file = join(dir, `minta-${Math.random().toString(36).slice(2)}.json`)
  writeFileSync(file, JSON.stringify(data))
  const r = spawnSync('python3', [SCRIPT, '--minta', file, ...args], { encoding: 'utf8' })
  return { code: r.status, out: r.stdout, line: r.stdout.split('\n')[0], err: r.stderr }
}
const without = (list: Row[], key: string) => list.filter((e) => e.key !== key)

describe('the verdict on sample data', () => {
  it('a complete set: OK, the counts per application, and what it cannot measure', () => {
    const r = run(full())
    expect(r.code, r.out + r.err).toBe(0)
    expect(r.line).toMatch(/^OK E2-ENV ELES: hianyzik 0, tilos elesen 0, folosleges 0, nem merheto \d+ \| mert: hatter 36 nev, kirakat 10 nev, os 6 nev \| NEM MERT: worker/)
    expect(r.line).toMatch(/erteket a Coolify env-lista nem ad; az OS-en folosleges-meres nincs/)
  })

  it('a required name missing alerts with its reason; present only as a preview row it is still missing', () => {
    const d = full()
    d.hatter = without(d.hatter, 'ACROPORA_WEBSHOP_MAIL')
    const missing = run(d)
    expect(missing.code).toBe(1)
    expect(missing.out).toMatch(/HIANYZIK\s+hatter\s+ACROPORA_WEBSHOP_MAIL\s+nelkule a bolt egyetlen levele sem megy ki/)
    d.hatter.push({ key: 'ACROPORA_WEBSHOP_MAIL', is_preview: true })
    expect(run(d).out).toMatch(/HIANYZIK\s+hatter\s+ACROPORA_WEBSHOP_MAIL\s+.*csak elonezeti sorkent all/)
  })

  it('the backend needs the storefront Fogyasztobarat switch too (the mail legal links)', () => {
    const d = full()
    d.hatter = without(d.hatter, 'NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED')
    const r = run(d)
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/HIANYZIK\s+hatter\s+NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED\s+nelkule a visszaigazolo levelben nincs ASZF/)
    expect(r.out).not.toMatch(/FOLOSLEGES\s+hatter\s+NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED/)
  })

  it('APP_GIT_SHA is met by SOURCE_COMMIT', () => {
    const d = full()
    d.hatter = [...without(d.hatter, 'APP_GIT_SHA'), ...env('SOURCE_COMMIT', { is_build_time: true })]
    expect(run(d).code).toBe(0)
    d.hatter = without(d.hatter, 'SOURCE_COMMIT')
    expect(run(d).out).toMatch(/HIANYZIK\s+hatter\s+APP_GIT_SHA/)
  })

  it('a test-only name is forbidden on the live shop and fine on the test machine', () => {
    const d = full()
    d.hatter.push(...env('ACROPORA_WEBSHOP_MAIL_REDIRECT_TO'), ...env('LEGAL_GATE_MODE'))
    d.kirakat.push(...env('HOMEPAGE_PREVIEW_ENABLED'))
    d.os.push(...env('WEBSHOP_PARCEL_NOTICE_STUB'))
    const live = run(d)
    expect(live.code).toBe(1)
    expect(live.line).toMatch(/tilos elesen 4/)
    expect(live.out).toMatch(/TILOS ELESEN\s+os\s+WEBSHOP_PARCEL_NOTICE_STUB\s+teszt-csonk/)
    const test = run(d, ['--teszt'])
    expect(test.code).toBe(0)
    expect(test.line).toMatch(/^OK E2-ENV TESZT: hianyzik 0, tilos elesen 0/)
  })

  it('a name the list does not know, or does not need, is superfluous on the commerce apps; the Coolify own names and the OS are not', () => {
    const d = full()
    d.hatter.push(...env('VALAMI_REGI_KAPCSOLO'), ...env('COOLIFY_FQDN'), ...env('SERVICE_FQDN_MEDUSA'))
    d.kirakat.push(...env('NEXT_PUBLIC_VERCEL_URL'))
    const r = run(d)
    expect(r.code).toBe(0)
    expect(r.line).toMatch(/folosleges 2/)
    expect(r.out).toMatch(/FOLOSLEGES\s+hatter\s+VALAMI_REGI_KAPCSOLO\s+a lista nem ismeri/)
    expect(r.out).toMatch(/FOLOSLEGES\s+kirakat\s+NEXT_PUBLIC_VERCEL_URL\s+regi Medusa Cloud/)
    expect(r.out).not.toMatch(/COOLIFY_FQDN|SERVICE_FQDN|SOME_OS_OWN_SETTING/)
  })

  it('the build side: a NEXT_PUBLIC_* runtime only is missing at build; the meter ids need both sides; no flag is not measurable', () => {
    const d = full()
    d.kirakat = [...without(d.kirakat, 'NEXT_PUBLIC_BASE_URL'), ...env('NEXT_PUBLIC_BASE_URL')]
    d.kirakat.push(...env('NEXT_PUBLIC_GA_MEASUREMENT_ID', { is_build_time: true, is_runtime: false }))
    const r = run(d)
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/HIANYZIK\s+kirakat\s+NEXT_PUBLIC_BASE_URL\s+build-idoben kell/)
    expect(r.out).toMatch(/HIANYZIK\s+kirakat\s+NEXT_PUBLIC_GA_MEASUREMENT_ID\s+futasi oldalon is kell/)
    const noFlag = full()
    noFlag.kirakat = [...without(noFlag.kirakat, 'NEXT_PUBLIC_BASE_URL'), { key: 'NEXT_PUBLIC_BASE_URL', is_preview: false }]
    expect(run(noFlag).out).toMatch(/NEM MERHETO\s+kirakat\s+NEXT_PUBLIC_BASE_URL\s+a build-oldal \(is_build_time\) nem jott/)
  })

  it('a value rule is never claimed: NEM MERHETO with the rule; an empty value is caught only where the rule is about emptiness', () => {
    const r = run(full())
    expect(r.out).toMatch(/NEM MERHETO\s+hatter\s+ACROPORA_SHOP_ENV\s+ertek: pontosan production/)
    const d = full()
    d.hatter = [...without(d.hatter, 'FOGYASZTOBARAT_ID_EN'), ...env('FOGYASZTOBARAT_ID_EN', { value: '  ' })]
    expect(run(d).out).toMatch(/HIANYZIK\s+hatter\s+FOGYASZTOBARAT_ID_EN\s+ertek: nem ures/)
    d.hatter = [...without(d.hatter, 'FOGYASZTOBARAT_ID_EN'), ...env('FOGYASZTOBARAT_ID_EN', { value: 'x' })]
    const ok = run(d)
    expect(ok.code).toBe(0)
    expect(ok.out).not.toMatch(/FOGYASZTOBARAT_ID_EN/)
  })

  it('a conditional rule: the webhook secret is needed only with the Stripe key; the secret pairs across applications', () => {
    const d = full()
    d.hatter = without(d.hatter, 'STRIPE_WEBHOOK_SECRET')
    expect(run(d).out).toMatch(/HIANYZIK\s+hatter\s+STRIPE_WEBHOOK_SECRET\s+kell, mert ott all: STRIPE_API_KEY/)
    d.hatter = without(d.hatter, 'STRIPE_API_KEY')
    const noKey = run(d).out
    expect(noKey).toMatch(/HIANYZIK\s+hatter\s+STRIPE_API_KEY\s+a kartyas mod/)
    expect(noKey).not.toMatch(/STRIPE_WEBHOOK_SECRET/)
    const pair = full()
    pair.hatter.push(...env('WEBSHOP_INVOICE_SECRET'), ...env('ACROPORA_OS_INVOICE_URL'))
    expect(run(pair).out).toMatch(/HIANYZIK\s+os\s+WEBSHOP_INVOICE_SECRET\s+a parja ott all: hatter/)
  })

  it('a separate worker needs no CORS; the backend does; UNAS_IMPORT reminds of T7', () => {
    const d = { ...full(), worker: full().hatter.filter((e) => !e.key.endsWith('_CORS')) }
    d.os.push(...env('UNAS_IMPORT'))
    const r = run(d)
    expect(r.code, r.out).toBe(0)
    expect(r.out).not.toMatch(/worker\s+\w*_CORS/)
    expect(r.out).toMatch(/NEM MERHETO\s+os\s+UNAS_IMPORT\s+ertek: az atallaskor \(T7\) off/)
    d.hatter = without(d.hatter, 'ADMIN_CORS')
    expect(run(d).out).toMatch(/HIANYZIK\s+hatter\s+ADMIN_CORS/)
  })

  it('no value ever reaches the output', () => {
    const d = full()
    d.hatter = d.hatter.map((e) => ({ ...e, value: 'titkos-ertek-1234567890' }))
    d.hatter.push(...env('ISMERETLEN', { value: 'titkos-ertek-1234567890' }))
    expect(run(d).out).not.toMatch(/titkos-ertek/)
  })

  it('an unreadable sample is exit 2, not OK or RIASZT', () => {
    const r = spawnSync('python3', [SCRIPT, '--minta', join(dir, 'nincs.json')], { encoding: 'utf8' })
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO E2-ENV ELES: a minta nem olvashato/)
  })
})

describe('the live path against a stand-in Coolify', () => {
  let server: Server
  let base = ''
  const calls: string[] = []
  const auth: (string | undefined)[] = []
  let status = 200
  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`)
      auth.push(req.headers.authorization)
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = status
      if (status !== 200) return res.end('{}')
      if (req.url === '/api/v1/applications') return res.end(JSON.stringify([{ uuid: 'hatteruuid1', name: 'acropora-commerce-medusa' }]))
      if (req.url === '/api/v1/applications/hatteruuid1/envs') return res.end(JSON.stringify(full().hatter))
      if (req.url === '/api/v1/applications/osuuid12345/envs') return res.end(JSON.stringify(full().os))
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server.close())

  // execFile, not spawnSync: a synchronous child would block this process, and the stand-in server could not answer it
  const live = (args: string[]) => {
    const tok = join(dir, 'token')
    writeFileSync(tok, 'proba-token\n')
    return new Promise<{ status: number | null; stdout: string }>((resolve) =>
      execFile('python3', [SCRIPT, '--eles', ...args], { env: { ...process.env, COOLIFY_BASE: base, COOLIFY_TOKEN_FAJL: tok } }, (error, stdout) =>
        resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout }),
      ),
    )
  }

  it('reads only the envs of the given applications, with the Bearer token, and writes nothing', async () => {
    calls.length = 0
    auth.length = 0
    status = 200
    const r = await live(['--app', 'hatter=hatteruuid1', '--app', 'os=osuuid12345'])
    expect(r.status, r.stdout).toBe(0)
    expect(calls).toEqual(['GET /api/v1/applications/hatteruuid1/envs', 'GET /api/v1/applications/osuuid12345/envs'])
    expect(auth.every((h) => h === 'Bearer proba-token')).toBe(true)
    expect(r.stdout).toMatch(/NEM MERT: worker, kirakat/)
  })

  it('lists the applications by uuid and name', async () => {
    status = 200
    const r = await live(['--alkalmazasok'])
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/^hatteruuid1\s+acropora-commerce-medusa/)
  })

  it('a refused token is exit 2, with the HTTP code', async () => {
    status = 401
    const r = await live(['--app', 'hatter=hatteruuid1'])
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO E2-ENV ELES: hatter env-listaja \(applications: HTTP 401\)/)
  })
})
