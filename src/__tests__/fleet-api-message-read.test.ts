import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'

// fleet-api.sh message-read prints the whole stored text. Measured 2026-12-22 (nautilus 78129): an
// apostrophe in a comment ended the single-quoted python program, so the command printed the header
// line only, with exit 0. What turns this red: any quote that cuts the program short again.

const root = mkdtempSync(join(tmpdir(), 'fleet-api-message-read-'))
const script = join(root, 'scripts', 'fleet-api.sh')
let server: Server
let port = 0
let answer: unknown = {}

beforeAll(async () => {
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'store'), { recursive: true })
  copyFileSync(join(process.cwd(), 'scripts', 'fleet-api.sh'), script)
  writeFileSync(join(root, 'store', '.dashboard-token'), 'test-token')
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(answer))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true })
})

function run(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'bash',
      [script, ...args],
      // UTC0, the POSIX form: no zone file is read. 'UTC' names a file, and in the fleet
      // container /usr/share/zoneinfo/Etc/UTC is a bind mount of Europe/Budapest (measured
      // 2026-10-13: same sha256, mountinfo), so 'UTC' printed +0200 there.
      { env: { ...process.env, MARVEEN_WEB_PORT: String(port), TZ: 'UTC0' } },
      (_error, stdout) => resolve(stdout),
    )
  })
}

describe('fleet-api.sh message-read', () => {
  it('prints the content, the trust line and the closing receipt', async () => {
    answer = {
      id: 7,
      from_agent: 'a',
      to_agent: 'b',
      status: 'done',
      created_at: 1791849600,
      trust: 'framed',
      content: 'first line\nlast line of the message',
      result: 'the receipt',
      result_by: 'b',
      result_verified: 1,
    }
    const out = await run(['message-read', '7'])
    expect(out).toContain('7 | a -> b | done')
    expect(out).toContain('BIZALOM: framed')
    expect(out).toContain('last line of the message')
    expect(out).toContain('the receipt')
  })
})
