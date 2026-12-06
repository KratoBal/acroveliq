// Security Baseline B52, task b52-uzenet-bizalmi-cimke: which shipped security profiles make their agent a WEB READER, and
// so its messages never <trusted-peer> (team-trust.ts 3b). Measured against the real templates/profiles/*.json, and the
// fleet's assignment of 2026-12-06 (GET /api/agents: barracuda reviewer, korall marketer, polip researcher-reader, murena and
// nautilus developer-senior, picasso designer; the main agent fo-agens).
// WHAT TURNS THIS RED: a profile that allows WebFetch, WebSearch or curl/wget through Bash not counted as a reader; a profile
// that only DENIES them counted as one; a new web-reading profile shipped without a decision here.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { profileReadsWeb } from '../web/agent-team.js'

const DIR = join(process.cwd(), 'templates', 'profiles')
const load = (id: string) => JSON.parse(readFileSync(join(DIR, `${id}.json`), 'utf-8'))

describe('profileReadsWeb on the shipped profiles (B52)', () => {
  it('every shipped profile has a decision, and the readers are exactly these', () => {
    const verdicts = Object.fromEntries(
      readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => [f.replace(/\.json$/, ''), profileReadsWeb(load(f.replace(/\.json$/, '')))]),
    )
    expect(verdicts).toEqual({
      applier: false,
      default: false,
      designer: false,
      'developer-junior': true,
      'developer-senior': false,
      'fo-agens': false,
      marketer: true,
      'researcher-reader': true,
      researcher: true,
      reviewer: true,
      'sub-dev': false,
    })
  })

  it('the fleet today: barracuda, korall and polip read the web; murena, nautilus and picasso do not', () => {
    const fleet = { barracuda: 'reviewer', korall: 'marketer', polip: 'researcher-reader', murena: 'developer-senior', nautilus: 'developer-senior', picasso: 'designer' }
    expect(Object.fromEntries(Object.entries(fleet).map(([a, p]) => [a, profileReadsWeb(load(p))]))).toEqual({
      barracuda: true, korall: true, polip: true, murena: false, nautilus: false, picasso: false,
    })
  })

  it('only the allow list counts, and a Bash curl or wget rule is web reading', () => {
    expect(profileReadsWeb({ filesystem: { allow: [], deny: ['WebFetch(*)', 'WebSearch(*)'] } })).toBe(false)
    expect(profileReadsWeb({ filesystem: { allow: ['Bash(curl:*)'], deny: [] } })).toBe(true)
    expect(profileReadsWeb({ filesystem: { allow: ['Bash(wget *)'], deny: [] } })).toBe(true)
    expect(profileReadsWeb({ filesystem: { allow: ['WebFetch'], deny: [] } })).toBe(true)
    expect(profileReadsWeb({ filesystem: { allow: ['Bash(curlew:*)', 'Read(WebFetch/**)'], deny: [] } })).toBe(false)
  })

  it('curl or wget by a full path is web reading too (barracuda, review of #453); a script named like them is not', () => {
    for (const rule of ['Bash(/usr/bin/curl:*)', 'Bash(/bin/curl:*)', 'Bash(/usr/local/bin/curl)', 'Bash(/bin/wget *)'])
      expect(profileReadsWeb({ filesystem: { allow: [rule], deny: [] } }), rule).toBe(true)
    for (const rule of ['Bash(/opt/scripts/curl-wrapper.sh)', 'Bash(/usr/bin/curly:*)', 'Bash(echo /usr/bin/curl)'])
      expect(profileReadsWeb({ filesystem: { allow: [rule], deny: [] } }), rule).toBe(false)
  })
})
