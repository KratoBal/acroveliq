import {
  createAgentMessage, getPendingMessages, listAgentMessages,
  getAgentConversation, getAgentConversationThreads,
  getKanbanSeqByIdPrefix,
  markMessageDone, markMessageFailed, getAgentMessage,
  closeOtelSpan,
  getPendingBacklogByAgent,
  COMPLETION_REPORT_PREFIX,
  MESSAGE_TASK_ID,
  type AgentMessage,
} from '../../db.js'
import { logger } from '../../logger.js'
import { COORDINATOR_AGENT_ID } from '../../channel-coordinator/ingest.js'
import { sanitizeAgentIdent } from '../../prompt-safety.js'
import { isKnownAgent } from '../agent-config.js'
import { OWNER_NAME, SYSTEM_SENDER_IDS, parseSystemSenderIds } from '../../config.js'
import { readBody, json, jsonMaybeGzip } from '../http-helpers.js'
import { normalizeKanbanRefs } from '../kanban-ref-normalize.js'
import { parseQualifiedId, formatQualifiedId } from '../federation/address.js'
import { getFederationConfig } from '../federation/config.js'
import { LEGACY_ACTOR, claimActor, isServerSetSender } from '../actor-claims.js'
import { writerOf } from '../stored-writer.js'
import { SESSION_WRITER } from '../../stored-text-trust.js'
import { frameMessageForReader } from '../agent-message-wrap.js'
import type { RouteContext } from './types.js'

// Should closing a message produce a reverse "[Eredmény]" notification to its sender?
//
// Exported and tested directly, rather than inlined in the PUT handler: the previous
// tests re-implemented this condition inside the test file, so they passed no matter
// what the route actually did.
//
// Three senders get no notification:
//   1. self-messages -- the sender already knows;
//   2. senders that are not addressable agents. `system` posts the [session-stuck] and
//      [handoff-failure] notices but owns no tmux session, so a reply to it can never be
//      delivered: it fails, the retry window expires, and the resulting [handoff-failure]
//      wakes the main agent -- which, once closed, produced the next one. Measured on the
//      Acrobot install 2026-08-17: 44 of the last 200 rows were `-> system`, all failed.
//      `isKnownAgent` is the right test here because it accepts MAIN_AGENT_ID as well as
//      the sub-agent directories; a plain registry lookup would have suppressed every
//      notification back to the MAIN agent, which is the case this feature exists for.
//   3. contents that are themselves completion reports -- breaks ping-pong chains.
export function shouldNotifyDelegator(fromAgent: string, toAgent: string, content: string): boolean {
  if (fromAgent === toAgent) return false
  if (!isKnownAgent(fromAgent)) return false
  if (content.startsWith(COMPLETION_REPORT_PREFIX)) return false
  return true
}

// Frozen at module load, like the config constant it derives from.
const SYSTEM_SENDERS = parseSystemSenderIds(SYSTEM_SENDER_IDS, sanitizeAgentIdent)

