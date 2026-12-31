// compare_teljes.py: the whole file list of a release that GitHub cuts at 300 (2026-12-31: 376 files stopped the release).
// Real git repositories in a temp folder: an "origin" and a clone that has not seen the head yet, so the fetch is measured too.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const LIB = join(process.cwd(), 'scripts', 'lib')
const MIG = 'packages/database/prisma/migrations'
const root = mkdtempSync(join(tmpdir(), 'compare-teljes-'))
const origin = join(root, 'origin')
const clone = join(root, 'klon')
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf-8' }).trim()
const put = (name: string, text: string) => {
  mkdirSync(join(origin, name, '..'), { recursive: true })
  writeFileSync(join(origin, name), text)
}
let base = ''
let head = ''
let side = ''

beforeAll(() => {
  mkdirSync(origin)
  git(origin, 'init', '-q', '-b', 'main')
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  put('.env.production.example', 'A=false\n')
  put(`${MIG}/1_old/migration.sql`, 'SELECT 1;\n')
  put('apps/api/src/billing/moved.ts', 'export const moved = 1\n')
  git(origin, 'add', '-A')
  git(origin, 'commit', '-q', '-m', 'base')
  base = git(origin, 'rev-parse', 'HEAD')
  git(root, 'clone', '-q', origin, clone)
  git(origin, 'checkout', '-q', '-b', 'side')
  put('side.txt', 'x')
  git(origin, 'add', '-A')
  git(origin, 'commit', '-q', '-m', 'side')
  side = git(origin, 'rev-parse', 'HEAD')
  git(origin, 'checkout', '-q', 'main')
  for (let i = 0; i < 310; i++) put(`docs/${String(i).padStart(3, '0')}.txt`, `${i}\n`)
  put('.env.production.example', 'A=false\nSTRIPE_NEW=true\n')
  put(`${MIG}/2_new/migration.sql`, 'DROP TABLE "X";\n')
  put('zz árvíz "idézet".txt', 'x')
  git(origin, 'mv', 'apps/api/src/billing/moved.ts', 'moved.ts')
  git(origin, 'add', '-A')
  git(origin, 'commit', '-q', '-m', 'head')
  head = git(origin, 'rev-parse', 'HEAD')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

type Entry = { filename: string; status?: string; patch?: string }
const cut = (names = Array.from({ length: 300 }, (_, i) => `docs/${String(i).padStart(3, '0')}.txt`)) => ({ status: 'ahead', files: names.map((filename) => ({ filename })) })
let n = 0
const run = (answer: unknown, b = base, h = head, dir = clone) => {
  const file = join(root, `cmp-${(n += 1)}.json`)
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer)
  writeFileSync(file, text)
  const r = spawnSync('python3', ['-B', join(LIB, 'compare_teljes.py'), dir, b, h, file], { encoding: 'utf-8' })
  const after = readFileSync(file, 'utf-8')
  return { code: r.status, err: r.stderr, same: after === text, file, after }
}

describe('compare_teljes.py', () => {
  it('TELJES-LISTA: a list cut at 300 becomes the whole one: the files past the cut, the switch text, both ends of a move', () => {
    const r = run(cut())
    const answer = JSON.parse(r.after) as { status: string; files_from: string; files: Entry[] }
    const of = (name: string) => answer.files.find((f) => f.filename === name)
    expect(
      {
        code: r.code,
        count: answer.files.length,
        from: answer.files_from,
        kept: answer.status,
        migration: of(`${MIG}/2_new/migration.sql`)?.status,
        env: of('.env.production.example')?.patch?.includes('\n+STRIPE_NEW=true\n'),
        moved: [of('apps/api/src/billing/moved.ts')?.status, of('moved.ts')?.status],
        oddName: of('zz árvíz "idézet".txt')?.status,
      },
      'TELJES-LISTA',
    ).toEqual({ code: 0, count: 315, from: 'git', kept: 'ahead', migration: 'added', env: true, moved: ['removed', 'added'], oddName: 'added' })
    const billing = spawnSync('python3', ['-B', join(LIB, 'szamla_kapu.py'), 'fajlok', r.file], { encoding: 'utf-8' })
    expect({ code: billing.status, out: billing.stdout.trim() }, 'TELJES-LISTA billing').toEqual({ code: 0, out: `apps/api/src/billing/moved.ts\n${MIG}/2_new/migration.sql` })
  })

  it('TELJES-LISTA-ERINTETLEN: under 300, without a list or not JSON the answer stays, and the clone is not needed', () => {
    const none = join(root, 'nincs-ilyen')
    const shape = (a: unknown) => { const r = run(a, base, head, none); return { code: r.code, same: r.same } }
    const ok = { code: 0, same: true }
    expect({ short: shape({ files: cut().files.slice(1) }), noList: shape({ message: 'Not Found' }), text: shape('<html>') }, 'TELJES-LISTA-ERINTETLEN').toEqual({ short: ok, noList: ok, text: ok })
  })

  it('TELJES-LISTA-NEM-TUDNI: no clone, an unknown commit, a base off the way, or a file git does not know: exit 1 and the cut answer stays', () => {
    const shape = (r: ReturnType<typeof run>) => ({ code: r.code, same: r.same, why: r.err.trim().length > 0 })
    const stop = { code: 1, same: true, why: true }
    expect(
      {
        noClone: shape(run(cut(), base, head, join(root, 'nincs-ilyen'))),
        unknown: shape(run(cut(), base, 'e'.repeat(40))),
        offTheWay: shape(run(cut(), side, head)),
        foreignFile: shape(run(cut([...cut().files.slice(1).map((f) => f.filename), 'sehol.txt']))),
      },
      'TELJES-LISTA-NEM-TUDNI',
    ).toEqual({ noClone: stop, unknown: stop, offTheWay: stop, foreignFile: stop })
  })
})
