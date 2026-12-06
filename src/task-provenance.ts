// A task's text read back into an agent's session (Security Baseline B45, the last read paths). The same decision as
// a kanban card's (card-provenance.ts) and every stored text's (stored-text-trust.ts), applied to two texts of Task Core:
//
//   the task's own text (title, goal)   written by `text_written_by` / `text_written_verified`, recorded from the
//                                       credential when the text was written (stored-writer.ts). A task from before
//                                       the column has no writer: left as it is, as an unrecorded card is (hundreds
//                                       are live work).
//   an event's `ref`                    written by the event's actor. `actor_verified` says whether the credential
//                                       named it (1/0); NULL is an event from before the column, or one the server
//                                       writes itself: judged by the actor's name alone.
//
// Framed `<untrusted source="task:<writer>">` / `<untrusted source="task-event:<actor>">` when the writer is not a known
// agent, reads the web, is an unverified claim, or the lookup fails.

import {
  framingReason,
  frameStoredText,
  writerFramingReason,
  type FramingReason,
  type StoredTextTrustContext,
} from './stored-text-trust.js'

export interface TaskTextLike {
  text_written_by?: string | null
  text_written_verified?: number | null
}

/** Why a task's text should be framed, or null (trusted, or unrecorded). */
export function taskTextReason(task: TaskTextLike, ctx: StoredTextTrustContext): FramingReason | null {
  if (!task.text_written_by) return null
  return writerFramingReason({ written_by: task.text_written_by, written_verified: task.text_written_verified }, '', ctx)
}

/** One text of a task (title, goal), framed when its writer is not trusted; null and '' stay as they are. */
export function frameTaskText<T extends string | null>(task: TaskTextLike, text: T, ctx: StoredTextTrustContext): T {
  if (!text || taskTextReason(task, ctx) === null) return text
  return frameStoredText('task', task.text_written_by ?? '', text) as T
}

export interface EventRefLike {
  actor: string | null
  actor_verified?: number | null
}

/** Why an event's ref should be framed, or null. */
export function eventRefReason(event: EventRefLike, ctx: StoredTextTrustContext): FramingReason | null {
  const actor = event.actor ?? ''
  if (event.actor_verified === null || event.actor_verified === undefined) return framingReason(actor, ctx)
  return writerFramingReason({ written_by: actor, written_verified: event.actor_verified }, actor, ctx)
}

/** An event's ref, framed when its actor is not trusted; null and '' stay as they are. */
export function frameEventRef<T extends string | null>(event: EventRefLike, ref: T, ctx: StoredTextTrustContext): T {
  if (!ref || eventRefReason(event, ctx) === null) return ref
  return frameStoredText('task-event', event.actor ?? '', ref) as T
}

// ---- an event's `data` (barracuda, #472) ----------------------------------------------------------------------------
//
// POST /api/tasks/:id/events takes `data` as any JSON object, so it is a free-text channel next to the ref. For an
// untrusted actor it is framed the way a handoff record is (task-handoff-frame.ts, #456): every string value at any
// depth is framed, except a NAMED structural key whose value LOOKS structural (STRUCTURAL_VALUE, as #464). Those are
// what the machine readers of the timeline use (fleet-api.sh kiadas: `agent`; the deploy check: `repo`, `pr`,
// `merge_sha`; feladat-pr-szerint.py: `repo`, `pr`). A key that does not look like an identifier is text too: it goes
// into the frame with its value, under `extra_field_<n>`. Numbers, booleans and null stay. The server's own checks
// read the RAW event (loadTaskEvents), not this.

const DATA_STRUCTURAL_KEYS = new Set([
  'repo', 'pr', 'pr_number', 'merge_sha', 'head', 'sha', 'branch', 'commit', 'agent', 'session_id', 'task_id',
  'approval', 'status', 'project', 'from', 'to', 'kind', 'app', 'discord_message', 'requested_by',
])
const STRUCTURAL_VALUE = /^[\w./:-]{1,200}$/
const KEY_NAME = /^[\w.-]{1,64}$/

function frameDataValue(value: unknown, key: string | null, frame: (text: string) => string): unknown {
  if (typeof value === 'string') return key !== null && DATA_STRUCTURAL_KEYS.has(key) && STRUCTURAL_VALUE.test(value) ? value : frame(value)
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => frameDataValue(item, key, frame))
  if (typeof value === 'object') return frameDataObject(value as Record<string, unknown>, frame)
  return value
}

function frameDataObject(obj: Record<string, unknown>, frame: (text: string) => string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let extra = 0
  for (const [key, value] of Object.entries(obj)) {
    if (!KEY_NAME.test(key)) {
      extra += 1
      out[`extra_field_${extra}`] = frame(`${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      continue
    }
    out[key] = frameDataValue(value, key, frame)
  }
  return out
}

/** An event's data as a token reader gets it: framed by the event's actor when that actor is not trusted. */
export function frameEventData(event: EventRefLike, data: Record<string, unknown> | null, ctx: StoredTextTrustContext): Record<string, unknown> | null {
  if (!data || eventRefReason(event, ctx) === null) return data
  return frameDataObject(data, (text) => frameStoredText('task-event', event.actor ?? '', text))
}
