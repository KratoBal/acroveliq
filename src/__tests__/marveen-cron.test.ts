// scripts/crontab/marveen.cron, the crontab lines that must survive a container recreate. WHAT TURNS THIS RED: the
// idle and fleet-lock watchdog (tetlen-or.sh) missing from it again (acrobot 43759: lost since the 2026-10-13 recreate,
// because it lived only in the live crontab), or pointing at a script that is not in the repo.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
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
})
