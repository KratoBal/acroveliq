// Per-task token measurement (acrovelIQ token brief, item 1, 2026-10-12).
//
// A task's full resource use (input, output, cache read, cache write, call
// count, duration) can be asked for by task, project, agent and session, and by
// capacity kind: work, review, fix, administration, repeated work.
//
// THE PRINCIPLE: nothing is classified when a call is recorded. A call is a
// `token_usage` row as the collector wrote it; which task it belongs to and
// what kind of capacity it was is DERIVED here, at query time, from the task's
// events. A wrong rule can be fixed later and every past task recomputes.
// That is why the call-to-task assignment (the plan's `hivas_feladat`) is a
// function, not a table.
//
// THE ASSIGNMENT, in this order:
//   1. by session: a session registered to a task (`task_sessions`, the V3
//      case) belongs to that task until the task ends (sessionClaimEnd); a
//      call after that end goes on to the windows;
//   2. by time window: an agent's call that falls in exactly one task's window
//      for that agent. A call that falls in the windows of TWO OR MORE tasks
//      is not guessed: it is assigned to none. A WORK call there makes every
//      such task not valid; an admin or review call stays unassigned, named
//      on its own line, and the task stays valid (acrobot 28588).
//
// THE WINDOWS come from the events (`task_events`, plus the kanban card's own
// moves when the task id is a card id):
//   - work:   from the actor's `started` or `fix_started` to its own next
//             `review_requested`, or the task's end (`done`, `merged`, `cancelled`,
//             `failed`, `partial`), `blocked` or `paused` by anyone;
//   - review: from a `review_requested` to the `verdict` that answers it, for
//             the verdict's actor;
//   - admin:  from the actor's `assigned` to the task's end or a `paused`;
//   - coord:  from the actor's `coord_open` to its own `coord_close` (or the task's
//             end). The channel session marks the hand-out and the
//             take-over of a coordination unit this way (koord-munkamenet, acrobot
//             msg 29883). A registered SESSION would claim the whole long channel
//             session, so the mark is a window, not a session.
// An opened window with no close runs to the query time.
//
// A coord window is EXPLICIT, like a registered session: a call in it belongs to its
// task even when another task's admin, review or work window is open for the same
// agent, because the broad admin windows (assigned -> done) of a dozen tasks are open
// all the time. What cannot be separated is only SAID: those calls are counted again
// as `coordination.concurrent`, with the other tasks named (the channel session may
// have done other work in the window). Two tasks' coord windows at once: unassigned.

import type Database from 'better-sqlite3'
import type { TokenSource } from './github-token.js'

import { ensureProjectsSchema } from './projects.js'

export const DEFAULT_PROJECT = 'acropora'

export const TASK_EVENT_KINDS = [
  'assigned',
  'started',
  'review_requested',
  'verdict',
  'fix_started',
  'done',
  'merged',
  // TC-Lite L1: a task can end without `done`
  'blocked',
  'cancelled',
  'failed',
  'partial',
  // koord-munkamenet: the channel session's start and end mark of a coordination unit
  'coord_open',
  'coord_close',
  // Dontéseim V1: the owner's decision on a decision row. Written by the server only
  // (POST /api/decisions/:id); the events route refuses it from any caller.
  'decision',
  // Feladatkezelés V1: the owner's actions from the AcrovelIQ page. Written by the server
  // only (POST /api/task-actions[/:id], src/task-actions.ts); the events route refuses them.
  // paused and resumed are states; owner_action (create, assign, priority) is not.
  'paused',
  'resumed',
  'owner_action',
  // TC-03 minimum (task deployed-esemeny): a merged change is RUNNING. Written by
  // `fleet-api.sh deployed` after it measured it (the live fleet tree's HEAD, or the
  // production image tag); the done guard does not ask for it (a separate decision).
  'deployed',
  // Projektek V1: a task's project changed, the one way it may (POST /api/tasks/:id/project,
  // or the owner's task action). Written by the server only; not a state.
  'project_changed',
  // task-core-doc-would-reject: a task's verification profile changed, the one way it may
  // (POST /api/tasks/:id/profile). Written by the server only; not a state.
  'profile_changed',
] as const
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number]

/** How a task's `done` is verified (TC-Lite L1). */
export const VERIFICATION_PROFILES = ['docs', 'code_fleet', 'code_app', 'migration', 'prod_data_write', 'ops'] as const
export type VerificationProfile = (typeof VERIFICATION_PROFILES)[number]
/** The profiles whose `done` needs a merged, re-measured PR. */
export const CODE_PROFILES: ReadonlySet<string> = new Set(['code_fleet', 'code_app', 'migration'])

/** A task's priority (Feladatkezelés V1): the kanban card's four values. */
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

/** The task fields added by TC-Lite L1 (and priority, Feladatkezelés V1), in the order of the schema. */
const TASK_FIELDS = [
  'title',
  'goal',
  'acceptance',
  'assignee',
  'reviewer',
  'authorization_ref',
  'verification_profile',
  'kanban_card_id',
  'priority',
] as const
type TaskField = (typeof TASK_FIELDS)[number]

/** The task fields whose text a writer chose (B45): framed by `text_written_by` when read back. */
const TEXT_FIELDS = ['title', 'goal', 'acceptance'] as const

const taskEventsTable = (name: string) => `
  CREATE TABLE ${name} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN (${TASK_EVENT_KINDS.map((k) => `'${k}'`).join(',')})),
    actor TEXT NOT NULL,
    at INTEGER NOT NULL,
    ref TEXT,
    created_at INTEGER NOT NULL,
    data TEXT,
    idem_key TEXT,
    actor_verified INTEGER
  )`

const columns = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)

/**
 * A CHECK constraint cannot be altered in SQLite: a table whose `kind` list
 * lacks a kind is rebuilt, in one transaction, keeping every row and id and
 * the AUTOINCREMENT counter. Nothing happens when the list is already whole.
 * Returns whether it rebuilt.
 */
export function rebuildTaskEventsIfNeeded(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'task_events'")
    .get() as { sql: string } | undefined
  if (!row || TASK_EVENT_KINDS.every((k) => row.sql.includes(`'${k}'`))) return false
  const keep = columns(db, 'task_events').filter((c) =>
    ['id', 'task_id', 'kind', 'actor', 'at', 'ref', 'created_at', 'data', 'idem_key', 'actor_verified'].includes(c),
  )
  const list = keep.join(', ')
  // foreign_keys cannot change inside a transaction; nothing references this
  // table, but the setting is put back as it was either way
  const foreignKeys = db.pragma('foreign_keys', { simple: true }) as number
  if (foreignKeys) db.pragma('foreign_keys = OFF')
  try {
    db.transaction(() => {
      const seq = (
        db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'task_events'").get() as { seq: number } | undefined
      )?.seq
      db.exec(taskEventsTable('task_events__rebuild'))
      db.exec(`INSERT INTO task_events__rebuild (${list}) SELECT ${list} FROM task_events`)
      db.exec('DROP TABLE task_events')
      db.exec('ALTER TABLE task_events__rebuild RENAME TO task_events')
      // the copy sets the counter to the highest id; a deleted last row had a higher one
      if (seq !== undefined)
        db.prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'task_events'").run(seq)
    })()
  } finally {
    if (foreignKeys) db.pragma('foreign_keys = ON')
  }
  return true
}

export const CAPACITY_KINDS = ['work', 'review', 'fix', 'admin', 'repeat', 'coord'] as const
export type CapacityKind = (typeof CAPACITY_KINDS)[number]

