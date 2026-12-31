// scripts/szamla-kapu-ejjel.sh, the night run of the billing UI gate before the 05:30 production release (card 8397a6af, acrobot 82012).
// WHAT TURNS THIS RED: a tick that runs the gate when the release does not need it, while the test is being deployed, on a test whose web
// and API differ, a second time on a commit it was red on, a fourth time in a night, or after the last start time; a red, a cut or a
// missing run that is not told to acrobot, or a green one that is; the outcome read from the exit code instead of the page; an older green
// page taken for this run's; a run the test moved under counted as a fault, or its red step not told; a red run that left the API or the
// web dead taken for a move; the last warning lost because the 04:50 run ended after 05:00; --nez writing or running anything.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const root = mkdtempSync(join(tmpdir(), 'szamla-ejjel-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const S = 'a'.repeat(40)
const P = 'b'.repeat(40)
const S2 = 'c'.repeat(40)
const GH = 'api.github.com/repos/KratoBal/acropora-os'
const APPS = ['vrjxxwffsxytstq8oepgbhii', 'euxxmlqstutswmh2daml80ut', '6sbolw7oedo5sdffhpswdoyt', 'vuxtvlowb1i7lqdybubb37nj']
const BILLING = [{ filename: 'apps/api/src/billing/x.ts' }]
const DONE = 'dep1|finished|webhook|2026-12-25 01:00:00|2026-12-25 01:05:00\n'
const page = (commit: string, more: object = {}) => ({ commit, started_at: '2020-12-25T01:00:00.000Z', finished_at: '2020-12-25T01:08:00.000Z', total: 110, failed: [], green: true, reasons: [], ...more })

type World = {
  ora?: string
  mod?: string
  eles?: string
  web?: string
  api?: string | null
  files?: object[] | null // of P..S; null: no answer from GitHub
  lap?: object
  telepites?: string | null // what the storefront's deployments say; null: ssh fails
  // the gate's stand-in: green | red | cut (dies before its end) | dead (does not start: the old page stays) | busy (its lock is taken) | moves (the test moves on, then red)
  // | deploys (a deployment comes and goes, then red; the clock says 05:02) | api-dead, web-dead (red, and its /health is empty after it)
  // | dead-deploying (the API's /health is empty, a deployment runs) | silent-green (exit 1 with a green page, as on step 9.3)
  kapu?: 'green' | 'red' | 'cut' | 'dead' | 'busy' | 'moves' | 'deploys' | 'api-dead' | 'web-dead' | 'dead-deploying' | 'silent-green'
  naplo?: string[] // the night's lines before the tick: "<outcome> <commit>"
  zar?: boolean // the heavy lock is held by someone else
  bongeszo?: boolean
}

