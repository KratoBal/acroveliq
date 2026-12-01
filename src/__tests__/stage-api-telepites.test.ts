// scripts/stage-api-telepites.sh and its call in scripts/pr-beolvaszt.sh (card 52d49007, acrobot 64197): after an acropora-os
// merge the stage API deploy starts by itself. WHAT TURNS THIS RED: the deploy started without the token, with another app uuid
// or by GET; a missing deployment uuid, an error answer, an unreachable Coolify or an unreadable token passing as success (exit
// 0) or silently (nothing on stderr); a deploy call made although Coolify did not answer its health check; an override that
// lets the write token go to a non-loopback address; the check passing on another commit, or not retrying until the new one;
// pr-beolvaszt.sh starting it on another repo, before the merge succeeded, or turning the merge's exit code into the deploy's.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'

const SCRIPT = join(process.cwd(), 'scripts', 'stage-api-telepites.sh')
const root = mkdtempSync(join(tmpdir(), 'stage-api-'))
const tokenFile = join(root, 'token')
writeFileSync(tokenFile, 'teszt-token-123\n')

type Seen = { method: string; url: string; auth: string | undefined }
let seen: Seen[] = []
let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.end()
let server: Server
let base = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization })
    handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(root, { recursive: true, force: true })
})

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** The script, async: the fake server lives in this process, a sync spawn would block it. */
const run = (args: string[], env: Record<string, string>) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile('bash', [SCRIPT, ...args], { env: { ...process.env, ...env }, timeout: 20_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 99) : 0
      resolve({ code, stdout, stderr })
    })
  })
const coolifyEnv = () => ({ STAGE_API_COOLIFY: base, STAGE_API_TOKEN_FILE: tokenFile })

describe('stage-api-telepites.sh indit', () => {
  it('starts the stage API deploy with the token, by POST, for the stage app, and prints the deployment uuid', async () => {
    seen = []
    handler = (req, res) => {
      if (req.url === '/api/health') return json(res, 200, { status: 'ok' })
      return json(res, 200, { deployments: [{ message: 'queued', deployment_uuid: 'dep-uuid-42' }] })
    }
    const out = await run(['indit'], coolifyEnv())
    expect(out.code).toBe(0)
    expect(out.stdout).toContain('STAGE API TELEPITES ELINDITVA: deployment dep-uuid-42')
    const deploy = seen.find((s) => s.url.startsWith('/api/v1/deploy'))
    expect(deploy).toEqual({
      method: 'POST',
      url: '/api/v1/deploy?uuid=vrjxxwffsxytstq8oepgbhii',
      auth: 'Bearer teszt-token-123',
    })
  })

  it('CONTROL: an answer without a deployment uuid, or an error status, is a loud failure, not a success', async () => {
    for (const [status, body] of [
      [200, { message: 'nothing queued' }],
      [401, { message: 'Unauthenticated.' }],
      [200, { deployments: [{ deployment_uuid: '' }] }],
    ] as const) {
      handler = (req, res) => (req.url === '/api/health' ? json(res, 200, {}) : json(res, status, body))
      const out = await run(['indit'], coolifyEnv())
      expect(out.code, JSON.stringify(body)).toBe(1)
      expect(out.stderr).toMatch(/FAIL: a stage API telepítése NEM indult el \(HTTP \d+\)/)
      expect(out.stdout).not.toContain('ELINDITVA')
    }
  })

  it('CONTROL: an unreachable Coolify stops before any deploy call (exit 3, said on stderr)', async () => {
    seen = []
    handler = (_req, res) => json(res, 503, {})
    const out = await run(['indit'], coolifyEnv())
    expect(out.code).toBe(3)
    expect(out.stderr).toContain('a teszt Coolify')
    expect(seen.some((s) => s.url.startsWith('/api/v1/deploy'))).toBe(false)
  })

  it('CONTROL: an unreadable token stops before any request', async () => {
    seen = []
    const out = await run(['indit'], { STAGE_API_COOLIFY: base, STAGE_API_TOKEN_FILE: join(root, 'nincs') })
    expect(out.code).toBe(1)
    expect(out.stderr).toContain('nincs olvasható Coolify token')
    expect(seen).toEqual([])
  })

  // barracuda, #425 round 1: an overridden address with the REAL token file would hand the write token to any loopback listener
  it('CONTROL: an overridden address with the real token file (also through a symlink) is refused, and no request goes out', async () => {
    seen = []
    const link = join(root, 'valodi-token-link')
    symlinkSync('/home/marveen/marveen/store/.coolify-token-ai-rw', link)
    for (const env of [
      { STAGE_API_COOLIFY: base },
      { STAGE_API_COOLIFY: base, STAGE_API_TOKEN_FILE: '/home/marveen/marveen/store/.coolify-token-ai-rw' },
      { STAGE_API_COOLIFY: base, STAGE_API_TOKEN_FILE: link },
    ] as Record<string, string>[]) {
      const out = await run(['indit'], env)
      expect(out.code, JSON.stringify(env)).toBe(2)
      expect(out.stderr).toContain('a valódi token csak a valódi címre mehet')
    }
    expect(seen).toEqual([])
  })

  it('CONTROL: an override can only point at loopback; a token file override with the real address is refused', async () => {
    const overrides: Record<string, string>[] = [
      { STAGE_API_COOLIFY: 'http://evil.example:8000', STAGE_API_TOKEN_FILE: tokenFile },
      { STAGE_API_TOKEN_FILE: tokenFile },
      { STAGE_API_HEALTH: 'https://evil.example/health' },
    ]
    for (const env of overrides) {
      const out = await run(['indit'], env)
      expect(out.code, JSON.stringify(env)).toBe(2)
      expect(out.stderr).toContain('loopback')
    }
  })
})

