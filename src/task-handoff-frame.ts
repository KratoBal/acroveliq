// The handoff record as it is READ BACK (Security Baseline B45): the free-text fields framed <untrusted> when
// the author's text should not be taken as the fleet's own (stored-text-trust.ts: an unknown author, or one
// whose trusted profile reads the web, or a failed lookup), left as they are otherwise.
//
// Only the fields a person wrote words in are framed. The structured fields a reader acts on mechanically
// stay untouched: the task id, the status, the project, the phase, and the whole code state (repo, branch,
// head, pr). The code state is also what `verifyCodeState` re-measures, and that runs on the RAW record
// before this is applied (the route), so a frame can never change what is measured.

import type { HandoffRecord, StoredHandoff } from './task-handoff.js'
import {
  frameStoredText,
  framingReason,
  UNTRUSTED_PREAMBLE,
  type StoredTextProvenance,
  type StoredTextTrustContext,
} from './stored-text-trust.js'

type Frame = (text: string) => string

const frameField = <T extends object>(item: T, keys: readonly string[], frame: Frame): T => {
  const out = { ...item } as Record<string, unknown>
  for (const key of keys) if (typeof out[key] === 'string') out[key] = frame(out[key] as string)
  return out as T
}

/** The record with its free-text fields passed through `frame`; the input is not changed. */
export function frameRecordText(record: HandoffRecord, frame: Frame): HandoffRecord {
  const out: HandoffRecord = { ...record }
  out.task = frameField(record.task, ['goal', 'brief'], frame)
  if (record.state) out.state = frameField(record.state, ['summary'], frame)
  if (record.next_steps) out.next_steps = record.next_steps.map((s) => frameField(s, ['what', 'who'], frame))
  out.decisions = record.decisions.map((d) => frameField(d, ['what', 'who', 'where', 'quote'], frame))
  out.prohibitions = record.prohibitions.map((p) => frameField(p, ['what', 'source'], frame))
  out.next_step = typeof record.next_step === 'string' ? frame(record.next_step) : record.next_step
  out.files = record.files.map((f) => (typeof f === 'string' ? frame(f) : f))
  out.open_questions = (record.open_questions as unknown[]).map((q) =>
    typeof q === 'string' ? frame(q) : q && typeof q === 'object' ? frameField(q as Record<string, unknown>, ['from', 'what'], frame) : q,
  ) as HandoffRecord['open_questions']
  return out
}

export interface FramedHandoff extends StoredHandoff {
  provenance: StoredTextProvenance
  /** Present only when the record was framed: what the tags mean (the same text the message path uses). */
  untrusted_notice?: string
}

/**
 * The stored handoff as the reader receives it: the same row, a `provenance` next to it (who wrote it, and
 * whether and why it was framed), and, for a framed one, the record's free text inside `<untrusted>` tags.
 */
export function presentHandoff(stored: StoredHandoff, ctx: StoredTextTrustContext): FramedHandoff {
  const reason = framingReason(stored.agent, ctx)
  const provenance: StoredTextProvenance = { author: stored.agent, framed: reason !== null, reason }
  if (reason === null) return { ...stored, provenance }
  return {
    ...stored,
    record: frameRecordText(stored.record, (text) => frameStoredText('handoff', stored.agent, text)),
    provenance,
    untrusted_notice: UNTRUSTED_PREAMBLE,
  }
}
