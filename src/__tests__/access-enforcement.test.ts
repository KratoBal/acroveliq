// The access check at the dispatcher (acrovelIQ P0-1, PR 3b), run through a
// real HTTP server with the same accessGate web.ts calls. WHAT TURNS THIS RED:
//   - the setting has a position where the shared token keeps full rights
//     while the check enforces, or a typo in it opens instead of closing;
//   - in `naplo` a request is denied, or a would-be denial is not logged;
//   - enforced, an agent token schedules on the main agent, decides an
//     approval (with any resolved_by), reads another agent's messages or
//     changes another agent's card or memory; the shared token reaches a
//     critical route; an unruled route stays open to a token;
//   - the owner is taken from the wrong place (a body field the handler then
//     cannot read again, a path value, a record);
//   - a value from a request (an owner from a body) reaches the denial log;
//   - a failing check opens where it should close, or locks out the session;
//   - web.ts stops calling the gate after the auth gate and before the handlers.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'
import Database from 'better-sqlite3'
import { initDatabase, getDb } from '../db.js'
import { PROBE_UNRULED_PATH, probesFor } from '../web/access-mode-switch.js'
import { readBody } from '../web/http-helpers.js'
import {
  ACCESS_MODES, accessGate, accessSettingsProblems, callerOf, enforces, ensureAccessDecisionSchema, NO_ENFORCED_GROUPS, parseAccessMode, parseEnforcedGroups, scheduleAgentFrom,
  SECRET_ID_MISSING, SECRET_ID_ODD,
  type AccessMode, type CallerSource, type EnforcedGroups, type OwnerDeps,
} from '../web/access-enforcement.js'
import { ACCESS_GROUP_NAMES } from '../web/route-access.js'

const root = mkdtempSync(join(tmpdir(), 'access-enforcement-'))
const tasksDir = join(root, 'scheduled-tasks')
const principal = (actor: string, project = 'acropora') => ({ id: 1, project, actor })

const S: CallerSource = { kind: 'session', user: 'balazs' }
const A: CallerSource = { kind: 'token', principal: principal('acrobot') }
const G: CallerSource = { kind: 'token', principal: principal('murena') }
const G2: CallerSource = { kind: 'token', principal: principal('nautilus') }
const G3: CallerSource = { kind: 'token', principal: principal('polip') }
const L: CallerSource = { kind: 'token' }
const D: CallerSource = { kind: 'device', device: 'telefon' }

let server: Server
let port = 0
let mode: AccessMode = 'naplo'
let groups: EnforcedGroups = NO_ENFORCED_GROUPS
let auth: CallerSource = L
let failDb = false
let deps: OwnerDeps

beforeAll(async () => {
  initDatabase(':memory:')
  const db = getDb()
  db.prepare("INSERT INTO kanban_cards (id, title, assignee, created_at, updated_at) VALUES ('c-murena', 'x', 'murena', 0, 0), ('c-nautilus', 'x', 'nautilus', 0, 0)").run()
  // 17 delivered (the recipient closes it), 18 pending to another agent, 19 pending from nautilus to murena
  db.prepare("INSERT INTO agent_messages (id, from_agent, to_agent, content, created_at, status, delivered_at) VALUES (17, 'nautilus', 'murena', 'x', 0, 'delivered', 0)").run()
  db.prepare("INSERT INTO agent_messages (id, from_agent, to_agent, content, created_at) VALUES (18, 'nautilus', 'acrobot', 'x', 0), (19, 'nautilus', 'murena', 'x', 0)").run()
  db.prepare("INSERT INTO memories (id, chat_id, content, sector, agent_id, category, created_at, accessed_at) VALUES (5, 'c', 'x', 'semantic', 'murena', 'warm', 0, 0), (6, 'c', 'x', 'semantic', 'nautilus', 'warm', 0, 0)").run()
  for (const [name, agent] of [['murena-feladat', 'murena'], ['fo-feladat', undefined]] as const) {
    mkdirSync(join(tasksDir, name), { recursive: true })
    writeFileSync(join(tasksDir, name, 'task-config.json'), JSON.stringify(agent ? { agent } : {}))
  }
  const realDeps: OwnerDeps = { db, mainAgent: 'acrobot', scheduleAgent: scheduleAgentFrom(tasksDir, 'acrobot') }
  deps = {
    get db() {
      if (failDb) throw new Error('the database is gone')
      return realDeps.db
    },
    mainAgent: realDeps.mainAgent,
    scheduleAgent: realDeps.scheduleAgent,
  }
  // the gate, then a handler that reads the body itself: the request reached it
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    void (async () => {
      if (await accessGate({ auth, method: req.method ?? 'GET', path: url.pathname, url, req, res }, mode, deps, groups)) return
      const body = (await readBody(req)).toString()
      // ?valasz=404: a path no handler serves, as the dashboard answers it
      res.writeHead(url.searchParams.get('valasz') === '404' ? 404 : 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ handled: true, body }))
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server?.close()
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  getDb().prepare('DELETE FROM access_decisions').run()
  failDb = false
  groups = NO_ENFORCED_GROUPS
})

async function call(as: CallerSource, method: string, path: string, body?: unknown): Promise<{ status: number; body: string }> {
  auth = as
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, body: await res.text() }
}

describe('access enforcement: the setting', () => {
  it('ACCESS-MODE: three positions, naplo by default, a typo enforces; no enforcing position leaves the shared token unchecked', () => {
    const parsed = [undefined, '', 'naplo', ' NAPLO ', 'legacy-szukitett', 'kikenyszerit', 'kikényszerít', 'off'].map((raw) => {
      const p = parseAccessMode(raw)
      return [p.mode, p.problem !== null]
    })
    const table = ACCESS_MODES.map((m) => (['S', 'A', 'G', 'L', 'D', 'F'] as const).map((c) => enforces(m, c)))
    expect([parsed, table], 'ACCESS-MODE').toEqual([
      [['naplo', false], ['naplo', false], ['naplo', false], ['naplo', false], ['legacy-szukitett', false], ['kikenyszerit', false], ['kikenyszerit', true], ['kikenyszerit', true]],
      [
        [false, false, false, false, false, false], // naplo: logs only
        [false, false, false, true, false, false], // legacy-szukitett: the shared token
        [true, true, true, true, true, true], // kikenyszerit: everyone, the shared token held to its column
      ],
    ])
  })

  it('ACCESS-CALLER: the column comes from the credential, never from the request', () => {
    expect(
      [S, A, G, L, D, { kind: 'federation', peer: 'tars' } as CallerSource, { kind: 'token', principal: principal('acrobot', 'masik') } as CallerSource, { kind: 'none' } as CallerSource]
        .map((c) => callerOf(c, 'acrobot')),
      'ACCESS-CALLER',
    ).toEqual([
      { column: 'S', name: 'session:balazs' },
      { column: 'A', name: 'acrobot' },
      { column: 'G', name: 'murena' },
      { column: 'L', name: 'legacy' },
      { column: 'D', name: 'device:telefon' },
      { column: 'F', name: 'tars' },
      { column: 'G', name: 'masik/acrobot' }, // another project's main agent owns nothing here
      null,
    ])
  })
})

