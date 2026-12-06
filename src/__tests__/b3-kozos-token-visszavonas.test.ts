// The shared dashboard token's revocation (Security Baseline B3, task b3-kozos-token-visszavonas; Balazs 2026-12-06 20:37:06
// UTC). LEGACY_DASHBOARD_TOKEN=ki: the gate matches the shared store/.dashboard-token nowhere, and the access-mode probes
// read its 401 as the revocation, not as an unknown mode.
// WHAT TURNS THIS RED: the shared token still accepted in the header or the SSE query once revoked; an agent's own token, a
// session or the default (unset) setting changed; any value but `ki` revoking; the probes expecting 403/404 from a revoked
// token, or reading a 401 as no mode at all; the .env reader not taking the last line.
import { describe, it, expect, beforeAll } from 'vitest'
import type http from 'node:http'
import { getDb, initDatabase, createDashboardUser } from '../db.js'
import { resolveAuth } from '../web/auth-gate.js'
import { createSession } from '../web/auth-sessions.js'
import { createPrincipalToken } from '../web/auth-principals.js'
import { sharedTokenAccepted } from '../config.js'
import { modeFromStatuses, probesFor, sharedTokenRevokedInEnv } from '../web/access-mode-switch.js'

const SHARED = 'a'.repeat(64)
const req = (headers: Record<string, string | undefined> = {}) => ({ headers }) as unknown as http.IncomingMessage
const url = (path: string, query = '') => new URL(`http://127.0.0.1:3420${path}${query}`)

beforeAll(() => {
  process.env.NODE_ENV = 'test'
  initDatabase(':memory:')
})

describe('the gate with the shared token revoked (B3)', () => {
  it('the shared token in the header is no credential any more; accepted while not revoked', () => {
    const h = req({ authorization: `Bearer ${SHARED}` })
    expect(resolveAuth(h, url('/api/memories'), '/api/memories', 'GET', SHARED, false)).toEqual({ kind: 'none' })
    expect(resolveAuth(h, url('/api/memories'), '/api/memories', 'GET', SHARED, true)).toEqual({ kind: 'token' })
    expect(resolveAuth(h, url('/api/memories'), '/api/memories', 'GET', SHARED)).toEqual({ kind: 'token' })
  })

  it('the shared token in the SSE pane-stream query is no credential either', () => {
    const p = '/api/agents/murena/pane/stream'
    expect(resolveAuth(req(), url(p, `?token=${SHARED}`), p, 'GET', SHARED, false)).toEqual({ kind: 'none' })
    expect(resolveAuth(req(), url(p, `?token=${SHARED}`), p, 'GET', SHARED, true)).toEqual({ kind: 'token' })
  })

  it('an agent\'s own token and the owner\'s session are unchanged', () => {
    const own = createPrincipalToken(getDb(), 'murena', { now: Math.floor(Date.now() / 1000) })
    const r = resolveAuth(req({ authorization: `Bearer ${own.token}` }), url('/api/memories'), '/api/memories', 'GET', SHARED, false)
    expect(r).toMatchObject({ kind: 'token', principal: { actor: 'murena' } })
    const user = createDashboardUser('balazs', 'hash-nem-szamit')
    const sid = createSession({ userId: user.id, username: user.username })
    const s = resolveAuth(req({ cookie: `mv_session=${sid}` }), url('/api/memories'), '/api/memories', 'GET', SHARED, false)
    expect(s).toEqual({ kind: 'session', user: 'balazs' })
  })

  it('only `ki` revokes: unset, empty or another word keeps the shared token', () => {
    expect([sharedTokenAccepted(undefined), sharedTokenAccepted(''), sharedTokenAccepted('be'), sharedTokenAccepted('kikenyszerit')]).toEqual([true, true, true, true])
    expect([sharedTokenAccepted('ki'), sharedTokenAccepted(' KI ')]).toEqual([false, false])
  })
})

describe('the access-mode probes read the revocation (B3)', () => {
  it('a revoked shared token is expected to answer 401 in every mode', () => {
    for (const mode of ['naplo', 'legacy-szukitett', 'kikenyszerit'] as const) {
      expect(probesFor(mode, '2026-12-06', true)[0]).toMatchObject({ caller: 'L', expected: 401 })
      expect(probesFor(mode, '2026-12-06', false)[0]!.expected).not.toBe(401)
    }
  })

  it('a 401 is the revocation: the main agent\'s 403 is kikenyszerit, its 404 is the .env\'s naplo or legacy-szukitett', () => {
    expect(modeFromStatuses(401, 403)).toBe('kikenyszerit')
    expect(modeFromStatuses(401, 404, 'naplo')).toBe('naplo')
    expect(modeFromStatuses(401, 404, 'legacy-szukitett')).toBe('legacy-szukitett')
    expect(modeFromStatuses(401, 404, 'kikenyszerit')).toBeNull()
    expect(modeFromStatuses(401, 404)).toBeNull()
    // the unrevoked table is unchanged
    expect([modeFromStatuses(404, 404), modeFromStatuses(403, 404), modeFromStatuses(403, 403)]).toEqual(['naplo', 'legacy-szukitett', 'kikenyszerit'])
  })

  it('the .env reader: the last LEGACY_DASHBOARD_TOKEN line wins, a comment does not count', () => {
    expect(sharedTokenRevokedInEnv('ACCESS_MODE=naplo\nLEGACY_DASHBOARD_TOKEN=ki\n')).toBe(true)
    expect(sharedTokenRevokedInEnv('# LEGACY_DASHBOARD_TOKEN=ki\n')).toBe(false)
    expect(sharedTokenRevokedInEnv('LEGACY_DASHBOARD_TOKEN=ki\nLEGACY_DASHBOARD_TOKEN=be\n')).toBe(false)
    expect(sharedTokenRevokedInEnv('LEGACY_DASHBOARD_TOKEN="ki"\n')).toBe(true)
    expect(sharedTokenRevokedInEnv('')).toBe(false)
  })
})
