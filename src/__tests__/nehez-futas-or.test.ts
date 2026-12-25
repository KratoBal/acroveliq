// scripts/nehez-futas-or.py and scripts/nehez_futas.py: an agent's own watcher (task flotta-memoria-or; a jest started from a
// script file froze the box on 2026-12-25). Real processes, a pretended free memory. WHAT TURNS THIS RED: a run that fills
// the memory left alive, or its script going on; a run stopped with room left, or for one low reading, or although it is
// small; a program that only names a tool taken for one; claude, tmux, an MCP server or this watcher stopped; a run that
// ignores SIGTERM left alive; futtat's own run stopped before futtat's watchdog had its turn; a run left over by a stopped
// agent; two watchers of one user; a watcher without a sign of life, or with one while it is blind, or one that outlives its agent or any of its
// three files' old version; a tool that a shell started in its own place taken for the shell.
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = mkdtempSync(join(tmpdir(), 'nehez-or-'))
const started: ChildProcess[] = []
const endGroup = (p: ChildProcess) => {
  try {
    process.kill(-p.pid!, 'SIGKILL')
  } catch {
    // gone already
  }
}
afterAll(() => {
  started.forEach(endGroup)
  rmSync(root, { recursive: true, force: true })
})
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
const until = async (is: () => boolean, ms = 8000) => {
  for (const from = Date.now(); Date.now() - from < ms; await wait(50)) if (is()) return true
  return false
}
const alive = (pid: number) => {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf-8'))
  } catch {
    return false
  }
}

const HOLD = 'const b=Buffer.alloc((+process.env.MB||80)*1048576,1);process.env.DEAF&&process.on("SIGTERM",()=>{});console.log(process.pid);setTimeout(()=>process.exit(b.length&&0),60000)'

function world() {
  const dir = mkdtempSync(join(root, 'v-'))
  for (const d of ['home', 'cg', 'scripts']) mkdirSync(join(dir, d))
  for (const f of ['nehez-futas-or.py', 'nehez_futas.py', 'kontener_memoria.py']) copyFileSync(join(process.cwd(), 'scripts', f), join(dir, 'scripts', f))
  // the tools: node programs under the tools' own names, each holding memory
  for (const f of ['jest.js', 'tsc.js', 'szerver.js', 'futtat.py']) writeFileSync(join(dir, f), HOLD)
  writeFileSync(join(dir, 'futtat.py'), 'import subprocess,sys\nsys.exit(subprocess.run(sys.argv[1:]).returncode)\n')
  const free = (mb: number) => {
    writeFileSync(join(dir, 'm'), `MemAvailable: ${mb * 1024} kB\n`)
    renameSync(join(dir, 'm'), join(dir, 'meminfo'))
  }
  free(5000)
  const run = async (command: string, env: Record<string, string> = {}) => {
    const child = spawn('bash', ['-c', command], { detached: true, cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } })
    started.push(child)
    const line = await new Promise<string>((done) => child.stdout!.once('data', (d) => done(String(d))))
    return { child, tool: Number(line.split('\n')[0]), group: child.pid! }
  }
  const guard = (groups: number[], env: Record<string, string> = {}) => {
    // a test run that is killed cleans nothing up: every stand-in, and this watcher, ends by itself within a minute
    const child = spawn('timeout', ['-k', '1', '60', 'python3', join(dir, 'scripts/nehez-futas-or.py')], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        NEHEZ_OR_DIR: join(dir, 'home'),
        NEHEZ_OR_MEMINFO: join(dir, 'meminfo'),
        NEHEZ_OR_CGROUP: join(dir, 'cg'),
        NEHEZ_OR_INTERVAL_S: '0.1',
        NEHEZ_OR_HEARTBEAT_S: '0.3',
        NEHEZ_OR_GONE_S: '3600',
        NEHEZ_OR_RUN_MB: '50',
        NEHEZ_OR_PGIDS: groups.join(',') || '1',
        ...env,
      },
    })
    started.push(child)
    return child
  }
  const file = join(dir, 'home/.nehez-futas-or.json')
  const events = () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf-8')).events as Record<string, unknown>[]) : [])
  return { dir, free, run, guard, events, file }
}

