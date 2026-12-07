// scripts/visszaallitasi-proba.sh: the measured restore time per kind on the LAST line (Security Baseline B37, task b37-rto-meres,
// acrobot 67377). mentes-cron.sh logs only that line, so the RTO's base (the restore into an empty database, the dump at hand) is
// measured every week where the result is read. A fake tree (PROBA_ROOT), and sftp and ssh stand-ins on the PATH: nothing leaves.
// WHAT TURNS THIS RED: the last line losing its known start ("KESZ. minden lefedett mentes visszatoltheto (...)", "FAIL. <n> hiba");
// a kind's time, download time or size missing from it; a kind that failed to restore reported with a time instead of "nem merheto";
// a time on the host kinds (their result has none, and the host script may not change in this tree alone: the line says "ido NEM MERT");
// a missing or zero time or size shown as a quiet empty or a plain 0 instead of "NEM MERT" / "NULLA" (D12, acrobot 67950); PROBA_ROOT honoured
// without the PROBA_TESZT=1 switch (barracuda, review of #452: a proving script must not quietly measure another tree); a
// negative time (the wall clock stepped back under a CI run, #454: "ai -0.3s"; the probe now reads /proc/uptime).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'

const SCRIPT = join(process.cwd(), 'scripts', 'visszaallitasi-proba.sh')
let dir = ''
let root = ''
let bin = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'proba-ido-'))
  root = join(dir, 'root')
  bin = join(dir, 'bin')
  mkdirSync(join(root, 'scripts', 'host'), { recursive: true })
  mkdirSync(join(root, 'store'), { recursive: true })
  mkdirSync(bin)
  const nas = join(dir, 'nas')
  mkdirSync(join(nas, 'Acropora_Backup', 'acrobot-fleet'), { recursive: true })
  mkdirSync(join(nas, 'Acropora_Backup', 'acropora-ai'), { recursive: true })
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_03-40-01`
  writeFileSync(join(nas, 'Acropora_Backup', 'acrobot-fleet', `acrobot-fleet-${stamp}.db.gz`), gzipSync(Buffer.from('sqlite stand-in')))
  writeFileSync(join(nas, 'Acropora_Backup', 'acropora-ai', `acropora-ai-${stamp}.dump`), 'pg dump stand-in')
  mkdirSync(join(nas, 'Acropora_Backup', 'acropora-restore-probe'), { recursive: true })
  writeFileSync(join(nas, 'Acropora_Backup', 'acropora-restore-probe', `result-${stamp}.json`), '{}')
  // sftp: "ls -1 <dir>" lists, "get <src> <dst>" copies; everything from stdin, like the script sends it
  writeFileSync(join(bin, 'sftp'), `#!/bin/bash
read -r cmd a b
case "$cmd" in
  ls) if [ "$a" = "-1" ]; then ls -1 "${nas}/$b"; else echo "drwxr-xr-x    1 1032     100          0 Dec  6 04:42 Acropora_Backup/acropora-restore-probe"; fi ;;
  get) if [ "\${PROBA_TEST_ZERO:-}" = 1 ]; then : > "$b"; else cp "${nas}/$a" "$b"; fi ;;
esac
`)
  // ssh: restore-probe (or a failure when PROBA_TEST_AI_FAIL=1) and psql-ro
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash
for last; do :; done
case "$*" in
  *restore-probe*) cat >/dev/null; [ "\${PROBA_TEST_AI_FAIL:-}" = 1 ] && { echo "boom" >&2; exit 1; }; sleep 0.2; echo "conversations=3 messages=5 answer_ratings=1 newest=1" ;;
  *psql-ro*) cat >/dev/null; echo "conversations=3 messages=5 answer_ratings=1" ;;
esac
`)
  for (const b of ['sftp', 'ssh']) chmodSync(join(bin, b), 0o755)
  // the two checkers pass: their own logic has its own tests
  writeFileSync(join(root, 'scripts', 'host', 'acropora-restore-probe.sh'), '# stand-in\n')
  for (const f of ['visszaallitasi-proba-flotta.py', 'visszaallitasi-proba-ai.py']) writeFileSync(join(root, 'scripts', f), 'import sys\nprint("   OK")\n')
  // the host result checker stand-in: with PROBA_TEST_MERET=<bytes> it prints the size line the real one prints; PROBA_TEST_MERET=0 prints a zero
  writeFileSync(join(root, 'scripts', 'visszaallitasi-proba-eredmeny.py'), 'import os, sys\nprint("   OK")\nm = os.environ.get("PROBA_TEST_MERET")\nif m is not None:\n    print("MERET %s %s" % (sys.argv[2], m))\n')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (what: string, extra: Record<string, string> = {}) =>
  new Promise<{ code: number; last: string; out: string }>((resolve) =>
    execFile('bash', [SCRIPT, what], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, PROBA_ROOT: root, PROBA_TESZT: '1', ...extra }, timeout: 60_000 }, (err, stdout) => {
      const lines = stdout.trim().split('\n')
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, last: lines[lines.length - 1] ?? '', out: stdout })
    }),
  )

