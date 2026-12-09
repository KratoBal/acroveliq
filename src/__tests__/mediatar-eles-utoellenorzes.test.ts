// scripts/lib/mediatar_eles_utoellenorzes.py, the read-only check of the LIVE Mediatar that eles-napi-felhozas.sh runs after the production rollout
// (acrobot, task mediatar-eles-utoellenorzes, 2026-12-07). It runs as written, against a fake OS API on localhost: this test never touches the live
// OS. WHAT TURNS THIS RED: the live shape that was empty on 2026-12-07 (albums listed but the first album's search finding nothing, no albums, a
// thumbnail that is not 200, an album id that is not in the library) passing; the right shape failing; anything but the login being a write; a
// check that could not run (no password file, login refused, a host that is not the live one, an unreachable OS) answering anything but exit 2;
// the password or the session cookie reaching the output.
import { describe, it, expect, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const CHECK = join(process.cwd(), 'scripts', 'lib', 'mediatar_eles_utoellenorzes.py')
const root = mkdtempSync(join(tmpdir(), 'mediatar-eles-'))
const PASSWORD = 'eles-titkos-jelszo-789'
const COOKIE = 'sess-ELES-suti-321'
const CSRF = 'csrf-ELES-654'
afterAll(() => rmSync(root, { recursive: true, force: true }))
writeFileSync(join(root, 'jelszo'), `${PASSWORD}\n`)

const ALBUM_ID = '22222222-2222-4222-8222-222222222222'
// the OS upload album, listed first on live with 0 pictures (2026-12-09)
const UPLOAD_ID = '33333333-3333-4333-8333-333333333333'
const PICTURES = Array.from({ length: 3 }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}` }))
type World = {
  loginStatus?: number
  albums?: { id: string; name: string; assetCount?: number }[]
  albumItems?: object[]
  thumbStatus?: number
  logoutStatus?: number
  dropLogout?: boolean
}

const serve = async (w: World): Promise<{ server: Server; base: string; seen: string[]; logouts: { csrf: string | undefined; cookie: boolean }[] }> => {
  const seen: string[] = []
  const logouts: { csrf: string | undefined; cookie: boolean }[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    seen.push(`${req.method} ${url.pathname}${url.search}`)
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/login/password') {
      res.setHeader('set-cookie', [`acropora_session=${COOKIE}; Path=/; HttpOnly`, `acropora_csrf=${CSRF}; Path=/`])
      return json(w.loginStatus ?? 201, {})
    }
    if (!(req.headers.cookie ?? '').includes(COOKIE)) return json(401, { message: 'no session' })
    if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
      logouts.push({ csrf: req.headers['x-csrf-token'] as string | undefined, cookie: true })
      // the connection breaks at the logout: the reply never comes
      if (w.dropLogout) return void req.socket.destroy()
      return json(w.logoutStatus ?? 201, { success: true })
    }
    if (url.pathname === '/api/mediatar/albums') return json(200, w.albums ?? [{ id: ALBUM_ID, name: 'Egy album', assetCount: 3 }])
    if (url.pathname === '/api/mediatar/search') {
      // the library knows ALBUM_ID and the empty upload album: another id is a 400 (the library's answer for an album it does not have)
      const albumId = url.searchParams.get('albumId')
      if (albumId === UPLOAD_ID) return json(200, { items: [], total: 0, totalIsExact: true, page: 1, nextPage: null })
      if (albumId !== ALBUM_ID) return json(400, { message: 'no such album', code: 'invalid_query' })
      const items = w.albumItems ?? PICTURES
      return json(200, { items, total: items.length, totalIsExact: true, page: 1, nextPage: null })
    }
    if (/^\/api\/mediatar\/assets\/[^/]+\/thumbnail$/.test(url.pathname)) {
      res.writeHead(w.thumbStatus ?? 200, { 'content-type': 'image/webp' })
      return res.end('x')
    }
    return json(404, {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, logouts }
}

const exec = (env: Record<string, string>) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile('python3', ['-B', CHECK], { env: { ...process.env, MEDIATAR_ELES_PASSWORD_FILE: join(root, 'jelszo'), ...env }, encoding: 'utf-8' }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    )
  })
const run = async (w: World, env: Record<string, string> = {}) => {
  const { server, base, seen, logouts } = await serve(w)
  try {
    return { ...(await exec({ MEDIATAR_ELES_BASE: base, ...env })), seen, logouts }
  } finally {
    server.close()
  }
}
const red = (out: string) => out.split('\n').filter((l) => l.startsWith('RED ')).map((l) => l.slice(4).split(': ')[0])
const A1 = 'az eles Mediatar albumai listazva vannak'
const A2 = 'az alapertelmezett album keresese kepeket ad (ezzel nyilik a Mediatar)'
const A3 = 'az egyik kep belyegkepe 200 az albumon at'

describe('mediatar_eles_utoellenorzes.py', () => {
  it('ELES-UTO-ZOLD: the shape the live Mediatar must have is green, writes only the session own login and logout (with the CSRF token), and prints no secret and no name', async () => {
    const r = await run({})
    expect(
      {
        code: r.code,
        last: r.out.trim().split('\n').pop(),
        writes: r.seen.filter((l) => !l.startsWith('GET')),
        logout: r.logouts,
        logoutSaid: r.out.includes('kijelentkezes: rendben'),
        leaked: r.out.includes(PASSWORD) || r.out.includes(COOKIE) || r.out.includes('Egy album'),
        thumbnails: r.seen.filter((l) => l.includes('/thumbnail')).length,
      },
      'ELES-UTO-ZOLD',
    ).toEqual({
      code: 0,
      last: 'ELES-UTOELLENORZES ok=3 red=0',
      // the two writes of the session itself: the login and the logout (which carries the session's CSRF token)
      writes: ['POST /api/auth/login/password', 'POST /api/auth/logout'],
      logout: [{ csrf: CSRF, cookie: true }],
      logoutSaid: true,
      leaked: false,
      thumbnails: 1,
    })
  })

  it('ELES-UTO-PIROS: the empty live Mediatar of 2026-12-07, no albums, a bad thumbnail and a made-up album id are each red and name the check', async () => {
    const cases = {
      // the fault of 2026-12-07: albums are listed, the album's search finds nothing
      emptyFirstAlbum: { w: { albumItems: [] }, env: {}, red: [A2, A3] },
      noAlbums: { w: { albums: [] }, env: {}, red: [A1, A2, A3] },
      thumbnail404: { w: { thumbStatus: 404 }, env: {}, red: [A3] },
      // the calibration acrobot asked for: an album id the library does not have
      madeUpAlbum: { w: {}, env: { MEDIATAR_ELES_ALBUM_ID: '99999999-9999-4999-8999-999999999999' }, red: [A2, A3] },
    }
    const got: Record<string, { code: number; red: string[] }> = {}
    for (const [name, c] of Object.entries(cases)) {
      const r = await run(c.w, c.env)
      got[name] = { code: r.code, red: red(r.out) }
    }
    expect(got, 'ELES-UTO-PIROS').toEqual(Object.fromEntries(Object.entries(cases).map(([name, c]) => [name, { code: 1, red: c.red }])))
  })

  it('ELES-UTO-ALAPALBUM: the album searched is the one the screen opens with: an empty first album (the live order of 2026-12-09) is skipped, and when every album is empty the first one is searched and the check is red', async () => {
    const upload = { id: UPLOAD_ID, name: 'OS feltoltes', assetCount: 0 }
    const library = { id: ALBUM_ID, name: 'Egy album', assetCount: 3 }
    const live = await run({ albums: [upload, library] })
    const allEmpty = await run({ albums: [upload] })
    const searched = (seen: string[]) => seen.filter((l) => l.startsWith('GET /api/mediatar/search')).map((l) => new URL(l.slice(4), 'http://x').searchParams.get('albumId'))
    expect(
      {
        live: { code: live.code, searched: searched(live.seen), last: live.out.trim().split('\n').pop() },
        allEmpty: { code: allEmpty.code, searched: searched(allEmpty.seen), red: red(allEmpty.out) },
      },
      'ELES-UTO-ALAPALBUM',
    ).toEqual({
      live: { code: 0, searched: [ALBUM_ID], last: 'ELES-UTOELLENORZES ok=3 red=0' },
      allEmpty: { code: 1, searched: [UPLOAD_ID], red: [A2, A3] },
    })
  })

  it('ELES-UTO-KIJELENTKEZES: every run that logged in logs out, a red too; a logout that fails is noted and changes neither the result nor the exit code', async () => {
    const red = await run({ albumItems: [] })
    const failing = await run({ logoutStatus: 500 })
    // the connection breaks AT the logout: a green run must stay green (barracuda on #501), with the summary line still the last
    const dropped = await run({ dropLogout: true })
    const droppedRed = await run({ dropLogout: true, albumItems: [] })
    expect(
      {
        redLoggedOut: red.logouts.length,
        redExit: red.code,
        failedLogout: { code: failing.code, noted: failing.out.includes('FIGYELEM kijelentkezes: HTTP 500'), last: failing.out.trim().split('\n').pop() },
        droppedLogout: {
          code: dropped.code,
          noted: dropped.out.includes('FIGYELEM kijelentkezes: nem elerheto'),
          notNemFutott: !dropped.out.includes('NEM FUTOTT'),
          last: dropped.out.trim().split('\n').pop(),
        },
        // a red stays red (1), not "could not run" (2), when the logout cannot reach the OS
        droppedLogoutRed: { code: droppedRed.code, last: droppedRed.out.trim().split('\n').pop() },
      },
      'ELES-UTO-KIJELENTKEZES',
    ).toEqual({
      redLoggedOut: 1,
      redExit: 1,
      failedLogout: { code: 0, noted: true, last: 'ELES-UTOELLENORZES ok=3 red=0' },
      droppedLogout: { code: 0, noted: true, notNemFutott: true, last: 'ELES-UTOELLENORZES ok=3 red=0' },
      droppedLogoutRed: { code: 1, last: 'ELES-UTOELLENORZES ok=1 red=2' },
    })
  })

  it('ELES-UTO-NEM-FUT: no password file, a refused login, an unreachable OS and a host that is not the live one are exit 2, and nothing is sent to a wrong host', async () => {
    const noFile = await run({}, { MEDIATAR_ELES_PASSWORD_FILE: join(root, 'nincs') })
    const refused = await run({ loginStatus: 401 })
    const unreachable = await exec({ MEDIATAR_ELES_BASE: 'http://127.0.0.1:1' })
    // a made-up API host, the stage, and look-alikes: the host must be on the exact list (and none of them is connected to)
    const hosts = await Promise.all(
      ['https://api-nincs.acropora.hu', 'https://staging.acropora.hu', 'https://app.acropora.hu.evil.example', 'https://notapp.acropora.hu'].map((b) => exec({ MEDIATAR_ELES_BASE: b })),
    )
    expect(
      {
        noFile: { code: noFile.code, says: noFile.out.startsWith('NEM FUTOTT: az eles flotta jelszo-fajlja nem olvashato') },
        refused: { code: refused.code, says: refused.out.trim() },
        unreachable: { code: unreachable.code, says: unreachable.out.startsWith('NEM FUTOTT: az eles OS nem elerheto') },
        hosts: hosts.map((h) => ({ code: h.code, says: h.out.startsWith('NEM FUTOTT: az eles utoellenorzes csak az eles OS-en fut') })),
        leaked: [noFile, refused, unreachable, ...hosts].some((r) => r.out.includes(PASSWORD)),
      },
      'ELES-UTO-NEM-FUT',
    ).toEqual({
      noFile: { code: 2, says: true },
      refused: { code: 2, says: 'NEM FUTOTT: az eles OS elutasitotta a belepest (HTTP 401)' },
      unreachable: { code: 2, says: true },
      hosts: Array(4).fill({ code: 2, says: true }),
      leaked: false,
    })
  })
})
