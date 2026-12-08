// The access matrix (acrovelIQ P0-1, PR 3a). WHAT TURNS THIS RED:
//   - a rule without a grant for a column, or an `own` grant with no owner source;
//   - a request no rule answers passing with any token (default-deny);
//   - a decision in the table below changing: the brief's cases among them
//     (a schedule on the main agent with another agent's token, an approval
//     decided with any token, the shared token on a critical route);
//   - the shared token, another agent or a device getting a critical route
//     outside the named exceptions;
//   - the shared token (L) open on any route outside LEGACY_KEPT, or a kept
//     route that no rule answers any more (the legacy minimum, P0-1 point 6);
//   - docs/access-matrix.md drifting from the code.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROUTE_RULES } from '../web/route-rules.js'
import { matchRouteRule } from '../web/route-match.js'
import {
  ACCESS_GROUP_NAMES, accessOf, COLUMNS, decide, LEGACY_KEPT, renderAccessMatrix, VAULT_SECRET_ALLOWLIST, vaultSecretAgents, type Caller, type Column,
} from '../web/route-access.js'

const S: Caller = { column: 'S', name: 'session:balazs' }
const A: Caller = { column: 'A', name: 'acrobot' }
const G: Caller = { column: 'G', name: 'murena' }
const L: Caller = { column: 'L', name: 'legacy' }
const D: Caller = { column: 'D', name: 'device:iphone' }
const F: Caller = { column: 'F', name: 'masik-flotta' }

/** The decision for a concrete request: the rule from the route matcher, then decide(). */
const allowed = (method: string, path: string, caller: Caller, owner?: string | readonly string[] | null) =>
  decide(matchRouteRule(method, path), caller, owner).allowed

