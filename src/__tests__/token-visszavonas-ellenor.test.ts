// scripts/token-visszavonas-ellenor.sh (Security Baseline B60, task b60-visszavonas-ellenor): after a revocation, one read-only call with
// the old token says whether the service refuses it.
// WHAT TURNS THIS RED: a 401 not read as refused, a 200 not read as alive; a 403 read as a revocation (it is a valid token without the
// right); no answer or a 5xx read as alive or refused instead of exit 2; --var not deciding the exit code; the wrong path asked for a kind;
// the token missing from the Authorization header, or appearing in the output; a missing or empty token file not stopping with exit 2.
// The five kinds of acrobot 67280: a kind asking the wrong path or scheme (discord is "Bot"); a telegram token in curl's argv,
// or its 404 (not even token-shaped) read as a revocation; google-refresh reading a refused CLIENT as a revoked refresh token,
// printing the access token of a 200, or putting the client secret or the refresh token in argv; google-client not telling a
// refused secret from an accepted one; a google --var 401 run without --kontroll, or with a control that is not alive (a
// mistyped client id), proving a revocation (exit 0) instead of stopping with exit 2.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'token-visszavonas-ellenor.sh')
const ALIVE = 'elo-token-0123456789'
const REVOKED = 'visszavont-token-9876543210'
const FORBIDDEN = 'nincs-joga-token-5555'
const TG_ALIVE = '111111111:AAHeloTelegramToken'
const TG_REVOKED = '222222222:AAHvisszavontTelegram'
const CLIENT_SECRET = 'GOCSPX-kliens-titok-77'
const ACCESS_TOKEN = 'ya29.friss-hozzaferesi-token'

