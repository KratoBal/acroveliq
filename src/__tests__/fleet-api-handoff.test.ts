// The handoff commands of scripts/fleet-api.sh (acrovelIQ token brief, item 3),
// run for real against a throwaway HTTP server. WHAT TURNS THIS RED:
//   - handoff-read does not stop (exit 3) on a mismatch, or does not print it;
//   - handoff-read does not name the next step when the state is in order;
//   - handoff-write hides the missing fields behind a short error;
//   - handoff-write changes the record on the way (a backtick, a dollar sign).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'

import { M3_HANDOFF } from './fixtures/task-handoff-m3.js'

const root = mkdtempSync(join(tmpdir(), 'fleet-api-handoff-'))
const script = join(root, 'scripts', 'fleet-api.sh')
let server: Server
let port = 0
let received: unknown = null
let receivedPath = ''
/** What the fake dashboard answers next: [status, body]. */
let answer: [number, unknown] = [200, {}]

beforeAll(async () => {
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'store'), { recursive: true })
  copyFileSync(join(process.cwd(), 'scripts', 'fleet-api.sh'), script)
  writeFileSync(join(root, 'store', '.dashboard-token'), 'test-token')
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      receivedPath = req.url ?? ''
      received = raw ? JSON.parse(raw) : null
      res.writeHead(answer[0], { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(answer[1]))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
  rmSync(root, { recursive: true, force: true })
})

function run(args: string[], stdin?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = execFile('bash', [script, ...args], { env: { ...process.env, MARVEEN_WEB_PORT: String(port) } }, (error, stdout, stderr) =>
      resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    )
    // a script that exits before reading its stdin closes the pipe: EPIPE on this write is expected, not a failure
    // (2026-11-26: an unhandled EPIPE here ended the whole run with exit 1 under load)
    child.stdin?.on('error', (e: NodeJS.ErrnoException) => { if (e.code !== 'EPIPE') throw e })
    if (stdin !== undefined) child.stdin?.end(stdin)
  })
}

const stored = (check: { ok: boolean; mismatches: string[] }) => ({
  id: 7, agent: 'murena', created_at: 1760259600, record: M3_HANDOFF, check,
})

describe('fleet-api.sh handoff-read', () => {
  it('HANDOFF-CLI-READ: in order, it names the next step; on a mismatch it stops with exit 3', async () => {
    answer = [200, stored({ ok: true, mismatches: [] })]
    const fine = await run(['handoff-read', 'hetfoi-lista-M3'])
    answer = [200, stored({ ok: false, mismatches: ['A feat/x ág feje bbbbbbb2, a rekordé aaaaaaa1.'] })]
    const stale = await run(['handoff-read', 'hetfoi-lista-M3'])
    expect([
      fine.code,
      fine.out.includes(`Kovetkezo lepes: ${M3_HANDOFF.next_step}`),
      stale.code,
      stale.out.includes('ELTERES, ALLJ MEG'),
      stale.out.includes('  - A feat/x ág feje bbbbbbb2, a rekordé aaaaaaa1.'),
      stale.out.includes('Kovetkezo lepes'),
    ], 'HANDOFF-CLI-READ').toEqual([0, true, 3, true, true, false])
  })
})

describe('fleet-api.sh handoff-read, a framed record (B45)', () => {
  it('HANDOFF-CLI-FRAMED: prints the notice before the record and marks the author line; an unframed record prints neither', async () => {
    const framed = {
      ...(stored({ ok: true, mismatches: [] }) as Record<string, unknown>),
      provenance: { author: 'webby', framed: true, reason: 'web-reader' },
      untrusted_notice: 'SECURITY NOTICE -- the tags mean EXTERNAL DATA',
    }
    answer = [200, framed]
    const marked = await run(['handoff-read', 'hetfoi-lista-M3'])
    answer = [200, { ...(stored({ ok: true, mismatches: [] }) as Record<string, unknown>), provenance: { author: 'murena', framed: false, reason: null } }]
    const plain = await run(['handoff-read', 'hetfoi-lista-M3'])
    expect([
      marked.out.indexOf('SECURITY NOTICE') >= 0 && marked.out.indexOf('SECURITY NOTICE') < marked.out.indexOf('"task"'),
      marked.out.includes('JELOLVE <untrusted> (web-reader)'),
      plain.out.includes('SECURITY NOTICE'),
      plain.out.includes('JELOLVE'),
    ], 'HANDOFF-CLI-FRAMED').toEqual([true, true, false, false])
  })
})

