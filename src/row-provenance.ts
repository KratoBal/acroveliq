// A stored row that keeps its WRITER next to the text, and an owner/scope name beside it (Security Baseline B45, slice 4c):
// the daily log rows and the memory rows that the audit log serves. One presenter for rows that are not a whole `Memory`.
//
// The decision is the memory's and the comments' (stored-text-trust.ts, writerFramingReason): the recorded writer,
// `written_by`, with `written_verified`; a row from before the column falls back to the row's own `agent_id` (whose
// list or log it is), marked `basis: 'agent_id'`. A verified `session` writer is the owner. Only the named text fields
// are framed; ids, times and the scope stay.

import {
  frameStoredText,
  writerAuthor,
  writerFramingReason,
  type FramingReason,
  type StoredTextTrustContext,
} from './stored-text-trust.js'

export interface WrittenRow {
  agent_id: string
  written_by?: string | null
  written_verified?: number | null
}

export interface RowProvenance {
  author: string
  verified: boolean
  basis: 'written_by' | 'agent_id'
  framed: boolean
  reason: FramingReason | null
}

/**
 * The row with a `provenance` next to it and, when `frame` is true and the writer's text should be framed, each of
 * `fields` that holds a non-empty string inside `<untrusted source="<kind>:<author>">`. `frame` is false for the
 * owner's own dashboard session (the row is shown as it is, with the provenance).
 */
export function presentRowText<T extends WrittenRow>(
  row: T,
  kind: string,
  fields: readonly (keyof T & string)[],
  ctx: StoredTextTrustContext,
  frame: boolean,
): T & { provenance: RowProvenance } {
  const { author, basis } = writerAuthor(row, row.agent_id)
  const reason = writerFramingReason(row, row.agent_id, ctx)
  const framed = frame && reason !== null
  const provenance: RowProvenance = {
    author,
    verified: row.written_by != null && row.written_verified === 1,
    basis: basis === 'written_by' ? 'written_by' : 'agent_id',
    framed,
    reason,
  }
  if (!framed) return { ...row, provenance }
  const out = { ...row } as Record<string, unknown>
  for (const field of fields) {
    const value = out[field]
    if (typeof value === 'string' && value !== '') out[field] = frameStoredText(kind, author, value)
  }
  return { ...(out as T), provenance }
}
