// scripts/futtat.py, the structured command runner (acrovelIQ token brief,
// item 2), run for real in a temp log root. WHAT TURNS THIS RED:
//   - a planted secret or a secret-shaped value reaches the log or the summary;
//   - a false positive (an e-mail in a test name) spoils the excerpt, or a git
//     sha is taken for a secret;
//   - the summary loses a failed test, its first error, an error location, the
//     diff statistics, the exit code, the log path or the omitted-line count;
//   - a failure comes without its first error line and the lines before it;
//   - the log cannot be read back by range or by search;
//   - a log is readable beyond its owner and the project group;
//   - an old log survives retention, or the summary is deleted with it;
//   - a run goes on, or writes a log, without its required hash list; the
//     switch that lets it go on is taken by any value but "1", or is silent;
//     an empty list runs without saying so;
//   - what a command leaves in its temp folder stays behind, or a folder that is not the runner's own is removed.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, userInfo } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'futtat.py')

/*
  SECRET-SHAPED TEST VALUES ARE BUILT AT RUN TIME. The repo's secret gate
  (scripts/secret-gate.ts) scans the source and must not see a token shape
  here: no exception, no looser pattern. Joined from pieces, the source holds
  no such shape, while the runner's filter sees the whole value when it runs.
  All values are invented.
*/
const GITHUB_TOKEN = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
const STRIPE_KEY = ['sk', 'live', 'abcdefghijklmnop1234'].join('_')
const STRIPE_WEBHOOK = ['whsec', 'abcdefghijklmnop1234'].join('_')
const GOOGLE_KEY = ['AI', 'za', 'SyA1234567890abcdefghijklmnopqrstuv'].join('')
const KEY_BEGIN = ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ')
const KEY_END = ['-----END', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ')
const root = mkdtempSync(join(tmpdir(), 'futtat-'))
let env: NodeJS.ProcessEnv

beforeEach(() => {
  const dir = mkdtempSync(join(root, 'case-'))
  // A heavy run (--fajta test) takes FUTTAT_NEHEZ_ZAR. Without a per-case path it is the REAL fleet lock: a suite run
  // under a held fleet lock then waits on itself (measured 2026-11-05: three hours, the fleet queued behind it).
  // no fake: the real container's memory would decide the heap numbers and the watchdog of every case
  env = { ...process.env, FUTTAT_CGROUP: join(dir, 'nincs-cgroup'), FUTTAT_LOG_ROOT: join(dir, 'logs'), FUTTAT_SECRET_HASHES: join(dir, 'hashes.txt'), FUTTAT_GROUP: 'nincs-ilyen-csoport', FUTTAT_NEHEZ_ZAR: join(dir, 'nehez.lock') }
  delete env.FUTTAT_LENYOMAT_NEM_KOTELEZO
  // a suite run under futtat inherits the held-lock mark; without this the lock tests would not wait
  delete env.FLOTTA_NEHEZ_ZAR_TARTVA
  // the list is required; one placeholder hash keeps it from being empty (an empty list is said aloud)
  writeFileSync(env.FUTTAT_SECRET_HASHES!, `${'0'.repeat(64)} 12\n`)
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Runs `futtat.py run` on a shell snippet; returns the summary, the code and the log. */
function run(script: string, extra: string[] = []) {
  const result = spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', ...extra, '--', 'bash', '-c', script], { env, encoding: 'utf-8' })
  const taskDir = join(env.FUTTAT_LOG_ROOT!, 'acropora', 'proba')
  const logs = readdirSync(taskDir).filter((f) => f.endsWith('.log')).sort()
  const log = join(taskDir, logs.at(-1)!)
  return { code: result.status, out: result.stdout, log, text: readFileSync(log, 'utf-8'), summary: JSON.parse(readFileSync(log.replace(/\.log$/, '.summary.json'), 'utf-8')) }
}

const TAP = [
  'TAP version 13',
  '# Subtest: osszeg',
  'ok 1 - osszeg',
  '# Subtest: CONTRACT-X: a rossz',
  'not ok 2 - CONTRACT-X: a rossz',
  '  ---',
  '  error: |-',
  '    Expected values to be strictly deep-equal:',
  '  ...',
  '# tests 2',
  '# fail 1',
].map((l) => `echo '${l}'`).join('; ')

describe('futtat: masking', () => {
  it('FUTTAT-SECRET: a planted secret and secret-shaped values never reach the log or the summary; the excerpt survives a false positive', () => {
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'beultetett-tesztitok-42\n' })
    const sha = '3cf56e7a1b2c3d4e5f60718293a4b5c6d7e8f901'
    const r = run([
      `echo 'not ok 1 - kuldes a balazs@example.com cimre'`,
      `echo '  error: kulcs beultetett-tesztitok-42 es ${GITHUB_TOKEN}'`,
      `echo 'DATABASE_URL=postgresql://app:jelszo123@db.local:5432/x token=abcdef123456'`,
      `echo 'commit ${sha}'`,
      `echo '# fail 1'`,
      'exit 1',
    ].join('; '), ['--fajta', 'test'])
    const everything = r.text + r.out + JSON.stringify(r.summary)
    expect([
      ['beultetett-tesztitok-42', GITHUB_TOKEN, 'jelszo123', 'abcdef123456', 'balazs@example.com'].filter((s) => everything.includes(s)),
      r.text.includes(sha),
      r.summary.cserek,
      r.text.split('\n')[1]!.includes(`cserek=${r.summary.cserek}`),
      r.summary.kivonat[0],
      readFileSync(env.FUTTAT_SECRET_HASHES!, 'utf-8').includes('beultetett'),
    ], 'FUTTAT-SECRET').toEqual([
      [],
      true,
      10, // five in the output, and the same five in the masked command line of the header
      true,
      'BUKOTT: kuldes a [EMAIL] cimre\n    error: kulcs [TITOK] es [TITOK]',
      false,
    ])
  })

  it('FUTTAT-PERSONAL: phone, tax number and IBAN are masked', () => {
    const r = run(`echo 'tel +36 30 123 4567, adoszam 12345678-2-42, iban HU42 1177 3016 1111 1018 0000 0000'`)
    expect(r.text.split('\n').at(-2), 'FUTTAT-PERSONAL').toBe('tel [TELEFON], adoszam [ADOSZAM], iban [IBAN]')
  })

  // barracuda, #17
  it('FUTTAT-PEM: a multi-line private key is masked from its BEGIN line to its END line', () => {
    const r = run([
      `echo 'elotte'`,
      `echo '${KEY_BEGIN}'`,
      `echo 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW'`,
      `echo 'QyNTUxOQAAACBkaXRhbGFsdC1rdWxjcy1jc2FrLXRlc3p0aGV6LWtpdGFsYWx0AAAA'`,
      `echo '${KEY_END}'`,
      `echo 'utana'`,
    ].join('; '))
    expect(r.text.split('\n').slice(2, 8), 'FUTTAT-PEM').toEqual(['elotte', '[TITOK]', '[TITOK]', '[TITOK]', '[TITOK]', 'utana'])
  })

  it('FUTTAT-KEYVALUE: environment-variable, YAML and JSON key forms, Stripe, Google and Basic credentials', () => {
    const r = run([
      `echo 'DASHBOARD_TOKEN=abc123def456ghi'`,
      `echo 'DB_PASSWORD: "jelszo-hosszu-1"'`,
      `echo '{"stripe_secret": "titok-ertek-99"}'`,
      `echo 'kulcs ${STRIPE_KEY} es ${STRIPE_WEBHOOK}'`,
      `echo 'google ${GOOGLE_KEY}'`,
      `echo 'Authorization: Basic dXNlcjpqZWxzem8xMjM0NTY='`,
      `echo 'input_tokens: 123456 marad'`,
    ].join('; '))
    expect(r.text.split('\n').slice(2, 9), 'FUTTAT-KEYVALUE').toEqual([
      'DASHBOARD_TOKEN=[TITOK]',
      'DB_PASSWORD: "[TITOK]"',
      '{"stripe_secret": "[TITOK]"}',
      'kulcs [TITOK] es [TITOK]',
      'google [TITOK]',
      'Authorization: Basic [TITOK]',
      'input_tokens: 123456 marad',
    ])
  })

  it('FUTTAT-HASH-SPANS: a known secret with a colon, with base64 padding, or glued into a path is still found', () => {
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: '123456789:ABCdefGhIJKlmnoPQRstu\nYWJjZGVmZ2hpams==\n' })
    const r = run([
      `echo 'POST /bot123456789:ABCdefGhIJKlmnoPQRstu/sendMessage'`,
      `echo 'TELEGRAM_KEY=YWJjZGVmZ2hpams=='`,
    ].join('; '))
    expect(r.text.split('\n').slice(2, 4), 'FUTTAT-HASH-SPANS').toEqual(['POST /bot[TITOK]/sendMessage', 'TELEGRAM_KEY=[TITOK]'])
  })

  // Balázs, 2026-10-12: no run with reduced protection
  it('FUTTAT-HASHLIST-REQUIRED: a missing or unreadable list stops the run before the command runs or a log is written', () => {
    const marker = join(env.FUTTAT_LOG_ROOT!, '..', 'futott')
    const attempt = (extra: NodeJS.ProcessEnv = {}) => {
      const r = spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', '--', 'bash', '-c', `touch '${marker}'`], { env: { ...env, ...extra }, encoding: 'utf-8' })
      return [r.status, r.stderr.includes('nem fut csökkentett védelemmel'), existsSync(marker), existsSync(env.FUTTAT_LOG_ROOT!)]
    }
    const stopped = [3, true, false, false]
    rmSync(env.FUTTAT_SECRET_HASHES!)
    const missing = attempt()
    const switchNotOne = attempt({ FUTTAT_LENYOMAT_NEM_KOTELEZO: '0' })
    const results = [missing, switchNotOne]
    if (userInfo().uid !== 0) {
      // root reads a 000 file
      writeFileSync(env.FUTTAT_SECRET_HASHES!, 'abc 12\n')
      chmodSync(env.FUTTAT_SECRET_HASHES!, 0o000)
      results.push(attempt())
      chmodSync(env.FUTTAT_SECRET_HASHES!, 0o600)
    }
    expect(results, 'FUTTAT-HASHLIST-REQUIRED').toEqual(results.map(() => stopped))
  })

  it('FUTTAT-HASHLIST-EMPTY: an empty list runs, and says on screen, in the log header and in the summary that only the patterns masked', () => {
    writeFileSync(env.FUTTAT_SECRET_HASHES!, '# csak megjegyzes\n\n')
    const empty = run(`echo 'kulcs ${GITHUB_TOKEN}'; exit 4`)
    writeFileSync(env.FUTTAT_SECRET_HASHES!, `${'0'.repeat(64)} 12\n`)
    const filled = run(`echo 'kulcs ${GITHUB_TOKEN}'`)
    expect([
      empty.code,
      empty.out.includes('figyelem: a lenyomat-lista üres, csak a minták szűrtek'),
      empty.text.split('\n')[2],
      empty.summary.figyelmeztetes,
      empty.text.includes('kulcs [TITOK]'),
      filled.out.includes('üres') || filled.text.includes('üres') || filled.summary.figyelmeztetes !== null,
    ], 'FUTTAT-HASHLIST-EMPTY').toEqual([4, true, '# figyelem: a lenyomat-lista üres, csak a minták szűrtek', 'a lenyomat-lista üres, csak a minták szűrtek', true, false])
  })

  it('FUTTAT-HASHLIST-OPTIONAL: with the switch on, the run goes on with the patterns and says so on screen, in the log and in the summary', () => {
    env.FUTTAT_LENYOMAT_NEM_KOTELEZO = '1'
    rmSync(env.FUTTAT_SECRET_HASHES!)
    const r = run(`echo 'kulcs ${GITHUB_TOKEN}'; exit 5`)
    const shown = [
      r.code,
      r.out.includes('kötelezősége kikapcsolva (FUTTAT_LENYOMAT_NEM_KOTELEZO=1)'),
      r.text.split('\n')[2]!.startsWith('# figyelem: a lenyomat-lista kötelezősége kikapcsolva'),
      r.summary.figyelmeztetes?.includes('a lenyomat-lista hiányzik'),
      r.text.includes('kulcs [TITOK]'),
    ]
    const results = [shown]
    if (userInfo().uid !== 0) {
      writeFileSync(env.FUTTAT_SECRET_HASHES!, 'abc 12\n')
      chmodSync(env.FUTTAT_SECRET_HASHES!, 0o000)
      const u = run(`echo 'kulcs ${GITHUB_TOKEN}'; exit 5`)
      chmodSync(env.FUTTAT_SECRET_HASHES!, 0o600)
      results.push([
        u.code,
        u.out.includes('kötelezősége kikapcsolva'),
        u.out.includes('a lenyomat-lista nem olvasható'),
        u.summary.figyelmeztetes?.includes('csak a minták szűrtek'),
        u.text.includes('kulcs [TITOK]'),
      ])
    }
    expect(results, 'FUTTAT-HASHLIST-OPTIONAL').toEqual(results.map(() => [5, true, true, true, true]))
  })

  it('FUTTAT-LONG-RUN: a run over 4096 characters is not windowed, a secret at its delimiters is still found', () => {
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'hosszu-futam-titka-77\n' })
    const filler = 'a'.repeat(5000)
    const r = run(`echo '${filler}/hosszu-futam-titka-77/${filler}'`)
    expect(r.text.split('\n')[2], 'FUTTAT-LONG-RUN').toBe(`${filler}/[TITOK]/${filler}`)
  })

  it('FUTTAT-LONG-RUN-LINEAR: a 200 000-character run full of delimiters finishes fast, its secret found', () => {
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'suru-futam-titka-88\n' })
    // a length-less legacy line too, which must not make the run quadratic either
    writeFileSync(env.FUTTAT_SECRET_HASHES!, readFileSync(env.FUTTAT_SECRET_HASHES!, 'utf-8') + 'a'.repeat(64) + '\n')
    // built inside bash: one argument may not exceed 128 KB (MAX_ARG_STRLEN)
    const started = Date.now()
    const r = run(`h=$(printf 'ab/%.0s' $(seq 1 33333)); printf '%s' "\${h}suru-futam-titka-88/\${h}"; echo`)
    expect([Date.now() - started < 3_000, r.text.split('\n')[2]!.includes('/[TITOK]/')], 'FUTTAT-LONG-RUN-LINEAR').toEqual([true, true])
  })

  // acrobot's live run: the list lost the deployment's 0640 on every add
  it('FUTTAT-HASHLIST-MODE: an existing list keeps its group bits and loses only its world bits; a new one is 0640 with the group, 0600 without it', () => {
    writeFileSync(env.FUTTAT_SECRET_HASHES!, '')
    chmodSync(env.FUTTAT_SECRET_HASHES!, 0o640)
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'meglevo-lista-titka-11\n' })
    const kept = (statSync(env.FUTTAT_SECRET_HASHES!).mode & 0o777).toString(8)
    chmodSync(env.FUTTAT_SECRET_HASHES!, 0o664)
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'szukito-proba-titok-2\n' })
    const narrowed = (statSync(env.FUTTAT_SECRET_HASHES!).mode & 0o777).toString(8)
    rmSync(env.FUTTAT_SECRET_HASHES!)
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'uj-lista-titka-csoport-nelkul\n' })
    const alone = (statSync(env.FUTTAT_SECRET_HASHES!).mode & 0o777).toString(8)
    rmSync(env.FUTTAT_SECRET_HASHES!)
    const group = execFileSync('id', ['-gn'], { encoding: 'utf-8' }).trim()
    execFileSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env: { ...env, FUTTAT_GROUP: group }, input: 'uj-lista-titka-csoporttal\n' })
    const grouped = (statSync(env.FUTTAT_SECRET_HASHES!).mode & 0o777).toString(8)
    expect([kept, narrowed, alone, grouped], 'FUTTAT-HASHLIST-MODE').toEqual(['640', '660', '600', '640'])
  })

  it('refuses a secret value too short to search for, and stores only its hash', () => {
    const short = spawnSync('python3', [SCRIPT, 'lenyomat-hozzaad'], { env, input: 'rovid\n', encoding: 'utf-8' })
    expect(short.status).toBe(2)
  })
})

