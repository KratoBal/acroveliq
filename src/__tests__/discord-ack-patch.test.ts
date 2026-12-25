import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The Discord plugin's own "Megkaptam, dolgozom rajta!" (scripts/discord-ack-patch.py) and its place in the session's start.
 * RED WHEN: an older version's file is patched while a newer one runs (0.0.4 against 0.0.6, 2026-12-25); 0.0.10 is taken for
 * older than 0.0.9; the start does not run the patch, or runs it after the session; a failed patch is silent, or stops the start.
 */
const ROOT = join(__dirname, '../..')
const SERVER = `const x = 1
client.on('messageCreate', msg => {
  if (msg.author.bot) return
  handle(msg)
})
  mcp.notification({
    method: 'notifications/claude/channel',
    params: {
      content,
    },
  })
`
let dir: string
const plugin = (version: string, text = SERVER) => {
  mkdirSync(join(dir, 'plugins', version), { recursive: true })
  writeFileSync(join(dir, 'plugins', version, 'server.ts'), text)
}
const patched = (version: string) => readFileSync(join(dir, 'plugins', version, 'server.ts'), 'utf-8').includes('DISCORD_ACK_PATCH')
const env = () => ({ ...process.env, DISCORD_PLUGIN_DIR: join(dir, 'plugins'), CHANNEL_PLUGINS_EXTRA: '', MAIN_AGENT_ID: 'teszt' })
const patch = (...args: string[]) => spawnSync('python3', [join(ROOT, 'scripts/discord-ack-patch.py'), ...args], { env: env(), encoding: 'utf-8' })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ack-'))
  mkdirSync(join(dir, 'scripts'))
  for (const f of ['channels.sh', 'discord-ack-patch.py']) copyFileSync(join(ROOT, 'scripts', f), join(dir, 'scripts', f))
  // the alert's sender, standing in: what it was given stays in a file
  writeFileSync(
    join(dir, 'scripts/guard-alert.mjs'),
    `import { readFileSync, writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(join(dir, 'riasztas'))}, readFileSync(0))\nconsole.log('OK id=1')\n`,
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('discord-ack-patch.py without a path', () => {
  it('patches the highest version only, by number, and once', () => {
    for (const v of ['0.0.4', '0.0.9', '0.0.10', 'unknown']) plugin(v)
    expect(patch('--check').status, 'ACK-CHECK-MISSING').toBe(1)
    expect(patched('0.0.10'), 'ACK-CHECK-READS-ONLY').toBe(false)
    expect(patch().status).toBe(0)
    expect(['0.0.4', '0.0.9', '0.0.10', 'unknown'].map(patched), 'ACK-NEWEST').toEqual([false, false, true, false])
    const once = readFileSync(join(dir, 'plugins/0.0.10/server.ts'), 'utf-8')
    expect([patch('--check').status, patch().status]).toEqual([0, 0])
    expect(readFileSync(join(dir, 'plugins/0.0.10/server.ts'), 'utf-8'), 'ACK-ONCE').toBe(once)
    expect(existsSync(join(dir, 'plugins/0.0.10/server.ts.new'))).toBe(false)
  })
  it('a folder without the server file is no version; nothing installed is its own answer', () => {
    plugin('0.0.6')
    mkdirSync(join(dir, 'plugins/0.0.7'))
    expect(patch().stdout, 'ACK-NO-FILE').toContain('0.0.6/server.ts')
    rmSync(join(dir, 'plugins'), { recursive: true })
    expect(patch().status, 'ACK-NONE').toBe(3)
  })
})

describe('the session start', () => {
  const start = (provider: string, extra = '') =>
    spawnSync('bash', [join(dir, 'scripts/channels.sh'), '--discord-ack', provider], { env: { ...env(), CHANNEL_PLUGINS_EXTRA: extra }, encoding: 'utf-8' })
  const alert = () => (existsSync(join(dir, 'riasztas')) ? readFileSync(join(dir, 'riasztas'), 'utf-8') : '')

  it('patches the plugin when Discord is listened to, as the first or as an extra channel, and only then', () => {
    plugin('0.0.6')
    expect(start('telegram').status).toBe(0)
    expect(patched('0.0.6'), 'ACK-START-OTHER').toBe(false)
    start('telegram', 'x@y discord@claude-plugins-official')
    expect(patched('0.0.6'), 'ACK-START-EXTRA').toBe(true)
    plugin('0.0.7')
    start('discord')
    expect(patched('0.0.7'), 'ACK-START-PRIMARY').toBe(true)
    expect(alert(), 'ACK-START-QUIET').toBe('')
  })
  it('a plugin whose text changed: the start goes on, and it is said in the log and to the main agent', () => {
    plugin('0.0.8', 'something else\n')
    expect(start('discord').status, 'ACK-START-GOES-ON').toBe(0)
    expect(alert(), 'ACK-START-ALERT').toMatch(/Megkaptam.*kodja 2:/)
    expect(readFileSync(join(dir, 'store/channels-failures.log'), 'utf-8'), 'ACK-START-LOG').toContain('auto-ack patch rc=2')
  })
  it('a restart loop says it once a day for one cause; another cause, another day, or an alert that did not go out, says it', () => {
    const said = join(dir, 'store/.discord-ack-alert')
    const again = () => {
      rmSync(join(dir, 'riasztas'), { force: true })
      expect(start('discord').status).toBe(0)
      return alert() !== ''
    }
    plugin('0.0.8', 'something else\n')
    const sender = readFileSync(join(dir, 'scripts/guard-alert.mjs'), 'utf-8')
    writeFileSync(join(dir, 'scripts/guard-alert.mjs'), sender.replace('OK id=1', 'FAIL'))
    again()
    writeFileSync(join(dir, 'scripts/guard-alert.mjs'), sender)
    expect([again(), again()], 'ACK-START-ONCE').toEqual([true, false])
    expect(readFileSync(join(dir, 'store/channels-failures.log'), 'utf-8').split('auto-ack patch rc=2').length - 1, 'ACK-START-LOGS-ALL').toBe(3)
    // the same note, written on another day
    writeFileSync(said, readFileSync(said, 'utf-8').replace(/\d{4}-\d\d-\d\d/, '2026-01-01'))
    expect(again(), 'ACK-START-NEXT-DAY').toBe(true)
    rmSync(join(dir, 'plugins'), { recursive: true })
    expect(again(), 'ACK-START-OTHER-CAUSE').toBe(true)
  })
  it('runs before the session is launched', () => {
    const lines = readFileSync(join(ROOT, 'scripts/channels.sh'), 'utf-8').split('\n')
    const call = lines.flatMap((l, i) => (l === 'patch_discord_ack' ? [i] : []))
    const launch = lines.findIndex((l) => l.startsWith('$TMUX new-session -d -s "$SESSION"'))
    expect([call.length, call[0] < launch, launch > 0], 'ACK-START-ORDER').toEqual([1, true, true])
  })
})
