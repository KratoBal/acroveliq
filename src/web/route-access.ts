// The access matrix (acrovelIQ P0-1, PR 3a): who may call which route.
//
// Derived, not hand-filled route by route: every rule in route-rules.ts gets
// a default from its CLASS, and the plan's groups (exchange/acroveliq-p0-1-
// implementacios-terv-2026-10-12.md, section 3) override it where they say so.
// The readable list is docs/access-matrix.md, generated from this file
// (scripts/access-matrix.ts); a test keeps the two equal.
//
// This module only DECIDES. The setting, the dispatcher check and the owner
// lookups are in access-enforcement.ts (PR 3b).
//
// The callers (columns):
//   S  Balázs's logged-in session
//   A  the main agent's own token (acrobot)
//   G  another agent's own token
//   L  the old shared token ("legacy"), during the transition
//   D  a device key (a phone, the Bridge): a portable secret on a device. It
//      reads everything and makes the usual writes, but no administrative or
//      approving operation (acrobot, 2026-10-12, 28623; Balázs may decide
//      otherwise at deployment)
// Federation callers reach only the two wire endpoints (the auth gate scopes
// them); the decision lets them through exactly there.
//
// A grant is `yes`, `no` or `own`: the caller's own record only. Where the
// owner of a request is (a path parameter, a query parameter, a body field, a
// record looked up by id) is declared per group; access-enforcement.ts
// resolves it.

import { ROUTE_RULES, type RouteClass, type RouteRule } from './route-rules.js'

export type Column = 'S' | 'A' | 'G' | 'L' | 'D'
export type Grant = 'yes' | 'no' | 'own'
export const COLUMNS: readonly Column[] = ['S', 'A', 'G', 'L', 'D']

export type OwnerSource =
  | { from: 'param'; name: string }
  | { from: 'query'; name: string }
  | { from: 'body'; name: string; defaultsToMain?: boolean }
  | { from: 'lookup'; record: LookupRecord; param: string }
  // the agents the closed vault allowlist names for (this verb, this secret id): VAULT_SECRET_ALLOWLIST
  | { from: 'vault-secret' }

/**
 * A record looked up by an id in the path (the named parameter): its owner. A card's assignee, a
 * schedule's agent, a message's recipient, a memory's writer; a message's
 * participants (either may read it).
 */
export type LookupRecord =
  | 'kanban-card' | 'schedule' | 'message-participants' | 'message-recipient' | 'message-closer' | 'memory' | 'approval-decider'

/**
 * A sub-agent's command stop (an approval row of this category) is judged by the main agent (owner decision
 * 2026-10-27 09:17 UTC, #311). Here, not in routes/approvals.ts, so the access check reads it without the route module.
 */
export const BASH_COMMAND_CATEGORY = 'bash_command'

export interface Access {
  grants: Record<Column, Grant>
  /** Where the owner of a request is, for an `own` grant. */
  owner?: OwnerSource
  /** The group that set this, or the class default. */
  group: string
  why: string
  /** Set when the group gave the shared token (L) this route and the legacy minimum took it away. */
  legacyMinimum?: true
}

const g = (S: Grant, A: Grant, G: Grant, L: Grant, D: Grant): Record<Column, Grant> => ({ S, A, G, L, D })

/** The default of a class, before any group. */
const CLASS_DEFAULT: Record<RouteClass, Omit<Access, 'group'>> = {
  NYILVANOS: { grants: g('yes', 'yes', 'yes', 'yes', 'yes'), why: 'no authentication at all' },
  OLVASO: { grants: g('yes', 'yes', 'yes', 'yes', 'yes'), why: 'reads, no secret' },
  // most writes here are the agents' own telemetry (token use, spans, tool log)
  ERZEKENY: { grants: g('yes', 'yes', 'yes', 'yes', 'yes'), why: 'shared state, no owner' },
  KRITIKUS: { grants: g('yes', 'no', 'no', 'no', 'no'), why: 'critical: only from the session, unless a group opens it' },
}

interface Group extends Omit<Access, 'group'> {
  name: string
  match: (rule: RouteRule) => boolean
}

