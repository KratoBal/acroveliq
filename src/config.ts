import { CronExpressionParser } from 'cron-parser'
import { hostname } from 'node:os'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readEnvFile } from './env.js'
import { DISTRIBUTION_DEFAULT_AGENT_MODEL } from './config-registry.js'
import { getProviderType, getChannelToken, getChannelChatId, type ChannelProviderType } from './channel-provider.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const PROJECT_ROOT = join(__dirname, '..')
export const STORE_DIR = join(PROJECT_ROOT, 'store')
export const DB_FILENAME = 'claudeclaw.db'
export const PID_FILENAME = 'claudeclaw.pid'

const env = readEnvFile()

// Boot-time settings-override layer. The dashboard Settings page persists
// changes to store/config-overrides.json. config.ts is imported too early to
// use settings-store.ts (that module imports config.ts -> circular), so for
// the boot-consumed registry keys we read that file directly here and layer it
// over .env, matching the settings-store resolution order
// (config-overrides.json > .env > registry default). This is what makes a
// `requiresRestart` registry key (DASHBOARD_PUBLIC_URL, OLLAMA_URL,
// HEARTBEAT_AGENT_ENABLED) actually take effect after a restart -- without it
// the saved override would never be read by the boot-time consumers.
function readConfigOverrides(): Record<string, unknown> {
  try {
    const p = join(STORE_DIR, 'config-overrides.json')
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
const overrides = readConfigOverrides()
// Effective raw value for a registry-backed key consumed at boot:
// config-overrides.json wins, then .env. Callers apply their own default.
function cfg(key: string): string | undefined {
  const ov = overrides[key]
  if (ov !== undefined && ov !== null && String(ov).length > 0) return String(ov)
  return env[key]
}

// The single timezone for this install -- drives BOTH cron scheduling (cron.ts)
// AND every human-facing time render (heartbeat, daily-log, memory labels, etc.).
// One env var (SCHEDULER_TZ) so the whole box shares one zone; falls back to the
// process zone (the TZ env / OS) when unset. Replaces the ~15 hardcoded
// 'Europe/Budapest' literals -- change the zone in ONE place, and an update that
// re-introduces a hardcoded literal is caught by a single grep, not a full review.
// Exported separately so the scheduler's startup reporter can tell "an operator
// pinned this zone" apart from "we fell back to the host zone" -- reading
// process.env there cannot distinguish the two, because cfg() layers
// config-overrides.json over .env and neither lands in process.env. See
// resolveCronTz in web/cron.ts.
//
// A MISSPELLED zone is worse than an unset one. cron-parser throws on every
// parse with an unknown tz ("CronDate: unhandled timestamp: Invalid Date"),
// cronDueBetween's catch turns that throw into "not due", and so EVERY
// scheduled task silently never fires -- a total outage with no error, no
// warning, and a startup report that still looks healthy (it would name the
// configured-but-invalid zone as the winning source). The dashboard Settings
// path is fenced -- SCHEDULER_TZ carries a valueSet that validateSettingValue
// enforces -- but a hand-edited .env or a hand-written config-overrides.json
// reaches here unchecked, and hand-editing .env is the documented way to set
// the zone. So validate once at boot, keep scheduling on the process zone
// (degraded but alive, exactly the unset-value behaviour) and hand the
// rejected value to the startup report rather than scheduling into a void.
function isUsableCronTz(tz: string): boolean {
  // Probe with the ACTUAL consumer, not with Intl. The two disagree on inputs
  // like "+02:00" -- newer ICU accepts offset strings, older rejects them --
  // so an Intl guard answers a different question than the code it protects,
  // engine-dependently. That divergence between a check and its subject is the
  // exact failure class this patch exists to remove; reproducing it inside the
  // fix would be self-defeating. Whatever cron-parser can schedule against is
  // by definition usable here.
  try {
    CronExpressionParser.parse('0 0 * * *', { tz }).next()
    return true
  } catch {
    return false
  }
}

export function resolveAppTz(
  configured: string | undefined,
  systemTz: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): { tz: string; configured?: string; invalid?: string } {
  if (!configured) return { tz: systemTz }
  if (!isUsableCronTz(configured)) return { tz: systemTz, invalid: configured }
  return { tz: configured, configured }
}

const appTz = resolveAppTz(cfg('SCHEDULER_TZ'))
// Only a zone that survived validation counts as "an operator pinned this":
// reporting a rejected value here would tell the operator that the zone the
// scheduler just refused is the one in effect, and would also mask the
// UTC-fallback warning below it (source would read 'SCHEDULER_TZ', never
// 'system-default').
export const SCHEDULER_TZ_CONFIGURED = appTz.configured
export const APP_TZ = appTz.tz
// The configured zone that was REJECTED, if any -- undefined on the healthy
// path. config.ts is imported too early to own a logger (logger imports config
// -> circular), so the loud reporting lives in startScheduleRunner.
export const APP_TZ_INVALID = appTz.invalid

// The model new agents are scaffolded with, and the model the background worker
// sessions run. One key so an install that standardises on a newer model does
// not have to patch three separate literals in src/ (which an update would then
// clobber). Deliberately NOT applied to existing agents: agent-config.json keeps
// whatever model it was created with, so raising this never silently
// reconfigures a running fleet.
export const DEFAULT_AGENT_MODEL =
  cfg('DEFAULT_AGENT_MODEL') || DISTRIBUTION_DEFAULT_AGENT_MODEL

export const TELEGRAM_BOT_TOKEN = env['TELEGRAM_BOT_TOKEN'] ?? ''

// The approval decided on the server from a Discord reply (acrovelIQ P0-1,
// PR 4). Off unless the channel, the allowed Discord users and the decider are
// all set; each is a setting so the owner's choices are configuration, not code.
export const APPROVAL_DISCORD_CHANNEL_ID = (cfg('APPROVAL_DISCORD_CHANNEL_ID') ?? '').trim()
/** Comma-separated Discord user ids whose reply decides. */
export const APPROVAL_DISCORD_USER_IDS = (cfg('APPROVAL_DISCORD_USER_IDS') ?? '')
  .split(',').map((s) => s.trim()).filter(Boolean)
/** The session user the decision is recorded as (the owner, S in the access matrix). */
export const APPROVAL_DISCORD_DECIDER = (cfg('APPROVAL_DISCORD_DECIDER') ?? '').trim()
export const APPROVAL_DISCORD_YES = (cfg('APPROVAL_DISCORD_YES') ?? 'igen').trim().toLowerCase()
export const APPROVAL_DISCORD_NO = (cfg('APPROVAL_DISCORD_NO') ?? 'nem').trim().toLowerCase()
/**
 * A reply decides only as a Discord reply to the request's own message (on by
 * default, barracuda #33): the owner answers what he read, and a code shown
 * elsewhere cannot be used. `off` accepts the code alone.
 */
export const APPROVAL_DISCORD_REQUIRE_REPLY = (cfg('APPROVAL_DISCORD_REQUIRE_REPLY') ?? 'on').trim().toLowerCase() !== 'off'
export const APPROVAL_DISCORD_POLL_SECONDS = Math.max(5, Number(cfg('APPROVAL_DISCORD_POLL_SECONDS') ?? '20') || 20)

// Többmodelles V1, the debate controller (src/debates.ts). Off unless threads are named: a
// debate runs only in these Discord threads (a setting, not the CLAUDE.md table; barracuda 30664).
export const DEBATE_DISCORD_THREADS = (cfg('DEBATE_DISCORD_THREADS') ?? '')
  .split(',').map((s) => s.trim()).filter(Boolean)
/** The Discord users whose messages are the owner's; unset: the approval path's users. */
export const DEBATE_OWNER_IDS = (cfg('DEBATE_OWNER_IDS') ?? '')
  .split(',').map((s) => s.trim()).filter(Boolean)
export const DEBATE_TURN_TIMEOUT_SECONDS = Math.max(60, Number(cfg('DEBATE_TURN_TIMEOUT_SECONDS') ?? '900') || 900)
export const DEBATE_PHASE_TIMEOUT_SECONDS = Math.max(300, Number(cfg('DEBATE_PHASE_TIMEOUT_SECONDS') ?? '3600') || 3600)
export const DEBATE_GPT_DAILY_CAP = Math.max(0, Number(cfg('DEBATE_GPT_DAILY_CAP') ?? '40') || 0)
export const DEBATE_POLL_SECONDS = Math.max(5, Number(cfg('DEBATE_POLL_SECONDS') ?? '15') || 15)
// The GPT runner's channel (gpt-runner/szolga.mjs). OFF by default, and even when `on` the
// controller gets no runner unless the conversation package and its filters exist (PR 2):
// src/gpt-runner-client.ts. The token is a store file (0600), read at every call, not .env.
export const DEBATE_GPT_RUNNER_ENABLED = (cfg('DEBATE_GPT_RUNNER_ENABLED') ?? 'off').trim().toLowerCase() === 'on'
// The root broker into agent panes (src/web/fleet-pane.ts; B48 (2)). Off until it is installed.
export const FLEET_PANE_BROKER = (cfg('FLEET_PANE_BROKER') ?? 'off').trim().toLowerCase() === 'on'
export const DEBATE_GPT_RUNNER_URL = (cfg('DEBATE_GPT_RUNNER_URL') ?? '').trim()
export const DEBATE_GPT_RUNNER_TOKEN_FILE = (cfg('DEBATE_GPT_RUNNER_TOKEN_FILE') ?? '').trim() || join(STORE_DIR, '.gpt-futtato-token')
export const DEBATE_GPT_RUNNER_TIMEOUT_SECONDS = Math.max(30, Number(cfg('DEBATE_GPT_RUNNER_TIMEOUT_SECONDS') ?? '240') || 240)
/**
 * The dashboard user who decides a decision row (Dontéseim V1; barracuda's review of #104:
 * any logged-in session is not the owner, dashboard_users may hold more than one user).
 * Unset, NOBODY decides: the route answers 403, it does not fall back to "any session".
 */
export const DECISION_OWNER_USER = (cfg('DECISION_OWNER_USER') ?? '').trim()
/**
 * The Discord server (guild) the owner answers in: with it, a Discord-answered decision row
 * links to the message (https://discord.com/channels/<guild>/<channel>/<message>). Unset,
 * the row shows the message id only, as before.
 */
export const DISCORD_GUILD_ID = (cfg('DISCORD_GUILD_ID') ?? '').trim()
export const ALLOWED_CHAT_ID = env['ALLOWED_CHAT_ID'] ?? ''

export const SLACK_BOT_TOKEN = env['SLACK_BOT_TOKEN'] ?? ''
export const SLACK_APP_TOKEN = env['SLACK_APP_TOKEN'] ?? ''
export const SLACK_CHANNEL_ID = env['SLACK_CHANNEL_ID'] ?? ''

// Distribution placeholder for an unconfigured owner name. Exported so
// consumers that treat the owner name as PRIVATE data (federation outbound
// scrub) can tell "a real configured name" apart from this generic English
// word -- scrubbing the literal word "owner" false-positives on fixed template
// text like "owner channels".
export const OWNER_NAME_PLACEHOLDER = 'Owner'
export const OWNER_NAME = env['OWNER_NAME'] ?? OWNER_NAME_PLACEHOLDER
// Shared Google Drive folder ID the fleet writes deliverables into. Empty by
// default (distribution-safe: no owner-specific folder is baked into a fresh
// install's generated agent CLAUDE.md); set OWNER_DRIVE_FOLDER in .env to wire
// the default shared drive for this install.
export const OWNER_DRIVE_FOLDER = env['OWNER_DRIVE_FOLDER'] ?? ''
export const BOT_NAME = env['BOT_NAME'] ?? 'Marveen'

// Product / system brand shown in the dashboard chrome (browser tab title,
// mobile topbar, sidebar, updates page). Kept SEPARATE from BOT_NAME so an
// operator can name the product one thing (BRAND_NAME) and the main agent
// another (BOT_NAME, the agent's display name). Defaults to BOT_NAME -- which
// itself defaults to 'Marveen' -- so an install that sets neither, or only
// BOT_NAME, behaves exactly as before.
export const BRAND_NAME = env['BRAND_NAME'] ?? BOT_NAME

// External, non-fleet systems allowed to appear as `from` on POST
// /api/messages. The from-auth guard there accepts registered fleet agents
// (agents/<id>/) plus the human owner; a neighbouring SYSTEM that only ever
// notifies an agent -- a ticketing backend, a case manager -- has no agent
// directory and would be rejected, even though its call is token-authenticated.
// Registering it as a fake fleet agent (mkdir agents/<id>/) "works" but has side
// effects: the id then shows up in agent listings, restart and scheduler logic.
//
// Empty by default, so a fresh install behaves exactly as before and no
// third-party id is baked into the distribution. Comma-separated in .env:
//   SYSTEM_SENDER_IDS=cortex,billing
// Read at module load -- adding a sender needs a dashboard restart.
//
// This does NOT weaken sender authentication in any meaningful way: the shared
// dashboard token already lets its holder claim ANY registered fleet agent id
// (see the from-auth comment in routes/messages.ts). One more claimable id does
// not change that; the token remains the actual boundary.
export const SYSTEM_SENDER_IDS = env['SYSTEM_SENDER_IDS'] ?? ''

// Pure parse rule for SYSTEM_SENDER_IDS, so the default (unset => empty set) is
// provable without a live .env. Entries are normalized with the SAME function
// the route matches on, keeping this guard symmetric with the coordinator and
// federation guards next to it -- an .env entry of "@cortex." must not silently
// fail to match a request that sanitizes to "cortex".
export function parseSystemSenderIds(raw: string | undefined, normalize: (s: string) => string): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map(s => normalize(s.trim()))
      .filter(Boolean)
  )
}

