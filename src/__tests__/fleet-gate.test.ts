// scripts/host/fleet-gate.sh (security register B8), run for real in bash with
// stub binaries in place of docker, df, uptime, apt-check and logger. WHAT
// TURNS THIS RED:
//   - a listed operation does not run, or runs with other arguments than the
//     fixed ones (a psql-ro without the read-only PGOPTIONS, a dump of another
//     database);
//   - anything else gets through: a shell, `docker run`, `docker exec ... sh`,
//     a `;`, `$(...)`, a backtick, `&&`, a pipe, an unlisted container or
//     database, an operation of the other host, extra arguments, a backslash
//     in psql-ro's SQL, an unknown host;
//   - a refused command reaches docker at all, or leaves no log line;
//   - env-get shows a variable other than its two, or a value of another;
//   - backup-put overwrites, or writes outside tavoli/; backup-get reads
//     outside the listed backups;
//   - a caller script (the ones the fleet runs over the key) still sends a raw
//     docker or df command, or sends one the gate would refuse on its host;
//   - quote-templates-sync runs a program that is not root's own file, takes
//     anything but plan or apply, or lets the caller's stdin become the program;
//   - the install step's sha256 lines in docs/fleet-gate.md are not the files';
//   - fleet-ro-grant (the no-command-line plan, point A): a list or SQL from the caller reaching psql; a
//     commit not on main, a blocked (credential) column, a lasting line outside the base, a line without
//     a date, a malformed name, or two blocks getting through; alkalmaz with the agents' key; another
//     grantee or role than fleet_ro and fleet_ro_grantor; szukit revoking anything but the expired lines
//     of the last applied list, or more than its cap in one run; the expiry day not alive through itself.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const GATE = join(process.cwd(), 'scripts', 'host', 'fleet-gate.sh')
const root = mkdtempSync(join(tmpdir(), 'fleet-gate-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const PROD = 'acropora-prod-01'
const STAGE = 'acropora-ai-stage-01'
const OS_DB = 'iwm34jaqp9xmwb72qkrqkwhy'
const AI_DB = 'cpnjvtte02yakzs9vb0jffky'
// the stage OS database (a copy of real data), a psql-ro target since fleet-ro-olvaso-ut
const STAGE_OS_DB = 'dbpcyjbsbl2gfwtpn1ppw4vc'
const ONDEMAND_DB = 'lvtynx0fmigablkmlqmkdrea'
const API = 't9gxx94ecwekwruxngps5i6v'
const WEB = 'dnt6jzza68wnuamvi93whn28'
const PARTNER = 'iknrqjk9xeyydc5fibrk5tbp'
// the live shop's four containers: the first two are on the app-log list, its database and its Redis are not
const SHOP_BACKEND = 'obpxbcqgjturybmemmdi7wid'
const SHOP_FRONT = 'mlovbgbstanavr3ikrasa7hy'
const SHOP_DB = 'xdfswedgxuehokvymhjotpfs'
const SHOP_REDIS = 'wtxfteehp8vvmmmanhtl3aqd'

/** One case's world: stubs that log every call, a backup root, a document store. */
function world(host: string) {
  const dir = mkdtempSync(join(root, 'w-'))
  const log = join(dir, 'calls.log')
  const sql = join(dir, 'sql.txt')
  const data = join(dir, 'data.txt')
  // the gate's own temporary files land here, so a test can see that none is left
  const tmp = join(dir, 'tmp')
  mkdirSync(tmp)
  // the quote-templates-sync program: a one-line stand-in, the test's own (as root's would be)
  const lib = join(dir, 'lib')
  mkdirSync(lib, { mode: 0o755 })
  const prog = join(lib, 'quote-templates-sync.mjs')
  writeFileSync(prog, 'console.log("PROGRAM")', { mode: 0o644 })
  const store = join(dir, 'store')
  mkdirSync(join(store, 'document-store', 'a'), { recursive: true })
  writeFileSync(join(store, 'document-store', 'a', '1.pdf'), 'x')
  writeFileSync(join(store, 'document-store', '2.pdf'), 'y')
  const stub = (name: string, body: string) => {
    const file = join(dir, name)
    writeFileSync(file, `#!/bin/bash\nprintf '%s' "${name}" >> "${log}"; for a in "$@"; do printf ' [%s]' "$a" >> "${log}"; done; echo >> "${log}"\n${body}\n`)
    chmodSync(file, 0o755)
    return file
  }
  const docker = stub(
    'docker',
    `case "$*" in
  "ps --format {{.Names}}") printf '%s\\n' ${OS_DB}-163020 ${AI_DB}-091011 ${STAGE_OS_DB}-200500 ${API}-120000 coolify-db ${SHOP_DB}-1 ${WEB}-120100 ${ONDEMAND_DB}-1 ${SHOP_BACKEND}-084150 ${SHOP_FRONT}-084644 ${SHOP_REDIS}-1 ;;
  "ps -a --format {{.Names}}") printf '%s\\n' restore-proba-ai-old coolify-db ;;
  "ps --format {{.Names}}|{{.Image}}|{{.Status}}") echo "${OS_DB}-163020|img|Up" ;;
  *" pg_dump "*) if [ -f "${dir}/dump-fail" ]; then printf 'HALF'; exit 1; elif [ -f "${dir}/dump-broken" ]; then printf 'BROKEN'; else printf 'DUMPDATA'; fi ;;
  *" pg_restore --list"|*" pg_restore -l") body="$(cat)"; if [ "$body" = BROKEN ]; then :; else printf '1; a\\n2; b\\n3; c\\n'; fi ;;
  *" pg_restore --no-owner "*) cat > /dev/null ;;
  *" tar -C /data -cf - document-store") tar -C "${store}" -cf - document-store ;;
  *" find /data/document-store -type f") find "${store}/document-store" -type f ;;
  "exec ${API}-120000 env") printf '%s\\n' MEDUSA_ADMIN_URL=https://admin.example SECRET_KEY=titkos-ertek MEDUSA_PROJECTION_SCHEDULE_ENABLED=true ;;
  *" psql -X -q "*) cat > "${sql}"; echo sor ;;
  "logs --timestamps --tail "*) echo "2026-10-14T06:00:00Z naplo-sor"; echo "2026-10-14T06:00:01Z hiba-sor" >&2; if [ -f "${dir}/extra-out" ]; then cat "${dir}/extra-out"; fi; if [ -f "${dir}/extra-err" ]; then cat "${dir}/extra-err" >&2; fi ;;
  "ps -a -q") if [ -f "${dir}/no-containers" ]; then :; else printf '%s\\n' aaa111 bbb222 ccc333 ddd444; fi ;;
  "inspect --format {{slice .Name 1}}|{{.HostConfig.RestartPolicy.Name}}|{{.HostConfig.RestartPolicy.MaximumRetryCount}}|{{.State.Running}} "*) printf '%s\\n' 'api-1|always|0|true' 'web-1|unless-stopped|0|true' 'coolify-db|no|0|true' 'helper||0|false' ;;
  "inspect --format "*) echo "/api-1|api:abcdef0|sha256:0123456789abcdef|2026-10-14T05:00:00Z|2026-10-14T05:01:00Z|running|0|-" ;;
  "exec -i -w /app -e APPLY="?" ${API}-120000 node --input-type=module -e "*) cat > "${data}"; echo szinkron ;;
  # the initdb's temporary server answers on the socket only: there the probe
  # looks ready at once, over TCP it is down on the first ask and up on the next
  *" pg_isready -h 127.0.0.1 "*) n=$(cat "${dir}/isready-tcp" 2>/dev/null || echo 0); echo $((n + 1)) > "${dir}/isready-tcp"; [ "$n" -ge 1 ] ;;
  *" pg_isready "*) exit 0 ;;
  *" -Atc "*) echo "conversations=1 messages=2 answer_ratings=3" ;;
  "run -d "*|"rm -f "*|"system df"*|"builder prune -f"|"image prune -a -f --filter until=2h") echo ok ;;
  *) echo "UNEXPECTED" >&2; exit 99 ;;
esac`,
  )
  // frissites-*: the marker directory (the fleet user's own, as in production), the log and a fixed Budapest "today"
  const friss = join(dir, 'friss')
  mkdirSync(friss)
  const frissLog = join(dir, 'fleet-frissites.log')
  const env = join(dir, 'test.env')
  writeFileSync(
    env,
    [
      `HOST=${host}`,
      `DOCKER=${docker}`,
      `DF=${stub('df', 'echo df-out')}`,
      `UPTIME=${stub('uptime', 'echo up')}`,
      `APT_CHECK=${stub('apt-check', 'echo "0 updates"')}`,
      `LOGGER=${stub('logger', ':')}`,
      `REBOOT_FILE=${join(dir, 'reboot-required')}`,
      `BACKUP_ROOT=${join(dir, 'backups')}`,
      `SSHD_CONFIG=${join(dir, 'sshd_config')}`,
      `SSHD_CONFIG_D=${join(dir, 'sshd_config.d')}`,
      `KEYFILE=${join(dir, 'fleet.keys')}`,
      // the test cannot own a file as root: the expected owner is the test's own
      `KEYFILE_EXPECT="${OWNER}:644"`,
      `QUOTE_SYNC_PROG=${prog}`,
      `QUOTE_SYNC_OWNER="${OWNER}"`,
      // the secret filter every log goes through (point G): the real one, from this tree
      `LOG_FILTER=${join(process.cwd(), 'scripts', 'host', 'naplo-szuro.py')}`,
      // the document store's packer (card 976dd43f): the real one, from this tree
      `DOCSTORE_PACK=${join(process.cwd(), 'scripts', 'host', 'docstore-csomag.py')}`,
      `FRISS_DIR=${friss}`,
      `FRISS_MARKER=${join(friss, 'jovahagyas')}`,
      `FRISS_LOG=${frissLog}`,
      `FRISS_NOW=2026-12-11`,
      `export TMPDIR=${tmp}`,
    ].join('\n') + '\n',
  )
  const run = (command: string | undefined, input = '') => {
    const r = spawnSync('bash', [GATE, '--test-env', env], {
      env: command === undefined ? { PATH: process.env.PATH } : { PATH: process.env.PATH, SSH_ORIGINAL_COMMAND: command },
      // the output is read as latin1, so binary input goes back byte for byte
      input: Buffer.from(input, 'latin1'),
    })
    const calls = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean) : []
    writeFileSync(log, '')
    return { code: r.status, out: r.stdout.toString('latin1'), err: r.stderr.toString(), calls }
  }
  return { dir, run, sql, data, prog, lib, tmp, friss, frissLog, backups: join(dir, 'backups'), store: join(store, 'document-store') }
}

const sha = (text: string) => createHash('sha256').update(Buffer.from(text, 'latin1')).digest('hex')
const ZEROS = '0'.repeat(64)

const OWNER = `${spawnSync('id', ['-un'], { encoding: 'utf-8' }).stdout.trim()}:${spawnSync('id', ['-gn'], { encoding: 'utf-8' }).stdout.trim()}`

const today = () => {
  const r = spawnSync('date', ['+%F'], { encoding: 'utf-8' })
  return r.stdout.trim()
}

describe('fleet-gate: what passes', () => {
  it('GATE-ALLOW: every listed operation runs with its fixed arguments, and only those', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const docker = (calls: string[]) => calls.filter((c) => c.startsWith('docker'))
    const cases: Array<[ReturnType<typeof world>, string, string]> = [
      [p, 'ps', 'docker [ps] [--format] [{{.Names}}|{{.Image}}|{{.Status}}]'],
      [p, 'system-df', 'docker [system] [df]'],
      [p, 'system-df --format', 'docker [system] [df] [--format] [{{.Type}}|{{.Size}}|{{.Reclaimable}}]'],
      [p, 'builder-prune', 'docker [builder] [prune] [-f]'],
      [s, 'image-prune-2h', 'docker [image] [prune] [-a] [-f] [--filter] [until=2h]'],
      [p, `pg-dump ${OS_DB} acropora acropora`, `docker [exec] [${OS_DB}-163020] [pg_dump] [-Fc] [-U] [acropora] [-d] [acropora]`],
      [p, `pg-dump xdfswedgxuehokvymhjotpfs medusa postgres`, `docker [exec] [xdfswedgxuehokvymhjotpfs-1] [pg_dump] [-Fc] [-U] [postgres] [-d] [medusa]`],
      [p, `pg-dump ${ONDEMAND_DB} ondemand ondemand`, `docker [exec] [${ONDEMAND_DB}-1] [pg_dump] [-Fc] [-U] [ondemand] [-d] [ondemand]`],
      [p, `pg-restore-list ${ONDEMAND_DB}`, `docker [exec] [-i] [${ONDEMAND_DB}-1] [pg_restore] [-l]`],
      [s, `pg-restore-list ${AI_DB}`, `docker [exec] [-i] [${AI_DB}-091011] [pg_restore] [-l]`],
      [p, 'docstore-tar', `docker [exec] [${API}-120000] [tar] [-C] [/data] [-cf] [-] [document-store]`],
    ]
    const wrong: string[] = []
    for (const [w, command, expected] of cases) {
      const r = w.run(command)
      const last = docker(r.calls).at(-1)
      if (r.code !== 0 || last !== expected) wrong.push(`${command}: code ${r.code}, ${last}`)
    }
    const df = p.run('df')
    const dfp = p.run('df -P')
    const up = p.run('uptime')
    const apt = p.run('apt-check')
    expect(
      [wrong, df.calls, dfp.calls.at(-1), up.out.trim(), apt.calls.at(-1)],
      'GATE-ALLOW',
    ).toEqual([
      [],
      [expect.stringContaining('allow host=acropora-prod-01 op=df'), 'df [-h] [/] [/var/lib/docker]'],
      'df [-P] [/] [/var/lib/docker]',
      'up',
      'apt-check [--human-readable]',
    ])
  })

  it('GATE-PSQL-RO: SQL on stdin, the read-only default set, the format from a fixed list', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const plain = p.run(`psql-ro ${OS_DB} acropora`, 'select 1;')
    const sentSql = readFileSync(p.sql, 'utf-8')
    const spaced = p.run(`psql-ro ${OS_DB} acropora tuples-spaced-pipe`, 'select 1;')
    const call = (r: { calls: string[] }) => r.calls.find((c) => c.startsWith('docker [exec]'))
    // the stage OS database: the same fleet_ro, the gate's role, its own database name
    const stageOs = s.run(`psql-ro ${STAGE_OS_DB} acropora_staging tuples`, 'select 1;')
    expect([stageOs.code, call(stageOs)], 'GATE-PSQL-RO stage OS').toEqual([
      0,
      `docker [exec] [-i] [-e] [PGOPTIONS=-c default_transaction_read_only=on] [${STAGE_OS_DB}-200500] [psql] [-X] [-q] [-v] [ON_ERROR_STOP=1] [-U] [fleet_ro] [-d] [acropora_staging] [-tA]`,
    ])
    expect([plain.code, plain.out.trim(), sentSql, call(plain), call(spaced), s.run('psql-ro coolify-db coolify tuples', 'select 1;').code], 'GATE-PSQL-RO').toEqual([
      0,
      'sor',
      'select 1;\n',
      `docker [exec] [-i] [-e] [PGOPTIONS=-c default_transaction_read_only=on] [${OS_DB}-163020] [psql] [-X] [-q] [-v] [ON_ERROR_STOP=1] [-U] [fleet_ro] [-d] [acropora]`,
      `docker [exec] [-i] [-e] [PGOPTIONS=-c default_transaction_read_only=on] [${OS_DB}-163020] [psql] [-X] [-q] [-v] [ON_ERROR_STOP=1] [-U] [fleet_ro] [-d] [acropora] [-tA] [-F] [ | ]`,
      2, // the Coolify database is not a psql-ro target: writing it is root on the host
    ])
  })

  it('GATE-QUOTE-SYNC: plan and apply run the installed program in the api container; stdin is its data, unchanged', () => {
    const p = world(PROD)
    // a file from an editor or jq ends in a newline: the program must get it too, or its
    // sha256 is not the caller's `sha256sum <file>` (barracuda, #97)
    const json = '{"templates":[],"snippets":[{"name":"Szállítás"}]}\n\n'
    // run() sends latin1: these are the UTF-8 bytes, as ssh would carry them
    const bytes = Buffer.from(json, 'utf-8').toString('latin1')
    const plan = p.run('quote-templates-sync plan', bytes)
    const sentPlan = readFileSync(p.data, 'utf-8')
    const leftAfterPlan = readdirSync(p.tmp)
    const apply = p.run('quote-templates-sync apply', bytes)
    const call = (r: { calls: string[] }) => r.calls.find((c) => c.startsWith('docker [exec]'))
    const refused = p.run('quote-templates-sync plan', '')
    expect([plan.code, plan.out.trim(), sentPlan, call(plan), call(apply), apply.code, leftAfterPlan, refused.code, readdirSync(p.tmp)], 'GATE-QUOTE-SYNC').toEqual([
      0,
      'szinkron',
      json,
      `docker [exec] [-i] [-w] [/app] [-e] [APPLY=0] [${API}-120000] [node] [--input-type=module] [-e] [console.log("PROGRAM")]`,
      `docker [exec] [-i] [-w] [/app] [-e] [APPLY=1] [${API}-120000] [node] [--input-type=module] [-e] [console.log("PROGRAM")]`,
      0,
      [], // the temporary input file is gone after a run
      2,
      [], // and after a refusal
    ])
  })

  it('GATE-APP-LOG: the last lines of a listed production app, timestamps on, stderr merged; 500 by default, at most 5000', () => {
    const p = world(PROD)
    const def = p.run(`app-log ${API}`)
    const web = p.run(`app-log ${WEB} 5000`)
    const call = (r: { calls: string[] }) => r.calls.filter((c) => c.startsWith('docker')).at(-1)
    expect([def.code, def.out, call(def), web.code, call(web), def.calls.some((c) => c.startsWith('logger') && c.includes(`op=app-log ${API} 500 ${API}-120000`)), def.err, web.err], 'GATE-APP-LOG').toEqual([
      0,
      '2026-10-14T06:00:00Z naplo-sor\n2026-10-14T06:00:01Z hiba-sor\n# szurve: 0 elem\n',
      `docker [logs] [--timestamps] [--tail] [500] [${API}-120000]`,
      0,
      `docker [logs] [--timestamps] [--tail] [5000] [${WEB}-120100]`,
      true,
      // the container read, on stderr only: the log on stdout stays the container's
      `fleet-gate: app-log konténer: ${API}-120000\n`,
      `fleet-gate: app-log konténer: ${WEB}-120100\n`,
    ])
  })

  it('GATE-APP-LOG-SHOP: the shop\'s backend and storefront are readable, a buyer\'s data on their lines does not leave; its database and Redis, both running, are refused', () => {
    const p = world(PROD)
    writeFileSync(join(p.dir, 'extra-out'), '{"level":"http","client_ip":"84.2.33.44","path":"/admin/customers?q=Minta+Anna&limit=5","status":200}\n')
    writeFileSync(join(p.dir, 'extra-err'), 'Customer with email: anna.minta@example.com, already exists.\n')
    const call = (r: { calls: string[] }) => r.calls.filter((c) => c.startsWith('docker')).at(-1)
    for (const [key, container] of [[SHOP_BACKEND, `${SHOP_BACKEND}-084150`], [SHOP_FRONT, `${SHOP_FRONT}-084644`]]) {
      const r = p.run(`app-log ${key} 50`)
      expect([r.code, call(r), r.err], key).toEqual([0, `docker [logs] [--timestamps] [--tail] [50] [${container}]`, `fleet-gate: app-log konténer: ${container}\n`])
      expect(r.out, key).toContain('{"level":"http","client_ip":"[ADAT]","path":"/admin/customers?q=[ADAT]&limit=5","status":200}')
      expect(r.out, key).toContain('Customer with email: [ADAT], already exists.')
      expect(r.out.trimEnd().split('\n').at(-1), key).toBe('# szurve: 3 elem')
    }
    // refused by the list, before docker is asked anything; and the shop is on no other list than the log's
    for (const command of [`app-log ${SHOP_DB}`, `app-log ${SHOP_REDIS}`, `app-log ${ONDEMAND_DB}`, `kep ${SHOP_BACKEND}`, `kep ${SHOP_FRONT}`, `env-get ${SHOP_BACKEND}`]) {
      const r = p.run(command)
      expect([r.code, r.out, r.calls.filter((c) => c.startsWith('docker'))], command).toEqual([2, '', []])
    }
    expect(world(STAGE).run(`app-log ${SHOP_BACKEND}`).code).toBe(2)
  })

  it('GATE-COOLIFY: the two Coolify reads are named, their SQL is the gate\'s, and the uuid is the only argument', () => {
    const s = world(STAGE)
    const uuid = '6sbolw7oedo5sdffhpswdoyt'
    const list = s.run(`coolify-deployments ${uuid}`)
    const log = s.run(`coolify-deploy-log ${uuid}`)
    const call = (r: { calls: string[] }) => r.calls.find((c) => c.startsWith('docker [exec]'))
    const refused = ['coolify-deployments abc', `coolify-deployments ${uuid.toUpperCase()}`, `coolify-deploy-log ${uuid} x`].map((c) => s.run(c).code)
    expect(
      [
        list.code,
        call(list)?.includes(`[-e] [PGOPTIONS=-c default_transaction_read_only=on] [coolify-db] [psql]`),
        call(list)?.includes(`where uuid='${uuid}')`),
        call(log)?.endsWith(`[select logs from application_deployment_queues where deployment_uuid='${uuid}']`),
        refused,
        world(PROD).run(`coolify-deployments ${uuid}`).code,
      ],
      'GATE-COOLIFY',
    ).toEqual([0, true, true, true, [2, 2, 2], 2])
  })

  it('GATE-ENV-GET: only the two named variables of the api container, values of nothing else', () => {
    const r = world(PROD).run('env-get')
    expect([r.code, r.out.trim().split('\n'), r.out.includes('titkos')], 'GATE-ENV-GET').toEqual([
      0,
      ['MEDUSA_ADMIN_URL=https://admin.example', 'MEDUSA_PROJECTION_SCHEDULE_ENABLED=true'],
      false,
    ])
  })

  it('GATE-REBOOT-AND-COUNT: reboot-required reads the file; docstore-count counts files without a shell in the container', () => {
    const w = world(PROD)
    const no = w.run('reboot-required')
    writeFileSync(join(w.dir, 'reboot-required'), '*** System restart required ***\n')
    writeFileSync(join(w.dir, 'reboot-required.pkgs'), 'linux-image\n')
    const yes = w.run('reboot-required')
    const count = w.run('docstore-count')
    expect([no.out, yes.out, count.out.trim(), count.calls.some((c) => c.includes('[sh]'))], 'GATE-REBOOT-AND-COUNT').toEqual([
      'NEM\n', 'IGEN\nlinux-image\n', '2', false,
    ])
  })

  it('GATE-SSHD-MATCH: says whether the gate still stands: the Match block, a root-owned 0644 key file, every key line forced', () => {
    const w = world(PROD)
    const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKitalaltKulcsAnyag fleet'
    const forced = `restrict,from="172.17.0.2",command="/usr/local/sbin/fleet-gate" ${KEY}`
    const setUp = (config: string | null, keys: string | null, mode = 0o644, dropin: string | null = null) => {
      const cfg = join(w.dir, 'sshd_config')
      const kf = join(w.dir, 'fleet.keys')
      const dir = join(w.dir, 'sshd_config.d')
      rmSync(cfg, { force: true })
      rmSync(kf, { force: true })
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir)
      writeFileSync(join(dir, '50-cloud-init.conf'), 'PasswordAuthentication no\n')
      if (dropin !== null) writeFileSync(join(dir, '60-masik.conf'), dropin)
      if (config !== null) writeFileSync(cfg, config)
      if (keys !== null) {
        writeFileSync(kf, keys)
        chmodSync(kf, mode)
      }
      const r = w.run('sshd-match')
      return [r.code, r.out.trim()]
    }
    const MATCH = 'PasswordAuthentication no\n\nMatch User fleet\n    AuthorizedKeysFile /etc/ssh/authorized_keys/%u\n'
    expect(
      [
        setUp(MATCH, `# a flotta kulcsa\n${forced}\n`),
        setUp('PasswordAuthentication no\n', `${forced}\n`), // a package update replaced sshd_config
        setUp(MATCH, null), // no key file
        setUp(MATCH, `${forced}\n`, 0o666), // writable by others
        setUp(MATCH, `${forced}\n${KEY}\n`), // a second, plain key line
        setUp(MATCH, `command="/usr/local/sbin/fleet-gate" ${KEY}\n`), // forced, but without restrict and from=
        setUp(`${MATCH}${MATCH}`, `${forced}\n`), // twice
        setUp(MATCH.replace('Match User fleet', 'Match User fleetadmin'), `${forced}\n`), // another user, not a prefix match
        setUp(`Match all\n    AuthorizedKeysFile .ssh/authorized_keys\n${MATCH}`, `${forced}\n`), // an earlier Match all wins
        setUp(MATCH, `${forced}\n`, 0o644, 'Match User fleet\n    AuthorizedKeysFile .ssh/authorized_keys\n'), // an included Match wins
        setUp(MATCH, `${forced}\n`, 0o644, 'AuthorizedKeysFile .ssh/authorized_keys\n'), // an included global setting
        setUp(`Match Group sftp\n    ChrootDirectory /srv\n${MATCH}`, `${forced}\n`), // an unrelated Match is fine
        setUp(`Match Group docker\n    AuthorizedKeysFile .ssh/authorized_keys\n${MATCH}`, `${forced}\n`), // fleet is in docker
        setUp(`Match Address 172.17.0.2\n    AuthorizedKeysCommand /usr/bin/kulcs\n${MATCH}`, `${forced}\n`), // by address
        setUp(`AuthorizedKeysFile .ssh/authorized_keys\n${MATCH}`, `${forced}\n`), // a global one: stricter than needed, the safe way
        setUp('Match User fleet\n', `${forced}\n`), // our block without its key file
        setUp(MATCH.replace('/etc/ssh/authorized_keys/%u', '.ssh/authorized_keys'), `${forced}\n`), // our block, the old path
        setUp(`${MATCH}#AuthorizedKeysFile .ssh/authorized_keys .ssh/authorized_keys2\n`, `${forced}\n`), // a comment is fine
        setUp('Match User fleet\nMatch Group docker\n    AuthorizedKeysFile /etc/ssh/authorized_keys/%u\n', `${forced}\n`), // our path, but in another block
        setUp(`${MATCH}    ForceCommand /bin/true\n`, `${forced}\n`), // a ForceCommand, even in our block
        setUp(`ForceCommand /bin/true\n${MATCH}`, `${forced}\n`), // a global ForceCommand
        setUp(MATCH, `${forced}\n`, 0o644, 'ForceCommand /bin/true\n'), // an included ForceCommand, no Match around it
        setUp(`Include /etc/ssh/sshd_config.d/*.conf\n${MATCH}`, `${forced}\n`), // the usual Include is fine
        setUp(`Include /etc/ssh/sshd_config.d/*.conf\nInclude /etc/ssh/masik/*.conf\n${MATCH}`, `${forced}\n`), // another one is not
        // the executor's key line names its role (fleet-ro-grant alkalmaz), and only that word
        setUp(MATCH, `${forced}\n${forced.replace('fleet-gate"', 'fleet-gate vegrehajto"')}\n`),
        setUp(MATCH, `${forced}\n${forced.replace('fleet-gate"', 'fleet-gate admin"')}\n`),
      ].map(([code]) => code),
      'GATE-SSHD-MATCH',
    ).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 0, 1])
    expect(setUp(MATCH, `${forced}\n`)[1], 'GATE-SSHD-MATCH output').toBe(`match=1 others=0 keyopts=1 ours=1 forcecmds=0 includes=0 dropins=0 keyfile=${OWNER}:644 keys=1 forced=1`)
  })

  it('GATE-RESTORE-PROBE: on the stage host a throwaway container takes the dump, answers the fixed count and is removed', () => {
    const r = world(STAGE).run('restore-probe', 'DUMP')
    const steps = r.calls.filter((c) => c.startsWith('docker')).map((c) => c.split(' ').slice(1, 3).join(' '))
    const run = r.calls.find((c) => c.startsWith('docker [run]')) ?? ''
    expect(
      [r.code, r.out.trim(), steps[0], steps.includes('[rm] [-f]'), steps.at(-1), ['[--network] [none]', '[--memory] [1g]', '[--cpus] [1]', '[--pull] [never]'].map((o) => run.includes(o))],
      'GATE-RESTORE-PROBE',
    ).toEqual([0, 'conversations=1 messages=2 answer_ratings=3', '[ps] [-a]', true, '[rm] [-f]', [true, true, true, true]])
    // the fixed query also names the restored messages' newest created_at (card f7d08f28)
    expect(r.calls.some((c) => c.includes('[psql]') && c.includes("' newest='||coalesce((select extract(epoch from max(created_at))::bigint from messages)::text, 'none')")), 'GATE-RESTORE-PROBE newest').toBe(true)
  }, 15_000) // one 2-second wait while the TCP probe is not ready yet

  it('GATE-RESTORE-PROBE-TCP: the restore waits for postgres over TCP, not for the initdb socket server', () => {
    const r = world(STAGE).run('restore-probe', 'DUMP')
    const docker = r.calls.filter((c) => c.startsWith('docker [exec]'))
    const restoreAt = docker.findIndex((c) => c.includes('[pg_restore]'))
    const asked = docker.slice(0, restoreAt).filter((c) => c.includes('[pg_isready]'))
    expect(
      [r.code, restoreAt > 0, asked.length, asked.every((c) => c.includes('[pg_isready] [-h] [127.0.0.1]'))],
      'GATE-RESTORE-PROBE-TCP',
    ).toEqual([0, true, 2, true])
  }, 15_000)

  it('GATE-ONDEMAND-COUNTS: numbers only, read-only, the moment is ten digits; restore-probe ondemand asks the same six tables', () => {
    const tables = ['Film', 'ScriptImport', 'ScriptBlock', 'BlockRevision', 'Shot', 'ShotOperation']
    const sqlOf = (calls: string[]) => calls.find((c) => c.includes('[psql]')) ?? ''
    const live = world(PROD).run('ondemand-counts 1766690000')
    const probe = world(STAGE).run('restore-probe ondemand', 'DUMP')
    expect(
      [
        live.code,
        sqlOf(live.calls).startsWith(`docker [exec] [-e] [PGOPTIONS=-c default_transaction_read_only=on] [${ONDEMAND_DB}-1] [psql] [-X] [-U] [ondemand] [-d] [ondemand] [-Atc] [select `),
        tables.every((t) => new RegExp(`'\\s?${t}='\\|\\|\\(select count\\(\\*\\) filter \\(where "(createdAt|importedAt|receivedAt)" <= to_timestamp\\(1766690000\\) at time zone 'UTC'\\)\\|\\|'/'\\|\\|count\\(\\*\\) from "${t}"\\)`).test(sqlOf(live.calls))),
        probe.code,
        tables.every((t) => sqlOf(probe.calls).includes(`${t}='||(select count(*) from "${t}")`)),
        sqlOf(probe.calls).includes('conversations'),
        probe.calls.at(-1)?.includes('[rm] [-f]'),
      ],
      'GATE-ONDEMAND-COUNTS',
    ).toEqual([0, true, true, 0, true, false, true])
  }, 15_000)

  it('GATE-BACKUP: backup-db and backup-docstore write and verify; get hands out a listed backup; put stores once, under tavoli/', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const day = today()
    const db = p.run(`backup-db ${OS_DB} acropora acropora`)
    const docs = p.run('backup-docstore')
    const got = p.run(`backup-get dump acropora ${day}`)
    const sum = p.run(`backup-sum dump acropora ${day}`)
    const [hash, bytes] = sum.out.trim().split(' ')
    const put = s.run(`backup-put dump acropora ${day} ${hash}`, got.out)
    const again = s.run(`backup-put dump acropora ${day} ${sha('MASIK')}`, 'MASIK')
    const stored = readFileSync(join(s.backups, 'tavoli', 'acropora', `${day}.dump`), 'utf-8')
    const docsGot = p.run(`backup-get docstore ${day} full`)
    const docsPut = s.run(`backup-put docstore ${day} full ${sha(docsGot.out)}`, docsGot.out)
    const old = s.run(`backup-put dump acropora 2026-01-01 ${sha('x')}`, 'x') // only today or yesterday
    const leftovers = spawnSync('find', [s.backups, '-name', '*.part*'], { encoding: 'utf-8' }).stdout.trim()
    expect(
      [db.code, db.out.trim(), docs.code, docs.out.trim().split(' ').slice(2), got.out, [hash, bytes], put.code, again.code, stored, docsPut.code, old.code, leftovers],
      'GATE-BACKUP',
    ).toEqual([0, 'acropora 8 3', 0, ['2', '2', 'full', '2'], 'DUMPDATA', [sha('DUMPDATA'), '8'], 0, 2, 'DUMPDATA', 0, 2, ''])
  })

  /*
    backup-db IS ATOMIC (B57, task b57-backup-db-atomikus). WHAT TURNS THIS RED: a good dump of today written over by a second run
    (the old `pg_dump > file`); a dump that dies halfway, or has an empty table of contents, becoming today's file (or leaving a
    `.part` file); a broken file of today that cannot be replaced by a good dump; a failing run damaging the file that was there;
    a stale `.part` file the prune does not remove.
  */
  it('GATE-BACKUP-DB-NOOVERWRITE: a good dump of today is reported, not dumped again and not written over', () => {
    const p = world(PROD)
    const file = join(p.backups, 'acropora', `${today()}.dump`)
    const first = p.run(`backup-db ${OS_DB} acropora acropora`)
    writeFileSync(file, 'DUMPDATA-DER-ELSO-NAPI-JO-MENTES') // a good dump (its table of contents is read by the stub)
    const second = p.run(`backup-db ${OS_DB} acropora acropora`)
    const dumps = second.calls.filter((c) => c.includes('[pg_dump]')).length
    const parts = spawnSync('find', [p.backups, '-name', '*.part*'], { encoding: 'utf-8' }).stdout.trim()
    expect(
      [first.code, second.code, second.out.trim(), readFileSync(file, 'utf-8'), dumps, second.err.includes('nem írom felül'), parts],
      'GATE-BACKUP-DB-NOOVERWRITE',
    ).toEqual([0, 0, 'acropora 32 3', 'DUMPDATA-DER-ELSO-NAPI-JO-MENTES', 0, true, ''])
  })

  it('GATE-BACKUP-DB-HALFWAY: a dump that dies halfway, or has an empty table of contents, never becomes today\'s file and leaves nothing', () => {
    for (const [flag, label] of [['dump-fail', 'died halfway'], ['dump-broken', 'empty table of contents']] as const) {
      const p = world(PROD)
      writeFileSync(join(p.dir, flag), '')
      const r = p.run(`backup-db ${OS_DB} acropora acropora`)
      const file = join(p.backups, 'acropora', `${today()}.dump`)
      const left = spawnSync('find', [p.backups, '-name', '*.part*'], { encoding: 'utf-8' }).stdout.trim()
      expect([r.code, existsSync(file), left], `GATE-BACKUP-DB-HALFWAY (${label})`).toEqual([1, false, ''])
    }
  })

  it('GATE-BACKUP-DB-BROKEN: a broken file of today is replaced by a good dump, and a failing run leaves it as it was', () => {
    const p = world(PROD)
    const file = join(p.backups, 'acropora', `${today()}.dump`)
    mkdirSync(join(p.backups, 'acropora'), { recursive: true })
    writeFileSync(file, 'BROKEN') // a dump that died halfway under the old rule
    writeFileSync(join(p.dir, 'dump-fail'), '')
    const failing = p.run(`backup-db ${OS_DB} acropora acropora`)
    const afterFail = readFileSync(file, 'utf-8')
    rmSync(join(p.dir, 'dump-fail'))
    const good = p.run(`backup-db ${OS_DB} acropora acropora`)
    const left = spawnSync('find', [p.backups, '-name', '*.part*'], { encoding: 'utf-8' }).stdout.trim()
    expect(
      [failing.code, afterFail, good.code, good.out.trim(), readFileSync(file, 'utf-8'), left],
      'GATE-BACKUP-DB-BROKEN',
    ).toEqual([1, 'BROKEN', 0, 'acropora 8 3', 'DUMPDATA', ''])
  })

  /*
    THE DAY'S SECOND POINT (D12, card 31f77220: RPO 12 hours). WHAT TURNS THIS RED: the midday run writing over, or standing
    in for, the morning file (or the other way round); get/sum/put not reaching <date>-del.dump; a part word other than `del`
    getting through; a second midday copy put over the first.
  */
  it('GATE-BACKUP-DEL: backup-db ... del writes <date>-del.dump beside the morning one; get, sum and put reach it with del', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const day = today()
    const morningFile = join(p.backups, 'acropora', `${day}.dump`)
    const midday = join(p.backups, 'acropora', `${day}-del.dump`)
    const morning = p.run(`backup-db ${OS_DB} acropora acropora`)
    writeFileSync(morningFile, 'DUMPDATA-REGGELI') // marks the morning file: the midday run must not touch it
    const del = p.run(`backup-db ${OS_DB} acropora acropora del`)
    const delAgain = p.run(`backup-db ${OS_DB} acropora acropora del`) // a second midday run: reported, not dumped
    const dumpsAgain = delAgain.calls.filter((c) => c.includes('[pg_dump]')).length
    const got = p.run(`backup-get dump acropora ${day} del`)
    const sum = p.run(`backup-sum dump acropora ${day} del`)
    const gotMorning = p.run(`backup-get dump acropora ${day}`)
    const put = s.run(`backup-put dump acropora ${day} del ${sha(got.out)}`, got.out)
    const putAgain = s.run(`backup-put dump acropora ${day} del ${sha(got.out)}`, got.out)
    const stored = readFileSync(join(s.backups, 'tavoli', 'acropora', `${day}-del.dump`), 'utf-8')
    // the audit line names the part, so the morning and the midday run are told apart in the log
    const logged = del.calls.some((c) => c.startsWith('logger') && c.includes(`acropora del`))
    expect(
      [morning.code, del.code, del.out.trim(), readFileSync(midday, 'utf-8'), readFileSync(morningFile, 'utf-8'), delAgain.code, dumpsAgain,
        got.out, sum.out.trim(), gotMorning.out, put.code, putAgain.code, stored, existsSync(join(s.backups, 'tavoli', 'acropora', `${day}.dump`))],
      'GATE-BACKUP-DEL',
    ).toEqual([0, 0, 'acropora 8 3', 'DUMPDATA', 'DUMPDATA-REGGELI', 0, 0,
      'DUMPDATA', `${sha('DUMPDATA')} 8`, 'DUMPDATA-REGGELI', 0, 2, 'DUMPDATA', false])
    expect(logged, 'GATE-BACKUP-DEL (audit line)').toBe(true)
  })

  it('GATE-BACKUP-DEL-SHAPE: only the word del is a second point; any other fourth word is refused before anything runs', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const day = today()
    const r = [
      p.run(`backup-db ${OS_DB} acropora acropora reggel`),
      p.run(`backup-db ${OS_DB} acropora acropora del extra`),
      p.run(`backup-get dump acropora ${day} ../x`),
      p.run(`backup-sum dump acropora ${day} delx`),
      s.run(`backup-put dump acropora ${day} este ${sha('x')}`, 'x'),
    ]
    expect(r.map((x) => [x.code, x.calls.filter((c) => c.includes('pg_dump')).length]), 'GATE-BACKUP-DEL-SHAPE').toEqual(
      [[2, 0], [2, 0], [2, 0], [2, 0], [2, 0]])
    expect(existsSync(join(p.backups, 'acropora')), 'GATE-BACKUP-DEL-SHAPE (no dir made)').toBe(false)
  })

  it('GATE-BACKUP-DB-MODE: the dump file is not group- or world-readable (it holds password hashes)', () => {
    const p = world(PROD)
    p.run(`backup-db ${OS_DB} acropora acropora`)
    expect(statSync(join(p.backups, 'acropora', `${today()}.dump`)).mode & 0o777, 'GATE-BACKUP-DB-MODE').toBe(0o600)
  })

  it('GATE-BACKUP-PRUNE-PART: the prune removes a `.part` file a killed run left a day ago, and keeps a fresh one', () => {
    const p = world(PROD)
    const dir = join(p.backups, 'acropora')
    mkdirSync(dir, { recursive: true })
    const stale = join(dir, '2026-01-01.dump.part.AbCdEf')
    const fresh = join(dir, `${today()}.dump.part.GhIjKl`)
    writeFileSync(stale, 'x')
    writeFileSync(fresh, 'y')
    const old = new Date(Date.now() - 3 * 86400 * 1000)
    utimesSync(stale, old, old)
    const r = p.run('backup-prune')
    expect([r.code, existsSync(stale), existsSync(fresh)], 'GATE-BACKUP-PRUNE-PART').toEqual([0, false, true])
  })

  it('GATE-BACKUP-INTACT: a copy whose sha256 is not the source\'s (cut off halfway, or another file) is thrown away, and the right one can still come', () => {
    const s = world(STAGE)
    const day = today()
    const full = 'TELJES-MENTES-TARTALMA'
    const cut = s.run(`backup-put dump acropora ${day} ${sha(full)}`, full.slice(0, 7)) // the get died halfway
    const target = join(s.backups, 'tavoli', 'acropora', `${day}.dump`)
    const afterCut = existsSync(target)
    const right = s.run(`backup-put dump acropora ${day} ${sha(full)}`, full)
    const leftovers = spawnSync('find', [s.backups, '-name', '*.part*'], { encoding: 'utf-8' }).stdout.trim()
    expect([cut.code, cut.err.includes('csonka'), afterCut, right.code, readFileSync(target, 'utf-8'), leftovers], 'GATE-BACKUP-INTACT').toEqual([
      1, true, false, 0, full, '',
    ])
  })

  it('GATE-BACKUP-SPACE: a put is refused when the disk would keep less than twice the size limit free', () => {
    const s = world(STAGE)
    writeFileSync(join(s.dir, 'test.env'), readFileSync(join(s.dir, 'test.env'), 'utf-8') + 'BACKUP_MAX_BYTES=$((1024 * 1024 * 1024 * 1024 * 1024))\n')
    expect(s.run(`backup-put dump acropora ${today()} ${sha('x')}`, 'x').code, 'GATE-BACKUP-SPACE').toBe(2)
  })

  /*
    THE DOCUMENT STORE, WEEKLY FULL AND DAILY DIFFERENCE (card 976dd43f; Balázs 2026-09-18: past 1 GB, incremental). WHAT TURNS
    THIS RED: the day after a full packs the whole store again; a file written over under the same name, or a new one, is left
    out of the difference; a deleted file comes back on restore; a restore does not give the day's store byte for byte (or does
    not fail when a file differs from the list); a full is not made again once the newest is older than a week; a stopped pack
    leaves a part file or a half archive behind.
  */
  it('GATE-DOCSTORE-INC: a full, then only what changed, and the restore gives each day back exactly', () => {
    const p = world(PROD)
    const env = join(p.dir, 'test.env')
    const on = (day: string) => {
      writeFileSync(env, readFileSync(env, 'utf-8') + `BACKUP_TODAY=${day}\n`)
      return p.run('backup-docstore')
    }
    const docs = join(p.backups, 'dokumentumok')
    const restore = (day: string) => {
      const target = mkdtempSync(join(p.dir, `vissza-${day}-`))
      const r = spawnSync('python3', [join(process.cwd(), 'scripts', 'host', 'docstore-visszaallit.py'), docs, day, target], { encoding: 'utf-8' })
      const tree = spawnSync('bash', ['-c', `cd "${target}" && find . -type f | sort | while read -r f; do printf '%s=%s;' "$f" "$(cat "$f")"; done`], {
        encoding: 'utf-8',
      }).stdout
      return { code: r.status, out: r.stdout.trim(), tree }
    }

    // a document that does not change: the difference must leave it out
    mkdirSync(join(p.store, 'c'))
    writeFileSync(join(p.store, 'c', '4.pdf'), 'w')
    const full = on('2026-11-20')
    // the store changes: a document written over under its name, one deleted, one new
    writeFileSync(join(p.store, 'a', '1.pdf'), 'x2')
    rmSync(join(p.store, '2.pdf'))
    mkdirSync(join(p.store, 'b'))
    writeFileSync(join(p.store, 'b', '3.pdf'), 'z')
    const diff = on('2026-11-21')
    const files = readdirSync(docs).sort()
    const fullBack = restore('2026-11-20')
    const diffBack = restore('2026-11-21')

    // a week on, the next is a full again
    spawnSync('touch', ['-d', '8 days ago', join(docs, '2026-11-20.full.tar.gz')])
    const next = on('2026-11-28')

    expect(
      [
        full.code,
        full.out.trim().split(' ').slice(2),
        diff.code,
        diff.out.trim().split(' ').slice(2),
        files,
        fullBack,
        diffBack,
        next.out.trim().split(' ').slice(4),
      ],
      'GATE-DOCSTORE-INC',
    ).toEqual([
      0,
      ['3', '3', 'full', '3'],
      0,
      // the list holds the day's three files; the archive only the written-over one and the new one
      ['3', '3', 'diff', '2'],
      ['2026-11-20.full.tar.gz', '2026-11-20.lista', '2026-11-21.diff.tar.gz', '2026-11-21.lista'],
      { code: 0, out: 'visszaallitva 3 fajl, torolve 0, elter 0', tree: './document-store/2.pdf=y;./document-store/a/1.pdf=x;./document-store/c/4.pdf=w;' },
      // the full's 2.pdf is removed (the day's list does not name it), 1.pdf is the new content
      {
        code: 0,
        out: 'visszaallitva 3 fajl, torolve 1, elter 0',
        tree: './document-store/a/1.pdf=x2;./document-store/b/3.pdf=z;./document-store/c/4.pdf=w;',
      },
      ['full', '3'],
    ])
  })

  it('GATE-DOCSTORE-UNCHANGED: a day with nothing changed packs nothing, and its list is still the whole store', () => {
    const p = world(PROD)
    const env = join(p.dir, 'test.env')
    writeFileSync(env, readFileSync(env, 'utf-8') + 'BACKUP_TODAY=2026-11-20\n')
    p.run('backup-docstore')
    writeFileSync(env, readFileSync(env, 'utf-8') + 'BACKUP_TODAY=2026-11-21\n')
    const r = p.run('backup-docstore')
    expect(r.out.trim().split(' ').slice(2), 'GATE-DOCSTORE-UNCHANGED').toEqual(['2', '2', 'diff', '0'])
  })

  it('GATE-DOCSTORE-RESTORE-CHECKS: a file that differs from the list, or a missing archive, fails the restore', () => {
    const p = world(PROD)
    const env = join(p.dir, 'test.env')
    writeFileSync(env, readFileSync(env, 'utf-8') + 'BACKUP_TODAY=2026-11-20\n')
    p.run('backup-docstore')
    const docs = join(p.backups, 'dokumentumok')
    const run = (day: string) =>
      spawnSync('python3', [join(process.cwd(), 'scripts', 'host', 'docstore-visszaallit.py'), docs, day, mkdtempSync(join(p.dir, 'v-'))], {
        encoding: 'utf-8',
      })
    // the list says another content for 2.pdf: the restored file does not match it
    const lista = join(docs, '2026-11-20.lista')
    writeFileSync(lista, readFileSync(lista, 'utf-8').replace(/^\S+ (\d+ document-store\/2\.pdf)$/m, `${sha('MAS')} $1`))
    const differs = run('2026-11-20')
    // a difference whose full is gone
    writeFileSync(join(docs, '2026-11-22.lista'), '# kulonbseg 2026-11-15\n')
    writeFileSync(join(docs, '2026-11-22.diff.tar.gz'), '')
    const noBase = run('2026-11-22')
    // a base that is not a day (barracuda on #415): its name would become a path; refused before any archive is opened
    writeFileSync(join(docs, '2026-11-23.lista'), '# kulonbseg ../../x\n')
    const notADay = run('2026-11-23')
    const pack = spawnSync(
      'python3',
      [join(process.cwd(), 'scripts', 'host', 'docstore-csomag.py'), 'diff', join(p.dir, 'd.diff.tar.gz'), join(p.dir, 'd.lista'), lista, '../x'],
      { input: '', encoding: 'utf-8' },
    )
    expect(
      [
        differs.status,
        differs.stderr.includes('elter: document-store/2.pdf'),
        noBase.status,
        noBase.stderr.includes('hianyzik'),
        notADay.status,
        notADay.stderr.includes('ismeretlen lista-fejlec'),
        pack.status,
        pack.stderr.includes('nem datum'),
        existsSync(join(p.dir, 'd.lista')),
      ],
      'GATE-DOCSTORE-RESTORE-CHECKS',
    ).toEqual([1, true, 1, true, 1, true, 1, true, false])
  })

  it('GATE-DOCSTORE-PART: a stream that is not a tar leaves no archive, no list and no part file', () => {
    const dir = mkdtempSync(join(root, 'pack-'))
    const r = spawnSync(
      'python3',
      [join(process.cwd(), 'scripts', 'host', 'docstore-csomag.py'), 'full', join(dir, 'd.full.tar.gz'), join(dir, 'd.lista')],
      { input: 'nem tar', encoding: 'utf-8' },
    )
    expect([r.status, readdirSync(dir)], 'GATE-DOCSTORE-PART').toEqual([1, []])
  })

  it('GATE-DOCSTORE-GET: get, sum and put know the three parts, and a day before the change still by its single archive', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const day = today()
    p.run('backup-docstore')
    const legacy = join(p.backups, 'dokumentumok', '2026-11-01.tar.gz')
    writeFileSync(legacy, 'REGI')
    const lista = p.run(`backup-get docstore ${day} lista`)
    const put = s.run(`backup-put docstore ${day} lista ${sha(lista.out)}`, lista.out)
    const old = p.run('backup-sum docstore 2026-11-01')
    const bad = p.run(`backup-get docstore ${day} masik`)
    expect(
      [lista.out.startsWith('# teljes\n'), put.code, existsSync(join(s.backups, 'tavoli', 'dokumentumok', `${day}.lista`)), old.out.trim(), bad.code],
      'GATE-DOCSTORE-GET',
    ).toEqual([true, 0, true, `${sha('REGI')} 4`, 2])
  })

  it('GATE-BACKUP-PRUNE: dumps older than 14 days and document archives older than 7 go, the rest stays', () => {
    const w = world(PROD)
    const old = (rel: string, days: number) => {
      const file = join(w.backups, rel)
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, 'x')
      spawnSync('touch', ['-d', `${days} days ago`, file])
      return file
    }
    const files = [
      old('acropora/2026-09-01.dump', 20),
      old('acropora/2026-10-05.dump', 7),
      old('dokumentumok/2026-10-01.tar.gz', 10),
      old('dokumentumok/2026-10-08.tar.gz', 3),
      old('tavoli/acropora_ai/2026-09-02.dump', 20),
      // the weekly full and the lists stay 14 days, so a difference still kept has its full (card 976dd43f)
      old('dokumentumok/2026-11-10.full.tar.gz', 10),
      old('dokumentumok/2026-11-10.lista', 10),
      old('dokumentumok/2026-11-11.diff.tar.gz', 9),
      old('dokumentumok/2026-11-14.diff.tar.gz', 6),
      old('tavoli/dokumentumok/2026-10-20.full.tar.gz', 20),
      old('tavoli/dokumentumok/2026-10-20.lista', 20),
    ]
    const r = w.run('backup-prune')
    expect([r.code, files.map(existsSync)], 'GATE-BACKUP-PRUNE').toEqual([
      0,
      [false, true, false, true, false, true, true, false, true, false, false],
    ])
  })
})

