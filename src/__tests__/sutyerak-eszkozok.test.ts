// Sutyerak without its tools (card bb05b3dd): the real gateway (sutyerak/gateway.py) over HTTP with a stand-in `claude`, and the daily question
// (scripts/sutyerak-or.py) against a stand-in OS. WHAT TURNS THIS RED: a run without its tools reaches the employee with any of its text, or
// with the general sentence; acrobot is not told, or is told at every question, or of a run that died of something else; a healthy run is
// refused; the daily question calls it good when the answer is an error, empty, holds a written-out tool call, or no OS reading of that very
// thread stands behind it; an answer that breaks off, or a fault of the script itself, ends it without a message; it speaks at the first failure, or not at all after two; an unsent message ends like a sent one.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = process.cwd()
const TOOLS = ['mcp__sutyerak__acrobot_atadas', 'mcp__sutyerak__os_endpoints', 'mcp__sutyerak__os_get']
const FELBE = 'a kapcsolat a valasz kozben szakad meg'
const XML = '<invoke name="mcp__sutyerak__os_get">'
let dir = ''
let child: ChildProcess | undefined
let server: Server | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sutyerak-'))
})
afterEach(async () => {
  child?.kill('SIGKILL')
  child = undefined
  if (server) await new Promise((done) => server!.close(done))
  server = undefined
  rmSync(dir, { recursive: true, force: true })
})
const script = (path: string, text: string) => {
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}
/** A stand-in for agent-msg.sh: what it was given lands in `uzenetek`. */
const messenger = (path: string) =>
  script(path, `#!/bin/bash\n[ -e "${dir}/msg-rossz" ] && exit 1\necho "== $1 $2" >>"${dir}/uzenetek"; cat >>"${dir}/uzenetek"\n`)
const told = () => (existsSync(join(dir, 'uzenetek')) ? readFileSync(join(dir, 'uzenetek'), 'utf-8') : '')
const until = async (ready: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await ready()) return
    await new Promise((done) => setTimeout(done, 50))
  }
  throw new Error('nem kovetkezett be')
}