// Pure resolution rule for BRAND_NAME, so the default (brandEnv unset =>
// botName) is provable without a live .env. brandEnv is the raw env value
// (undefined / empty when unset). Mirrors the `env['BRAND_NAME'] ?? BOT_NAME`
// above plus an empty-string guard (an empty .env line should not blank the
// brand).
export function resolveBrandName(brandEnv: string | undefined, botName: string): string {
  const b = (brandEnv ?? '').trim()
  return b || botName
}

// Per-call reads of the two display names, so a wizard rename shows up on the
// dashboard without a process restart. BOT_NAME/BRAND_NAME above are frozen at
// module load; the identity/label routes read these instead. Display only --
// MAIN_AGENT_ID / SERVICE_ID stay the boot-time constants (they key tmux
// sessions, service units and DB rows, and are never rewritten at runtime).
export function currentBotName(): string {
  const b = (readEnvFile(['BOT_NAME'])['BOT_NAME'] ?? '').trim()
  return b || BOT_NAME
}
export function currentBrandName(): string {
  return resolveBrandName(readEnvFile(['BRAND_NAME'])['BRAND_NAME'], currentBotName())
}
export function currentOwnerName(): string {
  const o = (readEnvFile(['OWNER_NAME'])['OWNER_NAME'] ?? '').trim()
  return o || OWNER_NAME
}