describe('fleet-gate: what does not pass', () => {
  it('GATE-DENY: shells, docker itself, metacharacters, other targets, the other host\'s operations and extra arguments are refused before docker is called', () => {
    const p = world(PROD)
    const s = world(STAGE)
    const refused: Array<[ReturnType<typeof world>, string | undefined, string?]> = [
      [p, undefined],
      [p, ''],
      [p, 'docker info'],
      [p, 'docker run -v /:/host alpine sh'],
      [p, 'bash'],
      [p, 'sh -c id'],
      [p, `docker exec ${OS_DB} sh`],
      [p, 'ps; id'],
      [p, 'ps $(id)'],
      [p, 'ps `id`'],
      [p, 'ps && id'],
      [p, 'ps | sh'],
      [p, 'ps > /tmp/x'],
      [p, 'ps\nbash'], // read takes only the first line: the filter is what refuses the rest
      [p, 'ps\tid'],
      [p, 'ps -a'],
      [p, 'system-df -v'],
      [p, 'df /etc'],
      [p, `psql-ro ${OS_DB} acropora acropora`, 'select 1;'], // the caller names no user any more: the role is the gate's
      [p, `psql-ro ${OS_DB} postgres`, 'select 1;'], // another database
      [p, 'psql-ro idegen-kontener acropora', 'select 1;'],
      [p, `psql-ro ${OS_DB} acropora html`, 'select 1;'],
      [p, `psql-ro ${OS_DB} acropora tuples extra`, 'select 1;'], // a word too many
      // the stage OS target: only its own database, only on the stage host
      [s, `psql-ro ${STAGE_OS_DB} acropora`, 'select 1;'],
      [s, `psql-ro ${STAGE_OS_DB} acropora_ai`, 'select 1;'],
      [s, `psql-ro ${STAGE_OS_DB} postgres`, 'select 1;'],
      [p, `psql-ro ${STAGE_OS_DB} acropora_staging`, 'select 1;'],
      [s, `pg-dump ${STAGE_OS_DB} acropora_staging fleet_ro`],
      [p, `psql-ro ${OS_DB} acropora`, '\\! id'],
      [p, `psql-ro ${OS_DB} acropora`, 'select 1 \\g /tmp/x'],
      [p, `pg-dump ${OS_DB} acropora postgres`],
      [p, `pg-dump ${AI_DB} acropora_ai acropora_ai`], // the AI database is the other host's
      [p, 'image-prune-2h'], // stage only
      [p, 'restore-probe'], // stage only
      [p, 'restore-probe ondemand'],
      [s, 'restore-probe os'],
      [s, 'restore-probe ondemand os'],
      [s, 'ondemand-counts 1766690000'], // prod only
      [p, 'ondemand-counts'],
      [p, 'ondemand-counts 176669000'],
      [p, 'ondemand-counts 17666900000'],
      [p, 'ondemand-counts 1766690000 1'],
      [p, 'ondemand-counts 176669000)'],
      [p, 'ondemand-counts 1766690x00'],
      [p, `pg-dump ${ONDEMAND_DB} ondemand postgres`],
      [s, `pg-dump ${ONDEMAND_DB} ondemand ondemand`],
      [p, `psql-ro ${ONDEMAND_DB} ondemand`, 'select 1;'], // no free query on the film scripts
      [p, `backup-db ${ONDEMAND_DB} ondemand ondemand x`],
      [s, 'env-get'], // prod only
      [s, 'docstore-tar'],
      [p, 'backup-get dump acropora ../../etc/passwd'],
      [p, 'backup-get dump nincs 2026-10-12'],
      [p, `backup-put dump acropora 2026-10-12 ${ZEROS}`, 'x'], // prod receives only the AI dump
      [p, `backup-put dump acropora_ai nem-datum ${ZEROS}`, 'x'], // the name is the date, and only a date
      [s, `backup-put dump acropora ${today()}`, 'x'], // no expected sha256
      [s, `backup-put dump acropora ${today()} ${'A'.repeat(64)}`, 'x'], // not lower-case hex
      [s, `backup-put dump acropora ${today()} abc`, 'x'], // not 64 long
      [s, `backup-sum dump acropora ${today()}`], // stage hands out only the AI dump
      [p, 'env-names x'],
      [s, 'psql-ro coolify-db coolify', 'select 1;'],
      [p, 'x'.repeat(201)],
      [p, 'app-log'], // no app
      [p, `app-log ${OS_DB}`], // a database container is not an app on the list
      [p, 'app-log coolify-db'],
      [p, `app-log ${API} 0`],
      [p, `app-log ${API} 5001`],
      [p, `app-log ${API} 99999`],
      [p, `app-log ${API} 0500`], // a leading zero is not a number the gate takes
      [p, `app-log ${API} abc`],
      [p, `app-log ${API} -5`],
      [p, `app-log ${API} 10 --follow`],
      [p, `app-log ${API} --follow`],
      [s, `app-log ${API}`], // prod only
      [p, `app-log ${PARTNER}`], // listed, but no running container by that key: refused, not another one
    ]
    const wrong: string[] = []
    for (const [w, command, input] of refused) {
      const r = w.run(command, input ?? '')
      const dockerCalls = r.calls.filter((c) => c.startsWith('docker') && !c.startsWith('docker [ps] [--format] [{{.Names}}]'))
      const logged = r.calls.some((c) => c.startsWith('logger') && c.includes('deny'))
      if (r.code !== 2 || dockerCalls.length > 0 || !logged || !r.err.includes('elutasítva'))
        wrong.push(`${String(command).slice(0, 40)}: code ${r.code}, docker ${dockerCalls.length}, logged ${logged}`)
    }
    expect(wrong, 'GATE-DENY').toEqual([])
  })

  it('GATE-QUOTE-SYNC-DENY: no data, too much data, another word, the other host, or a program that is not root\'s alone: refused before docker', () => {
    const json = '{"templates":[],"snippets":[]}'
    const deny = (setUp: (w: ReturnType<typeof world>) => void, command: string, input: string, host = PROD) => {
      const w = world(host)
      setUp(w)
      const r = w.run(command, input)
      const docker = r.calls.filter((c) => c.startsWith('docker'))
      return `${r.code} docker=${docker.length} ${r.err.includes('elutasítva') ? 'elutasítva' : r.err.trim()}`
    }
    const none = () => {}
    const results = [
      deny(none, 'quote-templates-sync plan', json, STAGE), // prod only
      deny(none, 'quote-templates-sync', json),
      deny(none, 'quote-templates-sync run', json),
      deny(none, 'quote-templates-sync apply now', json),
      deny(none, 'quote-templates-sync plan', ''),
      deny(none, 'quote-templates-sync plan', 'x'.repeat(262145)),
      deny((w) => chmodSync(w.prog, 0o664), 'quote-templates-sync plan', json), // group-writable program
      deny((w) => chmodSync(w.prog, 0o646), 'quote-templates-sync plan', json), // world-writable program
      deny((w) => chmodSync(w.lib, 0o775), 'quote-templates-sync plan', json), // a directory others may write: the file can be swapped
      deny((w) => rmSync(w.prog), 'quote-templates-sync plan', json), // not installed
      deny((w) => {
        // a link to a file the caller could write
        const target = join(w.dir, 'masik.mjs')
        writeFileSync(target, 'x')
        rmSync(w.prog)
        spawnSync('ln', ['-s', target, w.prog])
      }, 'quote-templates-sync plan', json),
      deny((w) => {
        rmSync(w.prog)
        mkdirSync(w.prog, { mode: 0o755 }) // a directory, not a file
      }, 'quote-templates-sync plan', json),
      deny((w) => writeFileSync(join(w.dir, 'test.env'), readFileSync(join(w.dir, 'test.env'), 'utf-8') + 'QUOTE_SYNC_OWNER="root:root"\n'), 'quote-templates-sync plan', json), // another owner
    ]
    expect(results, 'GATE-QUOTE-SYNC-DENY').toEqual(Array(results.length).fill('2 docker=0 elutasítva'))
    // and at the size limit itself it passes
    expect(world(PROD).run('quote-templates-sync plan', 'x'.repeat(262144)).code, 'GATE-QUOTE-SYNC-DENY limit').toBe(0)
  })

  it('GATE-OVERRIDE-TEST-ONLY: a host table function from the environment is ignored without --test-env', () => {
    const r = spawnSync('bash', [GATE], {
      env: { PATH: process.env.PATH, SSH_ORIGINAL_COMMAND: 'uptime', 'BASH_FUNC_host_config_override%%': '() { OPS="uptime"; }' },
    })
    expect(r.status, 'GATE-OVERRIDE-TEST-ONLY').toBe(2)
  })

  it('GATE-UNKNOWN-HOST: on a host the gate does not know, nothing passes', () => {
    const w = world('valami-mas-gep')
    expect([w.run('ps').code, w.run('uptime').code], 'GATE-UNKNOWN-HOST').toEqual([2, 2])
  })
})

