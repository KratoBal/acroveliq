// scripts/host/ejjeli-frissites.sh (the supervised night update), run for real in bash with a fake apt-get, fuser and
// systemctl in place of the host's. WHAT TURNS THIS RED:
//   - the script works without today's marker, or with another day's, a symlink, a foreign owner, a long file or a marker with
//     anything after the date;
//   - the marker is still there when the first apt call runs (one yes must be one night: it is consumed BEFORE any work);
//   - apt runs with other arguments than `update` and `-y -o Dpkg::Options::=--force-confold --with-new-pkgs upgrade`
//     (a full-upgrade, a remove, an autoremove);
//   - a busy dpkg/apt lock does not stop it, or a failed update/upgrade goes on;
//   - the host reboots without /var/run/reboot-required, or does not reboot with it;
//   - the log is missing a line, or is not world-readable (0644).
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'host', 'ejjeli-frissites.sh')
const root = mkdtempSync(join(tmpdir(), 'ejjeli-frissites-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const TODAY = '2026-12-12'
const ME = spawnSync('id', ['-un'], { encoding: 'utf-8' }).stdout.trim()

type Options = {
  /** the apt-get update exit code */
  updateRc?: number
  /** the apt-get upgrade exit code */
  upgradeRc?: number
  /** the indexes of the lock files that a process "holds" (the fake fuser answers 0 for them) */
  held?: number[]
  /** create /var/run/reboot-required */
  rebootRequired?: boolean
  /** the user the marker must belong to */
  owner?: string
  /** what `dpkg --audit` prints (empty: a clean database) and its exit code */
  auditOut?: string
  auditRc?: number
  /** how many lines apt-get prints before its summary (the diagnosis file keeps the last 200 of each command) */
  aptLines?: number
}

function world(options: Options = {}) {
  const dir = mkdtempSync(join(root, 'w-'))
  const dirs = join(dir, 'marker-dir')
  mkdirSync(dirs)
  const marker = join(dirs, 'jovahagyas')
  const log = join(dir, 'fleet-frissites.log')
  const calls = join(dir, 'calls.log')
  const reboot = join(dir, 'reboot-required')
  const locks = ['lock-frontend', 'lock', 'lists-lock', 'archives-lock'].map((n) => join(dir, n))
  for (const l of locks) writeFileSync(l, '')
  const stub = (name: string, body: string) => {
    const file = join(dir, name)
    writeFileSync(file, `#!/bin/bash\n${body}\n`)
    chmodSync(file, 0o755)
    return file
  }
  // the first apt call must see no marker: it records whether the marker file was there when it ran
  const apt = stub(
    'apt-get',
    `printf 'apt-get' >> "${calls}"; for a in "$@"; do printf ' [%s]' "$a" >> "${calls}"; done
if [ -e "${marker}" ]; then printf ' marker=elo' >> "${calls}"; else printf ' marker=nincs' >> "${calls}"; fi
echo >> "${calls}"
verb=update; case " $* " in *" upgrade "*) verb=upgrade ;; esac
for i in $(seq 1 ${options.aptLines ?? 1}); do echo "apt-sor-$verb-$i"; done
case "$1" in
  update) exit ${options.updateRc ?? 0} ;;
  *) echo "Reading package lists..."; echo "3 upgraded, 1 newly installed, 0 to remove and 0 not upgraded."; exit ${options.upgradeRc ?? 0} ;;
esac`,
  )
  const held = (options.held ?? []).map((i) => `"${locks[i]}"`).join(' ')
  const fuser = stub('fuser', `for h in ${held}; do [ "$h" = "$2" ] && exit 0; done; exit 1`)
  const systemctl = stub('systemctl', `echo "systemctl $*" >> "${calls}"`)
  const dpkg = stub('dpkg', `echo "dpkg $*" >> "${calls}"\n${options.auditOut ? `printf '%s\\n' "${options.auditOut}"` : ':'}\nexit ${options.auditRc ?? 0}`)
  const aptLogPrefix = join(dir, 'fleet-frissites-apt-')
  if (options.rebootRequired) writeFileSync(reboot, '')
  const env = join(dir, 'test.env')
  writeFileSync(
    env,
    [
      `MARKER_DIR=${dirs}`,
      `MARKER=${marker}`,
      `MARKER_OWNER=${options.owner ?? ME}`,
      `LOG=${log}`,
      `APT_GET=${apt}`,
      `FUSER=${fuser}`,
      `SYSTEMCTL=${systemctl}`,
      `DPKG=${dpkg}`,
      `APT_LOG_PREFIX=${aptLogPrefix}`,
      `REBOOT_FILE=${reboot}`,
      `LOCK_FILES="${locks.join(' ')}"`,
      `TODAY=${TODAY}`,
    ].join('\n') + '\n',
  )
  const run = () => {
    const r = spawnSync('bash', [SCRIPT, '--test-env', env], { env: { PATH: process.env.PATH }, encoding: 'utf-8' })
    return {
      code: r.status,
      out: r.stdout,
      calls: existsSync(calls) ? readFileSync(calls, 'utf-8').trim().split('\n').filter(Boolean) : [],
      log: existsSync(log) ? readFileSync(log, 'utf-8') : '',
    }
  }
  return { dir, marker, run, log, locks, aptLog: `${aptLogPrefix}${TODAY}.log` }
}

describe('ejjeli-frissites: no approval, no work', () => {
  it('NINCS: without a marker nothing runs', () => {
    const w = world()
    const r = w.run()
    expect([r.code, r.calls]).toEqual([0, []])
    expect(r.log).toContain('nincs jovahagyas')
  })

  it('NAP: another day than today (yesterday, tomorrow, garbage) is no approval, and the marker stays', () => {
    for (const content of ['2026-12-11\n', '2026-12-13\n', 'holnap\n', '2026-12-1\n', '']) {
      const w = world()
      writeFileSync(w.marker, content)
      const r = w.run()
      expect([r.code, r.calls, existsSync(w.marker)], JSON.stringify(content)).toEqual([0, [], true])
      expect(r.log).toContain('ervenytelen jovahagyas')
    }
  })

  it('ALAK: the date with anything after it, or a long file, is no approval', () => {
    for (const content of ['2026-12-12 \n', '2026-12-12\n\n', '2026-12-12\n\n\n', '2026-12-12\nreboot\n', `2026-12-12${' '.repeat(80)}`, ' 2026-12-12\n']) {
      const w = world()
      writeFileSync(w.marker, content)
      const r = w.run()
      expect([r.code, r.calls], JSON.stringify(content)).toEqual([0, []])
      expect(existsSync(w.marker), 'the marker is not consumed').toBe(true)
    }
  })

  it('SYMLINK: a symlink marker is refused, and its target is left alone', () => {
    const w = world()
    const target = join(w.dir, 'target.txt')
    writeFileSync(target, `${TODAY}\n`)
    symlinkSync(target, w.marker)
    const r = w.run()
    expect([r.code, r.calls]).toEqual([0, []])
    expect(r.log).toContain('szimbolikus link')
    expect(readFileSync(target, 'utf-8')).toBe(`${TODAY}\n`)
  })

  it('TULAJDONOS: a marker owned by someone else than the fleet user is refused', () => {
    const w = world({ owner: 'nobody-such-user' })
    writeFileSync(w.marker, `${TODAY}\n`)
    const r = w.run()
    expect([r.code, r.calls, existsSync(w.marker)]).toEqual([0, [], true])
    expect(r.log).toContain('a tulajdonos nem')
  })

  it('KONYVTAR: a directory named like the marker is not a file', () => {
    const w = world()
    mkdirSync(w.marker)
    const r = w.run()
    expect([r.code, r.calls]).toEqual([0, []])
  })
})

describe('ejjeli-frissites: with today\'s approval', () => {
  it('EGYSZER: the marker is consumed BEFORE the first apt call, the calls are exactly update and upgrade, and a second run does nothing', () => {
    const w = world()
    writeFileSync(w.marker, `${TODAY}\n`)
    const first = w.run()
    expect(first.code).toBe(0)
    expect(first.calls).toEqual([
      'dpkg --audit',
      'apt-get [update] marker=nincs',
      'apt-get [-y] [-o] [Dpkg::Options::=--force-confold] [--with-new-pkgs] [upgrade] marker=nincs',
    ])
    expect(existsSync(w.marker), 'the marker is gone').toBe(false)
    expect(readFileSync(`${w.marker}.felhasznalt-${TODAY}`, 'utf-8')).toBe(`${TODAY}\n`)
    expect(first.log).toContain('frissitett csomag: 3')
    const second = w.run()
    expect(second.calls.length, 'the same night does not run twice').toBe(first.calls.length)
  })

  it('MARKER-ALAK: the date without a line end is accepted too', () => {
    const w = world()
    writeFileSync(w.marker, TODAY)
    expect(w.run().calls.filter((c) => c.startsWith('apt-get')).length).toBe(2)
  })

  it('NINCS-REBOOT: without reboot-required the host does not reboot', () => {
    const w = world()
    writeFileSync(w.marker, `${TODAY}\n`)
    const r = w.run()
    expect(r.calls.some((c) => c.startsWith('systemctl'))).toBe(false)
    expect(r.log).toContain('ujrainditas: nem')
  })

  it('REBOOT: with reboot-required, after the upgrade, the host reboots once and the log says so first', () => {
    const w = world({ rebootRequired: true })
    writeFileSync(w.marker, `${TODAY}\n`)
    const r = w.run()
    expect(r.calls.filter((c) => c.startsWith('systemctl'))).toEqual(['systemctl reboot'])
    expect(r.calls.at(-1)).toBe('systemctl reboot')
    expect(r.log).toContain('ujrainditas: igen')
  })

  it('ZAR: a held dpkg/apt lock (any of the four) stops the work with no apt call, the marker stays consumed, and no reboot', () => {
    for (let i = 0; i < 4; i++) {
      const w = world({ held: [i], rebootRequired: true })
      writeFileSync(w.marker, `${TODAY}\n`)
      const r = w.run()
      expect([r.code, r.calls, existsSync(w.marker)], `lock ${i}`).toEqual([0, [], false])
      expect(r.log).toContain('zar foglalt')
    }
  })

  it('UPDATE-HIBA: a failed apt-get update stops before upgrade and reboot, even with reboot-required', () => {
    const w = world({ updateRc: 100, rebootRequired: true })
    writeFileSync(w.marker, `${TODAY}\n`)
    const r = w.run()
    expect(r.calls).toEqual(['dpkg --audit', 'apt-get [update] marker=nincs'])
    expect(r.log).toContain('apt-get update hiba: kilepesi kod 100')
  })

  it('UPGRADE-HIBA: a failed upgrade does not reboot, even with reboot-required, and the log says the exit code', () => {
    const w = world({ upgradeRc: 100, rebootRequired: true })
    writeFileSync(w.marker, `${TODAY}\n`)
    const r = w.run()
    expect(r.calls.some((c) => c.startsWith('systemctl'))).toBe(false)
    expect(r.log).toContain('apt-get upgrade hiba: kilepesi kod 100')
  })

  it('NAPLO: the log is world-readable and every run leaves a timestamped line', () => {
    const w = world()
    writeFileSync(w.marker, `${TODAY}\n`)
    w.run()
    expect(statSync(w.log).mode & 0o777).toBe(0o644)
    for (const line of readFileSync(w.log, 'utf-8').trim().split('\n'))
      expect(line).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4} \S/)
  })
})