let n = 0
/** One world, and as many ticks in it as asked: each overrides the world's fields. */
const night = (...ticks: World[]) => {
  const dir = join(root, `ej-${(n += 1)}`)
  const file = (rel: string, body: string, mode = 0o644) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body, { mode })
  }
  const net = (rel: string, body: unknown) => file(`net/${rel}/_body`, JSON.stringify(body))
  for (const f of ['szamla-kapu-ejjel.sh', 'futtat.sh', 'futtat.py', 'lib/szamla_kapu.py', 'lib/compare_teljes.py', 'lib/szamla-itelet.sh', 'lib/github-token.sh', 'host/known_hosts'])
    file(`scripts/${f}`, readFileSync(join(process.cwd(), 'scripts', f), 'utf-8'))
  file('scripts/agent-msg.sh', `cat >> '${dir}/msgs.txt'\necho "== $1 $2" >> '${dir}/msgs.txt'\n`)
  file('scripts/szamla-ui/kapu.mjs', `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
const how = readFileSync('${dir}/kapu.txt', 'utf8'), ki = process.env.SZAMLA_KAPU_KI
appendFileSync('${dir}/ran.txt', how + ' ' + process.env.SZAMLA_KAPU_BONGESZO + '\\n')
if (how === 'busy') process.exit(75)
if (how === 'dead') process.exit(1)
const lap = { commit: null, started_at: new Date().toISOString(), finished_at: null, failed: [], green: false, reasons: ['félbeszakadt'], folder: ki + '/futasok/x' }
const ir = (m) => writeFileSync(ki + '/utolso-kapu.json', JSON.stringify({ ...lap, ...m }))
ir({})
if (how === 'cut') process.kill(process.pid, 'SIGKILL')
if (how === 'moves') for (const h of ['api-', '']) writeFileSync('${dir}/net/' + h + 'staging.acropora.hu/health/_body', JSON.stringify({ application: { commit: '${S2}' } }))
if (how === 'deploys') writeFileSync('${dir}/dep/${APPS[2]}', 'dep2|finished|webhook|x|y\\n${DONE.trim()}\\n')
const halott = (h) => writeFileSync('${dir}/net/' + h + '/health/_body', '')
if (how === 'api-dead' || how === 'dead-deploying') halott('api-staging.acropora.hu')
if (how === 'web-dead') halott('staging.acropora.hu')
if (how === 'dead-deploying') writeFileSync('${dir}/dep/${APPS[0]}', 'dep2|in_progress|webhook|x|\\n${DONE.trim()}\\n')
if (how === 'deploys') writeFileSync('${dir}/ora.txt', '0502')
const vege = { commit: '${S}', finished_at: new Date().toISOString() }
if (how.endsWith('green')) { ir({ ...vege, green: true, reasons: [] }); process.exit(how === 'green' ? 0 : 1) }
ir({ ...vege, reasons: ['piros: 1'], failed: ['4.2 a sztorno', '9.3 KÖRNYEZET: a teszt-fiók'], known_environment_failures: ['9.3'] })
process.exit(1)
`)
  file('bin/curl', `#!/usr/bin/env bash\nfor a in "$@"; do u=$a; done\nf='${dir}/net/'$(printf '%s' "\${u#*://}" | sed 's/?.*//')/_body\n[ -f "$f" ] && cat "$f"\nexit 0\n`, 0o755)
  file('bin/ssh', `#!/usr/bin/env bash\nfor a in "$@"; do u=$a; done\ncat '${dir}/dep/'"$u"\n`, 0o755)
  file('bin/sudo', '#!/usr/bin/env bash\necho fake-gh-token\n', 0o755)
  file('hashes.txt', `${'0'.repeat(64)} 12\n`)
  const ki = join(dir, 'ki')
  mkdirSync(ki)
  const today = spawnSync('date', ['+%F'], { encoding: 'utf-8' }).stdout.trim()
  const ejFile = join(ki, `ejszaka-${today}.txt`)
  const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf-8') : '')
  const env: NodeJS.ProcessEnv = {
    ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, SZAMLA_EJJEL_KI: ki, SZAMLA_EJJEL_ZAR_MAX: '1', FUTTAT_CGROUP: join(dir, 'nincs'),
    FUTTAT_LOG_ROOT: join(dir, 'logs'), FUTTAT_SECRET_HASHES: join(dir, 'hashes.txt'), FUTTAT_GROUP: 'nincs-ilyen-csoport', FUTTAT_NEHEZ_ZAR: join(dir, 'nehez.lock'),
  }
  for (const k of ['FUTTAT_LENYOMAT_NEM_KOTELEZO', 'FLOTTA_NEHEZ_ZAR_TARTVA', 'FLEET_GITHUB_APP', 'FUTTAT_NEHEZ_ZAR_MAX_MP']) delete env[k]
  let w: World = {}
  return ticks.map((tick) => {
    const first = Object.keys(w).length === 0
    w = { ora: '0230', kapu: 'green', files: BILLING, telepites: DONE, bongeszo: true, ...w, ...tick }
    // only what the tick itself says is set again: what the run before it moved stays moved
    if (first || 'api' in tick) net('api-staging.acropora.hu/health', { application: { commit: w.api === undefined ? S : w.api } })
    if (first || 'web' in tick) net('staging.acropora.hu/health', { application: { commit: w.web ?? S } })
    if (first || 'eles' in tick) net('api.acropora.hu/health', { application: { commit: w.eles ?? P } })
    for (const s of [S, S2]) net(`${GH}/compare/${P}...${s}`, w.files ? { status: 'ahead', behind_by: 0, files: w.files, commits: [] } : { message: 'Not Found' })
    if (first || 'telepites' in tick) {
      for (const a of APPS) file(`dep/${a}`, DONE)
      if (w.telepites === null) rmSync(join(dir, 'dep', APPS[2]!))
      else file(`dep/${APPS[2]}`, w.telepites!)
    }
    if (tick.lap) file('ki/utolso-kapu.json', JSON.stringify(tick.lap))
    if (tick.naplo) file(`ki/ejszaka-${today}.txt`, tick.naplo.map((l) => `02:00:00 ${l}\n`).join(''))
    if (w.bongeszo) file('ki/bongeszo/node_modules/@playwright/test/index.mjs', '')
    file('kapu.txt', w.kapu!)
    file('ora.txt', w.ora!)
    file('nehez.lock', '')
    for (const f of ['msgs.txt', 'ran.txt']) rmSync(join(dir, f), { force: true })
    const before = read(ejFile)
    const cmd = ['bash', join(dir, 'scripts', 'szamla-kapu-ejjel.sh'), ...(tick.mod ? [tick.mod] : [])]
    const argv = tick.zar ? ['flock', join(dir, 'nehez.lock'), ...cmd] : cmd
    const r = spawnSync(argv[0]!, argv.slice(1), { env: { ...env, SZAMLA_EJJEL_ORA: join(dir, 'ora.txt') }, encoding: 'utf-8' })
    const lines = r.stdout.trim().split('\n').map((l) => l.replace(/^\d{4}-\S+ \S+ /, ''))
    return {
      code: r.status,
      out: lines.join('\n') + r.stderr,
      last: lines.at(-1)!,
      ran: read(join(dir, 'ran.txt')).trim().split('\n').filter(Boolean).length,
      browser: read(join(dir, 'ran.txt')).trim().split(' ')[1]?.replace(dir, ''),
      msg: read(join(dir, 'msgs.txt')).replaceAll(dir, ''),
      added: read(ejFile).slice(before.length).trim().split('\n').filter(Boolean).map((l) => l.replace(/^\S+ /, '')),
    }
  })
}
const tick = (w: World) => night(w)[0]!
const brief = (r: ReturnType<typeof tick>) => ({ code: r.code, ran: r.ran, told: r.msg !== '', added: r.added })
const quiet = { code: 0, ran: 0, told: false, added: [] }