describe('fleet-gate: the callers', () => {
  const callers = [
    'scripts/eles-verziok.sh',
    'scripts/jev/build_known.py',
    'scripts/kirakat-telepites.sh',
    'scripts/lemez-allapot.sh',
    'scripts/precheck/stage-gyorsitotar.sh',
    'scripts/precheck/lemez-kapu.sh',
    'scripts/szamla-dupla-ellenorzo.sh',
    'scripts/ai-db-nas-mentes.sh',
    'scripts/visszaallitasi-proba.sh',
    'scripts/arajanlat-sablon-elesre.sh',
  ]
  const text = (file: string) => readFileSync(join(process.cwd(), file), 'utf-8')

  it('GATE-CALLERS-NO-RAW: no caller sends docker or df itself any more (comments aside)', () => {
    const raw = callers.flatMap((file) =>
      text(file)
        .split('\n')
        .map((line, i) => [i + 1, line.split(' #')[0]!] as const)
        .filter(([, code]) => !/^\s*#/.test(code) && !/^\s*echo /.test(code) && /docker (exec|ps|system|run|builder|image)|["'](df) -/.test(code))
        .map(([n, code]) => `${file}:${n}: ${code.trim()}`),
    )
    expect(raw, 'GATE-CALLERS-NO-RAW').toEqual([])
  })

  it('GATE-CALLERS-PASS: every command a caller sends passes the gate on the host it goes to', () => {
    // [the caller, the host, the command it sends, text the caller must hold for it]
    const sent: Array<[string, string, string, string]> = [
      ['scripts/eles-verziok.sh', PROD, 'ps', '  ps 2>&1'],
      ['scripts/jev/build_known.py', PROD, `psql-ro ${OS_DB} acropora tuples-pipe`, '"psql-ro", CONTAINER, "acropora", "tuples-pipe"'],
      ['scripts/kirakat-telepites.sh', STAGE, 'coolify-deployments 6sbolw7oedo5sdffhpswdoyt', 'coolify-deployments "$UUID_APP"'],
      ['scripts/kirakat-telepites.sh', STAGE, 'coolify-deploy-log 6sbolw7oedo5sdffhpswdoyt', 'coolify-deploy-log "$2"'],
      ['scripts/lemez-allapot.sh', PROD, 'df', 'prod df'],
      ['scripts/lemez-allapot.sh', PROD, 'system-df', 'prod system-df'],
      ['scripts/lemez-allapot.sh', STAGE, 'df', 'stage df'],
      ['scripts/lemez-allapot.sh', STAGE, 'system-df', 'stage system-df'],
      ['scripts/lemez-allapot.sh', STAGE, 'builder-prune', 'builder-prune'],
      ['scripts/precheck/stage-gyorsitotar.sh', STAGE, 'df -P', 'gate df -P'],
      ['scripts/precheck/stage-gyorsitotar.sh', STAGE, 'system-df --format', 'gate system-df --format'],
      ['scripts/precheck/lemez-kapu.sh', PROD, 'df -P', 'gate 2 df -P'],
      ['scripts/precheck/lemez-kapu.sh', PROD, 'system-df --format', 'gate 7 system-df --format'],
      ['scripts/szamla-dupla-ellenorzo.sh', PROD, `psql-ro ${OS_DB} acropora tuples-spaced-pipe`, `psql-ro ${OS_DB} acropora tuples-spaced-pipe`],
      ['scripts/ai-db-nas-mentes.sh', STAGE, `pg-dump ${AI_DB} acropora_ai acropora_ai`, 'pg-dump "$AI_CONTAINER" "$AI_DB_NAME" "$AI_DB_USER"'],
      ['scripts/ai-db-nas-mentes.sh', STAGE, `pg-restore-list ${AI_DB}`, 'pg-restore-list "$AI_CONTAINER"'],
      ['scripts/visszaallitasi-proba.sh', STAGE, 'restore-probe', 'sssh restore-probe < '],
      ['scripts/visszaallitasi-proba.sh', STAGE, 'restore-probe ondemand', 'sssh restore-probe ondemand < '],
      ['scripts/visszaallitasi-proba.sh', PROD, 'ondemand-counts 1766690000', 'ondemand-counts "$FT"'],
      ['scripts/ai-db-nas-mentes.sh', PROD, `pg-dump ${ONDEMAND_DB} ondemand ondemand`, `AI_CONTAINER=${ONDEMAND_DB}`],
      ['scripts/visszaallitasi-proba.sh', STAGE, `psql-ro ${AI_DB} acropora_ai tuples`, 'sssh psql-ro "$AI_LIVE" acropora_ai tuples'],
      ['scripts/arajanlat-sablon-elesre.sh', PROD, 'quote-templates-sync plan', 'quote-templates-sync "$MODE" < "$FILE"'],
      ['scripts/arajanlat-sablon-elesre.sh', PROD, 'quote-templates-sync apply', 'quote-templates-sync "$MODE" < "$FILE"'],
    ]
    const worlds: Record<string, ReturnType<typeof world>> = { [PROD]: world(PROD), [STAGE]: world(STAGE) }
    const wrong: string[] = []
    for (const [file, host, command, held] of sent) {
      if (!text(file).includes(held)) wrong.push(`${file}: does not hold ${held}`)
      const r = worlds[host]!.run(command, 'select 1;')
      if (r.code !== 0) wrong.push(`${file} on ${host}: ${command} -> ${r.code} ${r.err.trim()}`)
    }
    expect(wrong, 'GATE-CALLERS-PASS').toEqual([])
  })
})

describe('fleet-gate: fleet-ro-grant (the no-command-line plan, point A)', () => {
  const COMMIT = 'c0ffee0123456789abcdef0123456789abcdef01'
  /** A prod world with a GitHub stub (the compare answer and the document at the commit) and a state dir. */
  function grantWorld() {
    const w = world(PROD)
    const env = join(w.dir, 'test.env')
    const curl = join(w.dir, 'curl')
    writeFileSync(curl, `#!/bin/bash
printf 'curl' >> "${w.dir}/calls.log"; for a in "$@"; do printf ' [%s]' "$a" >> "${w.dir}/calls.log"; done; echo >> "${w.dir}/calls.log"
url="\${@: -1}"
case "$url" in
  *"/compare/"*) f="${w.dir}/compare.json" ;;
  *"/commits/main") if [ -f "${w.dir}/main-head" ]; then cat "${w.dir}/main-head"; else printf '%s' "${COMMIT}"; fi; exit 0 ;;
  *"/docs/fleet-gate.md") s="\${url%/docs/fleet-gate.md}"; s="\${s##*/}"; f="${w.dir}/doc-\$s.md"; [ -f "$f" ] || f="${w.dir}/doc.md" ;;
  *) exit 22 ;;
esac
[ -f "$f" ] || exit 22
cat "$f"
`)
    chmodSync(curl, 0o755)
    const state = join(w.dir, 'grant-state')
    writeFileSync(env, readFileSync(env, 'utf-8') + `CURL=${curl}\nGRANT_STATE_DIR=${state}\nGRANT_TODAY=2026-10-19\n`)
    const run = (command: string, role?: string, input = '') => {
      const r = spawnSync('bash', [GATE, '--test-env', env, ...(role ? [role] : [])], {
        env: { PATH: process.env.PATH, SSH_ORIGINAL_COMMAND: command }, input,
      })
      const log = join(w.dir, 'calls.log')
      const calls = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean) : []
      writeFileSync(log, '')
      return { code: r.status, out: r.stdout.toString(), err: r.stderr.toString(), calls }
    }
    const doc = (block: string, extra = '') => writeFileSync(join(w.dir, 'doc.md'), `# fleet-gate\n\nszoveg\n\n\`\`\`fleet-ro-grant\n${block}\`\`\`\n${extra}`)
    const onMain = (yes: boolean) => writeFileSync(join(w.dir, 'compare.json'), `{"status": "${yes ? 'ahead' : 'diverged'}", "ahead_by": 3, "behind_by": ${yes ? 0 : 2}, "files": [{"status": "modified"}]}`)
    const sql = () => (existsSync(w.sql) ? readFileSync(w.sql, 'utf-8') : '')
    const psqlCalls = (calls: string[]) => calls.filter((c) => c.startsWith('docker') && c.includes('[psql]'))
    return { w, run, doc, onMain, sql, psqlCalls, state: join(state, `alkalmazott-${OS_DB}-acropora.txt`) }
  }
  const BASE = '# tábla oszlopok lejárat indok\nExternalBillingDocument documentNumber,source,cancelled tartos B8 alaplista\n'
  const DATED = 'BankTransaction id,amount 2026-11-17 bejövő kifizetettség (10-17)\n'
  const TODAY = 'PurchaseInvoice id 2026-10-19 a lejárat napja még él\n'
  const OLD = 'Supplier taxNumber 2026-10-18 lejárt tegnap\n'

  it('GRANT-PLAN: terv takes the list from GitHub at a commit on main, wants the lasting and the living lines, and rolls back', () => {
    const g = grantWorld()
    g.onMain(true)
    g.doc(BASE + DATED + TODAY + OLD)
    const r = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} terv`, undefined, 'BankTransaction id 2030-01-01 a hívó listája\n')
    const sql = g.sql()
    const psql = g.psqlCalls(r.calls)
    expect([
      r.code,
      r.calls.filter((c) => c.startsWith('curl')).map((c) => c.includes(`/compare/${COMMIT}...main`) || c.includes(`/${COMMIT}/docs/fleet-gate.md`) || c.includes('/commits/main')),
      psql.length, psql[0]?.includes('[-U] [fleet_ro_grantor] [-d] [acropora]'),
      ['BankTransaction','amount', 'BankTransaction','id', 'ExternalBillingDocument','cancelled', 'ExternalBillingDocument','documentNumber', 'ExternalBillingDocument','source', 'PurchaseInvoice','id']
        .reduce<string[]>((acc, x, i, all) => (i % 2 ? acc : [...acc, `('${x}', '${all[i + 1]}')`]), []).every((pair) => sql.includes(pair)),
      sql.includes("'Supplier'"), sql.includes('2030-01-01'), sql.trim().endsWith('ROLLBACK;'),
      (sql.match(/ TO fleet_ro'/g) ?? []).length, /\bTO (?!fleet_ro')\w+'/.test(sql), // the NOTICE and the EXECUTE, both fixed
      r.out.includes(`commit ${COMMIT}`) && r.out.includes('ma 2026-10-19'),
    ], 'GRANT-PLAN').toEqual([0, [true, true, true], 1, true, true, false, false, true, 2, false, true])
  })

  it('GRANT-APPLY: alkalmaz only with the executor\'s key, then COMMIT and the applied list kept for szukit', () => {
    const g = grantWorld()
    g.onMain(true)
    g.doc(BASE + DATED + OLD)
    const agent = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} alkalmaz`)
    const agentPsql = g.psqlCalls(agent.calls).length
    const exec = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} alkalmaz`, 'vegrehajto')
    const kept = existsSync(g.state) ? readFileSync(g.state, 'utf-8') : ''
    const unknown = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} terv`, 'admin')
    expect([
      agent.code, agentPsql, exec.code, g.sql().trim().endsWith('COMMIT;'),
      kept.startsWith(`# commit ${COMMIT}, 2026-10-19\n`), kept.includes('Supplier taxNumber 2026-10-18'), kept.includes('ExternalBillingDocument source tartos'),
      unknown.code, g.psqlCalls(unknown.calls).length,
    ], 'GRANT-APPLY').toEqual([2, 0, 0, true, true, true, true, 2, 0])
  })

  it('GRANT-REFUSE: a commit off main, a credential column, a lasting line outside the base, no date, a bad name, two blocks: nothing reaches psql', () => {
    const cases: Array<[string, string, boolean, string]> = [
      ['off main', BASE, false, ''],
      ['blocked by the fixed list', 'User passwordHash 2026-11-01 kell\n', true, ''],
      ['blocked by the name pattern', 'Integration apiToken 2026-11-01 kell\n', true, ''],
      ['lasting outside the base', 'Supplier taxNumber tartos kell\n', true, ''],
      ['no date and no reason', 'Supplier taxNumber\n', true, ''],
      ['a date that is not one', 'Supplier taxNumber 2026-13-40 kell\n', true, ''],
      ['a quote in a name', 'Supplier tax"Number 2026-11-01 kell\n', true, ''],
      ['a twice named column', 'Supplier taxNumber 2026-11-01 egy\nSupplier taxNumber 2026-11-02 ketto\n', true, ''],
      ['two blocks', BASE, true, '\n```fleet-ro-grant\nSupplier taxNumber 2026-11-01 masik\n```\n'],
    ]
    const results = cases.map(([name, block, main, extra]) => {
      const g = grantWorld()
      g.onMain(main)
      g.doc(block, extra)
      const r = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} terv`)
      return [name, r.code, g.psqlCalls(r.calls).length]
    })
    const g = grantWorld()
    const shape = [
      g.run(`fleet-ro-grant ${OS_DB} acropora c0ffee terv`).code, // a short commit
      g.run(`fleet-ro-grant ${OS_DB} masik ${COMMIT} terv`).code, // another database
      g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} torol`).code, // another mode
      world(STAGE).run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} terv`).code, // the stage host has no such operation
    ]
    expect([results, shape], 'GRANT-REFUSE').toEqual([cases.map(([name]) => [name, 2, 0]), [2, 2, 2, 2]])
  })

  it('GRANT-DOC: the list block in docs/fleet-gate.md passes the gate\'s own checks, 125 columns, the B8 base lasting', () => {
    const g = grantWorld()
    g.onMain(true)
    writeFileSync(join(g.w.dir, 'doc.md'), readFileSync(join(process.cwd(), 'docs', 'fleet-gate.md'), 'utf-8'))
    const r = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} terv`)
    const pairs: string[] = g.sql().match(/\('[A-Za-z_][A-Za-z0-9_]*', '[A-Za-z_][A-Za-z0-9_]*'\)/g) ?? []
    // The gate's own refusal goes into the message: on 2026-10-19 this assertion failed once in CI
    // ([2, 0, false, false], PR #243 job 118028152528) with no way to see which check refused the list.
    expect([r.code, new Set(pairs).size, pairs.includes("('_prisma_migrations', 'migration_name')"), pairs.includes("('NavIncomingInvoice', 'purchaseInvoiceId')"), pairs.includes("('GameQuestion', 'prizeImageId')")],
      `GRANT-DOC (gate stderr: ${r.err.trim().slice(0, 400) || 'empty'})`)
      // 125: the game's questions (GameQuestion, 11 columns; Balázs, 2026-11-06 09:28 UTC) on top of the earlier 114
      .toEqual([0, 125, true, true, true])
  })

  // THE PIPE THAT BROKE ON SIZE (task fleet-gate-sigpipe-20261123): the block and the compare answer went through `printf | awk/grep -q`
  // under pipefail, and a consumer that leaves early made a writer past the 64 KB pipe buffer die of SIGPIPE: a silent 2, or a false
  // "not on main". With a document and a compare answer far past the buffer, the plan must still pass.
  it('GRANT-DOC-BIG: a document and a compare answer far past a pipe buffer still give the plan, no silent 2', () => {
    const g = grantWorld()
    g.doc(BASE, 'x'.repeat(200_000) + '\n')
    // pretty-printed, as GitHub sends it: grep -q leaves after the behind_by LINE, so a one-line answer would not show the break
    const files = Array.from({ length: 3000 }, (_, i) => `    {"filename": "f${i}.ts", "status": "modified", "patch": "${'y'.repeat(60)}"}`).join(',\n')
    writeFileSync(join(g.w.dir, 'compare.json'), `{\n  "status": "ahead",\n  "ahead_by": 3,\n  "behind_by": 0,\n  "files": [\n${files}\n  ]\n}\n`)
    const r = g.run(`fleet-ro-grant ${OS_DB} acropora ${COMMIT} terv`)
    expect([r.code, g.sql().includes("('ExternalBillingDocument', 'documentNumber')"), r.err.trim()], 'GRANT-DOC-BIG').toEqual([0, true, ''])
  })

  // UNTIL THE LIVE GATE IS REINSTALLED it is the old code (acrobot 59574): there the pipe breaks once the part of docs/fleet-gate.md after
  // the list block passes the 64 KB pipe buffer (measured: 0/200 at 51 637 bytes, 200/200 at 70 000), and the live fleet-ro-grant refuses
  // with no word. The CI keeps the margin; take this guard out only with the reinstall.
  it('GRANT-DOC-MARGIN: the part of docs/fleet-gate.md after the list block stays under 60 000 bytes while the live gate is the old code', () => {
    const doc = readFileSync(join(process.cwd(), 'docs', 'fleet-gate.md'))
    const start = doc.indexOf('```fleet-ro-grant')
    const end = doc.indexOf('```', start + 10)
    expect([start > 0, end > start, doc.length - end < 60_000], `GRANT-DOC-MARGIN: ${doc.length - end} bytes after the block`).toEqual([true, true, true])
  })

  it('GRANT-STALE: an older main commit whose list a later PR changed is refused; one whose list main still holds passes', () => {
    const OLDER = 'a'.repeat(40)
    const HEAD = 'b'.repeat(40)
    const g = grantWorld()
    g.onMain(true)
    writeFileSync(join(g.w.dir, 'main-head'), HEAD)
    // the older commit still has a line main took out since
    writeFileSync(join(g.w.dir, `doc-${OLDER}.md`), `\`\`\`fleet-ro-grant\n${BASE}${DATED}\`\`\`\n`)
    writeFileSync(join(g.w.dir, `doc-${HEAD}.md`), `\`\`\`fleet-ro-grant\n${BASE}\`\`\`\n`)
    const stale = g.run(`fleet-ro-grant ${OS_DB} acropora ${OLDER} alkalmaz`, 'vegrehajto')
    const stalePsql = g.psqlCalls(stale.calls).length
    // another PR merged since, but the list is the same: the approval does not lapse
    writeFileSync(join(g.w.dir, `doc-${HEAD}.md`), `masik szoveg\n\`\`\`fleet-ro-grant\n${BASE}${DATED}\`\`\`\n`)
    const same = g.run(`fleet-ro-grant ${OS_DB} acropora ${OLDER} terv`)
    expect([stale.code, stale.err.includes('változott a main-en'), stalePsql, same.code, g.psqlCalls(same.calls).length], 'GRANT-STALE')
      .toEqual([2, true, 0, 0, 1])
  })

  it('GRANT-DOC-STEPS: the install steps check the same blocked columns as the gate (pattern and fixed list)', () => {
    const gate = readFileSync(GATE, 'utf-8')
    const doc = readFileSync(join(process.cwd(), 'docs', 'fleet-gate.md'), 'utf-8')
    const fixed = (gate.match(/^GRANT_BLOCKED_COLUMNS="([^"]+)"/m)?.[1] ?? '').split(' ')
    const pattern = gate.match(/\*password\*\|[^)]+\) return 0/)?.[0].replace(/\) return 0$/, '').split('|').map((x) => x.replace(/\*/g, '')) ?? []
    const steps = doc.slice(doc.indexOf('### Balázs lépései'), doc.indexOf('**Visszaállítás:**'))
    const sqlPattern = '(' + pattern.join('|') + ')'
    expect([
      fixed.length > 10, pattern.length > 10,
      (steps.match(new RegExp(sqlPattern.replace(/[()|]/g, (c) => '\\' + c), 'g')) ?? []).length,
      fixed.filter((tc) => !steps.includes(`('${tc.split('.')[0]}', '${tc.split('.')[1]}')`)),
    ], 'GRANT-DOC-STEPS').toEqual([true, true, 2, []])
  })

  it('GRANT-NARROW: szukit revokes only the expired lines of the last applied list, never the caller\'s, never past its cap', () => {
    const g = grantWorld()
    const none = g.run(`fleet-ro-grant ${OS_DB} acropora szukit`)
    mkdirSync(join(g.w.dir, 'grant-state'), { recursive: true })
    writeFileSync(g.state, `# commit ${COMMIT}, 2026-10-01\nExternalBillingDocument source tartos\nBankTransaction id 2026-11-17\nPurchaseInvoice id 2026-10-19\nSupplier taxNumber 2026-10-18\nSupplier name 2026-09-30\n`)
    const narrow = g.run(`fleet-ro-grant ${OS_DB} acropora szukit`, undefined, 'BankTransaction id 2000-01-01 a hívó listája\n')
    const sql = g.sql()
    writeFileSync(g.state, '# commit x\n' + Array.from({ length: 41 }, (_, i) => `T${i} c 2026-10-01\n`).join(''))
    const many = g.run(`fleet-ro-grant ${OS_DB} acropora szukit`)
    expect([
      none.code, none.out.includes('nincs alkalmazott lista'), g.psqlCalls(none.calls).length,
      narrow.code, sql.includes("('Supplier', 'name')") && sql.includes("('Supplier', 'taxNumber')"),
      ["'BankTransaction'", "'PurchaseInvoice'", "'ExternalBillingDocument'"].map((t) => sql.includes(t)),
      sql.includes('REVOKE SELECT (%I) ON %I FROM fleet_ro'), sql.includes('GRANT SELECT (%I)'), sql.trim().endsWith('COMMIT;'),
      many.code, g.psqlCalls(many.calls).length,
    ], 'GRANT-NARROW').toEqual([0, true, 0, 0, true, [false, false, false], true, false, true, 2, 0])
  })
})