describe('ejjeli-frissites: the package database and the diagnosis file', () => {
  it('AUDIT: a half-installed package (dpkg --audit prints something, or fails) stops before apt, with no reboot; the marker stays consumed', () => {
    for (const options of [
      { auditOut: 'The following packages are only half-installed: foo' },
      { auditRc: 1 },
    ] as Options[]) {
      const w = world({ ...options, rebootRequired: true })
      writeFileSync(w.marker, `${TODAY}\n`)
      const r = w.run()
      expect([r.code, r.calls, existsSync(w.marker)], JSON.stringify(options)).toEqual([0, ['dpkg --audit'], false])
      expect(r.log).toContain('a dpkg --audit nem tiszta')
      expect(r.log).toContain('ujrainditas: nem')
    }
  })

  it('AUDIT-TISZTA: a clean audit lets the update run', () => {
    const w = world()
    writeFileSync(w.marker, `${TODAY}\n`)
    expect(w.run().calls.filter((c) => c.startsWith('apt-get')).length).toBe(2)
  })

  it('APT-NAPLO: the last 200 lines of each apt command go to a 0600 file of the day, and not to the main log', () => {
    const w = world({ aptLines: 300 })
    writeFileSync(w.marker, `${TODAY}\n`)
    const r = w.run()
    const text = readFileSync(w.aptLog, 'utf-8')
    expect(statSync(w.aptLog).mode & 0o777).toBe(0o600)
    expect(text).toContain('== apt-get update')
    expect(text).toContain('== apt-get upgrade')
    const update = text.split('== apt-get upgrade')[0]!
    expect([update.includes('apt-sor-update-300'), update.includes('apt-sor-update-101'), update.includes('apt-sor-update-100')]).toEqual([true, true, false])
    // apt printed 300 lines and then 2 summary lines: the last 200 are 198 of the 300 plus the 2
    const upgrade = text.split('== apt-get upgrade')[1]!
    expect([upgrade.split('\n').filter((l) => l.startsWith('apt-sor-upgrade-')).length, upgrade.includes('apt-sor-upgrade-103'), upgrade.includes('apt-sor-upgrade-102')]).toEqual([198, true, false])
    expect(text).toContain('3 upgraded, 1 newly installed')
    expect(r.log, 'the main log is the fleet\'s: no apt output in it').not.toContain('apt-sor-')
  })

  it('APT-NAPLO-HIBA: a failed update still leaves its output in the diagnosis file', () => {
    const w = world({ updateRc: 100, aptLines: 3 })
    writeFileSync(w.marker, `${TODAY}\n`)
    w.run()
    const text = readFileSync(w.aptLog, 'utf-8')
    expect(text).toContain('apt-sor-update-3')
    expect(text).toContain('kilepesi kod 100')
    expect(text).not.toContain('== apt-get upgrade')
  })
})