const is = (method: string, path: string) => (rule: RouteRule) => rule.method === method && rule.path === path
const any = (...tests: Array<(rule: RouteRule) => boolean>) => (rule: RouteRule) => tests.some((t) => t(rule))
const writes = (rule: RouteRule) => rule.method !== 'GET'

/** Modules whose writes are administration: profiles, autonomy, settings, updates, migration, vault, security... */
const ADMIN_MODULES = new Set([
  'settings', 'updates', 'migrate', 'vault-ssh', 'vault-ssh-keys', 'security', 'onboarding', 'autonomy', 'profiles',
  'auth', 'connectors', 'connectors-hu', 'federation', 'fleet', 'skills', 'agents-skills', 'voice', 'bridge-service-ports',
])

/**
 * THE VAULT'S SECRET ROUTES DECIDE ON (AGENT, SECRET ID, VERB), NOT ON THE ROUTE (acrobot 68727, barracuda 68726; task p0-1-vault-allowlist).
 *
 * Until now every non-reading vault route was the session's alone, so an agent that stores or reads one stage key (the Immich stage
 * tools) could only pass if the whole route was opened to it: any secret, for any agent. This list is the OTHER shape: a small CLOSED
 * list in code (not in a setting: widening it is a code change with a review). Everything not on it keeps today's rule (the session
 * only), and DELETE is on it for nobody.
 *
 * IT IS WRITTEN PER TOOL, and the flat list below is derived from that, so each line answers "which tool needs this":
 *   - the tool runs as these agents (the review decides who; barracuda 68735, acrobot 68737);
 *   - the ids it READS, and the ids it STORES (names only, no value ever).
 * EVERY TOOL READS BACK WHAT IT STORES (its `vaultSet` is a POST and then a GET of the same id) and starts with a GET: a POST with no GET beside
 * it is worse than none (the POST goes through, the read-back is refused, and the tool undoes its side: the stage init deletes the Immich key it
 * just made, while the vault already holds its value). So a stored id is always also a readable one for the same agents, by construction here
 * and by a test over the flat list (ACCESS-VAULT-READ-BACK).
 *
 * The NAS tool's ids (immich-nas-init.mjs: IMMICH_ADMIN_API_KEY, IMMICH_OS_USER_PASSWORD, IMMICH_OS_API_KEY, the live business key) are NOT
 * here: they stay the session's.
 */
interface VaultTool {
  /** The tool, for the reader; not used in a decision. */
  tool: string
  /** The agents that run it, and so get its ids. */
  agents: readonly string[]
  reads: readonly string[]
  stores: readonly string[]
}

const VAULT_TOOLS: readonly VaultTool[] = [
  {
    // nautilus's stage init: reads the admin password and the OS key, stores both (acrobot runs it as the intermediate runner)
    tool: 'agents/nautilus/immich-stage/eszkoz/immich-stage-init.mjs',
    agents: ['nautilus', 'acrobot'],
    reads: ['IMMICH_STAGE_ADMIN_PASSWORD', 'IMMICH_STAGE_OS_API_KEY'],
    stores: ['IMMICH_STAGE_ADMIN_PASSWORD', 'IMMICH_STAGE_OS_API_KEY'],
  },
  {
    // the shared-album shape: reads the admin password (never stores it), reads and stores the owner and business accounts' passwords and the
    // business account's shared-album key. murena wrote and ran it; acrobot runs it too. NOT IMMICH_STAGE_OS_API_KEY (nautilus's tool).
    tool: 'scripts/immich-stage-megosztott-init.mjs',
    agents: ['murena', 'acrobot'],
    reads: ['IMMICH_STAGE_ADMIN_PASSWORD'],
    stores: ['IMMICH_STAGE_OWNER_PASSWORD', 'IMMICH_STAGE_BUSINESS_PASSWORD', 'IMMICH_STAGE_OS_SHARED_API_KEY'],
  },
]

export interface VaultSecretGrant {
  verb: 'GET' | 'POST'
  id: string
  agents: readonly string[]
}

