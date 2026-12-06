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
export function frameCardText(card: CardTextLike, text: string, ctx: StoredTextTrustContext): string {
  return cardFramingReason(card, ctx) === null ? text : frameStoredText('kanban-card', card.text_written_by ?? '', text)
}