let server: Server
let base = ''
let dir = ''
const seen: { path: string; auth: string | undefined; method: string; body?: string }[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'token-ellenor-'))
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = req.url ?? ''
      seen.push({ path: url, auth: req.headers.authorization, method: req.method ?? '', body })
      if (url.startsWith('/hiba')) return void res.writeHead(500).end()
      if (url.startsWith('/bot')) {
        if (url === `/bot${TG_ALIVE}/getMe`) return void res.writeHead(200).end('{"ok":true}')
        if (url === `/bot${TG_REVOKED}/getMe`) return void res.writeHead(401).end('{"ok":false,"error_code":401}')
        return void res.writeHead(404).end('{"ok":false,"error_code":404}')
      }
      if (url === '/token') {
        const f = new URLSearchParams(body)
        // Google answers an unknown client id and a wrong secret alike: 401 invalid_client (barracuda, review of #447)
        if (f.get('client_id') !== 'cid.apps' || f.get('client_secret') !== CLIENT_SECRET) return void res.writeHead(401).end('{"error":"invalid_client"}')
        if (f.get('refresh_token') === ALIVE) return void res.writeHead(200).end(`{"access_token":"${ACCESS_TOKEN}","expires_in":3599}`)
        return void res.writeHead(400).end('{"error":"invalid_grant","error_description":"Token has been expired or revoked."}')
      }
      const auth = req.headers.authorization
      if (auth === `Bearer ${ALIVE}` || auth === `Bot ${ALIVE}`) return void res.writeHead(200, { 'content-type': 'application/json' }).end('[]')
      if (auth === `Bearer ${FORBIDDEN}`) return void res.writeHead(403).end()
      res.writeHead(401).end()
    })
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
// a curl that records its argv, then runs the real one: no token may be on a command line
const argvLog = () => join(dir, 'curl-argv.log')
const binDir = () => {
  const b = join(dir, 'bin')
  mkdirSync(b, { recursive: true })
  writeFileSync(join(b, 'curl'), `#!/bin/bash\necho "$@" >> "${argvLog()}"\nexec /usr/bin/curl "$@"\n`)
  chmodSync(join(b, 'curl'), 0o755)
  return b
}
const run = (args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile('bash', [SCRIPT, ...args], { timeout: 30_000, env: { ...process.env, PATH: `${binDir()}:/usr/bin:/bin` } }, (err, stdout, stderr) =>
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

  it('github, stripe and discord: the read-only path of each, Bearer or Bot, 200 alive and 401 refused', async () => {
    seen.length = 0
    for (const [kind, path, scheme] of [['github', '/user', 'Bearer'], ['stripe', '/v1/balance', 'Bearer'], ['discord', '/users/@me', 'Bot']]) {
      const alive = await run([kind, tokenFile(ALIVE), '--host', base, '--var', '200'])
      expect(alive.code, kind).toBe(0)
      expect(alive.out, kind).toMatch(/HTTP 200 -> ELO/)
      const revoked = await run([kind, tokenFile(REVOKED), '--host', base, '--var', '401'])
      expect(revoked.code, kind).toBe(0)
      expect(revoked.out, kind).toMatch(/HTTP 401 -> ELUTASITVA/)
      expect(seen.filter((x) => x.path === path).map((x) => x.auth), kind).toEqual([`${scheme} ${ALIVE}`, `${scheme} ${REVOKED}`])
    }
  })

  it('telegram: the token goes in the path through curl\'s config input, never argv or output; a 404 is not a revocation', async () => {
    rmSync(argvLog(), { force: true })
    const alive = await run(['telegram', tokenFile(TG_ALIVE), '--host', base, '--var', '200'])
    expect(alive.code).toBe(0)
    const revoked = await run(['telegram', tokenFile(TG_REVOKED), '--host', base, '--var', '401'])
    expect(revoked.code).toBe(0)
    expect(revoked.out).toMatch(/HTTP 401 -> ELUTASITVA/)
    const shapeless = await run(['telegram', tokenFile('nem-token-alaku'), '--host', base, '--var', '401'])
    expect(shapeless.code).toBe(2)
    expect(shapeless.out).toMatch(/HTTP 404 -> NEM MERHETO/)
    const argv = readFileSync(argvLog(), 'utf-8')
    for (const t of [TG_ALIVE, TG_REVOKED]) {
      expect(argv).not.toContain(t)
      expect(`${alive.out}${revoked.out}`).not.toContain(t)
    }
  })

  it('google-refresh: 200 alive (the access token never printed), 400 invalid_grant refused, a refused CLIENT not measurable', async () => {
    rmSync(argvLog(), { force: true })
    seen.length = 0
    const secret = tokenFile(CLIENT_SECRET)
    const alive = await run(['google-refresh', tokenFile(ALIVE), '--host', base, '--client-id', 'cid.apps', '--client-secret-file', secret, '--var', '200'])
    expect(alive.code).toBe(0)
    expect(alive.out).toMatch(/HTTP 200 -> ELO/)
    expect(alive.out).not.toContain(ACCESS_TOKEN)
    const revoked = await run(['google-refresh', tokenFile(REVOKED), '--host', base, '--client-id', 'cid.apps', '--client-secret-file', secret, '--kontroll', tokenFile(ALIVE), '--var', '401'])
    expect(revoked.code).toBe(0)
    expect(revoked.out).toMatch(/kontroll .*HTTP 200 -> ELO/)
    expect(revoked.out).toMatch(/HTTP 400 -> ELUTASITVA .*invalid_grant/)
    const wrongClient = await run(['google-refresh', tokenFile(REVOKED), '--host', base, '--client-id', 'cid.apps', '--client-secret-file', tokenFile('rossz-titok')])
    expect(wrongClient.code).toBe(2)
    expect(wrongClient.out).toMatch(/HTTP 401 -> NEM MERHETO \(a KLIENS elutasitva/)
    expect(Object.fromEntries(new URLSearchParams(seen.find((x) => x.path === '/token')?.body))).toEqual({
      grant_type: 'refresh_token', client_id: 'cid.apps', client_secret: CLIENT_SECRET, refresh_token: ALIVE,
    })
    const argv = readFileSync(argvLog(), 'utf-8')
    expect(argv).not.toContain(CLIENT_SECRET)
    expect(argv).not.toContain(ALIVE)
    expect((await run(['google-refresh', tokenFile(ALIVE), '--host', base, '--client-secret-file', secret])).code).toBe(2)
  })

  it('google-client: the client secret from the file; 401 invalid_client refused (after an alive control), 400 invalid_grant alive', async () => {
    const revoked = await run(['google-client', tokenFile('regi-titok'), '--host', base, '--client-id', 'cid.apps', '--kontroll', tokenFile(CLIENT_SECRET), '--var', '401'])
    expect(revoked.code).toBe(0)
    expect(revoked.out).toMatch(/kontroll .*HTTP 400 -> ELO/)
    expect(revoked.out).toMatch(/HTTP 401 -> ELUTASITVA \(a kliens-titok/)
    const alive = await run(['google-client', tokenFile(CLIENT_SECRET), '--host', base, '--client-id', 'cid.apps', '--var', '200'])
    expect(alive.code).toBe(0)
    expect(alive.out).toMatch(/HTTP 400 -> ELO/)
    expect(`${revoked.out}${alive.out}`).not.toContain(CLIENT_SECRET)
  })

  it('the google kinds prove a revocation only after an alive control with the same client (barracuda, review of #447)', async () => {
    const secret = tokenFile(CLIENT_SECRET)
    // without a control, --var 401 is refused outright
    expect((await run(['google-client', tokenFile('regi-titok'), '--host', base, '--client-id', 'cid.apps', '--var', '401'])).code).toBe(2)
    expect((await run(['google-refresh', tokenFile(REVOKED), '--host', base, '--client-id', 'cid.apps', '--client-secret-file', secret, '--var', '401'])).code).toBe(2)
    // a mistyped client id: the old secret would read as refused, but the control fails first, the old value is never asked
    seen.length = 0
    const typo = await run(['google-client', tokenFile('regi-titok'), '--host', base, '--client-id', 'cid.elgepelt', '--kontroll', secret, '--var', '401'])
    expect(typo.code).toBe(2)
    expect(typo.out).toMatch(/NEM MERHETO \(a kontroll nem ELO/)
    expect(seen.filter((x) => x.path === '/token')).toHaveLength(1)
    // the same for a refresh token: a control that is not alive stops it
    const deadControl = await run(['google-refresh', tokenFile(REVOKED), '--host', base, '--client-id', 'cid.apps', '--client-secret-file', secret, '--kontroll', tokenFile('szinten-halott'), '--var', '401'])
    expect(deadControl.code).toBe(2)
    expect(deadControl.out).toMatch(/NEM MERHETO \(a kontroll nem ELO/)
    // --kontroll means nothing for another kind
    expect((await run(['github', tokenFile(REVOKED), '--host', base, '--kontroll', secret, '--var', '401'])).code).toBe(2)
  })

  it('a missing or empty token file, an unknown kind or a bad --var stop with exit 2', async () => {
    expect((await run(['dashboard', join(dir, 'nincs'), '--host', base])).code).toBe(2)
    expect((await run(['dashboard', tokenFile(''), '--host', base])).code).toBe(2)
    expect((await run(['gitlab', tokenFile(ALIVE), '--host', base])).code).toBe(2)
    expect((await run(['dashboard', tokenFile(ALIVE), '--host', base, '--var', '403'])).code).toBe(2)
  })
})
