// B50-1 (task b50-1-barracuda-csoport; Balazs 2026-12-06 21:00 UTC, msg 1579241077460705352, "L mehet"): barracuda, a
// web-reading reviewer, no longer gets the Facebook and UNAS keys. Two layers: the bootstrap does not put agent-barracuda
// into sec-fb or sec-unas (the store/ key files are 0640 marveen:sec-*), and the reviewer profile does not allow a script
// that reads those keys. The live membership is removed by the root gpasswd step (the bootstrap only adds).
// WHAT TURNS THIS RED: sec-fb or sec-unas back in SEC_MEMBERS_barracuda; the reviewer profile allowing any script that
// names a Facebook or UNAS key file; polip losing sec-unas by a careless edit of the line next to it.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadProfileTemplate } from '../web/profiles.js'

const ROOT = process.cwd()
const bootstrap = readFileSync(join(ROOT, 'scripts', 'fleet-bootstrap.sh'), 'utf8')
const members = (agent: string): string[] => {
  const m = bootstrap.match(new RegExp(`^SEC_MEMBERS_${agent}="([^"]*)"`, 'm'))
  expect(m, `SEC_MEMBERS_${agent} line`).not.toBeNull()
  return (m as RegExpMatchArray)[1].split(/\s+/).filter(Boolean)
}
const KEY_FILE = /\.fb-(app-secret|page-token|page-tokens\.json|user-token|page-id)|\.unas-(api-key|token)/

describe('barracuda does not get the Facebook and UNAS keys (B50-1)', () => {
  it('the bootstrap puts agent-barracuda in neither sec-fb nor sec-unas, and keeps what it needs', () => {
    const b = members('barracuda')
    expect(b.filter((g) => g === 'sec-fb' || g === 'sec-unas')).toEqual([])
    expect(b).toEqual(expect.arrayContaining(['sec-dashboard', 'sec-claude-oauth', 'logs-acropora']))
  })

  it('polip keeps sec-unas (out of this round)', () => {
    expect(members('polip')).toContain('sec-unas')
  })

  it('the reviewer profile allows no script that reads a Facebook or UNAS key file', () => {
    const readers = readdirSync(join(ROOT, 'scripts'))
      .filter((f) => /\.(sh|py|mjs|ts)$/.test(f))
      .filter((f) => KEY_FILE.test(readFileSync(join(ROOT, 'scripts', f), 'utf8')))
    expect(readers.length, 'the key-reading scripts are found at all').toBeGreaterThan(3)
    const allow = loadProfileTemplate('reviewer').filesystem?.allow ?? []
    expect(readers.filter((f) => allow.some((a) => a.includes(`/scripts/${f}`)))).toEqual([])
  })
})
