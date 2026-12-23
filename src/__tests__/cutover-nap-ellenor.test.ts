// scripts/cutover-nap-ellenor.py (acrobot 77434): the measurable states of the switchover day in one line.
// WHAT TURNS THIS RED: a switch state that differs from the expected one answered OK; the import off with an UNAS -> OS job still on
// answered OK; an unreadable switch state answered OK; the projection off, failed, or older than two rounds answered OK (or a fresh
// one answered RIASZT); fewer redirects than the minimum answered OK; a T10 alert hidden, or a T10 exit 2 answered OK; the Omnibus
// switch claimed as measured; the live path not logging in first, reading anything else than its routes, writing, or sending no key.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'cutover-nap-ellenor.py')
const NOW = '2026-12-21T20:00:00.000Z'
const minutesBefore = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString()

const unas = (state: string, over: Record<string, boolean> = {}, stockPush = true) => ({
  unasImport: state,
  unasToOs: { orderSync: false, orderDeletionReconciliation: false, productSync: false, customerSync: false, customerPoints: false, relationRebuild: false, ...over },
  osToUnas: { stockPush, storePointsOnUnas: false },
})
const projection = (over: Record<string, unknown> = {}, round: Record<string, unknown> | null = {}) => ({
  enabled: true,
  intervalMinutes: 30,
  schedulerStartedAt: minutesBefore(300),
  lastRound: round === null ? null : { startedAt: minutesBefore(12), finishedAt: minutesBefore(10), outcome: 'APPLIED', priceFailures: {}, ...round },
  lastFailedRound: null,
  ...over,
})
const legal = (over: Record<string, unknown> = {}) => ({
  record_uses_os: true,
  recorded_now: 'os-legal-7',
  source: 'os',
  fallback_version: 'fogyasztobarat-12',
  os_complete: true,
  os_locked: true,
  read_at: minutesBefore(0.5),
  problem: null,
  ...over,
})
const sample = (over: Record<string, unknown> = {}) => ({
  osHealth: { application: { commit: 'f701d732017ba834b2fb58510f211f2d37d1afc9' } },
  unasImport: unas('off'),
  projection: projection(),
  redirects: 2354,
  wallet: { loyaltyCard: true, walletEnabled: false, appleReady: false, googleReady: false },
  merokodok: null,
  jogiHelyorzo: 0,
  jogiVerzio: legal(),
  t10: { code: 0, line: 'OK T10 ELES 24 ora: 3 rendeles' },
  ...over,
})

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cutover-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (data: Record<string, unknown>, args: string[] = []) => {
  const file = join(dir, `minta-${Math.random().toString(36).slice(2)}.json`)
  writeFileSync(file, JSON.stringify(data))
  const r = spawnSync('python3', [SCRIPT, '--minta', file, '--most', NOW, ...args], { encoding: 'utf8' })
  return { code: r.status, out: r.stdout, line: r.stdout.split('\n')[0] }
}