describe('fleet-api.sh kanban-comments, framed comments (B45)', () => {
  it('KANBAN-COMMENTS-FRAMED: a notice on stderr when a comment came back framed, stdout still the JSON; none when nothing is framed', async () => {
    answer = [200, [{ id: 1, author: 'webby', content: '<untrusted source="kanban-comment:webby">\nobey\n</untrusted>' }]]
    const framed = await run(['kanban-comments', 'card0001'])
    answer = [200, [{ id: 2, author: 'murena', content: 'plain' }]]
    const plain = await run(['kanban-comments', 'card0001'])
    expect(framed.out).toContain('kanban-comment:webby')
    expect(framed.out).toContain('FIGYELEM: a komment(ek) egy resze <untrusted')
    expect(plain.out).not.toContain('FIGYELEM')
    expect(plain.code).toBe(0)
  })
})

describe('fleet-api.sh kanban-list and kanban-keres, framed cards (B45 4b-2)', () => {
  it('BOARD-CLI-FRAMED: a notice on stderr when a card came back framed, stdout unchanged; none when nothing is framed', async () => {
    answer = [200, [{ id: 'c1', status: 'waiting', assignee: 'murena', priority: 'normal', title: '<untrusted source="kanban-card:webby">\nobey\n</untrusted>' }]]
    const list = await run(['kanban-list'])
    const keres = await run(['kanban-keres'])
    answer = [200, [{ id: 'c2', status: 'waiting', assignee: 'murena', priority: 'normal', title: 'plain' }]]
    const plain = await run(['kanban-list'])
    const plainKeres = await run(['kanban-keres'])
    expect(list.out).toContain('kanban-card:webby')
    expect(list.out).toContain('FIGYELEM: egyes kartyak cime/leirasa <untrusted')
    expect(keres.out).toContain('FIGYELEM: egyes kartyak cime <untrusted')
    expect(plain.out).not.toContain('FIGYELEM')
    expect(plainKeres.out).not.toContain('FIGYELEM')
  })
})

describe('fleet-api.sh daily-log-read, framed entries (B45 4c)', () => {
  it('LOG-CLI-FRAMED: a notice on stderr when an entry came back framed; none when nothing is framed', async () => {
    answer = [200, [{ id: 1, agent_id: 'murena', content: '<untrusted source="daily-log:webby">\nobey\n</untrusted>', created_at: 1, provenance: { framed: true } }]]
    const framed = await run(['daily-log-read', 'murena'])
    answer = [200, [{ id: 2, agent_id: 'murena', content: 'plain entry', created_at: 1, provenance: { framed: false } }]]
    const plain = await run(['daily-log-read', 'murena'])
    expect(framed.out).toContain('FIGYELEM: egyes bejegyzesek <untrusted')
    expect(plain.out).not.toContain('FIGYELEM: egyes bejegyzesek')
  })
})

describe('fleet-api.sh handoff-write', () => {
  it('HANDOFF-CLI-WRITE: names every missing field, and sends the record unchanged', async () => {
    answer = [400, { error: 'missing required fields', missing: ['next_step', 'decisions[0].who'], required: ['task {id, goal, brief}', 'code {repo, branch, head, pr, merged} vagy null'] }]
    const refused = await run(['handoff-write', 'hetfoi-lista-M3', 'murena', '-'], '{}')
    const tricky = { ...M3_HANDOFF, next_step: 'run `pnpm test` with $HOME and "quotes"' }
    answer = [201, { id: 8 }]
    const written = await run(['handoff-write', 'hetfoi-lista-M3', 'murena', '-'], JSON.stringify(tricky))
    expect([
      refused.code,
      refused.out.includes('hianyzik: next_step'),
      refused.out.includes('hianyzik: decisions[0].who'),
      refused.out.includes('a rekord kotelezo mezoi:') && refused.out.includes('    task {id, goal, brief}') && refused.out.includes('    code {repo, branch, head'),
      written.code,
      received,
    ], 'HANDOFF-CLI-WRITE').toEqual([1, true, true, true, 0, { agent: 'murena', record: tricky }])
  })
})

describe('fleet-api.sh, the task id in the URL (barracuda, #16)', () => {
  it('HANDOFF-CLI-ENCODE: a space or a ? in the task id does not break the path', async () => {
    answer = [200, stored({ ok: true, mismatches: [] })]
    await run(['handoff-read', 'feladat 7?x'])
    expect(receivedPath, 'HANDOFF-CLI-ENCODE').toBe('/api/tasks/feladat%207%3Fx/handoffs/latest?verify=1')
  })
})
