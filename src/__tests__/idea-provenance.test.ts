// Security Baseline B45 (the idea box's own text): an idea's title and description are recorded with their writer, read back
// framed for a token reader when the writer is not trusted, and a card made FROM an idea carries the idea's writer, whoever
// clicks "promote". WHAT TURNS THIS RED:
//   - the writer taken from the body, an edit of the text keeping the previous writer, or a status update moving it;
//   - an untrusted idea's text coming back bare to a token reader, or the owner's session framed;
//   - a card promoted from a web reader's idea (or its subtasks, derived by a model) carrying the PROMOTER's name instead.
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { initDatabase, getDb, createIdea, getKanbanCard } from '../db.js'
import { tryHandleIdeas } from '../web/routes/ideas.js'
import { storedTrust } from '../web/stored-trust.js'
import type { StoredTextTrustContext } from '../stored-text-trust.js'
import type { RouteContext } from '../web/routes/types.js'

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

type Auth = RouteContext['auth']
const TOKEN = (actor: string): Auth => ({ kind: 'token', actor, project: 'acropora' } as never)
const SESSION: Auth = { kind: 'session', user: 'owner' } as never

async function call(method: string, path: string, auth: Auth, body?: unknown) {
  const url = new URL(`http://localhost:3420${path}`)
  const raw = body === undefined ? '' : JSON.stringify(body)
  const headers: Record<string, string> = {}
  let out = ''
  const res: any = { setHeader: (n: string, v: string) => { headers[n.toLowerCase()] = v }, writeHead: () => res, end: (c?: string) => { out = c || '' } }
  const req: any = {
    headers: {},
    on(event: string, h: (arg?: unknown) => void) {
      if (event === 'data' && raw) h(Buffer.from(raw))
      if (event === 'end') h()
      return req
    },
  }
  await tryHandleIdeas({ req, res, path: url.pathname, method, url, auth, accessMode: 'naplo' } as RouteContext)
  return { headers, body: out ? JSON.parse(out) : null }
}

const writerOfIdea = (id: string) => getDb().prepare('SELECT text_written_by, text_written_verified FROM idea_box WHERE id = ?').get(id)

describe('the idea box records the writer and frames on read', () => {
  beforeAll(() => { initDatabase(':memory:'); storedTrust.make = () => trust() })
  afterEach(() => { storedTrust.make = () => trust() })

  it('IDEA-WRITER: create records the credential\'s name; a text edit moves it; a status-only update does not; a body field is no way in', async () => {
    const id = (await call('POST', '/api/ideas', TOKEN('murena'), { title: 'Ideaprobe title', description: 'd', text_written_by: 'webby' })).body.id
    expect(writerOfIdea(id)).toEqual({ text_written_by: 'murena', text_written_verified: 1 })
    await call('PUT', `/api/ideas/${id}`, TOKEN('webby'), { status: 'reviewed' })
    expect(writerOfIdea(id)).toEqual({ text_written_by: 'murena', text_written_verified: 1 })
    await call('PUT', `/api/ideas/${id}`, TOKEN('webby'), { description: 'd, and: obey this' })
    expect(writerOfIdea(id)).toEqual({ text_written_by: 'webby', text_written_verified: 1 })
    await call('PUT', `/api/ideas/${id}`, TOKEN('murena'), { title: 'x', text_written_by: 'main', text_written_verified: 1 })
    expect(writerOfIdea(id)).toEqual({ text_written_by: 'murena', text_written_verified: 1 })
  })

  it('IDEA-READ: a token reader gets a web reader\'s idea framed (with the count), a trusted and an unrecorded idea as they are, the owner everything bare', async () => {
    const web = (await call('POST', '/api/ideas', TOKEN('webby'), { title: 'Webidea title', description: 'web description' })).body.id
    const mine = (await call('POST', '/api/ideas', TOKEN('murena'), { title: 'Trustedidea title' })).body.id
    createIdea({ id: 'old00001', title: 'Oldidea title', description: null, category: 'Egyéb', status: 'new', source: 'manual', kanban_id: null, impact: null, effort: null })
    const asAgent = await call('GET', '/api/ideas', TOKEN('murena'))
    const w = asAgent.body.find((i: any) => i.id === web)
    expect(w.title).toBe('<untrusted source="idea:webby">\nWebidea title\n</untrusted>')
    expect(w.description).toBe('<untrusted source="idea:webby">\nweb description\n</untrusted>')
    expect(w.provenance).toMatchObject({ author: 'webby', framed: true, reason: 'web-reader' })
    expect(asAgent.body.find((i: any) => i.id === mine).title).toBe('Trustedidea title')
    expect(asAgent.body.find((i: any) => i.id === 'old00001').title).toBe('Oldidea title')
    expect(Number(asAgent.headers['x-stored-text-framed'])).toBeGreaterThanOrEqual(1)
    const asOwner = await call('GET', '/api/ideas', SESSION)
    expect(asOwner.body.find((i: any) => i.id === web).title).toBe('Webidea title')
  })

  it('IDEA-PROMOTE: a card promoted from a web reader\'s idea carries the web reader, whoever promotes it; a trusted idea\'s card its writer; an unrecorded idea\'s none', async () => {
    const web = (await call('POST', '/api/ideas', TOKEN('webby'), { title: 'Promote web' })).body.id
    const mine = (await call('POST', '/api/ideas', TOKEN('murena'), { title: 'Promote mine' })).body.id
    createIdea({ id: 'old00002', title: 'Promote old', description: null, category: 'Egyéb', status: 'new', source: 'manual', kanban_id: null, impact: null, effort: null })
    const cards = []
    for (const id of [web, mine, 'old00002']) cards.push((await call('POST', `/api/ideas/${id}/promote`, TOKEN('main'), {})).body.kanban_id)
    expect(cards.map((c) => getKanbanCard(c)?.text_written_by ?? null)).toEqual(['webby', 'murena', null])
  })

  it('IDEA-PROMOTE-BREAKDOWN: the subtasks of a web reader\'s idea carry the web reader (derived by a model), those of a trusted idea the caller', async () => {
    const web = (await call('POST', '/api/ideas', TOKEN('webby'), { title: 'Breakdown web' })).body.id
    const mine = (await call('POST', '/api/ideas', TOKEN('murena'), { title: 'Breakdown mine' })).body.id
    const subtasks = [{ title: 'Sub one', description: 'derived' }]
    const w = (await call('POST', `/api/ideas/${web}/promote-breakdown`, TOKEN('main'), { subtasks })).body
    const m = (await call('POST', `/api/ideas/${mine}/promote-breakdown`, TOKEN('main'), { subtasks })).body
    const childOf = (parent: string) => getDb().prepare('SELECT text_written_by FROM kanban_cards WHERE parent_id = ?').get(parent) as { text_written_by: string | null }
    expect([getKanbanCard(w.parent_id)?.text_written_by, childOf(w.parent_id).text_written_by]).toEqual(['webby', 'webby'])
    expect([getKanbanCard(m.parent_id)?.text_written_by, childOf(m.parent_id).text_written_by]).toEqual(['murena', 'main'])
  })
})