// Pure derivation of the OS service id from a brand slug and the agent id:
// the brand slug names the service units when it differs from the agent id,
// otherwise the agent id is used. Mirrors the installer's SERVICE_ID choice so
// the default (brandSlug == mainAgentId) is provably label-identical.
export function resolveServiceId(brandSlug: string, mainAgentId: string): string {
  const s = (brandSlug ?? '').trim()
  return s && s !== mainAgentId ? s : mainAgentId
}

// ASCII slug used for agent/service ids, mirroring the install scripts'
// Python NFKD rule: NFKD-normalize, drop non-ASCII, collapse runs of non-
// alphanumerics to a single dash, trim dashes, lowercase, and fall back to
// 'marveen' when the result is empty. Exported so the launchd/systemd label
// derivation is provable for any brand string in one place.
export function brandSlug(raw: string): string {
  const ascii = (raw ?? '')
    .normalize('NFKD')
    // strip combining marks left by NFKD, then any remaining non-ASCII
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x00-\x7f]/g, '')
  const slug = ascii.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()
  return slug || 'marveen'
}

// Canonical identifier for the main agent in the DB, tmux sessions, plist
// labels, API routing, etc. The installer derives this from BOT_NAME
// (NFKD + ASCII + lowercase dashes). Older installs without this env var
// fall back to "marveen" so nothing breaks when upgrading in place.
export const MAIN_AGENT_ID = env['MAIN_AGENT_ID'] ?? 'marveen'
// The access check's position (acrovelIQ P0-1, src/web/access-enforcement.ts):
// naplo (default), legacy-szukitett or kikenyszerit. Read once at start.
export const ACCESS_MODE_SETTING = env['ACCESS_MODE']
// The groups of the access matrix that are enforced whatever ACCESS_MODE says (task p0-1-enforce-groups): comma-separated group names, the first
// `vault-secret`. Empty or unset: nothing changes. ACCESS_MODE is not touched. Read once at start.
export const ACCESS_ENFORCE_GROUPS_SETTING = env['ACCESS_ENFORCE_GROUPS']
// The shared dashboard token's retirement (Security Baseline B3, task b3-kozos-token-visszavonas; Balazs 2026-12-06
// 20:37:06 UTC): `ki` and the gate accepts the shared store/.dashboard-token nowhere (header or SSE query); anything else,
// or unset, accepts it as before. Every agent has its own token, a device its key, the owner a session. Read once at start.
export const LEGACY_DASHBOARD_TOKEN_SETTING = env['LEGACY_DASHBOARD_TOKEN']
/** Is the shared dashboard token accepted? Only the exact word `ki` (any case, spaces trimmed) turns it off. */
export function sharedTokenAccepted(setting: string | undefined): boolean {
  return (setting ?? '').trim().toLowerCase() !== 'ki'
}
// The `done` guard of the task records (TC-Lite L1, src/task-usage.ts): off,
// naplo (default) or kenyszerit, the same words as ACCESS_MODE. Read once at start.
export const TASK_CORE_MODE_SETTING = env['TASK_CORE_MODE']
// Projektek V1: the project and repo rules have their own mode (off|naplo|kenyszerit, default
// naplo): turning the done guard to kenyszerit must not turn these on with it (two decisions)
export const PROJECT_CHECK_MODE_SETTING = env['PROJECT_CHECK_MODE']
// The owner token's retirement, PR 2 (docs/fleet-github.md): by default (unset, or anything but off)
// the dashboard's GitHub reads ask the root broker for a one-hour, one-repository token; off, the owner
// token file (the explicit rollback). The process environment wins over .env. Read once at start.
export const FLEET_GITHUB_APP_SETTING = process.env['FLEET_GITHUB_APP'] ?? env['FLEET_GITHUB_APP']
// The hidden heartbeat worker's agent id. Lives here (not in
// heartbeat-agent-scaffold) so agent-scaffold can key gates on it without an
// import cycle: heartbeat-agent-scaffold already imports agent-scaffold.
export const HEARTBEAT_AGENT_ID = 'heartbeat'

