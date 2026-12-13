// scripts/fb-tukor.py (card 35d02676, task tartalom-b-s2): the flotta exporter that mirrors the Facebook page's posts into the TEST OS's content menu.
// WHAT TURNS THIS RED: a paging that is not walked to its end, or a page that is lost; the `next` address of a response followed (a remote answer would
// decide where the token goes); a PLAN that touches the OS; the OS address or the Facebook address not pinned (the live OS must not be reachable);
// an incomplete scheduled read that still discards vanished posts, or an incomplete published read that goes on; post text in the output; a batch
// above 20; a post that is in both lists not ending SENT; an http link sent; a second identical run that is not all `unchanged`; a refused token
// that is not named as the mirror list's job; a missing token file that starts a run; the post image (imageUrl) sent without FB_TUKOR_KEP=1,
// sent as null instead of absent when off, sent on a scheduled item, or sent when it is not https or longer than 2000 characters.
// The OS image step counts (#3477) not summed over the batches, a failed copy that leaves the run clean, an unknown image key dropped,
// or a line printed for an older OS that does not send the counts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'fb-tukor.py')

interface Graph {
  scheduled: unknown[] | 'error'
  /** The published listing: its pages, and the page index at which the server answers 500 (null: never). */
  published: { pages: unknown[][]; failAt: number | null }
  requests: { path: string; query: URLSearchParams }[]
}
let graph: Graph
let osLog: { path: string; auth: string | undefined; body: any }[]
let osStore: Map<string, string>
let osMode: 'ok' | 'deny'
let osExtraCounts: Record<string, number>
/** The `images` counts the stub OS answers per batch (acropora-os #3477); null: an older OS without the field. */
let osImages: Record<string, number> | null
let graphServer: Server
let osServer: Server
let graphUrl = ''
let osUrl = ''
let store = ''

const listen = (server: Server) =>
  new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

function handleGraph(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '', 'http://x')
  graph.requests.push({ path: url.pathname, query: url.searchParams })
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (url.pathname.endsWith('/scheduled_posts')) {
    if (graph.scheduled === 'error') return json(403, { error: { code: 10, message: 'a poszt-szöveg ne kerüljön ki' } })
    return json(200, { data: graph.scheduled })
  }
  if (url.pathname.endsWith('/published_posts')) {
    const { pages, failAt } = graph.published
    const index = url.searchParams.get('after') ? Number(url.searchParams.get('after')) : 0
    if (failAt === index) return json(500, { error: { code: 2 } })
    const last = index >= pages.length - 1
    // `next` points at a host that must NEVER be called: the script walks the cursor itself
    return json(200, { data: pages[index] ?? [], paging: last ? {} : { cursors: { after: String(index + 1) }, next: 'http://evil.invalid/steal?access_token=x' } })
  }
  json(404, {})
}

function handleOs(req: IncomingMessage, res: ServerResponse) {
  let raw = ''
  req.on('data', (chunk) => (raw += chunk))
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {}
    osLog.push({ path: req.url ?? '', auth: req.headers.authorization, body })
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (osMode === 'deny') return send(401, { message: 'Érvénytelen token.' })
    if (req.url === '/content/agent/mirror') {
      const counts: Record<string, number> = { created: 0, updated: 0, unchanged: 0, skipped_own: 0, failed: 0 }
      for (const item of body.items) {
        const fingerprint = JSON.stringify(item)
        if (!osStore.has(item.externalPostId)) counts.created += 1
        else if (osStore.get(item.externalPostId) === fingerprint) counts.unchanged += 1
        else counts.updated += 1
        osStore.set(item.externalPostId, fingerprint)
      }
      return send(201, { results: [], counts: { ...counts, ...osExtraCounts }, ...(osImages ? { images: osImages } : {}) })
    }
    if (req.url === '/content/agent/mirror/reconcile') return send(201, { complete: body.complete, discarded: 1 })
    send(404, {})
  })
}

