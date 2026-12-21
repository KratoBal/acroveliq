import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordStuckInputDiag, stuckInputDiagLine } from '../web/delivery-diag.js'
import { stuckInputSpellEvents } from '../web/stuck-input-watcher.js'

// THE STUCK-INPUT WATCHER'S DECISIONS IN A READABLE FILE (card 5bae5fa7, acrobot 76915). On 2026-12-17 three messages
// sat in barracuda's box for ten minutes and the watcher's view could not be read (stdout of the container only).
// WHAT TURNS THIS RED: a spell change that writes no line (parked, a recovery attempt, the spell over); a tick with no
// change that writes one (a 15 s watcher would fill the file); the box's text or anything beyond the named fields in a
// line; a write that goes somewhere else than the file the env names.

const S = (sig: string | null, attempts: number) => ({ parkedSig: sig, firstSeenAt: sig ? 1 : null, lastRecoverAt: null, attempts })

describe('stuckInputSpellEvents (pure)', () => {
  it('a parked box first seen: parked', () => {
    expect(stuckInputSpellEvents(S(null, 0), S('box', 0))).toEqual([{ event: 'parked', attempts: 0 }])
  })
  it('each recovery attempt: recover, with its number', () => {
    expect(stuckInputSpellEvents(S('box', 0), S('box', 1))).toEqual([{ event: 'recover', attempts: 1 }])
    expect(stuckInputSpellEvents(S('box', 1), S('box', 2))).toEqual([{ event: 'recover', attempts: 2 }])
  })
  it('the first tick that already recovers: parked AND recover', () => {
    expect(stuckInputSpellEvents(S(null, 0), S('box', 1))).toEqual([{ event: 'parked', attempts: 1 }, { event: 'recover', attempts: 1 }])
  })
  it('the spell over: cleared, with the attempts it took', () => {
    expect(stuckInputSpellEvents(S('box', 2), S(null, 0))).toEqual([{ event: 'cleared', attempts: 2 }])
  })
  it('no change: no line (an empty box, or a parked box waiting between attempts)', () => {
    expect(stuckInputSpellEvents(S(null, 0), S(null, 0))).toEqual([])
    expect(stuckInputSpellEvents(S('box', 1), S('box', 1))).toEqual([])
  })
})

describe('the stuck-input diagnostic file', () => {
  let dir: string
  const before = process.env.STUCK_INPUT_DIAG_LOG
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stuck-diag-'))
    process.env.STUCK_INPUT_DIAG_LOG = join(dir, 'stuck-input.log')
  })
  afterEach(() => {
    if (before === undefined) delete process.env.STUCK_INPUT_DIAG_LOG
    else process.env.STUCK_INPUT_DIAG_LOG = before
    rmSync(dir, { recursive: true, force: true })
  })

  it('one JSON line per call, the named fields only, in the env-named file', () => {
    const now = new Date('2026-12-17T13:12:08.000Z')
    recordStuckInputDiag({ agent: 'barracuda', event: 'busy-deferred', attempts: 5, paneState: 'busy' }, now)
    recordStuckInputDiag({ agent: 'barracuda', event: 'cleared', attempts: 2 }, now)
    const lines = readFileSync(join(dir, 'stuck-input.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines).toEqual([
      { ts: '2026-12-17T13:12:08.000Z', agent: 'barracuda', event: 'busy-deferred', attempts: 5, paneState: 'busy' },
      { ts: '2026-12-17T13:12:08.000Z', agent: 'barracuda', event: 'cleared', attempts: 2 },
    ])
  })

  it('a field a caller adds beyond the named ones is not written', () => {
    const line = stuckInputDiagLine({ agent: 'a', event: 'parked', attempts: 0, text: 'a titkos uzenet' } as never, new Date(0))
    expect(line).not.toContain('titkos')
  })

  it('past the cap the file rotates to .1, one generation', () => {
    recordStuckInputDiag({ agent: 'a', event: 'parked', attempts: 0 }, new Date(0), 10)
    recordStuckInputDiag({ agent: 'a', event: 'cleared', attempts: 0 }, new Date(0), 10)
    expect(existsSync(join(dir, 'stuck-input.log.1'))).toBe(true)
    expect(readFileSync(join(dir, 'stuck-input.log'), 'utf8')).toContain('cleared')
  })
})
