// scripts/hooks/heavy-run-gate.py, the heavy-run gate (task flotta-memoria-or; wired by agent-scaffold.ts, see
// hook-command-quoting.test.ts). WHAT TURNS THIS RED: a tsc, a full vitest or jest, a turbo or pnpm/npm test/build/typecheck outside futtat let
// through, also behind `cd &&`, `env`, `bash -c`, `npx`, `corepack`, `pnpm --filter`, or `node .../tsc`; a run inside
// futtat, a vitest or jest that names a file, a `node --test` of one spec, `tsc --version` or an ordinary command denied; a deny without
// the futtat form in its reason; anything but exit 0.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const SCRIPT = join(process.cwd(), 'scripts', 'hooks', 'heavy-run-gate.py')

function decide(command: string) {
  const r = spawnSync('python3', [SCRIPT], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf-8', env: { ...process.env, NEHEZ_OR_DIR: '/nincs-ilyen' } })
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : null
  return { code: r.status, deny: out?.hookSpecificOutput?.permissionDecision === 'deny', reason: String(out?.hookSpecificOutput?.permissionDecisionReason ?? '') }
}

const DENIED = [
  'npx tsc -p tsconfig.json --noEmit',
  'cd apps/api && NODE_OPTIONS=--max-old-space-size=3072 npx tsc -p tsconfig.test.json',
  'node --max-old-space-size=3072 node_modules/.bin/tsc -p .',
  "bash -c 'npx tsc -p .'",
  'pnpm --filter @acropora/api test',
  'corepack pnpm typecheck',
  'npm run build',
  'npm test',
  'pnpm test:integration',
  'npx turbo run test --filter=@acropora/api',
  'turbo build',
  'npx vitest run',
  'echo ok && pnpm build',
  // jest (2026-12-25: the full backend suite outside futtat, and the box froze)
  'npx jest',
  'TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --silent',
  'pnpm exec jest --silent',
  'pnpm --filter @dtc/backend exec jest',
  'pnpm jest',
  'npm exec -- jest',
  'node --experimental-vm-modules node_modules/jest/bin/jest.js --maxWorkers 2',
  'node node_modules/.bin/jest',
  '( flock 9; npx jest --silent ) 9</tmp/x.lock',
  'flock /tmp/x.lock npx jest',
  'npx jest 2>&1 | tail -5',
  // a bare word is a name pattern, and an option's own value is not a filter
  'npx jest order',
  'npx jest --config apps/backend/jest.config.js',
  'npx vitest run --config vitest.config.ts',
  // where the output goes is not a filter (barracuda 81761)
  'npx jest --silent > /tmp/jest.log 2>&1',
  'npx jest --silent 2>/dev/null',
  'nohup npx jest > /tmp/x.log 2>&1 &',
  'npx jest < /dev/null',
  'npx jest >/tmp/a.spec.ts',
  'npx jest &> /tmp/x.log',
  'npx jest >> /tmp/x.log',
  '> /tmp/x.log npx jest',
  'pnpm --filter @dtc/backend exec jest > /tmp/x.log',
  'npx vitest run > /tmp/v.log 2>&1',
  'npx vitest run 2>/dev/null',
  'npx tsc -p . 2>/dev/null',
  // a folder, or a glob, is nearly the whole suite
  'npx jest ./',
  'npx jest src/',
  'npx vitest run apps/api',
  "npx jest 'src/**/*.spec.ts'",
  // a named file beside a folder or a bare word, or the files related to one, is not a run of one file (barracuda 81792)
  'npx jest src/a.spec.ts src/',
  'npx vitest run src/a.test.ts apps',
  'npx vitest related src/index.ts',
  'npx jest --findRelatedTests src/index.ts',
  'npx jest --globalSetup ./g.ts',
  'npx vitest run --exclude x.test.ts',
  '\n\n  2>/dev/null npx jest',
  'npx jest --setupFiles ./a.js --silent',
  // a redirection before the command, joined to its target
  '2>/dev/null npx jest',
  'cd apps && >/tmp/x.log 2>/dev/null npx tsc -p .',
  // pnpm's -w is a switch, npm's takes a name
  'pnpm -w test',
  'pnpm -w jest',
  'npm -w api test',
  "flock /tmp/x.lock -c 'npx jest'",
  'node --import tsx node_modules/vitest/vitest.mjs run',
  'npm t',
  'npx jest@29',
  'yarn workspace api test',
]
const ALLOWED = [
  'tsc --version',
  'npx vitest run src/__tests__/tetlen-or.test.ts',
  'bash /home/marveen/marveen/scripts/futtat.sh run --projekt acropora --feladat x --fajta test -- env PATH=/x npx turbo run test',
  'node --test test-dist/game/x.spec.js',
  'git status',
  'pnpm install',
  'npx prettier --check src',
  'npx jest src/workflows/utils/__tests__/order-refunds.unit.spec.ts',
  'TEST_TYPE=unit npx jest --silent order-refunds.unit.spec.ts',
  'npx jest --config apps/backend/jest.config.js src/a.spec.ts',
  'pnpm --filter @dtc/backend exec jest src/a.unit.spec.ts',
  'npx jest --listTests',
  'npx jest --version',
  'bash /home/marveen/marveen/scripts/futtat.sh run --projekt acropora --feladat x --fajta test -- npx jest --silent',
  'pnpm --filter x exec prettier --check src',
  'flock 9',
  '2>/dev/null npx jest src/a.spec.ts',
  '2>/dev/null git status',
  'npx jest src/a.spec.ts src/b.spec.ts',
  'npx vitest run src/a.test.ts --testTimeout 5000 --pool forks',
  'npx vitest src/a.test.ts',
  'npx jest src/a.spec.ts > /tmp/x.log 2>&1',
  'npx vitest run src/__tests__/tetlen-or.test.ts 2>/dev/null',
  'npx jest --testPathPattern=src/a.spec.ts',
  'tsc --version 2>&1',
  'npx tsc --version 2>/dev/null',
  "flock /tmp/x.lock -c 'git status'",
  'npx jest --listTests > /tmp/lista.txt',
  "echo 'unterminated",
]

describe('heavy-run-gate', () => {
  it('HEAVY-RUN-GATE: heavy runs outside futtat are denied with the futtat form; the rest passes; always exit 0', () => {
    const denied = DENIED.map(decide)
    const allowed = ALLOWED.map(decide)
    expect(
      {
        missed: DENIED.filter((_, i) => !denied[i]!.deny),
        blocked: ALLOWED.filter((_, i) => allowed[i]!.deny),
        codes: [...denied, ...allowed].every((d) => d.code === 0),
        form: denied.every((d) => d.reason.includes('futtat.sh run --projekt')),
      },
      'HEAVY-RUN-GATE',
    ).toEqual({ missed: [], blocked: [], codes: true, form: true })
  })

  it('HEAVY-RUN-GATE-LONG: a long command with many empty lines is read in one go, not slower and slower', () => {
    const from = Date.now()
    expect(decide(`${'\n'.repeat(20_000)}npx jest`).deny, 'HEAVY-RUN-GATE-LONG').toBe(true)
    expect(Date.now() - from, 'HEAVY-RUN-GATE-LONG-TIME').toBeLessThan(4000)
  })
})
