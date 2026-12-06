// scripts/fb-calendar-sync.sh (task fb-naptar-lapozas, acrobot 67284): the Facebook lists read to their END, and an incomplete read never deletes.
// WHAT TURNS THIS RED: the scheduled posts or the campaigns read only up to the first page (the 101st post's calendar entry was DELETED as "its source is
// gone", with nothing failing); the `next` address of an answer followed; a read that broke on a LATER page still deleting entries it only failed to see; a
// failure on the FIRST page no longer stopping the run; a really vanished post no longer deleted after a COMPLETE read (the guard must not eat the rule);
// an incomplete read ending with exit 0 (the scheduler would not see it); an address override that is not pinned.
// The script runs in a copy of the tree (its ROOT is its own folder) against local stub servers for the Graph, the calendar and the Google token.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SOURCE = join(process.cwd(), 'scripts')

interface Edge {
  pages: unknown[][]
  /** The page index at which the Graph answers 500 (null: never). */
  failAt: number | null
}
let scheduled: Edge
let campaigns: Edge
let graphRequests: { path: string; query: URLSearchParams }[]
let events: Map<string, any>
let calendarCalls: { method: string; id?: string }[]
let probeAnswers: Map<string, unknown>
let graphServer: Server
let calServer: Server
let graphUrl = ''
let calUrl = ''
let root = ''

const listen = (server: Server) =>
  new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function listEdge(edge: Edge, url: URL, res: ServerResponse) {
  const index = url.searchParams.get('after') ? Number(url.searchParams.get('after')) : 0
  if (edge.failAt === index) return json(res, 500, { error: { code: 2, message: 'idegen szöveg' } })
  const last = index >= edge.pages.length - 1
  // `next` points at a host that must NEVER be called: the script walks the cursor itself
  json(res, 200, { data: edge.pages[index] ?? [], paging: last ? {} : { cursors: { after: String(index + 1) }, next: 'http://evil.invalid/steal?access_token=x' } })
}

function handleGraph(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '', 'http://x')
  graphRequests.push({ path: url.pathname, query: url.searchParams })
  if (url.pathname.endsWith('/scheduled_posts')) return listEdge(scheduled, url, res)
  if (url.pathname.endsWith('/campaigns')) return listEdge(campaigns, url, res)
  // the single-post probe of an orphan: /v21.0/<id>
  const id = url.pathname.split('/').pop() ?? ''
  if (probeAnswers.has(id)) return json(res, 200, probeAnswers.get(id))
  json(res, 404, {})
}

function handleCalendar(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '', 'http://x')
  let raw = ''
  req.on('data', (chunk) => (raw += chunk))
  req.on('end', () => {
    const id = url.pathname.split('/').pop()
    if (req.method === 'GET') {
      const exact = url.searchParams.get('privateExtendedProperty')
      const items = [...events.values()].filter((ev) => !exact || exact === `acropora_ref=${ev.extendedProperties.private.acropora_ref}`)
      return json(res, 200, { items })
    }
    calendarCalls.push({ method: req.method ?? '', id: req.method === 'POST' ? undefined : id })
    if (req.method === 'DELETE') {
      events.delete(id!)
      res.writeHead(204)
      return res.end()
    }
    const body = raw ? JSON.parse(raw) : {}
    if (req.method === 'POST') {
      const created = { id: `ev${events.size + 1000}`, ...body }
      events.set(created.id, created)
      return json(res, 200, created)
    }
    events.set(id!, { ...events.get(id!), ...body })
    return json(res, 200, events.get(id!))
  })
}

function handleToken(_req: IncomingMessage, res: ServerResponse) {
  json(res, 200, { access_token: 'g-token' })
}

let tokenServer: Server
let tokenUrl = ''

beforeAll(async () => {
  graphServer = createServer(handleGraph)
  calServer = createServer(handleCalendar)
  tokenServer = createServer(handleToken)
  graphUrl = await listen(graphServer)
  calUrl = await listen(calServer)
  tokenUrl = await listen(tokenServer)
  root = mkdtempSync(join(tmpdir(), 'fcs-'))
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
  mkdirSync(join(root, 'store'))
  copyFileSync(join(SOURCE, 'fb-calendar-sync.sh'), join(root, 'scripts', 'fb-calendar-sync.sh'))
  copyFileSync(join(SOURCE, 'lib', 'fb_graph.py'), join(root, 'scripts', 'lib', 'fb_graph.py'))
  for (const [name, value] of Object.entries({
    '.fb-page-token': 'fb-token-proba', '.fb-page-id': '111', '.fb-ad-account': 'act_222',
    '.yt-client-id': 'cid', '.yt-client-secret': 'csecret', '.gsuite-refresh-token': 'rtoken',
  }))
    writeFileSync(join(root, 'store', name), value + '\n')
})
afterAll(() => {
  graphServer.close()
  calServer.close()
  tokenServer.close()
  rmSync(root, { recursive: true, force: true })
})

const FUTURE = Math.floor(Date.now() / 1000) + 10 * 86400
const post = (n: number) => ({ id: `111_${n}`, message: `Ütemezett ${n}`, scheduled_publish_time: FUTURE + n * 60 })
const posts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => post(from + i))
const campaign = (n: number, over: Record<string, unknown> = {}) => ({
  id: `c${n}`, name: `Kampány ${n}`, effective_status: 'ACTIVE',
  start_time: new Date(Date.now() + 86400000).toISOString(), stop_time: new Date(Date.now() + 5 * 86400000).toISOString(), ...over,
})
const calendarEntry = (ref: string) => ({
  id: `old-${ref}`, summary: 'régi', start: { dateTime: new Date(FUTURE * 1000).toISOString() }, end: { dateTime: new Date(FUTURE * 1000).toISOString() },
  extendedProperties: { private: { acropora_ref: ref } },
})

