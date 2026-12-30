// scripts/morning-briefing.sh, the cron trigger of the morning briefing. WHAT TURNS THIS RED: a second claude session started beside the
// scheduler's own briefing task (it takes the Telegram connection and asks the owner in the main agent's name, 2026-12-30); a damaged task
// file, which the scheduler runs with its defaults, read as "nobody sends it"; or the briefing lost where the task is off or absent.
// The real claude is never started: a stand-in is first on the script's PATH, and the script runs from a copy in a temporary install.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('morning-briefing.sh', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'napindito-'))
    for (const d of ['install/scripts', 'install/store', 'home/.local/bin']) mkdirSync(join(dir, d), { recursive: true })
    copyFileSync(join(process.cwd(), 'scripts', 'morning-briefing.sh'), join(dir, 'install/scripts/morning-briefing.sh'))
    writeFileSync(join(dir, 'home/.local/bin/claude'), `#!/bin/bash\necho elindult >>"${dir}/claude-hivasok"\n`, { mode: 0o755 })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const run = (config: string | null, env: Record<string, string> = {}) => {
    const task = join(dir, 'home/.claude/scheduled-tasks/reggeli-napindito')
    if (config !== null) {
      mkdirSync(task, { recursive: true })
      writeFileSync(join(task, 'task-config.json'), config)
    }
    const r = spawnSync('bash', [join(dir, 'install/scripts/morning-briefing.sh')], { encoding: 'utf8', env: { HOME: join(dir, 'home'), PATH: '/usr/bin:/bin', ...env } })
    const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf-8') : '')
    return { code: r.status, started: read('claude-hivasok').split('\n').length - 1, sent: existsSync(join(dir, 'install/store/.morning-last-sent')), log: read('install/store/morning.log'), err: r.stderr }
  }

  it.each([
    ['on', '{"schedule":"30 7 * * *","enabled":true}', 'be'],
    ['without the key, which the scheduler reads as on', '{"schedule":"30 7 * * *"}', 'be'],
    ['damaged, which the scheduler runs with its defaults', '{"schedule":', 'serult'],
  ])('the own task is %s: no claude, one log line, exit 0, and the day is not marked as sent', (_name, config, why) => {
    const r = run(config)
    expect({ code: r.code, started: r.started, sent: r.sent, err: r.err }).toEqual({ code: 0, started: 0, sent: false, err: '' })
    expect(r.log.trim().split('\n')).toHaveLength(1)
    expect(r.log).toContain(`SKIP: a saját ütemezés küldi (${why}: `)
  })

  it.each([
    ['off', '{"enabled":false}'],
    ['not there', null],
  ])('the own task is %s: this script sends, as before', (_name, config) => {
    const r = run(config)
    expect({ code: r.code, started: r.started, sent: r.sent }).toEqual({ code: 0, started: 1, sent: true })
    expect(r.log).toMatch(/=== Kész /)
  })

  it('MORNING_FORCE=1 is a deliberate re-send: it passes beside the own task', () => {
    expect(run('{"enabled":true}', { MORNING_FORCE: '1' }).started).toBe(1)
  })
})