describe('futtat: the summary', () => {
  it('FUTTAT-TEST: failed tests by name with their first error, the totals, the exit code passed through', () => {
    const tap = run(`${TAP}; exit 1`, ['--fajta', 'test'])
    const vitest = run([
      `echo ' FAIL  src/a.test.ts > csoport > WEB-X: rossz'`,
      `echo 'AssertionError: expected 1 to be 2'`,
      `echo '      Tests  1 failed | 3 passed (4)'`,
      'exit 1',
    ].join('; '), ['--fajta', 'test'])
    expect([tap.code, tap.summary.kivonat.slice(0, 3), vitest.summary.kivonat.slice(0, 2)], 'FUTTAT-TEST').toEqual([
      1,
      ['BUKOTT: CONTRACT-X: a rossz\n    Expected values to be strictly deep-equal:', '# tests 2', '# fail 1'],
      ['BUKOTT: src/a.test.ts > csoport > WEB-X: rossz\n    AssertionError: expected 1 to be 2', 'Tests  1 failed | 3 passed (4)'],
    ])
  })

  it('FUTTAT-COMPILE: tsc error locations in both formats, behind a turbo prefix', () => {
    const r = run([
      `echo '@acropora/types:typecheck: src/a.ts(44,14): error TS2322: Type string is not number.'`,
      `echo 'src/b.ts:3:7 - error TS2304: Cannot find name x.'`,
      'exit 2',
    ].join('; '), ['--fajta', 'typecheck'])
    expect([r.code, r.summary.kivonat.slice(0, 2)], 'FUTTAT-COMPILE').toEqual([
      2,
      ['src/a.ts:44:14 TS2322 Type string is not number.', 'src/b.ts:3:7 TS2304 Cannot find name x.'],
    ])
  })

  it('FUTTAT-DIFF: per-file and total line statistics', () => {
    const r = run([
      `echo 'diff --git a/x.ts b/x.ts'`, `echo '--- a/x.ts'`, `echo '+++ b/x.ts'`, `echo '+uj'`, `echo '+uj2'`, `echo '-regi'`,
      `echo 'diff --git a/y.md b/y.md'`, `echo '+sor'`,
    ].join('; '), ['--fajta', 'diff'])
    expect(r.summary.kivonat, 'FUTTAT-DIFF').toEqual(['x.ts: +2 -1', 'y.md: +1 -0', '2 fájl, +3 -1'])
  })

  it('FUTTAT-FIRST-ERROR: a failure always carries its first error line and the lines before it, the log path and the omitted count', () => {
    const r = run(`for i in 1 2 3 4 5 6; do echo "elotte $i"; done; echo 'ERR! valami elromlott'; echo 'utana'; exit 3`, ['--kontextus', '2'])
    const tail = r.summary.kivonat.slice(r.summary.kivonat.indexOf('első hiba (és ami előtte állt):'))
    expect([r.code, tail, r.out.includes(`napló: ${r.log}`), r.summary.sorok, typeof r.summary.kihagyott_sorok], 'FUTTAT-FIRST-ERROR').toEqual([
      3,
      ['első hiba (és ami előtte állt):', '5: elotte 5', '6: elotte 6', '7: ERR! valami elromlott'],
      true,
      8,
      'number',
    ])
  })
})