describe('the verdict on sample data', () => {
  it('a clean day: OK, every state in the line, and the Omnibus switch named as not measurable', () => {
    const r = run(sample(), ['--unas-import', 'off', '--keszlet-kuldes', 'on'])
    expect(r.code, r.out).toBe(0)
    expect(r.line).toBe(
      'OK CUTOVER ELES: unas-import off (elvart off), keszlet-kuldes on (elvart on), vetites 10 perce APPLIED, atiranyitas 2354, ' +
        'wallet ki, merokodok NEM MERT (nincs kirakat-cim vagy hozzaferes), jogi helyorzo 0 (elvart 0), jogi verzio os-legal-7 (os), T10 OK' +
        ' | NEM MERHETO: MEDUSA_PROJECT_OMNIBUS (egyik health sem mutatja) | os f701d732',
    )
    expect(r.out).toMatch(/^ {2}T10 {7}OK T10 ELES 24 ora/m)
  })

  it('a switch state against the expected one: a difference alerts, no expectation only reports', () => {
    expect(run(sample({ unasImport: unas('on') })).code).toBe(0)
    const r = run(sample({ unasImport: unas('on') }), ['--unas-import', 'off'])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/RIASZT {4}az UNAS-import on, az elvart off/)
    const stock = run(sample({ unasImport: unas('off', {}, false) }), ['--keszlet-kuldes', 'on'])
    expect(stock.code).toBe(1)
    expect(stock.out).toMatch(/a keszletkuldes off, az elvart on/)
  })

  it('the import off while an UNAS -> OS job is still on alerts by itself', () => {
    const r = run(sample({ unasImport: unas('off', { relationRebuild: true }) }))
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/az UNAS-import off, megis bekapcsoltnak latszik: relationRebuild/)
    expect(run(sample({ unasImport: unas('on', { relationRebuild: true }) })).code).toBe(0)
  })

  it('an unreadable switch state alerts, it is not OK', () => {
    const r = run(sample({ unasImport: { unasToOs: {} } }))
    expect(r.code).toBe(1)
    expect(r.line).toMatch(/unas-import \?, keszlet-kuldes \?/)
  })

  it('the projection: off, failed or older than two rounds alerts; a fresh round does not; no round yet is a warning', () => {
    expect(run(sample({ projection: projection({ enabled: false }) })).out).toMatch(/RIASZT {4}a Medusa-vetites ki van kapcsolva/)
    expect(run(sample({ projection: projection({}, { outcome: 'FAILED' }) })).out).toMatch(/a legutolso vetito kor FAILED/)
    const old = run(sample({ projection: projection({}, { finishedAt: minutesBefore(71) }) }))
    expect(old.code).toBe(1)
    expect(old.out).toMatch(/a vetites 71 perce nem futott \(ket kor 60 perc\)/)
    expect(run(sample({ projection: projection({}, { finishedAt: minutesBefore(69) }) })).code).toBe(0)
    const none = run(sample({ projection: projection({}, null) }))
    expect(none.code).toBe(0)
    expect(none.out).toMatch(/FIGYELEM {2}a vetitesnek meg nincs kore/)
  })

  it('price failures of the round are a warning with the counts', () => {
    const r = run(sample({ projection: projection({}, { priceFailures: { 'own-price-missing': 2 } }) }))
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/FIGYELEM {2}arfutas hibai: own-price-missing 2/)
  })

  it('redirects: under the minimum alerts (an empty list by default); no key is said as not measured', () => {
    expect(run(sample({ redirects: 0 })).code).toBe(1)
    const r = run(sample({ redirects: 1500 }), ['--atiranyitas-min', '2000'])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/1500 atiranyitas a Store API-n, a minimum 2000/)
    const noKey = run(sample({ redirects: null }))
    expect(noKey.code).toBe(0)
    expect(noKey.line).toMatch(/atiranyitas NEM MERT \(nincs bolt-kulcs\)/)
  })

  it('the T10: its alert alerts with its line; its exit 2 is exit 2, not OK', () => {
    const alert = run(sample({ t10: { code: 1, line: 'RIASZT T10 ELES 24 ora: #5: a kartyas fizetes FAILED' } }))
    expect(alert.code).toBe(1)
    expect(alert.out).toMatch(/T10 {7}RIASZT T10 ELES 24 ora: #5/)
    const blind = run(sample({ t10: { code: 2, line: 'NEM MERHETO T10 ELES: OS belepes: HTTP 401' } }))
    expect(blind.code).toBe(2)
    expect(blind.line).toMatch(/^NEM MERHETO CUTOVER ELES: .*T10 NEM MERHETO/)
  })

  it('T9 / K24: the Wallet state against the expected one; on but not ready alerts by itself; unreadable alerts', () => {
    const on = (apple: boolean, google: boolean) => ({ loyaltyCard: true, walletEnabled: true, appleReady: apple, googleReady: google })
    expect(run(sample(), ['--wallet', 'off']).code).toBe(0)
    const differs = run(sample(), ['--wallet', 'on'])
    expect(differs.code).toBe(1)
    expect(differs.out).toMatch(/RIASZT {4}a Wallet ki, az elvart on/)
    expect(run(sample({ wallet: on(true, true) }), ['--wallet', 'on']).code).toBe(0)
    const notReady = run(sample({ wallet: on(true, false) }))
    expect(notReady.code).toBe(1)
    expect(notReady.out).toMatch(/a Wallet be van kapcsolva, de nem kesz: appleReady true, googleReady false/)
    const blind = run(sample({ wallet: null }))
    expect(blind.code).toBe(1)
    expect(blind.line).toMatch(/wallet \?/)
  })

  it('T9 / K13: the meter ids as the storefront says; on needs all three, off needs none; an old storefront is not measured', () => {
    const r = run(sample({ merokodok: { ga4: true, ads: false, meta: true } }))
    expect(r.code).toBe(0)
    expect(r.line).toMatch(/merokodok ga4\+meta,/)
    const partial = run(sample({ merokodok: { ga4: true, ads: false, meta: true } }), ['--merokodok', 'on'])
    expect(partial.code).toBe(1)
    expect(partial.out).toMatch(/a merokodok nincsenek mind beallitva \(ga4\/ads\/meta\), csak: ga4, meta/)
    expect(run(sample({ merokodok: { ga4: false, ads: false, meta: false } }), ['--merokodok', 'off']).code).toBe(0)
    expect(run(sample({ merokodok: { ga4: false, ads: true, meta: false } }), ['--merokodok', 'off']).code).toBe(1)
    expect(run(sample({ merokodok: 'regi' })).line).toMatch(/merokodok NEM MERT \(a kirakat meg nem mondja\)/)
    // a stated expectation cannot pass unmeasured (barracuda, #541): no storefront, or an old one, alerts
    const noStore = run(sample({ merokodok: null }), ['--merokodok', 'on'])
    expect(noStore.code).toBe(1)
    expect(noStore.out).toMatch(/a merokodok elvart allapota \(on\) nem mert: nincs kirakat-cim vagy hozzaferes/)
    expect(run(sample({ merokodok: 'regi' }), ['--merokodok', 'on']).code).toBe(1)
    expect(run(sample({ merokodok: null }), ['--merokodok', 'off']).code).toBe(1)
    expect(run(sample({ merokodok: null })).code).toBe(0)
  })

  it('E6: live, an unfilled or unmeasured legal text count alerts without asking; on the test it is only said unless stated', () => {
    const live = run(sample({ jogiHelyorzo: 3 }))
    expect(live.code).toBe(1)
    expect(live.line).toMatch(/jogi helyorzo 3 \(elvart 0\)/)
    expect(live.out).toMatch(/RIASZT {4}3 jogi szoveg kitoltetlen a kirakaton \(legal_placeholder_count\), az elvart 0/)
    expect(run(sample({ jogiHelyorzo: 0 })).code).toBe(0)
    const test = run(sample({ jogiHelyorzo: 3 }), ['--teszt'])
    expect(test.code, test.out).toBe(0)
    expect(test.line).toMatch(/jogi helyorzo 3,/)
    expect(run(sample({ jogiHelyorzo: 3 }), ['--teszt', '--jogi-helyorzo', '0']).code).toBe(1)
    // live, unmeasured alerts WITHOUT the switch (barracuda, #546): a missing storefront variable or an old storefront is not green
    const old = run(sample({ jogiHelyorzo: 'regi' }))
    expect(old.line).toMatch(/jogi helyorzo NEM MERT \(a kirakat meg nem mondja\)/)
    expect(old.code).toBe(1)
    expect(old.out).toMatch(/a jogi helyorzok elvart szama \(0\) nem mert: a kirakat meg nem mondja/)
    const none = run(sample({ jogiHelyorzo: null }))
    expect(none.code).toBe(1)
    expect(none.out).toMatch(/a jogi helyorzok elvart szama \(0\) nem mert: nincs kirakat-cim vagy hozzaferes/)
    // on the test only said, unless stated
    expect(run(sample({ jogiHelyorzo: null }), ['--teszt']).code).toBe(0)
    expect(run(sample({ jogiHelyorzo: null }), ['--teszt', '--jogi-helyorzo', '0']).code).toBe(1)
  })

  // barracuda 77902: with a wrong OS token the checkout records the fallback quietly, while the mail render sends another version's text
  it('the legal version: live a fallback, an old os-stale, an incomplete OS version, no OS record or no answer alerts; on the test only warned', () => {
    const fb = run(sample({ jogiVerzio: legal({ source: 'fallback', recorded_now: 'fogyasztobarat-12', read_at: null, problem: 'HTTP 401' }) }))
    expect(fb.code).toBe(1)
    expect(fb.line).toMatch(/jogi verzio fogyasztobarat-12 \(fallback\)/)
    expect(fb.out).toMatch(/RIASZT {4}a kassza a tartalek jogi verziot rogziti \(fogyasztobarat-12\), az OS nem valaszolt: HTTP 401/)
    const fresh = run(sample({ jogiVerzio: legal({ source: 'os-stale', read_at: minutesBefore(4) }) }))
    expect(fresh.code, fresh.out).toBe(0)
    expect(fresh.out).toMatch(/FIGYELEM {2}a jogi verzio az OS 4 perces valaszabol jon \(os-stale\)/)
    const stale = run(sample({ jogiVerzio: legal({ source: 'os-stale', read_at: minutesBefore(11) }) }))
    expect(stale.code).toBe(1)
    expect(stale.out).toMatch(/a kassza jogi verzioja elavult OS-valaszbol jon \(11 perce\)/)
    expect(run(sample({ jogiVerzio: legal({ source: 'os-stale', read_at: null }) })).out).toMatch(/elavult OS-valaszbol jon \(ido nelkul\)/)
    const partial = run(sample({ jogiVerzio: legal({ os_complete: false }) }))
    expect(partial.code).toBe(1)
    expect(partial.out).toMatch(/az OS aktiv jogi verzioja nem teljes \(os_complete false\): os-legal-7/)
    expect(run(sample({ jogiVerzio: legal({ os_complete: null }) })).code).toBe(0)
    const notOs = run(sample({ jogiVerzio: { record_uses_os: false, mode: 'test', fogyasztobarat_enabled: true } }))
    expect(notOs.code).toBe(1)
    expect(notOs.line).toMatch(/jogi verzio nem az OS-bol \(mode test, fogyasztobarat be\)/)
    const old = run(sample({ jogiVerzio: 'regi' }))
    expect(old.code).toBe(1)
    expect(old.out).toMatch(/a kassza jogi verzioja nem mert: a bolt meg nem mondja/)
    expect(run(sample({ jogiVerzio: legal({ source: 'valami' }) })).code).toBe(1)
    // on the test the same states are warnings, the exit stays 0
    const test = run(sample({ jogiVerzio: legal({ source: 'fallback' }) }), ['--teszt'])
    expect(test.code, test.out).toBe(0)
    expect(test.out).toMatch(/FIGYELEM {2}a kassza a tartalek jogi verziot rogziti/)
  })

  it('an unreadable sample is exit 2', () => {
    const r = spawnSync('python3', [SCRIPT, '--minta', join(dir, 'nincs.json')], { encoding: 'utf8' })
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO CUTOVER ELES: a minta nem olvashato/)
  })
})