/** The flat closed list: one line per (verb, secret id), the agents of every tool that needs it; a stored id is also read (the read-back). */
function flatten(tools: readonly VaultTool[]): VaultSecretGrant[] {
  const lines = new Map<string, { verb: 'GET' | 'POST'; id: string; agents: string[] }>()
  const add = (verb: 'GET' | 'POST', id: string, agents: readonly string[]) => {
    const line = lines.get(`${verb} ${id}`) ?? { verb, id, agents: [] }
    for (const agent of agents) if (!line.agents.includes(agent)) line.agents.push(agent)
    lines.set(`${verb} ${id}`, line)
  }
  for (const tool of tools) {
    for (const id of [...tool.reads, ...tool.stores]) add('GET', id, tool.agents)
    for (const id of tool.stores) add('POST', id, tool.agents)
  }
  return [...lines.values()].sort((x, y) => (x.verb === y.verb ? 0 : x.verb === 'GET' ? -1 : 1))
}

export const VAULT_SECRET_ALLOWLIST: readonly VaultSecretGrant[] = flatten(VAULT_TOOLS)

/** The agents the list names for this verb on this secret id; none for an unknown id, a missing one, or any other verb (DELETE included). */
export function vaultSecretAgents(verb: string, id: string | null | undefined): string[] {
  if (!id) return []
  return VAULT_SECRET_ALLOWLIST.filter((grant) => grant.verb === verb && grant.id === id).flatMap((grant) => [...grant.agents])
}