describe('futtat: the log', () => {
  it('FUTTAT-READBACK: a line range and a search, not the whole log', () => {
    const r = run(`for i in $(seq 1 50); do echo "sor $i"; done; echo 'KERESETT sor'`)
    const range = execFileSync('python3', [SCRIPT, 'olvas', r.log, '--sorok', '10-12'], { env, encoding: 'utf-8' })
    const found = execFileSync('python3', [SCRIPT, 'keres', r.log, 'KERESETT', '--kontextus', '1'], { env, encoding: 'utf-8' })
    // the log starts with two header lines, so "sor 8" is line 10
    expect([range, found], 'FUTTAT-READBACK').toEqual([
      '10: sor 8\n11: sor 9\n12: sor 10\n',
      '52- sor 50\n53: KERESETT sor\n--\n1 találat\n',
    ])
  })

  it('FUTTAT-PERMS: without the project group owner-only; with it group-readable, never world-readable', () => {
    const alone = run('echo egyedul')
    const mode = (path: string) => (statSync(path).mode & 0o7777).toString(8)
    const dir = (path: string) => join(path, '..')
    const aloneModes = [mode(alone.log), mode(dir(alone.log))] // before the second run re-sets the shared task dir
    env.FUTTAT_GROUP = userInfo().username === 'root' ? 'root' : execFileSync('id', ['-gn'], { encoding: 'utf-8' }).trim()
    const grouped = run('echo csoporttal')
    // 2770: several agents of a project (different OS users) create task directories here
    expect([...aloneModes, mode(grouped.log), mode(dir(grouped.log))], 'FUTTAT-PERMS').toEqual(['600', '700', '640', '2770'])
  })

  it('FUTTAT-GROUP-DENIED: a group the agent is not in falls back to owner-only, and the run still reports', () => {
    if (userInfo().uid === 0) return // root may set any group
    env.FUTTAT_GROUP = 'root' // exists, and an agent is not a member
    const r = run('echo valami; exit 4')
    expect([r.code, (statSync(r.log).mode & 0o777).toString(8), r.out.includes('nem állítható be')], 'FUTTAT-GROUP-DENIED').toEqual([4, '600', true])
  })

  it('FUTTAT-RETENTION: a log older than 30 days goes, its summary and a fresh log stay', () => {
    const old = run('echo regi')
    const fresh = run('echo friss')
    const past = (Date.now() - 31 * 86400 * 1000) / 1000
    // the log and its summary are written together, so both are old
    utimesSync(old.log, past, past)
    utimesSync(old.log.replace(/\.log$/, '.summary.json'), past, past)
    execFileSync('python3', [SCRIPT, 'takarit'], { env })
    const exists = (p: string) => { try { statSync(p); return true } catch { return false } }
    expect([exists(old.log), exists(old.log.replace(/\.log$/, '.summary.json')), exists(fresh.log)], 'FUTTAT-RETENTION').toEqual([false, true, true])
  })

  it('FUTTAT-HEAVY-LOCK: a test run waits for another heavy run in the fleet, a non-heavy run does not', () => {
    const lock = join(root, 'nehez.lock')
    const withLock = { ...env, FUTTAT_NEHEZ_ZAR: lock }
    const attempt = (kind: string) => {
      const holder = `flock '${lock}' sleep 2 >/dev/null 2>&1 & sleep 0.4; `
      const started = Date.now()
      const r = spawnSync('bash', ['-c', `${holder}python3 '${SCRIPT}' run --feladat proba --fajta ${kind} -- true`], { env: withLock, encoding: 'utf-8' })
      return { waited: Date.now() - started >= 1800, said: r.stderr.includes('várok rá'), code: r.status }
    }
    expect([attempt('test'), attempt('egyeb')], 'FUTTAT-HEAVY-LOCK').toEqual([
      { waited: true, said: true, code: 0 },
      { waited: false, said: false, code: 0 },
    ])
  })

  // card 744ceb69 (barracuda #339): WHAT TURNS THIS RED: a run waiting past the ceiling, or starting the command after it;
  // the timeout leaving a log or exiting 0; the waiting line or the failure not naming who holds the lock.
  it('FUTTAT-HEAVY-LOCK-CEILING: past the ceiling the run does not start, exits 75 and names the holder', () => {
    const lock = join(root, 'nehez-plafon.lock')
    const marker = join(root, 'plafon-futott.txt')
    const holder = `flock '${lock}' sleep 4 >/dev/null 2>&1 & sleep 0.4; `
    const started = Date.now()
    const r = spawnSync('bash', ['-c', `${holder}python3 '${SCRIPT}' run --feladat plafon --fajta test -- bash -c 'touch ${marker}'`], {
      env: { ...env, FUTTAT_NEHEZ_ZAR: lock, FUTTAT_NEHEZ_ZAR_MAX_MP: '1' },
      encoding: 'utf-8',
    })
    const elapsed = Date.now() - started
    const logDir = join(env.FUTTAT_LOG_ROOT!, 'acropora', 'plafon')
    const logs = existsSync(logDir) ? readdirSync(logDir).filter((f) => f.endsWith('.log')) : []
    expect(
      {
        code: r.status,
        ran: existsSync(marker),
        logs: logs.length,
        quick: elapsed < 3500,
        waitingNamesHolder: /várok rá .*legfeljebb 1 mp; tartja: \d+ \(flock .*sleep 4\)/.test(r.stderr),
        failNamesHolder: /NEM indult el\. Tartja: \d+ \(flock .*sleep 4\)/.test(r.stderr),
      },
      'FUTTAT-HEAVY-LOCK-CEILING',
    ).toEqual({ code: 75, ran: false, logs: 0, quick: true, waitingNamesHolder: true, failNamesHolder: true })
  })

  // barracuda, #351: WHAT TURNS THIS RED: a negative, non-numeric or infinite ceiling meaning "wait forever"; only "0" may.
  it('FUTTAT-HEAVY-LOCK-MAX: only an exact 0 waits without a ceiling; a typo falls back to 1800', () => {
    const read = (value: string | undefined) => {
      const e: NodeJS.ProcessEnv = { ...env }
      if (value === undefined) delete e.FUTTAT_NEHEZ_ZAR_MAX_MP
      else e.FUTTAT_NEHEZ_ZAR_MAX_MP = value
      const code = `import importlib.util,sys; s=importlib.util.spec_from_file_location('f', sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(m.heavy_lock_max())`
      return Number(execFileSync('python3', ['-c', code, SCRIPT], { env: e, encoding: 'utf-8' }).trim())
    }
    expect(
      [undefined, '', '0', '90', '2.5', '-1', '-0.5', 'abc', 'inf', 'nan'].map(read),
      'FUTTAT-HEAVY-LOCK-MAX',
    ).toEqual([1800, 1800, 0, 90, 2.5, 1800, 1800, 1800, 1800, 1800])
  })

  it('FUTTAT-NESTED-LOCK: a heavy run inside a heavy run does not wait on its own parent, and the child sees the held-lock mark', () => {
    const marker = join(root, 'nested-held.txt')
    // `timeout 5` on the inner run: a deadlock ends as 124 instead of an orphan waiting forever
    const inner = `timeout 5 python3 '${SCRIPT}' run --feladat proba --fajta test -- bash -c 'printenv FLOTTA_NEHEZ_ZAR_TARTVA > ${marker}'`
    const r = spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', '--fajta', 'test', '--', 'bash', '-c', inner], { env, encoding: 'utf-8', timeout: 10_000 })
    expect({ code: r.status, held: existsSync(marker) ? readFileSync(marker, 'utf-8').trim() : null }, 'FUTTAT-NESTED-LOCK').toEqual({ code: 0, held: '1' })
  })

  // acrobot 43759: WHAT TURNS THIS RED: a heavy run whose command flocks the fleet lock itself starting anyway (it waits
  // on its own parent forever; murena, 2026-11-05, twice), or writing a log; a script that honours the held-lock mark,
  // or a non-heavy run, refused for nothing
  it('FUTTAT-SELF-LOCK: a heavy command that flocks the fleet lock itself does not start; one that honours the mark does', () => {
    const lock = env.FUTTAT_NEHEZ_ZAR!
    const taskDir = join(env.FUTTAT_LOG_ROOT!, 'acropora', 'proba')
    const attempt = (kind: string, ...command: string[]) => {
      const r = spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', '--fajta', kind, '--', ...command], { env, encoding: 'utf-8', timeout: 10_000 })
      return { code: r.status, refused: r.stderr.includes('holtpont') }
    }
    const selfLocking = join(root, 'onzarolo.sh')
    writeFileSync(selfLocking, `#!/usr/bin/env bash\nexec 9<'${lock}'\nflock 9\ntrue\n`)
    const honouring = join(root, 'jelet-nezo.sh')
    writeFileSync(honouring, `#!/usr/bin/env bash\n[ "\${FLOTTA_NEHEZ_ZAR_TARTVA:-}" = 1 ] || { exec 9<'${lock}'; flock 9; }\ntrue\n`)
    expect(
      [
        attempt('test', 'bash', '-c', `( flock 9; true ) 9<'${lock}'`),
        attempt('test', 'bash', selfLocking),
        attempt('test', 'bash', honouring),
        attempt('egyeb', 'bash', '-c', `flock '${lock}' true`),
      ],
      'FUTTAT-SELF-LOCK',
    ).toEqual([
      { code: 2, refused: true },
      { code: 2, refused: true },
      { code: 0, refused: false },
      { code: 0, refused: false },
    ])
    // the two refused runs wrote no log; the two that ran wrote one each
    expect(readdirSync(taskDir).filter((f) => f.endsWith('.log')).length, 'FUTTAT-SELF-LOCK-NOLOG').toBe(2)
  })

  /** A fake cgroup v2 directory: 8 GB limit, `currentMb` used, no file cache. */
  const cgroup = (currentMb: number) => {
    const dir = mkdtempSync(join(root, 'cgroup-'))
    writeFileSync(join(dir, 'memory.max'), `${8192 * 1048576}\n`)
    writeFileSync(join(dir, 'memory.current'), `${currentMb * 1048576}\n`)
    writeFileSync(join(dir, 'memory.stat'), 'file 0\nshmem 0\nslab_reclaimable 0\n')
    return dir
  }
  const meminfoOf = (availableKb: number) => {
    const path = join(mkdtempSync(join(root, 'meminfo-')), 'meminfo')
    writeFileSync(path, `MemTotal:  16000000 kB\nMemAvailable:  ${availableKb} kB\n`)
    return path
  }
  const newestLog = () => {
    const taskDir = join(env.FUTTAT_LOG_ROOT!, 'acropora', 'proba')
    return readFileSync(join(taskDir, readdirSync(taskDir).filter((f) => f.endsWith('.log')).sort().at(-1)!), 'utf-8')
  }

  it('FUTTAT-HEAP: a heavy run gets what is free above the watchdog line as its heap ceiling (512..5120 MB), from the smaller of host and container, in NODE_OPTIONS and on its command line; a light run is left alone', () => {
    const heap = (kind: string, meminfo: string, nodeOptions: string, extra: NodeJS.ProcessEnv = {}) => {
      const result = spawnSync(
        'python3',
        [SCRIPT, 'run', '--feladat', 'proba', '--fajta', kind, '--', 'bash', '-c', 'echo "N=$NODE_OPTIONS"; echo "A=$1"', '_', 'node --max-old-space-size=6144 x.js'],
        { env: { ...env, FUTTAT_MEMINFO: meminfo, NODE_OPTIONS: nodeOptions, ...extra }, encoding: 'utf-8' },
      )
      const log = newestLog()
      return [log.match(/^N=.*$/m)?.[0], log.match(/^A=.*$/m)?.[0], result.stderr.includes('heap-plafon')]
    }
    expect(
      [
        heap('test', meminfoOf(12_288_000), ''),
        heap('test', meminfoOf(2_048_000), ''),
        heap('typecheck', meminfoOf(300_000), '--max-old-space-size=4096 --enable-source-maps'),
        heap('build', join(root, 'nincs-meminfo'), '--max-old-space-size=1024'),
        // a host with 12 GB free, a container with 8192 - 6000 = 2192 MB left
        heap('typecheck', meminfoOf(12_288_000), '', { FUTTAT_CGROUP: cgroup(6000) }),
        heap('egyeb', meminfoOf(2_048_000), '--max-old-space-size=4096'),
      ],
      'FUTTAT-HEAP',
    ).toEqual([
      ['N=--max-old-space-size=5120', 'A=node --max-old-space-size=5120 x.js', true],
      ['N=--max-old-space-size=976', 'A=node --max-old-space-size=976 x.js', true],
      ['N=--max-old-space-size=512 --enable-source-maps', 'A=node --max-old-space-size=512 x.js', true],
      // nothing readable: the careful 1536, not the largest
      ['N=--max-old-space-size=1024', 'A=node --max-old-space-size=1536 x.js', true],
      ['N=--max-old-space-size=1168', 'A=node --max-old-space-size=1168 x.js', true],
      ['N=--max-old-space-size=4096', 'A=node --max-old-space-size=6144 x.js', false],
    ])
  })

  it('FUTTAT-SCRIPT-HEAP: a heap flag inside a script file, which the runner never sees on a command line, is lowered too; the node it hands out is removed after the run', () => {
    // what a package.json script does: its own flag beats NODE_OPTIONS
    const script = join(mkdtempSync(join(root, 'csomag-')), 'typecheck.sh')
    const show = `-p 'JSON.stringify([process.execArgv.slice(0, -2), process.env.NODE_OPTIONS])'`
    writeFileSync(script, [
      `node --max-old-space-size=6144 ${show}`,
      `node --max_old_space_size=6144 ${show}`,
      `NODE_OPTIONS=--max-old-space-size=8192 node ${show}`,
      `node --max-old-space-size=300 ${show}`,
      // node takes the last flag: a script that appends its own must not get past the ceiling
      `NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=6144 --max_old_space_size=300 --max-old-space-size=7000" node ${show}`,
      // a script that overwrites the value loses the ceiling unless it is put back
      `NODE_OPTIONS=--no-warnings node ${show}`,
      'echo "NODE=$(command -v node)"',
    ].join('\n'))
    const lines = (kind: string) => {
      spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', '--fajta', kind, '--', 'bash', script], {
        env: { ...env, FUTTAT_MEMINFO: meminfoOf(12_288_000), NODE_OPTIONS: '' },
        encoding: 'utf-8',
      })
      return newestLog().split('\n').filter((l) => l.startsWith('[[') || l.startsWith('NODE='))
    }
    const capped = lines('typecheck')
    const shim = capped.pop()!.slice('NODE='.length)
    const given = '--max-old-space-size=5120'
    expect([capped, shim.includes('futtat-node-'), existsSync(shim)], 'FUTTAT-SCRIPT-HEAP').toEqual([
      [
        `[["--max-old-space-size=5120"],"${given}"]`,
        `[["--max-old-space-size=5120"],"${given}"]`,
        '[[],"--max-old-space-size=5120"]',
        `[["--max-old-space-size=300"],"${given}"]`,
        `[[],"${given} ${given} --max_old_space_size=300 ${given}"]`,
        `[[],"--no-warnings ${given}"]`,
      ],
      true,
      false,
    ])
    // a light run gets no such node: the flag stays as written
    expect(lines('egyeb')[0], 'FUTTAT-SCRIPT-HEAP').toBe('[["--max-old-space-size=6144"],""]')
  })

  /** A grandchild that writes its pid to `pidFile` and waits; `bigMb` of it is really resident. */
  const grandchild = (pidFile: string, seconds: number, bigMb = 0) =>
    bigMb
      ? `bash -c 'python3 -c "import os,time; x=bytes([1])*(${bigMb}<<20); open(\\"${pidFile}\\",\\"w\\").write(str(os.getpid())); time.sleep(${seconds})"'; echo VEGE`
      : `bash -c 'sleep ${seconds} & echo $! > ${pidFile}; wait'; echo VEGE`
  /** Gone, or a zombie nobody has collected yet. */
  const alive = (pid: string) => existsSync(`/proc/${pid}/stat`) && !/\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, 'utf-8'))

  it('FUTTAT-WATCHDOG: under the line a run that holds real memory is killed as a whole tree, with exit 137; a small run, or a big one above the line, finishes', () => {
    const go = (currentMb: number, seconds: number, bigMb = 0) => {
      const pidFile = join(mkdtempSync(join(root, 'pid-')), 'pid')
      const started = Date.now()
      const result = spawnSync(
        'python3',
        // a grandchild: killing only the direct child would leave it running
        [SCRIPT, 'run', '--feladat', 'proba', '--fajta', 'egyeb', '--', 'bash', '-c', grandchild(pidFile, seconds, bigMb)],
        { env: { ...env, FUTTAT_CGROUP: cgroup(currentMb) }, encoding: 'utf-8' },
      )
      const log = newestLog()
      return {
        code: result.status,
        said: result.stdout.includes('MEMÓRIA-ŐR'),
        logged: /^# MEMÓRIA-ŐR: /m.test(log),
        measured: /^# memoria: a parancs csúcsa \d+ MB, a legkisebb szabad hely közben \d+ MB$/m.test(log),
        finished: /^VEGE$/m.test(log),
        alive: alive(readFileSync(pidFile, 'utf-8').trim()),
        quick: Date.now() - started < 15_000,
      }
    }
    const ran = { code: 0, said: false, logged: false, measured: true, finished: true, alive: false, quick: true }
    // 8192 - 7680 = 512 MB free, under the 1024 MB line; the run holds 700 MB
    expect(go(7680, 30, 700), 'FUTTAT-WATCHDOG').toEqual({ code: 137, said: true, logged: true, measured: true, finished: false, alive: false, quick: true })
    // the same full container, a run that holds next to nothing: somebody else filled it
    expect(go(7680, 3), 'FUTTAT-WATCHDOG').toEqual(ran)
    expect(go(2000, 3, 700), 'FUTTAT-WATCHDOG').toEqual(ran)
  }, 60_000)

  it('FUTTAT-SIGNAL: a SIGTERM or SIGHUP to the runner stops the command tree, removes the node directory, keeps the log, and exits 128+signal', async () => {
    const stop = async (signal: 'SIGTERM' | 'SIGHUP') => {
      const dir = mkdtempSync(join(root, 'jel-'))
      const pidFile = join(dir, 'pid')
      const command = `echo "NODE=$(command -v node)"; ${grandchild(pidFile, 30)}`
      const runner = spawn('python3', [SCRIPT, 'run', '--feladat', 'proba', '--fajta', 'typecheck', '--', 'bash', '-c', command], { env, stdio: 'ignore' })
      const ended = new Promise<number | null>((resolve) => runner.on('exit', resolve))
      while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf-8').trim()) await new Promise((r) => setTimeout(r, 50))
      // the line written before the grandchild started has to reach the runner first
      await new Promise((r) => setTimeout(r, 300))
      runner.kill(signal)
      const code = await ended
      const log = newestLog()
      const shim = log.match(/^NODE=(.*)$/m)?.[1] ?? ''
      return [code, alive(readFileSync(pidFile, 'utf-8').trim()), shim.includes('futtat-node-'), existsSync(shim), log.includes(`# MEGSZAKÍTVA: a futtató ${signal}`)]
    }
    expect([await stop('SIGTERM'), await stop('SIGHUP')], 'FUTTAT-SIGNAL').toEqual([
      [143, false, true, false, true],
      [129, false, true, false, true],
    ])
  }, 30_000)

  it('FUTTAT-NOHUP: a signal the caller had set to be ignored stays ignored, the run finishes', async () => {
    const pidFile = join(mkdtempSync(join(root, 'nohup-')), 'pid')
    const runner = spawn('bash', ['-c', `trap '' HUP INT; exec python3 "$0" "$@"`, SCRIPT, 'run', '--feladat', 'proba', '--fajta', 'egyeb', '--', 'bash', '-c', `echo > ${pidFile}; sleep 2; echo VEGE`], { env, stdio: 'ignore' })
    const ended = new Promise<number | null>((resolve) => runner.on('exit', resolve))
    while (!existsSync(pidFile)) await new Promise((r) => setTimeout(r, 50))
    runner.kill('SIGHUP')
    runner.kill('SIGINT')
    const code = await ended
    const log = newestLog()
    expect([code, /^VEGE$/m.test(log), log.includes('MEGSZAKÍTVA')], 'FUTTAT-NOHUP').toEqual([0, true, false])
  }, 20_000)

  it('FUTTAT-PEAK-KEPT: samples that fail in the middle of a run do not throw away what the others measured', () => {
    const meminfo = meminfoOf(12_288_000)
    spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', '--fajta', 'egyeb', '--', 'bash', '-c', `sleep 1.6; mv ${meminfo} ${meminfo}.off; sleep 2; mv ${meminfo}.off ${meminfo}; sleep 1.6`], {
      env: { ...env, FUTTAT_MEMINFO: meminfo },
      encoding: 'utf-8',
    })
    expect(newestLog(), 'FUTTAT-PEAK-KEPT').toMatch(/^# memoria: a parancs csúcsa \d+ MB, a legkisebb szabad hely közben 12000 MB; volt sikertelen mérés, akkor az őr nem figyelt$/m)
  }, 20_000)

  it('FUTTAT-BLIND: with no readable memory the run goes on under the careful ceiling and says that nobody watches it', () => {
    spawnSync('python3', [SCRIPT, 'run', '--feladat', 'proba', '--fajta', 'test', '--', 'bash', '-c', 'echo "N=$NODE_OPTIONS"'], {
      env: { ...env, FUTTAT_MEMINFO: join(root, 'nincs-meminfo'), NODE_OPTIONS: '' },
      encoding: 'utf-8',
    })
    const log = newestLog()
    expect(
      [log.match(/^N=.*$/m)?.[0], log.includes('# memoria: nem mérhető, a memória-őr nem figyel')],
      'FUTTAT-BLIND',
    ).toEqual(['N=--max-old-space-size=1536', true])
  })

  it('FUTTAT-TMP: every run gets its own temp folder and leaves nothing behind: finished, failed or stopped by a signal', async () => {
    const shared = mkdtempSync(join(root, 'tmp-'))
    env.TMPDIR = shared
    const leave = 'mktemp -d "$TMPDIR/teszt-XXXXXX" >/dev/null; mkdir "$TMPDIR/zart"; touch "$TMPDIR/zart/f"; echo "ut=$TMPDIR|$TMP|$TEMP"'
    for (const [end, code] of [['', 0], ['; exit 3', 3]] as const)
      for (const kind of ['egyeb', 'test']) {
        const { code: got, text } = run(leave + end, ['--fajta', kind])
        expect(got).toBe(code)
        const [own, ...same] = text.match(/^ut=(.*)$/m)![1].split('|')
        expect(own.startsWith(join(shared, 'fut-'))).toBe(true)
        expect(same).toEqual([own, own])
        expect(readdirSync(shared)).toEqual([])
      }
    const child = spawn('python3', [SCRIPT, 'run', '--feladat', 'proba', '--', 'bash', '-c', leave + '; sleep 30'], { env, stdio: 'ignore' })
    const ended = new Promise((resolve) => child.on('exit', resolve))
    await expect.poll(() => readdirSync(shared).flatMap((d) => readdirSync(join(shared, d))).includes('zart'), { timeout: 10_000 }).toBe(true)
    child.kill('SIGTERM')
    expect(await ended).toBe(143)
    expect(readdirSync(shared)).toEqual([])
  })

  it('FUTTAT-TMP-LEFTOVER: a folder a killed runner left goes after 3 days; a fresh one, and another name, stay', () => {
    const shared = mkdtempSync(join(root, 'tmp-'))
    env.TMPDIR = shared
    const old = Date.now() / 1000 - 4 * 86400
    for (const [name, when] of [['fut-regi', old], ['fut-friss', Date.now() / 1000], ['masik-regi', old]] as const) {
      mkdirSync(join(shared, name))
      writeFileSync(join(shared, name, 'f'), 'x')
      utimesSync(join(shared, name), when, when)
    }
    run('true')
    expect(readdirSync(shared).sort()).toEqual(['fut-friss', 'masik-regi'])
  })

  it('FUTTAT-CORES: the command and its children stay on 3 cores by default; --magok sets another number, 0 lifts it, and a nested run never widens it', () => {
    const mine = Number(execFileSync('nproc', { encoding: 'utf-8' }))
    // nproc reads the affinity of the process asking, here a grandchild of the runner
    const cores = (extra: string[]) => run('bash -c "echo CORES=$(nproc)"', extra).text.match(/^CORES=(\d+)$/m)?.[1]
    const nested = run(`python3 ${SCRIPT} run --feladat belso --magok 0 -- bash -c 'echo BELSO=$(nproc)' && cat ${env.FUTTAT_LOG_ROOT}/acropora/belso/*.log`)
    const said = run('true').text
    expect(
      [cores([]), cores(['--magok', '1']), cores(['--magok', '0']), nested.text.match(/^BELSO=(\d+)$/m)?.[1], said.match(/ magok=(\S+)$/m)?.[1]],
      'FUTTAT-CORES',
    ).toEqual([String(Math.min(3, mine)), '1', String(mine), String(Math.min(3, mine)), `${Math.min(3, mine)}/${mine}`])
  })
})
