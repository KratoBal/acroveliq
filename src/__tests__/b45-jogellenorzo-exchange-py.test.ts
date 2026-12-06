// The B45 write check covers the shared exchange/ tree (task b45-exchange-fajlok; measurement
// agents/nautilus/atadas/b45-exchange-meres-2026-12-06.md). The test itself is Python, next to the check
// (scripts/__tests__/b45-jogellenorzo-exchange.test.py); it runs in CI through vitest, because test.yml does
// not call it and agents cannot push workflow files.
import { describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { join } from 'node:path'

const SCRIPTS = join(process.cwd(), 'scripts')

describe('the B45 write check scans exchange/ (python test, run through vitest)', () => {
  it('scripts/__tests__/b45-jogellenorzo-exchange.test.py passes', async () => {
    const r = await new Promise<{ code: number; out: string }>((resolve) =>
      execFile('python3', ['-B', join(SCRIPTS, '__tests__', 'b45-jogellenorzo-exchange.test.py')], { timeout: 120_000 }, (err, stdout, stderr) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })),
    )
    expect(r.code, r.out.slice(-800)).toBe(0)
    expect(r.out).toContain('0 failed')
  }, 120_000)
})