export function ensureTaskUsageSchema(db: Database.Database): void {
  ensureProjectsSchema(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL DEFAULT '${DEFAULT_PROJECT}',
      type TEXT,
      parent_task TEXT,
      variant TEXT,
      brief_ref TEXT,
      created_at INTEGER NOT NULL
    )
  `)
  // TC-Lite L1: added, never rebuilt; the old code reads none of them
  const taskColumns = columns(db, 'tasks')
  for (const field of [...TASK_FIELDS, 'updated_at'])
    if (!taskColumns.includes(field))
      db.exec(`ALTER TABLE tasks ADD COLUMN ${field} ${field === 'updated_at' ? 'INTEGER' : 'TEXT'}`)
  // B45: who wrote the task's text (title, goal, acceptance), from the credential (stored-writer.ts), like a kanban
  // card's text_written_by; NULL for a task from before the column (left as it is when read back, card-provenance.ts)
  if (!taskColumns.includes('text_written_by')) db.exec('ALTER TABLE tasks ADD COLUMN text_written_by TEXT')
  if (!taskColumns.includes('text_written_verified')) db.exec('ALTER TABLE tasks ADD COLUMN text_written_verified INTEGER NOT NULL DEFAULT 0')
  db.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task)`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee)`)
  if (!rebuildTaskEventsIfNeeded(db)) db.exec(taskEventsTable('IF NOT EXISTS task_events'))
  const eventColumns = columns(db, 'task_events')
  for (const field of ['data', 'idem_key'])
    if (!eventColumns.includes(field)) db.exec(`ALTER TABLE task_events ADD COLUMN ${field} TEXT`)
  // B45: whether the credential named the actor (1/0); NULL for an event from before the column or one the server
  // writes itself: its ref is then judged by the actor's name alone (task-provenance.ts)
  if (!eventColumns.includes('actor_verified')) db.exec('ALTER TABLE task_events ADD COLUMN actor_verified INTEGER')
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, at)`)
  // a NULL key never collides with another NULL: an event without a key is not deduplicated
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_task_events_idem ON task_events(idem_key)`)
  // a session belongs to one task at most: the primary key says so
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_sessions (
      agent TEXT NOT NULL,
      session_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (agent, session_id)
    )
  `)
}

export interface TaskRow {
  id: string
  project: string
  type: string | null
  parent_task: string | null
  variant: string | null
  brief_ref: string | null
  created_at: number
  title?: string | null
  goal?: string | null
  /** JSON text. */
  acceptance?: string | null
  assignee?: string | null
  reviewer?: string | null
  authorization_ref?: string | null
  verification_profile?: string | null
  kanban_card_id?: string | null
  priority?: string | null
  updated_at?: number | null
}

export interface TaskEvent {
  task_id: string
  kind: TaskEventKind
  actor: string
  /** Seconds, like `token_usage.timestamp`. */
  at: number
  ref: string | null
  /** B45: true when the credential named the actor; absent for an event the server writes itself. */
  actor_verified?: boolean
}

/** Who wrote a task's text, from the credential (web/stored-writer.ts writerOf). */
export interface TaskTextWriter { by: string | null; verified: boolean }

export type TaskInput = Pick<TaskRow, 'id' | 'type' | 'parent_task' | 'variant' | 'brief_ref'> & {
  project?: string
  /** B45: who writes the text (title, goal, acceptance); absent: the server, recorded as no writer. */
  writer?: TaskTextWriter
} & Partial<Record<TaskField, string | null>>

/**
 * A task, created or updated. The original fields are written as given (an
 * update without them clears them, as before L1); an L1 field left out keeps
 * its stored value, so a later partial write does not erase a title. The
 * verification profile is written once and never replaced here: a `code_app`
 * task turned `docs` before its `done` would skip the GitHub re-measure.
 */
export function upsertTask(db: Database.Database, task: TaskInput, now: number): void {
  const fields = Object.fromEntries(TASK_FIELDS.map((f) => [f, task[f] ?? null]))
  db.prepare(
    `INSERT INTO tasks (id, project, type, parent_task, variant, brief_ref, created_at, updated_at,
                        ${TASK_FIELDS.join(', ')}, text_written_by, text_written_verified)
     VALUES (@id, @project, @type, @parent_task, @variant, @brief_ref, @now, @now,
             ${TASK_FIELDS.map((f) => `@${f}`).join(', ')}, @text_written_by, @text_written_verified)
     ON CONFLICT(id) DO UPDATE SET
       -- B45: the text's writer changes only with the text (as a kanban card's, db.ts updateKanbanCard): an update
       -- that leaves the title, goal and acceptance as they are does not take the old text over in its own name
       text_written_by = CASE WHEN ${TEXT_FIELDS.map((f) => `coalesce(excluded.${f}, tasks.${f}) IS NOT tasks.${f}`).join(' OR ')}
                              THEN excluded.text_written_by ELSE tasks.text_written_by END,
       text_written_verified = CASE WHEN ${TEXT_FIELDS.map((f) => `coalesce(excluded.${f}, tasks.${f}) IS NOT tasks.${f}`).join(' OR ')}
                                    THEN excluded.text_written_verified ELSE tasks.text_written_verified END,
       -- the project is durable (Projektek V1): an update never changes it, silently or not;
       -- a change is setTaskProject, with its event (acrobot's measured overwrite, msg 30539)
       project = tasks.project, type = excluded.type, parent_task = excluded.parent_task,
       variant = excluded.variant, brief_ref = excluded.brief_ref, updated_at = excluded.updated_at,
       ${TASK_FIELDS.map((f) =>
         // the profile decides what `done` must prove: once written it stays (barracuda, #46)
         f === 'verification_profile' ? `${f} = coalesce(tasks.${f}, excluded.${f})` : `${f} = coalesce(excluded.${f}, tasks.${f})`,
       ).join(', ')}`,
  ).run({
    id: task.id,
    type: task.type,
    parent_task: task.parent_task,
    variant: task.variant,
    brief_ref: task.brief_ref,
    ...fields,
    project: task.project?.trim() || DEFAULT_PROJECT,
    text_written_by: task.writer?.by ?? null,
    text_written_verified: task.writer?.verified ? 1 : 0,
    now,
  })
}

export interface NewTaskEvent extends TaskEvent {
  /** Stored as JSON text. */
  data?: Record<string, unknown> | null
  /** The CALLER's key (barracuda, review 1): without one, no deduplication. */
  idem_key?: string | null
}

export type AddedEvent =
  | { id: number; created: true }
  /** The key was used before: the earlier event, and whether it is the same event. */
  | { id: number; created: false; same: boolean }

export function addTaskEvent(db: Database.Database, event: NewTaskEvent, now: number): AddedEvent {
  const key = event.idem_key ?? null
  const result = db
    .prepare(
      `INSERT INTO task_events (task_id, kind, actor, at, ref, created_at, data, idem_key, actor_verified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idem_key) DO NOTHING`,
    )
    .run(event.task_id, event.kind, event.actor, event.at, event.ref, now,
      event.data == null ? null : JSON.stringify(event.data), key,
      event.actor_verified === undefined ? null : event.actor_verified ? 1 : 0)
  if (result.changes === 1) return { id: Number(result.lastInsertRowid), created: true }
  const earlier = db
    .prepare('SELECT id, task_id, kind, actor FROM task_events WHERE idem_key = ?')
    .get(key) as { id: number; task_id: string; kind: string; actor: string }
  return {
    id: earlier.id,
    created: false,
    same: earlier.task_id === event.task_id && earlier.kind === event.kind && earlier.actor === event.actor,
  }
}

