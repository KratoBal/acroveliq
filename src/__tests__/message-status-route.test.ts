// GET /api/messages/:id/status (acrobot 68787, barracuda 68721 direction e; task message-status-endpoint): the delivery state of
// one message, readable by any agent token, without the text and without the receipt. Run through a real HTTP server with the
// gate web.ts calls (`accessGate`, enforcing) in front of the REAL messages handler, so the answer a caller gets is the answer the
// handler writes after the gate let it by (the dispatcher's own stub in access-enforcement.test.ts proves the gate only).
// WHAT TURNS THIS RED:
//   - the status response carries `content`, `result`, `result_by`, `origin_note` or any key outside the named seven (the text of a
//     message, or its receipt, reaching a caller that is neither its sender nor its recipient);
//   - the text or the receipt of a seeded message appears ANYWHERE in the status body (a renamed copy of a field, a nested one);
//   - the status of a foreign message is refused (403) to an agent token: `message-status` is then useless for the third party;
//   - the FULL read of a foreign message stops being refused to an agent token (the status route became a way round it), or its own
//     message stops being readable in full, or the owner stops reading everything;
//   - the shared token (legacy) or an unknown message is answered differently from the plan (403 / 404);
//   - an allowed status read is logged as a denial, or the shared token's refusal is not.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { initDatabase, getDb, createAgentMessage, markMessageDone } from '../db.js'
import { accessGate, type CallerSource, type OwnerDeps } from '../web/access-enforcement.js'
import { tryHandleMessages } from '../web/routes/messages.js'
import type { RouteContext } from '../web/routes/types.js'

const principal = (actor: string) => ({ id: 1, project: 'acropora', actor })
const S: CallerSource = { kind: 'session', user: 'balazs' }
const A: CallerSource = { kind: 'token', principal: principal('acrobot') }
const G: CallerSource = { kind: 'token', principal: principal('murena') } // the third party: neither sender nor recipient of 'foreign'
const SENDER: CallerSource = { kind: 'token', principal: principal('nautilus') }
const L: CallerSource = { kind: 'token' }
const D: CallerSource = { kind: 'device', device: 'telefon' }

const TEXT = 'TITKOS-SZOVEG-A-UZENETBEN'
const RECEIPT = 'TITKOS-NYUGTA-A-LEZARASBAN'

/** The seven fields the status route names, and no other. */
const STATUS_KEYS = ['completed_at', 'created_at', 'delivered_at', 'from_agent', 'id', 'status', 'to_agent']

let server: Server
let port = 0
let auth: CallerSource = L
let foreign = 0 // nautilus -> acrobot, delivered, closed with a receipt: none of murena's business
let own = 0 // nautilus -> murena, pending
let pending = 0 // nautilus -> acrobot, never delivered

