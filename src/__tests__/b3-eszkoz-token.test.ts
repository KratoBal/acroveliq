import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { getDb, initDatabase } from '../db.js'
import { deviceKeyDbProblem } from '../remote-enroll-fs.js'
import { actorOf } from '../web/auth-principals.js'
import {
  DEVICE_KEY_NAME_RE,
  _clearDeviceKeyCacheForTest,
  defaultDeviceName,
  findDeviceKeyByInstallId,
  issueDeviceKeyForInstall,
  listDeviceKeys,
  resolveDeviceKey,
} from '../web/auth-device-keys.js'

/*
  Card 1b7759d6 (B3): a remote device gets a key of its OWN from the enrollment CLI, not the main agent's token.
  The mechanism is the existing device key (`mvdk_`: kind 'device', actor `device:<name>`, the access matrix's D
  column, revoked alone together with its SSH line); the CLI now issues it the way the dashboard's Bridge pairing
  does: bound to the device's marveen-remote:<uuid>, replaced when the same device is paired again.
  What turns these red: a re-pairing that leaves the old key alive; a key not bound to its enrollment id (the
  dashboard's revoke would then leave the SSH line); a bad name that still creates a row; the CLI issuing the key
  BEFORE the host key resolved (a failure there would leave a key behind) or not issuing one at all.
*/

const INSTALL_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const INSTALL_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

beforeEach(() => {
  initDatabase(':memory:')
  _clearDeviceKeyCacheForTest()
})

describe('issueDeviceKeyForInstall', () => {
  it('issues a key bound to the enrollment id; it resolves as that device and names `device:<name>`', () => {
    const { minted, replacedId } = issueDeviceKeyForInstall('Balazs telefon', INSTALL_A)
    expect(replacedId).toBeNull()
    expect(minted.key.startsWith('mvdk_')).toBe(true)
    expect(minted.installId).toBe(INSTALL_A)
    const principal = resolveDeviceKey(minted.key)
    expect(principal).toEqual({ id: minted.id, name: 'Balazs telefon' })
    expect(actorOf({ kind: 'device', device: principal!.name })).toEqual({ project: 'acropora', actor: 'device:Balazs telefon' })
  })

  it('pairing the SAME device again revokes the old key and leaves exactly one', () => {
    const first = issueDeviceKeyForInstall('telefon', INSTALL_A).minted
    const again = issueDeviceKeyForInstall('telefon', INSTALL_A)
    expect(again.replacedId).toBe(first.id)
    _clearDeviceKeyCacheForTest()
    expect(resolveDeviceKey(first.key)).toBeNull()
    expect(resolveDeviceKey(again.minted.key)).not.toBeNull()
    expect(listDeviceKeys().filter((k) => k.installId === INSTALL_A)).toHaveLength(1)
  })

  it('another device is left alone', () => {
    const a = issueDeviceKeyForInstall('a', INSTALL_A).minted
    issueDeviceKeyForInstall('b', INSTALL_B)
    expect(findDeviceKeyByInstallId(INSTALL_A)?.id).toBe(a.id)
    expect(resolveDeviceKey(a.key)).not.toBeNull()
  })

  it('a bad name throws and creates NO row (and does not revoke the earlier key)', () => {
    const ok = issueDeviceKeyForInstall('telefon', INSTALL_A).minted
    expect(() => issueDeviceKeyForInstall('rossz/név;', INSTALL_A)).toThrow(/invalid device name/)
    expect(() => issueDeviceKeyForInstall('', INSTALL_A)).toThrow(/invalid device name/)
    expect(listDeviceKeys()).toHaveLength(1)
    expect(resolveDeviceKey(ok.key)).not.toBeNull()
  })

  it('an expiry is opt-in and only stored when asked for', () => {
    const none = issueDeviceKeyForInstall('a', INSTALL_A).minted
    expect(none.expiresAt).toBeNull()
    const timed = issueDeviceKeyForInstall('b', INSTALL_B, { expiresInDays: 90 }).minted
    expect(timed.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000) + 89 * 86400)
  })

  it('only the hash is stored (the raw key is in no column)', () => {
    const { minted } = issueDeviceKeyForInstall('a', INSTALL_A)
    const rows = JSON.stringify(getDb().prepare('SELECT * FROM device_keys').all())
    expect(rows).not.toContain(minted.key)
  })
})

