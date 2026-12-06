import type http from 'node:http'
import { Readable } from 'node:stream'

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { MAIN_AGENT_ID } from '../config.js'
import { initDatabase } from '../db.js'
import { _clearDeviceKeyCacheForTest, createDeviceKey, listDeviceKeys, resolveDeviceKey } from '../web/auth-device-keys.js'
import { deviceKeyAdminAllowed } from '../web/device-key-admin.js'
import { ROUTE_RULES } from '../web/route-rules.js'
import { accessOf } from '../web/route-access.js'
import { tryHandleAuth } from '../web/routes/auth.js'
import { tryHandleBridgeServicePorts } from '../web/routes/bridge-service-ports.js'
import { tryHandleSecurity } from '../web/routes/security.js'
import type { RouteContext } from '../web/routes/types.js'

/*
  Security Baseline B3, task b3-eszkoz-kulcs-kiado: issuing and revoking a device key (and the pairing that adds an
  SSH line, and changing a paired device's service ports) is the owner's logged-in SESSION only: the main agent's
  token included (Balázs, 2026-12-06 20:29:47 UTC, msg 1579233418913513644, "b"). Before, the whole `token` kind could
  do it: any agent's token, a web-reading agent's included, could issue a key that writes as `device:<name>`, an
  identity outside the agent's trust profile and outside the stored-text framing (B45).
  What turns these red: any other agent's token, the shared token, a device or a federation peer getting through
  the gate (the MAIN agent's token among them); a refused call that still changed something; the session refused; the
  matrix and the handler disagreeing.
*/

const WEB_READER: RouteContext['auth'] = { kind: 'token', actor: 'kutato-web', project: 'acropora' }
const OTHER_AGENT: RouteContext['auth'] = { kind: 'token', actor: 'nautilus', project: 'acropora' }
const MAIN: RouteContext['auth'] = { kind: 'token', actor: MAIN_AGENT_ID, project: 'acropora' }
const SESSION: RouteContext['auth'] = { kind: 'session', user: 'op' }
const SHARED: RouteContext['auth'] = { kind: 'token' }
const SHARED_NAMED: RouteContext['auth'] = { kind: 'token', actor: 'legacy', project: 'acropora' }
const DEVICE: RouteContext['auth'] = { kind: 'device', device: 'telefon', deviceId: 1 }
const FEDERATION: RouteContext['auth'] = { kind: 'federation', peer: 'p' }
const OTHER_PROJECT_MAIN: RouteContext['auth'] = { kind: 'token', actor: MAIN_AGENT_ID, project: 'masik-projekt' }

const DENIED = [
  ['the main agent\'s own token (the owner decided: the session only)', MAIN],
  ['a web-reading agent\'s token', WEB_READER],
  ['another agent\'s token', OTHER_AGENT],
  ['the shared token', SHARED],
  ['the shared token with its name', SHARED_NAMED],
  ['a device key', DEVICE],
  ['a federation peer', FEDERATION],
  ['the main agent\'s name in ANOTHER project', OTHER_PROJECT_MAIN],
  ['no credential', undefined],
] as const
const ALLOWED = [['the owner\'s logged-in session', SESSION]] as const

function mkRes() {
  return {
    statusCode: 0,
    body: '',
    headers: {} as Record<string, string | string[]>,
    writeHead(status: number, headers?: Record<string, string | string[]>) {
      this.statusCode = status
      if (headers) Object.assign(this.headers, headers)
      return this
    },
    setHeader(k: string, v: string) {
      this.headers[k] = v
    },
    end(data?: string) {
      if (data !== undefined) this.body += data
    },
  }
}

async function call(
  handler: (ctx: RouteContext) => Promise<boolean>,
  method: string,
  path: string,
  auth: RouteContext['auth'],
  body?: unknown,
) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage & Record<string, unknown>
  req.headers = {}
  const res = mkRes()
  await handler({ req: req as http.IncomingMessage, res: res as unknown as http.ServerResponse, path, method, url: new URL(`http://127.0.0.1:3420${path}`), auth })
  return { status: res.statusCode, json: () => JSON.parse(res.body || '{}') as Record<string, unknown> }
}

beforeAll(() => {
  process.env.NODE_ENV = 'test'
})
beforeEach(() => {
  initDatabase(':memory:')
  _clearDeviceKeyCacheForTest()
})

describe('deviceKeyAdminAllowed', () => {
  for (const [name, auth] of ALLOWED) it(`allows ${name}`, () => expect(deviceKeyAdminAllowed(auth)).toBe(true))
  for (const [name, auth] of DENIED) it(`refuses ${name}`, () => expect(deviceKeyAdminAllowed(auth)).toBe(false))

  it('no agent name, whichever it is, makes a token pass', () => {
    for (const actor of [MAIN_AGENT_ID, 'nautilus', 'barracuda', 'masik-fo']) {
      expect(deviceKeyAdminAllowed({ kind: 'token', actor, project: 'acropora' })).toBe(false)
    }
  })
})

describe('POST /api/auth/device-keys', () => {
  for (const [name, auth] of DENIED) {
    it(`403 for ${name}, and no key is made`, async () => {
      const r = await call(tryHandleAuth, 'POST', '/api/auth/device-keys', auth, { name: 'telefon' })
      expect(r.status).toBe(403)
      expect(listDeviceKeys()).toHaveLength(0)
    })
  }
  for (const [name, auth] of ALLOWED) {
    it(`201 for ${name}`, async () => {
      const r = await call(tryHandleAuth, 'POST', '/api/auth/device-keys', auth, { name: 'telefon' })
      expect(r.status).toBe(201)
      expect(listDeviceKeys()).toHaveLength(1)
    })
  }
})