describe('stage-api-telepites.sh ellenoriz', () => {
  const healthEnv = () => ({ STAGE_API_HEALTH: `${base}/health`, STAGE_API_POLL_SEC: '0' })

  it('asks again until the stage API runs the new commit, then says so', async () => {
    seen = []
    let calls = 0
    handler = (_req, res) => {
      calls++
      json(res, 200, { application: { commit: calls < 3 ? 'aaaaaaaa1111' : 'bbbbbbbb2222' } })
    }
    const out = await run(['ellenoriz', 'bbbbbbbb2222', '1'], healthEnv())
    expect(out.code).toBe(0)
    expect(out.stdout).toContain('OK: a stage API a bbbbbbbb2222 commiton fut.')
    expect(calls).toBe(3)
  })

  it('a short sha matches its full commit', async () => {
    handler = (_req, res) => json(res, 200, { application: { commit: 'bbbbbbbb2222cccc' } })
    expect((await run(['ellenoriz', 'bbbbbbb', '0'], healthEnv())).code).toBe(0)
  })

  it('CONTROL: another commit at the deadline, or an unreadable answer, is a loud failure naming what it saw', async () => {
    handler = (_req, res) => json(res, 200, { application: { commit: 'aaaaaaaa1111' } })
    const other = await run(['ellenoriz', 'bbbbbbbb2222', '0'], healthEnv())
    expect(other.code).toBe(1)
    expect(other.stderr).toContain('még nem a bbbbbbbb2222 commiton fut (utoljára: aaaaaaaa1111)')
    handler = (_req, res) => {
      res.writeHead(502)
      res.end('Bad Gateway')
    }
    const broken = await run(['ellenoriz', 'bbbbbbbb2222', '0'], healthEnv())
    expect(broken.code).toBe(1)
    expect(broken.stderr).toContain('(olvashatatlan valasz)')
  })

  it('CONTROL: a sha that is not hex is refused before any request', async () => {
    seen = []
    const out = await run(['ellenoriz', 'main', '0'], healthEnv())
    expect(out.code).toBe(2)
    expect(seen).toEqual([])
  })
})

describe('pr-beolvaszt.sh starts it', () => {
  const source = readFileSync(join(process.cwd(), 'scripts', 'pr-beolvaszt.sh'), 'utf-8')

  it('only after a successful merge, only on acropora-os, by the indit command, and the exit code stays the merge\'s', () => {
    // the call shape, not the bare name (a comment would keep the name alive)
    expect(source).toMatch(/if code == '200' and repo == 'KratoBal\/acropora-os':\n\s+_stage = os\.path\.join\(os\.path\.dirname\(esemeny_szkript\), 'stage-api-telepites\.sh'\)/)
    expect(source).toMatch(/subprocess\.run\(\['bash', _stage, 'indit'\], capture_output=True, text=True, timeout=60\)/)
    // a failed deploy is loud on stderr, and the last line still exits by the merge alone
    expect(source).toMatch(/print\('!!! A STAGE API TELEPITESE NEM INDULT EL[^\n]*file=sys\.stderr\)/)
    expect(source.trimEnd()).toMatch(/sys\.exit\(0 if code == '200' else 1\)\nPYEOF$/)
  })
})
