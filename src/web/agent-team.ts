// --- Team / hierarchy ---
//
// Each agent can declare its role (leader | member), who it reports to, who it
// delegates to, and whether it's allowed to split a task by itself. Mostly
// routing + visualization for multi-tier setups, with ONE security hook:
// resolveSecurityProfileId() derives the applier-pool from `role` (a `leader`
// is the install's tech-lead and keeps Supabase; everyone else is deny-by-default).

import { join } from 'node:path'
import { MAIN_AGENT_ID } from '../config.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { agentDir, readFileOr, listAgentNames, readAgentSecurityProfile } from './agent-config.js'
import { loadProfileTemplate, type ProfileTemplate } from './profiles.js'
import {
  gatedSeed,
  trustedRecordFor,
  writeTrustedRecord,
  type TrustedProfile,
  type TrustedRecord,
} from './agent-profile-store.js'

export interface TeamConfig {
  role: 'leader' | 'member'
  reportsTo: string | null
  delegatesTo: string[]
  autoDelegation: boolean
  // Optional override so an operator can grant "trusted peer" status to an
  // agent outside the usual reportsTo / delegatesTo derivation -- e.g. a
  // cross-team collaborator. Unknown names and self-references are stripped
  // at write time (see writeAgentTeam + sanitizeTeamConfig).
  trustFrom?: string[]
}

export const DEFAULT_TEAM: TeamConfig = {
  role: 'member',
  reportsTo: null,
  delegatesTo: [],
  autoDelegation: false,
  trustFrom: [],
}

/**
 * What the agent's OWN config says about its team. The agent can write this file, so it is never a
 * source of trust: only the input of a gated seed and the comparison behind a WARN
 * (agent-profile-store.ts). Everything else reads readAgentTeam(), which overlays the trusted record.
 */
function readConfigTeam(name: string): TeamConfig {
  const configPath = join(agentDir(name), 'agent-config.json')
  try {
    const config = JSON.parse(readFileOr(configPath, '{}'))
    const raw = config.team
    if (raw && typeof raw === 'object') {
      const role = raw.role === 'leader' ? 'leader' : 'member'
      const reportsTo = typeof raw.reportsTo === 'string' && raw.reportsTo.trim() ? raw.reportsTo.trim() : null
      const delegatesTo = Array.isArray(raw.delegatesTo) ? raw.delegatesTo.filter((x: unknown) => typeof x === 'string') : []
      const autoDelegation = !!raw.autoDelegation
      const trustFrom = Array.isArray(raw.trustFrom) ? raw.trustFrom.filter((x: unknown) => typeof x === 'string') : []
      return { role, reportsTo, delegatesTo, autoDelegation, trustFrom }
    }
  } catch { /* fall through */ }
  return { ...DEFAULT_TEAM, trustFrom: [] }
}

/**
 * Resolve an agent's effective security profile (per-agent Supabase governance,
 * 2026-06-22). Pure + name-agnostic so it is testable and distribution-safe:
 *
 *  - An EXPLICIT non-default stored profile wins (e.g. an agent pinned to
 *    'sub-dev' or 'applier' on this install).
 *  - Otherwise it is ROLE-derived: a `leader` (the install's tech-lead) joins
 *    the applier-pool ('applier' = Supabase retained); everyone else gets the
 *    deny-by-default 'default'. The rule keys off ROLE, never a hardcoded agent
 *    name, so a customer install elevates ITS OWN tech-lead, not ours.
 *
 * NOTE: `reportsTo === null` is the DEFAULT_TEAM value, so it must NOT be the
 * applier signal -- that would exempt every default/new agent and defeat the
 * deny-by-default. The signal is `role === 'leader'`.
 *
 * MAIN_AGENT_ID is exempt by construction: the main agent is not profile-managed
 * (it runs from the host, account-level), so this resolver is never called for it.
 */
export function resolveSecurityProfileId(
  storedProfile: string | null | undefined,
  team: Pick<TeamConfig, 'role'>,
): string {
  const explicit = typeof storedProfile === 'string' ? storedProfile.trim() : ''
  if (explicit && explicit !== 'default') return explicit
  return team.role === 'leader' ? 'applier' : 'default'
}