describe('fleet-gate: the install step', () => {
  it('GATE-INSTALL-SHA: the sha256 -c lines Balázs runs are the sha256 of the files in this tree', () => {
    const docs = readFileSync(join(process.cwd(), 'docs', 'fleet-gate.md'), 'utf-8')
    const fileSha = (rel: string) => createHash('sha256').update(readFileSync(join(process.cwd(), rel))).digest('hex')
    expect(
      [
        ...['fleet-gate.sh', 'quote-templates-sync.mjs', 'naplo-szuro.py', 'docstore-csomag.py', 'docstore-visszaallit.py'].map((f) => docs.includes(`\n  ${fileSha(`scripts/host/${f}`)} ${f} `)),
      ],
      'GATE-INSTALL-SHA',
    ).toEqual([true, true, true, true, true])
  })

  it('GATE-INSTALL-ORDER: the documented block, RUN: a file that is not the reviewed one installs nothing, a filter that fails to install leaves the old gate, and the gate is the last file', () => {
    const docs = readFileSync(join(process.cwd(), 'docs', 'fleet-gate.md'), 'utf-8')
    const block = docs.split('```bash\n').map((b) => b.split('```')[0]).filter((b) => b.includes('naplo-szuro.py /usr/local/lib/fleet-gate/naplo-szuro'))
    expect(block.length, 'one install block').toBe(1)
    const files = ['fleet-gate.sh', 'quote-templates-sync.mjs', 'naplo-szuro.py', 'docstore-csomag.py', 'docstore-visszaallit.py']
    const attempt = (spoil: string, failing: string) => {
      const dir = mkdtempSync(join(root, 'install-'))
      const from = join(dir, 'tmp')
      mkdirSync(from)
      for (const f of files) writeFileSync(join(from, f), readFileSync(join(process.cwd(), 'scripts', 'host', f), 'utf-8') + (f === spoil ? '# changed\n' : ''))
      // `install` is a stub that logs the destination (and fails on the named one); /root and /tmp are the test's own folders
      const log = join(dir, 'installed')
      writeFileSync(log, '')
      const script = `install() { for last; do :; done; [ "$last" = "${failing}" ] && return 1; echo "$last" >> "${log}"; }\n` + block[0].replaceAll('/tmp/', `${from}/`).replace('cd /root', `cd "${dir}"`)
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf-8' })
      return { done: r.stdout.includes('KESZ'), installed: readFileSync(log, 'utf-8').split('\n').filter(Boolean) }
    }
    const good = attempt('', '')
    expect(good.done).toBe(true)
    expect(good.installed.length).toBe(6)
    expect(good.installed.at(-1)).toBe('/usr/local/sbin/fleet-gate')
    for (const f of files) expect(attempt(f, ''), f).toEqual({ done: false, installed: [] })
    const filterFails = attempt('', '/usr/local/lib/fleet-gate/naplo-szuro')
    expect([filterFails.done, filterFails.installed]).toEqual([false, ['/usr/local/lib/fleet-gate']])
  })
})