describe('DELETE /api/auth/device-keys/:id', () => {
  for (const [name, auth] of DENIED) {
    it(`403 for ${name}, and the key still works`, async () => {
      const k = createDeviceKey('telefon')
      const r = await call(tryHandleAuth, 'DELETE', `/api/auth/device-keys/${k.id}`, auth)
      expect(r.status).toBe(403)
      _clearDeviceKeyCacheForTest()
      expect(resolveDeviceKey(k.key)).not.toBeNull()
    })
  }
  for (const [name, auth] of ALLOWED) {
    it(`200 for ${name}, and the key stops working`, async () => {
      const k = createDeviceKey('telefon')
      const r = await call(tryHandleAuth, 'DELETE', `/api/auth/device-keys/${k.id}`, auth)
      expect(r.status).toBe(200)
      expect(resolveDeviceKey(k.key)).toBeNull()
    })
  }
})

describe('POST /api/security/bridge-enroll (the pairing: a device key AND an authorized_keys line)', () => {
  for (const [name, auth] of DENIED) {
    it(`403 for ${name}`, async () => {
      const r = await call(tryHandleSecurity, 'POST', '/api/security/bridge-enroll', auth, { key_line: 'x', name: 'telefon' })
      expect(r.status).toBe(403)
    })
  }
  for (const [name, auth] of ALLOWED) {
    // past the gate: the body is then checked (a bad key line is a 400 with no side effect), so 400, never 403
    it(`gets past the gate for ${name} (400 on a bad key line, no side effect)`, async () => {
      const r = await call(tryHandleSecurity, 'POST', '/api/security/bridge-enroll', auth, { key_line: 'nem kulcs', name: 'telefon' })
      expect(r.status).toBe(400)
      expect(listDeviceKeys()).toHaveLength(0)
    })
  }
})

describe('PUT /api/bridge/service-ports (a paired device\'s permitopen list)', () => {
  const TOKEN_KIND_DENIED = DENIED.filter(([, auth]) => auth?.kind === 'token')

  for (const [name, auth] of TOKEN_KIND_DENIED) {
    it(`403 for ${name}`, async () => {
      const r = await call(tryHandleBridgeServicePorts, 'PUT', '/api/bridge/service-ports', auth, { install_id: 'x', ports: [] })
      expect(r.status).toBe(403)
    })
  }
  for (const [name, auth] of ALLOWED) {
    // past the gate: the missing install_id is then a 400 (not a 403)
    it(`gets past the gate for ${name} (400: install_id is required)`, async () => {
      const r = await call(tryHandleBridgeServicePorts, 'PUT', '/api/bridge/service-ports', auth, { ports: [] })
      expect(r.status).toBe(400)
    })
  }

  it('READING the list stays open to an agent token (past the gate: 400, install_id is required)', async () => {
    const r = await call(tryHandleBridgeServicePorts, 'GET', '/api/bridge/service-ports', OTHER_AGENT)
    expect(r.status).toBe(400)
  })

  it('a device key keeps its own scope (an unbound one is told to re-pair: 403 with its own reason, not the credential one)', async () => {
    const r = await call(tryHandleBridgeServicePorts, 'PUT', '/api/bridge/service-ports', { kind: 'device', device: 'telefon', deviceId: 424242 }, { ports: [] })
    expect(r.status).toBe(403)
    expect(String(r.json().error)).toContain('not bound to a Bridge enrollment')
  })
})

describe('what stays open', () => {
  it('listing the keys (names and times, no secret) is still open to an agent token', async () => {
    createDeviceKey('telefon')
    const r = await call(tryHandleAuth, 'GET', '/api/auth/device-keys', OTHER_AGENT)
    expect(r.status).toBe(200)
    expect(JSON.stringify(r.json())).not.toContain('mvdk_')
  })
})

describe('the access matrix says what the handler holds', () => {
  const routes: Array<[string, string]> = [
    ['PUT', '/api/bridge/service-ports'],
    ['POST', '/api/auth/device-keys'],
    ['DELETE', '/api/auth/device-keys/:id'],
    ['POST', '/api/security/bridge-enroll'],
  ]
  for (const [method, path] of routes) {
    it(`${method} ${path}: the session yes, the main agent, another agent, the shared token and a device no (the matrix is as it was: administration)`, () => {
      const rule = ROUTE_RULES.find((r) => r.method === method && r.path === path)
      expect(rule).toBeDefined()
      const { grants, group } = accessOf(rule!)
      expect({ S: grants.S, A: grants.A, G: grants.G, L: grants.L, D: grants.D }).toEqual({ S: 'yes', A: 'no', G: 'no', L: 'no', D: 'no' })
      expect(group).toBe('administration')
    })
  }

  it('the handlers import the one predicate (no handler-local kind list for issuing or revoking)', async () => {
    const { readFileSync } = await import('node:fs')
    const auth = readFileSync('src/web/routes/auth.ts', 'utf8')
    const security = readFileSync('src/web/routes/security.ts', 'utf8')
    expect(auth).toContain('deviceKeyAdminAllowed(auth)')
    expect(security).toContain('deviceKeyAdminAllowed(auth)')
    expect(security).not.toContain('ENROLL_KINDS')
    expect(readFileSync('src/web/routes/bridge-service-ports.ts', 'utf8')).toContain('deviceKeyAdminAllowed(auth)')
    expect(auth).not.toContain('DEVICE_KEY_ADMIN_KINDS')
  })
})