/** The plan's groups. The first that matches a rule sets its access. */
const GROUPS: Group[] = [
  {
    name: 'approval-decide',
    match: is('PATCH', '/api/approvals/:id'),
    grants: g('yes', 'own', 'no', 'no', 'no'),
    owner: { from: 'lookup', record: 'approval-decider', param: 'id' },
    why: 'a human decides, not a language model: only from the session (plan 2.4); the owner\'s Discord reply is checked on the server and decides as the session (PR 4, approval-discord.ts). The one exception is the owner\'s later, narrower decision (2026-10-27 09:17 UTC, #311): the main agent decides a sub-agent\'s bash_command row, never its own and no other category',
  },
  {
    name: 'decision-decide',
    match: is('POST', '/api/decisions/:id'),
    grants: g('yes', 'no', 'no', 'no', 'no'),
    why: 'Dontéseim V1: the owner decides from the owner\'s own session (Balázs, 2026-10-14 08:52:26 UTC, requirement 1); the handler holds it in every access mode',
  },
  {
    name: 'decision-discord-reply',
    match: is('POST', '/api/decisions/:id/discord-reply'),
    grants: g('no', 'yes', 'no', 'no', 'no'),
    why: 'Dontéseim V1: the main agent attaches the Discord message the owner answered in; it decides nothing, the owner confirms on the page',
  },
  {
    name: 'approval-request',
    match: is('POST', '/api/approvals'),
    grants: g('yes', 'yes', 'yes', 'yes', 'yes'),
    why: 'anyone may ask; the decision is the gate',
  },
  {
    name: 'federation-wire',
    match: any(is('POST', '/api/federation/inbox'), is('GET', '/api/federation/manifest')),
    grants: g('yes', 'no', 'no', 'no', 'no'),
    why: 'the federation wire endpoints: peers reach them with their own scoped token (handled apart), not fleet tokens',
  },
  {
    name: 'message-send',
    match: is('POST', '/api/messages'),
    grants: g('yes', 'yes', 'yes', 'yes', 'yes'),
    why: 'anyone may send; the stored sender is the token\'s owner, never the body\'s `from` (PR 3b); the shared token sends as `legacy-ismeretlen`, marked unverified',
  },
  {
    name: 'message-state',
    match: is('PUT', '/api/messages/:id'),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'lookup', record: 'message-closer', param: 'id' },
    why: 'closing a message can inject text into a pane: an agent only its own messages (the recipient); the sender may withdraw its own message while it is still pending (a wrong recipient, the documented message-close), never a delivered one',
  },
  {
    name: 'message-read',
    match: any(is('GET', '/api/messages'), is('GET', '/api/messages/backlog'), is('GET', '/api/messages/threads')),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'query', name: 'agent' },
    why: 'an agent reads its own messages (plan 3)',
  },
  {
    name: 'message-status',
    match: is('GET', '/api/messages/:id/status'),
    grants: g('yes', 'yes', 'yes', 'yes', 'yes'),
    why: 'the delivery state of one message (who, to whom, the state, the times) is no secret and carries neither the text nor the receipt: any agent may ask whether a message it SENT TO somebody else, or one it was told of, arrived; the full read below keeps its own rule (acrobot 68787, barracuda 68721 e)',
  },
  {
    name: 'message-read-one',
    match: is('GET', '/api/messages/:id'),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'lookup', record: 'message-participants', param: 'id' },
    why: 'an agent reads its own messages, sent or received (plan 3)',
  },
  {
    name: 'schedule-create',
    match: is('POST', '/api/schedules'),
    grants: g('yes', 'own', 'own', 'no', 'no'),
    owner: { from: 'body', name: 'agent', defaultsToMain: true },
    why: 'only its own scheduled task; on another agent only from the session (plan 3); an agent-created task runs with a peer frame (PR 3b)',
  },
  {
    name: 'schedule-change',
    match: any(
      is('PUT', '/api/schedules/:name'),
      is('DELETE', '/api/schedules/:name'),
      is('POST', '/api/schedules/:name/toggle'),
      is('POST', '/api/schedules/:name/run'),
    ),
    grants: g('yes', 'own', 'own', 'no', 'no'),
    owner: { from: 'lookup', record: 'schedule', param: 'name' },
    why: 'only its own scheduled task, run-now included (plan 3); an update that would move it to another agent is not its own',
  },
  {
    name: 'agent-lifecycle',
    match: (r) =>
      r.method === 'POST' && (/^\/api\/agents\/:name\/(start|stop|restart)$/.test(r.path) || r.path === '/api/marveen/restart'),
    grants: g('yes', 'yes', 'no', 'no', 'no'),
    why: 'starting, stopping, restarting agents: the session and the main agent (plan 3)',
  },
  {
    name: 'terminal-write',
    match: (r) => r.module === 'agent-terminal' && r.method === 'POST',
    grants: g('yes', 'no', 'no', 'no', 'no'),
    why: 'text into a pane: only the session; the main agent keeps its tmux path, which the OS permissions govern (plan 3)',
  },
  {
    name: 'session-read',
    match: any(is('GET', '/api/agents/:name/pane/stream'), is('GET', '/api/agents/:name/conversation')),
    grants: g('yes', 'yes', 'own', 'no', 'yes'),
    owner: { from: 'param', name: 'name' },
    why: 'another agent\'s whole session: the supervisor and the agent itself; a device reads it (the phone dashboard shows panes; acrobot\'s D list names no read)',
  },
  {
    name: 'agent-taskstate',
    match: (r) => r.module === 'agent-taskstate' && writes(r),
    grants: g('yes', 'own', 'own', 'no', 'no'),
    owner: { from: 'param', name: 'agent' },
    why: 'switches the pane-injection permission of an agent: only its own',
  },
  {
    name: 'agent-self-settings',
    match: (r) => r.class === 'ERZEKENY' && r.path.startsWith('/api/agents/:name/'),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'param', name: 'name' },
    why: 'an agent\'s own settings (context guard, auto-restart, avatar, capabilities, its channel tests and invites)',
  },
  {
    name: 'fleet-reads',
    match: (r) => r.module === 'fleet-reads',
    grants: g('yes', 'yes', 'no', 'no', 'no'),
    why: 'B29: the main agent\'s fixed reads of the fleet database (access decisions, messages, the tool log, the shared token\'s caller hints): its session cannot open the database once it runs under its own user; no other caller needs them',
  },
  {
    name: 'log-prune',
    match: is('POST', '/api/tool-log/prune'),
    grants: g('yes', 'yes', 'no', 'no', 'no'),
    why: 'deletes the shared tool log: the session and the main agent',
  },
  {
    name: 'memory-change',
    match: (r) => r.module === 'memories' && writes(r) && r.path === '/api/memories/:id',
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'lookup', record: 'memory', param: 'id' },
    why: 'an agent changes or deletes only its own memories; an update that would move one to another writer is not its own',
  },
  {
    name: 'memory-write',
    match: (r) => r.module === 'memories' && writes(r),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'body', name: 'agent_id', defaultsToMain: true },
    why: 'an agent writes its own namespace (plan 3). `shared` is a category: the record still names its writer, so that must be the caller. A missing agent_id is the main agent\'s, so it is not "own"',
  },
  {
    name: 'daily-log-write',
    match: is('POST', '/api/daily-log'),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'body', name: 'agent_id', defaultsToMain: true },
    why: 'an agent writes its own daily log (plan 3)',
  },
  {
    name: 'kanban-card-change',
    match: (r) => r.module === 'kanban' && /^\/api\/kanban\/:id(\/(move|archive|unarchive|labels|labels\/:labelId|breakdown|breakdown\/accept|measure))?$/.test(r.path) && writes(r),
    grants: g('yes', 'yes', 'own', 'yes', 'yes'),
    owner: { from: 'lookup', record: 'kanban-card', param: 'id' },
    why: 'an agent changes the cards assigned to it (plan 3); it hands one on only to the main agent, the escalation the dispatch asks for (assigning is the main agent\'s job, acrobot 28671); creating a card and commenting stay open; the measurement (last measured field) rewrites the card\'s own basis and result, so it follows the card\'s owner too',
  },
  {
    name: 'vault-secret',
    // only the three routes that carry ONE secret's id; every other vault route stays administration (the session only)
    match: any(is('GET', '/api/vault/:id'), is('POST', '/api/vault'), is('DELETE', '/api/vault/:id')),
    grants: g('yes', 'own', 'own', 'no', 'no'),
    owner: { from: 'vault-secret' },
    why: 'a secret by its id: the session, and an agent only for the (verb, secret id) pairs the closed list in route-access.ts names (VAULT_SECRET_ALLOWLIST); delete: the session only',
  },
  {
    name: 'administration',
    // the vault's non-reading routes too (GET /api/vault/scan writes)
    match: (r) => (ADMIN_MODULES.has(r.module) && writes(r)) || (r.path.startsWith('/api/vault') && r.class !== 'OLVASO'),
    grants: g('yes', 'no', 'no', 'no', 'no'),
    why: 'profiles, autonomy, settings, updates, migration, vault, security, connectors, federation: only the session (plan 3)',
  },
  {
    name: 'voice-directive-self',
    match: is('GET', '/api/voice/directive'),
    grants: g('yes', 'own', 'own', 'no', 'no'),
    owner: { from: 'query', name: 'agent' },
    why: "an agent's own voice message: the transcript of its own channel's file and its reply directive, which carries no token (the reply reads the caller's own); it used to return the SHARED token (barracuda, #20), so the session only, and the agents' own hook got 403",
  },
]

