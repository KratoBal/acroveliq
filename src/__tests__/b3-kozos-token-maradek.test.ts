import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { dashboardTokenDecision } from '../remote-enroll-core.js'
import { renderFederationBlock, renderSubAgentFederationBlock } from '../web/federation/onboarding.js'
import { renderHeartbeatClaudeMd, type HeartbeatIdentity } from '../web/heartbeat-agent-scaffold.js'
import type { FederationConfig } from '../web/federation/config.js'

/*
  What was left on the shared dashboard token after #450 (Security Baseline B3, task b3-kozos-token-maradek): the
  agent migration script, both installers, the remote-access enrollment (the bundle's token), the GPT runner's host
  channel script, the federation CLAUDE.md templates and the heartbeat scaffold. Each now takes its token from the
  resolver (scripts/lib/dashboard-token.sh) or, where it needed only an OWNER, from somewhere that does not depend
  on the shared file at all.
  What turns these red: a migrated file reading store/.dashboard-token again (the source guard); a template that
  teaches the shared path; the installer block printing the shared token; agent-to-own-user.sh going on without a
  token of its own (it must stop BEFORE the first change).
  NOT here, on purpose: scripts/access-mode.ts keeps the shared token in its `L` probe (it MEASURES what the shared
  token does in each access mode), hooks, settings and templates/profiles (permission_change, locked).
*/

const REPO = process.cwd()
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8')