/** A session to a task. A session already registered to ANOTHER task is refused. */
export function addTaskSession(
  db: Database.Database,
  taskId: string,
  agent: string,
  sessionId: string,
  now: number,
): { ok: true } | { ok: false; owner: string } {
  const owner = db
    .prepare('SELECT task_id FROM task_sessions WHERE agent = ? AND session_id = ?')
    .get(agent, sessionId) as { task_id: string } | undefined
  if (owner && owner.task_id !== taskId) return { ok: false, owner: owner.task_id }
  db.prepare(
    'INSERT OR IGNORE INTO task_sessions (agent, session_id, task_id, created_at) VALUES (?, ?, ?, ?)',
  ).run(agent, sessionId, taskId, now)
  return { ok: true }
}

/** The kanban card's moves as task events: in_progress is `started`, done is `done`. */
const KANBAN_KIND: Partial<Record<string, TaskEventKind>> = {
  in_progress: 'started',
  done: 'done',
}

/** Every event of every task, its own and its kanban card's, ordered by time. */
export function loadEvents(db: Database.Database): TaskEvent[] {
  const own = db
    .prepare('SELECT task_id, kind, actor, at, ref FROM task_events')
    .all() as TaskEvent[]
  const hasKanban = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kanban_card_events'")
    .get() as { n: number }
  const kanban = hasKanban.n
    ? (db
        .prepare(
          // only the card's own assignee moving it opens a window: acrobot moving
          // murena's card says nothing about whose calls are the task's
          `SELECT e.card_id, e.to_status, e.actor, e.created_at, e.id FROM kanban_card_events e
           JOIN tasks t ON t.id = e.card_id
           JOIN kanban_cards c ON c.id = e.card_id AND c.assignee = e.actor`,
        )
        .all() as { card_id: string; to_status: string; actor: string | null; created_at: number; id: number }[])
    : []
  const fromKanban = kanban.flatMap((row) => {
    const kind = KANBAN_KIND[row.to_status]
    // a move without an actor opens no window: whose calls would it claim?
    if (!kind || !row.actor) return []
    return [{
      task_id: row.card_id,
      kind,
      actor: row.actor,
      // kanban_card_events.created_at is in milliseconds
      at: Math.floor(row.created_at / 1000),
      ref: `kanban_card_events:${row.id}`,
    }]
  })
  return [...own, ...fromKanban].sort((a, b) => a.at - b.at)
}

export type WindowRole = 'work' | 'review' | 'admin' | 'coord'

export interface TaskWindow {
  task_id: string
  agent: string
  role: WindowRole
  from: number
  /** Exclusive; null while still open. */
  to: number | null
}

const WORK_OPEN: ReadonlySet<TaskEventKind> = new Set(['started', 'fix_started'])
const WORK_CLOSE: ReadonlySet<TaskEventKind> = new Set(['review_requested', 'done', 'merged'])
/*
  THE OTHER ENDS OF A TASK (TC-Lite L1 added them, the windows did not learn them). A task
  that ended in cancelled, failed or partial kept every window open, and one that was
  blocked kept its worker's work window open: measured 2026-10-14 on the built functions,
  `started` then `blocked` left the work window at to=null, and the same agent's next task
  turned each of its calls into an overlap, so that task was not valid (survey
  feladatkezeles-v1, section 3; task task-zaro-munkaablak). Now cancelled, failed and
  partial end the task like done: every window closes. blocked is not an end (the work may
  go on with a new started), so it closes the WORK windows only, whoever writes it: admin
  and coord windows overlap as a matter of course and never make a task invalid.
*/
const TASK_END: ReadonlySet<TaskEventKind> = new Set(['done', 'merged', 'deployed', 'cancelled', 'failed', 'partial'])
const WORK_STOP: ReadonlySet<TaskEventKind> = new Set(['blocked', 'paused'])
/*
  A PAUSE (Feladatkezelés V1) also closes the admin windows: the hand-out's window must not
  run on through the pause and claim the hand-out agent's calls for a task nobody may work
  on. After a resume the hand-out writes assigned again (it decides from what happened
  since the last pause), which opens a new admin window. Coord windows are left to their
  own close, as with blocked.
*/
const ADMIN_STOP: ReadonlySet<TaskEventKind> = new Set(['paused'])

/** The windows of one task's events (already in time order). */
export function taskWindows(events: readonly TaskEvent[]): TaskWindow[] {
  const windows: TaskWindow[] = []
  const openWork = new Map<string, TaskWindow>()
  const openAdmin = new Map<string, TaskWindow>()
  const openCoord = new Map<string, TaskWindow>()
  let lastReviewRequest: number | null = null
  for (const event of events) {
    const { task_id, actor, at, kind } = event
    if (WORK_OPEN.has(kind) && !openWork.has(actor)) {
      const window: TaskWindow = { task_id, agent: actor, role: 'work', from: at, to: null }
      openWork.set(actor, window)
      windows.push(window)
    } else if (WORK_CLOSE.has(kind) && openWork.has(actor)) {
      openWork.get(actor)!.to = at
      openWork.delete(actor)
    }
    if (kind === 'review_requested') lastReviewRequest = at
    if (kind === 'verdict' && lastReviewRequest !== null) {
      windows.push({ task_id, agent: actor, role: 'review', from: lastReviewRequest, to: at })
      lastReviewRequest = null
    }
    if (kind === 'coord_open' && !openCoord.has(actor)) {
      const window: TaskWindow = { task_id, agent: actor, role: 'coord', from: at, to: null }
      openCoord.set(actor, window)
      windows.push(window)
    } else if (kind === 'coord_close' && openCoord.has(actor)) {
      openCoord.get(actor)!.to = at
      openCoord.delete(actor)
    }
    if (kind === 'assigned' && !openAdmin.has(actor)) {
      const window: TaskWindow = { task_id, agent: actor, role: 'admin', from: at, to: null }
      openAdmin.set(actor, window)
      windows.push(window)
    }
    // the task's end closes every open window, whoever writes it: acrobot
    // usually merges, and a worker who wrote no close of its own would keep
    // its window open into its next task (barracuda, #18)
    if (WORK_STOP.has(kind)) {
      for (const window of openWork.values()) window.to ??= at
      openWork.clear()
    }
    if (ADMIN_STOP.has(kind)) {
      for (const window of openAdmin.values()) window.to ??= at
      openAdmin.clear()
    }
    if (TASK_END.has(kind)) {
      for (const window of [...openAdmin.values(), ...openWork.values(), ...openCoord.values()]) window.to ??= at
      openAdmin.clear()
      openWork.clear()
      openCoord.clear()
    }
  }
  return windows
}

/**
 * A coord window its actor never closed would run on and take every later call of that
 * actor, and make each later coord window of theirs an overlap. A NEW coord_open by the
 * same actor, on any task, ends the previous one (barracuda, review of #74). A window
 * still open after this is the actor's last, and the report names it.
 */
export function closeSupersededCoord(windows: TaskWindow[]): TaskWindow[] {
  const byAgent = new Map<string, TaskWindow[]>()
  for (const w of windows) if (w.role === 'coord') byAgent.set(w.agent, [...(byAgent.get(w.agent) ?? []), w])
  for (const list of byAgent.values()) {
    list.sort((a, b) => a.from - b.from)
    for (let i = 0; i + 1 < list.length; i++) {
      const next = list[i + 1]!.from
      if (list[i]!.to === null || list[i]!.to! > next) list[i]!.to = next
    }
  }
  return windows
}

export interface UsageCall {
  id: number
  agent: string
  session_id: string
  /** Seconds. */
  timestamp: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
}

export interface CallAssignment {
  call: UsageCall
  mode: 'session' | 'window'
  role: WindowRole
}