// Identifier the OS service manager uses for the main agent's units (launchd
// label com.<id>.channels / com.<id>.dashboard, systemd <id>-channels, etc.).
// The installer derives this from BRAND_NAME when the operator picks a brand
// distinct from the agent id; otherwise it equals MAIN_AGENT_ID. Defaults to
// MAIN_AGENT_ID here, so an install without SERVICE_ID in its .env (every
// existing install) keeps byte-identical service labels and the recovery path
// (launchctl unload/load, kickstart) still targets the right unit.
export const SERVICE_ID = env['SERVICE_ID'] ?? MAIN_AGENT_ID

// Legacy service id from before the OS service units were keyed off SERVICE_ID
// (the project originally shipped as "claudeclaw"). Retained so the standalone
// installer can retire a stale unit on re-run and the status command still
// recognizes a service created by an older install.
export const LEGACY_SERVICE_ID = 'claudeclaw'
export const LEGACY_APP_SERVICE_LABEL = `com.${LEGACY_SERVICE_ID}.app`

// launchd Label for the standalone interactive installer's app process
// (scripts/setup.ts, `npm run setup`). Keyed off SERVICE_ID so a branded
// install names its background service after the brand, matching how
// install-macos.sh already derives its com.<id>.dashboard / .channels units.
export function appServiceLabel(serviceId: string): string {
  return `com.${serviceId}.app`
}