describe('szamla-kapu-ejjel.sh', () => {
  it('SZAMLA-EJJEL-NEM-KELL: nothing to release, no billing file, or a green page that speaks for S: no run', () => {
    const got = {
      same: tick({ eles: S }),
      noBilling: tick({ files: [{ filename: 'apps/api/src/integrations/ai-product-search/x.ts' }] }),
      covered: tick({ lap: page(S) }),
    }
    expect(Object.fromEntries(Object.entries(got).map(([k, r]) => [k, brief(r)])), 'SZAMLA-EJJEL-NEM-KELL').toEqual({ same: quiet, noBilling: quiet, covered: quiet })
  })

  it('SZAMLA-EJJEL-ZOLD: a needed run that ends green is logged, not told; the page decides, not the exit code; the next tick runs nothing', () => {
    const [run, next] = night({}, {})
    const exitOne = tick({ kapu: 'silent-green' })
    expect({ run: brief(run!), browser: run!.browser, next: brief(next!), exitOne: brief(exitOne), says: run!.last.startsWith(`ZOLD a teszt ${S.slice(0, 12)} commitjan`) }, 'SZAMLA-EJJEL-ZOLD').toEqual({
      run: { code: 0, ran: 1, told: false, added: [`indult ${S}`, `zold ${S}`] },
      browser: '/ki/bongeszo',
      next: quiet,
      exitOne: { code: 0, ran: 1, told: false, added: [`indult ${S}`, `zold ${S}`] },
      says: true,
    })
  })

  it('SZAMLA-EJJEL-PIROS: a red run is told once, with its steps, pictures and log, and never repeated on the same commit that night', () => {
    const [run, next, last, moved] = night({ kapu: 'red' }, { kapu: 'green' }, { ora: '0500' }, { ora: '0430', api: S2, web: S2 })
    expect(
      {
        run: brief(run!), next: brief(next!), last: brief(last!), otherCommit: moved!.ran,
        names: ['piros lepesek: 4.2 a sztorno', 'kepek: /ki/futasok/x', 'Naplo: /logs/acropora/', '--most', 'task: t-20261225-kiadas-szamla-kapu'].filter((x) => !run!.msg.includes(x)),
      },
      'SZAMLA-EJJEL-PIROS',
    ).toEqual({ run: { code: 1, ran: 1, told: true, added: [`indult ${S}`, `piros ${S}`, `uzenve ${S}`] }, next: quiet, last: quiet, otherCommit: 1, names: [] })
  })

  it('SZAMLA-EJJEL-FELBESZAKADT: a run without an end is told and not repeated, an old green page is not its result; a tick finds one that died with its script', () => {
    const [run, next] = night({ kapu: 'cut', lap: page('d'.repeat(40)) }, { kapu: 'green' })
    const [found, after] = night({ naplo: [`zold ${S2}`, `indult ${S}`] }, {})
    // the page still says green on this very commit, from an earlier run
    const dead = tick({ mod: '--most', kapu: 'dead', lap: page(S) })
    const told = tick({ naplo: [`indult ${S}`, `felbeszakadt ${S}`, `uzenve ${S}`] })
    expect({ run: brief(run!), next: brief(next!), found: brief(found!), after: brief(after!), told: brief(told), dead: brief(dead) }, 'SZAMLA-EJJEL-FELBESZAKADT').toEqual({
      run: { code: 1, ran: 1, told: true, added: [`indult ${S}`, `felbeszakadt ${S}`, `uzenve ${S}`] },
      next: quiet,
      found: { code: 0, ran: 0, told: true, added: [`felbeszakadt ${S}`, `uzenve ${S}`] },
      after: quiet,
      told: quiet,
      dead: { code: 1, ran: 1, told: true, added: [`indult ${S}`, `felbeszakadt ${S}`, `uzenve ${S}`] },
    })
  })

  it('SZAMLA-EJJEL-NYUGODT: a deployment queued or running, unreadable deployments, or a web on another commit: no run now', () => {
    const got = {
      running: tick({ telepites: `dep2|in_progress|webhook|x|\n${DONE}` }),
      queued: tick({ telepites: `${DONE}dep2|queued|webhook|x|\n` }),
      unreadable: tick({ telepites: null }),
      notRows: tick({ telepites: 'fleet-gate: elutasitva\n' }),
      web: tick({ web: S2 }),
      apiSilent: tick({ api: null }),
      noGithub: tick({ files: null }),
    }
    const failed = tick({ telepites: `dep2|failed|webhook|x|y\n${DONE}` })
    expect({ ...Object.fromEntries(Object.entries(got).map(([k, r]) => [k, brief(r)])), failedIsOver: failed.ran }, 'SZAMLA-EJJEL-NYUGODT').toEqual({
      ...Object.fromEntries(Object.keys(got).map((k) => [k, quiet])),
      failedIsOver: 1,
    })
  })

  it('SZAMLA-EJJEL-MOZDULT: a red run under which the test moved or was deployed is run again and its red step told; three runs are the most', () => {
    const [moves, again] = night({ kapu: 'moves' }, { kapu: 'green', files: BILLING })
    const [deploys, sameCommit] = night({ kapu: 'deploys' }, { kapu: 'green' })
    const says = (r: ReturnType<typeof tick>) => ['Lepesek: 4.2 a sztorno. Miert', 'utolso probaja'].map((x) => r.msg.includes(x))
    const third = tick({ naplo: [`indult ${S}`, `mozdult ${S}`, `indult ${S}`, `foglalt ${S}`, `indult ${S}`, `mozdult ${S}`] })
    const fourth = tick({ naplo: [`indult ${S}`, `mozdult ${S}`, `indult ${S}`, `mozdult ${S}`, `indult ${S}`, `mozdult ${S}`] })
    expect({ moves: brief(moves!), again: again!.ran, deploys: brief(deploys!), sameCommit: brief(sameCommit!), third: third.ran, fourth: brief(fourth), movesSays: says(moves!), deploysSays: says(deploys!) }, 'SZAMLA-EJJEL-MOZDULT').toEqual({
      moves: { code: 0, ran: 1, told: true, added: [`indult ${S}`, `mozdult ${S}`] },
      again: 1,
      deploys: { code: 0, ran: 1, told: true, added: [`indult ${S}`, `mozdult ${S}`, `uzenve ${S}`] },
      sameCommit: { code: 0, ran: 1, told: false, added: [`indult ${S}`, `zold ${S}`] },
      third: 1,
      movesSays: [true, false],
      deploysSays: [true, true], // it ended after 05:00: no tick is left
      fourth: quiet,
    })
  })

  it('SZAMLA-EJJEL-HALOTT: a red run that leaves the API or the web without an answer stays red and is told; with a deployment running it moved', () => {
    const red = { code: 1, ran: 1, told: true, added: [`indult ${S}`, `piros ${S}`, `uzenve ${S}`] }
    expect(
      { api: brief(tick({ kapu: 'api-dead' })), web: brief(tick({ kapu: 'web-dead' })), deploying: brief(tick({ kapu: 'dead-deploying' })) },
      'SZAMLA-EJJEL-HALOTT',
    ).toEqual({ api: red, web: red, deploying: { code: 0, ran: 1, told: true, added: [`indult ${S}`, `mozdult ${S}`] } })
  })

  it('SZAMLA-EJJEL-ZAR: a heavy lock that is not let go, or the gate\'s own lock taken: nothing ran, nothing told, the next tick tries', () => {
    const [heavy, after] = night({ zar: true }, {})
    const [busy, next] = night({ kapu: 'busy' }, { kapu: 'green' })
    expect({ heavy: brief(heavy!), after: after!.ran, busy: brief(busy!), next: next!.ran }, 'SZAMLA-EJJEL-ZAR').toEqual({
      heavy: quiet,
      after: 1,
      busy: { code: 0, ran: 1, told: false, added: [`indult ${S}`, `foglalt ${S}`] },
      next: 1,
    })
  })

  it('SZAMLA-EJJEL-UTOLSO: at 05:00 whatever stands in the way is told, once; after 05:05 no run starts', () => {
    const told = (r: ReturnType<typeof tick>) => ({ ran: r.ran, says: r.msg.split('utolso probaja: ')[1]?.split('. Ha a kiadas')[0] ?? null })
    const [first, second] = night({ ora: '0500', telepites: null }, {})
    expect(
      {
        unreadable: told(first!),
        onlyOnce: told(second!),
        apiSilent: told(tick({ ora: '0500', api: null })),
        noBrowser: told(tick({ ora: '0500', bongeszo: false })),
        late: told(tick({ ora: '0510' })),
        notNeeded: told(tick({ ora: '0500', lap: page(S) })),
        inTime: told(tick({ ora: '0500' })),
      },
      'SZAMLA-EJJEL-UTOLSO',
    ).toEqual({
      unreadable: { ran: 0, says: 'a teszt telepitesei nem olvashatok (coolify-deployments)' },
      onlyOnce: { ran: 0, says: null },
      apiSilent: { ran: 0, says: 'a teszt API /health nem adott commitot' },
      noBrowser: { ran: 0, says: expect.stringContaining('beallitasi hiba: nincs meg ') },
      late: { ran: 0, says: 'mar keso futast inditani (0510)' },
      notNeeded: { ran: 0, says: null },
      inTime: { ran: 1, says: null },
    })
  })

  it('SZAMLA-EJJEL-MOST: by hand it runs when it is not needed, at any hour and after a red one, but not under a deployment; an unknown word is refused', () => {
    const by = (w: World) => brief(tick({ mod: '--most', ora: '1800', ...w }))
    const green = { code: 0, ran: 1, told: false, added: [`indult ${S}`, `zold ${S}`] }
    expect(
      { notNeeded: by({ eles: S, lap: page(S) }), afterRed: by({ naplo: [`indult ${S}`, `piros ${S}`, `uzenve ${S}`] }), deployment: by({ telepites: 'dep2|in_progress|kezi|x|\n' }), typo: tick({ mod: '--msot' }).code },
      'SZAMLA-EJJEL-MOST',
    ).toEqual({ notNeeded: green, afterRed: green, deployment: { code: 1, ran: 0, told: false, added: [] }, typo: 2 })
  })

  it('SZAMLA-EJJEL-NEZ: --nez says what a tick would do and writes, runs and sends nothing', () => {
    const would = tick({ mod: '--nez' })
    const cut = tick({ mod: '--nez', ora: '0500', naplo: [`indult ${S}`], telepites: null })
    expect({ would: brief(would), last: would.last, cut: brief(cut) }, 'SZAMLA-EJJEL-NEZ').toEqual({ would: quiet, last: `--nez: itt futna a kapu a teszt ${S.slice(0, 12)} commitjan`, cut: quiet })
  })
})
