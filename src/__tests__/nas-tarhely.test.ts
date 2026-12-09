// scripts/nas-tarhely.sh: the NAS Immich library disk in the twice-daily disk look (task os-flotta-nas-lemez-figyelo, acrobot 69819/69821).
// WHAT TURNS THIS RED:
//   - the line loses a number, or the 80 percent mark is not there at 80 (or is there under it);
//   - the vault's answers run together: a refusal, a missing secret and no answer must each say so and exit 3, and never ask the NAS;
//   - a NAS that does not answer, or refuses the login, is printed as a number or exits 0;
//   - the key reaches a process argument (`ps`) or the output, or is not the one the vault gave;
//   - a key already in the environment still makes a vault call;
//   - a session is opened at all (the business account's or the uploader's: barracuda 69828, acrobot 69832): only the storage-only key reads.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const REPO = process.cwd()
const root = mkdtempSync(join(tmpdir(), 'nas-tarhely-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const SECRET = 'nas-kulcs-Q7w9'
const sandbox = join(root, 'install')
const bin = join(sandbox, 'bin')
const argsLog = join(sandbox, 'curl-args.log')
const headerLog = join(sandbox, 'curl-headers.log')

beforeAll(() => {
  mkdirSync(join(sandbox, 'scripts'), { recursive: true })
  mkdirSync(join(sandbox, 'store'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  copyFileSync(join(REPO, 'scripts', 'nas-tarhely.sh'), join(sandbox, 'scripts', 'nas-tarhely.sh'))
  writeFileSync(join(sandbox, 'store', '.dashboard-token'), 'test-dashboard-token\n')
  writeFileSync(join(sandbox, '.env'), 'WEB_PORT=3421\n')
  // the dashboard's vault and the NAS Immich, by URL; every call's arguments go to one log, the header files' CONTENT to another
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/bash
echo "$*" >> "$ARGS_LOG"
url=""; prev=""; key=""
for a in "$@"; do
  case "$a" in http*) url="$a" ;; esac
  if [ "$prev" = "-H" ] && [ "\${a#@}" != "$a" ]; then h="$(cat "\${a#@}")"; echo "$h" >> "$HEADER_LOG"; case "$h" in x-api-key:*) key="\${h#x-api-key: }" ;; esac; fi
  prev="$a"
done
case "$url" in
  */api/vault/*)
    if [ "\${VAULT_DOWN:-}" = "1" ]; then exit 7; fi
    code="\${VAULT_CODE:-404}"
    if [ "$code" = "200" ]; then printf '{"id":"x","value":"%s"}' "\${VAULT_VALUE:-}"; else printf '{"error":"x"}'; fi
    printf '\\n%s' "$code"
    ;;
  */auth/*) echo "SESSION" >> "$ARGS_LOG"; printf '{}\n201' ;;
  */server/storage)
    if [ "\${NAS_DOWN:-}" = "1" ]; then exit 7; fi
    code="\${STORAGE_CODE:-200}"
    if [ "$key" != "\${WANT_KEY:-}" ]; then code=401; fi
    if [ "$code" = "200" ]; then
      printf '{"diskSizeRaw":7659909775360,"diskUseRaw":%s,"diskAvailableRaw":%s,"diskUsagePercentage":%s}' "\${USE_RAW:-4957516308480}" "\${FREE_RAW:-2702393466880}" "\${PCT:-64.72}"
    else printf '{"message":"x"}'; fi
    printf '\\n%s' "$code"
    ;;
esac
`,
  )
  chmodSync(join(bin, 'curl'), 0o755)
})

function run(env: Record<string, string> = {}) {
  writeFileSync(argsLog, '')
  writeFileSync(headerLog, '')
  const r = spawnSync('bash', [join(sandbox, 'scripts', 'nas-tarhely.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: process.env.HOME ?? '/tmp',
      ARGS_LOG: argsLog,
      HEADER_LOG: headerLog,
      WANT_KEY: SECRET,
      IMMICH_BASE: 'http://nas.test/api',
      ...env,
    },
  })
  return { code: r.status, out: r.stdout + r.stderr, args: readFileSync(argsLog, 'utf8'), headers: existsSync(headerLog) ? readFileSync(headerLog, 'utf8') : '' }
}

describe('nas-tarhely.sh: the NAS line', () => {
  it('the measured state of 2026-12-09 (64.72 percent): one line with the size, the use and the free space, no mark, and no session at all', () => {
    const r = run({ IMMICH_NAS_STORAGE_API_KEY: SECRET })
    expect(r.code).toBe(0)
    expect(r.out).toContain('NAS (Immich konyvtar): 7133.8 GiB, foglalt 4617.0 GiB (64.72%), szabad 2516.8 GiB')
    expect(r.out).not.toContain('KUSZOB')
    expect(r.args).not.toContain('SESSION')
  })

  it('at 80 percent the line is marked, under it (79.99) it is not', () => {
    expect(run({ IMMICH_NAS_STORAGE_API_KEY: SECRET, PCT: '80' }).out).toContain('>>> 80 SZAZALEK, A NAS KUSZOB (80) FOLOTT <<<')
    expect(run({ IMMICH_NAS_STORAGE_API_KEY: SECRET, PCT: '79.99' }).out).not.toContain('KUSZOB')
  })

  it('the key goes in a header file only: never in an argument and never in the output; a key in the environment asks no vault', () => {
    const r = run({ IMMICH_NAS_STORAGE_API_KEY: SECRET })
    expect(r.headers).toContain(`x-api-key: ${SECRET}`)
    expect(r.args).not.toContain(SECRET)
    expect(r.out).not.toContain(SECRET)
    expect(r.args).not.toContain('/api/vault/')
  })

  it('from the vault (200): the value is used, on the install port, and is still nowhere but the header', () => {
    const r = run({ VAULT_CODE: '200', VAULT_VALUE: SECRET })
    expect(r.code).toBe(0)
    expect(r.args).toContain('http://localhost:3421/api/vault/IMMICH_NAS_STORAGE_API_KEY')
    expect(r.headers).toContain(`x-api-key: ${SECRET}`)
    expect(r.args.replace(/\n/g, ' ')).not.toContain(SECRET)
    expect(r.out).not.toContain(SECRET)
  })
})

describe('nas-tarhely.sh: a missing number says why, and is never a number', () => {
  it.each([
    ['403', 'a vault megtagadta: IMMICH_NAS_STORAGE_API_KEY, HTTP 403'],
    ['404', 'a kulcs nincs a vaultban: IMMICH_NAS_STORAGE_API_KEY (HTTP 404'],
  ])('the vault answers %s: its own sentence, exit 3, and the NAS is not asked', (code, sentence) => {
    const r = run({ VAULT_CODE: code })
    expect(r.code).toBe(3)
    expect(r.out).toContain(sentence)
    expect(r.args).not.toContain('nas.test')
  })

  it('the vault does not answer: its own sentence, exit 3', () => {
    const r = run({ VAULT_DOWN: '1' })
    expect(r.code).toBe(3)
    expect(r.out).toContain('a vault nem valaszolt: IMMICH_NAS_STORAGE_API_KEY (HTTP 000)')
  })

  it('the NAS does not answer: NEM ERHETO EL, exit 1, no number', () => {
    const r = run({ IMMICH_NAS_STORAGE_API_KEY: SECRET, NAS_DOWN: '1' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('NAS: NEM ERHETO EL')
    expect(r.out).not.toMatch(/GiB/)
  })

  it('a key Immich does not take (revoked, or another one): its status, exit 1, no number', () => {
    const r = run({ IMMICH_NAS_STORAGE_API_KEY: 'mas-kulcs' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('NAS: a tarhely nem olvashato: HTTP 401')
    expect(r.out).not.toMatch(/GiB/)
  })

  it('the key without server.storage: the 403, exit 1', () => {
    const r = run({ IMMICH_NAS_STORAGE_API_KEY: SECRET, STORAGE_CODE: '403' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('NAS: a tarhely nem olvashato: HTTP 403')
  })
})

describe('lemez-allapot.sh calls it', () => {
  it('the twice-daily disk look has a NAS section that runs scripts/nas-tarhely.sh under a time limit and says a non-zero exit is not the disk', () => {
    const src = readFileSync(join(REPO, 'scripts', 'lemez-allapot.sh'), 'utf8')
    expect(src).toContain('===== NAS (az Immich konyvtar lemeze')
    expect(src).toMatch(/timeout 60 bash "\$\(dirname "\$0"\)\/nas-tarhely\.sh"/)
    expect(src).toContain('ez NEM a lemez allapota')
  })
})