// grep -E alternation matching this install's dashboard/app launchd unit
// regardless of which installer created it: the SERVICE_ID-derived app service
// (com.<id>.app from the standalone installer) or dashboard service
// (com.<id>.dashboard from install-macos.sh), plus the legacy
// "com.claudeclaw.app". The status command uses it so a running dashboard is
// detected on every install shape -- the old check only matched the legacy name
// and silently reported a modern (brand-aware) install as stopped. Anchored
// with a trailing `$` (the launchd Label is the last field of a
// `launchctl list` line) so only the exact unit matches -- an ancillary unit
// whose final segment merely starts with app/dashboard (e.g.
// com.<id>.dashboard-helper, com.<id>.appliance) does NOT count as "the
// dashboard is running". The pattern is used unchanged in both `grep -E` and a
// JS RegExp, so it sticks to features common to both (`$`, groups, `\.`).
// serviceId is an ASCII slug, so no regex escaping is needed.
export function launchdStatusPattern(serviceId: string): string {
  return `(com\\.${serviceId}\\.(app|dashboard)|com\\.${LEGACY_SERVICE_ID}\\.app)$`
}

// systemd --user unit names to probe for the dashboard, newest install shape
// first: install-linux.sh's "<id>-dashboard", the standalone installer's
// "<id>", then the legacy "claudeclaw". The status command reports active if
// any is active. Deduplicated so an id that already equals the legacy id does
// not probe the same unit twice.
export function systemdStatusUnits(serviceId: string): string[] {
  return [...new Set([`${serviceId}-dashboard`, serviceId, LEGACY_SERVICE_ID])]
}