describe('gateway.py', () => {
  /** Starts the real gateway in a copy of its tree; `events` is what the stand-in model prints. */
  const start = async (events: unknown[]) => {
    const root = join(dir, 'root')
    mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
    mkdirSync(join(dir, 'bin'))
    cpSync(join(REPO, 'sutyerak'), join(root, 'sutyerak'), { recursive: true })
    cpSync(join(REPO, 'scripts', 'lib', 'dashboard_token.py'), join(root, 'scripts', 'lib', 'dashboard_token.py'))
    messenger(join(root, 'scripts', 'agent-msg.sh'))
    writeFileSync(join(dir, 'events'), events.map((e) => JSON.stringify(e)).join('\n') + '\n')
    script(join(dir, 'bin', 'claude'), `#!/bin/bash\necho "Warning: MCP server blocked by enterprise policy: sutyerak" >&2\ncat "${dir}/events"\n`)
    writeFileSync(join(dir, 'secret'), 'titok')
    const free = createServer().listen(0, '127.0.0.1')
    await new Promise((done) => free.once('listening', done))
    const port = (free.address() as AddressInfo).port
    await new Promise((done) => free.close(done))
    child = spawn('python3', ['-B', join(root, 'sutyerak', 'gateway.py')], {
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        SUTYERAK_STATE: join(dir, 'state'),
        SUTYERAK_PORT: String(port),
        SUTYERAK_SECRET_FILE: join(dir, 'secret'),
        SUTYERAK_OAUTH_FILE: join(dir, 'secret'),
      },
      stdio: 'ignore',
    })
    await until(() => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false))
    return async () => {
      const r = await fetch(`http://127.0.0.1:${port}/ask`, {
        method: 'POST',
        headers: { Authorization: 'Bearer titok' },
        body: JSON.stringify({ token: 'x', user: { id: 'u1', name: 'n' }, question: 'Hány nyitott hibajegy van?' }),
      })
      return (await r.text()).trim().split('\n').map((line) => JSON.parse(line))
    }
  }
  const run = (tools: string[], text: string) => [
    { type: 'system', subtype: 'init', tools },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } },
    { type: 'result', result: text, num_turns: 1 },
  ]

  it('with its tools: the answer goes through, and nobody is told anything', async () => {
    const ask = await start(run(TOOLS, 'Négy.'))
    expect((await ask()).slice(1)).toEqual([
      { type: 'text', delta: 'Négy.' },
      { type: 'done', answer: 'Négy.', durationMs: expect.any(Number), toolCalls: 0 },
    ])
    expect(told()).toBe('')
  })

  it('without its tools: one plain sentence and nothing of the text; acrobot is told why, once for two questions', async () => {
    const ask = await start(run([], XML))
    const sentence = { type: 'error', message: 'Sutyerák most nem éri el az Acropora OS adatait, ezért nem tud válaszolni. Próbáld meg később.' }
    expect((await ask()).slice(1)).toEqual([sentence])
    await until(() => told().includes('Részlet'))
    expect((await ask()).slice(1)).toEqual([sentence])
    await new Promise((done) => setTimeout(done, 500))
    expect(told().split('== acrobot acrobot').length - 1).toBe(1)
    expect(told()).toContain('servers: none; ')
    expect(told()).toContain('blocked by enterprise policy: sutyerak')
  })

  it('a tool server that did not start in time: acrobot is told that it failed, not only the list of allowed servers', async () => {
    const [init, ...rest] = run([], 'Négy.')
    const ask = await start([{ ...init, mcp_servers: [{ name: 'sutyerak', status: 'failed' }] }, ...rest])
    await ask()
    await until(() => told().includes('Részlet'))
    expect(told()).toContain('servers: sutyerak: failed; ')
    expect(told()).toContain('os_read_mcp.py elindul-e')
  })

  it('one tool missing, or a run that never says what it got: the same', async () => {
    const ask = await start(run(TOOLS.slice(0, 2), 'Négy.'))
    expect((await ask()).slice(1)).toEqual([expect.objectContaining({ type: 'error', message: expect.stringContaining('nem éri el') })])
    writeFileSync(join(dir, 'events'), run(TOOLS, 'Négy.').slice(1).map((e) => JSON.stringify(e)).join('\n'))
    expect((await ask()).at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('nem éri el') })
  })

  it('a run that dies before it says anything (a session that cannot be resumed): the general sentence, and nobody is told of tools', async () => {
    const ask = await start([])
    expect((await ask()).slice(1)).toEqual([{ type: 'error', message: 'Sutyerák most nem tud válaszolni.' }])
    await new Promise((done) => setTimeout(done, 500))
    expect(told()).toBe('')
  })
})

