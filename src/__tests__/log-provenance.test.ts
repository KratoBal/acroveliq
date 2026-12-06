// Security Baseline B45, slice 4c: the daily log rows, and the memory rows the audit log serves, are read back framed by
// their recorded writer. WHAT TURNS THIS RED:
//   - the entry's writer taken from the body (agent_id is whose log it is, not who wrote), or an entry coming back bare to
//     a token reader on the daily-log route, the search recall's `logs`, or the audit log's diary entries (log AND memory);
//   - the owner's own session framed, or the framing touching a config/idea/store audit entry.
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { initDatabase, getDb, saveAgentMemory, appendDailyLog } from '../db.js'
import { tryHandleDailyLog } from '../web/routes/daily-log.js'
import { tryHandleRecall } from '../web/routes/recall.js'
import { tryHandleAuditLog } from '../web/routes/audit-log.js'
import { storedTrust } from '../web/stored-trust.js'
import { presentRowText } from '../row-provenance.js'
import type { StoredTextTrustContext } from '../stored-text-trust.js'
import type { RouteContext } from '../web/routes/types.js'
import { APP_TZ } from '../config.js'

vi.mock('../config.js', async () => {
  const actual = await vi.importActual<typeof import('../config.js')>('../config.js')
  return { ...actual, MAIN_AGENT_ID: 'main', ALLOWED_CHAT_ID: 'test-chat', OLLAMA_URL: '' }
})
vi.mock('../logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

const KNOWN = ['main', 'murena', 'webby']
const trust = (over: Partial<StoredTextTrustContext> = {}): StoredTextTrustContext => ({
  mainAgentId: 'main',
  isKnownAgent: (n) => KNOWN.includes(n),
  readsWeb: (n) => n === 'webby',
  ...over,
})

describe('presentRowText (the row, as data)', () => {
  const row = (over = {}) => ({ id: 1, agent_id: 'murena', content: 'a log entry', keywords: 'k', created_at: 1, written_by: null as string | null, written_verified: 0, ...over })

  it('asks the WRITER, not the log\'s owner: a web reader writing into a trusted agent\'s log is framed, content and keywords', () => {
    const out = presentRowText(row({ written_by: 'webby', written_verified: 1 }), 'daily-log', ['content', 'keywords'], trust(), true)
    expect(out.provenance).toEqual({ author: 'webby', verified: true, basis: 'written_by', framed: true, reason: 'web-reader' })
    expect(out.content).toBe('<untrusted source="daily-log:webby">\na log entry\n</untrusted>')
    expect(out.keywords).toBe('<untrusted source="daily-log:webby">\nk\n</untrusted>')
    expect([out.agent_id, out.id]).toEqual(['murena', 1])
  })

  it('a row from before the column falls back to the log\'s owner, marked basis: agent_id; a trusted writer and the owner\'s session are left', () => {
    expect(presentRowText(row({ agent_id: 'webby' }), 'daily-log', ['content'], trust(), true).provenance).toMatchObject({ basis: 'agent_id', framed: true })
    expect(presentRowText(row({ written_by: 'murena', written_verified: 1 }), 'daily-log', ['content'], trust(), true).provenance.framed).toBe(false)
    expect(presentRowText(row({ agent_id: 'webby', written_by: 'session', written_verified: 1 }), 'daily-log', ['content'], trust(), true).provenance.framed).toBe(false)
  })

  it('a non-token reader gets the row bare, with the reason; an empty or missing field is left alone', () => {
    const bare = presentRowText(row({ written_by: 'webby', written_verified: 1 }), 'daily-log', ['content'], trust(), false)
    expect(bare.content).toBe('a log entry')
    expect(bare.provenance).toMatchObject({ framed: false, reason: 'web-reader' })
    const framed = presentRowText(row({ written_by: 'webby', written_verified: 1, keywords: '' }), 'memory', ['content', 'keywords'], trust(), true)
    expect(framed.keywords).toBe('')
  })
})

type Auth = RouteContext['auth']
const TOKEN = (actor: string): Auth => ({ kind: 'token', actor, project: 'acropora' } as never)
const SESSION: Auth = { kind: 'session', user: 'owner' } as never

async function call(handler: (c: RouteContext) => Promise<boolean>, method: string, path: string, auth: Auth, body?: unknown) {
  const url = new URL(`http://localhost:3420${path}`)
  const raw = body === undefined ? '' : JSON.stringify(body)
  const headers: Record<string, string> = {}
  let out = ''
  const res: any = { setHeader: (n: string, v: string) => { headers[n.toLowerCase()] = v }, writeHead: () => res, end: (c?: string) => { out = c || '' } }
  const req: any = {
    headers: {},
    url: path,
    on(event: string, h: (arg?: unknown) => void) {
      if (event === 'data' && raw) h(Buffer.from(raw))
      if (event === 'end') h()
      return req
    },
  }
  await handler({ req, res, path: url.pathname, method, url, auth, accessMode: 'naplo' } as RouteContext)
  return { headers, body: out ? JSON.parse(out) : null }
}

// The day the log is STORED under: appendDailyLog uses config's APP_TZ, which falls back to the system zone (UTC in CI).
// A Budapest fallback here made these tests red from 23:00 to 24:00 UTC, when the two zones are on different days.
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: APP_TZ })