describe('the live path against a stand-in OS and store', () => {
  let server: Server
  let base = ''
  const calls: string[] = []
  const keys: (string | undefined)[] = []
  const basics: (string | undefined)[] = []
  let loginStatus = 200
  let legalStatus = 200
  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`)
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/auth/login/password') {
        res.statusCode = loginStatus
        res.setHeader('Set-Cookie', 'session=x; Path=/')
        return res.end('{}')
      }
      if (req.url === '/health') return res.end(JSON.stringify(sample().osHealth))
      if (req.url === '/health/unas-import') return res.end(JSON.stringify(unas('off')))
      if (req.url === '/health/medusa-projection') return res.end(JSON.stringify(projection({}, { finishedAt: new Date().toISOString() })))
      if (req.url === '/health/wallet') return res.end(JSON.stringify({ generatedAt: 'x', switches: sample().wallet }))
      if (req.url === '/api/health/release') {
        basics.push(req.headers.authorization)
        return res.end(JSON.stringify({ status: 'ok', merokodok: { ga4: true, ads: true, meta: true } }))
      }
      if (req.url === '/api/health/lablec-szovegek') {
        basics.push(req.headers.authorization)
        return res.end(JSON.stringify({ status: 'ok', count: 0, keys: [], legal_placeholder_count: 0, legal_placeholder_keys: [] }))
      }
      if (req.url === '/health/legal-version') {
        res.statusCode = legalStatus
        return res.end(legalStatus === 200 ? JSON.stringify({ status: 'ok', legal_version: legal() }) : '{}')
      }
      if (req.url === '/store/redirects') {
        keys.push(req.headers['x-publishable-api-key'] as string | undefined)
        return res.end(JSON.stringify({ hash: 'h', redirects: [['/a', '/b', 301], ['/c', '/d', 301]] }))
      }
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server.close())

  // execFile, not spawnSync: a synchronous child would block this process, and the stand-in server could not answer it
  const live = (kirakat?: string) => {
    const pw = join(dir, 'jelszo')
    const key = join(dir, 'kulcs')
    writeFileSync(pw, 'titok')
    writeFileSync(key, 'pk_proba\n')
    const access = join(dir, 'kirakat')
    writeFileSync(access, 'vevo:titkos-jelszo\n')
    return new Promise<{ status: number | null; stdout: string }>((resolve) =>
      execFile(
        'python3',
        [SCRIPT, '--t10-nelkul'],
        { env: { ...process.env, OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: pw, OS_FLOTTA_EMAIL: 'flotta@example.test', MEDUSA_STORE_BASE: base, MEDUSA_STORE_KULCS: key, KIRAKAT_BASE: kirakat ?? base, KIRAKAT_HOZZAFERES: access } },
        (error, stdout) => resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout }),
      ),
    )
  }

  it('logs in first, then only GETs its routes (the storefront with its access), and writes nothing', async () => {
    calls.length = 0
    keys.length = 0
    basics.length = 0
    loginStatus = 200
    const r = await live()
    expect(r.status, r.stdout).toBe(0)
    expect(calls[0]).toBe('POST /auth/login/password')
    expect(calls.slice(1)).toEqual([
      'GET /health',
      'GET /health/unas-import',
      'GET /health/medusa-projection',
      'GET /health/wallet',
      'GET /api/health/release',
      'GET /api/health/lablec-szovegek',
      'GET /store/redirects',
      'GET /health/legal-version',
    ])
    expect(keys).toEqual(['pk_proba'])
    expect(basics).toEqual(Array(2).fill(`Basic ${Buffer.from('vevo:titkos-jelszo').toString('base64')}`))
    expect(r.stdout).toMatch(
      /^OK CUTOVER ELES: unas-import off, keszlet-kuldes on, vetites 0 perce APPLIED, atiranyitas 2, wallet ki, merokodok ga4\+ads\+meta, jogi helyorzo 0 \(elvart 0\), jogi verzio os-legal-7 \(os\), T10 nem futott/,
    )
    expect(r.stdout).not.toMatch(/titkos-jelszo/)
  })

  it('the storefront access follows no redirect: the other address gets no request (barracuda, #552)', async () => {
    const seen: string[] = []
    const other = createServer((req, res) => {
      seen.push(`${req.url}`)
      res.setHeader('Content-Type', 'application/json')
      res.end('{}')
    })
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    // the first of the two storefront answers is given in turn, so both routes meet the redirect
    for (const redirected of ['/api/health/release', '/api/health/lablec-szovegek']) {
      const moved = createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json')
        if (req.url !== redirected) return res.end('{}')
        res.statusCode = 302
        res.setHeader('Location', `http://127.0.0.1:${(other.address() as AddressInfo).port}${req.url}`)
        res.end()
      })
      await new Promise<void>((resolve) => moved.listen(0, '127.0.0.1', resolve))
      const r = await live(`http://127.0.0.1:${(moved.address() as AddressInfo).port}`)
      moved.close()
      expect(r.status, r.stdout).toBe(2)
      expect(r.stdout).toContain(`${redirected}: HTTP 302`)
    }
    other.close()
    expect(seen).toEqual([])
  })

  it('the storefront access goes only to https (plain http only to this machine): a remote http address is exit 2, nothing sent', async () => {
    loginStatus = 200
    basics.length = 0
    const r = await live('http://kirakat.example.test')
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO CUTOVER ELES: a kirakat-cim nem https/)
    expect(basics).toEqual([])
  })

  it('an older shop without the legal-version route (404) is not measured and alerts live, not exit 2; another error is exit 2', async () => {
    loginStatus = 200
    legalStatus = 404
    const old = await live()
    expect(old.status, old.stdout).toBe(1)
    expect(old.stdout).toMatch(/jogi verzio NEM MERT \(a bolt meg nem mondja\)/)
    legalStatus = 500
    const broken = await live()
    expect(broken.status).toBe(2)
    expect(broken.stdout).toMatch(/^NEM MERHETO CUTOVER ELES: \/health\/legal-version: HTTP 500/)
    legalStatus = 200
  })

  it('a refused login is exit 2', async () => {
    loginStatus = 401
    const r = await live()
    expect(r.status).toBe(2)
    expect(r.stdout).toMatch(/^NEM MERHETO CUTOVER ELES: OS belepes: HTTP 401/)
  })
})
