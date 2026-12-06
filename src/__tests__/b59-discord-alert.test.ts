// The fleet-independent alert paths (Security Baseline B59, task b59-orok-crontab, acrobot 67182):
// scripts/lib/send-discord.sh, the Discord route of scripts/disk-space-guard.sh and scripts/channel-dead-alert.sh,
// against a local fake of the Discord REST API (nothing leaves the machine).
// WHAT TURNS THIS RED: a send counted as delivered without a message id in the answer (HTTP 200 with no id, a 4xx,
// a 5xx); the bot token missing from the Authorization header, or appearing in argv or in an error text; mentions
// not disabled; a cooldown stamp written after a failed send; the channel alert firing while the keepalive is fresh,
// while the dashboard answers, or on the first dashboard-down run; the channel alert respawning or touching tmux;
// the two crontab lines missing from marveen.cron or pointing at a script that is not in the repo.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = process.cwd()
const LIB = join(ROOT, 'scripts', 'lib', 'send-discord.sh')
const GUARD = join(ROOT, 'scripts', 'disk-space-guard.sh')
const ALERT = join(ROOT, 'scripts', 'channel-dead-alert.sh')
const TOKEN = 'Dz9.bot-token-for-the-test-0123456789'
const OK_CHANNEL = '1111'
const NO_ID_CHANNEL = '2222'
const REJECT_CHANNEL = '3333'
const ERROR_CHANNEL = '4444'

let server: Server
let base = ''
let dir = ''
let envFile = ''
let bin = ''
const seen: { method: string; path: string; auth: string | undefined; body: string }[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'b59-discord-'))
  envFile = join(dir, 'discord.env')
  writeFileSync(envFile, `DISCORD_BOT_TOKEN="${TOKEN}"\n`)
  // tmux that records any call: the channel alert must never use it
  bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'tmux'), `#!/bin/bash\necho "$@" >> "${join(dir, 'tmux-calls.log')}"\nexit 0\n`)
  chmodSync(join(bin, 'tmux'), 0o755)
  // curl that records its argv, then runs the real one: the token must never be on a command line
  writeFileSync(join(bin, 'curl'), `#!/bin/bash\necho "$@" >> "${join(dir, 'curl-argv.log')}"\nexec /usr/bin/curl "$@"\n`)
  chmodSync(join(bin, 'curl'), 0o755)
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization, body })
      const channel = (req.url ?? '').split('/')[2]
      if (channel === OK_CHANNEL) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"987654321","channel_id":"1111"}')
      if (channel === NO_ID_CHANNEL) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      // a rejection that quotes the credential back: it must be redacted
      if (channel === REJECT_CHANNEL) return void res.writeHead(401).end(`{"message":"401: Unauthorized ${req.headers.authorization}"}`)
      res.writeHead(500).end('{"message":"boom"}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const env = (extra: Record<string, string> = {}) => ({
  PATH: `${bin}:/usr/bin:/bin`,
  HOME: dir,
  DISCORD_ENV_FILE: envFile,
  DISCORD_API_BASE: base,
  ...extra,
})

// async on purpose: the fake API lives in this process, a sync spawn would block it
const sh = (args: string[], e: Record<string, string>) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((resolve) =>
    execFile('/bin/bash', args, { env: e, timeout: 60_000 }, (err, stdout, stderr) =>
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    ),
  )

