// scripts/os-ajanlas-ellenor.py (card 2b3983e1, task t-20261205-ajanlas-heartbeat): the live water-measurement recommendation, one line, read
// from the OS's GET /aquariums/measurement-recommendations/summary (acropora-os #3236, #3238).
// WHAT TURNS THIS RED: an approved row without text, a row on a ReefClub aquarium, a row without an AI draft, or a new draft (asked on or
// after 2026-10-15) missing one of the three headings answered OK; a draft from before the three parts (the two October 13 rows in
// production) answered RIASZT; the JEV supply alone answered RIASZT; an endpoint that is not live (404), a refusal (403), a body that is not
// the summary or not JSON answered RIASZT or OK instead of exit 2; the password in the output; the live path not logging in before it
// reads, reading another endpoint, or writing anything.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'os-ajanlas-ellenor.py')
const THREE = ['Vélemény', 'Javaslat', 'Ajánlott termékek']

const draft = (over: Record<string, unknown> = {}) => ({
  id: 'r-uj',
  status: 'APPROVED',
  aiModel: 'gpt-5.1',
  aiRequestedAt: '2026-12-03T12:34:04.217Z',
  candidateCount: 6,
  draftLength: 1962,
  headings: THREE,
  ...over,
})

/** The summary as the endpoint answers it; `rows` and `drafts` replace their parts. */
const summary = (rows: Record<string, unknown> = {}, drafts: unknown[] = [draft()]) => ({
  countedAt: '2026-12-05T16:00:00.000Z',
  rows: {
    total: 2,
    aiAnswered: 2,
    byStatus: { DRAFT: 0, APPROVED: 2 },
    requestedLastDay: 0,
    emptyCandidateLists: 0,
    approvedWithoutText: 0,
    onReefClubAquariums: 0,
    firstRequestedAt: '2026-11-19T06:02:37.983Z',
    lastRequestedAt: '2026-12-03T12:34:04.217Z',
    ...rows,
  },
  latestDrafts: drafts,
  jevSupply: { byStatus: { MISSING: 99, UNVERIFIED: 8 }, usable: 8 },
})

function judge(input: unknown, args: string[] = ['--stdin']) {
  const run = spawnSync('python3', ['-B', SCRIPT, ...args], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  })
  return { code: run.status, out: run.stdout.trim(), err: run.stderr.trim() }
}

