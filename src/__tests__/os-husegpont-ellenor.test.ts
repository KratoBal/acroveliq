// scripts/os-husegpont-ellenor.py (card e184b859, task t-20261203-husegpont-egyeztetes): the store points' UNAS writes, one line.
// WHAT TURNS THIS RED: a DIVERGED row of the last 26 hours, a PENDING row older than an hour, or a write switch lost while the
// points go to the UNAS, answered OK; an old DIVERGED row (already seen) or a fresh PENDING one answered RIASZT; an unreadable
// summary answered OK or with exit 0; the line carrying more than counts, times and the sale's number; the live path not
// logging in before it reads, or reading another endpoint.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'os-husegpont-ellenor.py')
const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

const ledger = (over: Record<string, unknown> = {}) => ({
  byState: { DONE: 12 },
  pendingByAge: { under15m: 1, under1h: 0, under24h: 0, over24h: 0 },
  skippedByReason: { NO_UNAS_ACCOUNT: 2 },
  lastDoneAt: ago(5),
  doneLast24h: 12,
  diverged: [] as unknown[],
  ...over,
})
const summary = (over: Record<string, unknown> = {}) => ({
  generatedAt: new Date(now).toISOString(),
  switches: { enabled: true, write: true, approvalSet: true, percent: 3 },
  accruals: ledger(),
  reversals: ledger({ byState: {}, doneLast24h: 0, lastDoneAt: null, pendingByAge: {} }),
  ...over,
})

function judge(input: unknown) {
  const run = spawnSync('python3', ['-B', SCRIPT, '--stdin'], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  })
  return { code: run.status, out: run.stdout.trim(), err: run.stderr.trim() }
}

