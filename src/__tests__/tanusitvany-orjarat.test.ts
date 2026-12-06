// scripts/tanusitvany-orjarat.py (Security Baseline B36, task b36-tanusitvany-orjarat, acrobot 67238): the certificate watch
// reads its names from both Coolify instances plus a fixed list, measures every name with a real TLS handshake, and alerts
// over the direct Discord path. Here: a test CA, a local TLS server choosing the certificate by SNI, a fake Coolify and a fake
// Discord API, and TANUSITVANY_NOW to move the clock (nothing leaves the machine).
// WHAT TURNS THIS RED: a name in a nested service or compose domain not listed, a port kept, an http-only name measured; an
// unreadable or refusing Coolify not reported (a silently shorter list); a certificate inside the alert window not flagged or
// one outside it flagged (the threshold switch decides); a long-lived certificate older than the stale limit not flagged; a
// certificate for another name passing; a name without a TLS answer passing; a clean run sending anything; a problem run not
// sending one message with every problem; the Coolify or Discord token appearing in the output; the cron line missing; a UNAS
// name's problem without the note that UNAS fixes it; a crash that only the cron log sees.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { createServer as createTlsServer, createSecureContext, type Server as TlsServer } from 'node:tls'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = process.cwd()
const SCRIPT = join(ROOT, 'scripts', 'tanusitvany-orjarat.py')
const COOLIFY_TOKEN = 'coolify-test-token-ABCDEF123456'
const DISCORD_TOKEN = 'Dz9.discord-test-token-0987654321'
const DAY = 86400

let dir = ''
let tls: TlsServer
let http: Server
let tlsPort = 0
let base = ''
const posts: { path: string; auth: string | undefined; body: string }[] = []
let discordFails = false

const ossl = (args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' })

function leaf(name: string, days: number) {
  const key = join(dir, `${name}.key`)
  const csr = join(dir, `${name}.csr`)
  const crt = join(dir, `${name}.crt`)
  const ext = join(dir, `${name}.ext`)
  writeFileSync(ext, `subjectAltName=DNS:${name}\n`)
  ossl(['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-subj', `/CN=${name}`, '-out', csr])
  ossl(['x509', '-req', '-in', csr, '-CA', join(dir, 'ca.crt'), '-CAkey', join(dir, 'ca.key'), '-CAcreateserial', '-days', String(days), '-extfile', ext, '-out', crt])
  return createSecureContext({ key: readFileSync(key), cert: readFileSync(crt) })
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'b36-tanusitvany-'))
  ossl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(dir, 'ca.key'), '-subj', '/CN=B36 test CA', '-days', '400', '-out', join(dir, 'ca.crt')])
  const contexts: Record<string, ReturnType<typeof createSecureContext>> = {
    'good.test': leaf('good.test', 90),
    'long.test': leaf('long.test', 200),
    // asked as wrongname.test, it answers with other.test's certificate (Traefik's default certificate after a failed ACME)
    'wrongname.test': leaf('other.test', 90),
  }
  tls = createTlsServer({ SNICallback: (name, cb) => cb(null, contexts[name] ?? contexts['good.test']) }, (s) => s.end())
  await new Promise<void>((r) => tls.listen(0, '127.0.0.1', r))
  tlsPort = (tls.address() as AddressInfo).port

  writeFileSync(join(dir, 'coolify.token'), `${COOLIFY_TOKEN}\n`)
  writeFileSync(join(dir, 'discord.env'), `DISCORD_BOT_TOKEN=${DISCORD_TOKEN}\n`)
  http = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = req.url ?? ''
      if (url.startsWith('/channels/')) {
        posts.push({ path: url, auth: req.headers.authorization, body })
        if (discordFails) return void res.writeHead(500).end('{}')
        return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"5551234"}')
      }
      if (req.headers.authorization !== `Bearer ${COOLIFY_TOKEN}`) return void res.writeHead(401).end('{"message":"Unauthenticated."}')
      if (url === '/api/v1/applications')
        return void res.end(JSON.stringify([
          { name: 'web', fqdn: 'https://good.test,http://plain.test' },
          { name: 'api', fqdn: 'https://long.test:3000' },
          { name: 'compose', fqdn: null, docker_compose_domains: JSON.stringify({ web: { domain: 'https://compose.test' } }) },
        ]))
      if (url === '/api/v1/services') return void res.end(JSON.stringify([{ name: 'svc', applications: [{ fqdn: 'https://wrongname.test' }] }]))
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
})
afterAll(() => {
  tls.close()
  http.close()
  rmSync(dir, { recursive: true, force: true })
})