export interface Overlap {
  call_id: number
  agent: string
  timestamp: number
  tasks: string[]
}

const inWindow = (w: TaskWindow, t: number, now: number) => t >= w.from && t < (w.to ?? now + 1)

/*
  HOW LONG A REGISTERED SESSION SPEAKS FOR ITS TASK (task task-usage-bejegyzes-hatar, acrobot 34142).
  A session registered to a task (agent-restart --task) used to take every call it ever made. A
  restart without --fresh continues that session into the agent's next tasks, so the first task
  swallowed them all and the later ones got 0 calls: measured 2026-10-21, reefclub-szelet-4 was
  merged on 10-20 at 15:27 and still held 1882 calls up to 10-21 05:28, while ai-beszelgetes-alany
  (10-21 04:49-04:59, in that session) showed none. The claim now ends at the registering task's
  first end (TASK_END) after its last work start: past it the windows decide, as for any session.
  A task that never ended keeps the claim open (the V3 variants and a task still in progress).
*/
export function sessionClaimEnd(events: readonly TaskEvent[]): number | null {
  let end: number | null = null
  for (const e of events) {
    if (WORK_OPEN.has(e.kind)) end = null
    else if (TASK_END.has(e.kind) && end === null) end = e.at
  }
  return end
}

/**
 * THE ASSIGNMENT OF ONE TASK'S CALLS. `calls` are the candidate calls (the
 * agents and the time span the task's windows touch); `windows` are EVERY
 * task's windows, so a call in two tasks' windows is seen as an overlap.
 */
export function assignCalls(input: {
  taskId: string
  calls: readonly UsageCall[]
  windows: readonly TaskWindow[]
  /** `agent|session` -> task id, every registered session. */
  sessions: ReadonlyMap<string, string>
  /** task id -> the end of its session claim (sessionClaimEnd); missing or null: open. */
  sessionEnds?: ReadonlyMap<string, number | null>
  now: number
}): {
  assigned: CallAssignment[]
  overlaps: Overlap[]
  unassigned: { call: UsageCall; role: 'admin' | 'review' }[]
  /** Coord calls of this task made while another task's window was open too. */
  concurrent: { call: UsageCall; tasks: string[] }[]
  /** Calls in THIS task's windows that another task's coord window took. */
  ceded: { call: UsageCall; tasks: string[] }[]
} {
  const assigned: CallAssignment[] = []
  const overlaps: Overlap[] = []
  const unassigned: { call: UsageCall; role: 'admin' | 'review' }[] = []
  const concurrent: { call: UsageCall; tasks: string[] }[] = []
  const ceded: { call: UsageCall; tasks: string[] }[] = []
  for (const call of input.calls) {
    const sessionOwner = input.sessions.get(`${call.agent}|${call.session_id}`)
    const hits = input.windows.filter((w) => w.agent === call.agent && inWindow(w, call.timestamp, input.now))
    const own = hits.filter((w) => w.task_id === input.taskId)
    const claimEnd = sessionOwner === undefined ? null : input.sessionEnds?.get(sessionOwner) ?? null
    if (sessionOwner !== undefined && (claimEnd === null || call.timestamp <= claimEnd)) {
      // a registered session is explicit while its task runs: it is its task's, and no window argues
      if (sessionOwner === input.taskId)
        assigned.push({ call, mode: 'session', role: own[0]?.role ?? 'work' })
      continue
    }
    // past the registering task's end the session no longer speaks for it: the windows decide
    if (own.length === 0) continue
    // A coord window decides the call for EVERY task, not only for its own: queried from
    // another task with a work window open at the same time, the call is the coord
    // task's, not an overlap that would make that other task invalid.
    const coordTasks = new Set(hits.filter((w) => w.role === 'coord').map((w) => w.task_id))
    if (coordTasks.size > 1) { unassigned.push({ call, role: 'admin' }); continue }
    if (coordTasks.size === 1) {
      // not ours, and SAID, so the task whose window it was does not shrink unnoticed
      // (barracuda, review of #74 v2)
      if (!coordTasks.has(input.taskId)) { ceded.push({ call, tasks: [...coordTasks] }); continue }
      assigned.push({ call, mode: 'window', role: 'coord' })
      const others = [...new Set(hits.filter((w) => w.task_id !== input.taskId).map((w) => w.task_id))].sort()
      if (others.length) concurrent.push({ call, tasks: others })
      continue
    }
    // two windows of the same task (work and review by one agent): review wins
    const role = own.some((w) => w.role === 'review')
      ? 'review'
      : own.some((w) => w.role === 'work')
        ? 'work'
        : 'admin'
    const tasks = [...new Set(hits.map((w) => w.task_id))]
    if (tasks.length > 1) {
      /*
        INVALID BY CAPACITY KIND, NOT BY TASK (acrobot 28588). A developer works
        on one task at a time: a work call in two tasks' windows is a real
        fault, and the task is not valid. Admin and review windows overlap as a
        matter of course (seven tasks handed out at once, reviews queued); such
        a call is not shared out and not guessed, it stays UNASSIGNED, and the
        task names it on its own line.
      */
      if (role === 'work' || hits.some((w) => w.role === 'work'))
        overlaps.push({ call_id: call.id, agent: call.agent, timestamp: call.timestamp, tasks: tasks.sort() })
      else unassigned.push({ call, role })
      continue
    }
    assigned.push({ call, mode: 'window', role })
  }
  return { assigned, overlaps, unassigned, concurrent, ceded }
}

export interface TokenTotals {
  calls: number
  input: number
  output: number
  cache_read: number
  cache_write: number
  first_call: number | null
  last_call: number | null
}

const emptyTotals = (): TokenTotals => ({
  calls: 0,
  input: 0,
  output: 0,
  cache_read: 0,
  cache_write: 0,
  first_call: null,
  last_call: null,
})

function add(totals: TokenTotals, call: UsageCall): void {
  totals.calls++
  totals.input += call.input_tokens
  totals.output += call.output_tokens
  totals.cache_read += call.cache_read_tokens
  totals.cache_write += call.cache_creation_tokens
  totals.first_call = totals.first_call === null ? call.timestamp : Math.min(totals.first_call, call.timestamp)
  totals.last_call = totals.last_call === null ? call.timestamp : Math.max(totals.last_call, call.timestamp)
}

/**
 * THE CAPACITY KIND OF AN ASSIGNED CALL: review and admin by their window;
 * a worker's call is `fix` after the task's first `fix_started`, else `work`;
 * work and fix of a task that repeats an earlier task's brief are `repeat`.
 */
export function capacityKind(
  assignment: CallAssignment,
  firstFixStart: number | null,
  repeated: boolean,
): CapacityKind {
  if (assignment.role === 'review') return 'review'
  if (assignment.role === 'admin') return 'admin'
  if (assignment.role === 'coord') return 'coord'
  if (repeated) return 'repeat'
  return firstFixStart !== null && assignment.call.timestamp >= firstFixStart ? 'fix' : 'work'
}