describe('the access matrix', () => {
  it('ACCESS-COMPLETE: every rule has a grant for every column, and every `own` grant knows where its owner is', () => {
    const gaps = ROUTE_RULES.flatMap((rule) => {
      const access = accessOf(rule)
      const missing = COLUMNS.filter((column) => !['yes', 'no', 'own'].includes(access.grants[column]))
      const ownerless = COLUMNS.some((column) => access.grants[column] === 'own') && !access.owner
      return missing.length || ownerless ? [`${rule.method} ${rule.path}: ${missing.join(',')}${ownerless ? ' own without owner' : ''}`] : []
    })
    expect(gaps, 'ACCESS-COMPLETE').toEqual([])
  })

  // barracuda, #20: a route no rule answers (HEAD, OPTIONS, a trailing slash) must not stay open
  it('ACCESS-DEFAULT-DENY: a request no rule answers passes only from the session', () => {
    const unruled = [
      ['GET', '/api/nincs-ilyen'],
      ['HEAD', '/api/agents'],
      ['GET', '/api/agents/'],
    ] as const
    expect(
      unruled.map(([method, path]) => [matchRouteRule(method, path), ...[S, A, G, L, D].map((caller) => allowed(method, path, caller))]),
      'ACCESS-DEFAULT-DENY',
    ).toEqual(unruled.map(() => [null, true, false, false, false, false]))
  })

  it('ACCESS-TABLE: route by route and caller by caller, the expected allow or 403', () => {
    // [method, path, caller, owner (for `own`), expected]
    const table: Array<[string, string, Caller, string | readonly string[] | null | undefined, boolean]> = [
      // the brief's cases
      ['POST', '/api/schedules', G, 'acrobot', false], // a schedule on the main agent with an agent token
      ['POST', '/api/schedules', G, 'murena', true], // its own schedule
      ['POST', '/api/schedules', S, 'acrobot', true], // the session schedules for anyone
      ['POST', '/api/schedules', L, 'murena', false], // the shared token: no scheduling
      ['PATCH', '/api/approvals/42', A, undefined, false], // approval decided with the main agent's token
      ['PATCH', '/api/approvals/42', G, 'murena', false], // even its own request
      ['PATCH', '/api/approvals/42', L, undefined, false],
      ['PATCH', '/api/approvals/42', D, undefined, false],
      ['PATCH', '/api/approvals/42', S, undefined, true],
      ['POST', '/api/agents/murena/start', L, undefined, false], // the shared token on a critical route
      ['POST', '/api/settings', L, undefined, false],
      ['GET', '/api/vault/github-token', L, undefined, false],
      // messages: anyone sends (the sender is set from the token in 3b); reading is own
      ['POST', '/api/messages', G, undefined, true],
      // the shared token sends no message: any sub-agent could send in another registered name (barracuda, 31012)
      ['POST', '/api/messages', L, undefined, false],
      ['GET', '/api/messages', G, 'nautilus', false],
      ['GET', '/api/messages', G, 'murena', true],
      ['PUT', '/api/messages/17', G, 'nautilus', false],
      // memory: its own namespace only; `shared` is a category, the record still names its writer
      ['POST', '/api/memories', G, 'murena', true],
      ['POST', '/api/memories', G, 'acrobot', false],
      ['PUT', '/api/memories/12', G, 'nautilus', false],
      ['DELETE', '/api/memories/12', G, 'murena', true],
      // a message: read by either party, closed only by its recipient
      ['GET', '/api/messages/17', G, ['nautilus', 'murena'], true],
      ['GET', '/api/messages/17', G, ['nautilus', 'acrobot'], false],
      // kanban: create and comment open; a card change only on its own card
      ['POST', '/api/kanban', G, undefined, true],
      ['POST', '/api/kanban/0a1b2c3d/comments', G, undefined, true],
      ['POST', '/api/kanban/0a1b2c3d/move', G, 'nautilus', false],
      ['POST', '/api/kanban/0a1b2c3d/move', G, 'murena', true],
      // sessions: the supervisor, the agent itself and a device read; not the shared token
      ['GET', '/api/agents/nautilus/pane/stream', G, 'nautilus', false],
      ['GET', '/api/agents/murena/pane/stream', G, 'murena', true],
      ['GET', '/api/agents/murena/pane/stream', A, undefined, true],
      ['GET', '/api/agents/murena/pane/stream', D, undefined, true],
      ['GET', '/api/agents/murena/pane/stream', L, undefined, false],
      ['POST', '/api/agents/murena/keys', A, undefined, false], // writing into a pane: the session only
      // lifecycle: the session and the main agent
      ['POST', '/api/agents/murena/restart', A, undefined, true],
      ['POST', '/api/agents/murena/restart', G, 'murena', false],
      // an agent's own voice directive (it no longer hands out the shared token)
      ['GET', '/api/voice/directive', A, 'acrobot', true],
      ['GET', '/api/voice/directive', A, 'murena', false],
      ['GET', '/api/voice/directive', G, 'murena', true],
      ['GET', '/api/voice/directive', G, 'nautilus', false],
      ['GET', '/api/voice/directive', L, undefined, false],
      ['GET', '/api/voice/directive', D, undefined, false],
      // the legacy minimum: the shared token keeps the routes its residual callers used, nothing else
      ['GET', '/api/kanban', L, undefined, true],
      ['GET', '/api/memories', L, undefined, true],
      ['GET', '/api/messages', L, undefined, true],
      ['GET', '/api/recall', L, undefined, false],
      ['GET', '/api/recall', G, undefined, true],
      ['GET', '/api/recall', D, undefined, true],
      ['POST', '/api/tool-log', L, undefined, false],
      ['POST', '/api/tool-log', G, undefined, true],
      ['POST', '/api/kanban/0a1b2c3d/comments', L, undefined, false],
      ['POST', '/api/memories', L, 'legacy', false],
      ['GET', '/api/tasks/t-1/timeline', L, undefined, false],
      // reads and telemetry: everyone
      ['GET', '/api/agents/activity', G, undefined, true],
      ['POST', '/api/token-usage/collect', G, undefined, true],
      // devices: usual writes yes, administration no
      ['POST', '/api/memories', D, undefined, true],
      ['POST', '/api/settings', D, undefined, false],
      ['POST', '/api/autonomy', D, undefined, false],
      // federation peers: the wire endpoints only
      ['POST', '/api/federation/inbox', F, undefined, true],
      ['GET', '/api/federation/manifest', F, undefined, true],
      ['GET', '/api/agents', F, undefined, false],
    ]
    const wrong = table
      .filter(([method, path, caller, owner, expected]) => allowed(method, path, caller, owner) !== expected)
      .map(([method, path, caller, owner, expected]) => `${method} ${path} ${caller.column}${owner ? ` owner ${owner}` : ''}: expected ${expected ? 'allow' : '403'}`)
    expect(wrong, 'ACCESS-TABLE').toEqual([])
  })

  it('ACCESS-INVARIANTS: the shared token, another agent and a device get a critical route only through a named exception', () => {
    const exceptions: Record<Column, Set<string>> = {
      S: new Set(),
      A: new Set(),
      // a message may be sent by anyone; its sender is set from the token
      // the legacy minimum leaves the shared token no critical route (LEGACY_KEPT)
      L: new Set(),
      // 'vault-secret': another agent reaches a secret only through the closed (verb, secret id) list (VAULT_SECRET_ALLOWLIST), never by the route
      G: new Set(['message-send', 'message-state', 'approval-request', 'schedule-create', 'schedule-change', 'session-read', 'agent-taskstate', 'kanban-card-change', 'vault-secret']),
      D: new Set(['message-send', 'message-state', 'approval-request', 'session-read', 'kanban-card-change']),
    }
    const open = (['L', 'G', 'D'] as const).flatMap((column) =>
      ROUTE_RULES.filter((rule) => rule.class === 'KRITIKUS')
        .map((rule) => ({ rule, access: accessOf(rule) }))
        .filter(({ access }) => access.grants[column] !== 'no' && !exceptions[column].has(access.group))
        .map(({ rule, access }) => `${column} ${rule.method} ${rule.path} (${access.group})`),
    )
    const deviceAdmin = ROUTE_RULES.map((rule) => accessOf(rule))
      .filter((a) => ['administration', 'approval-decide', 'terminal-write', 'shared-token-handout', 'agent-lifecycle'].includes(a.group))
      .filter((a) => a.grants.D !== 'no' || a.grants.L !== 'no' || a.grants.G !== 'no')
      .map((a) => a.group)
    expect([open, deviceAdmin], 'ACCESS-INVARIANTS').toEqual([[], []])
  })

  it('ACCESS-LEGACY-MINIMUM: the shared token is open exactly on LEGACY_KEPT, and a denial names the minimum', () => {
    const open = ROUTE_RULES.filter((rule) => accessOf(rule).grants.L !== 'no').map((rule) => `${rule.method} ${rule.path}`)
    const ruled = new Set(ROUTE_RULES.map((rule) => `${rule.method} ${rule.path}`))
    const stale = [...LEGACY_KEPT].filter((key) => !ruled.has(key))
    const reason = decide(matchRouteRule('GET', '/api/recall'), L).reason
    // a literal, not LEGACY_KEPT: comparing the set with itself could not fail (acrobot's measurement, 30997)
    const measured = [
      'GET /api/agents', 'GET /api/agents/activity', 'GET /api/daily-log', 'GET /api/kanban', 'GET /api/memories',
      'GET /api/messages', 'GET /api/schedules', 'GET /api/terminal-input', 'GET /api/updates', 'GET /api/updates/status',
    ]
    expect([open.sort(), stale, reason.startsWith('class:OLVASO: legacy-minimum:')], 'ACCESS-LEGACY-MINIMUM').toEqual([
      measured.sort(),
      [],
      true,
    ])
  })

  it('ACCESS-DOC: docs/access-matrix.md is the code\'s matrix', () => {
    const doc = readFileSync(join(process.cwd(), 'docs', 'access-matrix.md'), 'utf-8')
    expect(doc === renderAccessMatrix(), 'ACCESS-DOC: regenerate with `npx tsx scripts/access-matrix.ts > docs/access-matrix.md`').toBe(true)
  })
})