const connect = () =>
  ['good.test', 'long.test', 'wrongname.test', 'compose.test'].map((n) => `${n}=127.0.0.1:${tlsPort}`).concat('noanswer.test=127.0.0.1:1').join(',')

const run = (args: string[], env: Record<string, string>) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile('python3', [SCRIPT, ...args], {
      env: {
        PATH: '/usr/bin:/bin',
        HOME: dir,
        TANUSITVANY_COOLIFY: '',
        TANUSITVANY_CONNECT: connect(),
        TANUSITVANY_CAFILE: join(dir, 'ca.crt'),
        DISCORD_ENV_FILE: join(dir, 'discord.env'),
        DISCORD_API_BASE: base,
        ...env,
      },
      timeout: 120_000,
    }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })),
  )
const now = () => Math.floor(Date.now() / 1000)

describe('tanusitvany-orjarat.py: the name list', () => {
  it('reads every https name from applications, services and compose domains, drops the port, keeps http-only apart, adds the fixed list', async () => {
    const r = await run(['--lista'], { TANUSITVANY_COOLIFY: `teszt|${base}|${join(dir, 'coolify.token')}`, TANUSITVANY_EXTRA: 'extra.test' })
    expect(r.code).toBe(0)
    expect(r.out.trim().split('\n')).toEqual([
      'compose.test  (coolify:teszt)',
      'extra.test  (rogzitett)',
      'good.test  (coolify:teszt)',
      'long.test  (coolify:teszt)',
      'wrongname.test  (coolify:teszt)',
      'plain.test  (csak http, nincs tanusitvany)',
    ])
    expect(r.out).not.toContain(COOLIFY_TOKEN)
  })

  it('a Coolify that refuses the token or whose token cannot be read is a problem, never a shorter list in silence', async () => {
    writeFileSync(join(dir, 'rossz.token'), 'not-the-token\n')
    const r = await run(['--lista'], {
      TANUSITVANY_COOLIFY: `a refusing|${base}|${join(dir, 'rossz.token')};a missing|${base}|${join(dir, 'nincs.token')}`,
      TANUSITVANY_EXTRA: 'good.test',
    })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/GOND: a refusing Coolify applications listája HTTP 401 választ adott/)
    expect(r.out).toMatch(/GOND: a missing Coolify tokenje nem olvasható/)
  })
})

describe('tanusitvany-orjarat.py: the measurement', () => {
  it('a fresh, valid certificate: exit 0, one OK line, nothing sent', async () => {
    posts.length = 0
    const r = await run([], { TANUSITVANY_EXTRA: 'good.test', ALERT_DISCORD_CHANNEL_ID: '1111' })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/OK: 1 nev, mind rendben, a legkozelebbi lejarat good\.test/)
    expect(posts).toHaveLength(0)
  })

  it('18 days left: LEJÁR under the 21-day default, silent with the threshold switched to 10', async () => {
    const at = String(now() + 72 * DAY)
    const flagged = await run(['--nem-kuld'], { TANUSITVANY_EXTRA: 'good.test', TANUSITVANY_NOW: at })
    expect(flagged.code).toBe(1)
    expect(flagged.out).toMatch(/good\.test: LEJÁR 1[78] nap múlva/)
    expect(flagged.out).not.toMatch(/ELMARADT/)
    const quiet = await run([], { TANUSITVANY_EXTRA: 'good.test', TANUSITVANY_NOW: at, TANUSITVANY_ALERT_DAYS: '10' })
    expect(quiet.code).toBe(0)
  })

  it('a long-lived certificate issued 80 days ago: ELMARADT only (no LEJÁR); silent with the stale limit at 100', async () => {
    const at = String(now() + 80 * DAY)
    const flagged = await run(['--nem-kuld'], { TANUSITVANY_EXTRA: 'long.test', TANUSITVANY_NOW: at })
    expect(flagged.out).toMatch(/long\.test: ELMARADT megújítás, a tanúsítvány 80 napja készült/)
    expect(flagged.out).not.toMatch(/LEJÁR/)
    expect((await run([], { TANUSITVANY_EXTRA: 'long.test', TANUSITVANY_NOW: at, TANUSITVANY_STALE_DAYS: '100' })).code).toBe(0)
  })

  it('past the end: LEJÁRT', async () => {
    const r = await run(['--nem-kuld'], { TANUSITVANY_EXTRA: 'good.test', TANUSITVANY_NOW: String(now() + 95 * DAY) })
    expect(r.out).toMatch(/good\.test: LEJÁRT, a vége/)
  })

  it('a certificate for another name is ROSSZ even with good dates; a name without a TLS answer is NEM VÁLASZOL', async () => {
    const r = await run(['--nem-kuld'], { TANUSITVANY_EXTRA: 'wrongname.test noanswer.test' })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/wrongname\.test: ROSSZ tanúsítvány, az ellenőrzés nem megy át/)
    expect(r.out).toMatch(/noanswer\.test: NEM VÁLASZOL, nincs TLS válasz a 443 porton/)
  })
})

