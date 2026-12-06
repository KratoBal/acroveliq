// A stored memory read back into an agent's session (Security Baseline B45, second slice).
//
// The handoff slice (task-handoff-frame.ts) framed a record by its AUTHOR's profile. A memory has two names on
// it, and they are not the same thing:
//   agent_id      the SCOPE: whose memory it is. A caller names it in the request body, and an agent writes into
//                 `shared` and into another agent's list, so it says nothing about who wrote the text.
//   written_by    the WRITER, recorded by the server from the credential (actor-claims.ts) when the row was
//                 saved or last edited, with `written_verified` (1 when the credential named it).
// The framing decision asks the writer. A row from before the column (written_by NULL) has no writer, and the
// reader falls back to `agent_id`, the best name there is, marked `basis: 'agent_id'` so nobody takes it for
// more.
//
//   a verified `session` writer (the owner, through the dashboard)  -> trusted
//   otherwise the same decision as the handoff (stored-text-trust.ts): an unknown author, one whose trusted
//   profile reads the web, or a lookup that fails -> the text is framed <untrusted source="memory:<author>">.
//
// Only the TEXT the writer chose is framed: `content` and `keywords`. The ids, the category, the times and the
// scope stay as they are, so no machine reader of those fields changes. A caller that is the owner's own session
// (the dashboard) gets the rows unframed, with the provenance next to them; every token reader gets the frame.

import {
  frameStoredText,
  framingReason,
  type FramingReason,
  type StoredTextTrustContext,
} from './stored-text-trust.js'
import type { Memory } from './db.js'

export interface MemoryProvenance {
  author: string
  /** True when the credential named the writer; false for a self-declared name or a row with no writer. */
  verified: boolean
  /** Where the author name came from: the recorded writer, or (older rows) the scope's agent. */
  basis: 'written_by' | 'agent_id'
  framed: boolean
  reason: FramingReason | null
}

export const SESSION_WRITER = 'session'

/** The author name and its basis for a row. */
export function memoryAuthor(row: Pick<Memory, 'agent_id' | 'written_by'>): { author: string; basis: MemoryProvenance['basis'] } {
  return row.written_by ? { author: row.written_by, basis: 'written_by' } : { author: row.agent_id, basis: 'agent_id' }
}

/** Why this row's text should be framed, or null when it should not (the owner's own writing, a trusted agent). */
export function memoryFramingReason(row: Pick<Memory, 'agent_id' | 'written_by' | 'written_verified'>, ctx: StoredTextTrustContext): FramingReason | null {
  if (row.written_by === SESSION_WRITER && row.written_verified === 1) return null
  return framingReason(memoryAuthor(row).author, ctx)
}

/**
 * The row as the reader receives it: a `provenance` next to it, and, when `frame` is true and the writer's text
 * should be framed, `content` and `keywords` inside `<untrusted source="memory:<author>">`. `frame` is false for
 * the owner's own dashboard session (the row is shown as it is, with the provenance).
 */
export function presentMemory<T extends Memory>(row: T, ctx: StoredTextTrustContext, frame: boolean): T & { provenance: MemoryProvenance } {
  const { author, basis } = memoryAuthor(row)
  const reason = memoryFramingReason(row, ctx)
  const framed = frame && reason !== null
  const provenance: MemoryProvenance = { author, verified: row.written_by != null && row.written_verified === 1, basis, framed, reason }
  if (!framed) return { ...row, provenance }
  return {
    ...row,
    content: frameStoredText('memory', author, row.content),
    keywords: row.keywords ? frameStoredText('memory', author, row.keywords) : row.keywords,
    provenance,
  }
}