export interface TaskUsage {
  task: TaskRow
  /** False when a WORK call fell in another task's window too. */
  valid: boolean
  overlaps: Overlap[]
  /**
   * Admin and review calls in overlapping windows: not shared out between
   * the tasks, and not making the task invalid (acrobot 28588).
   */
  unassigned: Record<'admin' | 'review', TokenTotals>
  /**
   * The channel session's coord windows (coord_open -> coord_close): their calls are in
   * `by_capacity.coord`; `concurrent` counts those of them made while another task's
   * window was open too, and `concurrent_tasks` names those tasks. Not separable, only said.
   * `open_since`: a coord window of this task that was never closed (it runs to now).
   */
  coordination: {
    concurrent: TokenTotals
    concurrent_tasks: string[]
    open_since: number | null
    /** Calls in this task's own windows that another task's coord window took, and those tasks. */
    ceded: TokenTotals
    ceded_to: string[]
  }
  totals: TokenTotals
  by_capacity: Record<CapacityKind, TokenTotals>
  by_agent: Record<string, TokenTotals>
  by_session: Record<string, TokenTotals>
  by_mode: Record<'session' | 'window', number>
  /** First event to last event, seconds; null without two events. */
  duration_seconds: number | null
  repeated_of: string | null
  /**
   * How far the numbers can go: `activity_until` is where the task's own windows end (an open
   * one: the query time), `last_call` each of its agents' last call in token_usage. A window
   * reaching past the collector's last run (the route's `collector_last_run`) is not counted yet.
   */
  ingested: { activity_until: number | null; last_call: Record<string, number | null> }
}

/** One task's usage. `now` closes the still-open windows. */
export function taskUsage(db: Database.Database, taskId: string, now: number): TaskUsage | null {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined
  if (!task) return null
  const events = loadEvents(db)
  const byTask = new Map<string, TaskEvent[]>()
  for (const event of events) byTask.set(event.task_id, [...(byTask.get(event.task_id) ?? []), event])
  const windows = closeSupersededCoord([...byTask.values()].flatMap(taskWindows))
  const own = windows.filter((w) => w.task_id === taskId)
  const sessionRows = db.prepare('SELECT agent, session_id, task_id FROM task_sessions').all() as {
    agent: string
    session_id: string
    task_id: string
  }[]
  const sessions = new Map(sessionRows.map((r) => [`${r.agent}|${r.session_id}`, r.task_id]))
  const ownSessions = sessionRows.filter((r) => r.task_id === taskId)

  // HOW FAR THE DATA GOES: token_usage holds what the collector has read (hourly and at start),
  // so a call after its last run is not here yet. Each of the task's agents' last ingested call,
  // and how far the task's own windows reach (an open one: now).
  const ingestedAgents = [...new Set([...own.map((w) => w.agent), ...ownSessions.map((r) => r.agent)])].sort()
  const lastCallOf = db.prepare('SELECT MAX(timestamp) AS t FROM token_usage WHERE agent = ?')
  const lastCall: Record<string, number | null> = {}
  for (const agent of ingestedAgents) lastCall[agent] = (lastCallOf.get(agent) as { t: number | null }).t ?? null
  const activityUntil = own.length ? Math.max(...own.map((w) => w.to ?? now)) : null

  // the candidate calls: the task's sessions, and its agents inside its windows
  const calls = new Map<number, UsageCall>()
  const select = `SELECT id, agent, session_id, timestamp, input_tokens, output_tokens,
                         cache_read_tokens, cache_creation_tokens FROM token_usage`
  for (const s of ownSessions)
    for (const row of db.prepare(`${select} WHERE agent = ? AND session_id = ?`).all(s.agent, s.session_id) as UsageCall[])
      calls.set(row.id, row)
  for (const w of own)
    for (const row of db
      .prepare(`${select} WHERE agent = ? AND timestamp >= ? AND timestamp < ?`)
      .all(w.agent, w.from, w.to ?? now + 1) as UsageCall[])
      calls.set(row.id, row)

  const sessionEnds = new Map([...byTask.entries()].map(([id, evs]) => [id, sessionClaimEnd(evs)] as const))
  const { assigned, overlaps, unassigned, concurrent, ceded } = assignCalls({
    taskId,
    sessionEnds,
    calls: [...calls.values()].sort((a, b) => a.timestamp - b.timestamp || a.id - b.id),
    windows,
    sessions,
    now,
  })
  const ownEvents = byTask.get(taskId) ?? []
  const firstFixStart = ownEvents.find((e) => e.kind === 'fix_started')?.at ?? null
  // an experiment's variants share their brief on purpose: neither the parent
  // nor a sibling makes a variant repeated work (barracuda, #18)
  const repeatedOf = task.brief_ref
    ? ((db
        .prepare(
          `SELECT id FROM tasks
           WHERE brief_ref = @brief AND created_at < @created
             AND id <> coalesce(@parent, '')
             AND (@parent IS NULL OR parent_task IS NULL OR parent_task <> @parent)
           ORDER BY created_at LIMIT 1`,
        )
        .get({ brief: task.brief_ref, created: task.created_at, parent: task.parent_task }) as
        | { id: string }
        | undefined)?.id ?? null)
    : null

  const totals = emptyTotals()
  const byCapacity = Object.fromEntries(CAPACITY_KINDS.map((k) => [k, emptyTotals()])) as Record<CapacityKind, TokenTotals>
  const byAgent: Record<string, TokenTotals> = {}
  const bySession: Record<string, TokenTotals> = {}
  const byMode = { session: 0, window: 0 }
  for (const a of assigned) {
    add(totals, a.call)
    add(byCapacity[capacityKind(a, firstFixStart, repeatedOf !== null)], a.call)
    add((byAgent[a.call.agent] ??= emptyTotals()), a.call)
    add((bySession[a.call.session_id] ??= emptyTotals()), a.call)
    byMode[a.mode]++
  }
  const unassignedTotals = { admin: emptyTotals(), review: emptyTotals() }
  for (const u of unassigned) add(unassignedTotals[u.role], u.call)
  const concurrentTotals = emptyTotals()
  for (const c of concurrent) add(concurrentTotals, c.call)
  const cededTotals = emptyTotals()
  for (const c of ceded) add(cededTotals, c.call)
  return {
    task,
    valid: overlaps.length === 0,
    overlaps,
    unassigned: unassignedTotals,
    coordination: {
      concurrent: concurrentTotals,
      concurrent_tasks: [...new Set(concurrent.flatMap((c) => c.tasks))].sort(),
      // a coord window of this task with no close: it runs to the query time
      open_since: own.find((w) => w.role === 'coord' && w.to === null)?.from ?? null,
      ceded: cededTotals,
      ceded_to: [...new Set(ceded.flatMap((c) => c.tasks))].sort(),
    },
    totals,
    by_capacity: byCapacity,
    by_agent: byAgent,
    by_session: bySession,
    by_mode: byMode,
    duration_seconds:
      ownEvents.length >= 2 ? ownEvents[ownEvents.length - 1]!.at - ownEvents[0]!.at : null,
    repeated_of: repeatedOf,
    ingested: { activity_until: activityUntil, last_call: lastCall },
  }
}

/** The task and its variants (the tasks whose parent it is), side by side. */
export function taskUsageWithVariants(
  db: Database.Database,
  taskId: string,
  now: number,
): { task: TaskUsage; variants: TaskUsage[] } | null {
  const task = taskUsage(db, taskId, now)
  if (!task) return null
  const children = db
    .prepare('SELECT id FROM tasks WHERE parent_task = ? ORDER BY variant, id')
    .all(taskId) as { id: string }[]
  return {
    task,
    variants: children.flatMap((c) => {
      const usage = taskUsage(db, c.id, now)
      return usage ? [usage] : []
    }),
  }
}

// ---------------------------------------------------------------------------
// TC-Lite L1: the `done` guard, the busy query and the timeline.
// ---------------------------------------------------------------------------

/** The setting of the `done` guard: off is the behaviour before L1. */
export const TASK_CORE_MODES = ['off', 'naplo', 'kenyszerit'] as const
export type TaskCoreMode = (typeof TASK_CORE_MODES)[number]