beforeAll(async () => {
  graphServer = createServer(handleGraph)
  osServer = createServer(handleOs)
  graphUrl = await listen(graphServer)
  osUrl = await listen(osServer)
  store = mkdtempSync(join(tmpdir(), 'fb-tukor-'))
  writeFileSync(join(store, '.fb-page-token'), 'fb-token-proba\n')
  writeFileSync(join(store, '.fb-page-id'), '111\n')
  writeFileSync(join(store, '.stage-content-agent-token'), 'os-token-proba\n')
})
afterAll(() => {
  graphServer.close()
  osServer.close()
  rmSync(store, { recursive: true, force: true })
})

const post = (n: number, over: Record<string, unknown> = {}) => ({
  id: `111_${n}`,
  message: `Poszt ${n} titkos-szöveg\nmásodik sor`,
  created_time: '2026-12-01T10:00:00+0000',
  permalink_url: `https://www.facebook.com/111/posts/${n}`,
  ...over,
})
const sched = (n: number, over: Record<string, unknown> = {}) => ({
  id: `111_${n}`,
  message: `Ütemezett ${n}`,
  scheduled_publish_time: 1796000000 + n,
  permalink_url: `https://www.facebook.com/111/posts/${n}`,
  ...over,
})

function run(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      'python3',
      ['-B', SCRIPT, ...args],
      { env: { ...process.env, FB_TUKOR_STORE: store, FB_TUKOR_GRAPH_BASE: graphUrl, FB_TUKOR_OS_BASE: osUrl, ...env }, encoding: 'utf8' },
      (error, stdout) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout.trim() }),
    )
  })
}

const reset = () => {
  graph = { scheduled: [sched(900)], published: { pages: [[post(1), post(2)], [post(3)]], failAt: null }, requests: [] }
  osLog = []
  osStore = new Map()
  osMode = 'ok'
  osExtraCounts = {}
  osImages = null
}

describe('reading the Facebook page', () => {
  it('walks every page by its own cursor, never follows the `next` address, and says the read was complete', async () => {
    reset()
    const { code, out } = await run(['plan'])
    expect(code).toBe(0)
    expect(out).toContain('OLVASÁS: kiküldött 3 (teljes), ütemezett 1 (teljes)')
    const published = graph.requests.filter((r) => r.path.endsWith('/published_posts'))
    expect(published).toHaveLength(2)
    expect(published[1]!.query.get('after')).toBe('1')
    expect(published.every((r) => r.query.get('access_token') === 'fb-token-proba')).toBe(true)
    // the answer's `next` pointed at evil.invalid: nothing else than the stub was asked (the run finished with the full count above)
  })

  it('a plan never touches the OS, and prints no post text', async () => {
    reset()
    const { out } = await run(['plan'])
    expect(osLog).toHaveLength(0)
    expect(out).not.toContain('titkos-szöveg')
    expect(out).toContain('PLAN: az OS felé nem ment semmi')
  })

  it('a published read that breaks mid-way is a stop (exit 2) with the short code, and a scheduled read that breaks is said and exits 1', async () => {
    reset()
    graph.published.failAt = 1
    const broken = await run(['plan'])
    expect(broken.code).toBe(2)
    expect(broken.out).toContain('a kiküldött posztok olvasása elbukott: HTTP 500')
    reset()
    graph.scheduled = 'error'
    const partial = await run(['plan'])
    expect(partial.code).toBe(1)
    expect(partial.out).toContain('ütemezett 0 (HIÁNYOS: HTTP 403 (Graph kód 10))')
    expect(partial.out).not.toContain('titkos')
    expect(partial.out).not.toContain('ne kerüljön ki')
  })
})