describe('the verdict', () => {
  it('a clean summary is one OK line with the counts, the last request, the three-part drafts and the JEV supply', () => {
    const { code, out } = judge(summary())
    expect(code).toBe(0)
    expect(out).toBe(
      'OK ajanlas: 2 sor (AI-valasz 2, jovahagyott 2, vazlat 0, utolso napban kert 0); utolso keres 2026-12-03T12:34:04.217Z; ' +
        'uj vazlatok harom resszel 1/1; JEV jeloltet adhat 8; bukott keresek: nincs a kiadasban',
    )
    expect(out.split('\n')).toHaveLength(1)
  })

  it('no row yet (before switching on) is OK, not an error', () => {
    const { code, out } = judge(summary({ total: 0, aiAnswered: 0, byStatus: { DRAFT: 0, APPROVED: 0 }, lastRequestedAt: null }, []))
    expect(code).toBe(0)
    expect(out).toMatch(/^OK ajanlas: 0 sor .*utolso keres meg nem volt; uj vazlatok harom resszel 0\/0;/)
  })

  it('an approved row without text alerts', () => {
    const { code, out } = judge(summary({ approvedWithoutText: 1 }))
    expect(code).toBe(1)
    expect(out).toBe('RIASZT ajanlas: 1 jovahagyott sor jovahagyott szoveg nelkul (ures ajanlas menne a vevonek)')
  })

  it('a row on a ReefClub aquarium alerts', () => {
    const { code, out } = judge(summary({ onReefClubAquariums: 2 }))
    expect(code).toBe(1)
    expect(out).toBe('RIASZT ajanlas: 2 ajanlas-sor ReefClub-medencen (az irasi ut elutasitja)')
  })

  it('a row without an AI draft alerts (only a successful AI request writes a row)', () => {
    const { code, out } = judge(summary({ total: 3, aiAnswered: 2 }))
    expect(code).toBe(1)
    expect(out).toBe('RIASZT ajanlas: 1 ajanlas-sor AI-valasz nelkul (sort csak a sikeres AI-keres ir)')
  })

  it('a new draft (asked on or after 2026-10-15) missing a heading alerts, naming it; one asked before does not', () => {
    const fresh = draft({ id: 'r-hiany', status: 'DRAFT', aiRequestedAt: '2026-11-01T08:00:00Z', headings: ['Vélemény', 'Javaslat'] })
    const old = draft({ id: 'r-okt13', status: 'DRAFT', aiRequestedAt: '2026-10-13T09:00:00Z', headings: [] })
    const both = judge(summary({}, [fresh, old]))
    expect(both.code).toBe(1)
    expect(both.out).toBe('RIASZT ajanlas: uj vazlat a harom resz nelkul: r-hiany (DRAFT, 2026-11-01T08:00:00Z, reszek 2/3)')
    const onlyOld = judge(summary({}, [draft(), old]))
    expect(onlyOld.code).toBe(0)
    expect(onlyOld.out).toMatch(/uj vazlatok harom resszel 1\/1, #37 elotti 1;/)
  })

  it('the boundary is the cutoff itself: a draft asked exactly at 2026-10-15T00:00Z is new', () => {
    const { code } = judge(summary({}, [draft({ aiRequestedAt: '2026-10-15T00:00:00Z', headings: [] })]))
    expect(code).toBe(1)
  })

  it('a draft without a readable time is checked as new, not skipped', () => {
    const { code, out } = judge(summary({}, [draft({ id: 'r-ido', aiRequestedAt: 'nem ido', headings: [] })]))
    expect(code).toBe(1)
    expect(out).toContain('r-ido')
  })

  it('an empty JEV supply is shown but does not alert', () => {
    const { code, out } = judge({ ...summary(), jevSupply: { byStatus: {}, usable: 0 } })
    expect(code).toBe(0)
    expect(out).toMatch(/JEV jeloltet adhat 0;/)
  })

  /*
    THE FAILED AI REQUESTS (acropora-os #3241, t-20261205-ajanlas-bukott-keres, murena 66698). WHAT TURNS IT RED: a failure in the last 24
    hours with no success after it answered OK; a failure followed by a success, or one older than 24 hours, answered RIASZT; the window
    measured against the local clock instead of countedAt; a summary without the field (before #3241) answered RIASZT or exit 2.
  */
  const failed = (over: Record<string, unknown> = {}) => ({
    last24h: 2,
    byCategoryLast24h: { TIMEOUT: 1, NOT_CONFIGURED: 1 },
    lastFailedAt: '2026-12-05T15:00:00.000Z',
    lastFailedCategory: 'TIMEOUT',
    ...over,
  })

  it('a failure in the last 24 hours with no success after it alerts, naming the category and the breakdown', () => {
    const { code, out } = judge({ ...summary(), failedRequests: failed() })
    expect(code).toBe(1)
    expect(out).toBe(
      'RIASZT ajanlas: bukott AI-keres 2026-12-05T15:00:00.000Z (TIMEOUT), utana nem volt sikeres; 24 oran 2 bukas (NOT_CONFIGURED 1, TIMEOUT 1)',
    )
  })

  it('a failure followed by a successful request is shown but does not alert', () => {
    const { code, out } = judge({ ...summary({ lastRequestedAt: '2026-12-05T15:30:00.000Z' }), failedRequests: failed() })
    expect(code).toBe(0)
    expect(out).toMatch(/; bukott 24 oran 2$/)
  })

  it('a failure before any success (lastRequestedAt null) alerts, NOT_CONFIGURED included', () => {
    const { code, out } = judge({
      ...summary({ total: 0, aiAnswered: 0, byStatus: { DRAFT: 0, APPROVED: 0 }, lastRequestedAt: null }, []),
      failedRequests: failed({ last24h: 1, byCategoryLast24h: { NOT_CONFIGURED: 1 }, lastFailedCategory: 'NOT_CONFIGURED' }),
    })
    expect(code).toBe(1)
    expect(out).toMatch(/\(NOT_CONFIGURED\), utana nem volt sikeres; 24 oran 1 bukas \(NOT_CONFIGURED 1\)$/)
  })

  it('a failure older than 24 hours (by countedAt) does not alert, even with no success after it', () => {
    const { code } = judge({
      ...summary({ lastRequestedAt: '2026-12-01T10:00:00.000Z' }),
      failedRequests: failed({ last24h: 0, byCategoryLast24h: {}, lastFailedAt: '2026-12-04T15:59:00.000Z' }),
    })
    expect(code).toBe(0)
  })

  it('the window is measured against countedAt, not the local clock (a summary from 2020 still judges its own day)', () => {
    const old = { ...summary({ lastRequestedAt: '2020-01-01T00:00:00.000Z' }), countedAt: '2020-01-02T12:00:00.000Z' }
    expect(judge({ ...old, failedRequests: failed({ lastFailedAt: '2020-01-02T10:00:00.000Z' }) }).code).toBe(1)
  })

  it('a failedRequests that is not an object is shown, never an alert and never exit 2', () => {
    const { code, out } = judge({ ...summary(), failedRequests: 'nem objektum' })
    expect(code).toBe(0)
    expect(out).toMatch(/; bukott keresek: olvashatatlan$/)
  })

  it('several causes are one RIASZT line with all of them', () => {
    const { code, out } = judge(summary({ approvedWithoutText: 1, onReefClubAquariums: 1 }))
    expect(code).toBe(1)
    expect(out.split('\n')).toHaveLength(1)
    expect(out.split('; ')).toHaveLength(2)
  })

  it('anything that is not the summary is exit 2, never OK and never RIASZT', () => {
    for (const input of ['[not json', 'null', '[]', '{}', JSON.stringify({ rows: {}, latestDrafts: {}, jevSupply: {} })]) {
      const { code, out } = judge(input)
      expect(code, input).toBe(2)
      expect(out, input).toMatch(/^NEM OLVASHATO ajanlas:/)
    }
  })

  it('--minta reads a file instead of the network, and a missing file is exit 2', () => {
    const root = mkdtempSync(join(tmpdir(), 'ajanlas-minta-'))
    try {
      const file = join(root, 'valasz.json')
      writeFileSync(file, JSON.stringify(summary({ onReefClubAquariums: 1 })))
      expect(judge('', ['--minta', file]).code).toBe(1)
      expect(judge('', ['--minta', join(root, 'nincs.json')]).code).toBe(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the live path', () => {
  const root = mkdtempSync(join(tmpdir(), 'ajanlas-ellenor-'))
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
        if (req.method === 'GET' && req.url === '/aquariums/measurement-recommendations/summary' && req.headers.cookie?.includes('acropora_session=s1')) {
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

  it('logs in with the fleet account, reads the one endpoint with the session, writes nothing, never prints the password', async () => {
    seen.length = 0
    answer = { status: 200, body: summary() }
    const { code, out } = await live()
    expect(code).toBe(0)
    expect(out).toMatch(/^OK ajanlas:/)
    expect(out).not.toContain('titok-jelszo')
    expect(seen).toEqual([
      'POST /auth/login/password - {"email": "flotta@acropora.hu", "password": "titok-jelszo"}',
      'GET /aquariums/measurement-recommendations/summary acropora_session=s1 ',
    ])
  })

  it('the endpoint not live (404) and a refusal (403) are exit 2 with the reason said, not RIASZT', async () => {
    answer = { status: 404, body: { statusCode: 404 } }
    expect(await live()).toEqual({ code: 2, out: 'NEM OLVASHATO ajanlas: az osszesito nem olvashato (HTTP 404) (a #3236 vegpont nincs elesben)' })
    answer = { status: 403, body: {} }
    expect(await live()).toEqual({
      code: 2,
      out: 'NEM OLVASHATO ajanlas: az osszesito nem olvashato (HTTP 403) (a fiok nem latja: aquariums.view, belso fiok)',
    })
  })

  it('a body that is not JSON and a server that is down are exit 2', async () => {
    answer = { status: 200, body: null, raw: '[not json' }
    expect((await live()).code).toBe(2)
    expect((await live('http://127.0.0.1:1')).code).toBe(2)
  })
})