describe('tanusitvany-orjarat.py: the alert', () => {
  it('one Discord message with every problem, the bot token only in the header, the message id in the log', async () => {
    posts.length = 0
    discordFails = false
    const r = await run([], { TANUSITVANY_EXTRA: 'good.test wrongname.test noanswer.test', ALERT_DISCORD_CHANNEL_ID: '1541513491700252764' })
    expect(r.code).toBe(1)
    expect(posts).toHaveLength(1)
    expect(posts[0].path).toBe('/channels/1541513491700252764/messages')
    expect(posts[0].auth).toBe(`Bot ${DISCORD_TOKEN}`)
    const content = JSON.parse(posts[0].body).content as string
    expect(content).toMatch(/^🔴 Tanúsítvány őrjárat: 3 név figyelve, 2 gond:\n/)
    expect(content).toMatch(/wrongname\.test: ROSSZ/)
    expect(content).toMatch(/noanswer\.test: NEM VÁLASZOL/)
    // the outbound-text gate does not see this path (send-discord.sh header): no dash, no hyphenated suffix
    expect(content).not.toMatch(/—| -- |[A-Za-z0-9]-(as|es|os|sel|val|vel|t|at|et|ot|on|en)\b/)
    expect(r.out).toMatch(/riasztas elkuldve \(message id 5551234\)/)
    expect(r.out).not.toContain(DISCORD_TOKEN)
  })

  it('a failed send says so in the log', async () => {
    discordFails = true
    const r = await run([], { TANUSITVANY_EXTRA: 'noanswer.test', ALERT_DISCORD_CHANNEL_ID: '1541513491700252764' })
    discordFails = false
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/a riasztas NEM ment el/)
    expect(r.out).not.toContain(DISCORD_TOKEN)
  })
})

describe('tanusitvany-orjarat.py: the follow-ups of the #445 review (barracuda 67258)', () => {
  it('a problem on a UNAS name says in the alert line that the certificate is UNAS\'s', async () => {
    const r = await run(['--nem-kuld'], { TANUSITVANY_EXTRA: 'acropora.hu', TANUSITVANY_CONNECT: 'acropora.hu=127.0.0.1:1' })
    expect(r.out).toMatch(/acropora\.hu: NEM VÁLASZOL, nincs TLS válasz a 443 porton \(a UNAS bolt neve, a tanúsítványt a UNAS adja: náluk kell jelezni\)/)
  })

  it('a crash sends one fixed-text alert (only the exception type), exit 2; with --nem-kuld nothing is sent', async () => {
    posts.length = 0
    discordFails = false
    // a malformed source list makes the run fail before any measurement
    const r = await run([], { TANUSITVANY_COOLIFY: 'hibas-forras', ALERT_DISCORD_CHANNEL_ID: '1541513491700252764' })
    expect(r.code).toBe(2)
    expect(r.out).toMatch(/HIBA: a szkript nem futott le: ValueError/)
    expect(r.out).toMatch(/a leallas jelzese elkuldve \(message id 5551234\)/)
    expect(posts).toHaveLength(1)
    expect(JSON.parse(posts[0].body).content).toBe(
      '🔴 A tanúsítvány őrjárat ma nem futott le (ValueError). Ma tehát egyetlen nevet sem mért. A részlet a store/tanusitvany-orjarat.log naplóban.',
    )
    posts.length = 0
    expect((await run(['--nem-kuld'], { TANUSITVANY_COOLIFY: 'hibas-forras', ALERT_DISCORD_CHANNEL_ID: '1541513491700252764' })).code).toBe(2)
    expect(posts).toHaveLength(0)
  })
})

describe('marveen.cron, B36 line', () => {
  it('MARVEEN-CRON-B36: the certificate watch runs daily into the fleet thread, and its script exists', () => {
    const live = readFileSync(join(ROOT, 'scripts', 'crontab', 'marveen.cron'), 'utf-8')
      .split('\n')
      .filter((l) => l.includes('tanusitvany-orjarat.py') && !l.startsWith('#'))
    expect({ live, script: existsSync(SCRIPT) }, 'MARVEEN-CRON-B36').toEqual({
      live: ['40 8 * * * ALERT_DISCORD_CHANNEL_ID=1541513491700252764 /usr/bin/python3 /home/marveen/marveen/scripts/tanusitvany-orjarat.py >>/home/marveen/marveen/store/tanusitvany-orjarat.log 2>&1'],
      script: true,
    })
  })
})