describe('access enforcement: through the gate', () => {
  it('ACCESS-NAPLO: nothing is denied, every would-be denial is logged, the handler still reads the body', async () => {
    mode = 'naplo'
    const r = await call(L, 'POST', '/api/schedules', { agent: 'acrobot', prompt: 'x' })
    const log = getDb().prepare('SELECT actor, method, path, outcome, mode FROM access_decisions').all()
    expect([r.status, JSON.parse(r.body).body, log], 'ACCESS-NAPLO').toEqual([
      200,
      JSON.stringify({ agent: 'acrobot', prompt: 'x' }),
      [{ actor: 'legacy', method: 'POST', path: '/api/schedules', outcome: 'would-deny', mode: 'naplo' }],
    ])
  })

  it('ACCESS-UNKNOWN-FAMILY: a route no rule answers is logged with its family, never with a value from the path', async () => {
    mode = 'naplo'
    await call(G, 'GET', '/api/kanban/ckz9x0abc123def456')
    await call(G, 'GET', '/api/Zm9vYmFyYmF6cXV4MTIzNDU2/x')
    const log = getDb().prepare('SELECT actor, method, path, outcome FROM access_decisions ORDER BY path').all()
    expect(log, 'ACCESS-UNKNOWN-FAMILY').toEqual([
      { actor: 'murena', method: 'GET', path: ':ismeretlen', outcome: 'would-deny' },
      { actor: 'murena', method: 'GET', path: ':ismeretlen /api/kanban', outcome: 'would-deny' },
    ])
  })

  it('ACCESS-UNKNOWN-ANSWER: a let-through call on a route no rule answers counts its 404 answers, and only those', async () => {
    // barracuda's CHANGES on #319: whether such a call was a 404 is measured here, not inferred from the route inventory
    mode = 'naplo'
    await call(G, 'GET', '/api/kanban/x/y?valasz=404')
    await call(G, 'GET', '/api/kanban/x/z?valasz=404')
    await call(G, 'GET', '/api/tasks/x/y') // a handler answered: 200
    await call(G, 'GET', '/api/kanban') // a rule answers: not logged at all
    await new Promise((resolve) => setTimeout(resolve, 50)) // the finish events
    const log = getDb().prepare('SELECT path, count, not_found FROM access_decisions ORDER BY path').all()
    mode = 'kikenyszerit'
    await call(G, 'GET', '/api/kanban/x/q?valasz=404') // enforced: the gate answers, nothing to measure
    const denied = getDb().prepare("SELECT path, count, not_found FROM access_decisions WHERE outcome = 'denied'").all()
    expect([log, denied], 'ACCESS-UNKNOWN-ANSWER').toEqual([
      [{ path: ':ismeretlen /api/kanban', count: 2, not_found: 2 }, { path: ':ismeretlen /api/tasks', count: 1, not_found: 0 }],
      [{ path: ':ismeretlen /api/kanban', count: 1, not_found: 0 }],
    ])
  })

  it('ACCESS-ENFORCED: the brief\'s cases, caller by caller, as status codes', async () => {
    mode = 'kikenyszerit'
    const cases: Array<[CallerSource, string, string, unknown, number]> = [
      // a schedule on the main agent with an agent token; its own; the session for anyone
      [G, 'POST', '/api/schedules', { agent: 'acrobot' }, 403],
      [G, 'POST', '/api/schedules', {}, 403], // a missing agent is the main agent's
      [G, 'POST', '/api/schedules', { agent: 'murena' }, 200],
      [S, 'POST', '/api/schedules', { agent: 'acrobot' }, 200],
      [G, 'PUT', '/api/schedules/murena-feladat', { prompt: 'x' }, 200],
      [G, 'PUT', '/api/schedules/murena-feladat', { prompt: 'x', agent: 'acrobot' }, 403], // moving its task to the main agent
      [G, 'POST', '/api/schedules/fo-feladat/run', undefined, 403], // a task without an agent is the main agent's
      [A, 'POST', '/api/schedules/fo-feladat/run', undefined, 200],
      // an approval decided with an agent token, whatever resolved_by says
      [A, 'PATCH', '/api/approvals/42', { status: 'approved', resolved_by: 'balazs' }, 403],
      [G, 'PATCH', '/api/approvals/42', { status: 'approved', resolved_by: 'murena' }, 403],
      [S, 'PATCH', '/api/approvals/42', { status: 'approved' }, 200],
      // the shared token on critical routes; an unruled route with a token
      [L, 'POST', '/api/agents/murena/restart', undefined, 403],
      [L, 'POST', '/api/schedules', { agent: 'murena' }, 403],
      [A, 'GET', '/api/nincs-ilyen', undefined, 403],
      [S, 'GET', '/api/nincs-ilyen', undefined, 200],
      // messages: read own (query), one message by either party, closed by the recipient
      [G, 'GET', '/api/messages?agent=nautilus', undefined, 403],
      [G, 'GET', '/api/messages?agent=murena', undefined, 200],
      [G, 'GET', '/api/messages/17', undefined, 200],
      [G, 'GET', '/api/messages/18', undefined, 403],
      [G, 'PUT', '/api/messages/17', { status: 'done' }, 200],
      [G2, 'PUT', '/api/messages/17', { status: 'done' }, 403], // the sender does not close a DELIVERED message
      // a PENDING message: its sender may withdraw it (acrobot 34258), the recipient may close it, a third agent not
      [G2, 'PUT', '/api/messages/19', { status: 'done' }, 200],
      [G, 'PUT', '/api/messages/19', { status: 'done' }, 200],
      [G3, 'PUT', '/api/messages/19', { status: 'done' }, 403],
      [G3, 'PUT', '/api/messages/18', { status: 'done' }, 403], // pending, but neither its sender nor its recipient
      [G, 'PUT', '/api/messages/99', { status: 'done' }, 403], // no such message: no owner
      // cards and memories: own only; moving a memory to another writer is not own
      [G, 'POST', '/api/kanban/c-murena/move', { status: 'done' }, 200],
      [G, 'POST', '/api/kanban/c-nautilus/move', { status: 'done' }, 403],
      [G, 'POST', '/api/kanban/c-murena/measure', { result: 'OK' }, 200], // the card's own measurement
      [G, 'POST', '/api/kanban/c-nautilus/measure', { result: 'OK' }, 403], // another agent's card: its basis is not mine to overwrite
      [A, 'POST', '/api/kanban/c-nautilus/measure', { result: 'OK' }, 200], // the main agent measures any card (the check before issuing)
      [G, 'PUT', '/api/kanban/c-murena', { title: 'uj cim' }, 200],
      [G, 'PUT', '/api/kanban/c-murena', { assignee: 'acrobot' }, 200], // the escalation to the main agent
      [G, 'PUT', '/api/kanban/c-murena', { assignee: 'nautilus' }, 403], // handing it to another agent
      [G, 'PUT', '/api/kanban/c-murena', { assignee: null }, 403], // dropping it
      [A, 'PUT', '/api/kanban/c-murena', { assignee: 'nautilus' }, 200], // the main agent assigns
      [G, 'DELETE', '/api/kanban/c-murena/labels/c-nautilus', undefined, 200], // two parameters: the card is :id
      [G, 'DELETE', '/api/kanban/c-nautilus/labels/c-murena', undefined, 403],
      [G, 'POST', '/api/memories', { agent_id: 'murena', content: 'x' }, 200],
      [G, 'POST', '/api/memories', { agent_id: 'acrobot', category: 'shared', content: 'x' }, 403],
      [G, 'PUT', '/api/memories/5', { content: 'y' }, 200],
      [G, 'PUT', '/api/memories/5', { content: 'y', agent_id: 'nautilus' }, 403],
      [G, 'DELETE', '/api/memories/6', undefined, 403],
      // a session read from the path; a device reads, but does not administer
      [G, 'GET', '/api/agents/nautilus/conversation', undefined, 403],
      [G, 'GET', '/api/agents/murena/conversation', undefined, 200],
      [D, 'GET', '/api/agents/murena/conversation', undefined, 200],
      [D, 'POST', '/api/settings', {}, 403],
      // an agent's own voice directive: the owner is the agent query parameter
      [A, 'GET', '/api/voice/directive?agent=acrobot', undefined, 200],
      [A, 'GET', '/api/voice/directive?agent=murena', undefined, 403],
      [G, 'GET', '/api/voice/directive?agent=murena', undefined, 200],
      [G, 'GET', '/api/voice/directive?agent=nautilus', undefined, 403],
      [G, 'GET', '/api/voice/directive', undefined, 403], // no owner named
      [L, 'GET', '/api/voice/directive?agent=murena', undefined, 403],
      [D, 'GET', '/api/voice/directive?agent=murena', undefined, 403],
      // outside the API: not checked
      [L, 'GET', '/index.html', undefined, 200],
      [L, 'GET', '/kepek/logo.png', undefined, 200], // no rule, but not the API
    ]
    const wrong: string[] = []
    for (const [as, method, path, body, expected] of cases) {
      const r = await call(as, method, path, body)
      if (r.status !== expected) wrong.push(`${callerOf(as, 'acrobot')?.column} ${method} ${path}: ${r.status}, expected ${expected}`)
    }
    expect(wrong, 'ACCESS-ENFORCED').toEqual([])
  })

  it('ACCESS-PREFLIGHT-1023: the three shapes the 2026-10-23 preflight listed get a 403 enforced, the control call too, and the main agent\'s fixed routes a 200', async () => {
    mode = 'kikenyszerit'
    // a DELIVERED message murena sent to nautilus: murena (the sender) does not close it
    getDb().prepare("INSERT OR REPLACE INTO agent_messages (id, from_agent, to_agent, content, created_at, status, delivered_at) VALUES (20, 'murena', 'nautilus', 'x', 0, 'delivered', 0)").run()
    const reads = ['access-decisions', 'request-actors', 'uzenet-ablak', 'uzenet', 'tool-log-osszesito', 'tool-log-minta', 'kartya-letrehozas', 'legacy-hivok', 'access-beallitasok']
    const cases: Array<[string, CallerSource, string, string, number]> = [
      ['murena moves nautilus\'s card (kanban-card-change)', G, 'POST', '/api/kanban/c-nautilus/move', 403],
      ['murena closes the delivered message it sent (message-state)', G, 'PUT', '/api/messages/20', 403],
      ['the control call: the shared token on a route no rule answers', L, 'GET', PROBE_UNRULED_PATH, 403],
      ...reads.flatMap((q): Array<[string, CallerSource, string, string, number]> => [
        [`nautilus reads fleet-reads/${q}`, G2, 'GET', `/api/fleet-reads/${q}`, 403],
        [`murena reads fleet-reads/${q}`, G, 'GET', `/api/fleet-reads/${q}`, 403],
        [`the shared token reads fleet-reads/${q}`, L, 'GET', `/api/fleet-reads/${q}`, 403],
        [`the main agent reads fleet-reads/${q}`, A, 'GET', `/api/fleet-reads/${q}`, 200],
        [`the session reads fleet-reads/${q}`, S, 'GET', `/api/fleet-reads/${q}`, 200],
      ]),
      ...probesFor('kikenyszerit', '2026-10-23').filter((p) => p.caller === 'A' && p.expected === 200)
        .map((p): [string, CallerSource, string, string, number] => [`the main agent's fixed route ${p.path}`, A, 'GET', p.path, 200]),
    ]
    const wrong: string[] = []
    for (const [what, as, method, path, expected] of cases) {
      const r = await call(as, method, path)
      if (r.status !== expected) wrong.push(`${what}: ${r.status}, expected ${expected}`)
    }
    expect(wrong, 'ACCESS-PREFLIGHT-1023').toEqual([])
  })

  it('ACCESS-APPROVAL-BASH: the main agent decides a sub-agent\'s bash_command row, and nothing else; no other token decides any', async () => {
    // owner decision 2026-10-27 09:17 UTC (#311), the matrix narrowed to it (acrobot 38009): the 2026-10-28 preflight's
    // two acrobot PATCH rows were this shape
    getDb().prepare(`INSERT OR REPLACE INTO approvals (id, agent_id, category, action_description) VALUES
      ('ap-murena-bash', 'murena', 'bash_command', 'x'), ('ap-acrobot-bash', 'acrobot', 'bash_command', 'x'),
      ('ap-murena-perm', 'murena', 'permission_change', 'x'), ('ap-murena-dontes', 'murena', 'dontes', 'x'),
      ('ap-murena-Bash', 'murena', 'Bash_command', 'x')`).run()
    const decide = { status: 'approved' }
    const cases: Array<[string, CallerSource, string, number]> = [
      ['the main agent on a sub-agent\'s bash_command row', A, 'ap-murena-bash', 200],
      ['the main agent on its own bash_command row (the owner\'s)', A, 'ap-acrobot-bash', 403],
      ['the main agent on another category', A, 'ap-murena-perm', 403],
      ['the main agent on a decision row', A, 'ap-murena-dontes', 403],
      ['the main agent on a look-alike category', A, 'ap-murena-Bash', 403],
      ['the main agent on a row that does not exist', A, 'ap-nincs', 403],
      ['the requester itself', G, 'ap-murena-bash', 403],
      ['another sub-agent', G3, 'ap-murena-bash', 403],
      ['the shared token', L, 'ap-murena-bash', 403],
      ['a device', D, 'ap-murena-bash', 403],
      ['the session on the main agent\'s own row', S, 'ap-acrobot-bash', 200],
      ['the session on another category', S, 'ap-murena-perm', 200],
    ]
    mode = 'kikenyszerit'
    const wrong: string[] = []
    for (const [what, as, id, expected] of cases) {
      const r = await call(as, 'PATCH', `/api/approvals/${id}`, decide)
      if (r.status !== expected) wrong.push(`${what}: ${r.status}, expected ${expected}`)
    }
    mode = 'naplo'
    getDb().prepare('DELETE FROM access_decisions').run()
    await call(A, 'PATCH', '/api/approvals/ap-murena-bash', decide)
    const logged = getDb().prepare('SELECT COUNT(*) AS n FROM access_decisions').get() as { n: number }
    expect([wrong, logged.n], 'ACCESS-APPROVAL-BASH').toEqual([[], 0]) // the 10-28 shape is no longer a would-deny row
  })

  it('ACCESS-SWITCH-PROBES:what the switch step expects of the running mode (403 or let through) is what the gate does, mode by mode', async () => {
    // the real dashboard answers a let-through unruled route with 404; this harness has one handler that says 200
    const letThrough = (expected: number) => (expected === 403 ? 403 : 200)
    for (const m of ['naplo', 'legacy-szukitett', 'kikenyszerit'] as const) {
      mode = m
      for (const p of probesFor(m, '2026-10-23')) {
        const r = await call(p.caller === 'L' ? L : A, 'GET', p.path)
        expect(r.status, `${m}: ${p.name}`).toBe(letThrough(p.expected))
      }
    }
  })

  it('ACCESS-LEGACY-NARROWED: only the shared token is held; an agent token is logged, not denied', async () => {
    mode = 'legacy-szukitett'
    const legacy = await call(L, 'PATCH', '/api/approvals/42', { status: 'approved' })
    const agent = await call(G, 'PATCH', '/api/approvals/42', { status: 'approved' })
    const log = getDb().prepare('SELECT actor, outcome FROM access_decisions ORDER BY actor').all()
    expect([legacy.status, agent.status, log], 'ACCESS-LEGACY-NARROWED').toEqual([
      403,
      200,
      [{ actor: 'legacy', outcome: 'denied' }, { actor: 'murena', outcome: 'would-deny' }],
    ])
  })

  it('ACCESS-LOG-NO-VALUES: the denial log keeps the route pattern and the group, never a value from the request; a 403 names no owner', async () => {
    mode = 'kikenyszerit'
    const fromBody = await call(G, 'POST', '/api/memories', { agent_id: 'titkos-ertek-a-torzsben', content: 'x' })
    const fromPath = await call(G, 'GET', '/api/agents/titkos-ertek-az-utban/conversation')
    const others = await call(G, 'GET', '/api/messages/18') // nautilus to acrobot: none of murena's business
    const dump = JSON.stringify(getDb().prepare('SELECT * FROM access_decisions').all())
    const answers = fromBody.body + fromPath.body + others.body
    expect(
      [dump.includes('titkos-ertek'), dump.includes('/api/agents/:name/conversation'), answers.includes('titkos-ertek'), /nautilus|acrobot/.test(answers), others.status],
      'ACCESS-LOG-NO-VALUES',
    ).toEqual([false, true, false, false, 403])
  })

  // The session's exemption in the failure branch is not measured here: the
  // session's decision reads no database, so no failure this test can inject
  // reaches it. It stays as a defence for the way back in (plan 5, step 4).
  it('ACCESS-FAIL-CLOSED: a failing check closes where it enforces, and not in naplo', async () => {
    failDb = true
    mode = 'kikenyszerit'
    const agent = await call(G, 'PUT', '/api/messages/17', { status: 'done' })
    const session = await call(S, 'PUT', '/api/messages/17', { status: 'done' })
    mode = 'naplo'
    const logged = await call(G, 'PUT', '/api/messages/17', { status: 'done' })
    expect([agent.status, session.status, logged.status], 'ACCESS-FAIL-CLOSED').toEqual([403, 200, 200])
  })

  it('ACCESS-WIRED: web.ts runs the gate after the auth gate and before the first handler', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'web.ts'), 'utf-8')
    const at = (needle: string) => source.indexOf(needle)
    const auth = at('resolveAuth(req, url, path, method, DASHBOARD_TOKEN, SHARED_TOKEN_ACCEPTED)')
    const gate = at('if (await accessGate({ auth, method, path, url, req, res }, access.mode, accessDeps, enforcedGroups.enforced)) return')
    const firstHandler = at('if (await tryHandle')
    const networkInfo = at("if (path === '/api/network-info'")
    expect([auth > 0, gate > auth, gate < firstHandler, gate < networkInfo], 'ACCESS-WIRED').toEqual([true, true, true, true])
  })
})

