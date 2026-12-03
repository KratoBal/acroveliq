// scripts/os-wallet-ellenor.py (cards e295215d, ec749b25; tasks t-20261203-wallet-ellenor, t-20261203-wallet-ellenor-frissites): the
// loyalty card's Wallet links and the pass update, one line per check (OK, HIBA or NEM MERT), exit 0 without a HIBA, 1 with one.
// WHAT TURNS THIS RED: an Apple download that is not a valid pkpass, a forged token served, a Google link that is not a 302 savetowallet
// to pay.google.com or a missing logo, answered OK; a pass without webServiceURL, with one over plain http, another host or another path,
// or without an authenticationToken of at least 16 characters, answered OK; the token's value printed; the web service's device list
// answering 5xx, or the log taking an oversized body, answered OK; a Google class id that is not <issuer>.acropora_torzskartya (or not
// the configured issuer's), an object without an id, of another issuer or another class, answered OK; the object id (it carries the
// customer number) printed; a link on the command line, no link, or a link outside acropora.hu not exit 1 with no request; a redirect
// followed; any request other than GET besides the one oversized log POST.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

const SCRIPT = join(process.cwd(), 'scripts', 'os-wallet-ellenor.py')
const APPLE_TOKEN = 'eyJhcHBsZSI.c2lnbmF0dXJlYXBwbGU'
const GOOGLE_TOKEN = 'eyJnb29nbGUi.c2lnbmF0dXJlZ29vZ2xl'
const AUTH_TOKEN = 'secret-pass-token-0123456789'
const ISSUER = '3388000000022876200'