describe('the default name and the shared name pattern', () => {
  it('a default name from the enrollment id is a valid name', () => {
    expect(defaultDeviceName(INSTALL_A)).toBe('remote-11111111')
    expect(DEVICE_KEY_NAME_RE.test(defaultDeviceName(INSTALL_A))).toBe(true)
  })

  it('the dashboard route and the CLI use the one pattern', () => {
    expect(readFileSync(join(process.cwd(), 'src/web/routes/auth.ts'), 'utf8')).not.toMatch(/const DEVICE_KEY_NAME_RE\s*=/)
    expect(readFileSync(join(process.cwd(), 'scripts/remote-access-enroll.ts'), 'utf8')).toContain('DEVICE_KEY_NAME_RE')
  })
})

describe('scripts/remote-access-enroll.ts issues the key LAST', () => {
  const src = readFileSync(join(process.cwd(), 'scripts/remote-access-enroll.ts'), 'utf8')

  it('the key is issued after the host key was resolved and checked', () => {
    const hostKey = src.indexOf('const resolved = obtainHostKey()')
    const issue = src.indexOf('issueDeviceKeyForInstall(')
    const encode = src.indexOf('encodeBundle(buildBundle(bundleInput))')
    expect(hostKey).toBeGreaterThan(0)
    expect(issue).toBeGreaterThan(hostKey)
    expect(encode).toBeGreaterThan(issue)
  })

  it('a failed issue stops the run (no token-free bundle is emitted by accident)', () => {
    expect(src).toMatch(/could not issue the device key[^\n]*the bundle is not emitted/)
  })

  it('--no-dashboard-token skips the issue entirely', () => {
    expect(src).toMatch(/if \(args\.includeDashboardToken\) \{\s*try \{\s*initDatabase\(\)/)
  })
})

describe('deviceKeyDbProblem: the CLI writes only into the dashboard\'s own database, as its owner (barracuda, #475)', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })
  const db = () => {
    dir = mkdtempSync(join(tmpdir(), 'b3-db-'))
    const p = join(dir, 'claudeclaw.db')
    writeFileSync(p, '')
    return p
  }
  const me = process.getuid!()

  it('a database owned by the caller is fine', () => {
    expect(deviceKeyDbProblem(db(), me)).toBeNull()
  })

  it('a database owned by someone else stops with a named error (a foreign-owned file, as under sudo)', () => {
    const p = db()
    const reason = deviceKeyDbProblem(p, me + 1)
    expect(reason).toContain(`belongs to uid ${me}`)
    expect(reason).toContain('as the install\'s owner')
  })

  it('a foreign-owned -wal file is caught as well, although the database file itself is the caller\'s', () => {
    const p = db()
    writeFileSync(`${p}-wal`, '')
    // the owners are told per file: the database is the caller's, its -wal (as left by a root run) is not
    const reason = deviceKeyDbProblem(p, me, (file) => (file.endsWith('-wal') ? me + 1 : me))
    expect(reason).toContain('claudeclaw.db-wal')
    expect(reason).toContain(`belongs to uid ${me + 1}`)
    // the same files, all the caller's: fine
    expect(deviceKeyDbProblem(p, me, () => me)).toBeNull()
  })

  it('a missing database is an error too (the open would create an empty one)', () => {
    dir = mkdtempSync(join(tmpdir(), 'b3-db-'))
    expect(deviceKeyDbProblem(join(dir, 'claudeclaw.db'), me)).toContain('does not exist')
  })

  it('the CLI settles it BEFORE it touches authorized_keys, and only when it will issue a key', () => {
    const src = readFileSync(join(process.cwd(), 'scripts/remote-access-enroll.ts'), 'utf8')
    const check = src.indexOf('deviceKeyDbProblem(join(STORE_DIR, DB_FILENAME)')
    const enroll = src.indexOf('await enrollAuthorizedKey(')
    expect(check).toBeGreaterThan(0)
    expect(enroll).toBeGreaterThan(check)
    expect(src.slice(check - 80, check)).toContain('args.includeDashboardToken')
  })
})