export const WEB_PORT = parseInt(env['WEB_PORT'] ?? '3420', 10)

export const WEB_HOST = env['WEB_HOST'] ?? '127.0.0.1'

// Kanban card aging visual thresholds (hours since last update) and colours.
// Override per-install via .env; defaults match the design spec (24/72/168h).
export const KANBAN_AGING_WARN_H = parseInt(env['KANBAN_AGING_WARN_H'] ?? '24', 10)
export const KANBAN_AGING_CAUTION_H = parseInt(env['KANBAN_AGING_CAUTION_H'] ?? '72', 10)
export const KANBAN_AGING_CRITICAL_H = parseInt(env['KANBAN_AGING_CRITICAL_H'] ?? '168', 10)
export const KANBAN_AGING_WARN_COLOR = env['KANBAN_AGING_WARN_COLOR'] ?? '#c9a000'
export const KANBAN_AGING_CAUTION_COLOR = env['KANBAN_AGING_CAUTION_COLOR'] ?? '#d46b00'
export const KANBAN_AGING_CRITICAL_COLOR = env['KANBAN_AGING_CRITICAL_COLOR'] ?? '#c53030'
// Kanban WIP limits per column (0 = unlimited). Override via .env.
// NOTE: these constants are frozen at process start (this module reads .env
// once at import time). The dashboard's Settings page and the /api/marveen
// kanbanWip payload do NOT read these directly anymore -- they resolve
// through settings-store.ts (config-overrides.json > .env > registry
// default) so a value saved in the UI takes effect without a restart. These
// exports stay as the documented .env-only defaults / for any other code
// that genuinely wants the boot-time value.
export const KANBAN_WIP_PLANNED = parseInt(env['KANBAN_WIP_PLANNED'] ?? '0', 10)
export const KANBAN_WIP_IN_PROGRESS = parseInt(env['KANBAN_WIP_IN_PROGRESS'] ?? '0', 10)
export const KANBAN_WIP_TESTING = parseInt(env['KANBAN_WIP_TESTING'] ?? '0', 10)
export const KANBAN_WIP_WAITING = parseInt(env['KANBAN_WIP_WAITING'] ?? '0', 10)
export const KANBAN_WIP_DONE = parseInt(env['KANBAN_WIP_DONE'] ?? '0', 10)
// Utilisation % at which the badge turns yellow (default 80)
export const KANBAN_WIP_WARN_PCT = parseInt(env['KANBAN_WIP_WARN_PCT'] ?? '80', 10)
// Badge colours for each utilisation tier
export const KANBAN_WIP_OK_COLOR = env['KANBAN_WIP_OK_COLOR'] ?? '#6b7280'
export const KANBAN_WIP_WARN_COLOR = env['KANBAN_WIP_WARN_COLOR'] ?? '#c9a000'
export const KANBAN_WIP_FULL_COLOR = env['KANBAN_WIP_FULL_COLOR'] ?? '#d46b00'
export const KANBAN_WIP_OVER_COLOR = env['KANBAN_WIP_OVER_COLOR'] ?? '#c53030'
// requiresRestart registry keys: read through the override layer so a value
// saved on the Settings page takes effect on the next restart.
export const DASHBOARD_PUBLIC_URL = cfg('DASHBOARD_PUBLIC_URL') ?? ''
// Extra browser origins allowed to make state-changing dashboard requests
// (CORS + CSRF allowlist), comma-separated, e.g. for VPN/LAN addresses that
// aren't covered by WEB_HOST or DASHBOARD_PUBLIC_URL. Empty by default so
// existing installs keep the same allowlist as before. Not a Settings-page
// key, so it stays a plain env read (not routed through the override layer).
export const DASHBOARD_ALLOWED_ORIGINS = env['DASHBOARD_ALLOWED_ORIGINS'] ?? ''
export const OLLAMA_URL = cfg('OLLAMA_URL') ?? 'http://localhost:11434'
// The AcrovelIQ host (task acroveliq-host-szures, src/web/acroveliq-host.ts):
// a request on it reaches only the read-only AcrovelIQ page, its login and the
// GETs it reads; every other path is a 404 there. Empty (the default) turns the
// filter off. A plain env read like DASHBOARD_ALLOWED_ORIGINS, read once at start.
export const ACROVELIQ_HOST = env['ACROVELIQ_HOST'] ?? ''
// The AcrovelIQ listener (same file): a second port on which the positive list
// applies to every request, whatever its headers say. The public proxy points at
// this port only; it stays on the container network, not a published host port.
// Empty (the default): no second listener.
export const ACROVELIQ_PORT_SETTING = env['ACROVELIQ_PORT']
// The AcrovelIQ listener's bind address (same file); empty: WEB_HOST. Lets the
// proxy container reach the AcrovelIQ port while WEB_HOST keeps the main
// dashboard port on loopback.
export const ACROVELIQ_BIND_SETTING = env['ACROVELIQ_BIND']

