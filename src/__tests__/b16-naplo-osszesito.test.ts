// Runs scripts/__tests__/b16-naplo-osszesito.test.py (B16, task b16-privat-halo-tuzfal): test.yml does not call it, and
// agents cannot push workflow files. The summarizer turns the 24-hour LOG-only read-out into one verdict per host.
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { join } from 'node:path'

describe('the B16 log summarizer (scripts/__tests__/b16-naplo-osszesito.test.py)', () => {
  it('passes', async () => {
    const r = await new Promise<{ code: number; out: string }>((resolve) =>
      execFile('python3', ['-B', join(process.cwd(), 'scripts', '__tests__', 'b16-naplo-osszesito.test.py')], { timeout: 60_000 }, (err, stdout, stderr) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })))
    expect(r.code, r.out.slice(-800)).toBe(0)
    expect(r.out).toContain('0 failed')
  }, 60_000)
})