// The vault's secret routes decide on (agent, secret id, verb), not on the route (task p0-1-vault-allowlist; acrobot 68727, barracuda 68726).
// WHAT TURNS THIS RED: an agent reaches a secret that is not on the closed list (the live NAS business key above all), or a verb the list does not
// give it (DELETE nobody; acrobot's read-back GET, which is a finding, not a grant); a padded, re-cased or longer id passes for a listed one; the
// session loses a secret route; another vault route (bindings, sync, scan) opens to an agent; the denial log lacks WHICH secret, or keeps a VALUE,
// or an odd id as text; the old log table loses its rows when it gets the new column.
describe('access enforcement: the vault secrets', () => {
  const STAGE_KEY = 'IMMICH_STAGE_OS_API_KEY'
  const status = async (as: CallerSource, method: string, path: string, body?: unknown) => (await call(as, method, path, body)).status

  it('ACCESS-VAULT-GET: each agent reads the ids of its own tool and nothing else; no other agent, device or the shared token reads any', async () => {
    mode = 'kikenyszerit'
    const nautilus = [
      await status(G2, 'GET', `/api/vault/${STAGE_KEY}`),
      await status(G2, 'GET', '/api/vault/IMMICH_STAGE_ADMIN_PASSWORD'),
      await status(G2, 'GET', `/api/vault/${encodeURIComponent(STAGE_KEY)}`), // the same id, escaped (a tool encodes it)
      await status(G2, 'GET', '/api/vault/IMMICH_OS_API_KEY'), // the live NAS business key: never
      await status(G2, 'GET', '/api/vault/IMMICH_STAGE_OS_SHARED_API_KEY'), // the shared tool's id: not nautilus's tool
      await status(G2, 'GET', '/api/vault/NOT_ON_THE_LIST'),
      await status(G2, 'GET', `/api/vault/${STAGE_KEY.toLowerCase()}`), // the id is exact: no re-casing
      await status(G2, 'GET', `/api/vault/${STAGE_KEY}x`),
    ]
    const murena = [
      await status(G, 'GET', '/api/vault/IMMICH_STAGE_ADMIN_PASSWORD'),
      await status(G, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD'),
      await status(G, 'GET', '/api/vault/IMMICH_STAGE_BUSINESS_PASSWORD'),
      await status(G, 'GET', '/api/vault/IMMICH_STAGE_OS_SHARED_API_KEY'),
      await status(G, 'GET', `/api/vault/${STAGE_KEY}`), // nautilus's key: not murena's tool (barracuda 68735)
      await status(G, 'GET', '/api/vault/IMMICH_OS_API_KEY'),
    ]
    const acrobot = [await status(A, 'GET', `/api/vault/${STAGE_KEY}`), await status(A, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD'), await status(A, 'GET', '/api/vault/IMMICH_OS_API_KEY')]
    const others = [
      await status(G3, 'GET', `/api/vault/${STAGE_KEY}`),
      await status(G3, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD'),
      await status(L, 'GET', `/api/vault/${STAGE_KEY}`),
      await status(D, 'GET', `/api/vault/${STAGE_KEY}`),
    ]
    expect([nautilus, murena, acrobot, others], 'ACCESS-VAULT-GET').toEqual([[200, 200, 200, 403, 403, 403, 403, 403], [200, 200, 200, 200, 403, 403], [200, 200, 403], [403, 403, 403, 403]])
  })

  it('ACCESS-VAULT-POST: each agent stores the ids of its own tool and no other; the id is the body\'s, exactly', async () => {
    mode = 'kikenyszerit'
    const put = (as: CallerSource, id: unknown) => status(as, 'POST', '/api/vault', { id, label: 'x', value: 'v' })
    const stageIds = ['IMMICH_STAGE_ADMIN_PASSWORD', STAGE_KEY]
    const sharedIds = ['IMMICH_STAGE_OWNER_PASSWORD', 'IMMICH_STAGE_BUSINESS_PASSWORD', 'IMMICH_STAGE_OS_SHARED_API_KEY']
    const stored = {
      nautilus: await Promise.all(stageIds.map((id) => put(G2, id))),
      murena: await Promise.all(sharedIds.map((id) => put(G, id))),
      acrobot: await Promise.all([...stageIds, ...sharedIds].map((id) => put(A, id))),
    }
    const refused = [
      ...(await Promise.all(sharedIds.map((id) => put(G2, id)))), // nautilus does not run the shared tool
      ...(await Promise.all(stageIds.map((id) => put(G, id)))), // murena does not run nautilus's tool
      await put(G2, 'IMMICH_OS_API_KEY'), // not a stage id
      await put(G2, 'IMMICH_STAGE_ANOTHER'), // a stage-looking id the list does not name: no wildcard
      await put(A, 'GITHUB_TOKEN'),
      await put(G2, ` ${STAGE_KEY}`), // padded: the handler trims it, the list does not
      await put(G2, undefined), // no id
      await put(G2, 5), // an id that is no string
      await put(G3, STAGE_KEY),
      await put(L, STAGE_KEY),
      await put(D, STAGE_KEY),
    ]
    expect([stored, refused], 'ACCESS-VAULT-POST').toEqual([{ nautilus: [200, 200], murena: [200, 200, 200], acrobot: Array(5).fill(200) }, Array(14).fill(403)])
  })

  // barracuda 68735, condition 1, at the gate: a tool that stores an id reads it back, and starts with a read. Every (agent, id) that may POST may GET.
  it('ACCESS-VAULT-READ-BACK-GATE: whoever may store an id through the gate may read it back through the gate', async () => {
    mode = 'kikenyszerit'
    const pairs: Array<[CallerSource, string]> = [
      [G2, 'IMMICH_STAGE_ADMIN_PASSWORD'], [G2, STAGE_KEY], [A, 'IMMICH_STAGE_ADMIN_PASSWORD'], [A, STAGE_KEY],
      [G, 'IMMICH_STAGE_OWNER_PASSWORD'], [G, 'IMMICH_STAGE_BUSINESS_PASSWORD'], [G, 'IMMICH_STAGE_OS_SHARED_API_KEY'],
      [A, 'IMMICH_STAGE_OWNER_PASSWORD'], [A, 'IMMICH_STAGE_BUSINESS_PASSWORD'], [A, 'IMMICH_STAGE_OS_SHARED_API_KEY'],
    ]
    const out: Array<[number, number]> = []
    for (const [as, id] of pairs) out.push([await status(as, 'POST', '/api/vault', { id, label: 'x', value: 'v' }), await status(as, 'GET', `/api/vault/${id}`)])
    expect(out, 'ACCESS-VAULT-READ-BACK-GATE').toEqual(Array(10).fill([200, 200]))
  })

  it('ACCESS-VAULT-HANDLER-READS-THE-BODY: an allowed POST still reaches the handler with its whole body (the gate read it without eating it)', async () => {
    mode = 'kikenyszerit'
    const r = await call(G2, 'POST', '/api/vault', { id: STAGE_KEY, label: 'stage', value: 'v' })
    expect([r.status, JSON.parse(r.body).body], 'ACCESS-VAULT-HANDLER-READS-THE-BODY').toEqual([200, JSON.stringify({ id: STAGE_KEY, label: 'stage', value: 'v' })])
  })

  it('ACCESS-VAULT-DELETE: nobody but the session deletes a secret, a listed id included', async () => {
    mode = 'kikenyszerit'
    const agents = [G2, A, G, G3, L, D]
    const refused: number[] = []
    for (const as of agents) for (const id of [STAGE_KEY, 'IMMICH_STAGE_OWNER_PASSWORD', 'IMMICH_OS_API_KEY']) refused.push(await status(as, 'DELETE', `/api/vault/${id}`))
    const session = [await status(S, 'DELETE', `/api/vault/${STAGE_KEY}`), await status(S, 'GET', '/api/vault/IMMICH_OS_API_KEY'), await status(S, 'POST', '/api/vault', { id: 'ANYTHING', value: 'v' })]
    expect([refused, session], 'ACCESS-VAULT-DELETE').toEqual([Array(18).fill(403), [200, 200, 200]])
  })

  it('ACCESS-VAULT-OTHER-ROUTES: every other vault route keeps today\'s rule: the reads stay open, the writes are the session\'s', async () => {
    mode = 'kikenyszerit'
    const agent = [
      await status(G2, 'GET', '/api/vault'), // the list of ids: a reading route, as before
      await status(G2, 'GET', '/api/vault/bindings'),
      await status(G2, 'POST', '/api/vault/bindings', { vaultSecretId: STAGE_KEY }),
      await status(G2, 'POST', '/api/vault/sync'),
      await status(G2, 'POST', '/api/vault/import'),
      await status(G2, 'GET', '/api/vault/scan'),
      await status(A, 'POST', '/api/vault/sync'),
    ]
    expect(agent, 'ACCESS-VAULT-OTHER-ROUTES').toEqual([200, 200, 403, 403, 403, 403, 403])
  })

  it('ACCESS-VAULT-LOG: a logged denial carries WHICH secret (the id only), one row a secret, no value, no owner list, an odd id as a marker', async () => {
    mode = 'naplo' // nothing is denied: every would-be denial is a row
    await call(G, 'GET', '/api/vault/IMMICH_OS_API_KEY')
    await call(G, 'GET', '/api/vault/IMMICH_OS_API_KEY')
    await call(G, 'GET', '/api/vault/GITHUB_TOKEN')
    await call(G, 'POST', '/api/vault', { id: 'IMMICH_STAGE_OS_API_KEY', label: 'l', value: 'titkos-ertek-123' }) // nautilus's key: not murena's tool
    await call(G, 'POST', '/api/vault', { label: 'l', value: 'titkos-ertek-123' }) // no id
    await call(G, 'POST', '/api/vault', { id: 'titkos ertek sok szoveggel, nem azonosito', value: 'v' })
    await call(G, 'GET', `/api/vault/${'a'.repeat(200)}`)
    await call(G, 'GET', '/api/vault/aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jL5nP7r') // a mixed-case 40-character 'key' put in the path by mistake (barracuda 68735)
    await call(G2, 'GET', `/api/vault/${STAGE_KEY}`) // allowed: not a denial, not a row
    const log = getDb().prepare('SELECT actor, method, path, secret_id, outcome, reason, count FROM access_decisions ORDER BY secret_id, method').all() as Array<Record<string, unknown>>
    const dump = JSON.stringify(getDb().prepare('SELECT * FROM access_decisions').all())
    expect(
      [
        dump.includes('aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jL5nP7r'),
        log.map((r) => [r.method, r.path, r.secret_id, r.count]),
        [...new Set(log.map((r) => r.reason))],
        [...new Set(log.map((r) => r.actor))],
        dump.includes('titkos-ertek-123'),
        dump.includes('nautilus') || dump.includes('acrobot'),
      ],
      'ACCESS-VAULT-LOG',
    ).toEqual([
      false, // the mixed-case key is not in the log as text
      [
        ['POST', '/api/vault', SECRET_ID_MISSING, 1],
        ['GET', '/api/vault/:id', SECRET_ID_ODD, 2], // 200 characters, and a mixed-case key: not an id's shape, a marker and never the text
        ['POST', '/api/vault', SECRET_ID_ODD, 1], // a sentence for an id
        ['GET', '/api/vault/:id', 'GITHUB_TOKEN', 1],
        ['GET', '/api/vault/:id', 'IMMICH_OS_API_KEY', 2],
        ['POST', '/api/vault', 'IMMICH_STAGE_OS_API_KEY', 1],
      ],
      ['vault-secret: not its own'], // without the owner: the log does not say who IS on the list
      ['murena'],
      false,
      false,
    ])
  })

  it('ACCESS-VAULT-LOG-SCHEMA: a log table from before the secret column keeps every row, gets the column empty, and then holds two secrets of one caller apart', () => {
    const old = new Database(':memory:')
    old.exec(`CREATE TABLE access_decisions (
      day TEXT NOT NULL, project TEXT NOT NULL, actor TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('denied', 'would-deny')), mode TEXT NOT NULL, reason TEXT NOT NULL,
      count INTEGER NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY (day, project, actor, method, path, outcome)
    )`) // the oldest shape: no not_found either
    old.prepare("INSERT INTO access_decisions VALUES ('2026-12-07', 'acropora', 'murena', 'GET', '/api/vault/:id', 'would-deny', 'naplo', 'r', 23, 1, 2)").run()
    old.prepare("INSERT INTO access_decisions VALUES ('2026-12-07', 'acropora', 'legacy', 'POST', '/api/schedules', 'would-deny', 'naplo', 'r2', 4, 3, 5)").run()
    ensureAccessDecisionSchema(old)
    ensureAccessDecisionSchema(old) // a second start changes nothing
    const rows = old.prepare('SELECT actor, path, count, not_found, secret_id FROM access_decisions ORDER BY actor').all()
    const insert = old.prepare("INSERT INTO access_decisions (day, project, actor, method, path, outcome, secret_id, mode, reason, count, first_seen, last_seen) VALUES ('2026-12-07', 'acropora', 'murena', 'GET', '/api/vault/:id', 'would-deny', ?, 'naplo', 'r', 1, 1, 1)")
    insert.run('A_ID')
    insert.run('B_ID')
    const leftovers = old.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'access_decisions%' ORDER BY name").all()
    expect([rows, (old.prepare('SELECT COUNT(*) AS n FROM access_decisions').get() as { n: number }).n, leftovers], 'ACCESS-VAULT-LOG-SCHEMA').toEqual([
      [
        { actor: 'legacy', path: '/api/schedules', count: 4, not_found: 0, secret_id: '' },
        { actor: 'murena', path: '/api/vault/:id', count: 23, not_found: 0, secret_id: '' },
      ],
      4,
      [{ name: 'access_decisions' }],
    ])
    old.close()
  })
})

// ACCESS_ENFORCE_GROUPS: a group enforced whatever ACCESS_MODE says (task p0-1-enforce-groups; barracuda 68749, acrobot 68750).
// WHAT TURNS THIS RED: the setting not enforcing the named group (the vault's secret routes above all) in `naplo`; or enforcing another group, or
// the whole matrix, beside it (the mode is still the mode for every other group); an empty or missing setting changing anything in any mode; a typo
// passing silently, or being read as "no group" (it must be loud and the strictest, as an ACCESS_MODE typo); a group's denial logged as only
// "would-deny" or without saying it was the group; the failing check (the group's route) opening where the mode would close.
describe('access enforcement: ACCESS_ENFORCE_GROUPS', () => {
  const status = async (as: CallerSource, method: string, path: string, body?: unknown) => (await call(as, method, path, body)).status
  const log = () => getDb().prepare('SELECT actor, method, path, outcome, mode, secret_id FROM access_decisions ORDER BY path, actor, method').all()

  // "an error at start": web.ts parses the setting once, says a problem at error level, and hands the result to the gate (a typo then enforces)
  it('ACCESS-GROUPS-WIRED: the setting is read from .env at start, a problem is logged as an error, the gate gets the result, and .env.example documents it', () => {
    const web = readFileSync(join(process.cwd(), 'src', 'web.ts'), 'utf-8')
    const config = readFileSync(join(process.cwd(), 'src', 'config.ts'), 'utf-8')
    const example = readFileSync(join(process.cwd(), '.env.example'), 'utf-8')
    expect(
      [
        web.includes('const enforcedGroups = parseEnforcedGroups(ACCESS_ENFORCE_GROUPS_SETTING)'),
        web.includes('if (enforcedGroups.problem) logger.error(enforcedGroups.problem)'),
        web.includes('access.mode, accessDeps, enforcedGroups.enforced)'),
        config.includes("export const ACCESS_ENFORCE_GROUPS_SETTING = env['ACCESS_ENFORCE_GROUPS']"),
        example.includes('# ACCESS_ENFORCE_GROUPS='),
      ],
      'ACCESS-GROUPS-WIRED',
    ).toEqual([true, true, true, true, true])
  })

  it('ACCESS-GROUPS-PARSE: names are read without regard to case and spaces, an empty value is no group, a name that is no group is a loud problem and EVERY group', () => {
    expect([parseEnforcedGroups(undefined), parseEnforcedGroups(''), parseEnforcedGroups(' , ,')], 'ACCESS-GROUPS-PARSE').toEqual(Array(3).fill({ enforced: NO_ENFORCED_GROUPS, problem: null }))
    const one = parseEnforcedGroups('vault-secret')
    const many = parseEnforcedGroups(' Vault-Secret , class:KRITIKUS,')
    expect([[...one.enforced.groups], one.enforced.all, one.problem], 'ACCESS-GROUPS-PARSE').toEqual([['vault-secret'], false, null])
    expect([[...many.enforced.groups].sort(), many.enforced.all, many.problem], 'ACCESS-GROUPS-PARSE').toEqual([['class:KRITIKUS', 'vault-secret'], false, null])
    const typo = parseEnforcedGroups('vault-secrets')
    const mixed = parseEnforcedGroups('vault-secret, nincs-ilyen')
    expect([typo.enforced.all, typo.problem?.includes('"vault-secrets"'), typo.problem?.includes('EVERY group')], 'ACCESS-GROUPS-PARSE').toEqual([true, true, true])
    expect([mixed.enforced.all, mixed.problem?.includes('"nincs-ilyen"'), mixed.problem?.includes('"vault-secret"')], 'ACCESS-GROUPS-PARSE').toEqual([true, true, false]) // only the unknown name is named
    // every name a rule can carry is a valid value
    expect(ACCESS_GROUP_NAMES.filter((name) => parseEnforcedGroups(name).problem !== null), 'ACCESS-GROUPS-PARSE').toEqual([])
  })

  // task access-settings-problem-visible (barracuda 68772, acrobot 68776): the sentences of a typo, for the preflight and fleet-reads, not only the log
  it('ACCESS-SETTINGS-PROBLEMS: a typo in either setting gives its sentence, both give both, a correct or an unset setting gives none', () => {
    expect([accessSettingsProblems(undefined, undefined), accessSettingsProblems('naplo', ''), accessSettingsProblems(' KIKENYSZERIT ', 'vault-secret, administration')], 'ACCESS-SETTINGS-PROBLEMS').toEqual([[], [], []])
    const groups = accessSettingsProblems(undefined, 'vault-secrets')
    const mode = accessSettingsProblems('kikenyszerit2', undefined)
    const both = accessSettingsProblems('naplo2', 'vault-secrets')
    expect([groups.length, groups[0]?.includes('"vault-secrets"'), groups[0]?.includes('EVERY group')], 'ACCESS-SETTINGS-PROBLEMS').toEqual([1, true, true])
    expect([mode.length, mode[0]?.includes('ACCESS_MODE'), mode[0]?.includes('the strictest')], 'ACCESS-SETTINGS-PROBLEMS').toEqual([1, true, true])
    expect([both.length, both[0]?.startsWith('ACCESS_MODE'), both[1]?.startsWith('ACCESS_ENFORCE_GROUPS')], 'ACCESS-SETTINGS-PROBLEMS').toEqual([2, true, true])
    // the same sentences the dashboard logs at start: one source
    expect(groups[0]).toBe(parseEnforcedGroups('vault-secrets').problem)
    expect(mode[0]).toBe(parseAccessMode('kikenyszerit2').problem)
  })

  it('ACCESS-GROUPS-VAULT: in naplo, the named group is enforced and nothing else is: the same caller\'s other group is only logged', async () => {
    mode = 'naplo'
    groups = parseEnforcedGroups('vault-secret').enforced
    const vault = [
      await status(G, 'GET', '/api/vault/IMMICH_OS_API_KEY'), // not on the list: enforced by the group
      await status(G, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD'), // murena's tool: allowed
      await status(G2, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD'), // not nautilus's tool: enforced
      await status(G2, 'DELETE', '/api/vault/IMMICH_STAGE_OS_API_KEY'), // nobody deletes: enforced
      await status(S, 'DELETE', '/api/vault/IMMICH_OS_API_KEY'), // the session: allowed by the matrix
    ]
    const other = [await status(G, 'PUT', '/api/messages/18', { status: 'done' }), await status(L, 'POST', '/api/schedules', { agent: 'acrobot', prompt: 'x' })] // other groups: the mode (naplo) only logs
    expect([vault, other], 'ACCESS-GROUPS-VAULT').toEqual([[403, 200, 403, 403, 200], [200, 200]])
    expect(log(), 'ACCESS-GROUPS-VAULT').toEqual([
      { actor: 'murena', method: 'PUT', path: '/api/messages/:id', outcome: 'would-deny', mode: 'naplo', secret_id: '' },
      { actor: 'legacy', method: 'POST', path: '/api/schedules', outcome: 'would-deny', mode: 'naplo', secret_id: '' },
      { actor: 'murena', method: 'GET', path: '/api/vault/:id', outcome: 'denied', mode: 'naplo+csoport', secret_id: 'IMMICH_OS_API_KEY' },
      { actor: 'nautilus', method: 'DELETE', path: '/api/vault/:id', outcome: 'denied', mode: 'naplo+csoport', secret_id: 'IMMICH_STAGE_OS_API_KEY' },
      { actor: 'nautilus', method: 'GET', path: '/api/vault/:id', outcome: 'denied', mode: 'naplo+csoport', secret_id: 'IMMICH_STAGE_OWNER_PASSWORD' },
    ])
  })

  it('ACCESS-GROUPS-EMPTY: with the setting empty or missing, no mode changes: the statuses are the mode\'s alone', async () => {
    const sample = async () => [
      await status(G, 'GET', '/api/vault/IMMICH_OS_API_KEY'),
      await status(G, 'PUT', '/api/messages/18', { status: 'done' }),
      await status(L, 'POST', '/api/schedules', { agent: 'acrobot', prompt: 'x' }),
      await status(G, 'GET', '/api/kanban/x/y'), // no rule
      await status(S, 'DELETE', '/api/vault/IMMICH_OS_API_KEY'),
    ]
    const expected = { naplo: [200, 200, 200, 200, 200], 'legacy-szukitett': [200, 200, 403, 200, 200], kikenyszerit: [403, 403, 403, 403, 200] } as const
    const got: Record<string, number[]> = {}
    for (const m of ACCESS_MODES) {
      mode = m
      groups = parseEnforcedGroups('').enforced // the empty setting, parsed as the dashboard parses it
      const empty = await sample()
      groups = NO_ENFORCED_GROUPS
      const none = await sample()
      expect(empty, `ACCESS-GROUPS-EMPTY ${m}`).toEqual(none)
      got[m] = empty
    }
    expect(got, 'ACCESS-GROUPS-EMPTY').toEqual(expected)
  })

  it('ACCESS-GROUPS-MODE: ACCESS_MODE is untouched: the mode still enforces its own columns, the group its own routes, and nothing else', async () => {
    groups = parseEnforcedGroups('vault-secret').enforced
    mode = 'legacy-szukitett'
    const legacy = [
      await status(L, 'POST', '/api/schedules', { agent: 'acrobot', prompt: 'x' }), // the shared token: the mode
      await status(G, 'GET', '/api/vault/IMMICH_OS_API_KEY'), // the group
      await status(G, 'PUT', '/api/messages/18', { status: 'done' }), // neither
    ]
    mode = 'kikenyszerit'
    const all = [await status(G, 'PUT', '/api/messages/18', { status: 'done' }), await status(G, 'GET', '/api/vault/IMMICH_OS_API_KEY'), await status(G, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD')] // the mode enforces everything; an allowed pair still passes
    expect([legacy, all], 'ACCESS-GROUPS-MODE').toEqual([[403, 403, 200], [403, 403, 200]])
  })

  it('ACCESS-GROUPS-TYPO: a name that is no group is every group: the strictest, as an ACCESS_MODE typo is kikenyszerit', async () => {
    mode = 'naplo'
    groups = parseEnforcedGroups('vault-secrets').enforced
    const r = [await status(G, 'PUT', '/api/messages/18', { status: 'done' }), await status(G, 'GET', '/api/kanban/x/y'), await status(S, 'PUT', '/api/messages/18', { status: 'done' }), await status(G, 'GET', '/api/vault/IMMICH_STAGE_OWNER_PASSWORD')]
    expect(r, 'ACCESS-GROUPS-TYPO').toEqual([403, 403, 200, 200]) // another group and an unruled route enforced, the session and an allowed pair pass
  })

  it('ACCESS-GROUPS-FAIL-CLOSED: a failing check on a route of an enforced group closes (not the session), and on another group follows the mode', async () => {
    mode = 'naplo'
    groups = parseEnforcedGroups('message-state').enforced
    failDb = true
    const r = [
      await status(G, 'PUT', '/api/messages/17', { status: 'done' }), // its own message, but the owner lookup fails: the group is enforced
      await status(S, 'PUT', '/api/messages/17', { status: 'done' }), // the session is the way back in
      await status(G, 'PUT', '/api/kanban/c-murena/move', { status: 'done' }), // another group, naplo: not held
    ]
    expect(r, 'ACCESS-GROUPS-FAIL-CLOSED').toEqual([403, 200, 200])
  })
})

