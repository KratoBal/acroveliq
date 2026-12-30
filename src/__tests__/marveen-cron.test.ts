// scripts/crontab/marveen.cron, the crontab lines that must survive a container recreate. WHAT TURNS THIS RED: the
// idle and fleet-lock watchdog (tetlen-or.sh) missing from it again (acrobot 43759: lost since the 2026-10-13 recreate,
// because it lived only in the live crontab), or pointing at a script that is not in the repo.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const CRON = join(process.cwd(), 'scripts', 'crontab', 'marveen.cron')

describe('marveen.cron', () => {
  it('MARVEEN-CRON-TETLEN-OR: the idle watchdog runs every ten minutes between 08 and 24, and its script exists', () => {
    const lines = readFileSync(CRON, 'utf-8').split('\n').filter((l) => l.includes('tetlen-or.sh'))
    const live = lines.filter((l) => !l.startsWith('#'))
    expect(
      { live, script: existsSync(join(process.cwd(), 'scripts', 'tetlen-or.sh')) },
      'MARVEEN-CRON-TETLEN-OR',
    ).toEqual({
      live: ['*/10 8-23 * * * /home/marveen/marveen/scripts/tetlen-or.sh 20 >>/home/marveen/marveen/store/tetlen-or.log 2>&1'],
      script: true,
    })
  })

  it('MARVEEN-CRON-MEMORIA-OR: the memory guard runs every minute, and its script exists', () => {
    const live = readFileSync(CRON, 'utf-8')
      .split('\n')
      .filter((l) => l.includes('memoria-or.py') && !l.startsWith('#'))
    expect(
      { live, script: existsSync(join(process.cwd(), 'scripts', 'memoria-or.py')) },
      'MARVEEN-CRON-MEMORIA-OR',
    ).toEqual({
      live: ['* * * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /usr/bin/python3 /home/marveen/marveen/scripts/memoria-or.py >>/home/marveen/marveen/store/memoria-or.log 2>&1'],
      script: true,
    })
  })

  // task fb-tukor-kep (acrobot 71572, 71678): byte for byte the live line, against the test OS (no address override), with the image
  // switch on since 2026-12-13 (the OS accepts imageUrl since acropora-os #3477, and copies only the #acroporafriss posts' images).
  it('MARVEEN-CRON-FB-TUKOR: the Facebook mirror applies every 15 minutes into its own log, image switch on, and its script exists', () => {
    const live = readFileSync(CRON, 'utf-8')
      .split('\n')
      .filter((l) => l.includes('fb-tukor.py') && !l.startsWith('#'))
    expect(
      { live, script: existsSync(join(process.cwd(), 'scripts', 'fb-tukor.py')) },
      'MARVEEN-CRON-FB-TUKOR',
    ).toEqual({
      live: ['*/15 * * * * FB_TUKOR_KEP=1 /usr/bin/python3 /home/marveen/marveen/scripts/fb-tukor.py apply >>/home/marveen/marveen/store/fb-tukor.log 2>&1'],
      script: true,
    })
  })

  it('MARVEEN-CRON-SUTYERAK-OR: Sutyerak gets one real question every morning, and its script exists', () => {
    const live = readFileSync(CRON, 'utf-8')
      .split('\n')
      .filter((l) => l.includes('sutyerak-or.py') && !l.startsWith('#'))
    expect(
      { live, script: existsSync(join(process.cwd(), 'scripts', 'sutyerak-or.py')) },
      'MARVEEN-CRON-SUTYERAK-OR',
    ).toEqual({
      live: ['40 7 * * * /usr/bin/python3 /home/marveen/marveen/scripts/sutyerak-or.py >>/home/marveen/marveen/store/sutyerak-or.log 2>&1'],
      script: true,
    })
  })

  // acrobot 86741: the fleet holds no key of the shop, so no line may ask for one
  it('MARVEEN-CRON-NINCS-BOLTI-KULCS: no line names the shop\'s admin key', () => {
    expect(readFileSync(CRON, 'utf-8')).not.toMatch(/MEDUSA_ADMIN|medusa-admin-key/)
  })

  // card d42be4a0: with its switch on or off (acrobot sets it on the opening day), and with the access only as a file path
  it('MARVEEN-CRON-RENDELES-OR: the order guard runs every 15 minutes into its own log, and both scripts exist', () => {
    const live = readFileSync(CRON, 'utf-8')
      .split('\n')
      .filter((l) => l.includes('rendeles-or.py') && !l.startsWith('#'))
      .map((l) => l.replace(/ (?:KIRAKAT_BASE=https:\/\/\S+|KIRAKAT_HOZZAFERES=\/home\/marveen\/marveen\/store\/\S+)/g, ''))
    expect(
      { live, scripts: ['rendeles-or.py', 'os-t10-elso-24-ora-ellenor.py'].map((name) => existsSync(join(process.cwd(), 'scripts', name))) },
      'MARVEEN-CRON-RENDELES-OR',
    ).toEqual({
      live: ['4-59/15 * * * * /usr/bin/python3 /home/marveen/marveen/scripts/rendeles-or.py >>/home/marveen/marveen/store/rendeles-or.log 2>&1'],
      scripts: [true, true],
    })
  })

  // task t-20261225-ondemand-cron: the film scripts exist only in that database, so both the copy and its reader must come back
  it('MARVEEN-CRON-ONDEMAND: the OnDemand backup runs every four hours, its reader every hour, and both scripts can run', () => {
    const live = readFileSync(CRON, 'utf-8')
      .split('\n')
      .filter((l) => /mentes-cron\.sh ondemand|ondemand-mentes-or\.sh/.test(l) && !l.startsWith('#'))
    const runs = ['mentes-cron.sh', 'ondemand-mentes-or.sh'].map((name) => {
      const script = join(process.cwd(), 'scripts', name)
      return existsSync(script) && (statSync(script).mode & 0o100) !== 0
    })
    expect({ live, runs }, 'MARVEEN-CRON-ONDEMAND').toEqual({
      live: [
        '10 */4 * * * /home/marveen/marveen/scripts/mentes-cron.sh ondemand',
        '25 * * * * /home/marveen/marveen/scripts/ondemand-mentes-or.sh >>/home/marveen/marveen/store/ondemand-mentes-or.log 2>&1',
      ],
      runs: [true, true],
    })
  })

  // both read the hour: the 05:00 line is the one that tells what still stands in the way of the 05:30 release
  it('MARVEEN-CRON-SZAMLA-KAPU: the billing gate looks every ten minutes from 02:00 to 04:50 and a last time at 05:00, and its script can run', () => {
    const live = readFileSync(CRON, 'utf-8')
      .split('\n')
      .filter((l) => l.includes('szamla-kapu-ejjel.sh') && !l.startsWith('#'))
    const script = join(process.cwd(), 'scripts', 'szamla-kapu-ejjel.sh')
    expect({ live, runs: existsSync(script) && (statSync(script).mode & 0o100) !== 0 }, 'MARVEEN-CRON-SZAMLA-KAPU').toEqual({
      live: ['*/10 2-4 * * *', '0 5 * * *'].map((t) => `${t} /home/marveen/marveen/scripts/szamla-kapu-ejjel.sh >>/home/marveen/marveen/store/szamla-kapu-ejjel.log 2>&1`),
      runs: true,
    })
  })
})
