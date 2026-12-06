// The machine readers of the task timeline after #472 (task b45-gepi-olvaso-javitas). Since #472 the timeline gives a
// token reader a web-reading actor's event ref framed; review-ellenoriz.sh read it back through fleet-api.sh task-timeline
// and found 0, so no web-reading reviewer's verdict could reach GitHub (barracuda 67587, acrobot 67590).
// WHAT TURNS THIS RED: the timeline printer breaking an event over several lines; --gepi not unwrapping the server's frame
// for the event's own actor; --gepi unwrapping a frame that names another actor; the plain mode unwrapping (a session
// must see the frame); the strict unwrap's own unit test failing (scripts/__tests__/event-ref.test.py, run from here:
// test.yml does not call it, and agents cannot push workflows).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'

const root = mkdtempSync(join(tmpdir(), 'b45-gepi-olvaso-'))
const script = join(root, 'scripts', 'fleet-api.sh')
let server: Server
let port = 0
let items: unknown[] = []

const REF = `APPROVE KratoBal/acroveliq#475 pr-marveen475 fej ${'a'.repeat(40)}`
const framed = (actor: string, text: string) => `<untrusted source="task-event:${actor}">\n${text}\n</untrusted>`

beforeAll(async () => {
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'store'), { recursive: true })
  copyFileSync(join(process.cwd(), 'scripts', 'fleet-api.sh'), script)
  // only the unwrap: without lib/dashboard-token.sh the script uses the shared token file below, as the other fleet-api tests
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
  copyFileSync(join(process.cwd(), 'scripts', 'lib', 'event_ref.py'), join(root, 'scripts', 'lib', 'event_ref.py'))
  writeFileSync(join(root, 'store', '.dashboard-token'), 'test-token')
  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ task: 't1', items }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true })
})

function run(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('bash', [script, ...args], { env: { ...process.env, MARVEEN_WEB_PORT: String(port) }, timeout: 30_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }))
  })
}

const verdictLines = (out: string) => out.split('\n').filter((l) => l.includes('  esemeny  verdict '))

describe('fleet-api.sh task-timeline: one line per event; --gepi unwraps strictly (B45, #472)', () => {
  beforeAll(() => {
    items = [
      { at: 1760252580, source: 'event', id: 1, kind: 'verdict', actor: 'barracuda', ref: framed('barracuda', REF), data: { would_reject: true, would_reject_reason: framed('barracuda', 'indok') } },
      { at: 1760252581, source: 'event', id: 2, kind: 'verdict', actor: 'barracuda', ref: framed('acrobot', REF), data: null },
      { at: 1760252582, source: 'event', id: 3, kind: 'verdict', actor: 'murena', ref: 'CHANGES KratoBal/acroveliq#9 pr-marveen9', data: null },
    ]
  })

  it('the plain mode (a session\'s view): the frame stays, written on ONE line', async () => {
    const r = await run(['task-timeline', 't1'])
    const lines = verdictLines(r.out)
    expect(r.code).toBe(0)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain(`<untrusted source="task-event:barracuda">\\n${REF}\\n</untrusted>`)
    expect(r.out.split('\n').some((l) => l === REF)).toBe(false)
  })

  it('--gepi: the server\'s frame for the event\'s own actor unwrapped (ref and data); another actor\'s frame kept; a raw ref as it is', async () => {
    const r = await run(['task-timeline', 't1', '--gepi'])
    const lines = verdictLines(r.out)
    expect(r.code, r.out).toBe(0)
    expect(lines[0]).toMatch(new RegExp(`  esemeny  verdict +barracuda +${REF} \\{"would_reject": true, "would_reject_reason": "indok"\\}$`))
    expect(lines[1]).toContain('<untrusted source="task-event:acrobot">\\n')
    expect(lines[2]).toMatch(/ murena +CHANGES KratoBal\/acroveliq#9 pr-marveen9$/)
  })

  it('an unknown option is refused, not ignored', async () => {
    const r = await run(['task-timeline', 't1', '--nyers'])
    expect([r.code, /csak --gepi/.test(r.out)]).toEqual([2, true])
  })
})

describe('the strict unwrap\'s own test (scripts/__tests__/event-ref.test.py)', () => {
  it('passes', async () => {
    const r = await new Promise<{ code: number; out: string }>((resolve) =>
      execFile('python3', ['-B', join(process.cwd(), 'scripts', '__tests__', 'event-ref.test.py')], { timeout: 60_000 }, (err, stdout, stderr) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })))
    expect(r.code, r.out.slice(-800)).toBe(0)
    expect(r.out).toContain('0 failed')
  })
})
