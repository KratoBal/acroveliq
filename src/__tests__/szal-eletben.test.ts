// Runs scripts/__tests__/szal-eletben.test.py (card 9461088d, task t-20261211-szal-eletben): test.yml does not call it, and
// agents cannot push workflow files. The tool keeps the Discord threads alive once the bot has Manage Threads.
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { join } from 'node:path'

describe('the Discord thread keeper (scripts/__tests__/szal-eletben.test.py)', () => {
  it('passes', async () => {
    const r = await new Promise<{ code: number; out: string }>((resolve) =>
      execFile('python3', ['-B', join(process.cwd(), 'scripts', '__tests__', 'szal-eletben.test.py')], { timeout: 60_000 }, (err, stdout, stderr) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })))
    expect(r.code, r.out.slice(-800)).toBe(0)
    expect(r.out).toContain('szal-eletben: minden allitas zold')
  }, 60_000)
})