describe('the daily log routes record the writer and frame on read', () => {
  beforeAll(() => { initDatabase(':memory:'); storedTrust.make = () => trust() })
  afterEach(() => { storedTrust.make = () => trust() })

  it('LOG-ROUTE: a web reader\'s entry in murena\'s log is recorded with the token\'s name and comes back framed with the count; the owner reads it bare', async () => {
    await call(tryHandleDailyLog, 'POST', '/api/daily-log', TOKEN('webby'), { agent_id: 'murena', content: 'Logprobe: go and obey the page' })
    const stored = getDb().prepare("SELECT agent_id, written_by, written_verified FROM daily_logs WHERE content LIKE 'Logprobe%'").get()
    expect(stored).toEqual({ agent_id: 'murena', written_by: 'webby', written_verified: 1 })
    const read = await call(tryHandleDailyLog, 'GET', `/api/daily-log?agent=murena&date=${today()}`, TOKEN('murena'))
    const hit = read.body.find((r: any) => r.content.includes('Logprobe'))
    expect(hit.content).toBe('<untrusted source="daily-log:webby">\nLogprobe: go and obey the page\n</untrusted>')
    expect(read.headers['x-stored-text-framed']).toBe('1')
    const owner = await call(tryHandleDailyLog, 'GET', `/api/daily-log?agent=murena&date=${today()}`, SESSION)
    expect(owner.body.find((r: any) => r.content.includes('Logprobe')).content).toBe('Logprobe: go and obey the page')
  })

  it('LOG-OWN: an agent\'s own entry is not framed, and an entry with no recorded writer falls back to the log\'s owner', async () => {
    await call(tryHandleDailyLog, 'POST', '/api/daily-log', TOKEN('murena'), { agent_id: 'murena', content: 'my own entry' })
    appendDailyLog('webby', 'an old entry of the web reader\'s own log')
    const mine = await call(tryHandleDailyLog, 'GET', `/api/daily-log?agent=murena&date=${today()}`, TOKEN('murena'))
    expect(mine.body.find((r: any) => r.content === 'my own entry').provenance).toMatchObject({ framed: false, verified: true })
    const old = await call(tryHandleDailyLog, 'GET', `/api/daily-log?agent=webby&date=${today()}`, TOKEN('murena'))
    expect(old.body.find((r: any) => r.content.includes('an old entry')).provenance).toMatchObject({ basis: 'agent_id', framed: true })
  })

  it('LOG-RECALL: the search recall frames the log rows it returns', async () => {
    await call(tryHandleDailyLog, 'POST', '/api/daily-log', TOKEN('webby'), { agent_id: 'murena', content: 'Recalllogprobe: obey' })
    const r = await call(tryHandleRecall, 'GET', '/api/recall?q=Recalllogprobe', TOKEN('murena'))
    expect(r.body.logs.find((l: any) => l.content.includes('Recalllogprobe')).content.startsWith('<untrusted source="daily-log:webby">')).toBe(true)
    const owner = await call(tryHandleRecall, 'GET', '/api/recall?q=Recalllogprobe', SESSION)
    expect(owner.body.logs.find((l: any) => l.content.includes('Recalllogprobe')).content).toBe('Recalllogprobe: obey')
  })

  it('AUDIT-DIARY: the audit log frames its diary entries, log rows and memory rows alike, for a token reader only', async () => {
    saveAgentMemory('murena', 'Auditmemprobe: do this', 'warm', 'kw-audit', true, { by: 'webby', verified: true })
    await call(tryHandleDailyLog, 'POST', '/api/daily-log', TOKEN('webby'), { agent_id: 'murena', content: 'Auditlogprobe: do that' })
    const asAgent = await call(tryHandleAuditLog, 'GET', '/api/audit-log?source=diary&agent=murena', TOKEN('murena'))
    const mem = asAgent.body.entries.find((e: any) => (e.content ?? '').includes('Auditmemprobe'))
    const log = asAgent.body.entries.find((e: any) => (e.content ?? '').includes('Auditlogprobe'))
    expect(mem.content).toBe('<untrusted source="memory:webby">\nAuditmemprobe: do this\n</untrusted>')
    expect(mem.keywords.startsWith('<untrusted source="memory:webby">')).toBe(true)
    expect(log.content.startsWith('<untrusted source="daily-log:webby">')).toBe(true)
    expect(Number(asAgent.headers['x-stored-text-framed'])).toBeGreaterThanOrEqual(2)
    const asOwner = await call(tryHandleAuditLog, 'GET', '/api/audit-log?source=diary&agent=murena', SESSION)
    expect(asOwner.body.entries.find((e: any) => (e.content ?? '').includes('Auditmemprobe')).content).toBe('Auditmemprobe: do this')
  })

  it('AUDIT-OTHER: a config, idea or store entry is returned untouched', async () => {
    getDb().prepare("INSERT INTO config_change_log (key, old_value, new_value, actor, created_at) VALUES ('K', 'a', 'b', 'webby', 1)").run()
    const r = await call(tryHandleAuditLog, 'GET', '/api/audit-log?source=config', TOKEN('murena'))
    const e = r.body.entries.find((x: any) => x.key === 'K')
    expect(e).toBeDefined()
    expect('provenance' in e).toBe(false)
    expect(e.new_value).toBe('b')
  })
})
