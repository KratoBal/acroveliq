import { describe, expect, it } from 'vitest'
import { kanbanMoveInstructions } from '../web/routes/kanban.js'

// A card dispatched to an agent used to just say "drag it to done" -- but a
// headless agent cannot drag, and the run left no record on the card. The
// instructions now give the agent the exact fleet-api.sh command to post a result summary and
// to mark the card done, so the dispatched task's RESULT lands on its own card
// (visible in the dashboard UI) -- the lightweight alternative to per-session
// cards.
describe('kanbanMoveInstructions', () => {
  it('gives the agent the command to post a result comment AND to mark done', () => {
    const out = kanbanMoveInstructions('abc123', 'cody')
    // Step 1: a human-readable result comment lands on the card, the text from a file (it never crosses the shell).
    expect(out).toMatch(/fleet-api\.sh kanban-comment abc123 cody - < eredmeny\.txt/)
    // Step 2: mark the card done.
    expect(out).toMatch(/fleet-api\.sh kanban-move abc123 done cody/)
    // It must NOT rely on the agent "dragging" the card (a headless agent can't).
    expect(out).not.toContain('húzd "done"-ra')
  })

  // Without an actor the board cannot tell a self-pickup from an assignment, so
  // every move curl the agent is handed names the agent as the mover -- including
  // the in_progress self-pickup, which is the one the dispatcher used to echo back.
  it('names the agent as the actor on every move it is told to make', () => {
    const out = kanbanMoveInstructions('abc123', 'cody')
    expect(out).toMatch(/kanban-move abc123 done cody/)
    expect(out).toMatch(/kanban-move abc123 in_progress cody/)
    expect(out).toMatch(/kanban-move abc123 waiting cody/)
  })

  // Security Baseline B3 (task b3-kozos-token-kivezetes): the message used to hand every agent a curl reading the SHARED
  // store/.dashboard-token, which six agents can read; every call it made was "legacy" in the access log, and the shared
  // token could not be retired without breaking dispatched cards. The helper presents the caller's own token.
  it('teaches no token at all: no shared token file, no curl, no Authorization header', () => {
    const out = kanbanMoveInstructions('abc123', 'cody')
    expect(out).not.toContain('.dashboard-token')
    expect(out).not.toContain('curl')
    expect(out).not.toContain('Authorization')
    expect(out).toMatch(/fleet-api\.sh kanban-assign abc123 /)
  })
})
