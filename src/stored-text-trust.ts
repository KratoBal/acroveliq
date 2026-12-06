// Trust decision and framing for STORED text read back into an agent's session (Security Baseline B45).
//
// An inter-agent message is framed on delivery (agent-message-wrap.ts, team-trust.ts): a sender whose
// trusted security profile lets it read the web is <untrusted>, whoever the receiver is (B52). Text that
// is STORED and read back later (a task handoff, and in the following slices the memory, the kanban
// comments) went around that rule: it came back as plain JSON, so what a web-reading agent had written
// into it reached the next session with no frame, the very text the message path would have framed.
//
// The rule here is the same one, applied to the AUTHOR of the stored text (the identity the server wrote
// from the token, not a name the body declared):
//
//   frame it <untrusted>  when the author is not a known agent,
//                         or its trusted profile reads the web,
//                         or the lookup that decides it fails (closed);
//   leave it as it is     otherwise (a text from a trusted author keeps its shape, so no consumer changes).
//
// The main agent as an author is not asked (as in team-trust.ts): its own profile denies the web tools, and
// its handoffs must not hang on a profile lookup.
//
// Like team-trust.ts, this takes its dependencies as a context argument, so the decision is a pure function
// that a test drives with plain data.

import { wrapUntrusted, UNTRUSTED_PREAMBLE, sanitizeAgentIdent } from './prompt-safety.js'

export interface StoredTextTrustContext {
  mainAgentId: string
  isKnownAgent(name: string): boolean
  /** Does this agent's TRUSTED security profile let it read the web? */
  readsWeb(name: string): boolean
}

/** Why a stored text is framed; null when it is left as it is. */
export type FramingReason = 'unknown-author' | 'web-reader' | 'lookup-failed' | 'unverified'

/**
 * Should text written by `author` be framed <untrusted> when it is read back? Returns the reason, or null
 * when the author is a trusted one. A throw in the context closes: 'lookup-failed', never "trusted".
 */
export function framingReason(author: string, ctx: StoredTextTrustContext): FramingReason | null {
  try {
    if (!author) return 'unknown-author'
    if (!ctx.isKnownAgent(author)) return 'unknown-author'
    if (author === ctx.mainAgentId) return null
    return ctx.readsWeb(author) ? 'web-reader' : null
  } catch {
    return 'lookup-failed'
  }
}

/** What the reader gets next to the stored row: who wrote it, and whether (and why) it was framed. */
export interface StoredTextProvenance {
  author: string
  framed: boolean
  reason: FramingReason | null
}

/** One text, framed with its source (`handoff:<author>`); the tag scrub of wrapUntrusted applies. */
export function frameStoredText(kind: string, author: string, text: string): string {
  return wrapUntrusted(`${kind}:${sanitizeAgentIdent(author) || 'unknown'}`, text)
}

export { UNTRUSTED_PREAMBLE }

// ---- a stored ROW with a recorded writer (memories, comments) --------------------------------------------------
//
// Several tables keep the WRITER next to the text (`written_by`, `written_verified`, recorded by the server from the
// credential) and, older or beside it, a NAME the body gave (a memory's `agent_id`, a comment's `author`). The
// decision is the same for all of them, so it lives once, here.

/** The owner's own dashboard session as a recorded writer. */
export const SESSION_WRITER = 'session'

export interface RecordedWriter {
  written_by?: string | null
  written_verified?: number | null
}

/** The author name and where it came from: the recorded writer, or (a row from before it) the name the row carries. */
export function writerAuthor(row: RecordedWriter, fallback: string): { author: string; basis: 'written_by' | 'fallback' } {
  return row.written_by ? { author: row.written_by, basis: 'written_by' } : { author: fallback, basis: 'fallback' }
}

/** Why this row's text is framed, or null: a verified `session` writer is the owner; anything else asks framingReason. */
export function writerFramingReason(row: RecordedWriter, fallback: string, ctx: StoredTextTrustContext): FramingReason | null {
  if (row.written_by === SESSION_WRITER && row.written_verified === 1) return null
  const reason = framingReason(writerAuthor(row, fallback).author, ctx)
  if (reason !== null) return reason
  // A RECORDED writer that the credential did not name (the shared token in the logging position writes the body's claim,
  // `written_verified` 0): the name is a claim, not an identity, so a trusted agent's name on it does not make the text
  // trusted (barracuda, #458). A row with NO recorded writer (a row from before the column) is not this case: it falls
  // back to the row's own name above and is not framed on that account.
  return row.written_by && row.written_verified !== 1 ? 'unverified' : null
}
