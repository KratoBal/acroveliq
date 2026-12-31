// Every test file gets its own trusted-profile store (src/web/agent-profile-store.ts): the launch
// path seeds a record on its first read, and without this a test run wrote the install's real
// store/agent-profiles.json, and one test's record leaked into the next test's agent of the same name.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'

const folder = mkdtempSync(join(tmpdir(), 'vitest-agent-profiles-'))
process.env.AGENT_PROFILE_STORE = join(folder, 'agent-profiles.json')
// one folder per test file: 58 thousand of these stood in the shared /tmp on 2026-12-31
afterAll(() => rmSync(folder, { recursive: true, force: true }))