const reset = () => {
  scheduled = { pages: [posts(1, 100), posts(101, 200), posts(201, 250)], failAt: null }
  campaigns = { pages: [Array.from({ length: 100 }, (_, i) => campaign(i + 1)), Array.from({ length: 20 }, (_, i) => campaign(101 + i))], failAt: null }
  graphRequests = []
  events = new Map()
  calendarCalls = []
  probeAnswers = new Map()
}

function run(mode: 'plan' | 'apply', env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(
      'bash',
      [join(root, 'scripts', 'fb-calendar-sync.sh'), mode],
      { env: { ...process.env, FCS_GRAPH_BASE: graphUrl, FCS_CAL_BASE: calUrl, FCS_GOOGLE_TOKEN_URL: tokenUrl, ...env }, encoding: 'utf8' },
      (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout.trim(), err: stderr.trim() }),
    )
  })
}

describe('reading the Facebook lists to their end', () => {
  it('reads 250 scheduled posts and 120 campaigns over their pages by our own cursor, and never follows the `next` address', async () => {
    reset()
    const { code, out } = await run('plan')
    expect(code).toBe(0)
    expect(out).toContain('forras: 250 idozitett poszt, 120 kampany')
    expect(out).toContain('olvasas: idozitett posztok TELJES, kampanyok TELJES')
    expect(out).toContain('letrehoz: 370')
    const scheduledPages = graphRequests.filter((r) => r.path.endsWith('/scheduled_posts'))
    expect(scheduledPages.map((r) => r.query.get('after'))).toEqual([null, '1', '2'])
    expect(graphRequests.every((r) => r.query.get('access_token') === 'fb-token-proba')).toBe(true)
  })

  it('the 101st and later posts keep their calendar entries: nothing is deleted, and a plan changes nothing', async () => {
    reset()
    for (const p of posts(1, 250)) events.set(`old-fbpost:${p.id}`, calendarEntry(`fbpost:${p.id}`))
    const { out } = await run('plan')
    expect(out).not.toContain('TOROL     fbpost:')
    expect(out).toMatch(/torol: 0/)
    expect(calendarCalls).toHaveLength(0)
  })
})

describe('an incomplete read never deletes', () => {
  it('a failure on a LATER page leaves every calendar entry alone, says the read was incomplete and exits 1; the pages that were read still count', async () => {
    reset()
    scheduled.failAt = 1
    for (const p of posts(1, 250)) events.set(`old-fbpost:${p.id}`, calendarEntry(`fbpost:${p.id}`))
    const { code, out } = await run('apply')
    expect(code).toBe(1)
    expect(out).toContain('olvasas: idozitett posztok HIANYOS (HTTP 500 (Graph kód 2))')
    expect(out).toContain('TOROL KIMARADT: 150 naptar-bejegyzes')
    expect(calendarCalls.filter((c) => c.method === 'DELETE')).toHaveLength(0)
    expect(out).not.toContain('idegen szöveg')
    expect(out).toContain('forras: 100 idozitett poszt')
  })

  it('an incomplete CAMPAIGN read blocks the deletion too, even though the posts were complete', async () => {
    reset()
    campaigns.failAt = 1
    events.set('old-gone', calendarEntry('fbpost:111_9999'))
    const { code, out } = await run('apply')
    expect(code).toBe(1)
    expect(out).toContain('kampanyok HIANYOS')
    expect(calendarCalls.filter((c) => c.method === 'DELETE')).toHaveLength(0)
  })

  it('a failure on the FIRST page stops the run as before (exit 1, nothing written)', async () => {
    reset()
    scheduled.failAt = 0
    const { code, err } = await run('apply')
    expect(code).toBe(1)
    expect(err).toContain('FAIL Graph olvasas elbukott')
    expect(calendarCalls).toHaveLength(0)
  })
})

describe('the rule that must survive the guard', () => {
  it('a post that is really gone after a COMPLETE read is still deleted, with the reason read from Facebook', async () => {
    reset()
    scheduled.pages = [posts(1, 3)]
    campaigns.pages = [[]]
    events.set('old-gone', calendarEntry('fbpost:111_777'))
    probeAnswers.set('111_777', { id: '111_777', is_published: true, created_time: '2026-12-01T10:00:00+0000' })
    const { code, out } = await run('apply')
    expect(code).toBe(0)
    expect(out).toContain('TOROL     fbpost:111_777')
    expect(out).toContain('MEGJELENT')
    expect(calendarCalls.filter((c) => c.method === 'DELETE')).toEqual([{ method: 'DELETE', id: 'old-fbpost:111_777' }])
  })
})

describe('the pinned addresses', () => {
  it('refuses an address that is neither the built-in one nor a local one, and sends nothing', async () => {
    reset()
    const { code, err } = await run('plan', { FCS_GRAPH_BASE: 'https://graph.example.com/v21.0' })
    expect(code).toBe(1)
    expect(err).toContain('FCS_GRAPH_BASE nem engedett')
    expect(graphRequests).toHaveLength(0)
  })
})