// The vault's secret routes (task p0-1-vault-allowlist; acrobot 68727, barracuda 68726): the decision is on (agent, secret id, verb), not on the route.
// WHAT TURNS THIS RED: the list changing without a review (its content is a literal here); a wildcard, a DELETE line, an agent beyond nautilus and
// acrobot, or the live NAS business key on it; a pair outside the list passing; a route-level decision (the whole route to an agent) that lets the
// second case through (IMMICH_OS_API_KEY).
describe('the vault secrets', () => {
  const N: Caller = { column: 'G', name: 'nautilus' }
  const getAs = (caller: Caller, id: string) => allowed('GET', `/api/vault/${id}`, caller, vaultSecretAgents('GET', id))
  const postAs = (caller: Caller, id: string) => allowed('POST', '/api/vault', caller, vaultSecretAgents('POST', id))
  const deleteAs = (caller: Caller, id: string) => allowed('DELETE', `/api/vault/${id}`, caller, vaultSecretAgents('DELETE', id))

  it('ACCESS-VAULT-LIST: the closed list, as a literal: the stage Immich ids only, exact, no DELETE, only the agents of the two tools', () => {
    expect(VAULT_SECRET_ALLOWLIST.map((line) => `${line.verb} ${line.id}: ${line.agents.join(',')}`), 'ACCESS-VAULT-LIST').toEqual([
      'GET IMMICH_STAGE_ADMIN_PASSWORD: nautilus,acrobot,murena',
      'GET IMMICH_STAGE_OS_API_KEY: nautilus,acrobot',
      'GET IMMICH_STAGE_OWNER_PASSWORD: murena,acrobot',
      'GET IMMICH_STAGE_BUSINESS_PASSWORD: murena,acrobot',
      'GET IMMICH_STAGE_OS_SHARED_API_KEY: murena,acrobot',
      'POST IMMICH_STAGE_ADMIN_PASSWORD: nautilus,acrobot',
      'POST IMMICH_STAGE_OS_API_KEY: nautilus,acrobot',
      'POST IMMICH_STAGE_OWNER_PASSWORD: murena,acrobot',
      'POST IMMICH_STAGE_BUSINESS_PASSWORD: murena,acrobot',
      'POST IMMICH_STAGE_OS_SHARED_API_KEY: murena,acrobot',
    ])
    // the shape, so a later edit cannot slip a wildcard, a verb or an agent in unseen
    expect(
      VAULT_SECRET_ALLOWLIST.filter((line) => !/^IMMICH_STAGE_[A-Z_]+$/.test(line.id) || !['GET', 'POST'].includes(line.verb) || line.agents.some((a) => !['nautilus', 'acrobot', 'murena'].includes(a))),
      'ACCESS-VAULT-LIST',
    ).toEqual([])
    expect(VAULT_SECRET_ALLOWLIST.some((line) => line.id.includes('IMMICH_OS_API_KEY') || line.id === 'IMMICH_ADMIN_API_KEY')).toBe(false)
    // murena is on the shared tool's ids and NOT on nautilus's key; nautilus is on nautilus's ids and NOT on the shared tool's (barracuda 68735)
    const agentsOf = (verb: string, id: string) => vaultSecretAgents(verb, id)
    expect([agentsOf('GET', 'IMMICH_STAGE_OS_API_KEY').includes('murena'), agentsOf('POST', 'IMMICH_STAGE_OS_API_KEY').includes('murena'), agentsOf('GET', 'IMMICH_STAGE_OWNER_PASSWORD').includes('nautilus'), agentsOf('POST', 'IMMICH_STAGE_OS_SHARED_API_KEY').includes('nautilus')]).toEqual([false, false, false, false])
  })

  // barracuda 68735, condition 1: both tools read back what they store and start with a GET, so a POST line with no GET beside it (the same agents,
  // the same id) lets the POST through and refuses the read-back: the stage init then deletes the Immich key it just made while the vault already
  // holds its value. A test over the FLAT list, so a later edit of the list is caught too.
  it('ACCESS-VAULT-READ-BACK: every agent that may store an id may also read it', () => {
    const lacking = VAULT_SECRET_ALLOWLIST.filter((line) => line.verb === 'POST').flatMap((line) =>
      line.agents.filter((agent) => !vaultSecretAgents('GET', line.id).includes(agent)).map((agent) => `${agent} POST ${line.id} has no GET`),
    )
    expect(lacking, 'ACCESS-VAULT-READ-BACK').toEqual([])
    // control: the check can see a missing GET (a list as the first version had it)
    const first = [{ verb: 'POST', id: 'X', agents: ['acrobot'] }, { verb: 'GET', id: 'X', agents: ['nautilus'] }] as const
    const seen = first.filter((l) => l.verb === 'POST').flatMap((l) => l.agents.filter((a) => !first.some((g) => g.verb === 'GET' && g.id === l.id && (g.agents as readonly string[]).includes(a))))
    expect(seen).toEqual(['acrobot'])
  })

  it('ACCESS-VAULT-ROUTES: the group covers exactly the three routes that carry one secret id; every other vault route stays administration or a reading route', () => {
    const grouped = ROUTE_RULES.filter((rule) => accessOf(rule).group === 'vault-secret').map((rule) => `${rule.method} ${rule.path}`)
    const rest = ROUTE_RULES.filter((rule) => rule.path.startsWith('/api/vault') && accessOf(rule).group !== 'vault-secret' && rule.class !== 'OLVASO')
      .map((rule) => `${rule.method} ${rule.path} ${accessOf(rule).group}`)
    expect(grouped.sort(), 'ACCESS-VAULT-ROUTES').toEqual(['DELETE /api/vault/:id', 'GET /api/vault/:id', 'POST /api/vault'])
    expect(rest.every((line) => line.endsWith('administration') || line.includes('vault-ssh') || line.includes('class:')), 'ACCESS-VAULT-ROUTES').toBe(true)
    // the sub-routes that share the `:id` shape are other rules (bindings, scan, ssh-servers), not this group
    expect(['/api/vault/bindings', '/api/vault/scan', '/api/vault/ssh-servers'].map((path) => accessOf(matchRouteRule('GET', path)!).group)).not.toContain('vault-secret')
  })

  it('ACCESS-VAULT-DECIDE: the pairs of the brief: nautilus passes on IMMICH_STAGE_OS_API_KEY and not on IMMICH_OS_API_KEY; an unlisted id, a non-stage POST and DELETE pass for nobody', () => {
    expect(
      {
        nautilusGetStageKey: getAs(N, 'IMMICH_STAGE_OS_API_KEY'),
        nautilusGetNasKey: getAs(N, 'IMMICH_OS_API_KEY'),
        nautilusGetUnlisted: getAs(N, 'IMMICH_STAGE_SOMETHING'),
        nautilusStageInitPair: [getAs(N, 'IMMICH_STAGE_ADMIN_PASSWORD'), postAs(N, 'IMMICH_STAGE_ADMIN_PASSWORD')],
        nautilusSharedTool: [getAs(N, 'IMMICH_STAGE_OWNER_PASSWORD'), postAs(N, 'IMMICH_STAGE_OWNER_PASSWORD'), postAs(N, 'IMMICH_STAGE_OS_SHARED_API_KEY')],
        nautilusPostNonStage: postAs(N, 'IMMICH_OS_API_KEY'),
        acrobotStagePairs: [getAs(A, 'IMMICH_STAGE_OS_API_KEY'), postAs(A, 'IMMICH_STAGE_OS_API_KEY'), getAs(A, 'IMMICH_STAGE_OWNER_PASSWORD'), postAs(A, 'IMMICH_STAGE_OWNER_PASSWORD')],
        acrobotNas: [getAs(A, 'IMMICH_OS_API_KEY'), postAs(A, 'IMMICH_OS_API_KEY'), postAs(A, 'GITHUB_TOKEN')],
        murenaSharedToolPairs: [getAs(G, 'IMMICH_STAGE_ADMIN_PASSWORD'), getAs(G, 'IMMICH_STAGE_OWNER_PASSWORD'), postAs(G, 'IMMICH_STAGE_OWNER_PASSWORD'), postAs(G, 'IMMICH_STAGE_BUSINESS_PASSWORD'), getAs(G, 'IMMICH_STAGE_OS_SHARED_API_KEY'), postAs(G, 'IMMICH_STAGE_OS_SHARED_API_KEY')],
        murenaNotNautilusKey: [getAs(G, 'IMMICH_STAGE_OS_API_KEY'), postAs(G, 'IMMICH_STAGE_OS_API_KEY'), postAs(G, 'IMMICH_STAGE_ADMIN_PASSWORD')],
        deleteNautilus: deleteAs(N, 'IMMICH_STAGE_OS_API_KEY'),
        deleteAcrobot: deleteAs(A, 'IMMICH_STAGE_OS_API_KEY'),
        deleteMurena: deleteAs(G, 'IMMICH_STAGE_OWNER_PASSWORD'),
        deleteSession: deleteAs(S, 'IMMICH_STAGE_OS_API_KEY'),
        sessionGetNas: getAs(S, 'IMMICH_OS_API_KEY'),
        sessionPostAny: postAs(S, 'ANYTHING'),
        legacy: [getAs(L, 'IMMICH_STAGE_OS_API_KEY'), postAs(L, 'IMMICH_STAGE_OS_API_KEY')],
        device: [getAs(D, 'IMMICH_STAGE_OS_API_KEY'), postAs(D, 'IMMICH_STAGE_OS_API_KEY')],
      },
      'ACCESS-VAULT-DECIDE',
    ).toEqual({
      nautilusGetStageKey: true,
      nautilusGetNasKey: false,
      nautilusGetUnlisted: false,
      nautilusStageInitPair: [true, true],
      nautilusSharedTool: [false, false, false],
      nautilusPostNonStage: false,
      acrobotStagePairs: [true, true, true, true],
      acrobotNas: [false, false, false],
      murenaSharedToolPairs: [true, true, true, true, true, true],
      murenaNotNautilusKey: [false, false, false],
      deleteNautilus: false,
      deleteAcrobot: false,
      deleteMurena: false,
      deleteSession: true,
      sessionGetNas: true,
      sessionPostAny: true,
      legacy: [false, false],
      device: [false, false],
    })
  })

  it('ACCESS-VAULT-EXACT: an id is matched whole, as it is: no re-casing, no padding, no suffix, no wildcard, nothing for a missing id', () => {
    expect(
      [
        vaultSecretAgents('GET', 'IMMICH_STAGE_OS_API_KEY'),
        vaultSecretAgents('GET', 'immich_stage_os_api_key'),
        vaultSecretAgents('GET', ' IMMICH_STAGE_OS_API_KEY'),
        vaultSecretAgents('GET', 'IMMICH_STAGE_OS_API_KEY2'),
        vaultSecretAgents('GET', 'IMMICH_STAGE_*'),
        vaultSecretAgents('GET', ''),
        vaultSecretAgents('GET', null),
        vaultSecretAgents('DELETE', 'IMMICH_STAGE_OS_API_KEY'),
        vaultSecretAgents('PUT', 'IMMICH_STAGE_OS_API_KEY'),
      ],
      'ACCESS-VAULT-EXACT',
    ).toEqual([['nautilus', 'acrobot'], [], [], [], [], [], [], [], []])
  })
})

describe('the group names (ACCESS_ENFORCE_GROUPS)', () => {
  it('ACCESS-GROUP-NAMES: every group a rule carries is a valid value of the setting, and the first value is there', () => {
    const carried = [...new Set(ROUTE_RULES.map((rule) => accessOf(rule).group))]
    expect(carried.filter((name) => !ACCESS_GROUP_NAMES.includes(name)), 'ACCESS-GROUP-NAMES').toEqual([])
    expect(['vault-secret', 'administration', 'class:KRITIKUS'].filter((name) => !ACCESS_GROUP_NAMES.includes(name)), 'ACCESS-GROUP-NAMES').toEqual([])
    expect(new Set(ACCESS_GROUP_NAMES).size, 'ACCESS-GROUP-NAMES: no name twice').toBe(ACCESS_GROUP_NAMES.length)
  })
})