export async function tryHandleMessages(ctx: RouteContext): Promise<boolean> {
  const { req, res, path, method, url } = ctx

  if (path === '/api/messages' && method === 'POST') {
    const body = await readBody(req)
    const { from: claimedFrom, to, content, origin_note, task_id } = JSON.parse(body.toString()) as
      { from: string; to: string; content: string; origin_note?: string; task_id?: unknown }
    // The sender is the token's owner, not the body's `from` (acrovelIQ P0-1,
    // plan 2.1). The shared token names no one: in `naplo` its `from` stays
    // self-declared as before; in an enforcing position it is
    // `legacy-ismeretlen`, marked unverified (actor-claims.ts).
    const sender = claimActor(ctx.auth, ctx.accessMode ?? 'naplo', claimedFrom, 'messages.from')
    const from = sender.value ?? ''
    // the server wrote it (shared token or device in an enforcing position): no agent to look up
    const legacySender = isServerSetSender(sender)
    if (!from?.trim() || !to?.trim() || !content?.trim()) {
      json(res, { error: 'from, to, and content are required' }, 400)
      return true
    }
    // TC-Lite L3: an optional task link, a task id or nothing; never free text
    if (task_id != null && (typeof task_id !== 'string' || !MESSAGE_TASK_ID.test(task_id))) {
      json(res, { error: `task_id must match ${MESSAGE_TASK_ID} (a task id, not free text)` }, 400)
      return true
    }
    // Security: the channel-coordinator id grants channel-inbound delivery
    // (verbatim <channel> + reply-expected framing) in the message-router. The
    // ONLY legitimate writer of that id is the in-process coordinator, which
    // inserts directly into the DB -- it never POSTs here. The dashboard token
    // is readable by every sub-agent, so without this guard any sub-agent could
    // forge a reply-expected message addressed at the main agent. Reject it.
    //
    // CRITICAL: normalize with the EXACT function the router matches on
    // (sanitizeAgentIdent), NOT from.trim(). The router does
    // CHANNEL_COORDINATOR_AGENTS.has(sanitizeAgentIdent(from)), and
    // sanitizeAgentIdent STRIPS [^a-zA-Z0-9_-] rather than trimming. A bypass
    // like from="@telegram-coordinator" / "telegram-coordinator." survives
    // .trim() (!= the constant) yet sanitizes to "telegram-coordinator" in the
    // router -> channel-inbound with an attacker-controlled body. Matching the
    // router's normalization here closes that asymmetry.
    if (sanitizeAgentIdent(from) === COORDINATOR_AGENT_ID) {
      logger.warn({ from: from.trim(), to: to.trim() }, 'Rejected /api/messages POST forging channel-coordinator id')
      json(res, { error: 'from is reserved for the in-process channel coordinator' }, 403)
      return true
    }
    // Federation spoof guard: a slash-qualified from ("teodor/teodor") is the
    // provenance mark of a REMOTE sender and may only ever be written by the
    // token-authenticated /api/federation/inbox. Accepting it here would let
    // any dashboard-token holder (i.e. every local sub-agent) impersonate a
    // federation peer toward another local agent.
    if (from.includes('/')) {
      logger.warn({ from: from.trim(), to: to.trim() }, 'Rejected /api/messages POST with qualified from (federation impersonation guard)')
      json(res, { error: 'from must be a local agent id without "/" -- federated senders are only accepted via /api/federation/inbox' }, 403)
      return true
    }
    // From-authentication: accept messages only from registered fleet agents.
    // The shared Bearer token is readable by any sub-agent, so without this
    // check any process with the token could inject messages as an arbitrary
    // sender ("from": "zack" from an external attacker who obtained the token).
    // Server-side validation: the `from` claim must match a known agent on the
    // filesystem (agents/<id>/ directory, or MAIN_AGENT_ID). This is not
    // impersonation-proof between fleet agents (they share the same token) but
    // it closes the "unknown sender" injection path without per-agent secrets.
    //
    // The human OWNER is a legitimate sender too: the dashboard "Messages" page
    // composes with from=OWNER_NAME (resolveOwnerName -> the owner assignee), so
    // without this exemption the operator's own dashboard messages 403 with
    // "unknown agent". The owner is not a fleet agent (no agents/<id>/ dir), so
    // isKnownAgent alone rejects it. Match on the router's normalization to stay
    // symmetric with the other guards above.
    //
    // Neighbouring SYSTEMS are legitimate senders too, on the same reasoning as
    // the owner: they are token-authenticated and only notify an agent, but they
    // have no agents/<id>/ directory. Opt-in via SYSTEM_SENDER_IDS in .env
    // (empty by default). Without this, such a system silently loses its push
    // channel the moment this guard ships -- observed here: an external case
    // manager pushed 4182 messages, then every call 403'd for nine days while
    // its fail-soft caller logged nothing.
    const isOwnerSender = sanitizeAgentIdent(from) === sanitizeAgentIdent(OWNER_NAME)
    const isSystemSender = SYSTEM_SENDERS.has(sanitizeAgentIdent(from))
    if (!legacySender && !isOwnerSender && !isSystemSender && !isKnownAgent(sanitizeAgentIdent(from))) {
      logger.warn({ from: from.trim(), to: to.trim() }, 'Rejected /api/messages POST from unregistered agent')
      json(res, { error: `unknown agent '${from.trim()}' -- from must be a registered fleet agent id` }, 403)
      return true
    }
    // Qualified to ("peer/agent"): validate at creation time so the sender
    // gets an actionable error NOW instead of a silent 1h abandon. Local
    // (slash-free) recipients are untouched.
    let storedTo = to.trim()
    if (storedTo.includes('/')) {
      const target = parseQualifiedId(storedTo)
      if (!target) {
        json(res, { error: 'Invalid federated address in to (expected "<system>/<agent>")' }, 400)
        return true
      }
      const cfg = getFederationConfig()
      if (!cfg.enabled) {
        json(res, { error: 'Federation is disabled on this system' }, 400)
        return true
      }
      // System ids are case-insensitive (stored lowercase in the config).
      // Normalize the STORED prefix too: the per-peer purge SQL and the
      // bridge's peer lookup key on it, and thread grouping in the UI should
      // not split 'Teodor/x' from 'teodor/x'. The agent segment is the
      // PEER's namespace -- leave its case alone.
      const targetSystem = target.system.toLowerCase()
      if (targetSystem === cfg.systemId) {
        json(res, { error: `'${target.system}' is this system -- address the agent locally as '${target.agent}'` }, 400)
        return true
      }
      if (!cfg.peers.some((p) => p.id === targetSystem)) {
        json(res, { error: `Unknown federation peer '${target.system}'` }, 400)
        return true
      }
      storedTo = formatQualifiedId(targetSystem, target.agent)
    } else if (storedTo.includes(':')) {
      // A colon-form 'to' ("federation:teodor:teodor", copied from an
      // <untrusted source> attribute) is NOT a valid address: it has no '/',
      // so it would be treated as a LOCAL recipient, never match a session,
      // and silently sit pending until the 1h abandon window. Reject it now
      // with the correct form. Safe: sanitizeAgentIdent strips ':', so no
      // legitimate local agent id can contain one, and the channel
      // coordinator inserts directly into the DB, bypassing this endpoint.
      json(res, { error: 'Invalid recipient: use "<system>/<agent>" (slash) for a federated address, not the "federation:x:y" source form' }, 400)
      return true
    }
    // Code-side enforcement of the kanban-ref convention: rewrite any
    // `#<hex8>` token that maps to a real kanban_cards row into its
    // human-facing `#<seq>` form before persistence, so the dashboard and
    // every downstream consumer sees the canonical reference even when a
    // sub-agent forgets the CLAUDE.md rule (#75 Cuzcoo dispatch).
    const normalizedContent = normalizeKanbanRefs(content.trim(), getKanbanSeqByIdPrefix)
    // Card 06f062e4: optional attributability tag, self-declared like `from`
    // itself -- capped short so it stays a label, not a second content field.
    const note = origin_note?.trim() || ''
    const trimmedOriginNote = legacySender
      ? `nem ellenőrzött feladó: ${from === LEGACY_ACTOR ? 'a régi közös token' : 'eszköz'}${note ? `; ${note}` : ''}`.slice(0, 120)
      : note.slice(0, 120) || null
    const msg = createAgentMessage(from.trim(), storedTo, normalizedContent, trimmedOriginNote, null, (task_id as string | null | undefined) ?? null)
    logger.info({ id: msg.id, from: msg.from_agent, to: msg.to_agent, originNote: msg.origin_note, taskId: msg.task_id }, 'Agent message created')
    json(res, msg)
    return true
  }

  // Sidebar threads: one row per conversation peer (system agents excluded),
  // each with its count + most-recent message, recency computed per-peer.
  // The owner's own dashboard session reads the text as written; the page marks the source from `trust` (task
  // b45-emberi-kimenet: the frame put raw before a human). Every other reader gets it framed.
  const forReader = { frame: ctx.auth?.kind !== 'session' }
  // Every read of a message's TEXT goes through frameMessageForReader (B45): the router's classification, so a web reader's
  // or an unknown sender's text comes back framed <untrusted> here too, not only at delivery.
  if (path === '/api/messages/threads' && method === 'GET') {
    json(res, getAgentConversationThreads().map((t) => ({ ...t, lastMessage: t.lastMessage ? frameMessageForReader(t.lastMessage, forReader) : t.lastMessage })))
    return true
  }

  // Backlog per agent: count + how long the oldest has been waiting. Cheap
  // enough to curl on a schedule; the point is that a growing queue behind a
  // busy agent becomes visible BEFORE someone mistakes it for lost messages.
  if (path === '/api/messages/backlog' && method === 'GET') {
    json(res, getPendingBacklogByAgent())
    return true
  }

  if (path === '/api/messages' && method === 'GET') {
    // An UNKNOWN filter param used to fall through to the global list: a typo,
    // or the plausible-but-wrong `agent_id`, silently returned the fleet's last
    // N messages instead of one agent's mailbox. Not an error, not an empty
    // list -- MORE than asked for, which is the expensive direction to be wrong
    // in: a caller acting in good faith on that answer reads other agents'
    // traffic as its own. Fail loudly instead.
    const KNOWN_PARAMS = new Set(['agent', 'status', 'limit', 'before'])
    const unknown = [...url.searchParams.keys()].filter((k) => !KNOWN_PARAMS.has(k))
    if (unknown.length) {
      json(res, {
        error: 'unknown query parameter',
        unknown,
        known: [...KNOWN_PARAMS],
        hint: 'the mailbox filter is "agent"; "agent_id" and "to" are not read',
      }, 400)
      return true
    }
    const agent = url.searchParams.get('agent') || ''
    const status = url.searchParams.get('status') || ''
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10), 200)
    const beforeRaw = url.searchParams.get('before')
    const before = beforeRaw !== null ? parseInt(beforeRaw, 10) : undefined

    let messages: AgentMessage[]
    if (status === 'pending' && agent) {
      messages = getPendingMessages(agent)
    } else if (status === 'pending') {
      messages = getPendingMessages()
    } else if (agent) {
      // SQL-filtered to THIS agent's last N (+ before-cursor pagination), not
      // global-last-N-then-JS-filter which starved rarely-active threads.
      messages = getAgentConversation(agent, limit, Number.isFinite(before as number) ? before : undefined)
    } else {
      messages = listAgentMessages(limit)
    }

    jsonMaybeGzip(req, res, messages.map((m) => frameMessageForReader(m, forReader)))
    return true
  }

  // One message by id. Measured 2026-09-08: `message-status` read the global
  // /api/messages window, which the route caps at 200 rows, so every id older
  // than that answered "nincs az utolso 200-ban" -- while the rows were still
  // in the database and readable through the per-agent filter. Two agents took
  // that for a limit of the system ("regi uzenetek idejet nem lehet lemerni")
  // when only the command was missing. A row keyed by its own id cannot age out
  // of a window it does not use.
  // THE DELIVERY STATE OF ONE MESSAGE, NOTHING ELSE (acrobot 68787, barracuda 68721 direction e).
  // `message-status` only needs to know whether the recipient got the message, and it used to ask
  // the full-message route for that: whose rule (sender or recipient only) answered a third party
  // "not yours" for a question that gives nothing away. This route returns the state and the times,
  // never the text (`content`) and never the receipt (`result`, `result_by`, `origin_note`): any
  // agent token may ask, the full read keeps its own rule. The fields are NAMED, not stripped from
  // the row, so a column added to the table later is not sent until someone adds it here.
  const msgStatusMatch = path.match(/^\/api\/messages\/(\d+)\/status$/)
  if (msgStatusMatch && method === 'GET') {
    const id = parseInt(msgStatusMatch[1], 10)
    const msg = getAgentMessage(id)
    if (!msg) { json(res, { error: 'message not found', id }, 404); return true }
    json(res, {
      id: msg.id,
      from_agent: msg.from_agent,
      to_agent: msg.to_agent,
      status: msg.status,
      created_at: msg.created_at,
      delivered_at: msg.delivered_at ?? null,
      completed_at: msg.completed_at ?? null,
    })
    return true
  }

  const msgGetMatch = path.match(/^\/api\/messages\/(\d+)$/)
  if (msgGetMatch && method === 'GET') {
    const id = parseInt(msgGetMatch[1], 10)
    const msg = getAgentMessage(id)
    if (!msg) { json(res, { error: 'message not found', id }, 404); return true }
    json(res, frameMessageForReader(msg, forReader))
    return true
  }

  const msgUpdateMatch = path.match(/^\/api\/messages\/(\d+)$/)
  if (msgUpdateMatch && method === 'PUT') {
    const id = parseInt(msgUpdateMatch[1], 10)
    const body = await readBody(req)
    const { status: newStatus, result, by: claimedBy } = JSON.parse(body.toString()) as { status: string; result?: string; by?: unknown }
    // Who closes it, from the credential (barracuda, #459): any token may close any message, so the
    // result is stored with its author and read back framed by it, not by the receiver's trust. The
    // writer is recorded like every stored text (stored-writer.ts): the owner's session is `session`.
    const closer = writerOf(ctx, claimedBy, 'messages.result_by')
    const closerName = !closer.verified || !closer.by ? null : closer.by === SESSION_WRITER ? OWNER_NAME : closer.by

    let ok = false
    if (newStatus === 'done') ok = markMessageDone(id, result, closer)
    else if (newStatus === 'failed') ok = markMessageFailed(id, result, closer)

    if (ok) {
      const done = getAgentMessage(id)
      // Close the OTel span now that the message has a terminal status.
      if (done?.trace_id && done?.span_id) {
        closeOtelSpan(done.trace_id, done.span_id, Date.now(), newStatus === 'done' ? 'ok' : 'error')
      }
      // Notify the delegator: create a reverse message from executor → delegator so
      // they learn the result without polling. See shouldNotifyDelegator for which
      // senders are skipped and why.
      // The notice goes in the CLOSER's name, so delivery frames the result by its real author: in the
      // receiver's name a third party's text arrived as the receiver's (<trusted-peer>; barracuda,
      // #459). A sender closing its own message gets no notice of its own words; a closer no
      // credential names writes as LEGACY_ACTOR, which delivery frames <untrusted>; the owner's
      // session writes as OWNER_NAME, the name the dashboard composes its own messages with.
      if (done && closerName !== done.from_agent && shouldNotifyDelegator(done.from_agent, done.to_agent, done.content)) {
        const summary = result ? result.slice(0, 500) : '(nincs eredmény)'
        createAgentMessage(
          closerName ?? LEGACY_ACTOR,
          done.from_agent,
          `${COMPLETION_REPORT_PREFIX} msg_id:${id} status:${newStatus}\n\n${summary}`,
        )
      }
      json(res, { ok: true }); return true
    }
    json(res, { error: 'Message not found or invalid status' }, 404)
    return true
  }

  return false
}
