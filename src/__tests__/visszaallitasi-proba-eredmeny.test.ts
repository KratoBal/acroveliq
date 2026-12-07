// scripts/visszaallitasi-proba-eredmeny.py: the `MERET <kind> <bytes>` line (D12, the RTO's base, acrobot 67950). The weekly summary line of
// scripts/visszaallitasi-proba.sh shows each host kind's dump size from it; a missing size must NOT be guessed here, so no line is printed.
// WHAT TURNS THIS RED: the size line missing for a result that carries the size; a size printed for a field that is not a non-negative
// integer (a string, a boolean, a negative number); the size of one kind read from another kind's field (docstore uses remote_bytes).
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'visszaallitasi-proba-eredmeny.py')

function result(over: { os?: Record<string, unknown>; docstore?: Record<string, unknown> } = {}) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  return {
    probe: 'acropora-restore-probe',
    version: 1,
    finished: now,
    host: 'stand-in',
    kinds: {
      os: { status: 'PASS', file: 'os-1.dump', age_h: 5, restore_rc: 0, tables_restored: 3, tables_live: 3, tables_missing: 0, rows_restored: 10, rows_live: 10, file_bytes: 1234567, ...over.os },
      docstore: { status: 'PASS', remote_files: 4, live_files: 4, checked: 4, missing_or_differing: 0, remote_bytes: 7654321, ...over.docstore },
    },
  }
}

function run(doc: unknown, kind: string) {
  const dir = mkdtempSync(join(tmpdir(), 'eredmeny-'))
  try {
    const file = join(dir, 'r.json')
    writeFileSync(file, JSON.stringify(doc))
    const r = spawnSync('python3', ['-B', SCRIPT, file, kind], { encoding: 'utf8' })
    return { code: r.status, out: r.stdout }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('visszaallitasi-proba-eredmeny.py: the MERET line', () => {
  it('prints the dump size of a database kind from file_bytes, and of the document store from remote_bytes', () => {
    const o = run(result(), 'os')
    expect(o.code).toBe(0)
    expect(o.out).toMatch(/^MERET os 1234567$/m)
    const d = run(result(), 'docstore')
    expect(d.code).toBe(0)
    expect(d.out).toMatch(/^MERET docstore 7654321$/m)
  })

  it('prints a zero size as 0 (the summary line turns it into NULLA), and nothing for a missing or malformed size', () => {
    expect(run(result({ os: { file_bytes: 0 } }), 'os').out).toMatch(/^MERET os 0$/m)
    for (const bad of [undefined, '1234', true, -5, 1.5, null]) {
      const doc = result({ os: { file_bytes: bad as never } })
      if (bad === undefined) delete (doc.kinds.os as Record<string, unknown>).file_bytes
      expect(run(doc, 'os').out, String(bad)).not.toMatch(/^MERET /m)
    }
  })

  it('does not read one kind\'s size from the other\'s field', () => {
    const doc = result()
    delete (doc.kinds.os as Record<string, unknown>).file_bytes
    expect(run(doc, 'os').out).not.toMatch(/^MERET /m)
    const doc2 = result()
    delete (doc2.kinds.docstore as Record<string, unknown>).remote_bytes
    ;(doc2.kinds.docstore as Record<string, unknown>).file_bytes = 99
    expect(run(doc2, 'docstore').out).not.toMatch(/^MERET /m)
  })
})
