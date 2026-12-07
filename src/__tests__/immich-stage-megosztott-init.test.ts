// scripts/immich-stage-megosztott-init.mjs, the tool that gives the stage Immich the live shape (a business account that owns nothing and
// sees one album shared with it read-only). It runs as written, against a fake Immich and a fake Vault on localhost. WHAT TURNS THIS RED: the
// share step going on in silence when Immich answers 400 (the account already on the album with another role, or not on it at all); the
// message not naming the role or the refusal; a 400 for a share that is in fact in place stopping the run; a run that already has the share
// sending a share request anyway; the whole idempotent run not reaching OK.
import { describe, it, expect, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'immich-stage-megosztott-init.mjs')
const root = mkdtempSync(join(tmpdir(), 'immich-init-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const OWNER = 'stage-tulajdonos@immich-stage.invalid'
const BUSINESS = 'stage-uzleti@immich-stage.invalid'
const PERMISSIONS = ['asset.read', 'asset.view', 'asset.download', 'album.read', 'sharedLink.read', 'sharedLink.create', 'sharedLink.delete']
const FILES = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg']
const images = join(root, 'kepek')
mkdirSync(images)
writeFileSync(join(images, 'manifest.json'), JSON.stringify(FILES.map((file) => ({ file, takenAt: '2026-06-01T10:00:00.000Z', description: `d ${file}` }))))
writeFileSync(join(root, 'token'), 'dashboard-token\n')

type AlbumUser = { user: { id: string }; role: string }
type World = { albumUsers: AlbumUser[]; putStatus: number; putBody?: string; afterPut: AlbumUser[] }

const run = async (w: World) => {
  const seen: string[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      seen.push(`${req.method} ${url.pathname}`)
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(typeof body === 'string' ? body : JSON.stringify(body))
      }
      const body = raw ? JSON.parse(raw) : {}
      const byKey = Boolean(req.headers['x-api-key'])
      const p = url.pathname
      // the Vault
      if (p.startsWith('/api/vault/')) return json(200, { value: `secret-${p.split('/').pop()}` })
      if (p === '/api/server/ping') return json(200, { res: 'pong' })
      if (p === '/api/auth/login') return json(201, { accessToken: 'bearer' })
      if (p === '/api/admin/users')
        return json(200, [
          { id: 'u-owner', email: OWNER },
          { id: 'u-biz', email: BUSINESS },
        ])
      if (p === '/api/search/metadata') {
        if (byKey) {
          if (body.albumIds) return json(200, { assets: { items: FILES.map((f, i) => ({ id: `a${i}`, originalFileName: f })) } })
          return json(200, { assets: { items: [] } })
        }
        return json(200, { assets: { items: [{ id: `x-${body.originalFileName}`, originalFileName: body.originalFileName }] } })
      }
      if (p.startsWith('/api/assets/') && req.method === 'PUT') return json(200, {})
      if (p.endsWith('/thumbnail')) return json(200, {})
      if (p === '/api/albums' && req.method === 'GET') {
        if (byKey) return json(200, [{ id: 'alb', albumName: 'Megosztott proba' }])
        return json(200, [{ id: 'alb', albumName: 'Megosztott proba', albumUsers: w.albumUsers }])
      }
      if (p === '/api/albums/alb/users' && req.method === 'PUT') return json(w.putStatus, w.putBody ?? '{}')
      if (p === '/api/albums/alb' && req.method === 'GET') return json(200, { albumUsers: seen.includes('PUT /api/albums/alb/users') ? w.afterPut : w.albumUsers })
      if (p === '/api/api-keys' && req.method === 'GET') return json(200, [{ id: 'k1', name: 'acropora-os-stage-megosztott', permissions: PERMISSIONS }])
      return json(404, { message: `fake: ${req.method} ${p}` })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    return await new Promise<{ code: number | null; out: string; seen: string[] }>((resolve) => {
      const child = spawn('node', [SCRIPT, '--base', base, '--dashboard', base, '--token-file', join(root, 'token'), '--images', images, '--report', join(root, `rep-${seen.length}.json`), '--apply'])
      let out = ''
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (out += d))
      child.on('close', (code) => resolve({ code, out, seen }))
    })
  } finally {
    server.close()
  }
}
const biz = (role: string): AlbumUser => ({ user: { id: 'u-biz' }, role })
const owner: AlbumUser = { user: { id: 'u-owner' }, role: 'owner' }

describe('immich-stage-megosztott-init.mjs: the album share step', () => {
  it('IMMICH-INIT-MEGOSZTAS-ZOLD: an album already shared as viewer sends no share request, and the whole run reaches OK', async () => {
    const r = await run({ albumUsers: [owner, biz('viewer')], putStatus: 200, afterPut: [] })
    expect({ code: r.code, put: r.seen.includes('PUT /api/albums/alb/users'), ok: r.out.trim().endsWith('OK') }, 'IMMICH-INIT-MEGOSZTAS-ZOLD').toEqual({ code: 0, put: false, ok: true })
  })

  it('IMMICH-INIT-MEGOSZTAS-UJ: an account not on the album is shared with (viewer) and the run goes on', async () => {
    const r = await run({ albumUsers: [owner], putStatus: 200, afterPut: [owner, biz('viewer')] })
    expect({ code: r.code, said: r.out.includes('album shared with the business account (viewer)') }, 'IMMICH-INIT-MEGOSZTAS-UJ').toEqual({ code: 0, said: true })
  })

  it('IMMICH-INIT-MEGOSZTAS-400: a 400 is read against the album, and says what is true', async () => {
    // already on the album with ANOTHER role: stop, name the role and the way out
    const editor = await run({ albumUsers: [owner, biz('editor')], putStatus: 400, putBody: '{"message":"User already added"}', afterPut: [owner, biz('editor')] })
    // refused and NOT on the album: stop, name the refusal
    const absent = await run({ albumUsers: [owner], putStatus: 400, putBody: '{"message":"Bad request"}', afterPut: [owner] })
    // the list did not show the share but the album does (a repeat): go on, and say so
    const already = await run({ albumUsers: [owner], putStatus: 400, putBody: '{"message":"User already added"}', afterPut: [owner, biz('viewer')] })
    expect(
      {
        editor: { code: editor.code, role: editor.out.includes("as 'editor', not as viewer"), way: editor.out.includes('rerun'), raw: editor.out.includes('FAIL album-share: PUT') },
        absent: { code: absent.code, says: absent.out.includes('NOT on the album') && absent.out.includes('Bad request') },
        already: { code: already.code, says: already.out.includes('album already shared with the business account (viewer)'), ok: already.out.trim().endsWith('OK') },
      },
      'IMMICH-INIT-MEGOSZTAS-400',
    ).toEqual({
      editor: { code: 1, role: true, way: true, raw: false },
      absent: { code: 1, says: true },
      already: { code: 0, says: true, ok: true },
    })
  })
})