// Kanban swimlanes: which field the board groups by on first load. Invalid
// values silently fall back to 'none' (flat board) rather than breaking the
// grouping logic on the frontend.
const rawKanbanSwimlaneDefaultGroup = env['KANBAN_SWIMLANE_DEFAULT_GROUP'] ?? 'none'
export const KANBAN_SWIMLANE_DEFAULT_GROUP =
  rawKanbanSwimlaneDefaultGroup === 'assignee' || rawKanbanSwimlaneDefaultGroup === 'priority'
    ? rawKanbanSwimlaneDefaultGroup
    : 'none'
export const KANBAN_SWIMLANE_SEPARATOR_COLOR = env['KANBAN_SWIMLANE_SEPARATOR_COLOR'] ?? ''

// Kanban label colour palette (cold tones by default). The label CRUD UI
// offers these as swatches instead of a free-text colour input, so every
// label's colour traces back to this single configurable list rather than
// a hardcoded per-label mapping in the frontend.
const rawKanbanLabelColors = (env['KANBAN_LABEL_COLORS'] ?? '#3b82f6,#0ea5e9,#10b981,#14b8a6,#8b5cf6,#64748b')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean)
export const KANBAN_LABEL_COLORS = rawKanbanLabelColors.length > 0 ? rawKanbanLabelColors : ['#64748b']

export const CHANNEL_PROVIDER: ChannelProviderType = getProviderType(env['CHANNEL_PROVIDER'])
export const CHANNEL_TOKEN = getChannelToken(CHANNEL_PROVIDER, env)
export const CHANNEL_CHAT_ID = getChannelChatId(CHANNEL_PROVIDER, env)
// Where the main agent's scheduled-task results go, apart from CHANNEL_PROVIDER (which also starts the channel plugin).
// Both or neither; read and checked by scheduleDeliveryOverride (web/schedule-runner.ts).
export const SCHEDULE_DELIVERY_PROVIDER = env['SCHEDULE_DELIVERY_PROVIDER']
export const SCHEDULE_DELIVERY_CHAT_ID = env['SCHEDULE_DELIVERY_CHAT_ID']

// Respawn / keep-alive gate.
// The in-process channel-plugin monitor (main-agent respawn + sub-agent
// auto-restart) must run on exactly ONE machine. When the same checkout runs
// on more than one host (e.g. a dev box alongside the production host), each
// would independently respawn agents and the two would fight over the same bot
// tokens / getUpdates slot. Gate it so only the intended host keeps agents alive.
//   RESPAWN_ENABLED -- "1"/"true" forces on, "0"/"false" forces off
//   RESPAWN_HOST    -- optional substring matched against the OS hostname; when
//                      set, respawn is enabled only on a host whose name matches
// Default (neither set): enabled, so a single-host install needs no config.
const RESPAWN_HOST = (env['RESPAWN_HOST'] ?? '').toLowerCase()
const RESPAWN_OVERRIDE = (env['RESPAWN_ENABLED'] ?? '').toLowerCase()
export const RESPAWN_ENABLED =
  RESPAWN_OVERRIDE === '1' || RESPAWN_OVERRIDE === 'true'
    ? true
    : RESPAWN_OVERRIDE === '0' || RESPAWN_OVERRIDE === 'false'
      ? false
      : RESPAWN_HOST
        ? hostname().toLowerCase().includes(RESPAWN_HOST)
        : true