/** What the agent's own config says: only to seed a missing trusted record and to name a difference. */
function configRecord(name: string): TrustedRecord {
  const team = readConfigTeam(name)
  return {
    profile: readAgentSecurityProfile(name),
    role: team.role,
    reportsTo: team.reportsTo,
    delegatesTo: team.delegatesTo,
    trustFrom: team.trustFrom ?? [],
  }
}

/**
 * Whether a profile and role would run the agent above the seed's ceiling: the leader role (the
 * applier pool), or any profile that resolves to permissive mode (--dangerously-skip-permissions;
 * note that 'default' is permissive too). A seed never gives these; only a dashboard write does.
 */
export function isElevatedProfile(t: TrustedProfile): boolean {
  if (t.role === 'leader') return true
  return loadProfileTemplate(resolveSecurityProfileId(t.profile, { role: t.role })).permissionMode !== 'strict'
}

/** The seed a dashboard write uses for an agent with no record yet: gated, never the raw config. */
function dashboardSeed(name: string): TrustedRecord {
  return gatedSeed(configRecord(name), isElevatedProfile).record
}

/**
 * The trusted record (agent-profile-store.ts): the dashboard's, not the agent's own config, which
 * the agent can write (barracuda's finding, acrobot 31248; the trust graph, #192 review).
 */
export function trustedAgentRecord(name: string): TrustedRecord {
  return trustedRecordFor(name, configRecord(name), isElevatedProfile)
}

/** The trusted profile and role. */
export function trustedAgentProfile(name: string): TrustedProfile {
  const { profile, role } = trustedAgentRecord(name)
  return { profile, role }
}

/**
 * The team as every caller sees it: the security fields (role and the trust graph: reportsTo,
 * delegatesTo, trustFrom) from the trusted record, only autoDelegation from the config. The message
 * router decides <trusted-peer> from this (agent-message-wrap.ts → team-trust.ts), so an agent
 * writing trustFrom into its own config does not become anybody's trusted peer.
 */
export function readAgentTeam(name: string): TeamConfig {
  const config = readConfigTeam(name)
  const t = trustedAgentRecord(name)
  return {
    role: t.role,
    reportsTo: t.reportsTo,
    delegatesTo: [...t.delegatesTo],
    autoDelegation: config.autoDelegation,
    trustFrom: [...t.trustFrom],
  }
}