describe('the verdict', () => {
  it('a clean summary is one OK line with the day\'s writes and the last one', () => {
    const { code, out } = judge(summary())
    expect(code).toBe(0)
    expect(out).toMatch(/^OK husegpont: 24 oran belul 12 iras, utolso: \d{4}-\d\d-\d\d \d\d:\d\d UTC, friss PENDING 1$/)
    expect(out.split('\n')).toHaveLength(1)
  })

  it('the store redemption (e295215d): a DIVERGED row of the window alerts with its id and reason, an old one and a missing section do not', () => {
    const redemptions = (over: Record<string, unknown> = {}) => ({
      byState: { COMPLETED: 3 },
      openByAge: { under15m: 1, under1h: 1, under24h: 0, over24h: 0 },
      diverged: [] as unknown[],
      ...over,
    })
    const clean = judge(summary({ redemptions: redemptions() }))
    expect(clean.code).toBe(0)
    const fresh = judge(summary({
      redemptions: redemptions({
        diverged: [{ redemptionId: 'cmredemption7xyz', reason: 'ACCOUNT_CHANGED', points: 300, updatedAt: ago(30) }],
      }),
    }))
    expect(fresh.code).toBe(1)
    expect(fresh.out).toBe('RIASZT husegpont: ELTERES (bevaltas) 1: cmredemption ACCOUNT_CHANGED')
    const old = judge(summary({
      redemptions: redemptions({
        diverged: [{ redemptionId: 'cmredemption7xyz', reason: 'ACCOUNT_CHANGED', points: 300, updatedAt: ago(27 * 60) }],
      }),
    }))
    expect(old.code).toBe(0)
    // an OS before the redemption: no section, nothing to say about it
    expect(judge(summary()).code).toBe(0)
  })

  it('a DIVERGED row without a readable time alerts instead of failing (barracuda on #432)', () => {
    for (const updatedAt of [undefined, null, 'tegnap', 42]) {
      const run = judge(summary({
        accruals: ledger({ diverged: [{ salesOrderId: 'so_2', orderNumber: 'POS-2', reason: 'X', updatedAt }] }),
        redemptions: { byState: {}, openByAge: {}, diverged: [{ redemptionId: 'cmred2', reason: 'Y', points: 1, updatedAt }] },
      }))
      expect(run.code, String(updatedAt)).toBe(1)
      expect(run.err, String(updatedAt)).toBe('')
      expect(run.out).toBe('RIASZT husegpont: ELTERES (jovairas) 1: POS-2; ELTERES (bevaltas) 1: cmred2 Y')
    }
  })

  it('an unresolved redemption DIVERGED row alerts after the window too, until a person decides (byState, no window)', () => {
    const run = judge(summary({
      redemptions: { byState: { DIVERGED: 2 }, openByAge: {}, diverged: [] },
    }))
    expect(run.code).toBe(1)
    expect(run.out).toBe('RIASZT husegpont: feloldatlan bevaltas-elteres 2, ember dont rola')
    const resolved = judge(summary({
      redemptions: { byState: { UNDONE: 2 }, openByAge: {}, diverged: [] },
    }))
    expect(resolved.code).toBe(0)
  })

  it('a store redemption open for more than an hour alerts; one younger does not', () => {
    const stuck = judge(summary({
      redemptions: { byState: { UNDO_PENDING: 1 }, openByAge: { under15m: 0, under1h: 0, under24h: 1, over24h: 0 }, diverged: [] },
    }))
    expect(stuck.code).toBe(1)
    expect(stuck.out).toBe('RIASZT husegpont: beragadt bevaltas 1, egy oranal regebben nyitott')
    const young = judge(summary({
      redemptions: { byState: { UNDO_PENDING: 1 }, openByAge: { under15m: 0, under1h: 1, under24h: 0, over24h: 0 }, diverged: [] },
    }))
    expect(young.code).toBe(0)
  })

  // the points of a till return go back to the shop's ledger (card 3b24c63d): a stopped one is a debt to the customer
  it('a return whose points did not get back alerts until a person decides, and so does one waiting for over an hour', () => {
    const credits = (over: Record<string, unknown> = {}) => summary({
      returnCredits: { byState: { DONE: 4, RESOLVED: 1, PENDING: 1 }, pendingByAge: { under15m: 0, under1h: 1, under24h: 0, over24h: 0 }, diverged: [], ...over },
    })
    expect(judge(credits()).code).toBe(0)
    const old = { orderNumber: 'POS-7', reason: 'GAVE_UP', updatedAt: ago(60 * 24 * 30) }
    const stopped = judge(credits({ byState: { DIVERGED: 2 }, diverged: [old, { ...old, orderNumber: 'POS-8', reason: 'NO_CUSTOMER' }] }))
    expect(stopped.code).toBe(1)
    expect(stopped.out).toBe('RIASZT husegpont: visszavetel pontja nem ment vissza 2: POS-7 GAVE_UP, POS-8 NO_CUSTOMER')
    // the count alone is enough
    expect(judge(credits({ byState: { DIVERGED: 1 } })).out).toBe('RIASZT husegpont: visszavetel pontja nem ment vissza 1: nincs megnevezve')
    for (const ages of [{ under24h: 1 }, { over24h: 1 }]) {
      const waiting = judge(credits({ pendingByAge: ages }))
      expect(waiting.code).toBe(1)
      expect(waiting.out).toBe('RIASZT husegpont: beragadt PENDING (visszavetel pontja) 1, egy oranal regebbi')
    }
  })

  it('a DIVERGED row of the last 26 hours alerts with the sale\'s number; an older one does not', () => {
    const fresh = judge(summary({
      accruals: ledger({
        diverged: [{ salesOrderId: 'so_1', orderNumber: 'POS-20261203-0001', reason: 'BALANCE_MOVED', updatedAt: ago(30) }],
      }),
    }))
    expect(fresh.code).toBe(1)
    expect(fresh.out).toBe('RIASZT husegpont: ELTERES (jovairas) 1: POS-20261203-0001')
    const old = judge(summary({
      accruals: ledger({
        diverged: [{ salesOrderId: 'so_1', orderNumber: 'POS-1', reason: 'BALANCE_MOVED', updatedAt: ago(27 * 60) }],
      }),
    }))
    expect(old.code).toBe(0)
  })

  it('a PENDING row older than an hour alerts, on the accruals and on the reversals; a fresh one does not', () => {
    const stuck = judge(summary({
      accruals: ledger({ pendingByAge: { under15m: 0, under1h: 3, under24h: 1, over24h: 1 } }),
      reversals: ledger({ pendingByAge: { under24h: 1 } }),
    }))
    expect(stuck.code).toBe(1)
    expect(stuck.out).toBe(
      'RIASZT husegpont: beragadt PENDING (jovairas) 2, egy oranal regebbi; beragadt PENDING (visszavonas) 1, egy oranal regebbi',
    )
    expect(judge(summary({ accruals: ledger({ pendingByAge: { under15m: 4, under1h: 6 } }) })).code).toBe(0)
  })

  it('a lost write switch or approval, while the points go to the UNAS, alerts; with the UNAS route off it does not', () => {
    const off = judge(summary({ switches: { enabled: true, write: false, approvalSet: true, percent: 3 } }))
    expect(off.code).toBe(1)
    expect(off.out).toMatch(/az iras ki van kapcsolva/)
    const noApproval = judge(summary({ switches: { enabled: true, write: false, approvalSet: false, percent: 3 } }))
    expect(noApproval.out).toMatch(/nincs jovahagyas/)
    expect(judge(summary({ switches: { enabled: false, write: false, approvalSet: false, percent: 3 } })).code).toBe(0)
  })

  it('an unreadable summary is RIASZT with exit 2, never OK', () => {
    const broken = judge('{nem json')
    expect(broken.code).toBe(2)
    expect(broken.out).toBe('RIASZT husegpont: az osszesito nem olvashato (JSONDecodeError)')
  })

  it('a valid JSON of another shape (an empty object, an error object, a list) is exit 2, not an empty OK (barracuda, #426)', () => {
    expect(judge({})).toEqual({
      code: 2,
      out: 'RIASZT husegpont: az osszesito nem olvashato (hianyzo kulcs: switches, accruals, reversals)',
      err: '',
    })
    const error = judge({ statusCode: 500, message: 'Internal server error' })
    expect(error.code).toBe(2)
    expect(judge([]).out).toBe('RIASZT husegpont: az osszesito nem olvashato (nem objektum)')
    const noReversals = summary() as Record<string, unknown>
    delete noReversals.reversals
    expect(judge(noReversals).out).toBe('RIASZT husegpont: az osszesito nem olvashato (hianyzo kulcs: reversals)')
  })
})