describe('fleet-gate: the night update install step', () => {
  it('GATE-FRISS-SHA: the three sha256 -c lines of the night update are the sha256 of the files in this tree', () => {
    const docs = readFileSync(join(process.cwd(), 'docs', 'fleet-ejjeli-frissites.md'), 'utf-8')
    const fileSha = (rel: string) => createHash('sha256').update(readFileSync(join(process.cwd(), rel))).digest('hex')
    expect(
      [
        docs.includes(`echo '${fileSha('scripts/host/ejjeli-frissites.sh')}  /usr/local/sbin/fleet-ejjeli-frissites' | sha256sum -c`),
        docs.includes(`echo '${fileSha('scripts/host/ejjeli-frissites.service')}  /etc/systemd/system/fleet-ejjeli-frissites.service' | sha256sum -c`),
        docs.includes(`echo '${fileSha('scripts/host/ejjeli-frissites.timer')}  /etc/systemd/system/fleet-ejjeli-frissites.timer' | sha256sum -c`),
      ],
      'GATE-FRISS-SHA',
    ).toEqual([true, true, true])
  })

  it('GATE-FRISS-IDOZITO: the timer is 01:30 Budapest, not persistent, no random delay; the service is root and runs the installed script', () => {
    const timer = readFileSync(join(process.cwd(), 'scripts', 'host', 'ejjeli-frissites.timer'), 'utf-8')
    const service = readFileSync(join(process.cwd(), 'scripts', 'host', 'ejjeli-frissites.service'), 'utf-8')
    const lines = (text: string) => text.split('\n').filter((l) => !l.startsWith('#'))
    expect(lines(timer)).toEqual(
      expect.arrayContaining(['OnCalendar=*-*-* 01:30:00 Europe/Budapest', 'Persistent=false', 'RandomizedDelaySec=0', 'Unit=fleet-ejjeli-frissites.service']),
    )
    expect(lines(service)).toEqual(
      expect.arrayContaining(['User=root', 'Type=oneshot', 'ExecStart=/usr/local/sbin/fleet-ejjeli-frissites']),
    )
  })
})

