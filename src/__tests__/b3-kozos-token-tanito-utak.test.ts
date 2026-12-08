// Security Baseline B3, task b3-kozos-token-kivezetes: the code paths that TAUGHT or USED the shared store/.dashboard-token
// now use the caller's own token (fleet-api.sh, the resolver scripts/lib/dashboard-token.sh or dashboard_token.py, or the
// main agent's store/tokens/<MAIN_AGENT_ID>.token in its scheduled-task templates). The access log showed 0 legacy calls for 11-30..12-05
// (acrobot 67323), so these were the remaining teachers, and the shared token cannot be retired while they hand it out.
// WHAT TURNS THIS RED: a shipped scheduled task, the main agent's CLAUDE.md template or the kanban dispatch message telling an
// agent to `cat` the shared token again; doctor.sh, fleet-safe-start.sh or the support-mail helper opening it directly again.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { kanbanMoveInstructions } from '../web/routes/kanban.js'

const ROOT = process.cwd()
const SHARED = /store\/\.dashboard-token/

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...filesUnder(p))
    else out.push(p)
  }
  return out
}

describe('no code path teaches the shared dashboard token (B3)', () => {
  it('the shipped scheduled tasks and the main agent CLAUDE.md template name no shared token file', () => {
    const files = [
      ...filesUnder(join(ROOT, 'scheduled-tasks')),
      ...filesUnder(join(ROOT, 'seed-scheduled-tasks')),
      join(ROOT, 'templates', 'CLAUDE.md.template'),
    ]
    const hits = files.filter((f) => SHARED.test(readFileSync(f, 'utf-8'))).map((f) => f.slice(ROOT.length + 1))
    expect(hits).toEqual([])
  })

  it('the three templates that called the dashboard now read the main agent\'s own token', () => {
    for (const f of ['scheduled-tasks/dream-engine/SKILL.md', 'scheduled-tasks/memoria-heartbeat/SKILL.md', 'seed-scheduled-tasks/kanban-audit/SKILL.md']) {
      expect(readFileSync(join(ROOT, f), 'utf-8'), f).toContain('{{INSTALL_DIR}}/store/tokens/{{MAIN_AGENT_ID}}.token')
    }
  })

  it('the kanban dispatch message names no token file at all', () => {
    expect(kanbanMoveInstructions('k1', 'cody')).not.toMatch(SHARED)
  })

  // the support-mail helper no longer calls the vault's HTTP API at all (it resolves its password through scripts/vault-env-wrapper.sh,
  // task vault-callers-binding), so it opens no token of any kind: vault-callers-binding.test.ts holds that. Here it only stays off the shared file.
  it('doctor.sh and fleet-safe-start.sh go through the resolver, not the shared file; the support-mail helper opens no shared token', () => {
    const helper = readFileSync(join(ROOT, 'scripts/support-mail/lib.py'), 'utf-8').split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l)).join('\n')
    expect(helper).not.toMatch(SHARED)
    expect(helper).not.toMatch(/["'/]\.dashboard-token["']/)
    for (const [f, resolver] of [
      ['scripts/doctor.sh', 'dashboard_token_file'],
      ['scripts/fleet-safe-start.sh', 'dashboard_token_file'],
    ] as const) {
      const src = readFileSync(join(ROOT, f), 'utf-8')
      const code = src.split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l)).join('\n')
      expect(code, f).not.toMatch(SHARED)
      expect(code, f).not.toMatch(/["'/]\.dashboard-token["']/)
      expect(code, f).toContain(resolver)
    }
  })
})
