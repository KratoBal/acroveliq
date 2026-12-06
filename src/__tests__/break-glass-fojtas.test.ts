// The refused break-glass notices are throttled per caller (B61 follow-up; acrobot 67742): at most one notice per caller
// per 10 minutes, the attempts refused in between sent as ONE count when the window ends, and EVERY attempt in the
// config log. WHAT TURNS THIS RED: a notice per attempt (no throttle); a count that is lost when no further attempt
// comes; one caller's window silencing another caller; an attempt missing from the config log; a window that never
// reopens.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import type http from 'node:http'
import { Readable } from 'node:stream'
import { initDatabase, getDb } from '../db.js'
import { tryHandleAuth } from '../web/routes/auth.js'
import { BREAK_GLASS_NOTICE_WINDOW_MS, _resetBreakGlassThrottleForTest } from '../web/break-glass-throttle.js'
import { notifySecurityEvent } from '../notify.js'
import type { RouteContext } from '../web/routes/types.js'

// never the real transport (see auth-recovery.test.ts: a production checkout once sent real alerts from a test)
vi.mock('../notify.js', () => ({
  notifyChannel: vi.fn(async () => {}),
  notifyTelegram: vi.fn(async () => {}),
  notifySecurityEvent: vi.fn(async () => {}),
}))

async function reset(auth: RouteContext['auth'], username = 'alice'): Promise<number> {
  const req = Readable.from([Buffer.from(JSON.stringify({ username, new_password: 'uj-jelszo-12345' }))]) as unknown as http.IncomingMessage
  ;(req as unknown as { headers: Record<string, string> }).headers = {}
  let status = 0
  const res = { writeHead(s: number) { status = s; return this }, setHeader() {}, end() {} }
  await tryHandleAuth({ req, res: res as unknown as http.ServerResponse, path: '/api/auth/password', method: 'POST', url: new URL('http://127.0.0.1:3420/api/auth/password'), auth })
  return status
}

const WEB: RouteContext['auth'] = { kind: 'token', actor: 'webolvaso', project: 'acropora' }
const OTHER: RouteContext['auth'] = { kind: 'token', actor: 'masik', project: 'acropora' }
const notices = () => vi.mocked(notifySecurityEvent).mock.calls.map((c) => String(c[0]))
const denied = () => (getDb().prepare("SELECT actor FROM config_change_log WHERE key = 'security.break_glass_password_reset_denied' ORDER BY id").all() as Array<{ actor: string }>).map((r) => r.actor)

beforeAll(() => {
  process.env.NODE_ENV = 'test'
  initDatabase(':memory:')
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  _resetBreakGlassThrottleForTest()
  vi.mocked(notifySecurityEvent).mockClear()
  getDb().prepare('DELETE FROM config_change_log').run()
})

afterEach(() => {
  _resetBreakGlassThrottleForTest()
  vi.useRealTimers()
})

describe('break-glass notices: one per caller per window, the rest as a count', () => {
  it('BG-THROTTLE: three refusals in a window -> one notice now, one count of 2 when the window ends; all three logged', async () => {
    const codes = [await reset(WEB), await reset(WEB), await reset(WEB)]
    const now = notices()
    vi.advanceTimersByTime(BREAK_GLASS_NOTICE_WINDOW_MS)
    const after = notices()
    expect(codes, 'BG-THROTTLE codes').toEqual([403, 403, 403])
    expect(now.length, 'BG-THROTTLE first notice only').toBe(1)
    expect(now[0], 'BG-THROTTLE first notice text').toContain('"webolvaso" token')
    expect(after.length, 'BG-THROTTLE summary').toBe(2)
    expect(after[1], 'BG-THROTTLE summary count').toContain('további 2 jelszó-reset')
    expect(denied(), 'BG-THROTTLE every attempt in the config log').toEqual(['webolvaso', 'webolvaso', 'webolvaso'])
  })

  it('BG-THROTTLE-CALLERS: another caller in the same window gets its own notice', async () => {
    await reset(WEB)
    await reset(OTHER)
    expect(notices().length, 'BG-THROTTLE-CALLERS').toBe(2)
  })

  it('BG-THROTTLE-REOPEN: a window with no further attempt ends without a summary, and the next attempt is announced again', async () => {
    await reset(WEB)
    vi.advanceTimersByTime(BREAK_GLASS_NOTICE_WINDOW_MS)
    const quiet = notices().length
    await reset(WEB)
    expect([quiet, notices().length], 'BG-THROTTLE-REOPEN').toEqual([1, 2])
  })

  it('BG-THROTTLE-EDGE: an attempt one millisecond before the window ends is counted, not announced', async () => {
    await reset(WEB)
    vi.advanceTimersByTime(BREAK_GLASS_NOTICE_WINDOW_MS - 1)
    await reset(WEB)
    const inside = notices().length
    vi.advanceTimersByTime(1)
    expect([inside, notices().length, notices()[1] ?? ''], 'BG-THROTTLE-EDGE').toEqual([1, 2, expect.stringContaining('további 1 jelszó-reset')])
  })
})
