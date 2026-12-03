// scripts/os-wallet-ellenor.py (card e295215d, task t-20261203-wallet-ellenor): the loyalty card's Wallet links, one line.
// WHAT TURNS THIS RED: an Apple link answering other than 200, another Content-Type than application/vnd.apple.pkpass, a package
// that is not a ZIP, lacks pass.json, manifest.json or signature, or whose manifest gives a wrong SHA-1, answered OK; a Google link
// answering 200 instead of 302, a Location outside pay.google.com, or a JWT without savetowallet or a loyaltyObject, answered OK; a
// forged token served (not 404) answered OK; a missing Google logo answered OK; the token printed; a link outside acropora.hu or a
// run without a link answered anything but exit 2; any request other than GET, or a redirect followed; a link taken from the command
// line (it would stay in the shell history: barracuda, #427); a JWT body that is valid JSON but not an object ending in a traceback.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

const SCRIPT = join(process.cwd(), 'scripts', 'os-wallet-ellenor.py')
const APPLE_TOKEN = 'eyJhcHBsZSI.c2lnbmF0dXJlYXBwbGU'
const GOOGLE_TOKEN = 'eyJnb29nbGUi.c2lnbmF0dXJlZ29vZ2xl'

/** A .pkpass built by python's zipfile: the files, and a manifest with their SHA-1 (or a broken one). */
function pkpass(options: { brokenManifest?: boolean; noSignature?: boolean; passType?: string } = {}): Buffer {
  const run = spawnSync('python3', ['-c', `
import base64, hashlib, io, json, sys, zipfile
opts = json.loads(sys.argv[1])
files = {'pass.json': json.dumps({'passTypeIdentifier': opts.get('passType', 'pass.hu.acropora.torzskartya')}).encode(),
         'icon.png': b'\\x89PNG-icon', 'logo.png': b'\\x89PNG-logo'}
manifest = {name: hashlib.sha1(body).hexdigest() for name, body in files.items()}
if opts.get('brokenManifest'): manifest['icon.png'] = '0' * 40
out = io.BytesIO()
with zipfile.ZipFile(out, 'w') as z:
    for name, body in files.items(): z.writestr(name, body)
    z.writestr('manifest.json', json.dumps(manifest))
    if not opts.get('noSignature'): z.writestr('signature', b'pkcs7')
sys.stdout.write(base64.b64encode(out.getvalue()).decode())
`, JSON.stringify(options)], { encoding: 'utf8' })
  return Buffer.from(run.stdout, 'base64')
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const saveJwt = (body: Record<string, unknown>) => `${b64url({ alg: 'RS256' })}.${b64url(body)}.c2ln`
const GOOD_JWT = {
  typ: 'savetowallet',
  aud: 'google',
  payload: { loyaltyObjects: [{ classId: '3388000000022876200.acropora_torzskartya', id: 'x' }] },
}

interface Answer { status: number; headers?: Record<string, string>; body?: Buffer | string }
let answers: Record<string, Answer> = {}
const seen: string[] = []
let server: Server
let base = ''

function defaults(): Record<string, Answer> {
  return {
    [`/api/public/loyalty-wallet/apple/${APPLE_TOKEN}`]: { status: 200, headers: { 'Content-Type': 'application/vnd.apple.pkpass' }, body: pkpass() },
    [`/api/public/loyalty-wallet/google/${GOOGLE_TOKEN}`]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${saveJwt(GOOD_JWT)}` } },
    '/api/public/loyalty-wallet/logo.png': { status: 200, headers: { 'Content-Type': 'image/png' }, body: Buffer.from('png') },
  }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    const answer = answers[req.url ?? ''] ?? { status: 404 }
    res.writeHead(answer.status, answer.headers ?? {})
    res.end(answer.body ?? '')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

/** The links go on the standard input, one a line (never on the command line); `args` only to show that one is refused. */
function run(links: string[], args: string[] = []) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn('python3', ['-B', SCRIPT, ...args], { env: { ...process.env, OS_WALLET_ENGED_HOST: '127.0.0.1' } })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }))
    child.stdin.end(links.join('\n') + '\n')
  })
}
const appleLink = () => `${base}/api/public/loyalty-wallet/apple/${APPLE_TOKEN}`
const googleLink = () => `${base}/api/public/loyalty-wallet/google/${GOOGLE_TOKEN}`
const both = () => run(['# az eles kartya-level ket gombja', appleLink(), '', googleLink()])

describe('the verdict', () => {
  it('two working links are one OK line with the pass type and the Google class, GET only, the token never printed', async () => {
    answers = defaults()
    seen.length = 0
    const { code, out } = await both()
    expect(code).toBe(0)
    expect(out).toBe('OK wallet: Apple 200 pkpass (pass.hu.acropora.torzskartya, 5 fajl); Google 302 mentes (3388000000022876200.acropora_torzskartya)')
    expect(out).not.toContain(APPLE_TOKEN)
    expect(out).not.toContain(GOOGLE_TOKEN)
    expect(seen.every((line) => line.startsWith('GET '))).toBe(true)
    // the forged-token control on both endpoints, each link once, the logo once; the 302 was not followed
    expect(seen).toHaveLength(5)
    expect(seen.filter((line) => line.includes('pay.google.com'))).toEqual([])
  })

  it('an Apple link that is off (404), of another type, not a ZIP, without a signature or with a wrong SHA-1 alerts', async () => {
    const cases: Array<[Answer, RegExp]> = [
      [{ status: 404 }, /Apple HTTP 404/],
      [{ status: 200, headers: { 'Content-Type': 'application/zip' }, body: pkpass() }, /Apple Content-Type application\/zip/],
      [{ status: 200, headers: { 'Content-Type': 'application/vnd.apple.pkpass' }, body: 'nem zip' }, /a csomag nem ZIP/],
      [{ status: 200, headers: { 'Content-Type': 'application/vnd.apple.pkpass' }, body: pkpass({ noSignature: true }) }, /hianyzik: signature/],
      [{ status: 200, headers: { 'Content-Type': 'application/vnd.apple.pkpass' }, body: pkpass({ brokenManifest: true }) }, /rossz SHA-1 a manifestben: 1 fajl/],
      [{ status: 200, headers: { 'Content-Type': 'application/vnd.apple.pkpass' }, body: pkpass({ passType: 'hu.acropora' }) }, /passTypeIdentifier nem pass\./],
    ]
    for (const [answer, reason] of cases) {
      answers = { ...defaults(), [`/api/public/loyalty-wallet/apple/${APPLE_TOKEN}`]: answer }
      const { code, out } = await run([appleLink()])
      expect([code, out]).toEqual([1, expect.stringMatching(reason)])
      expect(out.startsWith('RIASZT wallet: ')).toBe(true)
    }
  })

  it('a Google link answering 200, pointing elsewhere, or carrying a JWT without savetowallet or an object alerts; so does a missing logo', async () => {
    const google = `/api/public/loyalty-wallet/google/${GOOGLE_TOKEN}`
    const cases: Array<[Record<string, Answer>, RegExp]> = [
      [{ [google]: { status: 200 } }, /Google HTTP 200, 302 kellett/],
      [{ [google]: { status: 302, headers: { Location: 'https://example.com/save/x.y.z' } } }, /nem a pay.google.com/],
      [{ [google]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${saveJwt({ ...GOOD_JWT, typ: 'x' })}` } } }, /typ nem savetowallet/],
      [{ [google]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${saveJwt({ ...GOOD_JWT, payload: {} })}` } } }, /nincs loyaltyObject/],
      // valid JSON, not an object: a RIASZT line, not a traceback (barracuda, #427)
      [{ [google]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${b64url({})}.${Buffer.from('[1,2]').toString('base64url')}.c2ln` } } }, /JWT-je olvashatatlan/],
      [{ [google]: { status: 302, headers: { Location: `https://pay.google.com/gp/v/save/${saveJwt({ ...GOOD_JWT, payload: { loyaltyObjects: 'x' } })}` } } }, /nincs loyaltyObject/],
      [{ '/api/public/loyalty-wallet/logo.png': { status: 404 } }, /programlogo HTTP 404/],
    ]
    for (const [override, reason] of cases) {
      answers = { ...defaults(), ...override }
      const { code, out } = await run([googleLink()])
      expect([code, out]).toEqual([1, expect.stringMatching(reason)])
    }
  })

  it('a forged token that is served (not 404) alerts, even with both links working', async () => {
    answers = {
      ...defaults(),
      '/api/public/loyalty-wallet/apple/WyJ4IiwiYXBwbGUiLDBd.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': { status: 200 },
    }
    const { code, out } = await both()
    expect(code).toBe(1)
    expect(out).toBe('RIASZT wallet: hamis apple-link HTTP 200, 404 kellett')
  })

  it('no link, a link outside acropora.hu, plain http live, a line that is not a link, two of one platform, or a link on the command line is exit 2, and nothing is asked', async () => {
    answers = defaults()
    seen.length = 0
    expect(await run([])).toEqual({ code: 2, out: 'RIASZT wallet: nincs link a bemenetben', err: '' })
    const outside = await run([`https://evil.example/api/public/loyalty-wallet/apple/${APPLE_TOKEN}`])
    expect(outside).toEqual({ code: 2, out: 'RIASZT wallet: rossz bemenet (a apple link nem acropora.hu https cim)', err: '' })
    const plain = spawnSync('python3', ['-B', SCRIPT], {
      encoding: 'utf8',
      input: `http://api.acropora.hu/api/public/loyalty-wallet/apple/${APPLE_TOKEN}\n`,
    })
    expect(plain.status).toBe(2)
    expect((await run(['nem link'])).code).toBe(2)
    expect((await run([appleLink(), appleLink()])).out).toBe('RIASZT wallet: rossz bemenet (ket apple link a bemenetben)')
    // the link on the command line is refused before anything else: it would stay in the shell history and the process list
    const argv = await run([], ['--apple', appleLink()])
    expect(argv).toEqual({
      code: 2,
      out: 'RIASZT wallet: a link a standard bemenetrol jon (python3 os-wallet-ellenor.py < linkek.txt), nem argumentumbol',
      err: '',
    })
    expect(argv.out).not.toContain(APPLE_TOKEN)
    expect(seen).toEqual([])
  })
})
