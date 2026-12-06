// A web-reading agent may not edit the files that decide its permissions and MCP servers (Security Baseline B53 + B45,
// task b53-b45-webolvaso-szukites; Balazs 2026-12-06 20:31:57 UTC, "webolvasok mehet"). Every profile whose trusted allow
// list reads the web (profileReadsWeb, B52) denies Write and Edit on its own .mcp.json, .claude/settings.json,
// .claude/settings.local.json, .claude-config/settings.json and .claude-config/.claude.json, in both path forms (the
// placeholder's own and the `//` absolute one), and, where it allows sed, denies sed in place. The file-level lock (the
// router owns them, the agent reads) is scripts/b45-acl.py --zart-konfig; this is the tool layer in front of it.
// WHAT TURNS THIS RED: a web-reading profile, today's or a future one, without one of the denies; a profile that allows
// sed without the in-place deny; a non-web profile locked by mistake; the expansion not giving the absolute form.
import { describe, expect, it } from 'vitest'
import { readdirSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { loadProfileTemplate, resolveProfilePlaceholders } from '../web/profiles.js'
import { profileReadsWeb } from '../web/agent-team.js'

const DIR = join(process.cwd(), 'templates', 'profiles')
const ids = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''))
const FILES = ['.mcp.json', '.claude/settings.json', '.claude/settings.local.json', '.claude-config/settings.json', '.claude-config/.claude.json']
const SED_IN_PLACE = ['Bash(sed -i:*)', 'Bash(/bin/sed -i:*)', 'Bash(/usr/bin/sed -i:*)', 'Bash(sed --in-place:*)']
const expected = FILES.flatMap((f) => ['Write', 'Edit'].flatMap((t) => [`${t}(\${AGENT_DIR}/${f})`, `${t}(/\${AGENT_DIR}/${f})`]))

describe('web-reading profiles deny editing their own permission and MCP files (B53)', () => {
  const web = ids.filter((id) => profileReadsWeb(loadProfileTemplate(id)))

  it('the web-reading profiles are the ones B52 names (the three assigned and the two spare)', () => {
    expect(web.sort()).toEqual(['developer-junior', 'marketer', 'researcher', 'researcher-reader', 'reviewer'])
  })

  for (const id of web) {
    it(`${id}: every config file denied for Write and Edit, both path forms; sed in place denied where sed is allowed`, () => {
      const p = loadProfileTemplate(id)
      const deny = p.filesystem?.deny ?? []
      expect(expected.filter((r) => !deny.includes(r))).toEqual([])
      const allowsSed = (p.filesystem?.allow ?? []).some((a) => /^Bash\((\/usr)?(\/bin\/)?sed[ :)]/.test(a))
      if (allowsSed) expect(SED_IN_PLACE.filter((r) => !deny.includes(r))).toEqual([])
    })
  }

  it('a profile that does not read the web is not locked by these rules', () => {
    for (const id of ids.filter((i) => !web.includes(i))) {
      const deny = loadProfileTemplate(id).filesystem?.deny ?? []
      expect(deny.some((r) => r.includes('.claude/settings.local.json')), id).toBe(false)
    }
  })

  it('the expansion gives the absolute `//` form the permission engine reads as a filesystem path', () => {
    const r = resolveProfilePlaceholders('Write(/${AGENT_DIR}/.mcp.json)', { HOME: '/home/marveen', AGENT_DIR: '/home/marveen/marveen/agents/barracuda' })
    expect(r).toBe('Write(//home/marveen/marveen/agents/barracuda/.mcp.json)')
  })

  it('${AGENT_HOME} is the agent OS user home, so the reviewer reads its own review heads and no template names one agent', () => {
    const ctx = { HOME: '/home/marveen', AGENT_DIR: '/home/marveen/marveen/agents/barracuda' }
    expect(resolveProfilePlaceholders('Read(/${AGENT_HOME}/.review-fej/**)', ctx)).toBe('Read(//home/agent-barracuda/.review-fej/**)')
    expect(resolveProfilePlaceholders('Read(${AGENT_HOME}/.review-fej/**)', ctx)).toBe('Read(/home/agent-barracuda/.review-fej/**)')
    expect(loadProfileTemplate('reviewer').filesystem?.allow ?? []).toContain('Read(/${AGENT_HOME}/.review-fej/**)')
  })
})

// The two root scripts' own tests run from here: test.yml does not call them, and agents cannot push workflow files.
for (const script of ['exchange-szukites', 'mcp-szerver-torles', 'mcp-leltar', 'konfig-nevek-zar', 'claude-frissites']) {
  describe(`the ${script}.py root script (scripts/__tests__/${script}.test.py)`, () => {
    it('passes', async () => {
      const r = await new Promise<{ code: number; out: string }>((resolve) =>
        execFile('python3', ['-B', join(process.cwd(), 'scripts', '__tests__', `${script}.test.py`)], { timeout: 60_000 }, (err, stdout, stderr) =>
          resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })))
      expect(r.code, r.out.slice(-800)).toBe(0)
      expect(r.out).toContain('0 failed')
    }, 60_000)
  })
}
