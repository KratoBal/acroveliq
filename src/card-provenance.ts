// A kanban CARD's text as it travels (Security Baseline B45, slice 4b). The title and the description are WORK
// INSTRUCTIONS: the owner and the agents write cards for other agents to carry out, and the dispatch hands them on. So
// the question here is not "is this text instructions" but "WHO wrote it", and the answer is the writer the server
// recorded (`text_written_by`, `text_written_verified`, written from the credential).
//
//   unrecorded   a card from before the column (no writer): left as it is. Hundreds of such cards are live work;
//                framing them would stop the board. The provenance says "unrecorded"; the gap closes for new cards.
//   trusted      a known agent whose trusted profile does not read the web, or the owner's verified session: as it is.
//   framed       an unknown writer, one whose profile reads the web, or a failed lookup (stored-text-trust.ts).

import {
  frameStoredText,
  writerFramingReason,
  type FramingReason,
  type StoredTextTrustContext,
} from './stored-text-trust.js'

export interface CardTextLike {
  text_written_by?: string | null
  text_written_verified?: number | null
}

/** Why this card's text should be framed, or null (trusted, or unrecorded). */
export function cardFramingReason(card: CardTextLike, ctx: StoredTextTrustContext): FramingReason | null {
  if (!card.text_written_by) return null
  return writerFramingReason({ written_by: card.text_written_by, written_verified: card.text_written_verified }, '', ctx)
}

/** One text of a card, framed `<untrusted source="kanban-card:<writer>">` when its writer is not trusted. */
export function frameCardText(card: CardTextLike, text: string, ctx: StoredTextTrustContext, kind = 'kanban-card'): string {
  return cardFramingReason(card, ctx) === null ? text : frameStoredText(kind, card.text_written_by ?? '', text)
}

/** What the reader gets next to a framed card: who wrote the text and why it is framed. Only a framed card carries it. */
export interface CardProvenance {
  author: string
  verified: boolean
  framed: true
  reason: FramingReason
}

/**
 * A card row as the reader receives it: `title` (and `description`, when the row has one) inside
 * `<untrusted source="kanban-card:<writer>">` when `frame` is true and the recorded writer is not trusted, with a
 * `provenance`. Every other row is returned as it is: a trusted writer's, an unrecorded one's, and every row for the
 * owner's own dashboard session. (No provenance is added to those: a board list is hundreds of rows, and the row already
 * carries the recorded `text_written_by` and `text_written_verified` columns.)
 */
export function presentCardRow<T extends CardTextLike & { title: string; description?: string | null }>(
  row: T,
  ctx: StoredTextTrustContext,
  frame: boolean,
  /** the frame's source kind: `kanban-card` for a card, `idea` for an idea box row (same columns, same decision) */
  kind = 'kanban-card',
): T | (T & { provenance: CardProvenance }) {
  if (!frame) return row
  const reason = cardFramingReason(row, ctx)
  if (reason === null) return row
  const author = row.text_written_by ?? ''
  return {
    ...row,
    title: frameStoredText(kind, author, row.title),
    ...(typeof row.description === 'string' && row.description !== '' ? { description: frameStoredText(kind, author, row.description) } : {}),
    provenance: { author, verified: row.text_written_verified === 1, framed: true as const, reason },
  }
}

export const countFramed = (rows: ReadonlyArray<object>): number => rows.filter((r) => 'provenance' in r).length