/**
 * EVERY GROUP NAME A RULE CAN CARRY (`Access.group`): the named groups above and the class defaults (`class:KRITIKUS`, ...). Derived, so a new
 * group is a valid name at once; ACCESS_ENFORCE_GROUPS (access-enforcement.ts) is read against this list.
 */
export const ACCESS_GROUP_NAMES: readonly string[] = [
  ...GROUPS.map((group) => group.name),
  ...Object.keys(CLASS_DEFAULT).map((cls) => `class:${cls}`),
]

/**
 * The legacy minimum (P0-1 deployment steps, point 6): the old shared token
 * (L) keeps only the routes its residual callers really used. Every other
 * route is L `no`, whatever its group or class says; S, A, G and D do not
 * change.
 *
 * The evidence (acrobot, 2026-10-15, 30997): the request_actors log of the
 * last 24 hours, actor `legacy`, read on the live tree. The agents moved to
 * their own tokens around 2026-10-14 09:45; these are the routes the shared
 * token still called after that. The heavy legacy rows of the same 24 hours
 * (task timeline, recall, tool log, drain-inbox...) all stopped at the move:
 * they were the agents themselves. GET /api/agents/:name/pane/stream was
 * called once after it too, but it is a session read and stays L `no` (its
 * group already says so).
 *
 * POST /api/messages was on the list for the channels.sh guard's alert, and
 * came off (barracuda, #164 review, 31012; acrobot 31015): the shared token is
 * readable by every sub-agent, and with this route open the sender check (a
 * registered name) lets any of them send in another registered agent's name,
 * the main agent's included. The guard's calls got 403 from that check anyway,
 * and since #162 it writes server-side; no successful caller depended on it.
 * Who else still posts with the shared token, legacy_callers (auth-
 * principals.ts) shows by its hints.
 *
 * In `naplo` (the setting today) this denies nothing: it only changes what
 * the log records as would-deny. Before `legacy-szukitett`, the preflight
 * (`npx tsx scripts/access-preflight.ts --mode legacy-szukitett --napok N`)
 * lists whatever rarer caller this list missed. Adding a route here is a
 * code change with a review, like any other grant.
 */
