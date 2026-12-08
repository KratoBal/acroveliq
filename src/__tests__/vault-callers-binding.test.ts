// The two scripts that called the vault's HTTP API with the caller's own token (P0-1, card 1d708d9f; barracuda 68749, acrobot 68750).
// WHAT TURNS THIS RED:
//   - scripts/pre-pr-review.sh turns a vault REFUSAL (403, any error, no answer) back into "not set"/"skipped" and exit 0: the second opinion vanishes
//     and nobody sees it; or a 404 (the key really is not stored) is called a refusal; or a key already in the environment is not used;
//     or a refused reviewer stops the OTHER reviewer from running; or a key value reaches the output;
//   - scripts/support-mail/lib.py reads the mailbox password through the vault's HTTP API again (a vault right the live mail service must not need),
//     or does not resolve it through scripts/vault-env-wrapper.sh, or takes the unresolved `vault:<id>` text for a password, or prints the secret.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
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
// scripts/support-mail/lib.py, through the REAL scripts/vault-env-wrapper.sh and a stub resolver (the real one reads the vault file)
// ------------------------------------------------------------------------------------------------------------------------
describe('support-mail lib.py: the mailbox password through the env binding, not the vault HTTP API', () => {
  const mail = join(root, 'mail')
  const resolverLog = join(mail, 'resolver.log')

  beforeAll(() => {
    mkdirSync(join(mail, 'scripts', 'support-mail'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), join(mail, 'scripts', 'support-mail', 'lib.py'))
    copyFileSync(join(REPO, 'scripts', 'vault-env-wrapper.sh'), join(mail, 'scripts', 'vault-env-wrapper.sh'))
    // the stub of vault-resolve.mjs: the same protocol (VAR=secret_id lines in, VAR=value lines out); only MAILBOX_KEY exists, and every call is logged
    writeFileSync(
      join(mail, 'scripts', 'vault-resolve.mjs'),
      `import { appendFileSync } from 'node:fs'
let data = ''
process.stdin.setEncoding('utf-8')
process.stdin.on('data', (c) => { data += c })
process.stdin.on('end', () => {
  appendFileSync(${JSON.stringify(resolverLog)}, data.trim() + '\\n')
  for (const line of data.trim().split('\\n')) {
    const eq = line.indexOf('=')
    if (eq > 0 && line.slice(eq + 1) === 'MAILBOX_KEY') process.stdout.write(line.slice(0, eq) + '=hunter2-test-password\\n')
  }
})
`,
    )
    writeFileSync(join(mail, '.env'), 'SUPPORT_MAILBOX=support@example.invalid\nSUPPORT_VAULT_KEY=MAILBOX_KEY\n')
  })

  const password = (env: Record<string, string> = {}, dir = mail) => {
    writeFileSync(resolverLog, '')
    const r = spawnSync('python3', ['-c', "import sys; sys.path.insert(0, sys.argv[1] + '/scripts/support-mail'); import lib; print(lib.password())", dir], {
      encoding: 'utf-8',
      env: { PATH: process.env.PATH ?? '', HOME: mail, ...env },
    })
    return { code: r.status, out: (r.stdout ?? '').trim(), err: r.stderr ?? '', resolved: existsSync(resolverLog) ? readFileSync(resolverLog, 'utf-8') : '' }
  }

  it('SMAIL-WRAPPER: the password is resolved through the wrapper from the configured vault key, and nothing else prints it', () => {
    const r = password()
    expect([r.code, r.out, r.resolved.trim()], 'SMAIL-WRAPPER').toEqual([0, 'hunter2-test-password', 'SUPPORT_MAILBOX_PASSWORD=MAILBOX_KEY'])
  })

  it('SMAIL-ENV: a password already in the environment (a launch under the wrapper) is used without resolving anything', () => {
    const r = password({ SUPPORT_MAILBOX_PASSWORD: 'already-resolved-1' })
    expect([r.code, r.out, r.resolved], 'SMAIL-ENV').toEqual([0, 'already-resolved-1', ''])
  })

  it('SMAIL-UNRESOLVED: a secret the vault does not have leaves the plain `vault:<id>` text, and that is an error, never the password', () => {
    writeFileSync(join(mail, '.env'), 'SUPPORT_MAILBOX=support@example.invalid\nSUPPORT_VAULT_KEY=NO_SUCH_KEY\n')
    const missing = password()
    const unresolvedInEnv = password({ SUPPORT_MAILBOX_PASSWORD: 'vault:NO_SUCH_KEY' })
    writeFileSync(join(mail, '.env'), 'SUPPORT_MAILBOX=support@example.invalid\nSUPPORT_VAULT_KEY=MAILBOX_KEY\n')
    expect([missing.code !== 0, missing.out, missing.err.includes('support mailbox password not found in vault')], 'SMAIL-UNRESOLVED').toEqual([true, '', true])
    expect([unresolvedInEnv.code !== 0, unresolvedInEnv.out], 'SMAIL-UNRESOLVED').toEqual([true, ''])
  })

  it('SMAIL-CONFIG: an unconfigured mailbox, and a missing wrapper, are named errors that carry no secret', () => {
    const bare = join(root, 'mail-bare')
    mkdirSync(join(bare, 'scripts', 'support-mail'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), join(bare, 'scripts', 'support-mail', 'lib.py'))
    writeFileSync(join(bare, '.env'), 'SUPPORT_MAILBOX=support@example.invalid\nSUPPORT_VAULT_KEY=MAILBOX_KEY\n') // configured, but no wrapper beside it
    const noWrapper = password({}, bare)
    const empty = join(root, 'mail-empty')
    mkdirSync(join(empty, 'scripts', 'support-mail'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), join(empty, 'scripts', 'support-mail', 'lib.py'))
    const unconfigured = password({}, empty)
    expect([noWrapper.code !== 0, noWrapper.err.includes('could not be resolved through scripts/vault-env-wrapper.sh'), noWrapper.err.includes('MAILBOX_KEY')], 'SMAIL-CONFIG').toEqual([true, true, false])
    expect([unconfigured.code !== 0, unconfigured.err.includes('support mailbox not configured: set SUPPORT_MAILBOX and SUPPORT_VAULT_KEY in .env')], 'SMAIL-CONFIG').toEqual([true, true])
  })

  it('SMAIL-NO-HTTP: the helper no longer calls the vault API, opens no token, and goes through the wrapper (as code, not comments)', () => {
    const src = readFileSync(join(REPO, 'scripts', 'support-mail', 'lib.py'), 'utf-8')
    const code = src.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n').replace(/"""[\s\S]*?"""/g, '')
    expect([/api\/vault/.test(code), /urllib/.test(code), /read_token|dashboard_token|\.dashboard-token/.test(code), code.includes('vault-env-wrapper.sh')], 'SMAIL-NO-HTTP').toEqual([false, false, false, true])
  })
})
