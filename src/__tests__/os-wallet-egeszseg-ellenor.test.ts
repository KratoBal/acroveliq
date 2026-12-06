// scripts/os-wallet-egeszseg-ellenor.py (card ec749b25, task t-20261203-wallet-egeszseg-or): the live Wallet chain's health, one line, read from
// the OS's GET /health/wallet (#3197).
// WHAT TURNS THIS RED: a push whose LAST run is partial or failed, or with three failures in the day, answered OK; one transient failure followed
// by a clean run (or a dead token's removal) answered RIASZT; a Google class that is not_found AFTER a successful refresh answered OK, or a
// not_found before the first save (normal) answered RIASZT; a Google rejection answered RIASZT (it stays "last" for days with nothing to do);
// stuck re-send rows (the claim expired) answered OK, or a running re-send (pending) answered RIASZT; an endpoint that is not live yet (404), a
// refusal, a body that is not the summary or not JSON answered RIASZT or OK instead of exit 2; the line carrying more than counts, times and
// outcome names; the live path not logging in before it reads, reading another endpoint, or writing anything.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'os-wallet-egeszseg-ellenor.py')

/** The summary as GET /health/wallet answers it; `over` replaces whole top-level keys. */
const summary = (over: Record<string, unknown> = {}) => ({
  generatedAt: '2026-12-03T18:00:00.000Z',
  switches: { loyaltyCard: true, walletEnabled: true, appleReady: true, googleReady: true },
  google: {
    configured: true,
    classState: 'exists',
    last: { at: '2026-12-03T17:00:00.000Z', outcome: 'updated', code: null },
    lastSuccessAt: '2026-12-03T17:00:00.000Z',
    last24h: { updated: 2 },
  },
  apple: {
    configured: true,
    certificates: {
      signer: { notAfter: '2027-11-30T09:00:00.000Z', daysLeft: 362 },
      wwdr: { notAfter: '2030-02-20T00:00:00.000Z', daysLeft: 1175 },
    } as Record<string, unknown> | null,
    registrations: { total: 7, devices: 5, createdLast24h: 2 },
    push: {
      last: { at: '2026-12-03T16:00:00.000Z', outcome: 'ok', code: null },
      lastSuccessAt: '2026-12-03T16:00:00.000Z',
      last24h: { runs: 2, devices: 10, sent: 10, removed: 1, failed: 0 },
      failureCodes24h: {} as Record<string, number>,
    },
  },
  oldCards: { from: '2026-12-03T08:26:00.000Z', before: '2026-12-03T15:45:18.000Z', candidates: 9, customersInWindow: 12, withRegisteredDevice: 2, mailedAfter: 1, alreadyResent: 0 },
  refreshMail: { sent: 4, pending: 0, unconfirmed: 0, oldestOpenAt: null as string | null },
  ...over,
})
const push = (over: { last?: unknown; last24h?: Record<string, number>; codes?: Record<string, number> }) => {
  const base = summary().apple
  return {
    ...base,
    push: {
      ...base.push,
      ...(over.last !== undefined ? { last: over.last } : {}),
      last24h: { ...base.push.last24h, ...(over.last24h ?? {}) },
      failureCodes24h: over.codes ?? {},
    },
  }
}

function judge(input: unknown, args: string[] = ['--stdin']) {
  const run = spawnSync('python3', ['-B', SCRIPT, ...args], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  })
  return { code: run.status, out: run.stdout.trim(), err: run.stderr.trim() }
}