describe('fleet-gate: hosti-* (the no-command-line plan, point C)', () => {
  const COMMIT = 'c0ffee0123456789abcdef0123456789abcdef01'
  /** A prod world with the executor's client stubbed: it logs its arguments, as the gate hands them over. */
  function hostiWorld(withClient = true) {
    const w = world(PROD)
    const env = join(w.dir, 'test.env')
    const client = join(w.dir, 'hosti-kliens')
    if (withClient) {
      writeFileSync(client, `#!/bin/bash\nprintf 'hosti-kliens' >> "${w.dir}/calls.log"; for a in "$@"; do printf ' [%s]' "$a" >> "${w.dir}/calls.log"; done; echo >> "${w.dir}/calls.log"\necho '{"ok":true}'\n`)
      chmodSync(client, 0o755)
    }
    writeFileSync(env, readFileSync(env, 'utf-8') + `HOSTI_CLIENT=${client}\n`)
    const run = (command: string, role?: string) => {
      const r = spawnSync('bash', [GATE, '--test-env', env, ...(role ? [role] : [])], { env: { PATH: process.env.PATH, SSH_ORIGINAL_COMMAND: command } })
      const log = join(w.dir, 'calls.log')
      const calls = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean) : []
      writeFileSync(log, '')
      // the logger stub also writes to this log: only what the client was handed counts here
      return { code: r.status, out: r.stdout.toString(), err: r.stderr.toString(), calls: calls.filter((c) => c.startsWith('hosti-kliens')) }
    }
    return { w, run }
  }

  it('HOSTI-FORWARD: the three ops hand their checked words to the client, in a fixed first word, and nothing else runs', () => {
    const g = hostiWorld()
    const kerj = g.run(`hosti-kerj levelkozvetito telepit ${COMMIT} murena`)
    expect([kerj.code, kerj.out.trim(), kerj.calls]).toEqual([0, '{"ok":true}', [`hosti-kliens [kerj] [levelkozvetito] [telepit] [${COMMIT}] [murena]`]])
    expect(g.run('hosti-kerj vegrehajto up - acrobot').calls).toEqual(['hosti-kliens [kerj] [vegrehajto] [up] [-] [acrobot]'])
    expect(g.run('hosti-vegrehajt 1a2b3c4d 1559919876543210987').calls).toEqual(['hosti-kliens [vegrehajt] [1a2b3c4d] [1559919876543210987]'])
    expect(g.run('hosti-allapot').calls).toEqual(['hosti-kliens [allapot]'])
    expect(g.run('hosti-allapot 1a2b3c4d').calls).toEqual(['hosti-kliens [allapot] [1a2b3c4d]'])
    expect(g.run('hosti-kep levelkozvetito').calls).toEqual(['hosti-kliens [kep] [levelkozvetito]'])
    expect(g.run('hosti-naplo levelkozvetito').calls).toEqual(['hosti-kliens [naplo] [levelkozvetito] [200]'])
    expect(g.run('hosti-naplo levelkozvetito 1000').calls).toEqual(['hosti-kliens [naplo] [levelkozvetito] [1000]'])
  })

  it('HOSTI-ROLES: the agents\' key and the executor\'s key both ask, and neither gets more (the owner\'s answer decides)', () => {
    const g = hostiWorld()
    expect(g.run(`hosti-kerj levelkozvetito telepit ${COMMIT} murena`).code).toBe(0)
    expect(g.run(`hosti-kerj levelkozvetito telepit ${COMMIT} murena`, 'vegrehajto').code).toBe(0)
  })

  it.each([
    ['an upper-case project', `hosti-kerj Levelkozvetito telepit ${COMMIT} murena`],
    ['a project that starts with a digit', `hosti-kerj 1levelkozvetito telepit ${COMMIT} murena`],
    ['an underscore in the project', `hosti-kerj level_kozvetito telepit ${COMMIT} murena`],
    ['a verb off the list (prune)', `hosti-kerj levelkozvetito prune ${COMMIT} murena`],
    ['a verb off the list (down)', 'hosti-kerj levelkozvetito down - murena'],
    ['a short commit', 'hosti-kerj levelkozvetito telepit abc123 murena'],
    ['an upper-case commit', `hosti-kerj levelkozvetito telepit ${COMMIT.toUpperCase()} murena`],
    ['a requester with an underscore', `hosti-kerj levelkozvetito telepit ${COMMIT} mu_rena`],
    ['no requester', `hosti-kerj levelkozvetito telepit ${COMMIT}`],
    ['a fifth word', `hosti-kerj levelkozvetito telepit ${COMMIT} murena extra`],
    ['a short R', 'hosti-vegrehajt 1a2b 1559919876543210987'],
    ['an upper-case R', 'hosti-vegrehajt 1A2B3C4D 1559919876543210987'],
    ['a message id with a letter', 'hosti-vegrehajt 1a2b3c4d 15599198765432109ab'],
    ['one word only for vegrehajt', 'hosti-vegrehajt 1a2b3c4d'],
    ['two arguments for allapot', 'hosti-allapot 1a2b3c4d 1a2b3c4d'],
    ['a shell word', `hosti-kerj levelkozvetito telepit ${COMMIT} murena;id`],
    ['kep without a project', 'hosti-kep'],
    ['kep with an upper-case project', 'hosti-kep Levelkozvetito'],
    ['kep with two arguments', 'hosti-kep levelkozvetito extra'],
    ['naplo with 0 lines', 'hosti-naplo levelkozvetito 0'],
    ['naplo with 1001 lines', 'hosti-naplo levelkozvetito 1001'],
    ['naplo with a leading zero', 'hosti-naplo levelkozvetito 01'],
    ['naplo with a word as the lines', 'hosti-naplo levelkozvetito sok'],
    ['naplo with three arguments', 'hosti-naplo levelkozvetito 10 --follow'],
    ['naplo with a flag as the project', 'hosti-naplo --follow 10'],
    ['a command substitution', 'hosti-allapot $(id)'],
  ])('HOSTI-SHAPE: %s is refused and the client is never run', (_n, command) => {
    const g = hostiWorld()
    const r = g.run(command)
    expect([r.code, r.calls]).toEqual([2, []])
  })

  it('HOSTI-CLIENT: without the root-installed client the op is refused (nothing falls back to anything else)', () => {
    const g = hostiWorld(false)
    const r = g.run(`hosti-kerj levelkozvetito telepit ${COMMIT} murena`)
    expect([r.code, r.err.includes('hosti kliens nincs')]).toEqual([2, true])
  })

  it('HOSTI-HOSTS: only the production host has them; the stage host refuses all three', () => {
    const w = world(STAGE)
    expect(w.run(`hosti-kerj levelkozvetito telepit ${COMMIT} murena`).code).toBe(2)
    expect(w.run('hosti-allapot').code).toBe(2)
    expect(w.run('hosti-vegrehajt 1a2b3c4d 1559919876543210987').code).toBe(2)
    expect(w.run('hosti-kep levelkozvetito').code).toBe(2)
    expect(w.run('hosti-naplo levelkozvetito').code).toBe(2)
  })
})