beforeAll(async () => {
  process.env.NODE_ENV = 'test'
  initDatabase(':memory:')
  foreign = createAgentMessage('nautilus', 'acrobot', TEXT).id
  markMessageDone(foreign, RECEIPT)
  own = createAgentMessage('nautilus', 'murena', TEXT).id
  pending = createAgentMessage('nautilus', 'acrobot', TEXT).id
  const deps: OwnerDeps = { db: getDb(), mainAgent: 'acrobot', scheduleAgent: () => null }
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    void (async () => {
      if (await accessGate({ auth, method: req.method ?? 'GET', path: url.pathname, url, req, res }, 'kikenyszerit', deps)) return
      const ctxAuth: RouteContext['auth'] =
        auth.kind === 'session' ? { kind: 'session', user: auth.user }
        : auth.kind === 'device' ? { kind: 'device', device: auth.device }
        : { kind: 'token', actor: auth.kind === 'token' ? auth.principal?.actor : undefined, project: auth.kind === 'token' ? auth.principal?.project : undefined }
      const handled = await tryHandleMessages({ req, res, path: url.pathname, method: req.method ?? 'GET', url, fedPeer: null, auth: ctxAuth } as RouteContext)
      if (!handled) { res.writeHead(404); res.end('{}') }
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(() => { server?.close() })

beforeEach(() => { getDb().prepare('DELETE FROM access_decisions').run() })

async function call(as: CallerSource, path: string): Promise<{ status: number; body: string }> {
  auth = as
  const res = await fetch(`http://127.0.0.1:${port}${path}`)
  return { status: res.status, body: await res.text() }
}

describe('GET /api/messages/:id/status: the state, never the text or the receipt', () => {
  it('MSG-STATUS-FOREIGN: a foreign message\'s status is 200 for an agent token, with exactly the seven named fields and neither text nor receipt anywhere', async () => {
    const r = await call(G, `/api/messages/${foreign}/status`)
    const parsed = JSON.parse(r.body) as Record<string, unknown>
    expect(r.status, 'MSG-STATUS-FOREIGN status').toBe(200)
    expect(Object.keys(parsed).sort(), 'MSG-STATUS-FOREIGN keys').toEqual(STATUS_KEYS)
    expect(parsed).not.toHaveProperty('content')
    expect(parsed).not.toHaveProperty('result')
    expect(r.body.includes(TEXT) || r.body.includes(RECEIPT), 'MSG-STATUS-FOREIGN leak').toBe(false)
    expect(parsed).toMatchObject({ id: foreign, from_agent: 'nautilus', to_agent: 'acrobot', status: 'done' })
    expect(typeof parsed.created_at).toBe('number')
    expect(typeof parsed.completed_at).toBe('number')
  })

  it('MSG-STATUS-FIELDS: a pending message has its times as null, not missing, and still no text', async () => {
    const r = await call(G, `/api/messages/${pending}/status`)
    const parsed = JSON.parse(r.body) as Record<string, unknown>
    expect([r.status, Object.keys(parsed).sort(), parsed.status, parsed.delivered_at, parsed.completed_at], 'MSG-STATUS-FIELDS').toEqual([200, STATUS_KEYS, 'pending', null, null])
    expect(r.body.includes(TEXT)).toBe(false)
  })

  it('MSG-READ-FOREIGN: the FULL read of the same foreign message stays refused to an agent token, and its refusal carries neither text nor receipt', async () => {
    const r = await call(G, `/api/messages/${foreign}`)
    expect([r.status, r.body.includes(TEXT), r.body.includes(RECEIPT)], 'MSG-READ-FOREIGN').toEqual([403, false, false])
    const denied = getDb().prepare("SELECT actor, outcome, mode FROM access_decisions WHERE path = '/api/messages/:id'").all()
    expect(denied).toEqual([{ actor: 'murena', outcome: 'denied', mode: 'kikenyszerit' }])
  })

  it('MSG-OWN: its own message works both ways: the status without the text, the full read with it', async () => {
    const status = await call(G, `/api/messages/${own}/status`)
    const full = await call(G, `/api/messages/${own}`)
    expect([status.status, status.body.includes(TEXT), full.status, full.body.includes(TEXT)], 'MSG-OWN').toEqual([200, false, 200, true])
  })

  it('MSG-RECEIPT-OWN: the sender still reads the receipt through the full route, the status never has it', async () => {
    const full = await call(SENDER, `/api/messages/${foreign}`)
    const status = await call(SENDER, `/api/messages/${foreign}/status`)
    expect([full.status, full.body.includes(RECEIPT), status.status, status.body.includes(RECEIPT)], 'MSG-RECEIPT-OWN').toEqual([200, true, 200, false])
  })

  it('MSG-STATUS-CALLERS: every agent token, the session and a device reach the status; the shared token (legacy minimum) and an unknown id do not get a made-up row', async () => {
    // one after another: `auth` is shared state of the harness, a parallel call would take over the caller of the next
    const codes: number[] = []
    for (const c of [A, G, SENDER, S, D, L]) codes.push((await call(c, `/api/messages/${foreign}/status`)).status)
    const unknown = await call(G, '/api/messages/99999999/status')
    expect([...codes, unknown.status], 'MSG-STATUS-CALLERS').toEqual([200, 200, 200, 200, 200, 403, 404])
  })

  it('MSG-STATUS-LOG: the allowed status read leaves no denial, the shared token\'s refusal is the only row', async () => {
    await call(G, `/api/messages/${foreign}/status`)
    await call(L, `/api/messages/${foreign}/status`)
    const rows = getDb().prepare("SELECT actor, outcome, reason FROM access_decisions WHERE path = '/api/messages/:id/status' ORDER BY actor").all() as { actor: string; outcome: string; reason: string }[]
    expect(rows.map((r) => [r.actor, r.outcome]), 'MSG-STATUS-LOG').toEqual([['legacy', 'denied']])
  })
})
