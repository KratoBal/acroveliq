// Every test file gets its own launch-settings store (src/web/agent-launch-settings.ts): the launch path seeds an
// agent's entry on its first read, and without this a test run wrote the install's real
// store/agent-launch-settings.json, and one test's entry leaked into the next test's agent of the same name.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'

const folder = mkdtempSync(join(tmpdir(), 'vitest-agent-launch-'))
process.env.AGENT_LAUNCH_SETTINGS = join(folder, 'agent-launch-settings.json')
// one folder per test file: 58 thousand of these stood in the shared /tmp on 2026-12-31
afterAll(() => rmSync(folder, { recursive: true, force: true }))