export const LEGACY_KEPT: ReadonlySet<string> = new Set([
  'GET /api/messages',
  'GET /api/daily-log',
  'GET /api/kanban',
  'GET /api/schedules',
  'GET /api/agents',
  'GET /api/agents/activity',
  'GET /api/updates',
  'GET /api/updates/status',
  'GET /api/terminal-input',
  'GET /api/memories',
])

const LEGACY_MINIMUM_WHY =
  'the shared token keeps only the routes its residual callers used (P0-1 deployment steps, point 6; route-access.ts LEGACY_KEPT)'

/** The access of one rule: its group's, or its class default, then the legacy minimum. */
export function accessOf(rule: RouteRule): Access {
  const group = GROUPS.find((candidate) => candidate.match(rule))
  let access: Access
  if (group) {
    const { name, match: _match, ...rest } = group
    access = { ...rest, group: name }
  } else {
    access = { ...CLASS_DEFAULT[rule.class], group: `class:${rule.class}` }
  }
  if (access.grants.L === 'no' || LEGACY_KEPT.has(`${rule.method} ${rule.path}`)) return access
  return { ...access, grants: { ...access.grants, L: 'no' }, legacyMinimum: true }
}

export type Caller =
  | { column: Column; name: string }
  | { column: 'F'; name: string } // a federation peer

export interface Decision {
  allowed: boolean
  reason: string
}

/**
 * The decision for one request. `rule` is the route rule it answers to
 * (route-match.ts), null when none does: then only the session passes
 * (default-deny for every token). `owner` is the request's owner, resolved
 * from the group's OwnerSource (access-enforcement.ts): one name, or the
 * names any of which is the caller's own (a message's two parties).
 */
export function decide(rule: RouteRule | null, caller: Caller, owner?: string | readonly string[] | null): Decision {
  if (caller.column === 'F') {
    const wire = rule !== null && accessOf(rule).group === 'federation-wire'
    return { allowed: wire, reason: wire ? 'federation wire endpoint' : 'a federation peer only reaches the wire endpoints' }
  }
  if (rule === null) {
    return caller.column === 'S'
      ? { allowed: true, reason: 'no rule; the session passes' }
      : { allowed: false, reason: 'no rule for this route: default-deny' }
  }
  const access = accessOf(rule)
  const grant = access.grants[caller.column]
  if (grant === 'yes') return { allowed: true, reason: access.group }
  if (grant === 'no') {
    const why = caller.column === 'L' && access.legacyMinimum ? `legacy-minimum: ${LEGACY_MINIMUM_WHY}` : access.why
    return { allowed: false, reason: `${access.group}: ${why}` }
  }
  const owners = owner == null ? [] : typeof owner === 'string' ? [owner] : owner
  if (owners.includes(caller.name)) return { allowed: true, reason: `${access.group}: own` }
  return { allowed: false, reason: `${access.group}: not its own (owner ${owners.join(', ') || 'unknown'})` }
}

/**
 * What must be settled before the setting leaves `naplo` (barracuda, #22
 * review). At the top of the list, not among its 300 rows.
 */