describe('what is sent to the test OS', () => {
  it('maps the posts, sends scheduled first, drops an http link and a bad id (counted), and a post in both lists ends SENT', async () => {
    reset()
    graph.scheduled = [sched(7), sched(8)]
    graph.published = { pages: [[post(7), post(10, { permalink_url: 'http://x.example/p' }), post(11, { id: 'rossz id' }), post(12, { message: undefined })]], failAt: null }
    const { code, out } = await run(['apply'])
    const first = osLog.find((l) => l.path === '/content/agent/mirror')!.body
    expect(first.channel).toBe('FACEBOOK_POST')
    const byId = Object.fromEntries(first.items.map((i: any) => [i.externalPostId, i]))
    expect(byId['111_7'].state).toBe('SENT')
    expect(byId['111_8'].state).toBe('SCHEDULED')
    expect(byId['111_8'].at).toBe(new Date(1796000008 * 1000).toISOString().replace(/\.\d+Z$/, '.000Z'))
    expect(byId['111_10'].externalUrl).toBeNull()
    expect(byId['111_12'].title).toBe('(szöveg nélküli poszt)')
    expect(byId['111_12'].body).toBeNull()
    expect(byId['111_7'].title).toBe('Poszt 7 titkos-szöveg')
    expect(byId['111_11']).toBeUndefined()
    expect(out).toContain('nem tükrözhető: azonosító 1')
    expect(code).toBe(1)
    expect(osLog.every((l) => l.auth === 'Bearer os-token-proba')).toBe(true)
  })

  // acrobot 71572: the post image. Today's OS refuses an unknown key (forbidNonWhitelisted), so off means the key is ABSENT, not null.
  it('the image: published asks full_picture; FB_TUKOR_KEP=1 sends imageUrl on SENT only (https, at most 2000, else null); off, no key at all', async () => {
    const pics = () => {
      graph.scheduled = [sched(7)]
      graph.published = {
        pages: [[
          post(20, { full_picture: 'https://scontent.example/p20.jpg' }),
          post(21, { full_picture: 'http://scontent.example/p21.jpg' }),
          post(22, { full_picture: `https://scontent.example/${'x'.repeat(2000)}` }),
          post(23),
        ]],
        failAt: null,
      }
    }
    const items = () => osLog.filter((l) => l.path === '/content/agent/mirror').flatMap((l) => l.body.items)
    const image = (list: any[]) => Object.fromEntries(list.map((i) => [i.externalPostId, 'imageUrl' in i ? i.imageUrl : 'NINCS KULCS']))
    reset()
    pics()
    const on = await run(['apply'], { FB_TUKOR_KEP: '1' })
    const onImages = image(items())
    const fields = Object.fromEntries(graph.requests.map((r) => [r.path.split('/').pop(), r.query.get('fields')]))
    reset()
    pics()
    const off = await run(['apply'], { FB_TUKOR_KEP: '' })
    const offImages = image(items())
    reset()
    pics()
    await run(['apply'], { FB_TUKOR_KEP: 'true' })
    const notOne = image(items())
    expect({ fields, onImages, onLine: on.out.includes('KÉP (FB_TUKOR_KEP=1): 1 kiküldött posztnak'), offImages, offLine: off.out.includes('KÉP'), notOne }).toEqual({
      fields: { scheduled_posts: 'id,message,scheduled_publish_time,permalink_url', published_posts: 'id,message,created_time,permalink_url,full_picture' },
      onImages: { '111_7': 'NINCS KULCS', '111_20': 'https://scontent.example/p20.jpg', '111_21': null, '111_22': null, '111_23': null },
      onLine: true,
      offImages: { '111_7': 'NINCS KULCS', '111_20': 'NINCS KULCS', '111_21': 'NINCS KULCS', '111_22': 'NINCS KULCS', '111_23': 'NINCS KULCS' },
      offLine: false,
      notOne: { '111_7': 'NINCS KULCS', '111_20': 'NINCS KULCS', '111_21': 'NINCS KULCS', '111_22': 'NINCS KULCS', '111_23': 'NINCS KULCS' },
    })
  })

  // acrobot 71677/71678: the KÉP line counted every post with an image, but the OS copies only the row's (#acroporafriss, <= 60 days):
  // the line names both, so a run that copies 0 says why.
  it('the KÉP line also counts the Friss a boltból row members by the OS rule (whole-word tag, any case, at most 60 days, sent)', async () => {
    const graphTime = (daysAgo: number) =>
      new Date(Date.now() - daysAgo * 86_400_000).toISOString().replace(/\.\d+Z$/, '+0000')
    const pic = (n: number) => ({ full_picture: `https://scontent.xx.fbcdn.net/v/${n}_n.jpg` })
    reset()
    graph.scheduled = [sched(39, { message: '#acroporafriss ütemezett' })]
    graph.published = {
      pages: [[
        post(30, { ...pic(30), message: 'Friss halak #AcroporaFriss', created_time: graphTime(1) }),
        post(31, { ...pic(31), message: 'Megjöttek #acroporafriss, nézd', created_time: graphTime(59) }),
        post(32, { ...pic(32), message: '#acroporafrissé', created_time: graphTime(1) }),
        post(33, { ...pic(33), message: '#acroporafriss_2', created_time: graphTime(1) }),
        post(34, { ...pic(34), message: '#acroporafriss', created_time: graphTime(61) }),
        post(35, { message: '#acroporafriss kép nélkül', created_time: graphTime(1) }),
        post(36, { ...pic(36), message: 'nincs címke', created_time: graphTime(1) }),
      ]],
      failAt: null,
    }
    const { out } = await run(['plan'], { FB_TUKOR_KEP: '1' })
    expect(out).toContain('KÉP (FB_TUKOR_KEP=1): 6 kiküldött posztnak van küldhető képcíme; ebből a Friss a boltból sorba tartozik (#acroporafriss, legfeljebb 60 napos), ennek a képét másolja az OS: 2')
  })

  it('sends at most 20 items a request', async () => {
    reset()
    graph.scheduled = []
    graph.published = { pages: [Array.from({ length: 45 }, (_, i) => post(100 + i))], failAt: null }
    await run(['apply'])
    const sizes = osLog.filter((l) => l.path === '/content/agent/mirror').map((l) => l.body.items.length)
    expect(sizes).toEqual([20, 20, 5])
  })

  it('a second identical run is all unchanged (the idempotence through the whole path), and the reconcile carries the scheduled ids and complete true', async () => {
    reset()
    const first = await run(['apply'])
    expect(first.out).toContain('létrehozva 4, frissítve 0, változatlan 0')
    expect(first.code).toBe(0)
    const second = await run(['apply'])
    expect(second.out).toContain('létrehozva 0, frissítve 0, változatlan 4')
    const reconcile = osLog.filter((l) => l.path === '/content/agent/mirror/reconcile').pop()!.body
    expect(reconcile).toEqual({ channel: 'FACEBOOK_POST', complete: true, seenIds: ['111_900'] })
    expect(second.out).toContain('elvetve 1 (teljes olvasás után)')
  })

  it('an incomplete scheduled read skips the vanished-post discard and says why; the posts still go', async () => {
    reset()
    graph.scheduled = 'error'
    const { code, out } = await run(['apply'])
    expect(osLog.some((l) => l.path === '/content/agent/mirror')).toBe(true)
    expect(osLog.some((l) => l.path === '/content/agent/mirror/reconcile')).toBe(false)
    expect(out).toContain('kimaradt, mert az ütemezett olvasás nem volt teljes')
    expect(code).toBe(1)
  })

  it('a refused token is named as the mirror list\'s job, and stops the run (exit 2)', async () => {
    reset()
    osMode = 'deny'
    const { code, out } = await run(['apply'])
    expect(code).toBe(2)
    expect(out).toContain('ACROPORA_CONTENT_MIRROR_TOKEN_IDS')
  })
})