describe('sutyerak-or.py', () => {
  /** One run against a stand-in OS; `answers` are the streams of the first and the second question. */
  const run = async (answers: (unknown[] | number)[], log: unknown[], args: string[] = []) => {
    const seen: { path: string; auth?: string; body: string }[] = []
    let turn = 0
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (part) => (body += part))
      req.on('end', () => {
        seen.push({ path: req.url!, auth: req.headers.authorization, body })
        if (req.url === '/auth/mobile/login/password') return res.end(JSON.stringify({ token: 'munkamenet' }))
        if (req.url !== '/assistant/ask') return res.end('{}')
        const answer = answers[Math.min(turn++, answers.length - 1)]!
        if (typeof answer === 'number') return res.writeHead(answer).end('{}')
        if (answer[0] === FELBE) {
          res.writeHead(200, answer[1] === 'hossz' ? { 'content-length': '500' } : {}).write('{"type":"thread"')
          return setTimeout(() => res.destroy(), 100)
        }
        res.end(answer.map((e) => JSON.stringify(e)).join('\n') + '\n')
      })
    }).listen(0, '127.0.0.1')
    await new Promise((done) => server!.once('listening', done))
    writeFileSync(join(dir, 'jelszo'), 'jelszo-titok')
    writeFileSync(join(dir, 'tools.jsonl'), log.map((e) => JSON.stringify(e)).join('\n') + '\n')
    messenger(join(dir, 'msg.sh'))
    const proc = spawn('python3', [join(REPO, 'scripts', 'sutyerak-or.py'), ...args], {
      env: {
        ...process.env,
        OS_FLOTTA_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        OS_FLOTTA_JELSZO: join(dir, 'jelszo'),
        SUTYERAK_OR_NAPLO: join(dir, 'tools.jsonl'),
        SUTYERAK_OR_MSG: join(dir, 'msg.sh'),
        SUTYERAK_OR_VAR: '1',
      },
    })
    let out = ''
    proc.stdout.on('data', (part) => (out += part))
    proc.stderr.on('data', (part) => (out += part))
    const code = await new Promise((done) => proc.once('close', done))
    return { code, out, seen, asked: seen.filter((r) => r.path === '/assistant/ask').length }
  }
  const good = (answer = 'Négy nyitott hibajegy van.') => [
    { type: 'thread', threadId: 't1', new: true },
    { type: 'text', delta: answer },
    { type: 'done', answer, durationMs: 1, toolCalls: 1 },
  ]
  const reading = { thread: 't1', tool: 'os_get', path: '/service/tickets', status: 200 }

  it('a real answer: silent, asked once with the session, and the session is closed', async () => {
    const r = await run([good()], [reading])
    expect(r).toMatchObject({ code: 0, asked: 1, out: expect.stringContaining('RENDBEN: valódi válasz jött, 1 OS-olvasással') })
    expect(r.seen.map((s) => [s.path, s.auth])).toEqual([
      ['/auth/mobile/login/password', undefined],
      ['/assistant/ask', 'Bearer munkamenet'],
      ['/auth/logout', 'Bearer munkamenet'],
    ])
    expect(told()).toBe('')
  })

  const other = { ...reading, thread: 't2', path: '/service/tickets/t1' }
  it.each([
    ['the sentence of a run without tools', [{ type: 'thread', threadId: 't1' }, { type: 'error', message: 'Sutyerák most nem éri el' }], [reading], 'hibamondat jött: Sutyerák most nem éri el'],
    ['a tool call written out', good(XML), [reading], 'kiírt eszközhívás'],
    ['an empty answer', good(' '), [reading], 'üres válasz'],
    ['an answer with no OS reading behind it', good(), [other], 'olvasások: nincs'],
    ['an answer after a refused reading', good(), [{ ...reading, status: 401 }, other], 'olvasások: [401]'],
    ['an answer after a catalogue search only', good(), [{ ...reading, tool: 'os_endpoints' }], 'olvasások: nincs'],
    ['the OS refuses', 503, [reading], '/assistant/ask: HTTP 503'],
    ['the answer breaks off, in chunks', [FELBE], [reading], '/assistant/ask: IncompleteRead'],
    ['the answer breaks off, its length was told', [FELBE, 'hossz'], [reading], '/assistant/ask: IncompleteRead'],
    ['a fault nobody thought of (a line of another shape in the tool log)', good(), [['t1']], 'váratlan hiba az őrben (AttributeError)'],
  ])('%s, twice: acrobot is told both reasons', async (_name, answer, log, why) => {
    const r = await run([answer], log)
    expect(r).toMatchObject({ code: 1, asked: 2 })
    expect(told()).toContain('== acrobot acrobot\n[SUTYERAK-OR]')
    expect(told().split(why).length - 1).toBe(2)
    expect(told() + r.out).not.toMatch(/jelszo-titok|munkamenet/)
  })

  it('one failure and then a real answer: silent', async () => {
    expect(await run([503, good()], [reading])).toMatchObject({ code: 0, asked: 2 })
    expect(told()).toBe('')
  })

  it('the message does not go out: another exit code, and the log says it', async () => {
    writeFileSync(join(dir, 'msg-rossz'), '')
    expect(await run([503], [])).toMatchObject({ code: 2, out: expect.stringContaining('AZ ÜZENET NEM MENT KI') })
  })

  it('--nem-kuld only prints', async () => {
    expect(await run([503], [], ['--nem-kuld'])).toMatchObject({ code: 1, out: expect.stringContaining('[SUTYERAK-OR]') })
    expect(told()).toBe('')
  })
})
