import { execFile, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { copyFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import { ensurePrincipalSchema } from '../web/auth-principals.js'
import { agentTokenPath, issueAgentToken, issueAgentTokenToPipe, realTokenFileOps, revokeAgentToken, type TokenFileOps } from '../web/agent-token-issue.js'
import { resolvePrincipalToken } from '../web/auth-principals.js'

/*
  AN AGENT'S OWN DASHBOARD TOKEN (acrovelIQ P0-1, plan step 5.2). What turns
  these red: a resolver that takes the shared token although the caller's own
  is there, or that falls back to the shared one for an AGENT whose own token is
  missing (it must stop; only a caller that is no agent at all falls back, loudly),
  or that guesses "marveen" when .env names no main agent; a
  resolver that serves an unreadable file; the bash and Python resolvers
  disagreeing; an issuer that overwrites a token file, leaves it wider than
  0400, stores the raw token, returns or prints it, or keeps a row whose file
  failed.
*/
const REPO = process.cwd()
const ME = userInfo().username
const NOW = 1_800_000_000

function tree(opts: { runAsUser?: string; mainAgent?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mv-token-'))
  mkdirSync(join(root, 'store', 'tokens'), { recursive: true })
  writeFileSync(join(root, 'store', '.dashboard-token'), 'shared-token\n')
  if (opts.runAsUser !== undefined) {
    mkdirSync(join(root, 'agents', 'scout'), { recursive: true })
    writeFileSync(join(root, 'agents', 'scout', 'agent-config.json'), JSON.stringify({ runAsUser: opts.runAsUser }))
  }
  if (opts.mainAgent) writeFileSync(join(root, '.env'), `MAIN_AGENT_ID=${opts.mainAgent}\n`)
  return root
}

function viaBash(root: string) {
  const r = spawnSync('bash', ['-c', `. "${REPO}/scripts/lib/dashboard-token.sh"; dashboard_token_file "$1"`, '_', root], { encoding: 'utf8' })
  return { file: r.stdout.trim(), err: r.stderr.trim(), code: r.status }
}
function viaPython(root: string, env: NodeJS.ProcessEnv = process.env) {
  const r = spawnSync('python3', ['-c', `import sys; sys.path.insert(0, "${REPO}/scripts/lib"); import dashboard_token; print(dashboard_token.token_file(sys.argv[1]))`, root], { encoding: 'utf8', env })
  return { file: r.stdout.trim(), err: r.stderr.trim(), code: r.status }
}

/** The same two resolvers as a process that is neither an agent's user nor the install's owner. */
function strangerBash(root: string, env: Record<string, string> = {}) {
  const probe = `. "${REPO}/scripts/lib/dashboard-token.sh"; _dashboard_token_owns() { return 1; }; dashboard_token_file "$1"`
  const r = spawnSync('bash', ['-c', probe, '_', root], { encoding: 'utf8', env: { ...process.env, MARVEEN_TOKEN_FILE: '', ...env } })
  return { file: r.stdout.trim(), err: r.stderr.trim(), code: r.status }
}
function strangerPython(root: string, env: Record<string, string> = {}) {
  const probe = `import sys, os; sys.path.insert(0, "${REPO}/scripts/lib"); import dashboard_token as d; d.os.geteuid = lambda: 424242; print(d.token_file(sys.argv[1]))`
  const r = spawnSync('python3', ['-c', probe, root], { encoding: 'utf8', env: { ...process.env, MARVEEN_TOKEN_FILE: '', ...env } })
  return { file: r.stdout.trim(), err: r.stderr.trim(), code: r.status }
}

describe.each([['bash', viaBash, strangerBash], ['python', viaPython, strangerPython]] as const)('the token resolver (%s)', (_lang, resolve, stranger) => {
  it('TOK-OWN: the caller\'s own readable token, silently', () => {
    const root = tree({ runAsUser: ME })
    writeFileSync(join(root, 'store', 'tokens', 'scout.token'), 'own\n')
    const r = resolve(root)
    expect(r.file).toBe(join(root, 'store', 'tokens', 'scout.token'))
    expect(r.err).toBe('')
  })

  it('TOK-NO-OWN: an agent without an own token is an ERROR, never the shared token', () => {
    const root = tree({ runAsUser: ME })
    const r = resolve(root)
    expect(r.code, 'it stops').not.toBe(0)
    expect(r.file, 'no file is named, least of all the shared one').not.toContain('.dashboard-token')
    expect(r.err).toMatch(/the own token of agent scout .* is missing, unreadable or empty/)
    expect(r.err).toContain('the shared token is NOT used for an agent')
  })

  it('TOK-UNREADABLE: an unreadable or empty own file is an error, not the shared token', () => {
    const root = tree({ runAsUser: ME })
    const own = join(root, 'store', 'tokens', 'scout.token')
    writeFileSync(own, '')
    const empty = resolve(root)
    expect([empty.code === 0, empty.file.includes('.dashboard-token')]).toEqual([false, false])
    writeFileSync(own, 'own\n')
    chmodSync(own, 0o000)
    if (process.getuid?.() !== 0) {
      const closed = resolve(root)
      expect([closed.code === 0, closed.file.includes('.dashboard-token')]).toEqual([false, false])
    }
  })

  it('TOK-STRANGER: a caller that is no agent and not the owner (root) gets an ERROR naming what to give, never the shared token', () => {
    const root = tree({ runAsUser: 'someone-else', mainAgent: 'boss' })
    writeFileSync(join(root, 'store', '.dashboard-token'), 'KOZOS\n')
    const r = stranger(root)
    expect(r.code).not.toBe(0)
    expect(r.file).toBe('')
    expect(r.err).toContain('MARVEEN_TOKEN_FILE')
    expect(r.err).toContain('is no agent')
    expect(r.err).not.toContain('KOZOS')
  })

  it('TOK-STRANGER-EXPLICIT: the same caller that NAMES a token file gets that file, and only that', () => {
    const root = tree({ runAsUser: 'someone-else', mainAgent: 'boss' })
    writeFileSync(join(root, 'store', '.dashboard-token'), 'KOZOS\n')
    const named = join(root, 'eszkoz.token')
    writeFileSync(named, 'ESZKOZ\n')
    const r = stranger(root, { MARVEEN_TOKEN_FILE: named })
    expect([r.code, r.file, r.err]).toEqual([0, named, ''])
    // a named file that is not there is an error as well, not a fall back to the shared one
    const missing = stranger(root, { MARVEEN_TOKEN_FILE: join(root, 'nincs.token') })
    expect(missing.code).not.toBe(0)
    expect(missing.file).toBe('')
    expect(missing.err).toContain('MARVEEN_TOKEN_FILE')
  })

  it('TOK-MAIN-ENV: the install\'s owner whose .env names no main agent is an error (the old default "marveen" had no token file)', () => {
    const noEnv = tree({ runAsUser: 'someone-else' })
    const a = resolve(noEnv)
    expect(a.code).not.toBe(0)
    expect(a.err).toContain('refusing to guess the main agent')
    const noKey = tree({ runAsUser: 'someone-else' })
    writeFileSync(join(noKey, '.env'), '# nothing\nOTHER=1\nMAIN_AGENT_ID=\n')
    const b = resolve(noKey)
    expect(b.code).not.toBe(0)
    expect(b.err).toContain('refusing to guess the main agent')
  })

  it('TOK-MAIN: the install\'s owner without a runAsUser is the main agent', () => {
    const root = tree({ runAsUser: 'someone-else', mainAgent: 'boss' })
    writeFileSync(join(root, 'store', 'tokens', 'boss.token'), 'main\n')
    expect(resolve(root).file).toBe(join(root, 'store', 'tokens', 'boss.token'))
  })
})

describe('the Python resolver asks the effective uid, not the environment (barracuda #34)', () => {
  it('TOK-EUID: USER and LOGNAME naming someone else do not change the agent', () => {
    const root = tree({ runAsUser: ME })
    writeFileSync(join(root, 'store', 'tokens', 'scout.token'), 'own\n')
    const r = viaPython(root, { ...process.env, USER: 'marveen', LOGNAME: 'marveen', LNAME: 'marveen', USERNAME: 'marveen' })
    expect(r.file).toBe(join(root, 'store', 'tokens', 'scout.token'))
  })
})

describe('the bash resolver matches the user name literally', () => {
  it('TOK-LITERAL: a dot in the caller\'s name does not match another character', () => {
    // the pattern is built from the caller's name; a regex dot in it would let
    // user "a.b" take the agent whose runAsUser is "axb"
    const root = tree({ runAsUser: 'axb' })
    const r = spawnSync('bash', ['-c', `. "${REPO}/scripts/lib/dashboard-token.sh"; dashboard_token_agent "$1" "$2"`, '_', root, 'a.b'], { encoding: 'utf8' })
    // not axb's agent; the temp tree is the caller's, so the owner branch may
    // still name the main agent, which is a different, legitimate answer
    expect(r.stdout.trim()).not.toBe('scout')
    const exact = spawnSync('bash', ['-c', `. "${REPO}/scripts/lib/dashboard-token.sh"; dashboard_token_agent "$1" "$2"`, '_', root, 'axb'], { encoding: 'utf8' })
    expect(exact.stdout.trim()).toBe('scout')
  })
})

describe('issueAgentToken', () => {
  let db: Database.Database
  let root: string
  const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }
  beforeEach(() => {
    db = new Database(':memory:')
    ensurePrincipalSchema(db)
    root = mkdtempSync(join(tmpdir(), 'mv-issue-'))
  })
  const rows = () => db.prepare('SELECT actor, key_hash, revoked_at FROM principal_tokens').all() as {
    actor: string; key_hash: string; revoked_at: number | null
  }[]

  it('TOK-DRY: a dry run touches nothing', () => {
    const r = issueAgentToken(db, { root, agent: 'scout', owner: me, now: NOW, apply: false })
    expect(r.status).toBe('dry-run')
    expect(existsSync(agentTokenPath(root, 'scout'))).toBe(false)
    expect(rows()).toEqual([])
  })

  it('TOK-ISSUE: 0400 file, the row holds only the hash, the token never in the result', () => {
    const r = issueAgentToken(db, { root, agent: 'scout', owner: me, now: NOW, apply: true })
    const path = agentTokenPath(root, 'scout')
    expect(statSync(path).mode & 0o777).toBe(0o400)
    const token = readFileSync(path, 'utf8').trim()
    expect(token).toMatch(/^mvpt_/)
    expect(rows()).toEqual([{ actor: 'scout', key_hash: createHash('sha256').update(token).digest('hex'), revoked_at: null }])
    expect(JSON.stringify(r)).not.toContain(token)
    expect(JSON.stringify(rows())).not.toContain(token)
  })

  it('TOK-NOOVERWRITE: an existing file is refused, no new row', () => {
    issueAgentToken(db, { root, agent: 'scout', owner: me, now: NOW, apply: true })
    expect(() => issueAgentToken(db, { root, agent: 'scout', owner: me, now: NOW, apply: true })).toThrow(/already exists/)
    expect(rows()).toHaveLength(1)
  })

  it('TOK-ROLLBACK: a failed chown revokes the row and removes the file', () => {
    const failing: TokenFileOps = { ...realTokenFileOps, chown: () => { throw new Error('EPERM') } }
    expect(() => issueAgentToken(db, { root, agent: 'scout', owner: me, now: NOW, apply: true, fs: failing })).toThrow('EPERM')
    expect(existsSync(agentTokenPath(root, 'scout'))).toBe(false)
    expect(rows()[0]!.revoked_at).toBe(NOW)
  })

  it('TOK-NAME: a name that could leave the directory is refused', () => {
    expect(() => issueAgentToken(db, { root, agent: '../x', owner: me, now: NOW, apply: true })).toThrow(/invalid agent name/)
  })
})

describe('issueAgentTokenToPipe (the step sheet: root runs no repository code)', () => {
  let db: Database.Database
  let root: string
  beforeEach(() => {
    db = new Database(':memory:')
    ensurePrincipalSchema(db)
    root = mkdtempSync(join(tmpdir(), 'mv-pipe-'))
  })
  const rows = () => db.prepare('SELECT actor, key_hash, revoked_at FROM principal_tokens').all() as {
    actor: string; key_hash: string; revoked_at: number | null
  }[]
  const pipe = () => {
    const written: string[] = []
    return { written, out: { isTty: false, write: (t: string) => { written.push(t) } } }
  }

  it('TOK-PIPE: the token goes to the pipe only, the row holds its hash, no file is written', async () => {
    const p = pipe()
    const r = await issueAgentTokenToPipe(db, { root, agent: 'scout', now: NOW, apply: true, out: p.out })
    expect(r.status).toBe('issued')
    expect(p.written).toHaveLength(1)
    const token = p.written[0]!.trim()
    expect(token).toMatch(/^mvpt_/)
    expect(p.written[0]).toBe(`${token}\n`)
    expect(rows()).toEqual([{ actor: 'scout', key_hash: createHash('sha256').update(token).digest('hex'), revoked_at: null }])
    expect(resolvePrincipalToken(db, token, NOW + 1)).not.toBeNull()
    expect(existsSync(agentTokenPath(root, 'scout'))).toBe(false)
    expect(existsSync(join(root, 'store', 'tokens'))).toBe(false)
    expect(JSON.stringify(r)).not.toContain(token)
  })

  it('TOK-PIPE-TTY: a terminal is refused before any row is written', async () => {
    const written: string[] = []
    await expect(issueAgentTokenToPipe(db, {
      root, agent: 'scout', now: NOW, apply: true, out: { isTty: true, write: (t) => { written.push(t) } },
    })).rejects.toThrow(/terminal/)
    expect(written).toEqual([])
    expect(rows()).toEqual([])
  })

  it('TOK-PIPE-EXISTS: an existing file is refused, no row', async () => {
    mkdirSync(join(root, 'store', 'tokens'), { recursive: true })
    writeFileSync(agentTokenPath(root, 'scout'), 'old\n')
    const p = pipe()
    await expect(issueAgentTokenToPipe(db, { root, agent: 'scout', now: NOW, apply: true, out: p.out })).rejects.toThrow(/already exists/)
    expect(p.written).toEqual([])
    expect(rows()).toEqual([])
  })

  // The real pipe, not a throwing mock (barracuda, #80): a child runs the
  // CLI's writer on its own process.stdout, and Node reports a closed reader
  // as an 'error' EVENT, which used to end the process with the row live.
  const probe = (closeReader: boolean) => new Promise<{ code: number | null; err: string; out: string; db: string }>((resolve) => {
    const dbPath = join(root, 'probe.db')
    const child = spawn('npx', ['tsx', join(process.cwd(), 'src', '__tests__', 'fixtures', 'token-pipe-probe.ts'), dbPath, root, '700'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    if (closeReader) child.stdout.destroy()
    else child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => resolve({ code, err, out, db: dbPath }))
  })
  const probeRows = (dbPath: string) => {
    const pdb = new Database(dbPath, { readonly: true })
    try {
      return pdb.prepare('SELECT key_hash, revoked_at FROM principal_tokens').all() as { key_hash: string; revoked_at: number | null }[]
    } finally {
      pdb.close()
    }
  }

  it('TOK-PIPE-EPIPE: a pipe whose reader is gone revokes the row, and the process does not crash', async () => {
    const r = await probe(true)
    expect([r.code, r.err.trim()], 'TOK-PIPE-EPIPE').toEqual([3, 'rejected EPIPE'])
    expect(probeRows(r.db).map((x) => x.revoked_at !== null)).toEqual([true])
  }, 30_000)

  it('TOK-PIPE-REAL: the same writer into a live reader: the token arrives and its row stays live', async () => {
    const r = await probe(false)
    expect([r.code, r.err.trim()], 'TOK-PIPE-REAL').toEqual([0, 'issued 1'])
    const token = r.out.trim()
    expect(token).toMatch(/^mvpt_/)
    expect(probeRows(r.db)).toEqual([{ key_hash: createHash('sha256').update(token).digest('hex'), revoked_at: null }])
  }, 30_000)

  it('TOK-PIPE-DRY: a dry run writes nothing and adds no row', async () => {
    const p = pipe()
    expect((await issueAgentTokenToPipe(db, { root, agent: 'scout', now: NOW, apply: false, out: p.out })).status).toBe('dry-run')
    expect(p.written).toEqual([])
    expect(rows()).toEqual([])
  })

  it('TOK-PIPE-NAME: a name that could leave the directory is refused', async () => {
    const p = pipe()
    await expect(issueAgentTokenToPipe(db, { root, agent: '../x', now: NOW, apply: true, out: p.out })).rejects.toThrow(/invalid agent name/)
    expect(rows()).toEqual([])
  })
})

describe('fleet-api.sh presents the resolved token (end to end)', () => {
  async function bearerSent(withOwnToken: boolean): Promise<string> {
    const root = tree({ runAsUser: ME })
    mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'fleet-api.sh'), join(root, 'scripts', 'fleet-api.sh'))
    copyFileSync(join(REPO, 'scripts', 'lib', 'dashboard-token.sh'), join(root, 'scripts', 'lib', 'dashboard-token.sh'))
    if (withOwnToken) writeFileSync(join(root, 'store', 'tokens', 'scout.token'), 'own-token\n')
    let auth = ''
    const server = createServer((req, res) => {
      auth = String(req.headers.authorization ?? '')
      res.setHeader('Content-Type', 'application/json')
      res.end('[]')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    await new Promise<void>((r) =>
      execFile('bash', [join(root, 'scripts', 'fleet-api.sh'), 'kanban-list'], { env: { ...process.env, MARVEEN_WEB_PORT: String(port) } }, () => r()),
    )
    server.close()
    return auth
  }

  it('TOK-E2E: the own token when handed out, no request at all otherwise (never the shared one)', async () => {
    expect(await bearerSent(true)).toBe('Bearer own-token')
    // an agent without an own token sends NOTHING (no request at all), and above all not the shared token
    expect(await bearerSent(false)).toBe('')
  })
})

// The token must not ride on curl's command line: /proc is mounted without
// hidepid, so every agent's `ps` shows every process's argv, and an agent
// could lift another's own token from a running curl (barracuda, #82 review).
// The helpers hand the header over through a file descriptor instead. A curl
// shim first on PATH records the argv it was given, then runs the real curl.
describe('the helpers keep the token off curl\'s command line (end to end)', () => {
  async function run(script: 'fleet-api.sh' | 'agent-msg.sh', args: string[]): Promise<{ auth: string; argv: string }> {
    const root = tree({ runAsUser: ME })
    mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', script), join(root, 'scripts', script))
    copyFileSync(join(REPO, 'scripts', 'lib', 'dashboard-token.sh'), join(root, 'scripts', 'lib', 'dashboard-token.sh'))
    writeFileSync(join(root, 'store', 'tokens', 'scout.token'), 'own-token\n')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const realCurl = spawnSync('bash', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${join(root, 'argv.log')}"\nexec "${realCurl}" "$@"\n`)
    chmodSync(join(bin, 'curl'), 0o755)
    let auth = ''
    const server = createServer((req, res) => {
      auth = String(req.headers.authorization ?? '')
      req.resume()
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json')
        res.end(req.method === 'POST' ? '{"id":7,"status":"pending"}' : '[]')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    await new Promise<void>((r) =>
      execFile('bash', [join(root, 'scripts', script), ...args], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MARVEEN_WEB_PORT: String(port), WEB_PORT: String(port) },
      }, () => r()),
    )
    server.close()
    return { auth, argv: existsSync(join(root, 'argv.log')) ? readFileSync(join(root, 'argv.log'), 'utf8') : '' }
  }

  it('TOK-ARGV: fleet-api.sh sends the own token, and curl\'s argv does not carry it', async () => {
    const r = await run('fleet-api.sh', ['kanban-list'])
    expect([r.auth, r.argv.includes('own-token'), r.argv.includes('/dev/fd/')], 'TOK-ARGV').toEqual(['Bearer own-token', false, true])
  })

  it('TOK-ARGV-MSG: agent-msg.sh too', async () => {
    const r = await run('agent-msg.sh', ['scout', 'acrobot', 'proba'])
    expect([r.auth, r.argv.includes('own-token'), r.argv.includes('/dev/fd/')], 'TOK-ARGV-MSG').toEqual(['Bearer own-token', false, true])
  })
})

describe('revokeAgentToken', () => {
  let db: Database.Database
  let root: string
  const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }
  beforeEach(() => {
    db = new Database(':memory:')
    ensurePrincipalSchema(db)
    root = mkdtempSync(join(tmpdir(), 'mv-revoke-'))
  })
  const issue = (agent: string) => {
    issueAgentToken(db, { root, agent, owner: me, now: NOW, apply: true })
    return readFileSync(agentTokenPath(root, agent), 'utf8').trim()
  }

  it('TOK-REVOKE-DRY: a dry run names the rows and the file, and changes nothing', () => {
    const token = issue('scout')
    const r = revokeAgentToken(db, { root, agent: 'scout', now: NOW + 1, apply: false })
    expect(r).toMatchObject({ status: 'dry-run', ids: [1], file: true })
    expect(resolvePrincipalToken(db, token, NOW + 2)).not.toBeNull()
    expect(existsSync(agentTokenPath(root, 'scout'))).toBe(true)
    expect(JSON.stringify(r)).not.toContain(token)
  })

  it('TOK-REVOKE: the agent\'s rows revoked, its file gone, another agent untouched', () => {
    const mine = issue('scout')
    const other = issue('ranger')
    const r = revokeAgentToken(db, { root, agent: 'scout', now: NOW + 1, apply: true })
    expect(r.status).toBe('revoked')
    expect(resolvePrincipalToken(db, mine, NOW + 2)).toBeNull()
    expect(existsSync(agentTokenPath(root, 'scout'))).toBe(false)
    expect(resolvePrincipalToken(db, other, NOW + 2)).not.toBeNull()
    expect(existsSync(agentTokenPath(root, 'ranger'))).toBe(true)
  })

  it('TOK-REVOKE-AGAIN: a second run has nothing to do, and no file is fine', () => {
    issue('scout')
    revokeAgentToken(db, { root, agent: 'scout', now: NOW + 1, apply: true })
    expect(revokeAgentToken(db, { root, agent: 'scout', now: NOW + 2, apply: true })).toMatchObject({ ids: [], file: false })
  })

  it('TOK-REVOKE-FIRST: the row is revoked even if the file removal fails', () => {
    const token = issue('scout')
    const failing: TokenFileOps = { ...realTokenFileOps, unlink: () => { throw new Error('EBUSY') } }
    expect(() => revokeAgentToken(db, { root, agent: 'scout', now: NOW + 1, apply: true, fs: failing })).toThrow('EBUSY')
    expect(resolvePrincipalToken(db, token, NOW + 2)).toBeNull()
  })

  it('TOK-REVOKE-DBONLY: the rows revoked, the file left for root', () => {
    const token = issue('scout')
    const r = revokeAgentToken(db, { root, agent: 'scout', now: NOW + 1, apply: true, dbOnly: true })
    expect(r).toMatchObject({ status: 'revoked', ids: [1], file: true })
    expect(resolvePrincipalToken(db, token, NOW + 2)).toBeNull()
    expect(existsSync(agentTokenPath(root, 'scout'))).toBe(true)
  })

  it('TOK-REVOKE-NAME: a path-like name is refused', () => {
    expect(() => revokeAgentToken(db, { root, agent: '../x', now: NOW, apply: true })).toThrow(/invalid agent name/)
  })
})