// A rule that lets an agent read the web: the web tools, or curl/wget through Bash (Security Baseline B52), by its bare name
// or by any path to it (Bash(/usr/bin/curl:*), Bash(/bin/wget ...)): barracuda, review of #453.
const WEB_READING_RULE = /^(WebFetch|WebSearch)(\(|$)|^Bash\((?:\S*\/)?(curl|wget)[\s:*)]/

/** Does this profile let its agent read the web? Only the ALLOW list counts: a deny never makes a reader. */
export function profileReadsWeb(profile: Pick<ProfileTemplate, 'filesystem'>): boolean {
  return (profile.filesystem?.allow ?? []).some((rule) => WEB_READING_RULE.test(rule))
}

/**
 * Does this agent read the web, by its TRUSTED security profile (the record, never its own config)? The
 * message router frames such an agent's messages <untrusted> even towards the main agent (team-trust.ts 3b).
 * THE LIMIT: this reads the profile TEMPLATE's allow list. A permission added to one agent's own settings.json (the
 * allow-list of its repeated commands, 2026-10-19) is not seen here; a WebFetch or a curl rule placed only there would
 * not make the agent a web reader (barracuda, review of #453).
 */
export function agentReadsWeb(name: string): boolean {
  return profileReadsWeb(loadProfileTemplate(resolveAgentSecurityProfile(name)))
}

/** Read-and-resolve for a live agent: from the trusted record, never from the agent's own config. */
export function resolveAgentSecurityProfile(name: string): string {
  const t = trustedAgentProfile(name)
  return resolveSecurityProfileId(t.profile, { role: t.role })
}

export function writeAgentTeam(name: string, team: TeamConfig): void {
  const configPath = join(agentDir(name), 'agent-config.json')
  let config: Record<string, unknown> = {}
  try { config = JSON.parse(readFileOr(configPath, '{}')) } catch {}
  config.team = team
  atomicWriteFileSync(configPath, JSON.stringify(config, null, 2))
  // the role decides the applier pool and the graph decides <trusted-peer>: the trusted record
  // follows the dashboard's write (and only it)
  writeTrustedRecord(
    name,
    { role: team.role, reportsTo: team.reportsTo, delegatesTo: team.delegatesTo, trustFrom: team.trustFrom ?? [] },
    dashboardSeed(name),
  )
}

// Scrub self-references and unknown agent names from a TeamConfig's name
// fields. Returns the cleaned config plus a warnings object the caller
// (the PUT handler) can surface to the UI so an operator isn't silently
// missing the name they just typed.
export interface TeamSanitizeWarnings {
  droppedSelf: string[]   // field names that referenced the agent itself
  droppedUnknown: string[]  // agent ids not present on disk + not MAIN
}

export function sanitizeTeamConfig(
  agentName: string,
  team: TeamConfig,
): { team: TeamConfig; warnings: TeamSanitizeWarnings } {
  const known = new Set<string>(listAgentNames())
  known.add(MAIN_AGENT_ID)
  const warnings: TeamSanitizeWarnings = { droppedSelf: [], droppedUnknown: [] }

  const cleanList = (ids: string[], fieldName: string): string[] => {
    const out: string[] = []
    for (const id of ids) {
      if (id === agentName) {
        if (!warnings.droppedSelf.includes(fieldName)) warnings.droppedSelf.push(fieldName)
        continue
      }
      if (!known.has(id)) {
        warnings.droppedUnknown.push(id)
        continue
      }
      if (!out.includes(id)) out.push(id)  // de-dupe too
    }
    return out
  }

  let reportsTo = team.reportsTo
  if (reportsTo === agentName) {
    warnings.droppedSelf.push('reportsTo')
    reportsTo = null
  } else if (reportsTo && !known.has(reportsTo)) {
    warnings.droppedUnknown.push(reportsTo)
    reportsTo = null
  }

  return {
    team: {
      role: team.role,
      reportsTo,
      delegatesTo: cleanList(team.delegatesTo, 'delegatesTo'),
      autoDelegation: team.autoDelegation,
      trustFrom: cleanList(team.trustFrom ?? [], 'trustFrom'),
    },
    warnings,
  }
}

// Guard against reporting cycles before persisting a new reportsTo. Dragging a
// manager under one of its own (transitive) reports in the Team graph would
// otherwise create a loop (A reports to B, B reports to A), detaching the whole
// subtree from the main agent -- the render only reaches nodes from MAIN, so a
// cycle silently orphans everyone in it. Pure + reader-injected so it is
// testable without touching disk.
//
// Semantics: `reportsTo` is the manager. Setting agentName.reportsTo =
// proposedReportsTo forms the chain agentName -> proposedReportsTo -> (its
// manager) -> ... A cycle exists iff walking that chain upward reaches
// agentName again. MAIN never reports to anyone, so it terminates the walk.
export function reportsToCreatesCycle(
  agentName: string,
  proposedReportsTo: string | null,
  readTeam: (name: string) => Pick<TeamConfig, 'reportsTo'>,
  mainAgentId: string,
): boolean {
  if (!proposedReportsTo || proposedReportsTo === mainAgentId) return false
  if (proposedReportsTo === agentName) return true
  let cursor: string | null = proposedReportsTo
  const visited = new Set<string>()
  while (cursor && cursor !== mainAgentId) {
    if (cursor === agentName) return true
    if (visited.has(cursor)) break  // pre-existing loop elsewhere; don't spin
    visited.add(cursor)
    cursor = readTeam(cursor).reportsTo
  }
  return false
}

// Removing an agent leaves dangling references in other agents' team configs.
// Call this from the DELETE handler: members who reported to the removed leader
// fall back to the main agent, and anyone who delegated to them drops the id.
export function cleanupTeamReferences(removedName: string): void {
  for (const other of listAgentNames()) {
    const team = readAgentTeam(other)
    let dirty = false
    if (team.reportsTo === removedName) {
      team.reportsTo = removedName === MAIN_AGENT_ID ? null : MAIN_AGENT_ID
      dirty = true
    }
    const filteredDelegates = team.delegatesTo.filter(n => n !== removedName)
    if (filteredDelegates.length !== team.delegatesTo.length) {
      team.delegatesTo = filteredDelegates
      dirty = true
    }
    const filteredTrust = (team.trustFrom ?? []).filter(n => n !== removedName)
    if (filteredTrust.length !== (team.trustFrom ?? []).length) {
      team.trustFrom = filteredTrust
      dirty = true
    }
    if (dirty) writeAgentTeam(other, team)
  }
}