const BEFORE_ENFORCING = [
  '## Döntendő a bekapcsolás előtt',
  '',
  'A beállítás (`ACCESS_MODE`) alapból `naplo`: semmit nem tilt, csak naplózza, mit tiltana. A `kikenyszerit`',
  'vagy a `legacy-szukitett` állás előtt ezeket kell eldönteni vagy lemérni:',
  '',
  '1. **A telefon hangja (D).** A voice modul minden írása adminisztráció, tehát a `POST /api/voice/stt`, a',
  '   `/api/voice/tts` és a `/api/voice/modality/set` csak S. Ha a telefonos felület ezeket hívja, a hangja a',
  '   kikényszerítéskor elnémul. Mérés: a `request_actors` naplóban `device:` szereplő a voice sorokon.',
  '2. **A jóváhagyás (A).** A `PATCH /api/approvals/:id` csak S. Ma az Acrobot zárja le a jóváhagyásokat Balázs',
  '   szöveges válasza után. A PR 4 óta a szerver maga olvassa és ellenőrzi a Discord-választ (egyszer használható,',
  '   a kéréshez kötött kód, lejárattal), és S-ként dönt; ez az `APPROVAL_DISCORD_CHANNEL_ID`, `_USER_IDS` és',
  '   `_DECIDER` beállításával kapcsol be. A kikényszerítés csak akkor fordulhat, ha ez be van állítva és egy',
  '   valódi jóváhagyáson mérten működött, különben a jóváhagyási lánc megáll. Egy kivétel: egy alágens',
  '   `bash_command` sorát az A dönti el (Balázs döntése, 2026-10-27 09:17 UTC, #311), a sajátját és más kategóriát nem.',
  '3. **A régi token (L) kritikus útjai.** Amit ma a közös token kritikus úton hív, az a kikényszerítéskor',
  '   eltörik (például a `POST /api/schedules`). A kapcsoló csak akkor fordul, ha az',
  '   `npx tsx scripts/access-preflight.ts` listája üres (kilépési kód 0): ez a naplóból sorolja fel, mit',
  '   tiltott volna. Ez eljárás, nem zár: a beállítást a kód nem tagadja meg. Az L oszlop 2026-10-15 óta a',
  '   minimum: csak az az útvonal ✓, amit a régi token az ágensek saját tokenre váltása után még hívott (lásd',
  '   lent, „A régi token minimuma”), és az üzenetküldés sem ezek között van: a közös tokennel bármely al-ágens',
  '   egy másik regisztrált ágens nevében küldhetne. Egy ritkábban futó hívót a 24 órás mérés nem lát: a preflight',
  '   `--napok` értéke a legritkább ütemezett feladat periódusa fölött legyen. Hogy ki hív még közös tokennel, azt',
  '   az `npx tsx scripts/legacy-callers.ts --napok N` mutatja (user-agent, önbevallott név, cím: nyom, nem azonosság).',
  '4. **Az önbevallott szereplők.** Az üzenet feladóját, a jóváhagyás kérőjét és eldöntőjét, az átadó rekord',
  '   `agent` mezőjét, a tokenmérési esemény `actor` mezőjét és az ütemezett feladat szerzőjét a szerver a',
  '   tokenből tölti ki (`src/web/actor-claims.ts`). A régi közös token senkit nem nevez meg: `naplo` állásban',
  '   az ő mezője önbevallott marad, a másik két állásban `legacy-ismeretlen`, nem ellenőrzött jelöléssel. Egy',
  '   eszköz `kikenyszerit` állásban `device:<név>` néven ír, nem bármelyik ágens nevében. A bekapcsolás előtt',
  '   tehát minden ágensnek saját tokennel kell hívnia, különben a feladója ismeretlen lesz.',
  '6. **Csoportonkénti kikényszerítés (`ACCESS_ENFORCE_GROUPS`).** Az `ACCESS_MODE` globális: a `kikenyszerit` minden útvonalon tilt. Egy KÜLÖN',
  '   kapcsoló, a `.env`-ben, vesszővel elválasztott csoportnevekkel (a mátrix „Csoport” oszlopa; az első érték: `vault-secret`), csak azokat a csoportokat',
  '   tartatja be, bármi is az `ACCESS_MODE`; az `ACCESS_MODE`-hoz nem nyúl. Üres vagy hiányzó: a mai viselkedés, semmi nem változik. Egy ismeretlen',
  '   csoportnév (elírás) induláskor hangos hiba, és a szigorúbb irányba esik: MINDEN csoport kikényszerített (ahogy az `ACCESS_MODE` elírása is a',
  '   `kikenyszerit`). Egy kikényszerített csoport tiltásai `denied` sorként kerülnek a naplóba (a mód oszlopban `<mód>+csoport`), a többi csoport tiltása',
  '   `would-deny` marad. Visszaállítás: a sor törlése és a dashboard újraindítása. Az elírás mondata (a két beállításé, `ACCESS_MODE` is) nem csak a',
  '   dashboard naplójában áll: a `scripts/access-preflight.ts` kimenete (szöveg és `settings_problems`), a napi preflight jelentése (JELZES) és a',
  '   `fleet-reads/access-beallitasok` válasza (`problems`) is kiírja.',
  '5. **Az ütemezett feladatok.** A `command`, `preCheck` és `targetSession` mezőt (és a `command` típust) API-n',
  '   csak a munkamenet írhatja, MINDEN állásban, `naplo`-ban is (403): ez parancsfuttatási út, nem',
  '   hozzáférési szűrő, és Balázs a beállítástól függetlenül zárta (2026-10-12 11:18:50 UTC). Az ágens vagy a',
  '   közös token által írt feladat a kikényszerítő állásban társ-kerettel fut, nem operátor-kerettel; `naplo`',
  '   állásban marad az operátor-keret, és a futtató naplózza, mi lenne. A váltás után tehát az Acrobot API-n',
  '   létrehozott feladatai is kérésként érkeznek.',
]