/** Like the access setting: empty is `naplo`, an unknown value the strictest. */
export function parseTaskCoreMode(raw: string | undefined): { mode: TaskCoreMode; problem: string | null } {
  const value = raw?.trim().toLowerCase() ?? ''
  if (!value) return { mode: 'naplo', problem: null }
  if ((TASK_CORE_MODES as readonly string[]).includes(value)) return { mode: value as TaskCoreMode, problem: null }
  return {
    mode: 'kenyszerit',
    problem: `TASK_CORE_MODE=${JSON.stringify(value)} is none of ${TASK_CORE_MODES.join(', ')}: enforcing, the strictest`,
  }
}

export interface StoredTaskEvent extends Omit<TaskEvent, 'actor_verified'> {
  id: number
  data: Record<string, unknown> | null
  /** As stored: 1/0, or null for an event from before the column or one the server wrote. */
  actor_verified: number | null
}

/** One task's own events, in time order (ties by id), with their data. */
export function loadTaskEvents(db: Database.Database, taskId: string): StoredTaskEvent[] {
  const rows = db
    .prepare('SELECT id, task_id, kind, actor, at, ref, data, actor_verified FROM task_events WHERE task_id = ? ORDER BY at, id')
    .all(taskId) as (Omit<StoredTaskEvent, 'data'> & { data: string | null })[]
  return rows.map((row) => {
    let data: Record<string, unknown> | null = null
    try {
      const parsed: unknown = row.data === null ? null : JSON.parse(row.data)
      data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
    } catch {
      data = null
    }
    return { ...row, data }
  })
}

/** What a `merged` event must carry for its merge to be measured. */
export interface MergeClaim {
  repo: string
  pr: number
  merge_sha: string
}

export type DoneCheck =
  /** The profile asks for no evidence. */
  | { need: 'none' }
  /** Evidence is missing or malformed: the reason, in one sentence. */
  | { need: 'missing'; reason: string }
  /** The latest `merged` event's claim, to be re-measured on GitHub. */
  | { need: 'verify'; claim: MergeClaim }

const REPO = /^(?!.*\.\.)[\w.-]+\/[\w.-]+$/

/**
 * THE `done` GUARD, the pure half. A code profile needs an earlier `merged`
 * event, and its data must name the repo, the PR and the merge commit, because
 * the claim is re-measured, never believed: any agent may write a `merged`
 * row (barracuda, review 2). A task without a profile cannot say what it
 * needs, so it is refused as missing, not let through.
 */
export function doneGuard(events: readonly StoredTaskEvent[], profile: string | null | undefined): DoneCheck {
  if (!profile) return { need: 'missing', reason: 'a feladatnak nincs verification_profile mezője, tehát nem mondja meg, mi kell a lezáráshoz' }
  if (!CODE_PROFILES.has(profile)) return { need: 'none' }
  const merged = [...events].reverse().find((e) => e.kind === 'merged')
  if (!merged) return { need: 'missing', reason: `${profile} profilnál a done előtt merged esemény kell` }
  const d = merged.data ?? {}
  const repo = typeof d.repo === 'string' && REPO.test(d.repo) ? d.repo : null
  const pr = typeof d.pr === 'number' && Number.isInteger(d.pr) && d.pr > 0 ? d.pr : typeof d.pr === 'string' && /^\d+$/.test(d.pr) ? Number(d.pr) : null
  const sha = typeof d.merge_sha === 'string' && /^[0-9a-f]{40}$/i.test(d.merge_sha) ? d.merge_sha.toLowerCase() : null
  if (!repo || !pr || !sha)
    return {
      need: 'missing',
      reason: `a merged esemény (${merged.id}) adatából hiányzik: ${[!repo && 'repo (owner/name)', !pr && 'pr', !sha && 'merge_sha (40 jegy)'].filter(Boolean).join(', ')}`,
    }
  return { need: 'verify', claim: { repo, pr, merge_sha: sha } }
}

/** The events whose ref ties a review to its PR. */
export const REVIEW_REF_KINDS: ReadonlySet<string> = new Set(['review_requested', 'verdict'])
/** Profiles whose review may be of a file, not a PR. */
const FILE_REF_PROFILES: ReadonlySet<string> = new Set(['docs', 'ops'])
const REF_PR = /(?<![\w./-])((?!\S*\.\.)[\w.-]+\/[\w.-]+)#(\d+)(?!\w)/

/** The repo an event names: owner/repo#N in its ref, or data.repo. Null when it names none. */
export function eventRepo(ref: string | null, data: Record<string, unknown> | null): string | null {
  const m = REF_PR.exec(ref ?? '')
  if (m) return m[1]!
  const d = data ?? {}
  return typeof d.repo === 'string' && REPO.test(d.repo) ? d.repo : null
}

/** The events that name a repo, and are checked against the task's project (Projektek V1). */
export const REPO_KINDS: ReadonlySet<string> = new Set(['review_requested', 'verdict', 'merged', 'deployed'])

/**
 * A task's project changed: the one way it may (Projektek V1, Balázs: "ne változhasson meg
 * észrevétlenül"). The field and its event in one transaction. `to` must already be a
 * registry id; the caller checks who may do it.
 */
export function setTaskProject(
  db: Database.Database, taskId: string, to: string, actor: string, reason: string | null, now: number,
): { changed: boolean; from: string | null } {
  return db.transaction(() => {
    const row = db.prepare('SELECT project FROM tasks WHERE id = ?').get(taskId) as { project: string } | undefined
    if (!row) throw new Error(`no task ${taskId}`)
    if (row.project === to) return { changed: false, from: row.project }
    db.prepare('UPDATE tasks SET project = ?, updated_at = ? WHERE id = ?').run(to, now, taskId)
    addTaskEvent(db, {
      task_id: taskId, kind: 'project_changed', actor, at: now,
      ref: `project ${row.project} -> ${to}`, data: { from: row.project, to, reason },
    }, now)
    return { changed: true, from: row.project }
  })()
}

export type ProfileChange =
  | { changed: boolean; from: string | null }
  /** Leaving a code profile, after the task named a PR or a repo: the event that did. */
  | { refused: string }

/**
 * A task's verification profile changed (task-core-doc-would-reject). The profile is
 * chosen when the task is created, before its end product is known, and two measured
 * tasks ended as a document under a profile that asks for a PR: murena's caparium-2
 * (no profile, msg 31737) and nautilus's p01-kikenyszerit-keszseg (code_fleet, msg
 * 39265). The field and a profile_changed event in one transaction; `to` must be a
 * profile, the caller checks who may do it. LEAVING a code profile (or none, which the
 * done guard holds to the code rule) for another is refused once the task has named a repo (a review, a verdict, a merge or a deploy): then it has
 * code, and its done keeps asking for the merge. Events already stored are not touched.
 */