/** A .pkpass built by python's zipfile: pass.json (with whatever fields), icons, and a manifest with their SHA-1 (or a broken one). */
function pkpass(options: { brokenManifest?: boolean; noSignature?: boolean; pass?: Record<string, unknown> } = {}): Buffer {
  const run = spawnSync('python3', ['-c', `
import base64, hashlib, io, json, sys, zipfile
opts = json.loads(sys.argv[1])
files = {'pass.json': json.dumps(opts['pass']).encode(), 'icon.png': b'\\x89PNG-icon', 'logo.png': b'\\x89PNG-logo'}
manifest = {name: hashlib.sha1(body).hexdigest() for name, body in files.items()}
if opts.get('brokenManifest'): manifest['icon.png'] = '0' * 40
out = io.BytesIO()
with zipfile.ZipFile(out, 'w') as z:
    for name, body in files.items(): z.writestr(name, body)
    z.writestr('manifest.json', json.dumps(manifest))
    if not opts.get('noSignature'): z.writestr('signature', b'pkcs7')
sys.stdout.write(base64.b64encode(out.getvalue()).decode())
`, JSON.stringify({ pass: {}, ...options })], { encoding: 'utf8' })
  return Buffer.from(run.stdout, 'base64')
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const saveJwt = (body: Record<string, unknown>) => `${b64url({ alg: 'RS256' })}.${b64url(body)}.c2ln`
const jwtWith = (over: { classId?: string; objectId?: string; objectClass?: string; noClass?: boolean } = {}) => ({
  typ: 'savetowallet',
  aud: 'google',
  payload: {
    ...(over.noClass ? {} : { loyaltyClasses: [{ id: over.classId ?? `${ISSUER}.acropora_torzskartya` }] }),
    loyaltyObjects: [
      {
        id: over.objectId ?? `${ISSUER}.VEVO-20261202-212237-1365`,
        classId: over.objectClass ?? over.classId ?? `${ISSUER}.acropora_torzskartya`,
      },
    ],
  },
})

interface Answer { status: number; headers?: Record<string, string>; body?: Buffer | string }
let answers: Record<string, Answer> = {}
const seen: string[] = []
let logBodyBytes = 0
let server: Server
let base = ''

const passJson = (over: Record<string, unknown> = {}) => ({
  passTypeIdentifier: 'pass.hu.acropora.torzskartya',
  webServiceURL: `${base}/api/public/loyalty-wallet/apple-ws`,
  authenticationToken: AUTH_TOKEN,
  ...over,
})
const appleAnswer = (pass: Record<string, unknown>, extra: Parameters<typeof pkpass>[0] = {}): Answer => ({
  status: 200,
  headers: { 'Content-Type': 'application/vnd.apple.pkpass' },
  body: pkpass({ ...extra, pass }),
})
const APPLE_PATH = `/api/public/loyalty-wallet/apple/${APPLE_TOKEN}`
const GOOGLE_PATH = `/api/public/loyalty-wallet/google/${GOOGLE_TOKEN}`
const LIST_PATH = '/api/public/loyalty-wallet/apple-ws/v1/devices/os-wallet-ellenor-proba/registrations/pass.hu.acropora.torzskartya'
const LOG_PATH = '/api/public/loyalty-wallet/apple-ws/v1/log'

function defaults(): Record<string, Answer> {
  return {
    [APPLE_PATH]: appleAnswer(passJson()),
    [GOOGLE_PATH]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${saveJwt(jwtWith())}` } },
    '/api/public/loyalty-wallet/logo.png': { status: 200, headers: { 'Content-Type': 'image/png' }, body: Buffer.from('png') },
    [LIST_PATH]: { status: 404 },
  }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    let size = 0
    req.on('data', (chunk: Buffer) => (size += chunk.length))
    req.on('end', () => {
      if (req.url === LOG_PATH) {
        logBodyBytes = size
        // the API's body limit (Express' default, 100 KB) answers 413; the test can make it let the body through
        const answer = answers[LOG_PATH] ?? { status: size > 100_000 ? 413 : 200 }
        res.writeHead(answer.status)
        res.end()
        return
      }
      const answer = answers[req.url ?? ''] ?? { status: 404 }
      res.writeHead(answer.status, answer.headers ?? {})
      res.end(answer.body ?? '')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

/** The links go on the standard input, one a line (never on the command line); `args` only to show that one is refused. */
function run(links: string[], args: string[] = [], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string; lines: string[] }>((resolve) => {
    const child = spawn('python3', ['-B', SCRIPT, ...args], {
      env: { ...process.env, OS_WALLET_ENGED_HOST: '127.0.0.1', ...env },
    })
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.on('close', (code) => resolve({ code, out: out.trim(), lines: out.trim().split('\n') }))
    child.stdin.end(links.join('\n') + '\n')
  })
}
const appleLink = () => `${base}${APPLE_PATH}`
const googleLink = () => `${base}${GOOGLE_PATH}`
const both = (env: Record<string, string> = {}) => run(['# az eles kartya-level ket gombja', appleLink(), '', googleLink()], [], env)

describe('the verdict, one line per check', () => {
  it('two working links and a refreshable pass: every line OK or NEM MERT, exit 0, no token and no object id printed', async () => {
    answers = defaults()
    seen.length = 0
    const { code, lines, out } = await both({ OS_WALLET_GOOGLE_KIBOCSATO: ISSUER })
    expect(lines).toEqual([
      'OK hamis apple-link: 404',
      'OK hamis google-link: 404',
      'OK apple letoltes: 200 pkpass (pass.hu.acropora.torzskartya, 5 fajl)',
      `OK apple webServiceURL: ${base}/api/public/loyalty-wallet/apple-ws`,
      `OK apple authenticationToken: megvan, ${AUTH_TOKEN.length} karakter`,
      'NEM MERT apple frissitesi cimke: a pass.json nem hordozza, egy regisztralt eszkoz listajaban jon (lastUpdated)',
      'OK apple webszolgaltatas lista (ismeretlen eszkoz): 404',
      'OK apple webszolgaltatas log (tulmeretes torzs): 413',
      'OK google mentes: 302 pay.google.com, savetowallet',
      `OK google osztaly: ${ISSUER}.acropora_torzskartya`,
      'OK google objektum: azonosito megvan, ugyanazzal a kibocsatoval, az osztalyhoz kotve',
      'OK google programlogo: 200 image/png',
    ])
    expect(code).toBe(0)
    for (const secret of [APPLE_TOKEN, GOOGLE_TOKEN, AUTH_TOKEN, 'VEVO-20261202']) expect(out).not.toContain(secret)
    // GETs only, besides the one oversized log POST; the 302 was not followed
    expect(seen.filter((line) => !line.startsWith('GET '))).toEqual([`POST ${LOG_PATH}`])
    expect(logBodyBytes).toBeGreaterThan(100_000)
    expect(seen.filter((line) => line.includes('pay.google.com'))).toEqual([])
  })

  it('the pass update: no webServiceURL, plain http, another host or path, or a short or missing token is a HIBA line and exit 1', async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ webServiceURL: undefined }, /^HIBA apple webServiceURL: nincs a pass\.json-ban/m],
      [{ webServiceURL: 'https://evil.example/api/public/loyalty-wallet/apple-ws' }, /^HIBA apple webServiceURL: https:\/\/evil\.example/m],
      [{ webServiceURL: `${base}/api/public/other` }, /^HIBA apple webServiceURL:/m],
      [{ authenticationToken: 'short' }, /^HIBA apple authenticationToken: csak 5 karakter/m],
      [{ authenticationToken: undefined }, /^HIBA apple authenticationToken: nincs a pass\.json-ban/m],
    ]
    for (const [over, line] of cases) {
      answers = { ...defaults(), [APPLE_PATH]: appleAnswer(passJson(over)) }
      const { code, out } = await run([appleLink()])
      expect([code, out]).toEqual([1, expect.stringMatching(line)])
      expect(out).not.toContain(AUTH_TOKEN)
    }
  })

  it('the web service: a 5xx on the device list or an oversized log taken in is a HIBA; without a webServiceURL it is NEM MERT', async () => {
    answers = { ...defaults(), [LIST_PATH]: { status: 500 } }
    expect((await run([appleLink()])).out).toMatch(/^HIBA apple webszolgaltatas lista \(ismeretlen eszkoz\): 500/m)
    answers = { ...defaults(), [LIST_PATH]: { status: 204 } }
    expect((await run([appleLink()])).code).toBe(0)
    answers = { ...defaults(), [LOG_PATH]: { status: 200 } }
    const taken = await run([appleLink()])
    expect([taken.code, taken.out]).toEqual([1, expect.stringMatching(/^HIBA apple webszolgaltatas log \(tulmeretes torzs\): 200/m)])
    answers = { ...defaults(), [APPLE_PATH]: appleAnswer(passJson({ webServiceURL: undefined })) }
    seen.length = 0
    const none = await run([appleLink()])
    expect(none.out).toMatch(/^NEM MERT apple webszolgaltatas: webServiceURL nelkul/m)
    expect(seen.filter((line) => line.includes('apple-ws'))).toEqual([])
  })

  it('the Google ids: another class, another issuer, no class, an object without an id, of another issuer or class is a HIBA', async () => {
    const google = (jwt: Record<string, unknown>) => ({
      ...defaults(),
      [GOOGLE_PATH]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${saveJwt(jwt)}` } },
    })
    const cases: Array<[Record<string, unknown>, RegExp, Record<string, string>]> = [
      [jwtWith({ classId: `${ISSUER}.masik_osztaly` }), /^HIBA google osztaly: \d+\.masik_osztaly/m, {}],
      [jwtWith({ classId: '1111.acropora_torzskartya', objectId: '1111.VEVO-1' }), /^HIBA google osztaly: 1111\.acropora_torzskartya/m, { OS_WALLET_GOOGLE_KIBOCSATO: ISSUER }],
      [jwtWith({ noClass: true }), /^HIBA google osztaly: nincs loyaltyClass/m, {}],
      [jwtWith({ objectId: '' }), /^HIBA google objektum: nincs azonosito/m, {}],
      [jwtWith({ objectId: '9999.VEVO-1' }), /^HIBA google objektum: az azonosito nem az osztaly kibocsatojaval/m, {}],
      [jwtWith({ objectClass: `${ISSUER}.mas` }), /^HIBA google objektum: az objektum osztalya nem az osztaly/m, {}],
    ]
    for (const [jwt, line, env] of cases) {
      answers = google(jwt)
      const { code, out } = await run([googleLink()], [], env)
      expect([code, out]).toEqual([1, expect.stringMatching(line)])
      expect(out).not.toContain('VEVO-')
    }
  })

  it('the earlier checks still hold: a broken pkpass, a 200 Google link, a foreign Location, a missing logo, a served forged token', async () => {
    const cases: Array<[Record<string, Answer>, RegExp, string]> = [
      [{ [APPLE_PATH]: { status: 404 } }, /^HIBA apple letoltes: 404/m, 'apple'],
      [{ [APPLE_PATH]: appleAnswer(passJson(), { brokenManifest: true }) }, /^HIBA apple letoltes: rossz SHA-1 a manifestben: 1 fajl/m, 'apple'],
      [{ [APPLE_PATH]: appleAnswer(passJson(), { noSignature: true }) }, /^HIBA apple letoltes: hianyzik: signature/m, 'apple'],
      [{ [GOOGLE_PATH]: { status: 200 } }, /^HIBA google mentes: 200, 302 kellett/m, 'google'],
      [{ [GOOGLE_PATH]: { status: 302, headers: { Location: 'https://example.com/save/x.y.z' } } }, /^HIBA google mentes: a Location nem/m, 'google'],
      [{ '/api/public/loyalty-wallet/logo.png': { status: 404 } }, /^HIBA google programlogo: 404/m, 'google'],
      [{ '/api/public/loyalty-wallet/apple/WyJ4IiwiYXBwbGUiLDBd.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': { status: 200 } }, /^HIBA hamis apple-link: 200/m, 'apple'],
    ]
    for (const [override, line, platform] of cases) {
      answers = { ...defaults(), ...override }
      const { code, out } = await run([platform === 'apple' ? appleLink() : googleLink()])
      expect([code, out]).toEqual([1, expect.stringMatching(line)])
    }
  })

  it('no link, a link outside acropora.hu, plain http live, a line that is not a link, two of one platform, or a link on the command line is exit 1 with no request', async () => {
    answers = defaults()
    seen.length = 0
    expect(await run([])).toMatchObject({ code: 1, out: 'HIBA bemenet: nincs link a bemenetben' })
    expect(await run([`https://evil.example${APPLE_PATH}`])).toMatchObject({
      code: 1,
      out: 'HIBA bemenet: a apple link nem acropora.hu https cim',
    })
    const plain = spawnSync('python3', ['-B', SCRIPT], { encoding: 'utf8', input: `http://api.acropora.hu${APPLE_PATH}\n` })
    expect(plain.status).toBe(1)
    expect((await run(['nem link'])).code).toBe(1)
    expect((await run([appleLink(), appleLink()])).out).toBe('HIBA bemenet: ket apple link a bemenetben')
    const argv = await run([], ['--apple', appleLink()])
    expect(argv).toMatchObject({
      code: 1,
      out: 'HIBA bemenet: a link a standard bemenetrol jon (python3 os-wallet-ellenor.py < linkek.txt), nem argumentumbol',
    })
    expect(argv.out).not.toContain(APPLE_TOKEN)
    expect(seen).toEqual([])
  })
})
