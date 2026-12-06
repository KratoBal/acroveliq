// scripts/token-visszavonas-ellenor.sh (Security Baseline B60, task b60-visszavonas-ellenor): after a revocation, one read-only call with
// the old token says whether the service refuses it.
// WHAT TURNS THIS RED: a 401 not read as refused, a 200 not read as alive; a 403 read as a revocation (it is a valid token without the
// right); no answer or a 5xx read as alive or refused instead of exit 2; --var not deciding the exit code; the wrong path asked for a kind;
// the token missing from the Authorization header, or appearing in the output; a missing or empty token file not stopping with exit 2.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'token-visszavonas-ellenor.sh')
const ALIVE = 'elo-token-0123456789'
const REVOKED = 'visszavont-token-9876543210'
const FORBIDDEN = 'nincs-joga-token-5555'

let server: Server
let base = ''
let dir = ''
const seen: { path: string; auth: string | undefined; method: string }[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'token-ellenor-'))
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', auth: req.headers.authorization, method: req.method ?? '' })
    if (req.url?.startsWith('/hiba')) return void res.writeHead(500).end()
    const auth = req.headers.authorization
    if (auth === `Bearer ${ALIVE}`) return void res.writeHead(200, { 'content-type': 'application/json' }).end('[]')
    if (auth === `Bearer ${FORBIDDEN}`) return void res.writeHead(403).end()
    res.writeHead(401).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const tokenFile = (value: string) => {
  const f = join(dir, `t-${Math.random().toString(36).slice(2)}`)
  writeFileSync(f, `${value}\n`)
  return f
}
const run = (args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile('bash', [SCRIPT, ...args], { timeout: 30_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
    ),
  )

describe('token-visszavonas-ellenor.sh (B60)', () => {
  it('a working token is alive (200), a revoked one refused (401)', async () => {
    const alive = await run(['dashboard', tokenFile(ALIVE), '--host', base])
    expect(alive.code).toBe(0)
    expect(alive.out).toMatch(/HTTP 200 -> ELO/)
    const revoked = await run(['dashboard', tokenFile(REVOKED), '--host', base])
    expect(revoked.code).toBe(0)
    expect(revoked.out).toMatch(/HTTP 401 -> ELUTASITVA/)
  })

  it('--var decides the exit code: the expected answer 0, the other verdict 1', async () => {
    expect((await run(['coolify', tokenFile(REVOKED), '--host', base, '--var', '401'])).code).toBe(0)
    expect((await run(['coolify', tokenFile(ALIVE), '--host', base, '--var', '401'])).code).toBe(1)
    expect((await run(['coolify', tokenFile(ALIVE), '--host', base, '--var', '200'])).code).toBe(0)
  })

  it('a 403 is a valid token without the right, never a revocation', async () => {
    const r = await run(['dashboard', tokenFile(FORBIDDEN), '--host', base, '--var', '401'])
    expect(r.out).toMatch(/HTTP 403 -> ELO .*NEM visszavonas/)
    expect(r.code).toBe(1)
  })

  it('no answer or a 5xx is not measurable (exit 2), never alive or refused', async () => {
    const down = await run(['dashboard', tokenFile(ALIVE), '--host', 'http://127.0.0.1:1', '--var', '401'])
    expect(down.code).toBe(2)
    expect(down.out).toMatch(/NEM MERHETO/)
    const err = await run(['dashboard', tokenFile(ALIVE), '--host', `${base}/hiba`])
    expect(err.code).toBe(2)
    expect(err.out).toMatch(/HTTP 500 -> NEM MERHETO/)
  })

  it('asks the read-only path of each kind, with the token in the header and nowhere in the output', async () => {
    seen.length = 0
    const c = await run(['coolify', tokenFile(ALIVE), '--host', base])
    const d = await run(['dashboard', tokenFile(ALIVE), '--host', base])
    expect(seen.map((s) => [s.method, s.path])).toEqual([
      ['GET', '/api/v1/applications'],
      ['GET', '/api/agents'],
    ])
    expect(seen.every((s) => s.auth === `Bearer ${ALIVE}`)).toBe(true)
    expect(`${c.out}${d.out}`).not.toContain(ALIVE)
  })

  it('a missing or empty token file, an unknown kind or a bad --var stop with exit 2', async () => {
    expect((await run(['dashboard', join(dir, 'nincs'), '--host', base])).code).toBe(2)
    expect((await run(['dashboard', tokenFile(''), '--host', base])).code).toBe(2)
    expect((await run(['github', tokenFile(ALIVE), '--host', base])).code).toBe(2)
    expect((await run(['dashboard', tokenFile(ALIVE), '--host', base, '--var', '403'])).code).toBe(2)
  })
})