describe('fleet-gate: the read verbs (the no-command-line plan, point G)', () => {
  // the secrets are assembled here from short pieces: no literal credential in this file
  const SECRET = ['Zk9', 'Qw3', 'Rt7', 'Lm2', 'Xp5'].join('')
  const withEnv = (w: ReturnType<typeof world>, extra: string) => writeFileSync(join(w.dir, 'test.env'), readFileSync(join(w.dir, 'test.env'), 'utf-8') + extra)

  it('G-LOG-FILTER: BOTH of the container\'s streams go through the filter: a secret on stderr does not leave, nor one on stdout', () => {
    const w = world(PROD)
    writeFileSync(join(w.dir, 'extra-out'), `2026-10-14T06:00:02Z password=${SECRET} seen\n`)
    writeFileSync(join(w.dir, 'extra-err'), `2026-10-14T06:00:03Z Error: connect postgres://app:${SECRET}@db/x failed\n{"msg":"{\\"token\\":\\"${SECRET}\\"}"}\n`)
    const r = w.run(`app-log ${API} 20`)
    expect(r.code).toBe(0)
    expect(r.out).not.toContain(SECRET)
    expect(r.err).not.toContain(SECRET)
    // the lines stay, the count line is last and says that something was taken out
    expect(r.out).toContain('naplo-sor')
    expect(r.out).toContain('hiba-sor')
    expect(r.out).toMatch(/\[TITOK\]/)
    expect(r.out.trimEnd().split('\n').at(-1)).toMatch(/^# szurve: [1-9]\d* elem$/)
  })

  it('G-LOG-NO-FILTER: without the filter file there is no log at all (a raw path does not exist)', () => {
    const w = world(PROD)
    withEnv(w, 'LOG_FILTER=/nonexistent/naplo-szuro\n')
    const r = w.run(`app-log ${API}`)
    expect([r.code, r.out, r.calls.filter((c) => c.startsWith('docker') && c.includes('[logs]'))]).toEqual([2, '', []])
    expect(r.err).toContain('naplo-szuro nincs telepitve')
  })

  it('G-LOG-FILTER-FAILS: a filter that fails releases NOTHING, whatever docker printed', () => {
    const w = world(PROD)
    const bad = join(w.dir, 'torott-szuro')
    writeFileSync(bad, '#!/bin/bash\ncat > /dev/null\nexit 3\n', { mode: 0o755 })
    withEnv(w, `LOG_FILTER=${bad}\n`)
    const r = w.run(`app-log ${API}`)
    expect([r.code, r.out]).toEqual([3, ''])
    expect(r.err).toContain('a naplot nem adom ki')
  })

  it('G-KEP: the fixed fields of a listed app\'s container, the template without Env, Mounts, Cmd, Entrypoint and Labels', () => {
    const w = world(PROD)
    const r = w.run(`kep ${API}`)
    expect([r.code, r.out]).toEqual([0, '/api-1|api:abcdef0|sha256:0123456789abcdef|2026-10-14T05:00:00Z|2026-10-14T05:01:00Z|running|0|-\n'])
    const call = r.calls.filter((c) => c.startsWith('docker')).at(-1)!
    expect(call).toContain(`[inspect] [--format]`)
    expect(call.endsWith(`[${API}-120000]`)).toBe(true)
    for (const forbidden of ['Env', 'Mounts', '.Cmd', 'Entrypoint', 'Labels', 'HostConfig', 'Args']) expect(call, forbidden).not.toContain(forbidden)
    expect(call).toContain('{{.Config.Image}}')
    expect(r.calls.some((c) => c.startsWith('logger') && c.includes(`op=kep ${API}`))).toBe(true)
  })

  it.each([
    ['no key', 'kep'],
    ['a database container (not an app on the list)', `kep ${OS_DB}`],
    ['coolify-db', 'kep coolify-db'],
    ['a second word', `kep ${API} extra`],
    ['a shell word', `kep ${API};id`],
  ])('G-KEP-DENY: %s is refused before docker is called', (_n, command) => {
    const r = world(PROD).run(command)
    expect([r.code, r.calls.filter((c) => c.startsWith('docker'))]).toEqual([2, []])
  })

  it('G-KEP-STAGE: the stage host has no kep list (the stage app names are the owner\'s data): refused, nothing runs', () => {
    const r = world(STAGE).run(`kep ${API}`)
    expect([r.code, r.calls.filter((c) => c.startsWith('docker'))]).toEqual([2, []])
  })
})

// frissites-* : the supervised night update's three verbs. The root timer script is tested in ejjeli-frissites.test.ts.
// WHAT TURNS THIS RED: an approval for another day than today or tomorrow (Budapest) getting through; a garbage date, an extra
// argument or a missing directory getting through; a half-written marker (the write is a rename); the verb working through a
// symlinked directory; visszavon removing anything but the marker; allapot printing a file that is not a small regular file.
describe('fleet-gate: frissites-* (the supervised night update)', () => {
  const MARKER = (w: ReturnType<typeof world>) => join(w.friss, 'jovahagyas')
  // the harness reads stdout as latin1 (binary-safe); these verbs print UTF-8 Hungarian
  const u8 = (out: string) => Buffer.from(out, 'latin1').toString('utf-8')

  it('GATE-FRISS-JOVAHAGY: today and tomorrow are written as one line, on both hosts, with no temporary file left', () => {
    for (const host of [PROD, STAGE]) {
      const w = world(host)
      const today = w.run('frissites-jovahagy 2026-12-11')
      const tomorrow = w.run('frissites-jovahagy 2026-12-12')
      expect([today.code, tomorrow.code], host).toEqual([0, 0])
      expect(readFileSync(MARKER(w), 'utf-8'), 'the second one replaced the first').toBe('2026-12-12\n')
      expect(readdirSync(w.friss), 'no temporary file').toEqual(['jovahagyas'])
      expect(today.calls.length, 'the allow line goes to logger').toBeGreaterThan(0)
    }
  })

  it('GATE-FRISS-DATUM: yesterday, three days on, a nonexistent day, garbage and the wrong argument count are refused and write nothing', () => {
    const w = world(PROD)
    const refused = [
      'frissites-jovahagy 2026-12-10',
      'frissites-jovahagy 2026-12-14',
      'frissites-jovahagy 2026-12-13',
      'frissites-jovahagy 2026-02-30',
      'frissites-jovahagy 2026-13-01',
      'frissites-jovahagy holnap',
      'frissites-jovahagy 20261211',
      'frissites-jovahagy 2026-12-11 2026-12-12',
      'frissites-jovahagy',
      'frissites-jovahagy 2026-12-11;reboot',
    ]
    const results = refused.map((c) => [c, w.run(c).code])
    expect(results.filter(([, code]) => code !== 2), 'GATE-FRISS-DATUM').toEqual([])
    expect(readdirSync(w.friss), 'nothing was written').toEqual([])
  })

  it('GATE-FRISS-KONYVTAR: a missing directory or a symlinked one is refused', () => {
    const missing = world(PROD)
    rmSync(missing.friss, { recursive: true })
    expect(missing.run('frissites-jovahagy 2026-12-11').code).toBe(2)
    const linked = world(PROD)
    const real = join(linked.dir, 'real')
    mkdirSync(real)
    rmSync(linked.friss, { recursive: true })
    symlinkSync(real, linked.friss)
    expect(linked.run('frissites-jovahagy 2026-12-11').code).toBe(2)
    expect(readdirSync(real), 'nothing reached the link target').toEqual([])
  })

  it('GATE-FRISS-VISSZAVON: removes only the marker (a symlink marker itself, never its target), and says when there is none', () => {
    const w = world(PROD)
    expect(u8(w.run('frissites-visszavon').out)).toContain('nincs jóváhagyás')
    w.run('frissites-jovahagy 2026-12-11')
    expect(existsSync(MARKER(w))).toBe(true)
    expect(u8(w.run('frissites-visszavon').out)).toContain('törölve')
    expect(existsSync(MARKER(w))).toBe(false)
    const target = join(w.dir, 'important.txt')
    writeFileSync(target, 'keep')
    symlinkSync(target, MARKER(w))
    expect(w.run('frissites-visszavon').code).toBe(0)
    expect([existsSync(MARKER(w)), readFileSync(target, 'utf-8')]).toEqual([false, 'keep'])
    expect(w.run('frissites-visszavon extra').code, 'an argument is refused').toBe(2)
  })

  it('GATE-FRISS-ALLAPOT: the marker and the last 40 log lines; a symlink, an oversized file or a missing log is named, not read', () => {
    const w = world(STAGE)
    const empty = w.run('frissites-allapot')
    expect([empty.code, u8(empty.out)]).toEqual([0, expect.stringContaining('jóváhagyás: nincs')])
    expect(u8(empty.out)).toContain('(nincs napló)')
    w.run('frissites-jovahagy 2026-12-12')
    writeFileSync(w.frissLog, Array.from({ length: 100 }, (_, i) => `sor ${i + 1}`).join('\n') + '\n')
    const shown = u8(w.run('frissites-allapot').out)
    const lines = shown.split('\n')
    expect(shown).toContain('jóváhagyás: 2026-12-12')
    expect(lines).toContain('sor 100')
    expect(lines).toContain('sor 61')
    expect(lines, 'the 41st from the end is not shown').not.toContain('sor 60')
    // a marker that is not a small regular file is described, never printed
    rmSync(MARKER(w))
    writeFileSync(MARKER(w), 'x'.repeat(200))
    expect(u8(w.run('frissites-allapot').out)).toContain('érvénytelen')
    expect(u8(w.run('frissites-allapot').out)).not.toContain('xxxxxxxx')
    rmSync(MARKER(w))
    symlinkSync(join(w.dir, 'tmp'), MARKER(w))
    expect(u8(w.run('frissites-allapot').out)).toContain('szimbolikus link')
    expect(w.run('frissites-allapot extra').code).toBe(2)
  })

  it('GATE-FRISS-APT: frissites-allapot never prints the root-only apt diagnosis file next to the log', () => {
    const w = world(PROD)
    writeFileSync(w.frissLog, 'fo-naplo-sor\n')
    writeFileSync(join(w.dir, 'fleet-frissites-apt-2026-12-12.log'), 'APT-DIAGNOZIS-TITOK\n')
    const out = u8(w.run('frissites-allapot').out)
    expect([out.includes('fo-naplo-sor'), out.includes('APT-DIAGNOZIS-TITOK')]).toEqual([true, false])
  })
})

// restart-policy: the read-only question before a reboot (acrobot 70437). WHAT TURNS THIS RED: the operation taking an argument; a
// template other than the fixed one (an Env, a Mount or a Label reaching the output); the container list not coming from docker
// itself; the summary of frissites-allapot counting wrong or sharing the log's line.
describe('fleet-gate: restart-policy', () => {
  const TEMPLATE = '{{slice .Name 1}}|{{.HostConfig.RestartPolicy.Name}}|{{.HostConfig.RestartPolicy.MaximumRetryCount}}|{{.State.Running}}'
  it('GATE-RESTART-POLICY: one line per container from a fixed template, on both hosts, with the ids docker itself listed', () => {
    for (const host of [PROD, STAGE]) {
      const w = world(host)
      const r = w.run('restart-policy')
      expect([r.code, r.out.trim().split('\n')], host).toEqual([0, ['api-1|always|0|true', 'web-1|unless-stopped|0|true', 'coolify-db|no|0|true', 'helper||0|false']])
      const docker = r.calls.filter((c) => c.startsWith('docker'))
      expect(docker).toEqual(['docker [ps] [-a] [-q]', `docker [inspect] [--format] [${TEMPLATE}] [aaa111] [bbb222] [ccc333] [ddd444]`])
      expect(r.calls.some((c) => c.includes('allow') || c.includes('restart-policy'))).toBe(true)
    }
  })

  it('GATE-RESTART-POLICY-ARG: an argument is refused and docker is never reached; no container is an empty answer, not an error', () => {
    const w = world(PROD)
    const withArg = w.run('restart-policy api')
    expect([withArg.code, withArg.calls.filter((c) => c.startsWith('docker'))]).toEqual([2, []])
    writeFileSync(join(w.dir, 'no-containers'), '')
    const none = w.run('restart-policy')
    expect([none.code, none.out, none.calls.filter((c) => c.startsWith('docker'))]).toEqual([0, '', ['docker [ps] [-a] [-q]']])
  })

  it('GATE-RESTART-POLICY-OSSZESITES: frissites-allapot ends with its own line: how many containers, how many without a restart policy', () => {
    const w = world(PROD)
    const out = Buffer.from(w.run('frissites-allapot').out, 'latin1').toString('utf-8')
    const last = out.trim().split('\n').at(-1)
    expect(last).toBe("--- konténerek: 4 összesen, 2 újraindítási szabály nélkül ('no' vagy üres; a sorok: restart-policy)")
    // a separate line: the log tail is above it
    expect(out.split('\n').filter((l) => l.startsWith('--- konténerek')).length).toBe(1)
  })
})