// the lib through bash, with the token passed the way the scripts pass it
const send = async (channel: string, text: string) => {
  const r = await sh(['-c', `. "${LIB}"; send_discord_message "$(discord_bot_token)" "$1" "$2"`, 'x', channel, text], env())
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe('send-discord.sh', () => {
  it('delivery is the message id: printed, exit 0, token only in the Authorization header, mentions off', async () => {
    seen.length = 0
    const r = await send(OK_CHANNEL, 'próba @everyone')
    expect(r).toEqual({ code: 0, out: '987654321\n', err: '' })
    expect(seen).toHaveLength(1)
    expect(seen[0].method).toBe('POST')
    expect(seen[0].path).toBe(`/channels/${OK_CHANNEL}/messages`)
    expect(seen[0].auth).toBe(`Bot ${TOKEN}`)
    expect(JSON.parse(seen[0].body)).toEqual({ content: 'próba @everyone', allowed_mentions: { parse: [] } })
    const argv = readFileSync(join(dir, 'curl-argv.log'), 'utf-8')
    expect(argv).toContain(`/channels/${OK_CHANNEL}/messages`)
    expect(argv).not.toContain(TOKEN)
  })

  it('an HTTP 200 without a message id, a 401 and a 500 are failures, and the token never reaches the error', async () => {
    for (const ch of [NO_ID_CHANNEL, REJECT_CHANNEL, ERROR_CHANNEL]) {
      const r = await send(ch, 'x')
      expect(r.code, ch).toBe(1)
      expect(r.out, ch).toBe('')
      expect(r.err, ch).toMatch(/send_discord_message: /)
      expect(r.err, ch).not.toContain(TOKEN)
    }
    expect((await send(REJECT_CHANNEL, 'x')).err).toContain('<token>')
  })

  it('no answer at all, an empty token, a non-numeric channel are failures', async () => {
    const down = await sh(['-c', `. "${LIB}"; send_discord_message tok 1111 x`], env({ DISCORD_API_BASE: 'http://127.0.0.1:1' }))
    expect(down.status).toBe(1)
    expect(down.stderr).toMatch(/transport failure/)
    const empty = await sh(['-c', `. "${LIB}"; send_discord_message "" 1111 x`], env())
    expect(empty.status).toBe(1)
    const bad = await sh(['-c', `. "${LIB}"; send_discord_message tok '1111/../x' x`], env())
    expect(bad.status).toBe(1)
  })

  it('content longer than 2000 characters is cut to 2000 (Discord rejects the whole message otherwise)', async () => {
    seen.length = 0
    expect((await send(OK_CHANNEL, 'a'.repeat(2500))).code).toBe(0)
    expect(JSON.parse(seen[0].body).content).toHaveLength(2000)
  })
})

describe('disk-space-guard.sh, Discord route', () => {
  const runGuard = async (channel: string, state: string, extra: Record<string, string> = {}) => {
    const scratch = mkdtempSync('/tmp/b59-dsg-')
    try {
      return await sh(
        [GUARD],
        env({ DISK_GUARD_USAGE_OVERRIDE: '96', DISK_GUARD_SCRATCH_DIR: scratch, DISK_GUARD_STATE_DIR: state, ALERT_DISCORD_CHANNEL_ID: channel, ...extra }),
      )
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }

  it('at 96% it posts the Hungarian alert to the channel and stamps the cooldown only after the id', async () => {
    const state = mkdtempSync(join(dir, 'dsg-ok-'))
    seen.length = 0
    const r = await runGuard(OK_CHANNEL, state)
    expect(r.stdout).toMatch(/owner alerted via Discord bot REST \(message id 987654321\)/)
    expect(seen).toHaveLength(1)
    const content = JSON.parse(seen[0].body).content as string
    expect(content).toMatch(/^🔴 Lemez kritikus a flotta konténerében: a \/ 96 százalékon áll/)
    expect(content).not.toMatch(/—| -- /)
    expect(existsSync(join(state, '.disk-guard-alerted'))).toBe(true)
    // within the cooldown: no second post
    seen.length = 0
    await runGuard(OK_CHANNEL, state)
    expect(seen).toHaveLength(0)
  })

  it('a failed send (no id, 500) or a missing token writes no stamp, so the next run retries', async () => {
    for (const ch of [NO_ID_CHANNEL, ERROR_CHANNEL]) {
      const state = mkdtempSync(join(dir, 'dsg-fail-'))
      const r = await runGuard(ch, state)
      expect(r.stdout, ch).toMatch(/ALERT Discord send FAILED/)
      expect(r.stdout, ch).not.toContain(TOKEN)
      expect(existsSync(join(state, '.disk-guard-alerted')), ch).toBe(false)
    }
    const state = mkdtempSync(join(dir, 'dsg-notoken-'))
    const r = await runGuard(OK_CHANNEL, state, { DISCORD_ENV_FILE: join(dir, 'nincs.env') })
    expect(r.stdout).toMatch(/no DISCORD_BOT_TOKEN/)
    expect(existsSync(join(state, '.disk-guard-alerted'))).toBe(false)
  })

  it('without ALERT_DISCORD_CHANNEL_ID the Discord route is not used', async () => {
    const state = mkdtempSync(join(dir, 'dsg-nochan-'))
    seen.length = 0
    await runGuard('', state)
    expect(seen).toHaveLength(0)
  })
})

describe('channel-dead-alert.sh', () => {
  const setup = (keepaliveAgeMin: number | null) => {
    const state = mkdtempSync(join(dir, 'cda-'))
    const ka = join(state, 'keepalive')
    if (keepaliveAgeMin !== null) {
      writeFileSync(ka, '')
      const t = new Date(Date.now() - keepaliveAgeMin * 60_000)
      utimesSync(ka, t, t)
    }
    return { state, ka }
  }
  const run = (s: { state: string; ka: string }, dashboard: string, channel = OK_CHANNEL) =>
    sh(
      [ALERT],
      env({
        CHANNEL_ALERT_STATE_DIR: s.state,
        CHANNEL_ALERT_KEEPALIVE_FILE: s.ka,
        CHANNEL_ALERT_DASHBOARD_URL: dashboard,
        ALERT_DISCORD_CHANNEL_ID: channel,
      }),
    )
  const DOWN = 'http://127.0.0.1:1/'

  it('a fresh keepalive is silent, even with the dashboard down', async () => {
    seen.length = 0
    const s = setup(5)
    const r = await run(s, DOWN)
    expect(r.stdout).toBe('')
    expect(seen).toHaveLength(0)
  })

  it('a stale keepalive while the dashboard answers (any code) is silent: its watchdog owns it', async () => {
    seen.length = 0
    const s = setup(45)
    // the fake answers this path with a 500: an answer is an answer
    expect((await run(s, `${base}/dashboard`)).stdout).toBe('')
    expect((await run(s, `${base}/dashboard`)).stdout).toBe('')
    expect(seen.filter((x) => x.path.startsWith('/channels/'))).toHaveLength(0)
  })

  it('stale and dashboard down: the first run waits, the second alerts and stamps, the third is within the cooldown', async () => {
    const s = setup(45)
    seen.length = 0
    expect((await run(s, DOWN)).stdout).toMatch(/does not answer \(1\/2 runs\): waiting one more run/)
    expect(seen).toHaveLength(0)
    const second = await run(s, DOWN)
    expect(second.stdout).toMatch(/owner alerted via Discord bot REST \(message id 987654321\)/)
    expect(seen).toHaveLength(1)
    const content = JSON.parse(seen[0].body).content as string
    expect(content).toMatch(/csatornája 45 perce nem ad életjelet, és a vezérlőpult sem válaszol/)
    expect(content).not.toMatch(/—| -- /)
    expect(existsSync(join(s.state, '.channel-alert-sent'))).toBe(true)
    seen.length = 0
    expect((await run(s, DOWN)).stdout).toMatch(/within cooldown/)
    expect(seen).toHaveLength(0)
  })

  it('a missing keepalive counts as dead; a failed send writes no stamp and retries next run', async () => {
    const s = setup(null)
    await run(s, DOWN, ERROR_CHANNEL)
    const r = await run(s, DOWN, ERROR_CHANNEL)
    expect(r.stdout).toMatch(/ALERT Discord send FAILED, no cooldown stamp, retry next run/)
    expect(r.stdout).not.toContain(TOKEN)
    expect(existsSync(join(s.state, '.channel-alert-sent'))).toBe(false)
    seen.length = 0
    expect((await run(s, DOWN)).stdout).toMatch(/owner alerted/)
    expect(JSON.parse(seen[0].body).content).toMatch(/az életjel fájl hiányzik/)
  })

  it('the dashboard coming back resets the down counter', async () => {
    const s = setup(45)
    await run(s, DOWN)
    await run(s, `${base}/dashboard`)
    seen.length = 0
    expect((await run(s, DOWN)).stdout).toMatch(/\(1\/2 runs\)/)
    expect(seen).toHaveLength(0)
  })

  it('never touches tmux (alert only, no respawn)', async () => {
    expect(existsSync(join(dir, 'tmux-calls.log'))).toBe(false)
    expect(readFileSync(ALERT, 'utf-8')).not.toMatch(/respawn-pane|kill-session|send-keys/)
  })
})

describe('marveen.cron, B59 lines', () => {
  it('MARVEEN-CRON-B59: both guards every 5 minutes into the fleet thread, and their scripts exist', async () => {
    const live = readFileSync(join(ROOT, 'scripts', 'crontab', 'marveen.cron'), 'utf-8')
      .split('\n')
      .filter((l) => /disk-space-guard\.sh|channel-dead-alert\.sh/.test(l) && !l.startsWith('#'))
    expect(
      {
        live,
        scripts: ['disk-space-guard.sh', 'channel-dead-alert.sh', 'lib/send-discord.sh'].map((f) => existsSync(join(ROOT, 'scripts', f))),
      },
      'MARVEEN-CRON-B59',
    ).toEqual({
      live: [
        '*/5 * * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /home/marveen/marveen/scripts/disk-space-guard.sh >>/home/marveen/marveen/store/disk-space-guard.log 2>&1',
        '*/5 * * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /home/marveen/marveen/scripts/channel-dead-alert.sh >>/home/marveen/marveen/store/channel-dead-alert.log 2>&1',
      ],
      scripts: [true, true, true],
    })
  })
})