describe('visszaallitasi-proba.sh: the restore time on the last line', () => {
  it('fleet and ai: the known start, then each kind with its restore time, its download time and its size', async () => {
    const r = await run('fleet')
    expect(r.code).toBe(0)
    expect(r.last).toMatch(/^KESZ\. minden lefedett mentes visszatoltheto \(fleet\) \| visszatoltes: fleet (?:\d+\.\ds|<0\.1s) \(letoltes \d+\.\ds, \d+ bajt\)$/)
    const a = await run('ai')
    expect(a.code).toBe(0)
    expect(a.last).toMatch(/^KESZ\. minden lefedett mentes visszatoltheto \(ai\) \| visszatoltes: ai (\d+\.\d)s \(letoltes \d+\.\ds, 16 bajt\)$/)
    // the stand-in restore sleeps 0.2 s: the time is measured, not a constant
    expect(Number(/ai (-?\d+\.\d)s/.exec(a.last)?.[1])).toBeGreaterThanOrEqual(0.2)
    expect(a.out).toMatch(/ido: letoltes \d+\.\ds, visszatoltes \d+\.\ds, 16 bajt/)
  })

  it('the host kinds carry no time: each says "ido NEM MERT" with the reason, and "meret NEM MERT" when the result gave no size', async () => {
    const r = await run('host')
    expect(r.code).toBe(0)
    const nem = 'ido NEM MERT (a hosti eredmeny nem ad idot), meret NEM MERT'
    expect(r.last).toBe(`KESZ. minden lefedett mentes visszatoltheto (host) | visszatoltes: os ${nem}, commerce ${nem}, docstore ${nem}`)
  })

  it('the host kinds show the dump size the result carries (the checker prints it), and the MERET line itself stays out of the log', async () => {
    const r = await run('host', { PROBA_TEST_MERET: '1234567' })
    expect(r.code).toBe(0)
    const m = 'ido NEM MERT (a hosti eredmeny nem ad idot), 1234567 bajt'
    expect(r.last).toBe(`KESZ. minden lefedett mentes visszatoltheto (host) | visszatoltes: os ${m}, commerce ${m}, docstore ${m}`)
    expect(r.out).not.toMatch(/^MERET /m)
  })

  it('a zero size of a host kind reads NULLA, not a plain 0', async () => {
    const r = await run('os', { PROBA_TEST_MERET: '0' })
    expect(r.last).toBe('KESZ. minden lefedett mentes visszatoltheto (os) | visszatoltes: os ido NEM MERT (a hosti eredmeny nem ad idot), 0 bajt NULLA')
  })

  it('a zero-byte dump on the NAS shows NULLA on the line for ai (a quiet 0 was the old shape)', async () => {
    const r = await run('ai', { PROBA_TEST_ZERO: '1' })
    expect(r.last).toMatch(/visszatoltes: ai (?:\d+\.\ds|<0\.1s) \(letoltes \d+\.\ds, 0 bajt NULLA\)$/)
  })

  it('PROBA_ROOT without PROBA_TESZT=1: the probe stops with exit 2 and says so, nothing is measured', async () => {
    for (const sw of [undefined, '0', 'igen']) {
      const env: Record<string, string> = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, PROBA_ROOT: root }
      if (sw !== undefined) env.PROBA_TESZT = sw
      const r = await new Promise<{ code: number; out: string }>((resolve) =>
        execFile('bash', [SCRIPT, 'fleet'], { env, timeout: 60_000 }, (err, stdout) =>
          resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout }),
        ),
      )
      expect(r.code, String(sw)).toBe(2)
      expect(r.out, String(sw)).toMatch(/^HIBA: PROBA_ROOT be van allitva PROBA_TESZT=1 nelkul/)
      expect(r.out, String(sw)).not.toMatch(/== flotta/)
    }
  })

  it('a failed restore keeps the FAIL start and says "nem merheto", no time', async () => {
    const r = await run('ai', { PROBA_TEST_AI_FAIL: '1' })
    expect(r.code).toBe(1)
    expect(r.last).toMatch(/^FAIL\. 1 hiba \| visszatoltes: ai nem merheto \(a visszatoltes hibaval tert vissza\)$/)
  })
})