/** The lines that are code, not comments (`#`, `//`, ` *`, `/*`). */
const codeLines = (text: string) => text.split('\n').filter((l) => !/^\s*(#|\/\/|\*|\/\*)/.test(l))

const MIGRATED = [
  'scripts/agent-to-own-user.sh',
  'install-linux.sh',
  'install-macos.sh',
  'gpt-runner/host/csatorna.sh',
  'scripts/remote-access-enroll.ts',
  'src/remote-enroll-core.ts',
  'src/web/federation/onboarding.ts',
  'src/web/heartbeat-agent-scaffold.ts',
  // the resolvers themselves: no caller, not even a root one, is handed the shared file any more
  'scripts/lib/dashboard-token.sh',
]

describe('no migrated file reads the shared dashboard token', () => {
  for (const rel of MIGRATED) {
    it(`${rel}: no code line names store/.dashboard-token`, () => {
      expect(codeLines(read(rel)).filter((l) => l.includes('.dashboard-token'))).toEqual([])
    })
  }

  it('scripts/lib/dashboard_token.py: no string names the shared file (its docstring may)', () => {
    expect(read('scripts/lib/dashboard_token.py').split('\n').filter((l) => /["']\.dashboard-token["']/.test(l))).toEqual([])
  })

  it('the guard itself sees a planted read (calibration)', () => {
    expect(codeLines('echo hi\nTOKEN=$(cat "$ROOT/store/.dashboard-token")\n# store/.dashboard-token in a comment').filter((l) => l.includes('.dashboard-token'))).toHaveLength(1)
  })
})

describe('the enrollment bundle never carries an agent\'s token or the shared one (acrobot and barracuda on #473)', () => {
  it('a token the caller names (DASHBOARD_TOKEN, one issued for the device) is carried', () => {
    expect(dashboardTokenDecision(true, 'tok_eszkoz')).toEqual({ include: true, token: 'tok_eszkoz' })
  })

  it('without one the bundle FAILS, and the reason asks for a token of the device\'s own, naming the escape hatch', () => {
    const d = dashboardTokenDecision(true, null) as { ok: false; reason: string }
    expect(d.ok).toBe(false)
    expect(d.reason).toContain('DASHBOARD_TOKEN')
    expect(d.reason).toContain('OWN name')
    expect(d.reason).toContain('--no-dashboard-token')
    expect(d.reason).not.toContain('.dashboard-token')
    expect(d.reason).not.toContain('store/tokens')
  })

  it('the script reads no token file at all: only DASHBOARD_TOKEN', () => {
    const code = codeLines(read('scripts/remote-access-enroll.ts')).join('\n')
    expect(code).not.toMatch(/store['"/,\s]+tokens|MAIN_AGENT_ID|\.dashboard-token/)
    expect(code).toContain('process.env.DASHBOARD_TOKEN')
  })
})

describe('the CLAUDE.md templates teach the resolver, not the shared file', () => {
  const ID = { botName: 'Helios', mainAgentId: 'helios', webPort: 3420 }
  const cfg = { peers: [{ id: 'teodor', baseUrl: 'https://teodor.example', outboundToken: 'x' }] } as unknown as FederationConfig

  for (const lang of ['hu', 'en'] as const) {
    it(`federation block (${lang}): the main agent sends with its OWN token file`, () => {
      const block = renderFederationBlock(cfg, { ...ID, lang })
      expect(block).not.toContain('.dashboard-token')
      expect(block).toContain('Bearer $(cat store/tokens/helios.token)')
    })

    it(`sub-agent block (${lang}): any replying agent goes through the resolver`, () => {
      const block = renderSubAgentFederationBlock({ ...ID, lang })
      expect(block).not.toContain('.dashboard-token')
      expect(block).toContain('. scripts/lib/dashboard-token.sh')
      expect(block).toContain('dashboard_token_file')
      expect(block).toContain('Authorization: Bearer')
    })
  }

  it('the heartbeat scaffold takes its token from the resolver next to the metrics instrument', () => {
    const id: HeartbeatIdentity = {
      ownerName: 'Nina', botName: 'Helios', mainAgentId: 'helios', storeDir: '/srv/app/store',
      dashboardOrigin: 'http://localhost:3420', calendarAccount: '', metricsScript: '/srv/app/scripts/heartbeat-metrics.sh',
    }
    const out = renderHeartbeatClaudeMd(id)
    expect(out).not.toContain('.dashboard-token')
    expect(out).toContain('. /srv/app/scripts/lib/dashboard-token.sh')
    expect(out).toContain('dashboard_token_file /srv/app')
  })
})

describe('on a fake install', () => {
  let root = ''
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = '' })

  /** A fake install whose owner is this process (as on the real one) with the resolver copied in. */
  function install(o: { own?: string; shared?: string }) {
    root = mkdtempSync(join(tmpdir(), 'b3-maradek-'))
    for (const d of ['scripts/lib', 'store/tokens', 'agents/al-agens']) mkdirSync(join(root, d), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'lib', 'dashboard-token.sh'), join(root, 'scripts', 'lib', 'dashboard-token.sh'))
    writeFileSync(join(root, '.env'), 'MAIN_AGENT_ID=proba-fo\n')
    writeFileSync(join(root, 'agents', 'al-agens', 'agent-config.json'), JSON.stringify({ runAsUser: 'nincs-ilyen-felhasznalo-3' }))
    if (o.own !== undefined) writeFileSync(join(root, 'store', 'tokens', 'proba-fo.token'), o.own, { mode: 0o400 })
    if (o.shared !== undefined) writeFileSync(join(root, 'store', '.dashboard-token'), o.shared)
    return root
  }

  /** agent-to-own-user.sh in the fake install, with a stub `sudo` that passes only its `-n true` preflight. */
  function runMigration(dir: string, ...args: string[]) {
    const bin = join(dir, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'sudo'), '#!/bin/bash\n[ "$1 $2" = "-n true" ] && exit 0\necho "UNEXPECTED sudo $*" >&2\nexit 99\n', { mode: 0o755 })
    copyFileSync(join(REPO, 'scripts', 'agent-to-own-user.sh'), join(dir, 'scripts', 'agent-to-own-user.sh'))
    return spawnSync('bash', [join(dir, 'scripts', 'agent-to-own-user.sh'), ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` } })
  }

  /** The installers' token block, cut out of the real file and run under `set -e` like the installer is. */
  function installerBlock(file: string): string {
    const m = /DASH_TOKEN=""\nif \[ -r "\$INSTALL_DIR\/scripts\/lib\/dashboard-token\.sh" \]; then\n[\s\S]*?\n {2}fi\nfi\n/.exec(read(file))
    if (!m) throw new Error(`the token block is not in ${file}`)
    return m[0]
  }
  const runBlock = (file: string, dir: string) =>
    spawnSync('bash', ['-c', `set -e\nINSTALL_DIR='${dir}'\n${installerBlock(file)}\nprintf 'TOKEN=[%s]\\n' "$DASH_TOKEN"\necho done`], { encoding: 'utf8' })

  for (const file of ['install-linux.sh', 'install-macos.sh']) {
    it(`${file}: the dashboard URL carries the OWNER's own token`, () => {
      const r = runBlock(file, install({ own: 'EGYEDI-TOKEN', shared: 'KOZOS-TOKEN' }))
      expect([r.status, r.stdout]).toEqual([0, 'TOKEN=[EGYEDI-TOKEN]\ndone\n'])
    })

    it(`${file}: with only the shared token present it prints NO token (and does not stop under set -e)`, () => {
      const r = runBlock(file, install({ shared: 'KOZOS-TOKEN' }))
      expect([r.status, r.stdout, r.stdout.includes('KOZOS-TOKEN')]).toEqual([0, 'TOKEN=[]\ndone\n', false])
    })
  }

  it('agent-to-own-user.sh stops BEFORE the first change when the caller has no token of its own', () => {
    const dir = install({ shared: 'KOZOS-TOKEN' })
    const r = runMigration(dir, 'al-agens')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('no dashboard token for this caller')
    // nothing was started: no step banner, the config is as it was
    expect(r.stdout).not.toContain('== 1. OS user')
    expect(readFileSync(join(dir, 'agents', 'al-agens', 'agent-config.json'), 'utf8')).toBe('{"runAsUser":"nincs-ilyen-felhasznalo-3"}')
  })

  it('agent-to-own-user.sh with its own token goes on to the first step (here it fails on the missing OS user, not on the token)', () => {
    const dir = install({ own: 'EGYEDI-TOKEN' })
    const r = runMigration(dir, 'al-agens')
    expect(r.stderr).not.toContain('no dashboard token for this caller')
    expect(r.stdout).toContain('== 1. OS user')
  })

  it('agent-to-own-user.sh --dry-run needs no token', () => {
    const dir = install({})
    const r = runMigration(dir, 'al-agens', '--dry-run')
    expect(r.stderr).not.toContain('no dashboard token for this caller')
  })
})