export function setTaskProfile(
  db: Database.Database, taskId: string, to: VerificationProfile, actor: string, reason: string, now: number,
): ProfileChange {
  return db.transaction((): ProfileChange => {
    const row = db.prepare('SELECT verification_profile FROM tasks WHERE id = ?').get(taskId) as
      | { verification_profile: string | null }
      | undefined
    if (!row) throw new Error(`no task ${taskId}`)
    const from = row.verification_profile
    if (from === to) return { changed: false, from }
    // a task without a profile is held to the code rule, as the done guard holds it (barracuda, #325)
    if ((!from || CODE_PROFILES.has(from)) && !CODE_PROFILES.has(to)) {
      const code = loadTaskEvents(db, taskId).find((e) => REPO_KINDS.has(e.kind) && eventRepo(e.ref, e.data))
      if (code)
        return { refused: `a feladat ${from ?? 'profil nélküli'}${from ? ' profilú' : ''}, és a ${code.id}. esemény (${code.kind}) már repót nevez meg (${eventRepo(code.ref, code.data)}): kódos feladat PR-követelménye nem lazul` }
    }
    db.prepare('UPDATE tasks SET verification_profile = ?, updated_at = ? WHERE id = ?').run(to, now, taskId)
    addTaskEvent(db, {
      task_id: taskId, kind: 'profile_changed', actor, at: now,
      ref: `profile ${from ?? '-'} -> ${to}`, data: { from, to, reason },
    }, now)
    return { changed: true, from }
  })()
}
const REF_PATH = /(?<![\w./-])[\w.-]+(?:\/[\w.-]+)+(?![\w#])/

/**
 * A review_requested or verdict must say WHICH PR it is about, as owner/repo#N
 * in the ref or as data.repo + data.pr: a bare `#76` exists in two repos, and
 * thirteen tasks' merges could not be tied to them (handoff 40). A docs or ops
 * task may name the reviewed file instead. A task without a profile is held
 * to the code rule, as the done guard holds it. Null when the event passes.
 */
export function reviewRefGuard(
  kind: string,
  ref: string | null,
  data: Record<string, unknown> | null,
  profile: string | null | undefined,
): string | null {
  if (!REVIEW_REF_KINDS.has(kind)) return null
  const pr = REF_PR.exec(ref ?? '')
  if (pr && Number(pr[2]) > 0) return null
  const d = data ?? {}
  const dataPr = typeof d.pr === 'number' ? d.pr : typeof d.pr === 'string' && /^\d+$/.test(d.pr) ? Number(d.pr) : 0
  if (typeof d.repo === 'string' && REPO.test(d.repo) && Number.isInteger(dataPr) && dataPr > 0) return null
  const files = !!profile && FILE_REF_PROFILES.has(profile)
  if (files && REF_PATH.test(ref ?? '')) return null
  return (
    `a ${kind} ref mezőjéből hiányzik a repo#PR (pl. "KratoBal/acroveliq#76 fej <sha>"), és a data sem nevezi meg (repo + pr)` +
    (files ? `; ${profile} profilnál a vizsgált fájl útja is jó (pl. "exchange/terv.md")` : '')
  )
}

/**
 * GitHub, as the guard asks it. Each answer is `undefined` when it could not
 * be measured: that is its own outcome, never agreement.
 */
export interface MergeProbe {
  pullRequest(repo: string, pr: number): Promise<{ merged: boolean; mergeCommitSha: string | null } | null | undefined>
  /** Whether the commit is on the main branch (`compare main...sha`: identical or behind). */
  onMain(repo: string, sha: string): Promise<boolean | null | undefined>
}

export type MergeVerdict = { ok: true } | { ok: false; measurable: boolean; reason: string }

/**
 * The claim re-measured, two ways (barracuda, round 2): the PR is merged AND
 * its merge commit is this sha (so a real sha of ANOTHER PR does not pass),
 * and the sha is on main (because `merged: true` alone can lie, which
 * pr-beolvaszt.sh measures too).
 */
export async function verifyMerge(claim: MergeClaim, probe: MergeProbe): Promise<MergeVerdict> {
  const pr = await probe.pullRequest(claim.repo, claim.pr)
  if (pr === undefined) return { ok: false, measurable: false, reason: `a ${claim.repo} #${claim.pr} állapota nem mérhető most` }
  if (pr === null) return { ok: false, measurable: true, reason: `a ${claim.repo} #${claim.pr} PR nem létezik` }
  if (!pr.merged) return { ok: false, measurable: true, reason: `a ${claim.repo} #${claim.pr} nincs beolvasztva` }
  if ((pr.mergeCommitSha ?? '').toLowerCase() !== claim.merge_sha)
    return {
      ok: false,
      measurable: true,
      reason: `a #${claim.pr} beolvasztó commitja ${(pr.mergeCommitSha ?? '-').slice(0, 8)}, az eseményé ${claim.merge_sha.slice(0, 8)}: nem ennek a PR-nek a beolvasztása`,
    }
  const onMain = await probe.onMain(claim.repo, claim.merge_sha)
  if (onMain === undefined) return { ok: false, measurable: false, reason: `a ${claim.merge_sha.slice(0, 8)} fő ági tagsága nem mérhető most` }
  if (!onMain) return { ok: false, measurable: true, reason: `a ${claim.merge_sha.slice(0, 8)} nincs a ${claim.repo} fő ágán` }
  return { ok: true }
}

/** The real probe: GitHub's REST API with the fleet's token, as task-handoff.ts's githubProbe
 *  (a fixed token or a source asked per repository). */
export function githubMergeProbe(token: string | null | TokenSource, fetchImpl: typeof fetch = fetch): MergeProbe {
  const call = async (repo: string, rest: string): Promise<any | null | undefined> => {
    const tok = typeof token === 'function' ? await token(repo) : token
    if (!tok) return undefined
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${repo}${rest}`, {
        headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(10_000),
      })
      if (response.status === 404) return null
      if (!response.ok) return undefined
      return await response.json()
    } catch {
      return undefined
    }
  }
  return {
    async pullRequest(repo, pr) {
      const body = await call(repo, `/pulls/${pr}`)
      return body === undefined || body === null
        ? body
        : { merged: body.merged === true, mergeCommitSha: typeof body.merge_commit_sha === 'string' ? body.merge_commit_sha : null }
    },
    async onMain(repo, sha) {
      const body = await call(repo, `/compare/main...${sha}`)
      if (body === undefined) return undefined
      // a sha GitHub does not know is not on main
      if (body === null) return false
      return body.status === 'identical' || body.status === 'behind'
    },
  }
}

const BUSY_KINDS: ReadonlySet<string> = new Set(['assigned', 'started', 'fix_started'])

/*
  THE KINDS THAT ARE NOT A STATE OF THE TASK. A decision on a decision row, and the
  channel session's coord_open/coord_close marks, can land on a task someone is working
  on; they say something ABOUT the task, not where its work stands. Read as the "last
  event" they freed the working agent: measured 2026-10-14 on the built functions,
  `started` then `decision` gave busy=false, so the hand-out's busy check would have put
  a second task next to the running one, and the AcrovelIQ list moved the task to "no
  event" (survey feladatkezeles-v1, section 3; task task-busy-decision). The last event
  is therefore the latest STATE event; a task with no state event at all (a coordination
  unit, only coord marks) keeps its latest event, so what it shows does not change.
*/
export const NON_STATE_KINDS: readonly TaskEventKind[] = ['decision', 'coord_open', 'coord_close', 'owner_action', 'project_changed', 'profile_changed']
/** Every other kind, named: a new kind must be put in one of the two lists (a test holds it; barracuda, #110 and #113). */
export const STATE_KINDS: readonly TaskEventKind[] = [
  'assigned', 'started', 'review_requested', 'verdict', 'fix_started', 'done', 'merged',
  'blocked', 'cancelled', 'failed', 'partial', 'paused', 'resumed', 'deployed',
]
export const NON_STATE_SQL = NON_STATE_KINDS.map((k) => `'${k}'`).join(', ')
/** The task's last event as the busy check and the list read it (see NON_STATE_KINDS). */
const LAST_STATE_EVENT = (alias: string) =>
  `SELECT id FROM task_events ${alias} WHERE ${alias}.task_id = t.id
   ORDER BY (${alias}.kind IN (${NON_STATE_SQL})), ${alias}.at DESC, ${alias}.id DESC LIMIT 1`

/*
  WHETHER A TASK IS PAUSED (Feladatkezelés V1). Not its last state event: a review can be
  recorded during a pause (a running review may finish, barracuda msg 30316), and as the
  last state event it would end the pause silently. A task is paused while the latest of
  its pause, resume and end events is the pause. A paused task keeps nobody busy.
*/
export const PAUSE_ENDERS: readonly TaskEventKind[] = ['resumed', 'done', 'merged', 'deployed', 'cancelled', 'failed', 'partial']
const PAUSED_SQL = (alias: string) =>
  `(SELECT ${alias}.kind FROM task_events ${alias} WHERE ${alias}.task_id = t.id
     AND ${alias}.kind IN ('paused', ${PAUSE_ENDERS.map((k) => `'${k}'`).join(', ')})
   ORDER BY ${alias}.at DESC, ${alias}.id DESC LIMIT 1) = 'paused'`

export function isTaskPaused(db: Database.Database, taskId: string): boolean {
  const row = db.prepare(`SELECT ${PAUSED_SQL('p')} AS paused FROM tasks t WHERE t.id = ?`).get(taskId) as
    | { paused: number | null }
    | undefined
  return row?.paused === 1
}

const isBusy = (r: { last_kind: string | null; paused: boolean }) =>
  !r.paused && r.last_kind !== null && BUSY_KINDS.has(r.last_kind)

export interface AssigneeTask {
  id: string
  title: string | null
  /** B45: who wrote the task's text (task-provenance.ts). */
  text_written_by?: string | null
  text_written_verified?: number | null
  last_kind: string | null
  last_at: number | null
  paused: boolean
  busy: boolean
}

/**
 * An agent's tasks, and which of them keep it busy: those whose LAST STATE event
 * (NON_STATE_KINDS left out) is `assigned`, `started` or `fix_started`. After
 * `review_requested` the agent is free for the next task.
 */
export function assigneeTasks(db: Database.Database, agent: string): AssigneeTask[] {
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.text_written_by, t.text_written_verified, e.kind AS last_kind, e.at AS last_at, coalesce(${PAUSED_SQL('p')}, 0) AS paused
       FROM tasks t
       LEFT JOIN task_events e ON e.id = (${LAST_STATE_EVENT('x')})
       WHERE t.assignee = ? ORDER BY t.created_at, t.id`,
    )
    .all(agent) as (Omit<AssigneeTask, 'busy' | 'paused'> & { paused: number })[]
  return rows.map((r) => {
    const row = { ...r, paused: r.paused === 1 }
    return { ...row, busy: isBusy(row) }
  })
}

export const busyTasks = (db: Database.Database, agent: string): AssigneeTask[] =>
  assigneeTasks(db, agent).filter((t) => t.busy)

export interface ListedTask extends AssigneeTask {
  project: string
  goal: string | null
  assignee: string | null
  reviewer: string | null
  verification_profile: string | null
  kanban_card_id: string | null
  priority: string | null
  created_at: number
  updated_at: number | null
  last_actor: string | null
  last_ref: string | null
  /** B45: whether the credential named the last event's actor (task-provenance.ts); null before the column. */
  last_actor_verified?: number | null
  events: number
}

/**
 * Every task, with its last STATE event (NON_STATE_KINDS left out): the read-only
 * list of the AcrovelIQ page (acroveliq-vp-v1). Newest activity first, by ANY event,
 * so a decision still brings its task up; a task with no event yet sorts by its
 * creation. `busy` means the same as in assigneeTasks.
 */
export function allTasks(db: Database.Database): ListedTask[] {
  const rows = db
    .prepare(
      `SELECT t.id, t.project, t.title, t.goal, t.assignee, t.reviewer, t.verification_profile, t.kanban_card_id,
              t.priority, t.created_at, t.updated_at, t.text_written_by, t.text_written_verified,
              e.kind AS last_kind, e.at AS last_at, e.actor AS last_actor, e.ref AS last_ref, e.actor_verified AS last_actor_verified,
              coalesce(${PAUSED_SQL('p')}, 0) AS paused,
              (SELECT count(*) FROM task_events c WHERE c.task_id = t.id) AS events
       FROM tasks t
       LEFT JOIN task_events e ON e.id = (${LAST_STATE_EVENT('x')})
       ORDER BY coalesce((SELECT max(a.at) FROM task_events a WHERE a.task_id = t.id), t.created_at) DESC, t.id`,
    )
    .all() as (Omit<ListedTask, 'busy' | 'paused'> & { paused: number })[]
  return rows.map((r) => {
    const row = { ...r, paused: r.paused === 1 }
    return { ...row, busy: isBusy(row) }
  })
}

export type TimelineItem =
  | { at: number; source: 'event'; id: number; kind: string; actor: string; ref: string | null; data: Record<string, unknown> | null; actor_verified: number | null }
  | { at: number; source: 'handoff'; id: number; agent: string; status: string; next_step: string | null }
  | { at: number; source: 'session'; agent: string; session_id: string }
  | { at: number; source: 'message'; id: number; from: string; to: string; status: string }

const SOURCE_ORDER = { session: 0, event: 1, handoff: 2, message: 3 } as const

/** agent_messages has task_id since TC-Lite L3; an older database has no such column. */
const messagesHaveTaskId = (db: Database.Database) =>
  tableExists(db, 'agent_messages') &&
  (db.prepare('PRAGMA table_info(agent_messages)').all() as { name: string }[]).some((c) => c.name === 'task_id')

const tableExists = (db: Database.Database, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))

/**
 * Everything recorded about a task, in time order: its events, its handoff
 * records, its registered sessions and the messages linked to it (TC-Lite L3:
 * ids, sender, recipient and state; the text stays in the message itself).
 * Same second: a session first (it is registered before its work), then the
 * event, then the handoff written after, then a message about it.
 */
export function taskTimeline(db: Database.Database, taskId: string): TimelineItem[] {
  const items: TimelineItem[] = loadTaskEvents(db, taskId).map((e) => ({
    at: e.at, source: 'event' as const, id: e.id, kind: e.kind, actor: e.actor, ref: e.ref, data: e.data, actor_verified: e.actor_verified,
  }))
  if (tableExists(db, 'task_handoffs'))
    for (const h of db
      .prepare('SELECT id, agent, status, record, created_at FROM task_handoffs WHERE task_id = ?')
      .all(taskId) as { id: number; agent: string; status: string; record: string; created_at: number }[]) {
      let nextStep: string | null = null
      try {
        const step: unknown = JSON.parse(h.record)?.next_step
        nextStep = typeof step === 'string' ? step : null
      } catch {
        nextStep = null
      }
      items.push({ at: h.created_at, source: 'handoff', id: h.id, agent: h.agent, status: h.status, next_step: nextStep })
    }
  for (const s of db
    .prepare('SELECT agent, session_id, created_at FROM task_sessions WHERE task_id = ?')
    .all(taskId) as { agent: string; session_id: string; created_at: number }[])
    items.push({ at: s.created_at, source: 'session', agent: s.agent, session_id: s.session_id })
  if (messagesHaveTaskId(db))
    for (const m of db
      .prepare('SELECT id, from_agent, to_agent, status, created_at FROM agent_messages WHERE task_id = ?')
      .all(taskId) as { id: number; from_agent: string; to_agent: string; status: string; created_at: number }[])
      items.push({ at: m.created_at, source: 'message', id: m.id, from: m.from_agent, to: m.to_agent, status: m.status })
  return items.sort(
    (a, b) =>
      a.at - b.at ||
      SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] ||
      ('id' in a && 'id' in b ? a.id - b.id : 0),
  )
}
