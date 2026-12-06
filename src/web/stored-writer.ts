// The WRITER the server records next to a stored text (Security Baseline B45): from the credential, not from the
// request body. Shared by every route that stores text another session will read back (memories, comments).
//
//   the owner's dashboard session      `session`, verified
//   an agent's own token               the agent's name, verified (a different body value is ignored and logged)
//   the shared token, logging position the body's claim, unverified
//   the shared token, enforcing        `legacy-ismeretlen`, unverified (actor-claims.ts)

import { claimActor } from './actor-claims.js'
import { SESSION_WRITER } from '../stored-text-trust.js'
import type { MemoryWriter } from '../db.js'
import type { RouteContext } from './routes/types.js'

export type StoredWriter = MemoryWriter

/** `claimed` is the one name a body gives (a memory's `agent_id`, a comment's `author`). */
export function writerOf(ctx: Pick<RouteContext, 'auth' | 'accessMode'>, claimed: unknown, field = 'stored.written_by'): StoredWriter {
  if (ctx.auth?.kind === 'session') return { by: SESSION_WRITER, verified: true }
  const claim = claimActor(ctx.auth, ctx.accessMode ?? 'naplo', claimed, field)
  return { by: claim.value, verified: claim.verified }
}
