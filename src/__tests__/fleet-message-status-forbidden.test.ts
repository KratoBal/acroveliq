import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/*
  fleet-api.sh message-status: asks the STATE route, never the full message (acrobot 68787, barracuda 68721 e; task
  message-status-endpoint). The full read answers a third party 403 ("not yours") for a question that gives nothing away;
  the state route (GET /api/messages/<id>/status) carries no text and no receipt and any agent token reads it.
  What turns these red: the command asking GET /api/messages/<id> again (the fake server records every path asked and
  has no answer for the full one); a 403 read as a missing message; the 404 of an OLDER release (no such route, another body) read as
  "no such message"; a real row reading differently; the times line lost; a non-zero exit lost.
  (Before, card 9bf16d71: a 403 is "not yours", not "no such message".)
*/

const root = mkdtempSync(join(tmpdir(), 'fleet-message-status-'))
const script = join(root, 'scripts', 'fleet-api.sh')
let server: Server
let port = 0

const requested: string[] = []
const answers: Record<string, { status: number; body: unknown }> = {
  '/api/messages/5/status': { status: 403, body: { error: 'Forbidden', reason: 'legacy token' } },
  '/api/messages/6/status': { status: 404, body: { error: 'message not found', id: 6 } },
  '/api/messages/7/status': {
    status: 200,
    body: { id: 7, from_agent: 'acrobot', to_agent: 'nautilus', status: 'delivered', created_at: 1792550000, delivered_at: 1792550060, completed_at: null },
  },
  // an older release: no such route, the dashboard's own 404
  '/api/messages/8/status': { status: 404, body: { error: 'Not found' } },
}

beforeAll(async () => {
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
  mkdirSync(join(root, 'store'), { recursive: true })
  copyFileSync(join(process.cwd(), 'scripts', 'fleet-api.sh'), script)
  copyFileSync(join(process.cwd(), 'scripts', 'lib', 'dashboard_token.py'), join(root, 'scripts', 'lib', 'dashboard_token.py'))
  writeFileSync(join(root, 'store', '.dashboard-token'), 'test-token')
  server = createServer((req, res) => {
    if (req.url !== '/api/agents') requested.push(req.url ?? '')
    const a = req.url === '/api/agents' ? { status: 200, body: [{ name: 'acrobot' }, { name: 'nautilus' }] } : answers[req.url ?? '']
    res.writeHead(a?.status ?? 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(a?.body ?? { error: 'not found' }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true })
})

function status(id: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('bash', [script, 'message-status', id], { env: { ...process.env, MARVEEN_WEB_PORT: String(port) } }, (error, stdout) =>
      resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout }),
    )
  })
}

describe('fleet-api.sh message-status', () => {
  it('a 403 says the token may not ask, never that the message does not exist', async () => {
    const r = await status('5')
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^FAIL: a 5 uzenet allapotat ez a token nem kerdezheti le \(403: legacy token\)/)
    expect(r.out).not.toMatch(/nincs 5 azonositoju/)
  })

  it('a 404 still says there is no such message', async () => {
    const r = await status('6')
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^FAIL: nincs 6 azonositoju uzenet/)
  })

  it('a real row still reads as before', async () => {
    const r = await status('7')
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/^7 \| acrobot -> nautilus \| delivered \| letrehozva /)
    expect(r.out).toMatch(/MEGKAPTA/)
    expect(r.out).toMatch(/kezbesitve \d\d:\d\d:\d\d/)
    expect(r.out).not.toMatch(/lezarva /)
  })

  it('an older release (no state route, another 404 body) is not reported as a missing message', async () => {
    const r = await status('8')
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/^FAIL: a 8 uzenet allapota nem kerdezheto le/)
    expect(r.out).not.toMatch(/nincs 8 azonositoju/)
  })

  it('asks the state route and never the full message', async () => {
    requested.length = 0
    await status('7')
    expect(requested, 'MSG-STATUS-CMD-PATH').toEqual(['/api/messages/7/status'])
  })
})
