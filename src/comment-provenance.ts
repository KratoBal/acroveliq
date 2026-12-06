// A stored COMMENT read back into an agent's session (Security Baseline B45, third slice: kanban and idea comments).
//
// A comment has two names: `author`, the display name the writer gave (it came from the request body), and
// `written_by`, the writer the server recorded from the credential, with `written_verified`. The framing decision
// asks the recorded writer; a comment from before the column falls back to `author`, marked `basis: 'author'`.
// The decision is the memory's (stored-text-trust.ts: a verified `session` is the owner, otherwise a known agent whose
// trusted profile does not read the web). Only the comment's TEXT is framed; the author, ids and times stay.

import {
  frameStoredText,
  writerAuthor,
  writerFramingReason,
  type FramingReason,
  type StoredTextTrustContext,
} from './stored-text-trust.js'

export interface CommentLike {
  author: string
  content: string
  written_by?: string | null
  written_verified?: number | null
}

export interface CommentProvenance {
  author: string
  verified: boolean
  /** Where the author name came from: the recorded writer, or (older rows) the display `author`. */
  basis: 'written_by' | 'author'
  framed: boolean
  reason: FramingReason | null
}

/**
 * The comment as the reader receives it: a `provenance` next to it, and, when `frame` is true and the writer's text
 * should be framed, `content` inside `<untrusted source="<kind>:<author>">` (`kind`: `kanban-comment`, `idea-comment`).
 * `frame` is false for the owner's own dashboard session (the row is shown as it is, with the provenance).
 */
export function presentComment<T extends CommentLike>(
  row: T,
  kind: string,
  ctx: StoredTextTrustContext,
  frame: boolean,
): T & { provenance: CommentProvenance } {
  const { author, basis } = writerAuthor(row, row.author)
  const reason = writerFramingReason(row, row.author, ctx)
  const framed = frame && reason !== null
  const provenance: CommentProvenance = {
    author,
    verified: row.written_by != null && row.written_verified === 1,
    basis: basis === 'written_by' ? 'written_by' : 'author',
    framed,
    reason,
  }
  if (!framed) return { ...row, provenance }
  return { ...row, content: frameStoredText(kind, author, row.content), provenance }
}
