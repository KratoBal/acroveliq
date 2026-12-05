// The three production checks' shared environment names (acrobot 66689): OS_FLOTTA_BASE and OS_FLOTTA_JELSZO, neutral, for the loyalty, the
// Wallet and the recommendation check alike. The old OS_HUSEGPONT_* names are still read until every caller has moved, the new one first.
// WHAT TURNS THIS RED: a script that ignores the new names, one that no longer reads the old ones, or one where the old name wins over the
// new; a script that reads the address and the password from different generations (the new address with the old password, or back).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPTS = ['os-husegpont-ellenor.py', 'os-wallet-egeszseg-ellenor.py', 'os-ajanlas-ellenor.py']
const DEAD = 'http://127.0.0.1:1'

describe('the shared environment names of the production checks', () => {
  const root = mkdtempSync(join(tmpdir(), 'os-flotta-env-'))
  const newPassword = join(root, 'uj')
  const oldPassword = join(root, 'regi')
  const logins: string[] = []
  let server: Server
  let base = ''

  beforeAll(async () => {
    writeFileSync(newPassword, 'uj-jelszo\n')
    writeFileSync(oldPassword, 'regi-jelszo\n')
    // logs the login's password and answers every read with 404: the script stops with exit 2, after it has shown where it went
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        if (req.method === 'POST' && req.url === '/auth/login/password') {
          logins.push(JSON.parse(body).password)
          res.writeHead(201, { 'Set-Cookie': 'acropora_session=s1; Path=/', 'Content-Type': 'application/json' })
          res.end('{}')
          return
        }
        res.writeHead(404)
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => {
    server.close()
    rmSync(root, { recursive: true, force: true })
  })

  /** Runs one script with ONLY the given names set (the inherited ones removed), and returns the passwords the stand-in server saw. */
  const run = (script: string, names: Record<string, string>) =>
    new Promise<string[]>((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const key of ['OS_FLOTTA_BASE', 'OS_FLOTTA_JELSZO', 'OS_HUSEGPONT_BASE', 'OS_HUSEGPONT_JELSZO']) delete env[key]
      logins.length = 0
      execFile('python3', ['-B', join(process.cwd(), 'scripts', script)], { env: { ...env, ...names } }, () => resolve([...logins]))
    })

  for (const script of SCRIPTS) {
    it(`${script}: the new names are read`, async () => {
      expect(await run(script, { OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: newPassword })).toEqual(['uj-jelszo'])
    })

    it(`${script}: the old names are still read`, async () => {
      expect(await run(script, { OS_HUSEGPONT_BASE: base, OS_HUSEGPONT_JELSZO: oldPassword })).toEqual(['regi-jelszo'])
    })

    it(`${script}: with both set the new names win, the address and the password alike`, async () => {
      expect(
        await run(script, { OS_FLOTTA_BASE: base, OS_FLOTTA_JELSZO: newPassword, OS_HUSEGPONT_BASE: DEAD, OS_HUSEGPONT_JELSZO: oldPassword }),
      ).toEqual(['uj-jelszo'])
    })
  }
})