describe('nehez-futas-or', () => {
  it('NEHEZ-OR-KINDS: only the program itself counts as a tool, not a command line that names one', () => {
    const cases: [string[], string][] = [
      [['node', '/x/node_modules/jest/bin/jest.js'], 'jest'],
      [['/usr/bin/node', '--experimental-vm-modules', '--import', 'tsx', '/x/node_modules/.bin/jest', '--silent'], 'jest'],
      [['node', '/x/node_modules/jest-worker/build/workers/processChild.js'], 'jest'],
      [['node (vitest 3)'], 'vitest'],
      [['node', '/x/node_modules/vitest/vitest.mjs', 'run'], 'vitest'],
      [['node', '/x/node_modules/typescript/lib/tsc.js', '-p', '.'], 'tsc'],
      [['node', '/x/node_modules/.bin/next', 'build'], 'next build'],
      [['/x/node_modules/turbo-linux-64/bin/turbo', 'run', 'test'], 'turbo'],
      [['node', '/x/node_modules/.bin/next', 'dev'], ''],
      [['node', '/x/node_modules/.bin/../@medusajs/cli/cli.js', 'build'], 'medusa build'],
      [['node', '/x/node_modules/@medusajs/cli/cli.js', 'develop'], ''],
      [['bash', '-c', 'npx jest --silent'], ''],
      [['grep', 'jest'], ''],
      [['node', '/x/mcp-server.js', 'jest'], ''],
      [['/etc/fleet-pane/conf/claude/2.1.353/claude', '--continue'], ''],
      [['python3', '/home/marveen/marveen/scripts/futtat.py', 'run', '--', 'npx', 'jest'], 'futtat'],
      [['python3', '-I', '/x/nehez-futas-or.py'], 'watcher'],
    ]
    const out = spawnSync('python3', ['-c', 'import sys,json;sys.path.insert(0,"scripts");import nehez_futas as n;print(json.dumps([n.classify(a) for a in json.load(sys.stdin)]))'], {
      input: JSON.stringify(cases.map(([argv]) => argv)),
      encoding: 'utf-8',
    })
    expect(JSON.parse(out.stdout), 'NEHEZ-OR-KINDS').toEqual(cases.map(([, kind]) => kind))
  })

  it('NEHEZ-OR-SAME-PLACE: a tool a shell runs in its own place is seen, however old the shell is; a program known already is not asked again', () => {
    const code = `
import sys, json
sys.path.insert(0, "scripts")
import nehez_futas as n
asked = []
k = n.Kinds(lambda pid: asked.append(pid) or ["node", "/x/tsc.js"])
P = lambda comm: {7: n.Process(7, 1, 7, 0, 1, comm, 1)}  # started with the machine
print(json.dumps([[k.of(P(c))[7] for c in ("bash", "bash", "node", "node", "MainThread")], len(asked)]))`
    expect(JSON.parse(spawnSync('python3', ['-c', code], { encoding: 'utf-8' }).stdout), 'NEHEZ-OR-SAME-PLACE').toEqual([['', '', 'tsc', 'tsc', 'tsc'], 2])
  })

  it('NEHEZ-OR-STOP: the largest run is stopped with its whole script when the room is gone; a smaller run and other programs stay', async () => {
    const w = world()
    const big = await w.run(`node jest.js; echo tovabb > '${w.dir}/tovabb'`, { MB: '200' })
    const small = await w.run('node tsc.js; true', { MB: '60' })
    const server = await w.run('node szerver.js; true', { MB: '300' })
    const guard = w.guard([big.group, small.group, server.group])
    await wait(800)
    expect(alive(big.tool), 'NEHEZ-OR-ROOM-LEFT').toBe(true)
    w.free(900)
    expect(await until(() => !alive(big.tool) && w.events().length > 0), 'NEHEZ-OR-STOP').toBe(true)
    w.free(5000)
    await wait(300)
    expect({ small: alive(small.tool), server: alive(server.tool), wentOn: existsSync(join(w.dir, 'tovabb')) }, 'NEHEZ-OR-STOP-ONLY').toEqual({ small: true, server: true, wentOn: false })
    const e = w.events()
    expect(e.map(({ why, kind, free_mb, in_futtat, done }) => ({ why, kind, free_mb, in_futtat, done })), 'NEHEZ-OR-STOP-WRITTEN').toEqual([
      { why: 'nyomas', kind: 'jest', free_mb: 900, in_futtat: false, done: true },
    ])
    expect(e[0]!.mb as number).toBeGreaterThan(200)
    endGroup(guard)
  }, 20_000)

  it('NEHEZ-OR-LEAVE: a run under the size, and one low reading, stop nothing', async () => {
    const w = world()
    const run = await w.run('node jest.js; true', { MB: '60' })
    w.guard([run.group], { NEHEZ_OR_RUN_MB: '500' })
    w.free(500)
    await wait(1200)
    expect(alive(run.tool), 'NEHEZ-OR-SMALL').toBe(true)
    const w2 = world()
    const run2 = await w2.run('node jest.js; true')
    w2.guard([run2.group], { NEHEZ_OR_INTERVAL_S: '0.6' })
    await wait(900)
    w2.free(500)
    await wait(500)
    w2.free(5000)
    await wait(900)
    expect(alive(run2.tool), 'NEHEZ-OR-ONE-READING').toBe(true)
  }, 20_000)

  it('NEHEZ-OR-DEAF: a run that ignores SIGTERM is killed after the short wait', async () => {
    const w = world()
    const run = await w.run('node jest.js; true', { DEAF: '1' })
    w.guard([run.group])
    w.free(500)
    expect(await until(() => w.events().length > 0, 12_000), 'NEHEZ-OR-DEAF').toBe(true)
    expect({ alive: alive(run.tool), done: w.events()[0]!.done }, 'NEHEZ-OR-DEAF-DONE').toEqual({ alive: false, done: true })
  }, 20_000)

  it('NEHEZ-OR-PROTECTED: with claude or a tmux in the group only the tool goes, and never they', async () => {
    const w = world()
    // a program is known by its name in the process table, which is the name of the file it was started as
    symlinkSync(process.execPath, join(w.dir, 'claude'))
    writeFileSync(join(w.dir, 'agens.js'), `const c=require('child_process').spawn('node',['jest.js'],{stdio:['ignore','pipe','ignore']});c.stdout.once('data',d=>process.stdout.write(d));setTimeout(()=>{},60000)`)
    const run = await w.run('exec ./claude agens.js')
    expect(readFileSync(`/proc/${run.group}/comm`, 'utf-8').trim(), 'the stand-in carries the name').toBe('claude')
    w.guard([run.group])
    w.free(500)
    expect(await until(() => !alive(run.tool)), 'NEHEZ-OR-PROTECTED').toBe(true)
    await wait(500)
    expect(alive(run.group), 'NEHEZ-OR-PROTECTED-CLAUDE').toBe(true)
  }, 20_000)

  it('NEHEZ-OR-RUNNER: a run inside futtat gets more time, and futtat itself lives to report it', async () => {
    const w = world()
    const run = await w.run(`python3 futtat.py node jest.js; echo $? > '${w.dir}/kod'`)
    w.guard([run.group], { NEHEZ_OR_INTERVAL_S: '0.4' })
    w.free(500)
    await wait(1400)
    expect(alive(run.tool), 'NEHEZ-OR-RUNNER-WAITS').toBe(true)
    expect(await until(() => existsSync(join(w.dir, 'kod')) && w.events().length > 0), 'NEHEZ-OR-RUNNER').toBe(true)
    expect({ alive: alive(run.tool), runner: w.events()[0]!.in_futtat }, 'NEHEZ-OR-RUNNER-MARKED').toEqual({ alive: false, runner: true })
  }, 20_000)

  it('NEHEZ-OR-ORPHAN: when the agent is gone, its leftover run goes too, and then the watcher', async () => {
    const w = world()
    const run = await w.run('node jest.js; true')
    const guard = w.guard([run.group], { NEHEZ_OR_AGENT_COMM: 'nincs-ilyen', NEHEZ_OR_GONE_S: '0.8' })
    expect(await until(() => !alive(run.tool) && !alive(guard.pid!)), 'NEHEZ-OR-ORPHAN').toBe(true)
    expect(w.events().map((e) => e.why), 'NEHEZ-OR-ORPHAN-WHY').toEqual(['arva'])
  }, 20_000)

  it('NEHEZ-OR-ONE: one watcher for a user; it shows that it lives, and ends when its file changed', async () => {
    const w = world()
    const first = w.guard([])
    expect(await until(() => existsSync(w.file)), 'NEHEZ-OR-ONE-FILE').toBe(true)
    const second = w.guard([])
    expect(await until(() => !alive(second.pid!)), 'NEHEZ-OR-ONE').toBe(true)
    expect(alive(first.pid!), 'NEHEZ-OR-ONE-FIRST').toBe(true)
    utimesSync(w.file, 1000, 1000)
    expect(await until(() => statSync(w.file).mtimeMs > 1_000_000_000), 'NEHEZ-OR-SIGN').toBe(true)
    // without a number for the free memory it guards nothing, so it must not look alive
    rmSync(join(w.dir, 'meminfo'))
    await wait(300)
    utimesSync(w.file, 1000, 1000)
    await wait(900)
    expect({ alive: alive(first.pid!), sign: statSync(w.file).mtimeMs }, 'NEHEZ-OR-BLIND').toEqual({ alive: true, sign: 1_000_000 })
    let running = first
    for (const f of ['nehez-futas-or.py', 'nehez_futas.py', 'kontener_memoria.py']) {
      utimesSync(join(w.dir, 'scripts', f), 1000, 1000)
      expect(await until(() => !alive(running.pid!)), `NEHEZ-OR-NEW-VERSION ${f}`).toBe(true)
      running = w.guard([])
      await wait(400)
      expect(alive(running.pid!), 'NEHEZ-OR-NEW-VERSION-RUNS').toBe(true)
    }
  }, 20_000)

  it('NEHEZ-OR-GATE: a Bash call starts the watcher if there is none, starts no second one, and is not held up or changed by it', async () => {
    const w = world()
    mkdirSync(join(w.dir, 'scripts/hooks'))
    for (const f of ['heavy-run-gate.py', 'deny-normalizing-gate.py']) copyFileSync(join(process.cwd(), 'scripts/hooks', f), join(w.dir, 'scripts/hooks', f))
    const env = { ...process.env, NEHEZ_OR_DIR: join(w.dir, 'home'), NEHEZ_OR_MEMINFO: join(w.dir, 'meminfo'), NEHEZ_OR_CGROUP: join(w.dir, 'cg'), NEHEZ_OR_PGIDS: '1', NEHEZ_OR_AGENT_COMM: 'nincs-ilyen', NEHEZ_OR_INTERVAL_S: '0.1', NEHEZ_OR_GONE_S: '3' }
    const call = (command: string, tool = 'Bash', more = {}) => spawnSync('python3', [join(w.dir, 'scripts/hooks/heavy-run-gate.py')], { input: JSON.stringify({ tool_name: tool, tool_input: { command } }), encoding: 'utf-8', env: { ...env, ...more } })
    const pid = () => JSON.parse(readFileSync(w.file, 'utf-8')).pid as number
    call('x', 'Read')
    await wait(400)
    expect(existsSync(w.file), 'NEHEZ-OR-GATE-BASH-ONLY').toBe(false)
    const from = Date.now()
    const first = call('git status')
    expect({ code: first.status, out: first.stdout + first.stderr, quick: Date.now() - from < 1500 }, 'NEHEZ-OR-GATE-QUIET').toEqual({ code: 0, out: '', quick: true })
    expect(await until(() => existsSync(w.file)), 'NEHEZ-OR-GATE').toBe(true)
    const one = pid()
    expect(alive(one), 'NEHEZ-OR-GATE-ALIVE').toBe(true)
    // while it runs the call starts no process at all: a stand-in in its place would leave a mark
    const mark = join(w.dir, 'masodik')
    writeFileSync(join(w.dir, 'scripts/nehez-futas-or.py'), `open(${JSON.stringify(mark)}, 'w')\n`)
    expect(call('npx tsc').stdout, 'NEHEZ-OR-GATE-STILL-DENIES').toContain('deny')
    await wait(400)
    expect({ pid: pid(), alive: alive(one), second: existsSync(mark) }, 'NEHEZ-OR-GATE-ONE').toEqual({ pid: one, alive: true, second: false })
    // it ends with its agent, and a folder it cannot use does not touch the call
    expect(await until(() => !alive(one)), 'NEHEZ-OR-GATE-END').toBe(true)
    expect(call('git status', 'Bash', { NEHEZ_OR_DIR: '/nincs-ilyen' }).status, 'NEHEZ-OR-GATE-FAIL-OPEN').toBe(0)
  }, 20_000)
})
