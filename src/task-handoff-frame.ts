// The handoff record as it is READ BACK (Security Baseline B45): the record's text framed <untrusted> when the
// author's text should not be taken as the fleet's own (stored-text-trust.ts: an unknown author, or one whose
// trusted profile reads the web, or a failed lookup), left as it is otherwise.
//
// FRAMED BY DEFAULT, EXEMPT BY NAME (barracuda, #456). A list of the fields to frame is open by default: the
// validator rebuilds the record's top level but takes the elements of `decisions`, `prohibitions`, `next_steps`,
// `open_questions` and the whole `code` as they came, so an author could store a sentence under a key nobody
// listed (`decisions[0].note`, `code.y`) and it would come back unframed. Here it is the other way round:
//   - every string value is framed, at any depth, unless its path is in STRUCTURAL below;
//   - a key the record does not define is NOT passed on under its own name (a key is text too, and cannot be
//     framed): it comes back as `extra_field_<n>`, its name and value together in one framed string.
// A field added to the record tomorrow is therefore framed from the day it exists.
//
// STRUCTURAL, left as they are, on purpose (while the value looks structural, see STRUCTURAL_VALUE): the task id, the status, the project, the kind, the phase, and the
// code state's repo, branch, head and deployed.branch/head. They are the fields a reader acts on mechanically
// and the code state is re-measured on them (`verifyCodeState`, which runs on the RAW record before this is
// applied), and the validator holds each to a character set that cannot carry a sentence: a repo and a branch
// are word characters, dot, slash and dash; a head is hex. Numbers and booleans (code.pr, code.merged) are
// not text.

import type { HandoffRecord, StoredHandoff } from './task-handoff.js'
import {
  frameStoredText,
  framingReason,
  UNTRUSTED_PREAMBLE,
  type StoredTextProvenance,
  type StoredTextTrustContext,
} from './stored-text-trust.js'

type Frame = (text: string) => string

/** The record's defined keys, per level, and which string values are structural (not framed). */
interface Level {
  /** keys this level defines */
  keys: readonly string[]
  /** keys whose string value stays as it is */
  structural?: readonly string[]
  /** keys whose value is an object or a list with a level of its own */
  children?: Readonly<Record<string, Level | { list: Level }>>
}

const TASK: Level = { keys: ['id', 'goal', 'brief'], structural: ['id'] }
const DECISION: Level = { keys: ['what', 'who', 'where', 'quote'] }
const PROHIBITION: Level = { keys: ['what', 'source'] }
const STEP: Level = { keys: ['what', 'who'] }
const QUESTION: Level = { keys: ['from', 'what'] }
const DEPLOYED: Level = { keys: ['branch', 'head'], structural: ['branch', 'head'] }
const CODE: Level = {
  keys: ['repo', 'branch', 'head', 'pr', 'merged', 'deployed'],
  structural: ['repo', 'branch', 'head'],
  children: { deployed: DEPLOYED },
}
const STATE: Level = { keys: ['phase', 'summary'], structural: ['phase'] }
const RECORD: Level = {
  keys: [
    'task', 'kind', 'status', 'state', 'next_steps', 'decisions', 'prohibitions', 'code', 'files', 'next_step',
    'open_questions', 'project',
  ],
  structural: ['kind', 'status', 'project'],
  children: {
    task: TASK,
    state: STATE,
    next_steps: { list: STEP },
    decisions: { list: DECISION },
    prohibitions: { list: PROHIBITION },
    open_questions: { list: QUESTION },
    code: CODE,
  },
}

/**
 * A structural string stays unframed only while it LOOKS structural: word characters, dot, colon, slash and dash, no
 * space, a bounded length (barracuda, #456: `project` is stored as it came, so a task-less record could carry a sentence
 * there). Anything else is framed like any other text.
 */
const STRUCTURAL_VALUE = /^[\w./:-]{1,200}$/

const asText = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? String(value))

function frameValue(value: unknown, level: Level | undefined, frame: Frame): unknown {
  if (typeof value === 'string') return frame(value)
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => frameValue(item, level, frame))
  if (typeof value === 'object') return frameObject(value as Record<string, unknown>, level ?? { keys: [] }, frame)
  return value
}

function frameObject(obj: Record<string, unknown>, level: Level, frame: Frame): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let extra = 0
  for (const [key, value] of Object.entries(obj)) {
    if (!level.keys.includes(key)) {
      // a key the record does not define: its NAME is text as well, so it goes into the frame with the value
      extra += 1
      out[`extra_field_${extra}`] = frame(`${key}: ${asText(value)}`)
      continue
    }
    if (level.structural?.includes(key) && typeof value === 'string' && STRUCTURAL_VALUE.test(value)) {
      out[key] = value
      continue
    }
    const child = level.children?.[key]
    if (child && 'list' in child) out[key] = Array.isArray(value) ? value.map((item) => frameValue(item, child.list, frame)) : frameValue(value, undefined, frame)
    else out[key] = frameValue(value, child as Level | undefined, frame)
  }
  return out
}

/** The record with its text passed through `frame`; the input is not changed. */
export function frameRecordText(record: HandoffRecord, frame: Frame): HandoffRecord {
  return frameObject(record as unknown as Record<string, unknown>, RECORD, frame) as unknown as HandoffRecord
}

export interface FramedHandoff extends StoredHandoff {
  provenance: StoredTextProvenance
  /** Present only when the record was framed: what the tags mean (the same text the message path uses). */
  untrusted_notice?: string
}

/**
 * The stored handoff as the reader receives it: the same row, a `provenance` next to it (who wrote it, and
 * whether and why it was framed), and, for a framed one, the record's text inside `<untrusted>` tags.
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