// Heartbeat
export const HEARTBEAT_INTERVAL_MS = 60 * 60 * 1000 // 1 hour
export const HEARTBEAT_START_HOUR = parseInt(env['HEARTBEAT_START_HOUR'] ?? '9', 10)

// Dedicated channel-less `heartbeat` sub-agent (hourly summary worker).
// OFF by default: a fresh or upgrading install must NOT silently spawn a
// sub-agent that reads the operator's calendar and database. Opt in with
// HEARTBEAT_AGENT_ENABLED=1 (it additionally requires the respawn gate
// above, since the heartbeat has to run on exactly one host).
export const HEARTBEAT_AGENT_ENABLED =
  ['1', 'true', 'yes', 'on'].includes((cfg('HEARTBEAT_AGENT_ENABLED') ?? '').trim().toLowerCase())

// Sub-agent Telegram inbox delivery-path tee (opt-in, DEFAULT OFF).
// When enabled, a telegram sub-agent loads the channel plugin via a per-agent
// mcp.json wrapped in the inbound-tee (scripts/channel-inbound-tee.mjs), which
// persists each inbound notification to <state>/inbox-pending.jsonl for the
// channel-inbox-drain UserPromptSubmit hook to pull into the next turn. This
// swaps the default `--channels` delivery path, so it is DEFAULT OFF: an install
// that does not opt in keeps the exact upstream `--channels` behaviour and never
// writes message content to disk. Enable with SUBAGENT_INBOX_TEE=1 (required for
// SUBAGENT_TELEGRAM_WAKE_ENABLED to have an inbox to wake on).
export const SUBAGENT_INBOX_TEE =
  ['1', 'true', 'yes', 'on'].includes((cfg('SUBAGENT_INBOX_TEE') ?? '').trim().toLowerCase())

// Sub-agent Telegram inbox wake-nudge (opt-in, DEFAULT OFF).
// The message-router can nudge an idle sub-agent whose derived Telegram inbox
// (<state>/inbox-pending.jsonl) has stuck inbound messages, so its drain hook
// fires and claims the backlog. This is the ACTIVE tail of the SUBAGENT_INBOX_TEE
// delivery path: the tee writer and the UserPromptSubmit drain hook now ship in
// this repo, but both are gated -- with SUBAGENT_INBOX_TEE off no inbox file is
// produced and this watcher is a no-op even when enabled. Ships DISABLED so an
// upstream install sees zero behaviour change and pays no per-tick cost; enable
// with SUBAGENT_TELEGRAM_WAKE_ENABLED=1 (alongside SUBAGENT_INBOX_TEE=1).
export const SUBAGENT_TELEGRAM_WAKE_ENABLED =
  ['1', 'true', 'yes', 'on'].includes((cfg('SUBAGENT_TELEGRAM_WAKE_ENABLED') ?? '').trim().toLowerCase())

// Google Calendar account the heartbeat summarises (next 2h). Empty (the
// default) means the agent uses whatever calendar its MCP server is
// authenticated as, so no personal address is baked into the shipped
// scaffold. Read through cfg() so a value saved from the Settings UI
// (config-overrides.json) actually reaches these boot-time consts on the next
// restart -- with a bare env[] read the dashboard showed the saved value while
// the heartbeat silently never saw it.
export const HEARTBEAT_CALENDAR_ACCOUNT = (cfg('HEARTBEAT_CALENDAR_ACCOUNT') ?? '').trim()
export const HEARTBEAT_END_HOUR = parseInt(env['HEARTBEAT_END_HOUR'] ?? '23', 10)
export const HEARTBEAT_CALENDAR_ID = (cfg('HEARTBEAT_CALENDAR_ID') ?? '').trim()
