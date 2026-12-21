// scripts/katalogus-gazda-atvetel.py (acrobot 77455, 77457): the catalog authority takeover, UNAS -> ACROPORA, over an id list.
// WHAT TURNS THIS RED: the dry run writing anything; --apply posting for a product that is already ACROPORA; a 409 UNRESOLVED, a 404
// or another error counted as a takeover (or the run answering OK with one of them); the after state not read back; a 403 not
// stopping the run, or the skipped count wrong; a duplicate id taken twice; an unreadable list or login answered as a result.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'katalogus-gazda-atvetel.py')

type Product = { authority: 'UNAS' | 'ACROPORA' | null; sku: string; post?: number }
let products: Record<string, Product> = {}
const calls: string[] = []
const auth: (string | undefined)[] = []
let server: Server
let base = ''
let dir: string

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kg-'))
  server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`)
    res.setHeader('Content-Type', 'application/json')
    // the mobile password login gives a Bearer token; the cookie session would be refused on every write by the CSRF check
    if (req.url === '/auth/mobile/login/password') return res.end('{"token":"proba-token"}')
    auth.push(req.headers.authorization)
    const m = /^\/products\/([^/]+)(\/catalog-authority\/acropora)?$/.exec(req.url ?? '')
    const p = m ? products[decodeURIComponent(m[1]!)] : undefined
    if (!m || !p) {
      res.statusCode = 404
      return res.end('{"message":"A termék nem található."}')
    }
    if (m[2] && req.method === 'POST') {
      if (p.post && p.post !== 201) {
        res.statusCode = p.post
        return res.end(
          p.post === 409
            ? '{"message":"PRODUCT_CATALOG_AUTHORITY_UNRESOLVED"}'
            : p.post === 403
              ? '{"message":"CSRF-ellenőrzés sikertelen.","error":"Forbidden","statusCode":403}'
              : '{}',
        )
      }
      if (p.authority === 'UNAS') p.authority = 'ACROPORA'
      res.statusCode = 201
      return res.end('{}')
    }
    res.end(JSON.stringify({ id: m[1], catalogAuthority: p.authority, name: 'Nev', variants: [{ sku: p.sku }] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

// execFile, not spawnSync: a synchronous child would block this process, and the stand-in server could not answer it
const run = (ids: string[], args: string[] = []) => {
  const list = join(dir, `ids-${Math.random().toString(36).slice(2)}.txt`)
  writeFileSync(list, ['# a comment', '', ...ids].join('\n'))
  const pw = join(dir, 'jelszo')
  writeFileSync(pw, 'titok')
  calls.length = 0
  auth.length = 0
  return new Promise<{ status: number | null; out: string; line: string }>((resolve) =>
    execFile(
      'python3',
      [SCRIPT, list, ...args],
      { env: { ...process.env, OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: pw, OS_FLOTTA_EMAIL: 'flotta@example.test' } },
      (error, stdout) =>
        resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout, line: stdout.split('\n')[0]! }),
    ),
  )
}

describe('the takeover over an id list', () => {
  it('the dry run only reads: what would happen per product, nothing written, a duplicate id once', async () => {
    products = { a: { authority: 'UNAS', sku: 'A-1' }, b: { authority: 'ACROPORA', sku: 'B-1' } }
    const r = await run(['a', 'b', 'a'])
    expect(r.status, r.out).toBe(0)
    expect(r.line).toBe('OK KATALOGUS-GAZDA ELES SZARAZ: 2 azonosito; atvenne 1, mar ACROPORA 1, UNRESOLVED 0, nincs 0, hiba 0 | szaraz futas: semmit nem irt')
    expect(r.out).toMatch(/^ {2}a \| A-1 \| UNAS \| - \| ATVENNE$/m)
    expect(calls.filter((c) => !c.startsWith('GET ') && c !== 'POST /auth/mobile/login/password')).toEqual([])
    expect(products.a!.authority).toBe('UNAS')
  })

  it('--apply takes over the UNAS product, reads it back, and posts nothing for one that is already ACROPORA', async () => {
    products = { a: { authority: 'UNAS', sku: 'A-1' }, b: { authority: 'ACROPORA', sku: 'B-1' } }
    const r = await run(['a', 'b'], ['--apply', '--eles'])
    expect(r.status, r.out).toBe(0)
    expect(r.line).toMatch(/^OK KATALOGUS-GAZDA ELES APPLY: 2 azonosito; atveve 1, mar ACROPORA 1/)
    expect(r.out).toMatch(/^ {2}a \| A-1 \| UNAS \| ACROPORA \| ATVEVE$/m)
    expect(calls).toEqual(['POST /auth/mobile/login/password', 'GET /products/a', 'POST /products/a/catalog-authority/acropora', 'GET /products/a', 'GET /products/b'])
    // every call after the login carries the Bearer token (the cookie session is refused on writes)
    expect(auth.length).toBe(4)
    expect(auth.every((h) => h === 'Bearer proba-token')).toBe(true)
  })

  it('a null authority (409 UNRESOLVED), a missing product and another error are counted apart, and the run is not OK', async () => {
    products = {
      n: { authority: null, sku: 'N-1', post: 409 },
      e: { authority: 'UNAS', sku: 'E-1', post: 500 },
      a: { authority: 'UNAS', sku: 'A-1' },
    }
    const r = await run(['n', 'gone', 'e', 'a'], ['--apply', '--eles'])
    expect(r.status).toBe(1)
    expect(r.line).toMatch(/^RIASZT KATALOGUS-GAZDA ELES APPLY: 4 azonosito; atveve 1, mar ACROPORA 0, UNRESOLVED 1, nincs 1, hiba 1/)
    expect(r.out).toMatch(/^ {2}n \| N-1 \| null \| null \| UNRESOLVED$/m)
    expect(r.out).toMatch(/^ {2}e \| E-1 \| UNAS \| \? \| HIBA \(POST HTTP 500\)$/m)
    const dry = await run(['n'])
    expect(dry.out).toMatch(/^ {2}n \| N-1 \| null \| - \| UNRESOLVED$/m)
  })

  it('a 403 stops the run and says how many ids did not run', async () => {
    products = { a: { authority: 'UNAS', sku: 'A-1', post: 403 }, b: { authority: 'UNAS', sku: 'B-1' }, c: { authority: 'UNAS', sku: 'C-1' } }
    const r = await run(['a', 'b', 'c'], ['--apply', '--eles'])
    expect(r.status).toBe(1)
    expect(r.line).toMatch(/MEGALLT a 403-nal: 2 azonosito nem futott/)
    // the row says the server's own reason, not a guessed one
    expect(r.out).toMatch(/^ {2}a \| A-1 \| UNAS \| UNAS \| HIBA \(POST HTTP 403: CSRF-ellenőrzés sikertelen\.\)$/m)
    expect(calls.filter((c) => c.startsWith('POST /products'))).toEqual(['POST /products/a/catalog-authority/acropora'])
    expect(products.b!.authority).toBe('UNAS')
  })

  it('--apply without a target (--eles or --teszt) is exit 2 and posts nothing; with --eles it writes (barracuda, #539)', async () => {
    products = { a: { authority: 'UNAS', sku: 'A-1' } }
    const r = await run(['a'], ['--apply'])
    expect(r.status).toBe(2)
    expect(r.line).toBe('NEM MERHETO KATALOGUS-GAZDA ELES APPLY: a --apply mellett a cel is kell (--eles vagy --teszt); nem irt semmit')
    expect(calls).toEqual([])
    expect(products.a!.authority).toBe('UNAS')
  })

  it('an unreadable list is exit 2, not a result', async () => {
    const r = await new Promise<{ status: number | null; out: string }>((resolve) =>
      execFile('python3', [SCRIPT, join(dir, 'nincs.txt')], (error, stdout) => resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout })),
    )
    expect(r.status).toBe(2)
    expect(r.out).toMatch(/^NEM MERHETO KATALOGUS-GAZDA ELES SZARAZ: a lista nem olvashato/)
  })
})
