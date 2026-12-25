// scripts/memoria-or.py, the memory guard (not an LLM, task flotta-memoria-or), run on a fake tree and a fake /proc:
// agent-pane.sh, daily-log.sh and curl are stand-ins. WHAT TURNS THIS RED: an agent stopped while its panel shows a
// turn, a running shell or a permission prompt; acrobot stopped at all; more than one stop per run; a stop with plenty
// of memory, or none under pressure (low MemAvailable, or a swap-in rate sustained over two runs, not one spike); a
// start before 10 continuous minutes above 2.5 GB, or of an agent it did not stop; a start that is fresh; the token on
// a command line; a dry run that calls the API or changes the list; a failed start of an agent somebody else started
// blocking the others; a container at its own limit on a host with free memory seen as "plenty"; its file cache counted
// as used; a second run working beside the first; an agent
// lost from the list because its stop, or the diary, did not answer in time; a silent panel that ends the run.
// And (2026-12-25, a jest froze the box): a panel stopped while a heavy run is there; an agent stopped before its own watcher
// had a round, or never when the watcher is dead or did not manage; marveen's own run left alive; a stopped run, a stopped
// agent or a lasting pressure without a Discord message, twice the same one, or one over the limits; a failed message lost;
// somebody's work stopped for a swap-in with room left; a refused stop asked again every minute, or hidden; an agent's file
// (a list for a word, a pipe, a link) that ends or holds up the round;
// a run longer than its limit; no minute line, or one file that grows for ever.
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = join(process.cwd(), 'scripts', 'memoria-or.py')
const root = mkdtempSync(join(tmpdir(), 'memoria-or-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const IDLE = '❯ \n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n'
const BUSY = '✻ Working… (12s · ↓ 300 tokens · esc to interrupt)\n'
const SHELL = '  1 shell still running\n  ⏵⏵ bypass permissions on\n'
// measured 2026-11-06 on a pane with a run_in_background shell
const BACKGROUND = '❯ \n  ⏵⏵ bypass permissions on · 1 shell · ← for agents\n'
const MODAL = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n'
const TOKEN = 'test-token-not-a-secret'

function tree(panes: Record<string, string>) {
  const dir = mkdtempSync(join(root, 'fa-'))
  for (const d of ['scripts/lib', 'store/tokens', 'panes', 'proc']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, 'store/tokens/acrobot.token'), `${TOKEN}\n`)
  for (const [agent, pane] of Object.entries(panes)) writeFileSync(join(dir, 'panes', agent), pane)
  const put = (name: string, body: string) => {
    writeFileSync(join(dir, 'scripts', name), body)
    chmodSync(join(dir, 'scripts', name), 0o755)
  }
  put('agent-pane.sh', `#!/usr/bin/env bash\n[ "$FAKE_SLOW" = "pane:$1" ] && exec sleep 5\n[ -f '${dir}/panes/'"$1" ] || exit 1\ncat '${dir}/panes/'"$1"\n`)
  put('daily-log.sh', `#!/usr/bin/env bash\n[ "$FAKE_SLOW" = daily ] && exec sleep 5\nprintf '%s|%s|%s\\n' "$1" "$2" "$3" >> '${dir}/daily.txt'\n`)
  put('lib/send-discord.sh', `discord_bot_token() { echo bot; }\nsend_discord_message() { [ -f '${dir}/discord-down' ] && { echo down >&2; return 1; }; printf '%s|%s\\0' "$2" "$3" >> '${dir}/discord.txt'; echo 1; }\n`)
  put('agent-msg.sh', `#!/usr/bin/env bash\nbody=$(cat)\n[ -f '${dir}/queue-down' ] && { echo 'FAIL no id' >&2; exit 1; }\nprintf '%s|%s|%s|%s\\0' "$1" "$2" "$3" "$body" >> '${dir}/acrobot.txt'\necho 'OK id=1'\n`)
  // the fake API: records the call (argv and the header read from stdin); a stop takes the agent's panel away, a start
  // brings back an idle one; FAKE_CODE overrides the answer
  put(
    'curl',
    `#!/usr/bin/env bash\nurl="\${@: -1}"\nhdr=$(cat)\nprintf '%s ## %s\\n' "$*" "$hdr" >> '${dir}/calls.txt'\n` +
      `agent=$(basename "$(dirname "$url")"); verb=$(basename "$url")\n` +
      `code="\${FAKE_CODE:-200}"\nif [ "$code" = 200 ]; then [ "$verb" = stop ] && rm -f '${dir}/panes/'"$agent"; [ "$verb" = start ] && printf '%s' '${IDLE}' > '${dir}/panes/'"$agent"; fi\n` +
      `[ "$FAKE_SLOW" = curl ] && exec sleep 5\nprintf '%s' "$code"\n`,
  )
  const run = (o: { availMb: number; now: number; pswpin?: number; dry?: boolean; code?: string; cgroup?: { max: string; currentMb: number; fileMb: number }; slow?: 'pane:korall' | 'curl' | 'daily'; procs?: Procs; limitS?: number; logBytes?: number; stuck?: boolean }) => {
    // without this file the guard would look at the real process table, and under the fake pressure stop this test run
    writeFileSync(join(dir, 'procs.json'), JSON.stringify(o.procs ?? {}))
    const cg = join(dir, 'cgroup')
    rmSync(cg, { recursive: true, force: true })
    if (o.cgroup) {
      mkdirSync(cg)
      writeFileSync(join(cg, 'memory.max'), `${o.cgroup.max}\n`)
      writeFileSync(join(cg, 'memory.current'), `${o.cgroup.currentMb * 1048576}\n`)
      writeFileSync(join(cg, 'memory.stat'), `anon 1\nfile ${o.cgroup.fileMb * 1048576}\nshmem 0\nslab_reclaimable 0\n`)
    }
    writeFileSync(join(dir, 'proc/meminfo'), `MemTotal:        8000000 kB\nMemAvailable:    ${o.availMb * 1024} kB\n`)
    writeFileSync(join(dir, 'proc/vmstat'), `pgpgin 1\npswpin ${o.pswpin ?? 0}\npswpout 0\n`)
    // stuck: no run can be stopped (a process no signal ends cannot be made here)
    const stuck = ['-c', 'import runpy,sys;sys.path.insert(0,sys.argv[1]);import nehez_futas;nehez_futas.stop=lambda r:False;runpy.run_path(sys.argv[1]+"/memoria-or.py",run_name="__main__")', join(process.cwd(), 'scripts')]
    return spawnSync('python3', o.stuck ? stuck : [SCRIPT], {
      timeout: 25_000, // a round that hangs is a red test, not a hanging one
      env: {
        ...process.env,
        MEMORIA_OR_ROOT: dir,
        MEMORIA_OR_MEMINFO: join(dir, 'proc/meminfo'),
        MEMORIA_OR_VMSTAT: join(dir, 'proc/vmstat'),
        MEMORIA_OR_CGROUP: cg,
        MEMORIA_OR_NOW: String(o.now),
        MEMORIA_OR_CURL: join(dir, 'scripts', 'curl'),
        MEMORIA_OR_DRY_RUN: o.dry ? 'on' : '',
        MEMORIA_OR_PROCS: join(dir, 'procs.json'),
        MEMORIA_OR_RUN_LIMIT_S: String(o.limitS ?? 20),
        MEMORIA_OR_NAPLO_BYTES: String(o.logBytes ?? ''),
        ALERT_DISCORD_CHANNEL_ID: '42',
        TZ: 'UTC',
        MEMORIA_OR_PANE_WAIT_S: '0.7',
        MEMORIA_OR_API_WAIT_S: '0.7',
        FAKE_SLOW: o.slow ?? '',
        FAKE_CODE: o.code ?? '200',
      },
      encoding: 'utf-8',
    })
  }
  const calls = () =>
    existsSync(join(dir, 'calls.txt')) ? readFileSync(join(dir, 'calls.txt'), 'utf-8').trim().split('\n') : []
  const verbs = () => calls().map((c) => c.split(' ## ')[0]!.split(' ').at(-1)!.replace('http://localhost:3420/api/agents/', ''))
  const daily = () => (existsSync(join(dir, 'daily.txt')) ? readFileSync(join(dir, 'daily.txt'), 'utf-8').trim().split('\n') : [])
  const stopped = () => JSON.parse(readFileSync(join(dir, 'store/memoria-or.state'), 'utf-8')).stopped
  const setPane = (agent: string, pane: string) => writeFileSync(join(dir, 'panes', agent), pane)
  const discord = () => (existsSync(join(dir, 'discord.txt')) ? readFileSync(join(dir, 'discord.txt'), 'utf-8').split('\0').filter(Boolean) : [])
  const acrobot = () => (existsSync(join(dir, 'acrobot.txt')) ? readFileSync(join(dir, 'acrobot.txt'), 'utf-8').split('\0').filter(Boolean) : [])
  // the agent's own watcher: its file, touched at `at`, with what it stopped
  const setWatcher = (agent: string, at: number, events: object[] = []) => {
    mkdirSync(join(dir, 'agents', agent), { recursive: true })
    const file = join(dir, 'agents', agent, '.nehez-futas-or.json')
    writeFileSync(file, JSON.stringify({ pid: 1, events }))
    utimesSync(file, at, at)
  }
  return { dir, run, calls, verbs, daily, stopped, setPane, discord, acrobot, setWatcher }
}
type Procs = { runs?: { agent: string | null; kind: string; mb: number }[]; own_pgids?: number[]; agents?: string[] }

const T0 = 1_793_960_000

describe('memoria-or', () => {
  it('MEMORIA-OR-STOP: under pressure one idle agent per run, lowest priority first; never a busy, modal or running-shell one, never acrobot', () => {
    const t = tree({ acrobot: IDLE, korall: BUSY, polip: MODAL, picasso: SHELL, barracuda: IDLE, murena: IDLE, nautilus: BACKGROUND })
    const first = t.run({ availMb: 800, now: T0 })
    t.run({ availMb: 700, now: T0 + 60 })
    expect(
      { code: first.status, verbs: t.verbs(), stopped: t.stopped(), daily: t.daily().length },
      'MEMORIA-OR-STOP',
    ).toEqual({ code: 0, verbs: ['barracuda/stop', 'murena/stop'], stopped: ['barracuda', 'murena'], daily: 2 })
    // the token went in on stdin, never on the command line
    expect(t.calls().every((c) => !c.split(' ## ')[0]!.includes(TOKEN) && c.split(' ## ')[1] === `Authorization: Bearer ${TOKEN}`), 'MEMORIA-OR-TOKEN').toBe(true)
    // nothing idle left (acrobot never counts): a third run stops nobody
    t.run({ availMb: 600, now: T0 + 120 })
    expect(t.verbs().length, 'MEMORIA-OR-NOTHING-LEFT').toBe(2)
  })

  it('MEMORIA-OR-START: only after 10 continuous minutes above 2.5 GB, one per run, highest priority first, only its own, not fresh', () => {
    const t = tree({ korall: IDLE, polip: IDLE, picasso: IDLE })
    t.run({ availMb: 500, now: T0 })
    t.run({ availMb: 500, now: T0 + 60 })
    expect(t.stopped(), 'MEMORIA-OR-START-SETUP').toEqual(['korall', 'polip'])
    // a dip below 2.5 GB restarts the clock
    t.run({ availMb: 3000, now: T0 + 120 })
    t.run({ availMb: 2000, now: T0 + 400 })
    t.run({ availMb: 3000, now: T0 + 460 })
    t.run({ availMb: 3000, now: T0 + 460 + 599 })
    expect(t.verbs(), 'MEMORIA-OR-START-WAIT').toEqual(['korall/stop', 'polip/stop'])
    t.run({ availMb: 3000, now: T0 + 460 + 600 })
    // the clock starts again after a start: no second start in the next minute, nor before 10 more minutes
    t.run({ availMb: 3000, now: T0 + 460 + 660 })
    t.run({ availMb: 3000, now: T0 + 460 + 1199 })
    expect(t.verbs(), 'MEMORIA-OR-START-ONE-PER-TEN').toEqual(['korall/stop', 'polip/stop', 'polip/start'])
    t.run({ availMb: 3000, now: T0 + 460 + 1200 })
    t.run({ availMb: 3000, now: T0 + 460 + 1260 })
    expect({ verbs: t.verbs(), stopped: t.stopped() }, 'MEMORIA-OR-START').toEqual({
      verbs: ['korall/stop', 'polip/stop', 'polip/start', 'korall/start'],
      stopped: [],
    })
    // the start body is the plain one: the agent continues its conversation
    expect(t.calls().filter((c) => c.includes('/start')).every((c) => c.includes('--data {}')), 'MEMORIA-OR-NOT-FRESH').toBe(true)
  })

  it('MEMORIA-OR-SWAP: a swap-in rate over 2500 pages/s on two runs in a row is pressure; one spike is not', () => {
    const t = tree({ korall: IDLE })
    t.run({ availMb: 2000, now: T0, pswpin: 0 })
    t.run({ availMb: 2000, now: T0 + 60, pswpin: 60 * 3000 })
    t.run({ availMb: 2000, now: T0 + 120, pswpin: 60 * 3000 + 60 * 100 })
    expect(t.verbs(), 'MEMORIA-OR-SWAP-SPIKE').toEqual([])
    t.run({ availMb: 2000, now: T0 + 180, pswpin: 60 * 3100 + 60 * 3000 })
    t.run({ availMb: 2000, now: T0 + 240, pswpin: 60 * 3100 + 60 * 6000 })
    expect(t.verbs(), 'MEMORIA-OR-SWAP').toEqual(['korall/stop'])
  })

  it('MEMORIA-OR-DRY: a dry run calls no API and leaves the list as it was', () => {
    const t = tree({ korall: IDLE })
    const out = t.run({ availMb: 500, now: T0, dry: true })
    expect({ calls: t.calls(), stopped: t.stopped(), said: out.stdout.includes('DRY RUN, stop korall') }, 'MEMORIA-OR-DRY').toEqual({
      calls: [],
      stopped: [],
      said: true,
    })
  })

  it('MEMORIA-OR-STARTED-BY-OTHERS: a failed start of an agent that is running again takes it off the list, and the next one goes on', () => {
    const t = tree({ korall: IDLE, polip: IDLE })
    t.run({ availMb: 500, now: T0 })
    t.run({ availMb: 500, now: T0 + 60 })
    // somebody started polip by hand; the API refuses a second start
    t.setPane('polip', IDLE)
    t.run({ availMb: 3000, now: T0 + 120 })
    t.run({ availMb: 3000, now: T0 + 720, code: '409' })
    expect(t.stopped(), 'MEMORIA-OR-STARTED-BY-OTHERS').toEqual(['korall'])
    t.run({ availMb: 3000, now: T0 + 780 })
    expect({ verbs: t.verbs(), stopped: t.stopped() }, 'MEMORIA-OR-STARTED-BY-OTHERS-NEXT').toEqual({
      verbs: ['korall/stop', 'polip/stop', 'polip/start', 'korall/start'],
      stopped: [],
    })
  })

  it('MEMORIA-OR-START-FAILING: an API that keeps refusing the start of a stopped agent is said once, at the fifth try, and the agent stays listed', () => {
    const t = tree({ korall: IDLE })
    t.run({ availMb: 500, now: T0 })
    // the day's messages about runs that did not die are used up: this one has its own
    const file = join(t.dir, 'store/memoria-or.state')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf-8')), alerts_sent: { kezi: Array.from({ length: 10 }, () => T0) } }))
    t.run({ availMb: 3000, now: T0 + 60 })
    for (let i = 0; i < 6; i++) t.run({ availMb: 3000, now: T0 + 660 + i * 60, code: '500' })
    expect(
      { starts: t.verbs().filter((v) => v.endsWith('/start')).length, stopped: t.stopped(), said: t.daily().filter((l) => l.includes('otodszor')).length, acrobot: t.acrobot() },
      'MEMORIA-OR-START-FAILING',
    ).toEqual({ starts: 6, stopped: ['korall'], said: 1, acrobot: ['acrobot|acrobot|-|🟠 Memória-őr: korall ágenst leállítottam, és a visszaindítása ötször nem sikerült. Percenként próbálom tovább, de nézd meg, miért nem indul.'] })
  })

  it('MEMORIA-OR-CONTAINER: the container at its own limit is pressure although the host has memory; its file cache is room, "max" is no limit', () => {
    const GB8 = String(8 * 1024 ** 3)
    const t = tree({ korall: IDLE })
    // full of file cache: given back when needed, not pressure
    t.run({ availMb: 9500, now: T0, cgroup: { max: GB8, currentMb: 8100, fileMb: 5000 } })
    t.run({ availMb: 9500, now: T0 + 60, cgroup: { max: 'max', currentMb: 8100, fileMb: 100 } })
    expect(t.verbs(), 'MEMORIA-OR-CONTAINER-CACHE').toEqual([])
    const out = t.run({ availMb: 9500, now: T0 + 120, cgroup: { max: GB8, currentMb: 8100, fileMb: 100 } })
    expect({ verbs: t.verbs(), said: out.stdout.includes('a kontener szabad memoriaja 192 MB') }, 'MEMORIA-OR-CONTAINER').toEqual({
      verbs: ['korall/stop'],
      said: true,
    })
  })

  it('MEMORIA-OR-ONE-RUN: a run beside a run that still works leaves without touching anything', async () => {
    const t = tree({ korall: IDLE })
    const lock = join(t.dir, 'store/memoria-or.state.lock')
    const holder = spawn('python3', ['-c', `import fcntl,time\nf=open(${JSON.stringify(lock)},"w")\nfcntl.flock(f,fcntl.LOCK_EX)\nprint("held",flush=True)\ntime.sleep(60)`])
    await new Promise((done) => holder.stdout.once('data', done))
    const out = t.run({ availMb: 500, now: T0 })
    holder.kill()
    expect({ code: out.status, verbs: t.verbs(), state: existsSync(join(t.dir, 'store/memoria-or.state')) }, 'MEMORIA-OR-ONE-RUN').toEqual({
      code: 0,
      verbs: [],
      state: false,
    })
  })

  it('MEMORIA-OR-SILENT-PANEL: a panel that does not answer is skipped and the next idle agent is stopped', () => {
    const t = tree({ korall: IDLE, polip: IDLE })
    const out = t.run({ availMb: 500, now: T0, slow: 'pane:korall' })
    expect({ code: out.status, verbs: t.verbs(), stopped: t.stopped() }, 'MEMORIA-OR-SILENT-PANEL').toEqual({
      code: 0,
      verbs: ['polip/stop'],
      stopped: ['polip'],
    })
  })

  it('MEMORIA-OR-LATE-STOP: a stop that happens but answers too late is on the list, and the agent comes back', () => {
    const t = tree({ korall: IDLE })
    const out = t.run({ availMb: 500, now: T0, slow: 'curl' })
    expect({ code: out.status, stopped: t.stopped() }, 'MEMORIA-OR-LATE-STOP').toEqual({ code: 0, stopped: ['korall'] })
    t.run({ availMb: 3000, now: T0 + 60 })
    t.run({ availMb: 3000, now: T0 + 660 })
    expect({ verbs: t.verbs(), stopped: t.stopped() }, 'MEMORIA-OR-LATE-STOP-BACK').toEqual({ verbs: ['korall/stop', 'korall/start'], stopped: [] })
  })

  it('MEMORIA-OR-SILENT-DIARY: a diary that does not answer does not lose who was stopped', () => {
    const t = tree({ korall: IDLE })
    const out = t.run({ availMb: 500, now: T0, slow: 'daily' })
    expect({ code: out.status, verbs: t.verbs(), stopped: t.stopped() }, 'MEMORIA-OR-SILENT-DIARY').toEqual({
      code: 0,
      verbs: ['korall/stop'],
      stopped: ['korall'],
    })
  })

  const JEST = { agent: 'nautilus', kind: 'jest', mb: 3000 }

  it('MEMORIA-OR-RUN-FIRST: with a heavy run about, no panel is stopped; its own watcher gets one round, then its agent is stopped although it works', () => {
    const t = tree({ korall: IDLE, nautilus: BUSY })
    const procs = { runs: [{ agent: 'murena', kind: 'tsc', mb: 700 }, JEST], agents: ['nautilus', 'murena'] }
    t.setWatcher('nautilus', T0)
    t.setWatcher('murena', T0)
    const first = t.run({ availMb: 500, now: T0, procs })
    expect({ verbs: t.verbs(), waits: first.stdout.includes('egy korig a sajat orere varok') }, 'MEMORIA-OR-RUN-FIRST-WAIT').toEqual({ verbs: [], waits: true })
    t.setWatcher('nautilus', T0 + 60)
    t.run({ availMb: 500, now: T0 + 60, procs })
    expect({ verbs: t.verbs(), stopped: t.stopped() }, 'MEMORIA-OR-RUN-FIRST').toEqual({ verbs: ['nautilus/stop'], stopped: ['nautilus'] })
    expect(t.discord(), 'MEMORIA-OR-RUN-FIRST-SAID').toHaveLength(1)
    expect(t.discord()[0]).toMatch(/^42\|🟠 Memória-őr: Leállítottam nautilus ágenst munka közben, mert a nehéz futása \(jest, 3000 MB\) miatt 500 MB/)
    // it comes back when the memory does
    t.run({ availMb: 3000, now: T0 + 120 })
    t.run({ availMb: 3000, now: T0 + 720 })
    expect(t.verbs(), 'MEMORIA-OR-RUN-FIRST-BACK').toEqual(['nautilus/stop', 'nautilus/start'])
  })

  it('MEMORIA-OR-RUN-SMALL: a run too small to matter does not stand before the idle agents', () => {
    const t = tree({ korall: IDLE })
    t.run({ availMb: 500, now: T0, procs: { runs: [{ ...JEST, mb: 300 }], agents: [] } })
    expect(t.verbs(), 'MEMORIA-OR-RUN-SMALL').toEqual(['korall/stop'])
  })

  it('MEMORIA-OR-WATCHER: an agent whose watcher is silent is named once, and beside a heavy run acrobot is told, not Discord, and it does not get the round', () => {
    const t = tree({ nautilus: BUSY })
    t.setWatcher('nautilus', T0 - 600)
    t.setWatcher('murena', T0)
    const calm = t.run({ availMb: 5000, now: T0, procs: { agents: ['nautilus', 'murena'] } })
    expect({ said: calm.stdout.includes('elo memoria-or nelkul: nautilus\n'), discord: t.discord() }, 'MEMORIA-OR-WATCHER-NAMED').toEqual({ said: true, discord: [] })
    t.setWatcher('murena', T0 + 60)
    expect(t.run({ availMb: 5000, now: T0 + 60, procs: { agents: ['nautilus', 'murena'] } }).stdout, 'MEMORIA-OR-WATCHER-ONCE').toBe('')
    t.run({ availMb: 500, now: T0 + 120, procs: { runs: [JEST], agents: ['nautilus'] } })
    expect(t.verbs(), 'MEMORIA-OR-WATCHER-NO-ROUND').toEqual(['nautilus/stop'])
    expect({ acrobot: t.acrobot().map((m) => m.split('.')[0]), discord: t.discord().filter((m) => m.includes('memória-őre')) }, 'MEMORIA-OR-WATCHER-ACROBOT').toEqual({
      acrobot: ['acrobot|acrobot|-|🟠 Memória-őr: nautilus nehéz futása mellett nem él a saját memória-őre'],
      discord: [],
    })
  })

  // 2026-12-25: nautilus made no Bash call after the rollout until 13:33, so its watcher was silent until then, and the message about it went out at 14:24, when the hour was over
  it('MEMORIA-OR-WATCHER-BACK: a silent watcher that came back meanwhile is not told; one that is still silent is, once an hour', () => {
    const t = tree({})
    const at = (minute: number, silent: boolean) => {
      t.setWatcher('nautilus', T0 + minute * 60 - (silent ? 600 : 0))
      t.run({ availMb: 5000, now: T0 + minute * 60, procs: { runs: [JEST], agents: ['nautilus'] } })
    }
    for (const [minute, silent] of [[0, true], [8, true], [11, false], [61, false]] as const) at(minute, silent)
    expect(t.acrobot(), 'MEMORIA-OR-WATCHER-BACK').toHaveLength(1)
    at(62, true)
    expect(t.acrobot(), 'MEMORIA-OR-WATCHER-STILL').toHaveLength(2)
    expect(t.discord(), 'MEMORIA-OR-WATCHER-NOT-DISCORD').toEqual([])
  })

  it('MEMORIA-OR-WATCHER-EACH: the hour is each agent\'s own: another silent watcher is told in it', () => {
    const t = tree({})
    const at = (minute: number, agents: string[]) => t.run({ availMb: 5000, now: T0 + minute * 60, procs: { runs: agents.map((agent) => ({ ...JEST, agent })), agents } })
    at(0, ['nautilus'])
    at(10, ['nautilus', 'murena'])
    at(20, ['nautilus', 'murena'])
    expect(t.acrobot().map((m) => m.split('Memória-őr: ')[1]!.split(' ')[0]), 'MEMORIA-OR-WATCHER-EACH').toEqual(['nautilus', 'murena'])
  })

  it('MEMORIA-OR-QUEUE-DOWN: what acrobot cannot be told for five minutes goes to Discord once, and says so; acrobot gets it when the queue is back', () => {
    const t = tree({ korall: BUSY })
    writeFileSync(join(t.dir, 'queue-down'), '')
    const at = (minute: number, availMb = 500) => t.run({ availMb, now: T0 + minute * 60 })
    for (let i = 0; i < 7; i++) at(i) // the first try is in the third minute
    expect(t.discord(), 'MEMORIA-OR-QUEUE-DOWN-EARLY').toEqual([])
    for (let i = 7; i < 12; i++) at(i)
    expect(t.discord(), 'MEMORIA-OR-QUEUE-DOWN').toHaveLength(1)
    expect(t.discord()[0]!.split('\n').at(-1), 'MEMORIA-OR-QUEUE-DOWN-SAID').toBe('Acrobot most nem érhető el, ezért jön ide.')
    expect(t.discord()[0], 'MEMORIA-OR-QUEUE-DOWN-NOT-SURE').not.toContain('nincs teendőd')
    rmSync(join(t.dir, 'queue-down'))
    at(12, 5000)
    expect({ acrobot: t.acrobot().length, discord: t.discord().length }, 'MEMORIA-OR-QUEUE-BACK').toEqual({ acrobot: 1, discord: 1 })
    expect(t.acrobot()[0], 'MEMORIA-OR-QUEUE-BACK-ALL').toContain('Ezen kívül még 4 ilyen eset volt.')
    // a later failure has its own five minutes
    writeFileSync(join(t.dir, 'queue-down'), '')
    for (let i = 80; i < 84; i++) at(i)
    expect(t.discord(), 'MEMORIA-OR-QUEUE-DOWN-ANEW').toHaveLength(1)
  }, 20_000)

  it('MEMORIA-OR-QUEUE-DOWN-ONCE: what is said once is on Discord once, however long the queue is down', () => {
    const t = tree({})
    writeFileSync(join(t.dir, 'store/memoria-or.state'), JSON.stringify({ alerts: [{ cause: 'indul', text: 'korall ágens nem indul', t: T0 }] }))
    writeFileSync(join(t.dir, 'queue-down'), '')
    for (const minute of [0, 5, 6, 12, 20]) t.run({ availMb: 5000, now: T0 + minute * 60 })
    rmSync(join(t.dir, 'queue-down'))
    t.run({ availMb: 5000, now: T0 + 1260 })
    expect({ discord: t.discord().length, acrobot: t.acrobot().length }, 'MEMORIA-OR-QUEUE-DOWN-ONCE').toEqual({ discord: 1, acrobot: 1 })
  })

  it('MEMORIA-OR-ONCE-KEPT: what is said once waits its turn, whatever comes every minute and whatever used up its own limit', () => {
    const t = tree({ korall: BUSY })
    const file = join(t.dir, 'store/memoria-or.state')
    const every = Array.from({ length: 60 }, (_, i) => ({ cause: 'nyomas', text: `Fogy ${i}`, t: T0 - 60 + i }))
    const hands = Array.from({ length: 10 }, (_, i) => T0 - 7000 + i * 600)
    writeFileSync(file, JSON.stringify({ alerts: [{ cause: 'indul', text: 'korall ágens nem indul', t: T0 - 90 }, ...every], alerts_sent: { kezi: hands, nyomas: [T0 - 60] } }))
    writeFileSync(join(t.dir, 'queue-down'), '')
    t.run({ availMb: 5000, now: T0 })
    rmSync(join(t.dir, 'queue-down'))
    t.run({ availMb: 5000, now: T0 + 60 })
    expect(t.acrobot(), 'MEMORIA-OR-ONCE-KEPT').toEqual([expect.stringContaining('korall ágens nem indul')])
  })

  it('MEMORIA-OR-STANDING: an agent that stands for half an hour between the two limits is told once; one that runs again is not', () => {
    const t = tree({ korall: IDLE, polip: IDLE })
    t.run({ availMb: 500, now: T0 })
    t.run({ availMb: 500, now: T0 + 60 })
    for (const minute of [2, 15, 29]) t.run({ availMb: 1800, now: T0 + minute * 60, procs: { agents: ['polip'] } })
    expect(t.acrobot(), 'MEMORIA-OR-STANDING-EARLY').toEqual([])
    for (const minute of [31, 40, 70]) t.run({ availMb: 1800, now: T0 + minute * 60, procs: { agents: ['polip'] } })
    expect(t.acrobot(), 'MEMORIA-OR-STANDING').toEqual([
      'acrobot|acrobot|-|🟠 Memória-őr: korall ágenst leállítottam, és 31 perce áll. Most 1800 MB szabad, magamtól csak 2560 MB fölött indítom vissza. Ha kell a munkája, indítsd el kézzel.',
    ])
    // stopped again after a start: its half hour is new
    t.run({ availMb: 3000, now: T0 + 4260 })
    t.run({ availMb: 3000, now: T0 + 4860 })
    t.run({ availMb: 3000, now: T0 + 5460 })
    expect(t.stopped(), 'MEMORIA-OR-STANDING-BACK').toEqual([])
    t.run({ availMb: 500, now: T0 + 5520 })
    t.run({ availMb: 1800, now: T0 + 5580 })
    expect(t.acrobot(), 'MEMORIA-OR-STANDING-ANEW').toHaveLength(1)
    t.run({ availMb: 1800, now: T0 + 5520 + 1800 })
    expect(t.acrobot(), 'MEMORIA-OR-STANDING-AGAIN').toHaveLength(2)
  })

  it('MEMORIA-OR-EVENTS: what an agent\'s watcher stopped goes to Discord once, within the limits; only known words of the agent\'s file go out', () => {
    const t = tree({})
    const ev = (id: number, more: object = {}) => ({ id, why: 'nyomas', kind: 'jest', mb: 1802, free_mb: 900, done: true, ...more })
    t.setWatcher('nautilus', T0, [ev(T0 - 9000), ev(T0 - 5)])
    t.run({ availMb: 5000, now: T0, procs: { agents: ['nautilus'] } })
    t.run({ availMb: 5000, now: T0 + 60, procs: { agents: ['nautilus'] } })
    expect(t.discord(), 'MEMORIA-OR-EVENTS').toEqual(['42|🟠 Memória-őr: Leállítottam nautilus nehéz futását (jest, 1802 MB). A flotta konténerében 900 MB szabad memória maradt.\nNeked nincs teendőd.'])
    // two more inside five minutes wait, and then go out in one message, with the time they happened
    const late = new Date((T0 + 120) * 1000).toISOString().slice(11, 16)
    t.setWatcher('nautilus', T0 + 60, [ev(T0 - 5), ev(T0 + 70, { kind: '@everyone <x>', mb: 'sok' }), ev(T0 + 80, { why: 'arva' }), ev(T0 + 81, { kind: 'tsc', mb: 700, done: false })])
    t.run({ availMb: 5000, now: T0 + 120, procs: { agents: ['nautilus'] } })
    expect(t.discord(), 'MEMORIA-OR-EVENTS-GAP').toHaveLength(1)
    t.run({ availMb: 5000, now: T0 + 360, procs: { agents: ['nautilus'] } })
    expect(t.discord().slice(1), 'MEMORIA-OR-EVENTS-TOGETHER').toEqual([
      `42|🟠 Memória-őr: (${late}) Leállítottam nautilus nehéz futását (futás, ? MB). A flotta konténerében 900 MB szabad memória maradt.\n` +
        `(${late}) Leállítottam nautilus nehéz futását (jest, 1802 MB). nautilus már nem futott, de a futása ottmaradt.\nNeked nincs teendőd.`,
    ])
    // the one that did not die is not said to be stopped: it goes to acrobot alone, at once
    expect(t.acrobot(), 'MEMORIA-OR-EVENTS-HAND').toEqual(['acrobot|acrobot|-|🟠 Memória-őr: Nem tudtam leállítani nautilus nehéz futását (tsc, 700 MB). A flotta konténerében 900 MB szabad memória maradt. Nem halt meg minden folyamata: nézd meg, és állítsd le kézzel.'])
    expect(t.discord().join(''), 'MEMORIA-OR-EVENTS-DASH').not.toMatch(/—|–| -- /)
  })

  it('MEMORIA-OR-ALERT-LIMITS: a message that did not get through is sent again; at most ten a day, and the last one says so', () => {
    const t = tree({})
    const ev = (id: number) => ({ id, why: 'nyomas', kind: 'tsc', mb: 900, free_mb: 800, done: true })
    writeFileSync(join(t.dir, 'discord-down'), '')
    t.setWatcher('murena', T0, [ev(T0)])
    const out = t.run({ availMb: 5000, now: T0 })
    expect({ sent: t.discord().length, said: out.stdout.includes('tried again next minute') }, 'MEMORIA-OR-ALERT-FAILED').toEqual({ sent: 0, said: true })
    rmSync(join(t.dir, 'discord-down'))
    t.run({ availMb: 5000, now: T0 + 60 })
    expect(t.discord(), 'MEMORIA-OR-ALERT-AGAIN').toHaveLength(1)
    for (let i = 1; i <= 12; i++) {
      t.setWatcher('murena', T0, [ev(T0 + i * 600)])
      t.run({ availMb: 5000, now: T0 + i * 600 })
    }
    expect({ sent: t.discord().length, last: t.discord().at(-1)!.endsWith('Erről ma több üzenetet nem küldök, a többi a naplóban van.\nNeked nincs teendőd.') }, 'MEMORIA-OR-ALERT-DAY').toEqual({ sent: 10, last: true })
  }, 30_000)

  it('MEMORIA-OR-LASTING: pressure with nothing to stop is said after three minutes, then not again for an hour', () => {
    const t = tree({ korall: BUSY })
    for (let i = 0; i < 2; i++) t.run({ availMb: 500, now: T0 + i * 60 })
    expect(t.acrobot(), 'MEMORIA-OR-LASTING-EARLY').toEqual([])
    // the queue is down in the third minute: the message is not lost
    writeFileSync(join(t.dir, 'queue-down'), '')
    expect(t.run({ availMb: 500, now: T0 + 120 }).stdout, 'MEMORIA-OR-LASTING-FAILED').toContain('acrobot was not told, tried again next minute')
    rmSync(join(t.dir, 'queue-down'))
    for (let i = 3; i < 6; i++) t.run({ availMb: 500, now: T0 + i * 60 })
    expect(t.acrobot().map((m) => m.slice(0, 80)), 'MEMORIA-OR-LASTING').toEqual(['acrobot|acrobot|-|🟠 Memória-őr: Fogy a flotta memóriája: 3 perce tart, most 500'])
    expect(t.discord(), 'MEMORIA-OR-LASTING-NOT-DISCORD').toEqual([])
  })

  // a test run that is killed cleans nothing up, so a stand-in ends by itself within the half minute; the rest is ended here
  const standIns: ChildProcess[] = []
  const ownRun = (script: string, before = '') => {
    const child = spawn('bash', ['-c', `${before}node '${script}'; sleep 5`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    standIns.push(child)
    return child
  }
  afterEach(() => {
    for (const child of standIns.splice(0))
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // gone already
      }
  })

  // a run inside futtat has no group the guard may stop: it is known by its own process then
  it.each([['in its own group', false], ['inside futtat', true]])('MEMORIA-OR-OWN-STUCK: own runs %s that nothing ends are tried once each, then the idle agents come, and what is said names them', async (_name, inFuttat) => {
    const t = tree({ korall: BUSY, polip: IDLE })
    writeFileSync(join(t.dir, 'futtat.py'), 'import subprocess,sys\nsubprocess.run(sys.argv[1:])\n')
    const start = async (mb: number) => {
      const at = join(t.dir, `${mb}`, 'jest.js')
      mkdirSync(join(t.dir, `${mb}`))
      writeFileSync(at, `const b = Buffer.alloc(${mb} * 1048576, 1); console.log(process.pid); setTimeout(() => b.length, 30_000)`)
      const child = ownRun(at, inFuttat ? `python3 '${join(t.dir, 'futtat.py')}' ` : '')
      const pid = await new Promise((done) => child.stdout!.once('data', (d) => done(String(d).trim())))
      return { group: child.pid!, number: inFuttat ? pid : child.pid! }
    }
    const both = [await start(580), await start(530)]
    const round = (i: number) => t.run({ availMb: 500, now: T0 + i * 60, procs: { own_pgids: both.map((r) => r.group) }, stuck: true }).stdout
    const tried = [0, 1].map((i) => round(i).includes('Nem halt meg minden folyamata'))
    expect({ tried, verbs: t.verbs() }, 'MEMORIA-OR-OWN-STUCK-EACH').toEqual({ tried: [true, true], verbs: [] })
    const later = [2, 3].map((i) => round(i).includes('Nem halt meg minden folyamata'))
    expect({ later, verbs: t.verbs() }, 'MEMORIA-OR-OWN-STUCK').toEqual({ later: [false, false], verbs: ['polip/stop'] })
    const said = t.acrobot().join('\n')
    expect({ hand: /Nem tudtam leállítani a fő ágens nehéz futását \(jest, \d+ MB, a fő ágens futása: \d+\)/.test(said), discord: t.discord().join('').includes('nehéz futását') }, 'MEMORIA-OR-OWN-STUCK-HAND').toEqual({ hand: true, discord: false })
    for (const { number } of both) expect(said, 'MEMORIA-OR-OWN-STUCK-SAID').toContain(`a fő ágens futása: ${number}`)
  }, 25_000)

  it('MEMORIA-OR-OWN-RUN: the main agent\'s own heavy run is stopped here, script and all', async () => {
    const t = tree({ korall: IDLE })
    const at = join(t.dir, 'jest.js')
    writeFileSync(at, 'const b = Buffer.alloc(600 * 1048576, 1); console.log("kesz", b.length); setTimeout(() => {}, 30_000)')
    const child = ownRun(at)
    await new Promise((done) => child.stdout!.once('data', done))
    // a script that went on would end by itself, with a code: it has to die of a signal
    const ended = new Promise((done) => child.once('exit', (_code, signal) => done(signal)))
    t.run({ availMb: 500, now: T0, procs: { own_pgids: [child.pid!] } })
    expect(await ended, 'MEMORIA-OR-OWN-RUN-SCRIPT').toBe('SIGTERM')
    expect({ verbs: t.verbs(), said: t.discord().length, whose: t.discord()[0]!.includes('a fő ágens nehéz futását (jest, ') }, 'MEMORIA-OR-OWN-RUN').toEqual({ verbs: [], said: 1, whose: true })
  }, 20_000)

  it('MEMORIA-OR-SWAP-ONLY: a lasting swap-in with room left stops no run and no working agent, only an idle one', () => {
    const t = tree({ korall: IDLE, nautilus: BUSY })
    const procs = { runs: [{ agent: null, kind: 'tsc', mb: 4000 }, JEST], agents: ['nautilus'] }
    for (let i = 0; i < 7; i++) {
      t.setWatcher('nautilus', T0 + i * 60)
      t.run({ availMb: 3000, now: T0 + i * 60, pswpin: i * 60 * 3000, procs })
    }
    expect(t.verbs(), 'MEMORIA-OR-SWAP-ONLY').toEqual(['korall/stop'])
    const said = [...t.discord(), ...t.acrobot()].join('\n')
    expect(said, 'MEMORIA-OR-SWAP-ONLY-SAID').toMatch(/Leállítottam korall ágenst, mert tétlen volt, és a gép erősen lapoz \(swap\)\./)
    expect(said).toMatch(/Erősen lapoz a gép \(swap\): 3 perce tart, közben 3000 MB szabad, és nincs mit leállítanom/)
    expect(said).not.toContain('szabad memória maradt')
  })

  it('MEMORIA-OR-REFUSED: a refused stop is not asked again, the idle agents come next, and a pressure nobody could help is said', () => {
    const t = tree({ korall: IDLE, polip: IDLE, nautilus: BUSY })
    const procs = { runs: [JEST], agents: [] }
    for (let i = 0; i < 3; i++) t.run({ availMb: 500, now: T0 + i * 60, procs, code: '400' })
    // the first round is its own watcher's
    expect(t.verbs(), 'MEMORIA-OR-REFUSED').toEqual(['nautilus/stop', 'korall/stop'])
    expect({ acrobot: t.acrobot().length, discord: t.discord() }, 'MEMORIA-OR-REFUSED-SAID').toEqual({ acrobot: 1, discord: [] })
    expect(t.acrobot()[0]).toMatch(/3 perce tart, most 500 MB szabad, és a leállítás nem sikerült \(korall, nautilus\)/)
    t.run({ availMb: 500, now: T0 + 180, procs })
    expect({ verbs: t.verbs().slice(2), stopped: t.stopped() }, 'MEMORIA-OR-REFUSED-NEXT').toEqual({ verbs: ['polip/stop'], stopped: ['polip'] })
    // ten minutes later the owner of the run is asked again
    t.run({ availMb: 500, now: T0 + 60 + 660, procs })
    t.run({ availMb: 500, now: T0 + 60 + 720, procs })
    expect(t.verbs().at(-1), 'MEMORIA-OR-REFUSED-AGAIN').toBe('nautilus/stop')
  })

  it("MEMORIA-OR-BAD-FILE: nothing in an agent's file ends or holds up the round; the others are heard and the pressure is handled", () => {
    const t = tree({ korall: IDLE })
    const ev = (id: number, more: object = {}) => ({ id, why: 'nyomas', kind: 'jest', mb: 900, free_mb: 800, done: true, ...more })
    const at = (agent: string) => join(t.dir, 'agents', agent, '.nehez-futas-or.json')
    const good = join(t.dir, 'masik.json')
    writeFileSync(good, JSON.stringify({ events: [ev(T0 - 3, { mb: 777 })] }))
    for (const a of ['polip', 'picasso', 'barracuda', 'x']) mkdirSync(join(t.dir, 'agents', a), { recursive: true })
    spawnSync('mkfifo', [at('polip')])
    symlinkSync(good, at('picasso'))
    writeFileSync(at('barracuda'), `{"events": [${' '.repeat(70_000)}]}`)
    writeFileSync(at('x'), '[1, 2]')
    t.setWatcher('murena', T0, [ev(T0 - 2, { kind: ['jest'], mb: { x: 1 }, free_mb: true })])
    t.setWatcher('nautilus', T0, [ev(T0 - 1), { id: 'x' }, 7] as object[])
    const out = t.run({ availMb: 500, now: T0, procs: { agents: ['polip', 'picasso', 'barracuda', 'x', 'murena', 'nautilus'] } })
    expect({ code: out.status, verbs: t.verbs(), err: out.stderr }, 'MEMORIA-OR-BAD-FILE').toEqual({ code: 0, verbs: ['korall/stop'], err: '' })
    expect(out.stdout, 'MEMORIA-OR-BAD-FILE-NAMED').toContain('elo memoria-or nelkul: barracuda, picasso, polip, x\n')
    const said = t.discord().join('\n')
    expect(said).toContain('nautilus nehéz futását (jest, 900 MB)')
    expect(said).toContain('murena nehéz futását (futás, ? MB). A flotta konténerében ? MB')
    expect(said).not.toContain('777')
  })

  it('MEMORIA-OR-TIME-LIMIT: silent panels do not carry a run over its limit, and the next run asks them last', () => {
    const t = tree({ korall: IDLE, polip: IDLE })
    const from = Date.now()
    t.run({ availMb: 500, now: T0, slow: 'pane:korall', limitS: 1 })
    expect(Date.now() - from, 'MEMORIA-OR-TIME-LIMIT').toBeLessThan(3000)
    expect(t.verbs(), 'MEMORIA-OR-TIME-LIMIT-NONE').toEqual([])
    t.run({ availMb: 500, now: T0 + 60, slow: 'pane:korall', limitS: 1 })
    expect(t.verbs(), 'MEMORIA-OR-ASKED-LAST').toEqual(['polip/stop'])
  })

  it('MEMORIA-OR-MINUTE-LINE: one line a minute, calm or not, and the file is turned over at its size', () => {
    const t = tree({})
    const log = join(t.dir, 'store/memoria-naplo.log')
    t.run({ availMb: 5000, now: T0, cgroup: { max: String(8 * 1024 ** 3), currentMb: 6000, fileMb: 0 } })
    t.run({ availMb: 500, now: T0 + 60 })
    const lines = readFileSync(log, 'utf-8').trim().split('\n')
    expect(lines, 'MEMORIA-OR-MINUTE-LINE').toHaveLength(2)
    expect(lines[0]).toMatch(/szabad 2192 MB \(a kontener szabad memoriaja\) \| gep szabad 5000 MB \| kontener 6000\/8192 MB/)
    t.run({ availMb: 5000, now: T0 + 120, logBytes: 10 })
    expect({ now: readFileSync(log, 'utf-8').trim().split('\n').length, old: statSync(`${log}.1`).size > 0 }, 'MEMORIA-OR-MINUTE-TURN').toEqual({ now: 1, old: true })
  })
})
