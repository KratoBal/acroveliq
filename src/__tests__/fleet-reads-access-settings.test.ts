// fleet-reads/access-beallitasok with a typo in the settings (task access-settings-problem-visible; barracuda 68772, acrobot 68776).
// WHAT TURNS THIS RED: a typo in ACCESS_ENFORCE_GROUPS or ACCESS_MODE staying out of the answer (it is the strictest position, and until now only the
// dashboard's log said so); a typo shown as "no groups"; the answer leaving out that EVERY group is enforced; a correct setting showing a problem.
import { describe, it, expect, vi } from 'vitest'

const settings = vi.hoisted(() => ({ mode: undefined as string | undefined, groups: undefined as string | undefined }))
vi.mock('../config.js', async () => {
  const actual = await vi.importActual<typeof import('../config.js')>('../config.js')
  return {
    ...actual,
    MAIN_AGENT_ID: 'acrobot',
    get ACCESS_MODE_SETTING() { return settings.mode },
    get ACCESS_ENFORCE_GROUPS_SETTING() { return settings.groups },
  }
})
vi.mock('../logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

import { tryHandleFleetReads } from '../web/routes/fleet-reads.js'
import type { RouteContext } from '../web/routes/types.js'

async function ask() {
  let status = 200
  let raw = ''
  const url = new URL('http://localhost:3420/api/fleet-reads/access-beallitasok')
  const ctx = {
    req: {} as any,
    res: { writeHead: (s: number) => { status = s }, end: (b?: string) => { raw = b || '' } } as any,
    path: url.pathname, method: 'GET', url, auth: { kind: 'session', user: 'balazs' },
  } as RouteContext
  await tryHandleFleetReads(ctx)
  return { status, body: JSON.parse(raw) as { sorok: Array<Record<string, unknown>> } }
}

describe('fleet-reads access-beallitasok: a typo is in the answer', () => {
  it('ACCESS-BEALLITASOK-TYPO: a typo in the groups gives its sentence and every group enforced; in the mode, its sentence; a correct setting none', async () => {
    settings.mode = undefined
    settings.groups = 'vault-secrets'
    const groups = (await ask()).body.sorok[0]!
    settings.groups = undefined
    settings.mode = 'kikenyszerit2'
    const mode = (await ask()).body.sorok[0]!
    settings.mode = 'legacy-szukitett'
    settings.groups = 'vault-secret, administration'
    const right = (await ask()).body.sorok[0]!
    expect(
      [
        [groups.enforce_every_group, groups.enforce_groups, (groups.problems as string[]).length, (groups.problems as string[])[0]?.includes('"vault-secrets"')],
        [mode.access_mode, (mode.problems as string[]).length, (mode.problems as string[])[0]?.includes('ACCESS_MODE')],
        [right.access_mode, right.enforce_groups, right.enforce_every_group, right.problems],
      ],
      'ACCESS-BEALLITASOK-TYPO',
    ).toEqual([
      [true, [], 1, true],
      ['kikenyszerit', 1, true], // the effective position of a typo is the strictest
      ['legacy-szukitett', ['vault-secret', 'administration'], false, []],
    ])
  })
})
