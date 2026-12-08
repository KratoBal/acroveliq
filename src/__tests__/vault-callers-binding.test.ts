// The two scripts that called the vault's HTTP API with the caller's own token (P0-1, card 1d708d9f; barracuda 68749 and 68756, acrobot 68750 and 68759).
// WHAT TURNS THIS RED:
//   - scripts/pre-pr-review.sh turns a vault REFUSAL (403, any error, no answer) back into "not set"/"skipped" and exit 0: the second opinion vanishes
//     and nobody sees it; or a 404 (the key really is not stored) is called a refusal; or a key already in the environment is not used;
//     or a refused reviewer stops the OTHER reviewer from running; or a key value reaches the output; or its header recommends the wrapper again;
//   - scripts/support-mail/lib.py leaves the vault's HTTP API (the way the decision is per agent and secret id AND shows in the decision log) for the
//     env wrapper, which reads the vault FILE and escapes the gate (barracuda 68756: it was the wrong direction, and this file now holds the right one);
//     or starts a child process; or takes the unresolved `vault:<id>` text for a password; or hides a refusal as "not found"; or prints the secret.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const REPO = process.cwd()
const root = mkdtempSync(join(tmpdir(), 'vault-callers-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

// ------------------------------------------------------------------------------------------------------------------------
// scripts/pre-pr-review.sh, with a curl that answers like the dashboard and the two review APIs
// ------------------------------------------------------------------------------------------------------------------------
describe('pre-pr-review.sh: the vault says what it did', () => {
  const sandbox = join(root, 'review')
  const bin = join(sandbox, 'bin')
  const log = join(sandbox, 'curl.log')

  beforeAll(() => {
    mkdirSync(join(sandbox, 'scripts'), { recursive: true })
    mkdirSync(join(sandbox, 'store'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'pre-pr-review.sh'), join(sandbox, 'scripts', 'pre-pr-review.sh'))
    writeFileSync(join(sandbox, 'store', '.dashboard-token'), 'test-dashboard-token\n')
    // the dashboard: CODE_<id> and VALUE_<id> say what it answers for a secret id (404 when not set); VAULT_DOWN=1: no answer at all
    writeFileSync(
      join(bin, 'curl'),
      `#!/bin/bash
echo "$*" >> "$STUB_LOG"
url=""
for a in "$@"; do case "$a" in http*) url="$a" ;; esac; done
case "$url" in
  */api/vault/*)
    if [ "\${VAULT_DOWN:-}" = "1" ]; then exit 7; fi
    id="\${url##*/}"; c="CODE_$id"; v="VALUE_$id"; code="\${!c:-404}"
    if [ "$code" = "200" ]; then printf '{"id":"%s","value":"%s"}' "$id" "\${!v:-}"; else printf '{"error":"x"}'; fi
    printf '\\n%s' "$code"
    ;;
  *api.openai.com*) echo '{"choices":[{"message":{"content":"openai says ok"}}]}' ;;
  *generativelanguage.googleapis.com*) echo '{"candidates":[{"content":{"parts":[{"text":"gemini says ok"}]}}]}' ;;
esac
`,
    )
    chmodSync(join(bin, 'curl'), 0o755)
    const git = (...a: string[]) => spawnSync('git', a, { cwd: sandbox, encoding: 'utf-8' })
    git('init', '-q')
    git('config', 'user.email', 't@example.invalid')
    git('config', 'user.name', 't')
    writeFileSync(join(sandbox, 'a.txt'), 'one\n')
    git('add', 'a.txt')
    git('commit', '-q', '-m', 'one')
    writeFileSync(join(sandbox, 'a.txt'), 'one\ntwo\n')
    git('commit', '-q', '-am', 'two')
  })

  const run = (env: Record<string, string> = {}) => {
    writeFileSync(log, '')
    const r = spawnSync('bash', [join(sandbox, 'scripts', 'pre-pr-review.sh'), 'HEAD~1'], {
      cwd: sandbox,
      encoding: 'utf-8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: sandbox, WEB_PORT: '3999', STUB_LOG: log, ...env },
    })
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), calls: readFileSync(log, 'utf-8') }
  }

  it('PRR-REFUSED: a 403 is an error line with the id and the code, the run ends 3, and the text is never "not set"', () => {
    const r = run({ CODE_OPENAI_API_KEY: '403', CODE_GEMINI_API_KEY: '403' })
    expect([r.code, r.out.includes('a vault megtagadta: OPENAI_API_KEY, HTTP 403'), r.out.includes('a vault megtagadta: GEMINI_API_KEY, HTTP 403')], 'PRR-REFUSED').toEqual([3, true, true])
    expect(/not set|not stored|skipped/i.test(r.out), 'PRR-REFUSED').toBe(false)
    expect(r.out.includes('ChatGPT review NOT RUN') && r.out.includes('Gemini review NOT RUN'), 'PRR-REFUSED').toBe(true)
    expect(r.calls.includes('api.openai.com') || r.calls.includes('generativelanguage'), 'PRR-REFUSED').toBe(false) // no review call without a key
  })

  it('PRR-NOT-STORED: a 404 is the key not being stored: a skip with its own words, no refusal, exit 0', () => {
    const r = run()
    expect([r.code, r.out.includes('OPENAI_API_KEY is not stored in the vault (HTTP 404)'), r.out.includes('GEMINI_API_KEY is not stored — Gemini review skipped')], 'PRR-NOT-STORED').toEqual([0, true, true])
    expect(r.out.includes('megtagadta'), 'PRR-NOT-STORED').toBe(false)
  })

  it('PRR-OTHER-ERRORS: any other answer (500) is a refusal line too, and the other reviewer still runs; no answer at all is its own line, also exit 3', () => {
    const half = run({ CODE_OPENAI_API_KEY: '500', CODE_GEMINI_API_KEY: '200', VALUE_GEMINI_API_KEY: 'g-secret-value-1' })
    expect([half.code, half.out.includes('a vault megtagadta: OPENAI_API_KEY, HTTP 500'), half.out.includes('gemini says ok')], 'PRR-OTHER-ERRORS').toEqual([3, true, true])
    const down = run({ VAULT_DOWN: '1' })
    expect([down.code, down.out.includes('a vault nem valaszolt: OPENAI_API_KEY, HTTP 000')], 'PRR-OTHER-ERRORS').toEqual([3, true])
  })

  it('PRR-KEYS: a key from the vault (200) or from the environment is used, the environment one without asking the vault, and no key value is printed', () => {
    const vault = run({ CODE_OPENAI_API_KEY: '200', VALUE_OPENAI_API_KEY: 'sk-from-vault-123', CODE_GEMINI_API_KEY: '200', VALUE_GEMINI_API_KEY: 'g-from-vault-456' })
    const env = run({ OPENAI_API_KEY: 'sk-from-env-789', CODE_GEMINI_API_KEY: '200', VALUE_GEMINI_API_KEY: 'g-from-vault-456' })
    expect([vault.code, vault.out.includes('openai says ok'), vault.out.includes('gemini says ok')], 'PRR-KEYS').toEqual([0, true, true])
    expect([env.code, env.out.includes('openai says ok'), env.calls.includes('/api/vault/OPENAI_API_KEY'), env.calls.includes('/api/vault/GEMINI_API_KEY')], 'PRR-KEYS').toEqual([0, true, false, true])
    for (const secret of ['sk-from-vault-123', 'g-from-vault-456', 'sk-from-env-789']) expect(vault.out.includes(secret) || env.out.includes(secret), 'PRR-KEYS: no value in the output').toBe(false)
  })
})