describe('the OS answer\'s outcomes', () => {
  it('a held-back post (a possible own twin) is counted and explained, and an outcome the script does not know is printed and makes the run unclean', async () => {
    reset()
    osExtraCounts = { skipped_possible_own: 2 }
    const known = await run(['apply'])
    expect(known.out).toContain('lehetséges saját miatt kihagyva 2')
    expect(known.out).toContain('MEGJEGYZÉS: 2 poszt kimaradt')
    expect(known.out).not.toContain('ISMERETLEN')
    reset()
    osExtraCounts = { brand_new_outcome: 3 }
    const unknown = await run(['apply'])
    expect(unknown.out).toContain('ISMERETLEN KIMENET az OS válaszában: brand_new_outcome 3')
    expect(unknown.code).toBe(1)
  })
})

// acrobot 71634, barracuda 71631: after FB_TUKOR_KEP=1 a copy that keeps failing must show in store/fb-tukor.log, not stay silent.
describe('the OS image step counts', () => {
  it('are summed over the batches and printed; a failed copy makes the run unclean and says where the reason is; an older OS prints nothing new', async () => {
    reset()
    graph.scheduled = []
    graph.published = { pages: [Array.from({ length: 45 }, (_, i) => post(200 + i))], failAt: null }
    osImages = { copied: 2, cleared: 1, failed: 0 }
    const clean = await run(['apply'])
    reset()
    osImages = { copied: 1, cleared: 0, failed: 1 }
    const failed = await run(['apply'])
    reset()
    const older = await run(['apply'])
    reset()
    osImages = { copied: 0, cleared: 0, failed: 0, brand_new: 2 }
    const odd = await run(['apply'])
    expect({
      clean: [clean.code, clean.out.includes('KÉPEK (OS): átmásolva 6, törölve 3, sikertelen 0'), clean.out.includes('KÉP-HIBA')],
      failed: [failed.code, failed.out.includes('KÉPEK (OS): átmásolva 1, törölve 0, sikertelen 1'), failed.out.includes('KÉP-HIBA: 1 poszt képe nem került át')],
      older: [older.code, older.out.includes('KÉPEK')],
      odd: [odd.code, odd.out.includes('ISMERETLEN KIMENET az OS válaszában: images.brand_new 2')],
    }).toEqual({
      clean: [0, true, false],
      failed: [1, true, true],
      older: [0, false],
      odd: [1, true],
    })
  })
})