describe('the live path', () => {
  const root = mkdtempSync(join(tmpdir(), 'husegpont-'))
  const password = join(root, 'jelszo')
  const seen: string[] = []
  let server: Server
  let base = ''
  let answer: { status: number; body: unknown } = { status: 200, body: summary() }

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
        if (req.method === 'GET' && req.url === '/health/pos-loyalty-unas' && req.headers.cookie?.includes('acropora_session=s1')) {
          res.writeHead(answer.status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(answer.body))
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

  const live = () =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      execFile('python3', ['-B', SCRIPT], { env: { ...process.env, OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: password } },
        (error, stdout) => resolve({ code: error ? (error as { code?: number }).code ?? 1 : 0, out: stdout.trim() }))
    })

  it('logs in with the fleet account, reads the one endpoint with the session, and answers one line', async () => {
    seen.length = 0
    answer = { status: 200, body: summary() }
    const { code, out } = await live()
    expect(code).toBe(0)
    expect(out).toMatch(/^OK husegpont:/)
    expect(seen).toEqual([
      'POST /auth/login/password - {"email": "flotta@acropora.hu", "password": "titok-jelszo"}',
      'GET /health/pos-loyalty-unas acropora_session=s1 ',
    ])
  })

  it('a 403 from the endpoint is RIASZT with exit 2', async () => {
    answer = { status: 403, body: {} }
    const { code, out } = await live()
    expect(code).toBe(2)
    expect(out).toBe('RIASZT husegpont: az osszesito nem olvashato (HTTP 403)')
  })
})