// ------------------------------------------------------------------------------------------------------------------------
// scripts/support-mail/lib.py, against a stub dashboard on a local port (the real one is the HTTP API, decided per agent and secret id)
// ------------------------------------------------------------------------------------------------------------------------
describe('support-mail lib.py: the mailbox password over the vault HTTP API with the caller\'s own token', () => {
  const mail = join(root, 'mail')
  const bin = join(mail, 'bin')
  const children = join(mail, 'children.log')
  const tokenFile = join(mail, 'caller.token')
  const seen: Array<{ path: string; auth: string | undefined }> = []
  let answer = { status: 200, body: JSON.stringify({ id: 'MAILBOX_KEY', value: 'hunter2-test-password' }) }
  let server: Server
  let port = 0

  beforeAll(async () => {
    mkdirSync(join(mail, 'scripts', 'support-mail'), { recursive: true })
    mkdirSync(join(mail, 'scripts', 'lib'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), join(mail, 'scripts', 'support-mail', 'lib.py'))
    copyFileSync(join(REPO, 'scripts', 'lib', 'dashboard_token.py'), join(mail, 'scripts', 'lib', 'dashboard_token.py'))
    writeFileSync(join(mail, '.env'), 'SUPPORT_MAILBOX=support@example.invalid\nSUPPORT_VAULT_KEY=MAILBOX_KEY\n')
    writeFileSync(tokenFile, 'caller-own-token\n')
    // a bash that records being started: a child process of the helper would show here (the env wrapper is run by bash)
    writeFileSync(join(bin, 'bash'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(children)}\nexit 1\n`)
    chmodSync(join(bin, 'bash'), 0o755)
    server = createServer((req, res) => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization })
      res.writeHead(answer.status, { 'Content-Type': 'application/json' })
      res.end(answer.body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => server?.close())

  const password = (env: Record<string, string> = {}, dir = mail) =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      seen.length = 0
      writeFileSync(children, '')
      const child = spawn('python3', ['-c', "import sys; sys.path.insert(0, sys.argv[1] + '/scripts/support-mail'); import lib; print(lib.password())", dir], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: mail, WEB_PORT: String(port), MARVEEN_TOKEN_FILE: tokenFile, ...env },
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (c) => (out += c))
      child.stderr.on('data', (c) => (err += c))
      child.on('close', (code) => resolve({ code, out: out.trim(), err }))
    })

  it('SMAIL-HTTP: the password is the vault answer for the configured key, asked with the caller\'s OWN token, and no child process is started', async () => {
    answer = { status: 200, body: JSON.stringify({ id: 'MAILBOX_KEY', value: 'hunter2-test-password' }) }
    const r = await password()
    expect([r.code, r.out, seen], 'SMAIL-HTTP').toEqual([0, 'hunter2-test-password', [{ path: '/api/vault/MAILBOX_KEY', auth: 'Bearer caller-own-token' }]])
    expect(readFileSync(children, 'utf-8'), 'SMAIL-HTTP: no bash, so no wrapper').toBe('')
  })

  it('SMAIL-REFUSED: a vault refusal (403) is an error that says the vault answered 403, never "not found" and never a password', async () => {
    answer = { status: 403, body: JSON.stringify({ error: 'Forbidden', reason: 'vault-secret: not its own' }) }
    const r = await password()
    expect([r.code !== 0, r.out, r.err.includes('the vault answered HTTP 403'), r.err.includes('not found')], 'SMAIL-REFUSED').toEqual([true, '', true, false])
    answer = { status: 404, body: JSON.stringify({ error: 'Not found' }) }
    const missing = await password()
    expect([missing.code !== 0, missing.err.includes('the vault answered HTTP 404')], 'SMAIL-REFUSED').toEqual([true, true])
    answer = { status: 200, body: JSON.stringify({ id: 'MAILBOX_KEY', value: '' }) }
    const empty = await password()
    expect([empty.code !== 0, empty.err.includes('support mailbox password not found in vault')], 'SMAIL-REFUSED').toEqual([true, true])
  })

  it('SMAIL-ENV: a password a launcher outside the fleet put in the environment is used without asking the vault; an unresolved vault: text there is an error', async () => {
    answer = { status: 200, body: JSON.stringify({ id: 'MAILBOX_KEY', value: 'from-the-vault' }) }
    const given = await password({ SUPPORT_MAILBOX_PASSWORD: 'already-resolved-1' })
    const givenSeen = seen.length
    const unresolved = await password({ SUPPORT_MAILBOX_PASSWORD: 'vault:MAILBOX_KEY' })
    expect([given.code, given.out, givenSeen], 'SMAIL-ENV').toEqual([0, 'already-resolved-1', 0])
    expect([unresolved.code !== 0, unresolved.out, seen.length, unresolved.err.includes('unresolved')], 'SMAIL-ENV').toEqual([true, '', 0, true])
  })

  it('SMAIL-CONFIG: an unconfigured mailbox is a named error before any request', async () => {
    const empty = join(root, 'mail-empty')
    mkdirSync(join(empty, 'scripts', 'support-mail'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), join(empty, 'scripts', 'support-mail', 'lib.py'))
    const r = await password({}, empty)
    expect([r.code !== 0, r.err.includes('support mailbox not configured: set SUPPORT_MAILBOX and SUPPORT_VAULT_KEY in .env'), seen.length], 'SMAIL-CONFIG').toEqual([true, true, 0])
  })

  it('SMAIL-NO-WRAPPER: as code (not comments) the helper starts no process and names no wrapper, the resolver of the vault FILE, or the shared token file', () => {
    const src = readFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), 'utf-8')
    const code = src.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n').replace(/"""[\s\S]*?"""/g, '')
    expect([/subprocess|os\.system|os\.popen|Popen/.test(code), /vault-env-wrapper|vault-resolve|vault\.json|\.vault-key/.test(code), /store\/\.dashboard-token|["']\.dashboard-token["']/.test(code), /api\/vault\//.test(code)], 'SMAIL-NO-WRAPPER').toEqual([false, false, false, true])
  })

  it('PRR-HEADER: pre-pr-review.sh does not recommend a launch through the wrapper (it reads the vault file, past the gate)', () => {
    const src = readFileSync(join(REPO, 'scripts', 'pre-pr-review.sh'), 'utf-8')
    expect([/vault-env-wrapper/.test(src), /vault-resolve/.test(src)], 'PRR-HEADER').toEqual([false, false])
  })
})
