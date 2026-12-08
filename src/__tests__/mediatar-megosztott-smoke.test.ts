// scripts/lib/mediatar_megosztott_smoke.py, the Mediatar check in the LIVE SHAPE (a shared-only Immich account) that
// scripts/eles-napi-felhozas.sh runs on the test before every rollout (acrobot, task os-mediatar-smoke-kapu, 2026-12-07).
// It runs as written, against a fake OS API on localhost. WHAT TURNS THIS RED: a world that is NOT the live shape passing (the
// own-pictures search finding pictures, a second album visible, the shared album missing, a thumbnail that is not 200, the album
// filter not combining); the right shape failing; a smoke that could not run (no password file, login refused, the OS not
// reachable) answering anything but exit 2; the password or the session cookie reaching the output; the tagging gate checks (a picture outside
// the tagging album refused, one inside let through) passing when the gate is open, closed, or unset; the smoke running against anything but the stage.
import { describe, it, expect, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SMOKE = join(process.cwd(), 'scripts', 'lib', 'mediatar_megosztott_smoke.py')
const root = mkdtempSync(join(tmpdir(), 'mediatar-smoke-'))
const PASSWORD = 'nagyon-titkos-jelszo-123'
const COOKIE = 'sess-TITKOS-süti-456'
afterAll(() => rmSync(root, { recursive: true, force: true }))
writeFileSync(join(root, 'jelszo'), `${PASSWORD}\n`)

const ALBUM_ID = '11111111-1111-4111-8111-111111111111'
const PICTURES = Array.from({ length: 5 }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}` }))
type World = {
  loginStatus?: number
  albums?: { id: string; name: string }[]
  ownItems?: object[]
  albumItems?: object[]
  videoItems?: object[]
  thumbStatus?: number
  /** the tagging gate: ok (default), no_album (503), open (lets an outside picture through), closed (refuses an inside one), library_down (cannot say) */
  gate?: 'ok' | 'no_album' | 'open' | 'closed' | 'library_down'
}

const serve = async (w: World): Promise<{ server: Server; base: string; seen: string[]; posted: { assetIds: string[]; apply?: boolean }[] }> => {
  const seen: string[] = []
  const posted: { assetIds: string[]; apply?: boolean }[] = []
  const server = createServer((req: IncomingMessage, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    seen.push(`${req.method} ${url.pathname}${url.search}`)
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/login/password') {
      res.setHeader('set-cookie', `acropora_session=${COOKIE}; Path=/; HttpOnly`)
      return json(w.loginStatus ?? 201, {})
    }
    if (!(req.headers.cookie ?? '').includes(COOKIE)) return json(401, { message: 'no session' })
    if (req.method === 'POST' && url.pathname === '/api/mediatar/tagging/runs') {
      const chunks: Buffer[] = []
      return void req.on('data', (c) => chunks.push(c)).on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
        posted.push(body)
        const gate = w.gate ?? 'ok'
        if (gate === 'no_album') return json(503, { message: 'no tagging album is set', code: 'no_tagging_album' })
        const inside = PICTURES.some((p) => p.id === body.assetIds[0])
        const item = (status: string, errorCode: string | null) => ({ assetId: body.assetIds[0], status, errorCode, tags: 0, inputTokens: null, outputTokens: null, ms: null })
        let result = inside ? item('SKIPPED', 'ALREADY_TAGGED') : item('SKIPPED', 'NOT_IN_TAGGING_ALBUM')
        if (gate === 'open' && !inside) result = item('DONE', null)
        if (gate === 'closed' && inside) result = item('SKIPPED', 'NOT_IN_TAGGING_ALBUM')
        if (gate === 'library_down' && inside) result = item('SKIPPED', 'IMMICH_UNAVAILABLE')
        return json(201, { items: [result] })
      })
    }
    if (url.pathname === '/api/mediatar/albums') return json(200, w.albums ?? [{ id: ALBUM_ID, name: 'Megosztott proba', assetCount: 5 }])
    if (url.pathname === '/api/mediatar/search') {
      const page = (items: object[]) => json(200, { items, total: items.length, totalIsExact: true, page: 1, nextPage: null })
      if (!url.searchParams.has('albumId')) return page(w.ownItems ?? [])
      if (url.searchParams.get('type') === 'VIDEO') return page(w.videoItems ?? [])
      return page(w.albumItems ?? PICTURES)
    }
    if (/^\/api\/mediatar\/assets\/[^/]+\/thumbnail$/.test(url.pathname)) {
      res.writeHead(w.thumbStatus ?? 200, { 'content-type': 'image/webp' })
      return res.end('x')
    }
    return json(404, {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, posted }
}

const run = async (w: World, env: Record<string, string> = {}) => {
  const { server, base, seen, posted } = await serve(w)
  try {
    return await new Promise<{ code: number; out: string; seen: string[]; posted: { assetIds: string[]; apply?: boolean }[] }>((resolve) => {
      execFile(
        'python3',
        ['-B', SMOKE],
        { env: { ...process.env, MEDIATAR_SMOKE_BASE: base, MEDIATAR_SMOKE_PASSWORD_FILE: join(root, 'jelszo'), ...env }, encoding: 'utf-8' },
        (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr, seen, posted }),
      )
    })
  } finally {
    server.close()
  }
}
const red = (out: string) => out.split('\n').filter((l) => l.startsWith('RED ')).map((l) => l.slice(4).split(': ')[0])

describe('mediatar_megosztott_smoke.py', () => {
  it('MEDIATAR-SMOKE-ZOLD: the live shape (one shared album, nothing of its own, five pictures with thumbnails) is green, writes nothing but the two tagging runs of the gate checks (apply: false), and prints no secret', async () => {
    const r = await run({})
    expect(
      {
        code: r.code,
        last: r.out.trim().split('\n').pop(),
        // nothing is written but the two tagging runs of the gate checks, both with apply: false (no tag is stored)
        writes: r.seen.filter((l) => /^(PUT|PATCH|DELETE)/.test(l) || (l.startsWith('POST') && !l.includes('/auth/login/password'))),
        runs: r.posted.map((b) => ({ apply: b.apply, inside: PICTURES.some((p) => p.id === b.assetIds[0]) })),
        leaked: r.out.includes(PASSWORD) || r.out.includes(COOKIE),
        thumbnails: r.seen.filter((l) => l.includes('/thumbnail')).length,
      },
      'MEDIATAR-SMOKE-ZOLD',
    ).toEqual({
      code: 0,
      last: 'SMOKE ok=8 red=0',
      writes: ['POST /api/mediatar/tagging/runs', 'POST /api/mediatar/tagging/runs'],
      runs: [
        { apply: false, inside: false },
        { apply: false, inside: true },
      ],
      leaked: false,
      thumbnails: 5,
    })
  })

  it('MEDIATAR-SMOKE-FELTOLTO: the OS upload album shared next to the shared album is the live shape too (the upload route lists it), so it stays green', async () => {
    const r = await run({ albums: [{ id: ALBUM_ID, name: 'Megosztott proba' }, { id: '3', name: 'OS feltoltes' }] })
    expect({ code: r.code, red: red(r.out) }, 'MEDIATAR-SMOKE-FELTOLTO').toEqual({ code: 0, red: [] })
  })

  it('MEDIATAR-SMOKE-FELTOLTO-ID: told by its id, only that upload album is let through, and a second album of the same name is red; by the name, at most one is; the output says which', async () => {
    const UPLOAD_ID = '33333333-3333-4333-8333-333333333333'
    const shared = { id: ALBUM_ID, name: 'Megosztott proba' }
    const upload = { id: UPLOAD_ID, name: 'OS feltoltes' }
    const twin = { id: '44444444-4444-4444-8444-444444444444', name: 'OS feltoltes' }
    const ONLY = 'csak a megosztott album latszik (az uzleti fiok csak azt latja, amit megosztottak vele)'
    const byId = { MEDIATAR_SMOKE_UPLOAD_ALBUM_ID: UPLOAD_ID }
    const cases = {
      idOne: await run({ albums: [shared, upload] }, byId),
      idTwin: await run({ albums: [shared, upload, twin] }, byId),
      // the id names the upload album: one of the same name but another id is a third album
      idOnlyTwin: await run({ albums: [shared, twin] }, byId),
      nameOne: await run({ albums: [shared, upload] }),
      nameTwin: await run({ albums: [shared, upload, twin] }),
    }
    const seenAs = (out: string) => out.split('\n').find((l) => l.startsWith('INFO a feltolto album'))?.split(' ')[4] ?? null
    expect(
      Object.fromEntries(Object.entries(cases).map(([k, r]) => [k, { code: r.code, red: red(r.out), by: seenAs(r.out) }])),
      'MEDIATAR-SMOKE-FELTOLTO-ID',
    ).toEqual({
      idOne: { code: 0, red: [], by: 'id' },
      idTwin: { code: 1, red: [ONLY], by: 'id' },
      idOnlyTwin: { code: 1, red: [ONLY], by: 'id' },
      nameOne: { code: 0, red: [], by: 'nev' },
      nameTwin: { code: 1, red: [ONLY], by: 'nev' },
    })
  })

  it('MEDIATAR-SMOKE-PIROS: every way the world stops being the live shape is red, and names the check', async () => {
    const own = { id: '9', fileName: 'sajat.jpg' }
    const cases = {
      // the stage account owns pictures again: the check no longer means anything
      ownPictures: { w: { ownItems: [own] }, red: ['album nelkul a kereses nulla talalat (az eles alak, a fiok nem tulajdonos)'] },
      secondAlbum: {
        w: { albums: [{ id: ALBUM_ID, name: 'Megosztott proba' }, { id: '2', name: 'Masik' }] },
        red: ['csak a megosztott album latszik (az uzleti fiok csak azt latja, amit megosztottak vele)'],
      },
      // a third album (a measurement album left shared) is still red; the upload album alone is not (see the green case below)
      thirdAlbum: {
        w: { albums: [{ id: ALBUM_ID, name: 'Megosztott proba' }, { id: '3', name: 'OS feltoltes' }, { id: '4', name: 'Fajszint meres' }] },
        red: ['csak a megosztott album latszik (az uzleti fiok csak azt latja, amit megosztottak vele)'],
      },
      noAlbum: {
        w: { albums: [] },
        red: [
          'a megosztott album listazva van',
          'csak a megosztott album latszik (az uzleti fiok csak azt latja, amit megosztottak vele)',
          'az albummal a kereses pontosan 5 kepet ad',
          'minden kep belyegkepe 200 a megosztott albumon at',
          'az album-szuro mas szurovel kombinalva is mukodik (VIDEO, nincs)',
          'a cimkezes kapuja, a megosztott album kepet nem utasitja el',
        ],
      },
      // the tagging gate (OS #3292): unset, open to a picture outside the album, closed to one inside, a library that cannot say
      gateNotSet: {
        w: { gate: 'no_album' as const },
        red: ['a cimkezes kapuja, az albumon kivuli kepet elutasitja', 'a cimkezes kapuja, a megosztott album kepet nem utasitja el'],
      },
      gateOpen: { w: { gate: 'open' as const }, red: ['a cimkezes kapuja, az albumon kivuli kepet elutasitja'] },
      gateClosed: { w: { gate: 'closed' as const }, red: ['a cimkezes kapuja, a megosztott album kepet nem utasitja el'] },
      gateLibraryDown: { w: { gate: 'library_down' as const }, red: ['a cimkezes kapuja, a megosztott album kepet nem utasitja el'] },
      fewerPictures: { w: { albumItems: PICTURES.slice(0, 3) }, red: ['az albummal a kereses pontosan 5 kepet ad', 'minden kep belyegkepe 200 a megosztott albumon at'] },
      thumbnail404: { w: { thumbStatus: 404 }, red: ['minden kep belyegkepe 200 a megosztott albumon at'] },
      filterIgnored: { w: { videoItems: PICTURES }, red: ['az album-szuro mas szurovel kombinalva is mukodik (VIDEO, nincs)'] },
    }
    const got: Record<string, { code: number; red: string[] }> = {}
    for (const [name, c] of Object.entries(cases)) {
      const r = await run(c.w)
      got[name] = { code: r.code, red: red(r.out) }
    }
    expect(got, 'MEDIATAR-SMOKE-PIROS').toEqual(Object.fromEntries(Object.entries(cases).map(([name, c]) => [name, { code: 1, red: c.red }])))
  })

  it('MEDIATAR-SMOKE-NEM-FUT: no password file, a refused login, an unreachable OS or a live (non-stage) base is exit 2 (not a pass, not a red check), without a secret', async () => {
    const noFile = await run({}, { MEDIATAR_SMOKE_PASSWORD_FILE: join(root, 'nincs') })
    const refused = await run({ loginStatus: 401 })
    const unreachable = await new Promise<{ code: number; out: string }>((resolve) => {
      execFile(
        'python3',
        ['-B', SMOKE],
        { env: { ...process.env, MEDIATAR_SMOKE_BASE: 'http://127.0.0.1:1', MEDIATAR_SMOKE_PASSWORD_FILE: join(root, 'jelszo') }, encoding: 'utf-8' },
        (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
      )
    })
    // the smoke posts tagging runs: it refuses to run against anything but the stage or localhost
    const live = await new Promise<{ code: number; out: string }>((resolve) => {
      execFile(
        'python3',
        ['-B', SMOKE],
        { env: { ...process.env, MEDIATAR_SMOKE_BASE: 'https://app.acropora.hu', MEDIATAR_SMOKE_PASSWORD_FILE: join(root, 'jelszo') }, encoding: 'utf-8' },
        (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
      )
    })
    // a name that merely CONTAINS "staging" is not the stage (barracuda on #498): the host must be on the exact list
    const lookalikes = await Promise.all(
      ['https://staging.example.com', 'https://notstaging.acropora.hu', 'https://staging.acropora.hu.evil.example'].map(
        (base) =>
          new Promise<{ code: number; out: string }>((resolve) => {
            execFile(
              'python3',
              ['-B', SMOKE],
              { env: { ...process.env, MEDIATAR_SMOKE_BASE: base, MEDIATAR_SMOKE_PASSWORD_FILE: join(root, 'jelszo') }, encoding: 'utf-8' },
              (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
            )
          }),
      ),
    )
    const say = (o: string) => o.trim().split('\n')[0].replace(/\(admin-password[^)]*\)/, '(fajl)')
    expect(
      {
        noFile: { code: noFile.code, says: noFile.out.trim().startsWith('NEM FUTOTT: a smoke jelszo-fajlja nem olvashato') },
        refused: { code: refused.code, says: say(refused.out) },
        unreachable: { code: unreachable.code, says: unreachable.out.startsWith('NEM FUTOTT: a teszt OS nem elerheto') },
        live: { code: live.code, says: live.out.trim() },
        lookalikes: lookalikes.map((r) => ({ code: r.code, refused: r.out.startsWith('NEM FUTOTT: a smoke csak a teszt OS-en fut, nem ezen: ') })),
        leaked: [noFile, refused, unreachable, live].some((r) => r.out.includes(PASSWORD)),
      },
      'MEDIATAR-SMOKE-NEM-FUT',
    ).toEqual({
      noFile: { code: 2, says: true },
      refused: { code: 2, says: 'NEM FUTOTT: a teszt OS elutasitotta a smoke belepeset (HTTP 401)' },
      unreachable: { code: 2, says: true },
      live: { code: 2, says: 'NEM FUTOTT: a smoke csak a teszt OS-en fut, nem ezen: app.acropora.hu' },
      lookalikes: [
        { code: 2, refused: true },
        { code: 2, refused: true },
        { code: 2, refused: true },
      ],
      leaked: false,
    })
  })
})