describe('the pinned addresses and the files', () => {
  it('refuses the live OS address and any non-local Facebook address, and sends nothing', async () => {
    reset()
    const live = await run(['apply'], { FB_TUKOR_OS_BASE: 'https://api.acropora.hu' })
    expect(live.code).toBe(2)
    expect(live.out).toContain('FB_TUKOR_OS_BASE nem engedett')
    const other = await run(['plan'], { FB_TUKOR_GRAPH_BASE: 'https://graph.example.com/v21.0' })
    expect(other.code).toBe(2)
    expect(other.out).toContain('FB_TUKOR_GRAPH_BASE nem engedett')
    expect(osLog).toHaveLength(0)
  })

  it('without the Facebook or the OS token file nothing starts', async () => {
    reset()
    const empty = mkdtempSync(join(tmpdir(), 'fb-tukor-empty-'))
    const noFb = await run(['plan'], { FB_TUKOR_STORE: empty })
    expect(noFb.code).toBe(2)
    expect(noFb.out).toContain('nincs olvasható Facebook token')
    writeFileSync(join(empty, '.fb-page-token'), 'x')
    writeFileSync(join(empty, '.fb-page-id'), '111')
    const noOs = await run(['apply'], { FB_TUKOR_STORE: empty })
    expect(noOs.code).toBe(2)
    expect(noOs.out).toContain('nincs olvasható teszt OS gépi tartalom-token')
    rmSync(empty, { recursive: true, force: true })
  })

  it('reads a sample file instead of the network, and refuses an unknown argument', async () => {
    reset()
    const file = join(store, 'minta.json')
    writeFileSync(file, JSON.stringify({ scheduled: { posts: [], complete: true }, published: { posts: [post(5)], complete: true } }))
    const sample = await run(['plan', '--minta', file], { FB_TUKOR_GRAPH_BASE: 'http://127.0.0.1:1' })
    expect(sample.code).toBe(0)
    expect(sample.out).toContain('TÜKRÖZENDŐ: 1 tétel')
    expect(graph.requests).toHaveLength(0)
    const bad = await run(['plan', '--elles'])
    expect(bad.code).toBe(2)
  })
})