/** The readable list (docs/access-matrix.md), from the rules and their access. */
export function renderAccessMatrix(rules: readonly RouteRule[] = ROUTE_RULES): string {
  const mark = (grant: Grant) => (grant === 'yes' ? '✓' : grant === 'no' ? '✗' : 'saját')
  const owner = (source?: OwnerSource) =>
    !source
      ? ''
      : source.from === 'lookup'
        ? `rekord: ${source.record} (:${source.param})`
        : source.from === 'vault-secret'
          ? 'zárt lista: (ige, titokazonosító) -> ágensek (VAULT_SECRET_ALLOWLIST)'
          : `${source.from}: ${source.name}`
  const lines = [
    '# Jogosultsági mátrix (acrovelIQ P0-1)',
    '',
    'Generálva: `npx tsx scripts/access-matrix.ts > docs/access-matrix.md`, a `src/web/route-access.ts` és a',
    '`src/web/route-rules.ts` alapján. Kézzel ne szerkeszd: egy teszt ellenőrzi, hogy egyezik a kóddal.',
    '',
    'Oszlopok: **S** Balázs munkamenete, **A** az Acrobot tokenje, **G** egy másik ágens tokenje,',
    '**L** a régi közös token, **D** egy eszköz-kulcs (telefon, Bridge). „saját”: csak a hívó saját rekordja.',
    '',
    '**A D oszlop külön döntés** (acrobot, 2026-10-12, 28623): a D mindent olvas és a szokásos írásokat',
    'megkapja, de adminisztratív és jóváhagyó műveletet nem. Balázs a telepítéskor dönthet másképp.',
    '',
    ...BEFORE_ENFORCING,
    '',
    '| Metódus | Útvonal | Osztály | S | A | G | L | D | Csoport | Tulajdonos |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const rule of rules) {
    const access = accessOf(rule)
    const cells = COLUMNS.map((column) => mark(access.grants[column]))
    lines.push(`| ${rule.method} | \`${rule.path.replace(/\|/g, '\\|')}\` | ${rule.class} | ${cells.join(' | ')} | ${access.group} | ${owner(access.owner)} |`)
  }
  lines.push('', '## A régi token minimuma', '')
  lines.push('Az L oszlopban csak ezek ✓, akármit ad a csoport vagy az osztály (a többi sor L ✗-je innen jön):', '')
  for (const key of LEGACY_KEPT) lines.push(`- \`${key}\``)
  lines.push('', '## A csoportok indoka', '')
  for (const group of GROUPS) lines.push(`- **${group.name}**: ${group.why}`)
  for (const [cls, def] of Object.entries(CLASS_DEFAULT)) lines.push(`- **class:${cls}** (ha egy csoport sem illik): ${def.why}`)
  return lines.join('\n') + '\n'
}