describe('the verdict', () => {
  it('a clean summary is one OK line with the day\'s counts, the class and the re-send, and no alert', () => {
    const { code, out } = judge(summary())
    expect(code).toBe(0)
    expect(out).toBe(
      'OK wallet: Apple push 24 oran 2 kor, 10 elkuldve, 0 hiba, 1 torolt regisztracio; regisztralt eszkoz 5 (24 oran +2); ' +
        'Google osztaly exists, utolso: updated 2026-12-03T17:00:00.000Z; ujrakuldes elkuldve 4, fut 0; Wallet be; ' +
        'Apple tanusitvany 362 nap (alairo), 1175 nap (WWDR)',
    )
    expect(out.split('\n')).toHaveLength(1)
  })

  it('an empty history is OK, not an error', () => {
    const empty = summary({
      google: { configured: false, classState: 'unknown', last: null, lastSuccessAt: null, last24h: {} },
      apple: {
        configured: false,
        registrations: { total: 0, devices: 0, createdLast24h: 0 },
        push: { last: null, lastSuccessAt: null, last24h: { runs: 0, devices: 0, sent: 0, removed: 0, failed: 0 }, failureCodes24h: {} },
      },
    })
    const { code, out } = judge(empty)
    expect(code).toBe(0)
    expect(out).toMatch(/^OK wallet: Apple push 24 oran 0 kor/)
    expect(out).toContain('utolso: meg nem volt')
  })

  it('a push whose LAST run is partial or failed alerts, naming the codes; a clean last run after a failure does not', () => {
    const partial = judge(summary({
      apple: push({ last: { at: '2026-12-03T16:00:00.000Z', outcome: 'partial', code: 'APNS_TIMEOUT' }, last24h: { failed: 1 }, codes: { APNS_TIMEOUT: 1 } }),
    }))
    expect(partial.code).toBe(1)
    expect(partial.out).toBe('RIASZT wallet: APNs push hiba (az utolso kor partial; kodok: APNS_TIMEOUT x1)')
    const failed = judge(summary({ apple: push({ last: { at: 'x', outcome: 'failed', code: 'HTTP 503 ServiceUnavailable' }, last24h: { failed: 2 }, codes: { 'HTTP 503 ServiceUnavailable': 2 } }) }))
    expect(failed.code).toBe(1)
    // one transient failure earlier in the day, then a clean run: not an alarm
    const healed = judge(summary({ apple: push({ last24h: { failed: 1 }, codes: { APNS_TIMEOUT: 1 } }) }))
    expect(healed.code).toBe(0)
  })

  it('three failures in the day alert even when the last run was clean; two do not', () => {
    const three = judge(summary({ apple: push({ last24h: { runs: 4, failed: 3 }, codes: { APNS_TIMEOUT: 2, 'HTTP 500 InternalServerError': 1 } }) }))
    expect(three.code).toBe(1)
    expect(three.out).toBe('RIASZT wallet: APNs push hiba (24 oran 3 hiba; kodok: APNS_TIMEOUT x2, HTTP 500 InternalServerError x1)')
    expect(judge(summary({ apple: push({ last24h: { failed: 2 }, codes: { APNS_TIMEOUT: 2 } }) })).code).toBe(0)
  })

  it('a dead token\'s removal is not a failure', () => {
    expect(judge(summary({ apple: push({ last24h: { removed: 5, failed: 0 } }) })).code).toBe(0)
  })

  it('a Google class that is not_found AFTER a successful refresh alerts; before the first save (never a success) it does not', () => {
    const lost = judge(summary({
      google: { configured: true, classState: 'not_found', last: { at: '2026-12-03T17:30:00.000Z', outcome: 'not_found', code: null }, lastSuccessAt: '2026-12-03T17:00:00.000Z', last24h: {} },
    }))
    expect(lost.code).toBe(1)
    expect(lost.out).toBe('RIASZT wallet: a Google osztaly not_found, pedig mar volt sikeres frissites (a kiadott Google kartyak nem frissulnek)')
    const first = judge(summary({
      google: { configured: true, classState: 'not_found', last: { at: '2026-12-03T17:30:00.000Z', outcome: 'not_found', code: null }, lastSuccessAt: null, last24h: {} },
    }))
    expect(first.code).toBe(0)
    // the OK line says WHY a not_found is no alarm, so that it is not read as a missed one (task wallet-google-not-found)
    expect(first.out).toContain('Google osztaly not_found, utolso: not_found 2026-12-03T17:30:00.000Z (meg nem volt sikeres frissites: az osztalyt az elso Google-mentes hozza letre, ez nem riasztas)')
    // and the explanation is only for a not_found: a clean `exists` line carries none
    expect(judge(summary()).out).not.toContain('Google-mentes')
  })

  it('a Google rejection or failure is shown but does not alert (it would stay "last" for days with nothing to do)', () => {
    const rejected = judge(summary({
      google: { configured: true, classState: 'unknown', last: { at: '2026-12-03T17:30:00.000Z', outcome: 'rejected', code: 'HTTP_403' }, lastSuccessAt: '2026-12-03T17:00:00.000Z', last24h: { rejected: 1 } },
    }))
    expect(rejected.code).toBe(0)
    expect(rejected.out).toContain('utolso: rejected 2026-12-03T17:30:00.000Z')
  })

  it('an OLD endpoint (no oldestOpenAt field) keeps the count rule: stuck re-send rows (the claim expired) alert with their count; a running re-send (pending) does not', () => {
    const stuck = judge(summary({ refreshMail: { sent: 2, pending: 0, unconfirmed: 3 } }))
    expect(stuck.code).toBe(1)
    expect(stuck.out).toBe('RIASZT wallet: a kartya-level ujrakuldes 3 sora beakadt (foglalt, sentAt nelkul, a foglalas lejart: legalabb fel orja)')
    const running = judge(summary({ refreshMail: { sent: 2, pending: 5, unconfirmed: 0 } }))
    expect(running.code).toBe(0)
    expect(running.out).toContain('fut 5')
  })

  // the oldest open row is measured in HOURS against the endpoint's own clock (generatedAt = 18:00 UTC in the fixture)
  const mail = (oldestOpenAt: string | null, extra: Record<string, number> = {}) =>
    summary({ refreshMail: { sent: 2, pending: 0, unconfirmed: 0, ...extra, oldestOpenAt } })

  it('an oldest open re-send row of 2 hours or more alerts, with the hours and the threshold', () => {
    const three = judge(mail('2026-12-03T15:00:00.000Z', { unconfirmed: 3 }))
    expect(three.code).toBe(1)
    expect(three.out).toBe('RIASZT wallet: a kartya-level ujrakuldes legregebbi nyitott sora 3.0 oraja all (kuszob 2 ora; fut 0, lejart 3)')
    const exactly = judge(mail('2026-12-03T16:00:00.000Z'))
    expect(exactly.code).toBe(1)
    expect(exactly.out).toContain('2.0 oraja')
  })

  it('a younger open row does not alert, even with expired claims (a first stuck send gets its second chance)', () => {
    const young = judge(mail('2026-12-03T16:30:00.000Z', { unconfirmed: 4 }))
    expect(young.code).toBe(0)
    expect(young.out).toContain('OK')
    expect(judge(mail('2026-12-03T16:00:01.000Z')).code).toBe(0)
  })

  it('no open row (null) is no alert', () => {
    expect(judge(mail(null)).code).toBe(0)
  })

  it('the age is measured against the endpoint\'s generatedAt, not the local clock', () => {
    // 3 hours before ITS clock, though years before today's: still 3 hours
    const old = judge(summary({ generatedAt: '2020-01-01T10:00:00.000Z', refreshMail: { sent: 0, pending: 0, unconfirmed: 0, oldestOpenAt: '2020-01-01T07:00:00.000Z' } }))
    expect(old.code).toBe(1)
    expect(old.out).toContain('3.0 oraja')
    // 1 hour before ITS clock: no alert
    const fresh = judge(summary({ generatedAt: '2020-01-01T10:00:00.000Z', refreshMail: { sent: 0, pending: 0, unconfirmed: 0, oldestOpenAt: '2020-01-01T09:00:00.000Z' } }))
    expect(fresh.code).toBe(0)
  })

  it('a time that cannot be read is no alert and no crash', () => {
    expect(judge(mail('not-a-time', { unconfirmed: 2 })).code).toBe(0)
  })

  it('several causes are one RIASZT line with all of them', () => {
    const { code, out } = judge(summary({
      apple: push({ last: { at: 'x', outcome: 'failed', code: 'X' }, last24h: { failed: 4 }, codes: { APNS_TIMEOUT: 4 } }),
      refreshMail: { sent: 0, pending: 0, unconfirmed: 1 },
    }))
    expect(code).toBe(1)
    expect(out.split('; ').length).toBeGreaterThanOrEqual(2)
    expect(out.startsWith('RIASZT wallet: APNs push hiba')).toBe(true)
    expect(out).toContain('1 sora beakadt')
  })

  it('anything that is not the summary is exit 2, never OK and never RIASZT', () => {
    for (const body of [{ statusCode: 404, message: 'Not Found' }, [], 'nem JSON {']) {
      const { code, out } = judge(body)
      expect(code, JSON.stringify(body)).toBe(2)
      expect(out).toMatch(/^NEM OLVASHATO wallet:/)
    }
    const noRefresh = summary() as Record<string, unknown>
    delete noRefresh.refreshMail
    expect(judge(noRefresh).out).toBe('NEM OLVASHATO wallet: az osszesito nem olvashato (hianyzo kulcs: refreshMail)')
  })

  it('--minta reads a file instead of the network, and a missing file is exit 2', () => {
    const root = mkdtempSync(join(tmpdir(), 'wallet-minta-'))
    try {
      const file = join(root, 'valasz.json')
      writeFileSync(file, JSON.stringify(summary({ refreshMail: { sent: 0, pending: 0, unconfirmed: 2 } })))
      const run = spawnSync('python3', ['-B', SCRIPT, '--minta', file], { encoding: 'utf8' })
      expect(run.status).toBe(1)
      expect(run.stdout).toContain('2 sora beakadt')
      const missing = spawnSync('python3', ['-B', SCRIPT, '--minta', join(root, 'nincs.json')], { encoding: 'utf8' })
      expect(missing.status).toBe(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // task wallet-tanusitvany-lejarat (card 63b460ec): the Apple certificates' expiry, from GET /health/wallet apple.certificates (acropora-os #3252).
  const withCerts = (signer: unknown, wwdr: unknown = { notAfter: '2030-02-20T00:00:00.000Z', daysLeft: 1175 }) =>
    summary({ apple: { ...summary().apple, certificates: { signer, wwdr } } })

  it('an Apple certificate with fewer than 30 days left alerts, naming which one, the days and the date; 30 days is still OK', () => {
    const near = judge(withCerts({ notAfter: '2027-01-02T09:00:00.000Z', daysLeft: 29 }))
    expect(near.code).toBe(1)
    expect(near.out).toBe('RIASZT wallet: az Apple alairo tanusitvany 29 nap mulva jar le (2027-01-02T09:00:00.000Z; kuszob 30 nap)')
    const wwdr = judge(withCerts({ notAfter: '2027-11-30T09:00:00.000Z', daysLeft: 362 }, { notAfter: '2027-01-02T00:00:00.000Z', daysLeft: 5 }))
    expect(wwdr.code).toBe(1)
    expect(wwdr.out).toContain('az Apple WWDR tanusitvany 5 nap mulva jar le')
    const edge = judge(withCerts({ notAfter: '2027-01-03T09:00:00.000Z', daysLeft: 30 }))
    expect(edge.code).toBe(0)
    expect(edge.out).toContain('Apple tanusitvany 30 nap (alairo)')
  })

  it('an expired certificate (zero or negative days) is said as expired, not as "0 days"', () => {
    for (const days of [0, -3]) {
      const { code, out } = judge(withCerts({ notAfter: '2026-12-01T09:00:00.000Z', daysLeft: days }))
      expect(code).toBe(1)
      expect(out).toContain('az Apple alairo tanusitvany LEJART (2026-12-01T09:00:00.000Z)')
      expect(out).not.toContain('nap mulva')
    }
  })

  it('a certificate whose date cannot be read (nulls, a bad time, a non-integer count) alerts: an unreadable certificate is never OK', () => {
    for (const bad of [
      { notAfter: null, daysLeft: null },
      { notAfter: 'nem ido', daysLeft: 100 },
      { notAfter: '2027-11-30T09:00:00.000Z', daysLeft: '100' },
      { notAfter: '2027-11-30T09:00:00.000Z', daysLeft: true },
      null,
    ]) {
      const { code, out } = judge(withCerts(bad))
      expect(code, JSON.stringify(bad)).toBe(1)
      expect(out).toContain('az Apple alairo tanusitvany lejarata nem olvashato')
    }
  })

  it('an OLD endpoint (no certificates field) does not alert, and the OK line says the expiry is not measurable; Apple off or null is silent', () => {
    const old = summary()
    delete (old.apple as Record<string, unknown>).certificates
    const { code, out } = judge(old)
    expect(code).toBe(0)
    expect(out).toMatch(/; Apple tanusitvany lejarata nem merheto \(a vegpont meg nem adja\)$/)
    const off = judge(summary({ apple: { ...summary().apple, configured: false, certificates: null } }))
    expect(off.code).toBe(0)
    expect(off.out).not.toContain('tanusitvany')
  })

  it('Apple configured but certificates null alerts (the endpoint cannot say that: the expiry would silently go unmeasured); Apple not configured with null stays silent', () => {
    const broken = judge(summary({ apple: { ...summary().apple, certificates: null } }))
    expect(broken.code).toBe(1)
    expect(broken.out).toContain('apple.certificates null')
    const off = judge(summary({ apple: { ...summary().apple, configured: false, certificates: null } }))
    expect(off.code).toBe(0)
  })

  it('both certificates near the end are one RIASZT line with both, and a push alert joins them', () => {
    const { code, out } = judge(
      summary({
        apple: {
          ...push({ last: { at: '2026-12-03T17:30:00.000Z', outcome: 'failed', code: 'APNS_TIMEOUT' }, codes: { APNS_TIMEOUT: 1 } }),
          certificates: { signer: { notAfter: '2026-12-20T00:00:00.000Z', daysLeft: 14 }, wwdr: { notAfter: '2026-12-10T00:00:00.000Z', daysLeft: 4 } },
        },
      }),
    )
    expect(code).toBe(1)
    expect(out).toContain('APNs push hiba')
    expect(out).toContain('az Apple alairo tanusitvany 14 nap mulva jar le')
    expect(out).toContain('az Apple WWDR tanusitvany 4 nap mulva jar le')
    expect(out.split('\n')).toHaveLength(1)
  })

  it('a switched-off Wallet is OK by default (with the "Wallet KI" mark), and RIASZT only with --wallet-be-kell', () => {
    // the real endpoint says Apple is not configured when the Wallet is off (appleReady needs the switch), and then has no certificates
    const off = summary({
      switches: { loyaltyCard: true, walletEnabled: false, appleReady: false, googleReady: false },
      apple: { ...summary().apple, configured: false, certificates: null },
    })
    const byDefault = judge(off)
    expect(byDefault.code).toBe(0)
    expect(byDefault.out).toMatch(/; Wallet KI$/)
    const required = judge(off, ['--stdin', '--wallet-be-kell'])
    expect(required.code).toBe(1)
    expect(required.out).toBe('RIASZT wallet: a Wallet ki van kapcsolva (switches.walletEnabled hamis), pedig be kell legyen')
    // with the Wallet on, the flag changes nothing
    expect(judge(summary(), ['--stdin', '--wallet-be-kell']).code).toBe(0)
  })

  it('the line carries only counts, times and outcome names: nothing that looks like an address or a customer', () => {
    const lines = [judge(summary()).out, judge(summary({ refreshMail: { sent: 0, pending: 0, unconfirmed: 1 } })).out]
    for (const line of lines) expect(line).not.toMatch(/@|VEVO-|customer|email|displayName/i)
  })
})

describe('the live path', () => {
  const root = mkdtempSync(join(tmpdir(), 'wallet-egeszseg-'))
  const password = join(root, 'jelszo')
  const seen: string[] = []
  let server: Server
  let base = ''
  let answer: { status: number; body: unknown; raw?: string } = { status: 200, body: summary() }

  beforeAll(async () => {
    writeFileSync(password, 'titok-jelszo\n')
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${req.headers.cookie ?? '-'} ${body}`)
        if (req.method === 'POST' && req.url === '/auth/login/password') {
          res.writeHead(201, { 'Set-Cookie': 'acropora_session=s1; Path=/', 'Content-Type': 'application/json' })
          res.end('{}')
          return
        }
        if (req.method === 'GET' && req.url === '/health/wallet' && req.headers.cookie?.includes('acropora_session=s1')) {
          res.writeHead(answer.status, { 'Content-Type': 'application/json' })
          res.end(answer.raw ?? JSON.stringify(answer.body))
          return
        }
        res.writeHead(401)
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => {
    server.close()
    rmSync(root, { recursive: true, force: true })
  })

  const live = (url = base) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      execFile('python3', ['-B', SCRIPT], { env: { ...process.env, OS_FLOTTA_BASE: url, OS_FLOTTA_JELSZO: password } },
        (error, stdout) => resolve({ code: error ? (error as { code?: number }).code ?? 1 : 0, out: stdout.trim() }))
    })

  it('logs in with the fleet account, reads the one endpoint with the session, writes nothing, and answers one line', async () => {
    seen.length = 0
    answer = { status: 200, body: summary() }
    const { code, out } = await live()
    expect(code).toBe(0)
    expect(out).toMatch(/^OK wallet:/)
    expect(seen).toEqual([
      'POST /auth/login/password - {"email": "flotta@acropora.hu", "password": "titok-jelszo"}',
      'GET /health/wallet acropora_session=s1 ',
    ])
  })

  it('the endpoint not live yet (404) is exit 2 with the reason said, not RIASZT', async () => {
    answer = { status: 404, body: { statusCode: 404 } }
    const { code, out } = await live()
    expect(code).toBe(2)
    expect(out).toBe('NEM OLVASHATO wallet: az osszesito nem olvashato (HTTP 404) (a #3197 vegpont meg nincs elesben)')
  })

  it('a refusal (403), a body that is not JSON and a server that is down are all exit 2', async () => {
    answer = { status: 403, body: {} }
    expect((await live()).code).toBe(2)
    answer = { status: 200, body: null, raw: '[not json' }
    expect((await live()).code).toBe(2)
    expect((await live('http://127.0.0.1:1')).code).toBe(2)
  })
})
