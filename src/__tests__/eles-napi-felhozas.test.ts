// scripts/eles-napi-felhozas.sh, the daily production rollout of Acropora OS (Balazs, 2026-11-20), and its migration gate
// scripts/lib/migracio_kapu.py. WHAT TURNS THIS RED: one of the five migrations that went to production on 2026-11-20
// stopping the gate (the old grep stopped stripe_settlement on the identifier "ordersTruncated"); an unsafe migration
// passing it (DROP COLUMN, RENAME, SET NOT NULL, UPDATE, and the shapes the old grep missed: a statement over two lines,
// DROP without COLUMN, ADD COLUMN NOT NULL without DEFAULT, a DROP CONSTRAINT not added back); a keyword in a comment,
// a string or an identifier stopping it; the rollout going on when the test web runs another commit than the test
// API, or does not say which; the cron line missing; the Mediatar smoke in the live shape (a shared-only Immich account) red or
// unable to run and the rollout going on, or running after a gate that saves state; a release that touches billing going out
// without a green billing UI gate run that speaks for it (scripts/lib/szamla_kapu.py), or one that does not touch it stopping.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const SCRIPT = join(process.cwd(), 'scripts', 'eles-napi-felhozas.sh')
const GATE = join(process.cwd(), 'scripts', 'lib', 'migracio_kapu.py')
const BILLING_GATE = join(process.cwd(), 'scripts', 'lib', 'szamla_kapu.py')
const FIXTURES = join(process.cwd(), 'scripts', '__tests__', 'fixtures', 'migracio-kapu')
const root = mkdtempSync(join(tmpdir(), 'eles-felhozas-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const gate = (sql: string) => {
  const f = join(root, `m-${Math.random().toString(36).slice(2)}.sql`)
  writeFileSync(f, sql)
  const r = spawnSync('python3', ['-B', GATE, f], { encoding: 'utf-8' })
  return { code: r.status, out: r.stdout.replaceAll(`${f}: `, '') }
}
// only the rule names, so a statement's text does not decide the comparison
const rules = (out: string) => out.trim().split('\n').filter(Boolean).map((l) => l.split(': ')[0])

describe('migracio_kapu.py', () => {
  // acrobot 57807: the CHECK replaced under the same name on a table with rows stops (it may narrow), the other four pass
  it('MIGRACIO-KAPU-MAI-OT: four of the five migrations of 2026-11-20 pass; the CHECK swap stops', () => {
    const names = readdirSync(FIXTURES).sort()
    const got = Object.fromEntries(names.map((n) => {
      const r = gate(readFileSync(join(FIXTURES, n), 'utf-8'))
      return [n, { code: r.code, rules: rules(r.out) }]
    }))
    expect(got, 'MIGRACIO-KAPU-MAI-OT').toEqual({
      '20261118230000_gls_cod_webshop_parcel.sql': { code: 0, rules: [] },
      '20261119060000_stripe_settlement.sql': { code: 0, rules: [] },
      '20261119100000_worksheet_follows_job_assignees.sql': { code: 0, rules: [] },
      '20261119150000_service_job_linked_worksheets.sql': { code: 0, rules: [] },
      '20261119160000_service_job_event_kind_linked_check.sql': { code: 1, rules: ['ADD CONSTRAINT on an existing table'] },
    })
  })

  it('MIGRACIO-KAPU-MEGALL: every unsafe shape stops, with the rule that stopped it', () => {
    const cases: Record<string, string> = {
      dropColumn: 'ALTER TABLE "Order" DROP COLUMN "note";',
      dropColumnNoKeyword: 'ALTER TABLE "Order"\n  DROP "note";',
      dropTable: 'DROP TABLE "Legacy";',
      rename: 'ALTER TABLE "Order" RENAME COLUMN "note" TO "remark";',
      setNotNull: 'ALTER TABLE "Order"\n  ALTER COLUMN "note" SET NOT NULL;',
      alterType: 'ALTER TABLE "Order" ALTER COLUMN "note" SET DATA TYPE VARCHAR(20);',
      update: 'UPDATE "Order" SET "note" = \'x\' WHERE "note" IS NULL;',
      updateIndented: 'CREATE INDEX "a_idx" ON "Order"("note");   UPDATE "Order" SET "note" = NULL;',
      updateWith: 'WITH t AS (SELECT "id" FROM "Order") UPDATE "Order" SET "note" = NULL FROM t;',
      deleteFrom: 'DELETE FROM "Order" WHERE "id" = \'1\';',
      truncate: 'TRUNCATE "Order";',
      addNotNullNoDefault: 'ALTER TABLE "Order" ADD COLUMN "a" TEXT, ADD COLUMN "b" DECIMAL(19,4) NOT NULL;',
      dropConstraintAlone: 'ALTER TABLE "Order" DROP CONSTRAINT "Order_customerId_fkey";',
      dropUniqueIndex: 'DROP INDEX "Order_number_key";',
      dollarBlock: 'DO $$ BEGIN DELETE FROM "Order"; END $$;',
      // barracuda, #387: it can fail on the rows an existing table has
      checkOnExisting: 'ALTER TABLE "Order" ADD CONSTRAINT "Order_n_check" CHECK ("n" > 0);',
      fkOnExistingColumn: 'ALTER TABLE "Order" ADD CONSTRAINT "Order_c_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id");',
      uniqueIndexOnExisting: 'CREATE UNIQUE INDEX "Order_number_key" ON "Order"("number");',
      // a new column WITH a default holds the same value in every row: a unique index on it fails at the second row
      uniqueIndexOnDefaulted: 'ALTER TABLE "Order" ADD COLUMN "code" TEXT DEFAULT \'x\'; CREATE UNIQUE INDEX "Order_code_idx" ON "Order"("code");',
      // an expression key cannot be told to be NULL
      uniqueExpressionOnNew: 'ALTER TABLE "Order" ADD COLUMN "slug" TEXT; CREATE UNIQUE INDEX "Order_slug_idx" ON "Order"(lower("slug"));',
      // barracuda, #387: no data goes, an older reader or a row-level rule does
      dropView: 'DROP VIEW "WorksheetLatestVersion";',
      dropPolicy: 'DROP POLICY "own_rows" ON "Order";',
      dropFunction: 'DROP FUNCTION IF EXISTS "redeem"(text);',
      // acrobot 57807: a CHECK replaced under the same name may narrow, and fail on the rows
      constraintSwap: 'ALTER TABLE "P"\n  DROP CONSTRAINT "P_kind_check";\nALTER TABLE "P"\n  ADD CONSTRAINT "P_kind_check" CHECK ("a" IS NOT NULL);',
    }
    const got = Object.fromEntries(Object.entries(cases).map(([k, sql]) => {
      const r = gate(sql)
      return [k, { code: r.code, rules: rules(r.out) }]
    }))
    expect(got, 'MIGRACIO-KAPU-MEGALL').toEqual({
      dropColumn: { code: 1, rules: ['DROP of a schema object'] },
      dropColumnNoKeyword: { code: 1, rules: ['DROP column (no COLUMN keyword)'] },
      dropTable: { code: 1, rules: ['DROP of a schema object'] },
      rename: { code: 1, rules: ['RENAME'] },
      setNotNull: { code: 1, rules: ['SET NOT NULL'] },
      alterType: { code: 1, rules: ['ALTER COLUMN ... TYPE'] },
      update: { code: 1, rules: ['UPDATE'] },
      updateIndented: { code: 1, rules: ['UPDATE'] },
      updateWith: { code: 1, rules: ['UPDATE'] },
      deleteFrom: { code: 1, rules: ['DELETE FROM'] },
      truncate: { code: 1, rules: ['TRUNCATE'] },
      addNotNullNoDefault: { code: 1, rules: ['ADD COLUMN NOT NULL without DEFAULT'] },
      dropConstraintAlone: { code: 1, rules: ['DROP CONSTRAINT not added back'] },
      dropUniqueIndex: { code: 1, rules: ['DROP unique index'] },
      // the block is split at its inner ';': the statement inside is read too, and both ends name the block
      dollarBlock: { code: 1, rules: ['DELETE FROM', 'dollar-quoted block', 'dollar-quoted block'] },
      checkOnExisting: { code: 1, rules: ['ADD CONSTRAINT on an existing table'] },
      fkOnExistingColumn: { code: 1, rules: ['ADD CONSTRAINT on an existing table'] },
      uniqueIndexOnExisting: { code: 1, rules: ['CREATE UNIQUE INDEX on an existing table'] },
      uniqueIndexOnDefaulted: { code: 1, rules: ['CREATE UNIQUE INDEX on an existing table'] },
      uniqueExpressionOnNew: { code: 1, rules: ['CREATE UNIQUE INDEX on an existing table'] },
      dropView: { code: 1, rules: ['DROP of a schema object'] },
      dropPolicy: { code: 1, rules: ['DROP of a schema object'] },
      dropFunction: { code: 1, rules: ['DROP of a schema object'] },
      constraintSwap: { code: 1, rules: ['ADD CONSTRAINT on an existing table'] },
    })
  })

  it('MIGRACIO-KAPU-KOZELI-ATMEGY: the nearest additive look-alikes pass', () => {
    const cases: Record<string, string> = {
      keywordInIdentifier: 'CREATE TABLE "P" ("ordersTruncated" BOOLEAN NOT NULL DEFAULT false, "renamedAt" TIMESTAMP(3));',
      keywordInComment: '-- RENAMED on the way in; DROP COLUMN later\n/* UPDATE "P" */\nCOMMENT ON COLUMN "P"."a" IS \'DROP TABLE, RENAME\';',
      onUpdateCascade: 'ALTER TABLE "L" ADD COLUMN "p" TEXT; ALTER TABLE "L" ADD CONSTRAINT "L_p_fkey" FOREIGN KEY ("p") REFERENCES "P"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      loosen: 'ALTER TABLE "P" ALTER COLUMN "a" DROP NOT NULL, ALTER COLUMN "b" DROP DEFAULT;',
      addNotNullWithDefault: 'ALTER TABLE "P" ADD COLUMN "c" INTEGER NOT NULL DEFAULT 0;',
      dropPlainIndex: 'DROP INDEX "P_a_idx";',
      // the swap passes only NOT VALID (acrobot 57807)
      constraintSwapNotValid: 'ALTER TABLE "P"\n  DROP CONSTRAINT "P_kind_check";\nALTER TABLE "P"\n  ADD CONSTRAINT "P_kind_check" CHECK ("a" IS NOT NULL) NOT VALID;',
      enumAddValue: 'ALTER TYPE "Kind" ADD VALUE \'NEW\';',
      // Prisma's new optional relation: the key column is new and NULL in every existing row
      fkOnNewColumn: 'ALTER TABLE "User" ADD COLUMN "customerId" TEXT;\nALTER TABLE "User" ADD CONSTRAINT "User_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;',
      uniqueIndexOnNewColumn: 'ALTER TABLE "Order" ADD COLUMN "slug" TEXT;\nCREATE UNIQUE INDEX "Order_slug_key" ON "Order"("slug");',
      uniqueIndexOnNewTable: 'CREATE TABLE "N" ("id" TEXT NOT NULL, "k" TEXT);\nCREATE UNIQUE INDEX "N_k_key" ON "N"("k");\nALTER TABLE "N" ADD CONSTRAINT "N_id_check" CHECK ("id" <> \'\');',
      notValid: 'ALTER TABLE "Order" ADD CONSTRAINT "Order_n_check" CHECK ("n" > 0) NOT VALID;',
      dropPlainIndexAndDefault: 'DROP INDEX "Order_note_idx"; ALTER TABLE "Order" ALTER COLUMN "note" DROP DEFAULT;',
    }
    const got = Object.fromEntries(Object.entries(cases).map(([k, sql]) => [k, gate(sql)]))
    expect(got, 'MIGRACIO-KAPU-KOZELI-ATMEGY').toEqual(Object.fromEntries(Object.keys(cases).map((k) => [k, { code: 0, out: '' }])))
  })

  it('MIGRACIO-KAPU-URES: an empty or missing file is exit 2, not a pass', () => {
    const missing = spawnSync('python3', ['-B', GATE, join(root, 'nincs.sql')], { encoding: 'utf-8' }).status
    expect({ empty: gate('  \n').code, missing }, 'MIGRACIO-KAPU-URES').toEqual({ empty: 2, missing: 2 })
  })
})

describe('szamla_kapu.py', () => {
  const ask = (cmd: string, content: unknown) => {
    const f = join(root, `sz-${Math.random().toString(36).slice(2)}.json`)
    writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content))
    const r = spawnSync('python3', ['-B', BILLING_GATE, cmd, f], { encoding: 'utf-8' })
    return { code: r.status, out: r.stdout.trim().split('\n').filter(Boolean) }
  }
  const G = 'd'.repeat(40)
  const page = { commit: G, started_at: '2026-12-25T10:00:13.150Z', finished_at: '2026-12-25T10:07:39.802Z', steps: [1], total: 110, failed: ['9.3 KORNYEZET: x'], known_environment_failures: ['9.3'], green: true, reasons: [] }

  it('SZAMLA-KAPU-FAJLOK: billing files hit, a renamed one under its old name too; the nearest others do not', () => {
    const files = (...names: string[]) => ask('fajlok', { files: names.map((filename) => ({ filename, status: 'modified' })) })
    const hits = [
      'apps/api/src/billing/billing-draft-lines.ts',
      'apps/api/src/orders/webshop-orders/webshop-order-invoice.rules.ts',
      'apps/api/src/integrations/szamlazz/szamlazz-agent-xml.ts',
      'apps/web/src/app/(shell)/penzugy/szamlazas/[id]/page.tsx',
      'apps/web/src/components/webshop-orders/webshop-order-detail-page.tsx',
      'packages/database/prisma/schema.prisma',
      'packages/types/src/billing-document-draft.ts',
      'packages/ui/src/rich-text-editor.tsx', // #3530: a billing screen broke here
      // none of these lives where one would look for billing (barracuda on #566)
      'packages/types/src/percent-text.ts', // the percent on the invoice line (#2654: 60% became 6%)
      'apps/api/src/partner-duplicates/partner-duplicate-groups.ts', // the tax number match of a webshop invoice's buyer
      'apps/api/src/integrations/webshop-live-invoices.ts', // which invoice a GLS cash-on-delivery payment marks paid
      'apps/web/src/components/contracts/pilot/pilot-contract-detail-page.tsx',
    ]
    const others = [
      'apps/api/src/billing/billing-draft-lines.spec.ts',
      'apps/web/src/components/billing/billing-editor.component.test.tsx',
      'apps/api/src/billing/README.md',
      'apps/api/src/billing-notes/x.ts',
      'docs/apps/api/src/billing/x.ts',
      'apps/api/src/integrations/ai-product-search/x.ts',
      'packages/types/src/index.ts',
      'pnpm-lock.yaml',
    ]
    const renamed = ask('fajlok', { files: [{ filename: 'apps/api/src/uj-hely/x.ts', previous_filename: 'apps/api/src/billing/x.ts', status: 'renamed' }] })
    expect({ hits: files(...hits), others: files(...others), renamed, none: files() }, 'SZAMLA-KAPU-FAJLOK').toEqual({
      hits: { code: 0, out: hits },
      others: { code: 0, out: [] },
      renamed: { code: 0, out: ['apps/api/src/uj-hely/x.ts'] },
      none: { code: 0, out: [] },
    })
  })

  it('SZAMLA-KAPU-OLVASHATATLAN: an answer without a file list, or one GitHub may have cut, is exit 2, never "no billing files"', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.txt` }))
    const code = (c: unknown) => ask('fajlok', c).code
    expect(
      { noList: code({ message: 'Not Found' }), list: code([]), notJson: code('<html>'), nameless: code({ files: [{}] }), cut: code({ files: many }), justUnder: code({ files: many.slice(1) }) },
      'SZAMLA-KAPU-OLVASHATATLAN',
    ).toEqual({ noList: 2, list: 2, notJson: 2, nameless: 2, cut: 2, justUnder: 0 })
  })

  it('SZAMLA-KAPU-LAP: only a whole green page gives its commit; every other says "-" and why', () => {
    const lap = (over: object) => ask('lap', { ...page, ...over })
    const bad: Record<string, object> = {
      red: { green: false, reasons: ['nem futott le: 20'] },
      greenText: { green: 'true' },
      greenOne: { green: 1 },
      noReasons: { reasons: undefined },
      greenWithReasons: { reasons: ['a commit a futas alatt megvaltozott'] },
      noCommit: { commit: null },
      shortCommit: { commit: 'd'.repeat(12) },
      notFinished: { finished_at: null },
    }
    const missing = spawnSync('python3', ['-B', BILLING_GATE, 'lap', join(root, 'nincs-lap.json')], { encoding: 'utf-8' })
    expect(
      {
        green: lap({}).out[0],
        ...Object.fromEntries(Object.entries(bad).map(([k, over]) => [k, lap(over).out[0]])),
        why: lap(bad.red).out[1].includes('NEM zold: nem futott le: 20 (piros lepesek: 9.3 KORNYEZET: x;'),
        cutFile: ask('lap', '{"green": tr').out[0],
        list: ask('lap', []).out[0],
        missing: missing.stdout.split('\n')[0],
      },
      'SZAMLA-KAPU-LAP',
    ).toEqual({ green: G, ...Object.fromEntries(Object.keys(bad).map((k) => [k, '-'])), why: true, cutFile: '-', list: '-', missing: '-' })
  })
})

describe('eles-napi-felhozas.sh', () => {
  // The script runs as written, from a copy of the scripts folder whose agent-msg.sh and daily-log.sh are stand-ins
  // (a stop of a live run must not reach acrobot from a test). curl, ssh and sudo are stand-ins on PATH. curl answers
  // from a folder (host/path, the query dropped) and logs every call; a PATCH (a pin) answers {}, a POST (a deploy)
  // answers a deployment and moves the production /health to what the world says comes after it. ssh answers the
  // psql-ro line; sudo is the token broker.
  const S = 'a'.repeat(40)
  const P = 'b'.repeat(40)
  const G = 'd'.repeat(40)
  const greenPage = (commit: string) => ({ commit, started_at: '2026-12-25T10:00:13.150Z', finished_at: '2026-12-25T10:07:39.802Z', steps: [1], total: 110, failed: [], green: true, reasons: [] })
  const GH = 'api.github.com/repos/KratoBal/acropora-os'
  const ENVS = '162.55.216.28:8000/api/v1/applications/t9gxx94ecwekwruxngps5i6v/envs'
  const MIG = 'packages/database/prisma/migrations/20261120000000_x/migration.sql'
  const COOLIFY = '162.55.216.28:8000/api/v1'
  const APPS = { api: 't9gxx94ecwekwruxngps5i6v', web: 'dnt6jzza68wnuamvi93whn28', partner: 'iknrqjk9xeyydc5fibrk5tbp' }
  type World = {
    web?: string | null
    eles?: string
    onMain?: string
    migration?: string
    migrationStatus?: string
    envPatch?: string
    envKeys?: string[]
    savedKeys?: string[] | null
    accepted?: string[] // the lines of kapcsolo-elfogadva.txt: NAME<TAB>the decision
    reviewed?: string[] // the lines of migracio-atnezve.txt: <path> <sha256>
    medusa?: string
    savedMedusa?: string | null
    projection?: string // the content of vetites-elfogadva.txt
    live?: boolean // the real run (--kiadas): pins, deploys (into the stand-ins); default --nez
    args?: string[] // the script's arguments as given, instead of --kiadas or --nez
    pinRead?: { api?: string; web?: string; partner?: string } // what Coolify returns for git_commit_sha
    webAfter?: string | null // the production web's /health commit after its deploy
    smoke?: { code: number; out: string } // the Mediatar smoke's stand-in: its exit code and what it prints; default green
    uto?: { code: number; out: string } // the LIVE Mediatar check's stand-in (after the rollout); default green
    files?: object[] // the files of P..S instead of the one migration
    commits?: { sha: string; subject: string; files: string[] }[] // the commits of P..S, and GitHub's answer for each
    page?: object | string | null // the billing gate's page; default green on S
    gate?: { pg?: object; gs?: object } // GitHub's answers for P...G and G...S
  }
  let n = 0
  const run = (w: World = {}) => {
    const dir = join(root, `vilag-${(n += 1)}`)
    // every answer is <host>/<path>/_body, so a path and a longer one under it (applications/<uuid>, .../envs) both fit
    const put = (rel: string, body: unknown) => {
      mkdirSync(join(dir, 'net', rel), { recursive: true })
      writeFileSync(join(dir, 'net', rel, '_body'), typeof body === 'string' ? body : JSON.stringify(body))
    }
    const web = w.web === undefined ? S : w.web
    put('api-staging.acropora.hu/health', { application: { commit: S } })
    put('staging.acropora.hu/health', { application: { commit: web } })
    put('api.acropora.hu/health', { application: { commit: w.eles ?? P } })
    const files: object[] = w.files ? [...w.files] : [{ filename: MIG, status: w.migrationStatus ?? 'added' }]
    if (w.envPatch !== undefined) files.push({ filename: '.env.production.example', status: 'modified', patch: w.envPatch })
    put(`${GH}/compare/${P}...${S}`, { status: 'ahead', ahead_by: 3, behind_by: 0, files, commits: (w.commits ?? []).map(({ sha }) => ({ sha })) })
    for (const c of w.commits ?? []) put(`${GH}/commits/${c.sha}`, { sha: c.sha, commit: { message: `${c.subject}\n\nbody` }, files: c.files.map((filename) => ({ filename })) })
    if (w.gate?.pg) put(`${GH}/compare/${P}...${G}`, w.gate.pg)
    if (w.gate?.gs) put(`${GH}/compare/${G}...${S}`, w.gate.gs)
    const lap = join(dir, 'utolso-kapu.json')
    const page = w.page === undefined ? greenPage(S) : w.page
    if (page !== null) writeFileSync(lap, typeof page === 'string' ? page : JSON.stringify(page))
    put(`${GH}/compare/main...${S}`, { status: w.onMain ?? 'behind' })
    put(`${GH}/commits/${S}/check-runs`, { check_runs: [{ name: 'verify', conclusion: 'success', started_at: '2026-11-20T05:00:00Z' }] })
    put(`${GH}/contents/${MIG}`, w.migration ?? 'ALTER TABLE "Order" ADD COLUMN "note" TEXT;\n')
    put(ENVS, (w.envKeys ?? ['MEDUSA_PROJECTION_SCHEDULE_ENABLED']).map((key) => ({ key, value: 'TITOK-ERTEK' })))
    const pinned = w.live ? S : 'HEAD'
    for (const [app, uuid] of Object.entries(APPS)) put(`${COOLIFY}/applications/${uuid}`, { uuid, git_commit_sha: w.pinRead?.[app as keyof typeof APPS] ?? pinned })
    put(`${COOLIFY}/deployments/dep-1`, { status: 'finished' })
    // after a deploy: the production API runs S, the web says what the world says
    const after = join(dir, 'after')
    mkdirSync(join(after, 'api.acropora.hu', 'health'), { recursive: true })
    mkdirSync(join(after, 'app.acropora.hu', 'health'), { recursive: true })
    writeFileSync(join(after, 'api.acropora.hu', 'health', '_body'), JSON.stringify({ application: { commit: S } }))
    writeFileSync(join(after, 'app.acropora.hu', 'health', '_body'), JSON.stringify({ application: { commit: w.webAfter === undefined ? S : w.webAfter } }))
    const allapot = join(dir, 'allapot')
    mkdirSync(allapot, { recursive: true })
    const savedKeys = w.savedKeys === undefined ? ['MEDUSA_PROJECTION_SCHEDULE_ENABLED'] : w.savedKeys
    if (savedKeys) writeFileSync(join(allapot, 'env-kulcsok.txt'), savedKeys.map((k) => `${k}\n`).join(''))
    if (w.accepted) writeFileSync(join(allapot, 'kapcsolo-elfogadva.txt'), w.accepted.map((l) => `${l}\n`).join(''))
    if (w.reviewed) writeFileSync(join(allapot, 'migracio-atnezve.txt'), w.reviewed.map((l) => `${l}\n`).join(''))
    const savedMedusa = w.savedMedusa === undefined ? '1|2026-09-04T16:02:00.000' : w.savedMedusa
    if (savedMedusa !== null) writeFileSync(join(allapot, 'medusa-ref.txt'), `${savedMedusa}\n`)
    if (w.projection !== undefined) writeFileSync(join(allapot, 'vetites-elfogadva.txt'), w.projection)

    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const calls = join(dir, 'calls.txt')
    // the scripts folder, copied: the script reads its gate, its token library and its host keys next to itself
    const scripts = join(dir, 'scripts')
    mkdirSync(join(scripts, 'lib'), { recursive: true })
    mkdirSync(join(scripts, 'host'), { recursive: true })
    for (const f of ['eles-napi-felhozas.sh', 'lib/migracio_kapu.py', 'lib/szamla_kapu.py', 'lib/compare_teljes.py', 'lib/szamla-itelet.sh', 'lib/github-token.sh', 'host/known_hosts'])
      writeFileSync(join(scripts, f), readFileSync(join(process.cwd(), 'scripts', f)))
    const msgs = join(dir, 'msgs.txt')
    writeFileSync(join(scripts, 'agent-msg.sh'), `echo "agent-msg.sh $*" >> '${calls}'\ncat >> '${msgs}'\n`)
    writeFileSync(join(scripts, 'daily-log.sh'), `echo "daily-log.sh $*" >> '${calls}'\n`)
    writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
m=GET; u=
while [ $# -gt 0 ]; do case "$1" in -X) m=$2; shift 2;; -H|-d|--max-time) shift 2;; http*) u=$1; shift;; *) shift;; esac; done
echo "$m $u" >> '${calls}'
case "$m" in
  PATCH) echo '{}'; exit 0;;
  POST) cp -r '${after}/.' '${join(dir, 'net')}/'; echo '{"deployments":[{"deployment_uuid":"dep-1"}]}'; exit 0;;
esac
f='${join(dir, 'net')}/'$(printf '%s' "\${u#*://}" | sed 's/?.*//')
[ -f "$f/_body" ] && cat "$f/_body"
exit 0
`, { mode: 0o755 })
    writeFileSync(join(bin, 'ssh'), `#!/usr/bin/env bash\ncat > /dev/null\necho "ssh $*" >> '${calls}'\necho 'medusa_ref|${w.medusa ?? '1|2026-09-04T16:02:00.000'}'\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'sudo'), `#!/usr/bin/env bash\necho fake-gh-token\n`, { mode: 0o755 })
    // the Mediatar smoke is a stand-in too (the real one is tested on its own, mediatar-megosztott-smoke.test.ts): it notes that it ran
    const smoke = w.smoke ?? { code: 0, out: 'OK a megosztott album listazva van\nSMOKE ok=6 red=0' }
    const smokeRan = join(dir, 'smoke-ran.txt')
    writeFileSync(join(dir, 'smoke-standin.sh'), `echo ran >> '${smokeRan}'\ncat <<'KESZ'\n${smoke.out}\nKESZ\nexit ${smoke.code}\n`)
    // the live check after the rollout: a stand-in too (the real one is tested on its own); it notes that it ran
    const uto = w.uto ?? { code: 0, out: 'OK az eles Mediatar albumai listazva vannak\nELES-UTOELLENORZES ok=3 red=0' }
    const utoRan = join(dir, 'uto-ran.txt')
    writeFileSync(join(dir, 'uto-standin.sh'), `echo ran >> '${utoRan}'\ncat <<'KESZ'\n${uto.out}\nKESZ\nexit ${uto.code}\n`)
    const log = join(dir, 'log.txt')
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELES_FELHOZAS_LOG: log, ELES_FELHOZAS_ALLAPOT: allapot, ELES_FELHOZAS_KLON: join(dir, 'nincs-klon'), MEDIATAR_SMOKE_STANDIN: join(dir, 'smoke-standin.sh'), MEDIATAR_ELES_UTO_STANDIN: join(dir, 'uto-standin.sh'), SZAMLA_KAPU_LAP: lap }
    delete env.FLEET_GITHUB_APP
    const r = spawnSync('bash', [join(scripts, 'eles-napi-felhozas.sh'), ...(w.args ?? (w.live ? ['--kiadas'] : ['--nez']))], { env, encoding: 'utf-8' })
    const lines = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n') : ['']
    const callLines = existsSync(calls) ? readFileSync(calls, 'utf-8').trim().split('\n') : []
    return {
      code: r.status,
      last: lines[lines.length - 1].replace(/^\S+ \S+ /, ''),
      writes: callLines.filter((l) => /^(POST|PATCH) /.test(l)).length,
      calls: callLines.map((l) => l.replace(/^(\w+) https?:\/\/[^/]+\/api\/v1\//, '$1 ').replace(/^(\w+) https?:\/\//, '$1 ')),
      allapot,
      smokeRan: existsSync(smokeRan),
      utoRan: existsSync(utoRan),
      msgs: existsSync(msgs) ? readFileSync(msgs, 'utf-8') : '',
      leaked: readFileSync(log, 'utf-8').includes('TITOK-ERTEK') || r.stdout.includes('TITOK-ERTEK'),
      log: existsSync(log) ? readFileSync(log, 'utf-8') : '',
    }
  }
  const brief = (r: ReturnType<typeof run>) => ({ code: r.code, last: r.last })
  const s12 = S.slice(0, 12)

  it('ELES-FELHOZAS-ATMEGY: every gate open: --nez says what it would deploy, writes nothing, and no env value reaches the log', () => {
    const r = run({ envPatch: '@@ -1,2 +1,3 @@\n MEDUSA_A=false\n+MEDUSA_NEW=false\n+# STRIPE_SETTLEMENT_SYNC_ENABLED=true is Balazs\'s call\n' })
    expect({ ...brief(r), writes: r.writes, leaked: r.leaked, medusa: readFileSync(join(r.allapot, 'medusa-ref.txt'), 'utf-8') }, 'ELES-FELHOZAS-ATMEGY').toEqual({
      code: 0,
      last: `--nez: itt telepitene ${s12}-t (api, web, partner); a rogzites most: api=HEAD web=HEAD partner=HEAD`,
      writes: 0,
      leaked: false,
      medusa: '1|2026-09-04T16:02:00.000\n',
    })
  })

  // WHAT TURNS IT RED: a release script that goes on with a list GitHub cut (2026-12-31: 376 files). The whole list itself is
  // compare-teljes.test.ts; here the clone does not know these commits, so it cannot be told, and that is a stop before any gate.
  it('ELES-FELHOZAS-VAGOTT-LISTA: 300 files and no whole list from the clone stops; 299 files go on', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.txt`, status: 'added' }))
    const cutRun = run({ files: many })
    expect(
      { code: cutRun.code, why: cutRun.last.startsWith('MEGALLT: a compare 300 fajlnal vagott, es a teljes lista a helyi klonbol sem olvashato: '), smokeRan: cutRun.smokeRan, under: run({ files: many.slice(1) }).code },
      'ELES-FELHOZAS-VAGOTT-LISTA',
    ).toEqual({ code: 1, why: true, smokeRan: false, under: 0 })
  })

  // Balazs 2026-12-10: every production release needs his yes first. A cron line that comes back (crontab-ensure brought
  // the 05:30 one back on 12-12 and 12-13) runs the script with no argument: that must touch nothing, only log and tell acrobot.
  it('ELES-FELHOZAS-KIADAS-KELL: with no argument or an unknown one nothing is called and nothing deployed (exit 2); --kiadas deploys', () => {
    const refused = (a: string) => `ELUTASITVA: az eles kiadashoz --kiadas kell (Balazs igenje utan, kezzel), a mereshez --nez; kapott argumentum: '${a}'`
    const shape = (r: ReturnType<typeof run>) => ({ ...brief(r), calls: r.calls, smokeRan: r.smokeRan, toldAcrobot: r.msgs.includes('Elutasitva') })
    const live = run({ live: true })
    expect(
      { none: shape(run({ args: [] })), typo: shape(run({ args: ['--kiadsa'] })), kiadas: { code: live.code, deployed: live.writes > 0, toldAcrobot: live.msgs.includes('Elutasitva') } },
      'ELES-FELHOZAS-KIADAS-KELL',
    ).toEqual({
      none: { code: 2, last: refused(''), calls: ['agent-msg.sh acrobot acrobot -'], smokeRan: false, toldAcrobot: true },
      typo: { code: 2, last: refused('--kiadsa'), calls: ['agent-msg.sh acrobot acrobot -'], smokeRan: false, toldAcrobot: true },
      kiadas: { code: 0, deployed: true, toldAcrobot: false },
    })
  })

  it('ELES-FELHOZAS-WEB-KAPU:the test web on another commit, or silent about it, stops; nothing to bring up exits 0', () => {
    expect({ webSilent: brief(run({ web: null })), webOther: brief(run({ web: 'c'.repeat(40) })), same: brief(run({ eles: S })) }, 'ELES-FELHOZAS-WEB-KAPU').toEqual({
      webSilent: {
        code: 1,
        last: `MEGALLT: a teszt web /health nem mondja meg a commitjat (RELEASE_COMMIT_SHA nincs a kornyezeteben), igy nem tudni, hogy a web is ${s12}-n all`,
      },
      webOther: { code: 1, last: `MEGALLT: a teszt web commitja cccccccccccc, a teszt API-e ${s12}: a ket teszt alkalmazas nem ugyanazt futtatja` },
      same: { code: 0, last: 'nincs mit felhozni (az eles = a teszt)' },
    })
  })

  it('ELES-FELHOZAS-MAIN-KAPU: a test pinned to a PR head (ahead or diverged of main) stops; the main head passes', () => {
    const msg = (st: string) => `MEGALLT: a teszt commitja ${s12} NINCS a fo agon (compare main...S = ${st}): a teszt egy PR-agra van rogzitve`
    expect(
      { prHead: brief(run({ onMain: 'ahead' })), diverged: brief(run({ onMain: 'diverged' })), mainHead: run({ onMain: 'identical' }).code, onMainBehind: run({ onMain: 'behind' }).code },
      'ELES-FELHOZAS-MAIN-KAPU',
    ).toEqual({ prHead: { code: 1, last: msg('ahead') }, diverged: { code: 1, last: msg('diverged') }, mainHead: 0, onMainBehind: 0 })
  })

  it('ELES-FELHOZAS-MIGRACIO: the gate stops an unsafe migration from the script, and a changed applied migration stops', () => {
    expect(
      { drop: brief(run({ migration: 'DROP VIEW "WorksheetLatestVersion";\n' })), changed: brief(run({ migrationStatus: 'modified' })) },
      'ELES-FELHOZAS-MIGRACIO',
    ).toEqual({
      // the stop also says how a reviewed migration is recorded (the review list, ELES-FELHOZAS-MIGRACIO-ATNEZVE)
      drop: {
        code: 1,
        last: `MEGALLT: nem bovito migracio, ember nezze meg: ${MIG} :: DROP of a schema object: DROP VIEW "ID"  (atnezes utan: '${MIG} <sha256>' sor a store/eles-felhozas/migracio-atnezve.txt-be)`,
      },
      changed: { code: 1, last: `MEGALLT: egy mar letezo migracios fajl valtozott, ember nezze meg: modified ${MIG}` },
    })
  })

  // A REVIEWED NON-ADDITIVE MIGRATION (2026-11-26, #2947: a unique index swapped for a partial one; the live script's branch, brought
  // to main, d35f97f1) passes only with its path AND the sha256 of its exact text in store/eles-felhozas/migracio-atnezve.txt.
  // WHAT TURNS IT RED: a listed migration still stopping, or passing without a log line naming it; an edited text (another hash)
  // passing on an old review; the path alone, or another path with the same hash, passing; the stop not saying how to record one;
  // a listed line read as a pattern (barracuda on #421: the path's dot matched any character, so "migrationXsql" was a review of
  // "migration.sql").
  it('ELES-FELHOZAS-MIGRACIO-ATNEZVE: a reviewed text passes and is logged; an edited text, a bare path or another path stops', () => {
    const sql = 'DROP VIEW "WorksheetLatestVersion";\n'
    const sum = createHash('sha256').update(sql).digest('hex')
    const ok = run({ migration: sql, reviewed: [`${MIG} ${sum}`] })
    const edited = run({ migration: `${sql}-- egy sor kesobb\n`, reviewed: [`${MIG} ${sum}`] })
    const otherPath = run({ migration: sql, reviewed: [`${MIG.replace('_x/', '_y/')} ${sum}`] })
    const pathOnly = run({ migration: sql, reviewed: [MIG] })
    const lookalike = run({ migration: sql, reviewed: [`${MIG.replace('migration.sql', 'migrationXsql')} ${sum}`] })
    expect(
      {
        ok: ok.code,
        logged: ok.log.includes(`atnezett nem bovito migracio: ${MIG} (${sum})`),
        edited: edited.code,
        editedSays: edited.last.includes(`(atnezes utan: '${MIG} <sha256>' sor a store/eles-felhozas/migracio-atnezve.txt-be)`),
        otherPath: otherPath.code,
        pathOnly: pathOnly.code,
        lookalike: lookalike.code,
      },
      'ELES-FELHOZAS-MIGRACIO-ATNEZVE',
    ).toEqual({ ok: 0, logged: true, edited: 1, editedSays: true, otherPath: 1, pathOnly: 1, lookalike: 1 })
  })

  // A SWITCH BALAZS ALREADY TURNED ON is named in store/eles-felhozas/kapcsolo-elfogadva.txt (NAME, a tab, the decision): it no longer
  // stops the rollout, it is logged with its decision (the live script's branch, brought to main; acrobot 59592). WHAT TURNS IT RED:
  // a listed switch still stopping; an unlisted one beside it passing; a name that only starts the same accepted.
  it('ELES-FELHOZAS-KAPCSOLO-ELFOGADVA: an accepted switch passes and is logged; an unlisted one still stops, a prefix is not a match', () => {
    const flip = (name: string) => `@@ -1 +1 @@\n-${name}=false\n+${name}=true\n`
    const accepted = run({ envPatch: flip('GLS_STATUS_SYNC_ENABLED'), accepted: ['GLS_STATUS_SYNC_ENABLED\tBalazs 2026-11-20, Eldontendo 1573408316686172161'] })
    const two = run({
      envPatch: '@@ -1,2 +1,2 @@\n-GLS_STATUS_SYNC_ENABLED=0\n-WEBSHOP_GIFT_CARDS=0\n+GLS_STATUS_SYNC_ENABLED=1\n+WEBSHOP_GIFT_CARDS=1\n',
      accepted: ['GLS_STATUS_SYNC_ENABLED\tBalazs 2026-11-20, msg 1573408316686172161'],
    })
    // a LONGER listed name that starts with the switch's name is another switch, not this one
    const prefix = run({ envPatch: flip('GLS_STATUS_SYNC_ENABLED'), accepted: ['GLS_STATUS_SYNC_ENABLED_V2\tegy masik kapcsolo, 1573408316686172161'] })
    // barracuda on #398: a line whose decision names no message (15+ digits) is no acceptance, and the log says so
    const noId = run({ envPatch: flip('GLS_STATUS_SYNC_ENABLED'), accepted: ['GLS_STATUS_SYNC_ENABLED\tBalazs szoban mondta, 1573'] })
    expect(
      {
        acceptedCode: accepted.code,
        acceptedLogged: accepted.log.includes('kapcsolo elfogadva: GLS_STATUS_SYNC_ENABLED (Balazs 2026-11-20, Eldontendo 1573408316686172161)'),
        two: brief(two),
        prefix: brief(prefix).code,
        noId: noId.code,
        noIdSaid: noId.log.includes('kapcsolo-sor uzenet-azonosito nelkul, nem elfogadas: GLS_STATUS_SYNC_ENABLED'),
      },
      'ELES-FELHOZAS-KAPCSOLO-ELFOGADVA',
    ).toEqual({
      acceptedCode: 0,
      acceptedLogged: true,
      two: { code: 1, last: 'MEGALLT: a P..S tartomany bekapcsol egy kapcsolot a .env.production.example-ben: WEBSHOP_GIFT_CARDS, Balazs szava kell (elfogadas: a nev es a dontes sora a store/eles-felhozas/kapcsolo-elfogadva.txt fajlba)' },
      prefix: 1,
      noId: 1,
      noIdSaid: true,
    })
  })

  it('ELES-FELHOZAS-KAPCSOLO: a switch turned on in .env.production.example, or a new MEDUSA_/STRIPE_/WEBSHOP_ key in production, stops', () => {
    const saveKeys = run({ savedKeys: null })
    expect(
      {
        flipped: brief(run({ envPatch: '@@ -1 +1 @@\n-MEDUSA_ENSURE_BRAND_COLLECTIONS=false\n+MEDUSA_ENSURE_BRAND_COLLECTIONS=true\n' })),
        newOn: brief(run({ envPatch: '@@ -1 +1,2 @@\n A=1\n+WEBSHOP_GIFT_CARDS=on\n' })),
        oneOn: brief(run({ envPatch: '@@ -1 +1 @@\n-GLS_STATUS_SYNC_ENABLED=0\n+GLS_STATUS_SYNC_ENABLED=1\n' })),
        keyVersion: run({ envPatch: '@@ -1 +1,2 @@\n A=1\n+STRIPE_CREDENTIAL_ACTIVE_KEY_VERSION=1\n' }).code,
        alreadyOn: run({ envPatch: '@@ -1 +1 @@\n-MEDUSA_PROJECT_BARCODES=true\n+MEDUSA_PROJECT_BARCODES=true \n' }).code,
        newKey: brief(run({ envKeys: ['MEDUSA_PROJECTION_SCHEDULE_ENABLED', 'STRIPE_SETTLEMENT_SYNC_ENABLED', 'OTHER_FLAG'] })),
        removedKey: run({ envKeys: [] }).code,
        firstRun: { ...brief(saveKeys), saved: readFileSync(join(saveKeys.allapot, 'env-kulcsok.txt'), 'utf-8'), leaked: saveKeys.leaked },
      },
      'ELES-FELHOZAS-KAPCSOLO',
    ).toEqual({
      flipped: { code: 1, last: 'MEGALLT: a P..S tartomany bekapcsol egy kapcsolot a .env.production.example-ben: MEDUSA_ENSURE_BRAND_COLLECTIONS, Balazs szava kell (elfogadas: a nev es a dontes sora a store/eles-felhozas/kapcsolo-elfogadva.txt fajlba)' },
      newOn: { code: 1, last: 'MEGALLT: a P..S tartomany bekapcsol egy kapcsolot a .env.production.example-ben: WEBSHOP_GIFT_CARDS, Balazs szava kell (elfogadas: a nev es a dontes sora a store/eles-felhozas/kapcsolo-elfogadva.txt fajlba)' },
      oneOn: { code: 1, last: 'MEGALLT: a P..S tartomany bekapcsol egy kapcsolot a .env.production.example-ben: GLS_STATUS_SYNC_ENABLED, Balazs szava kell (elfogadas: a nev es a dontes sora a store/eles-felhozas/kapcsolo-elfogadva.txt fajlba)' },
      keyVersion: 0,
      alreadyOn: 0,
      newKey: {
        code: 1,
        last: 'MEGALLT: uj kulcs az eles API kornyezeteben: STRIPE_SETTLEMENT_SYNC_ENABLED. Ha Balazs jovahagyta, a nevet egy sorba ird a store/eles-felhozas/env-kulcsok.txt vegere',
      },
      removedKey: 0,
      firstRun: {
        code: 1,
        last: 'MEGALLT: nem volt mentett eles kulcslista; most mentve (1 kulcs: MEDUSA_PROJECTION_SCHEDULE_ENABLED), a kovetkezo futas ehhez mer',
        saved: 'MEDUSA_PROJECTION_SCHEDULE_ENABLED\n',
        leaked: false,
      },
    })
  })

  it('ELES-FELHOZAS-MEDUSA: more MEDUSA rows or a later lastSyncedAt in production stops; the same or fewer passes and is saved', () => {
    const was = '1|2026-09-04T16:02:00.000'
    const how = " (folyamatos vetites elfogadasa: 'VETITES <dontes, az uzenet azonositojaval>' sor a store/eles-felhozas/vetites-elfogadva.txt fajlba; visszavonni a sor torlesevel vagy # jellel az elejen lehet)"
    const fewer = run({ medusa: '0|-' })
    const first = run({ savedMedusa: null })
    expect(
      {
        moreRows: brief(run({ medusa: '2|2026-09-04T16:02:00.000' })),
        laterSync: brief(run({ medusa: '1|2026-11-20T05:31:00.000' })),
        firstSync: run({ savedMedusa: '0|-', medusa: '0|2026-11-20T05:31:00.000' }).code,
        fewer: { code: fewer.code, saved: readFileSync(join(fewer.allapot, 'medusa-ref.txt'), 'utf-8') },
        first: { ...brief(first), saved: readFileSync(join(first.allapot, 'medusa-ref.txt'), 'utf-8') },
      },
      'ELES-FELHOZAS-MEDUSA',
    ).toEqual({
      moreRows: {
        code: 1,
        last: `MEGALLT: az eles OS vetit a Medusaba: ExternalReference MEDUSA ${was} -> 2|2026-09-04T16:02:00.000 (sorok|max lastSyncedAt). Balazs szava kell; ha jovahagyta, a store/eles-felhozas/medusa-ref.txt tartalma legyen: 2|2026-09-04T16:02:00.000${how}`,
      },
      laterSync: {
        code: 1,
        last: `MEGALLT: az eles OS vetit a Medusaba: ExternalReference MEDUSA ${was} -> 1|2026-11-20T05:31:00.000 (sorok|max lastSyncedAt). Balazs szava kell; ha jovahagyta, a store/eles-felhozas/medusa-ref.txt tartalma legyen: 1|2026-11-20T05:31:00.000${how}`,
      },
      firstSync: 1,
      fewer: { code: 0, saved: '0|-\n' },
      first: {
        code: 1,
        last: `MEGALLT: nem volt mentett eles Medusa-vetites allapot; most mentve (${was}: sorok|max lastSyncedAt), a kovetkezo futas ehhez mer`,
        saved: `${was}\n`,
      },
    })
  })

  // AN ACCEPTED, CONTINUOUS PROJECTION (2026-12-23, task t-20261223-kiadas-kapu-vetites): the live OS projects into the new shop on a
  // schedule, so the rows grow every night; store/eles-felhozas/vetites-elfogadva.txt holds the decision. WHAT TURNS IT RED: an
  // accepted growth stopping, or passing without saving the new state or without naming the decision in the log; an empty or blank
  // file, a line with no message id, a commented-out line, a revoking note or another first word passing (or saving the new state);
  // the acceptance covering a missing saved state; the accepted-projection line logged when nothing grew.
  it('ELES-FELHOZAS-VETITES-ELFOGADVA: an accepted projection passes, saves and is logged; anything but a VETITES line with a message id stops', () => {
    const was = '1|2026-09-04T16:02:00.000'
    const grown = '700|2026-12-24T04:00:00.000'
    const decision = 'Balazs, az uj bolt vetitese mehet, msg 1584977123465240718'
    const line = `VETITES\t${decision}`
    const saved = (r: ReturnType<typeof run>) => readFileSync(join(r.allapot, 'medusa-ref.txt'), 'utf-8')
    const logged = (r: ReturnType<typeof run>) => r.log.includes(`vetites elfogadva: ExternalReference MEDUSA ${was} -> `)
    const shape = (r: ReturnType<typeof run>) => ({ code: r.code, saved: saved(r), logged: logged(r) })
    const live = run({ live: true, projection: `${line}\n`, medusa: grown })
    const noId = run({ projection: 'VETITES Balazs mondta, 1584\n', medusa: grown })
    const refusedFor = (text: string) => shape(run({ projection: `${text}\n`, medusa: grown }))
    const refused = { code: 1, saved: `${was}\n`, logged: false }
    expect(
      {
        accepted: shape(run({ projection: `${line}\n`, medusa: grown })),
        decisionNamed: live.log.includes(`${grown} (sorok|max lastSyncedAt) (${line})`),
        live: { code: live.code, deployed: live.writes > 0 },
        laterSyncOnly: shape(run({ projection: `${line}\n`, medusa: '1|2026-12-24T04:00:00.000' })),
        empty: shape(run({ projection: '', medusa: grown })),
        blank: shape(run({ projection: '\n  \n', medusa: grown })),
        noId: { ...shape(noId), said: noId.log.includes('nincs elfogado sor (VETITES <dontes uzenet-azonositoval>), nem elfogadas') },
        commentedOut: refusedFor(`# ${line}`),
        revokingNoteAlone: refusedFor(`VISSZAVONVA, ${decision}`),
        noKeyword: refusedFor(decision),
        otherWord: refusedFor(`VETITESX ${decision}`),
        underAComment: refusedFor(`# 2026-12-24\n${line}`).code,
        noSavedState: run({ projection: `${line}\n`, savedMedusa: null }).code,
        fewer: shape(run({ projection: `${line}\n`, medusa: '0|-' })),
      },
      'ELES-FELHOZAS-VETITES-ELFOGADVA',
    ).toEqual({
      accepted: { code: 0, saved: `${grown}\n`, logged: true },
      decisionNamed: true,
      live: { code: 0, deployed: true },
      laterSyncOnly: { code: 0, saved: '1|2026-12-24T04:00:00.000\n', logged: true },
      empty: { code: 1, saved: `${was}\n`, logged: false },
      blank: { code: 1, saved: `${was}\n`, logged: false },
      noId: { code: 1, saved: `${was}\n`, logged: false, said: true },
      commentedOut: refused,
      revokingNoteAlone: refused,
      noKeyword: refused,
      otherWord: refused,
      underAComment: 0,
      noSavedState: 1,
      fewer: { code: 0, saved: '0|-\n', logged: false },
    })
  })

  // THE TWO STATES MUST HAVE THEIR SHAPE (barracuda on #551): a mistyped, empty or cut medusa-ref.txt made the comparison crash
  // or compare garbage, and the gate passed and saved the good value over it. WHAT TURNS IT RED: such a saved state or such a
  // database answer passing, with or without an accepted projection; the stop rewriting the file or not naming the right shape.
  it('ELES-FELHOZAS-MEDUSA-ALAK: an unreadable saved or measured state stops, leaves the file alone and names the shape', () => {
    const now = '700|2026-12-24T04:00:00.000'
    const line = 'VETITES Balazs, msg 1584977123465240718\n'
    const named = 'egy sor: <sorok>|<EEEE-HH-NNTOO:PP:MM.ezred> vagy <sorok>|-'
    const file = (r: ReturnType<typeof run>) => join(r.allapot, 'medusa-ref.txt')
    const saved = { empty: '', typo: 'elirt', oneField: '1', cutTime: '700|2026-12-24T04', badTime: '700|elirt', badCount: 'sok|-' }
    const got = Object.fromEntries(
      Object.entries(saved).map(([k, v]) => {
        const r = run({ savedMedusa: v, medusa: now, projection: line })
        return [k, { code: r.code, kept: readFileSync(file(r), 'utf-8') === `${v}\n`, named: r.last.includes(named) && r.last.includes(`a most mert ertek: ${now}`) }]
      }),
    )
    const badAnswer = run({ medusa: 'ERROR|relation', savedMedusa: null })
    expect(
      { ...got, badAnswer: { code: badAnswer.code, savedNothing: !existsSync(file(badAnswer)), named: badAnswer.last.includes(named) } },
      'ELES-FELHOZAS-MEDUSA-ALAK',
    ).toEqual({
      ...Object.fromEntries(Object.keys(saved).map((k) => [k, { code: 1, kept: true, named: true }])),
      badAnswer: { code: 1, savedNothing: true, named: true },
    })
  })

  // A RELEASE THAT TOUCHES BILLING needs a green run of the billing UI gate that speaks for S (card 8397a6af; the order is Balazs's,
  // 2026-12-16; several billing releases went out without one between 12-23 and 12-25). WHAT TURNS IT RED: a billing release going
  // out on a red, missing or malformed page, on a green page from before P or off the way, or on one a later billing change made
  // stale; a green page stopped because later commits touch no billing; a release without billing files stopped; the stop not
  // naming the commits, the files or the state of the page; an unreadable GitHub answer passing as "no billing files"; the
  // stopped release saving the new Medusa state.
  describe('billing gate', () => {
    const INVOICE = 'apps/api/src/billing/billing-draft-lines.ts'
    const C1 = `1${'e'.repeat(39)}`
    const C2 = `2${'e'.repeat(39)}`
    const C3 = `3${'e'.repeat(39)}`
    const commits = [
      { sha: C1, subject: 'fix(billing): one line (#3733)', files: [INVOICE, 'docs/x.md'] },
      { sha: C2, subject: 'fix(ai-search): a word (#3721)', files: ['apps/api/src/integrations/ai-product-search/x.ts'] },
      { sha: C3, subject: 'the till, pushed by hand', files: ['apps/api/src/pos/pos.controller.ts'] },
    ]
    const files = [{ filename: INVOICE, status: 'modified' }, { filename: 'apps/api/src/pos/pos.controller.ts', status: 'modified' }, { filename: 'apps/api/src/integrations/ai-product-search/x.ts', status: 'modified' }]
    const billing = { files, commits }
    const ahead = { status: 'ahead', behind_by: 0 }
    const quiet = { ...ahead, files: [files[2]], commits: [{ sha: C2 }] }
    const red = { ...greenPage(S), green: false, reasons: ['nem futott le: 20'], failed: ['4.2 a sztorno'] }
    const PASSED = `--nez: itt telepitene ${s12}-t (api, web, partner); a rogzites most: api=HEAD web=HEAD partner=HEAD`

    it('ELES-FELHOZAS-SZAMLA-ATMEGY: no billing file, a green page on S, or one on the way that only non-billing followed', () => {
      const none = run({ files: [files[2]], page: red })
      const onS = run({ ...billing })
      const onTheWay = run({ ...billing, page: greenPage(G), gate: { pg: ahead, gs: quiet } })
      const sameAsS = run({ ...billing, page: greenPage(G), gate: { pg: ahead, gs: { status: 'identical', behind_by: 0, files: [] } } })
      expect(
        {
          none: { ...brief(none), said: none.log.includes('szamla-kapu: nem kell, a P..S nem erint szamlazasi fajlt (a kapu lapja NEM zold: nem futott le: 20') },
          onS: { ...brief(onS), said: onS.log.includes(`szamla-kapu: rendben, a P..S 2 szamlazasi fajlt erint, es a zold lap ${s12}-re ervenyes (a kapu lapja zold (commit ${S}`) },
          onTheWay: brief(onTheWay),
          sameAsS: sameAsS.code,
        },
        'ELES-FELHOZAS-SZAMLA-ATMEGY',
      ).toEqual({ none: { code: 0, last: PASSED, said: true }, onS: { code: 0, last: PASSED, said: true }, onTheWay: { code: 0, last: PASSED }, sameAsS: 0 })
    })

    it('ELES-FELHOZAS-SZAMLA-MEGALL: the stop names the commits, the files and the page; the log has every commit with its files', () => {
      const r = run({ ...billing, page: red })
      const live = run({ ...billing, page: red, live: true, medusa: '0|-' })
      const stop = `MEGALLT: szamlazast erinto kiadas a felulet-kapu ervenyes zold futasa nelkul: nincs zold lap. Commitok: 1eeeeeee #3733, 3eeeeeee. Fajlok (2): ${INVOICE} apps/api/src/pos/pos.controller.ts. A lap: a kapu lapja NEM zold: nem futott le: 20 (piros lepesek: 4.2 a sztorno; commit ${S}, kezdete 2026-12-25T10:00:13.150Z, vege 2026-12-25T10:07:39.802Z). Teendo: teljes kapu-futas a teszt ${s12} commitjan (marveenkent: scripts/szamla-kapu-ejjel.sh --most)`
      expect(
        {
          nez: brief(r),
          perCommit: r.log.split('\n').filter((l) => l.includes('szamla-kapu kell: ')).map((l) => l.replace(/^\S+ \S+ /, '')),
          live: { ...brief(live), writes: live.writes, told: live.msgs.includes('1eeeeeee #3733'), medusa: readFileSync(join(live.allapot, 'medusa-ref.txt'), 'utf-8') },
        },
        'ELES-FELHOZAS-SZAMLA-MEGALL',
      ).toEqual({
        nez: { code: 1, last: stop },
        perCommit: [`szamla-kapu kell: 1eeeeeee #3733 fix(billing): one line :: ${INVOICE}`, 'szamla-kapu kell: 3eeeeeee the till, pushed by hand :: apps/api/src/pos/pos.controller.ts'],
        live: { code: 1, last: stop, writes: 0, told: true, medusa: '1|2026-09-04T16:02:00.000\n' },
      })
    })

    it('ELES-FELHOZAS-SZAMLA-LAP-HELYE: a missing page, one off the way, one a billing change made stale, and an unreadable answer stop', () => {
      const why = (w: World) => {
        const r = run({ ...billing, page: greenPage(G), ...w })
        return { code: r.code, last: r.last.replace(/^MEGALLT: (szamlazast erinto kiadas a felulet-kapu ervenyes zold futasa nelkul: )?/, '').replace(/\. (Fajlok|A lap:) .*/, '') }
      }
      const all = 'Commitok: 1eeeeeee #3733, 3eeeeeee'
      const off = (legs: string) => ({ code: 1, last: `a zold lap commitja dddddddddddd nincs a P..S uton (${legs}). ${all}` })
      const stale = { ...ahead, files: [files[1]], commits: [{ sha: C3 }] }
      expect(
        {
          missing: why({ page: null }),
          notJson: why({ page: '{' }),
          beforeLive: why({ gate: { pg: { status: 'behind', behind_by: 4 }, gs: quiet } }),
          otherBranch: why({ gate: { pg: { status: 'diverged', behind_by: 1 }, gs: { ...quiet, status: 'diverged', behind_by: 2 } } }),
          unknownCommit: why({ gate: { pg: { message: 'Not Found' }, gs: { message: 'Not Found' } } }),
          noAnswer: why({}),
          stale: why({ gate: { pg: ahead, gs: stale } }),
          gsUnreadable: why({ gate: { pg: ahead, gs: ahead } }),
          manyFiles: run({ ...billing, page: null, files: Array.from({ length: 11 }, (_, i) => ({ filename: `apps/api/src/billing/f${i}.ts` })) }).last.includes('apps/api/src/billing/f7.ts (es meg 3, a naploban)'),
        },
        'ELES-FELHOZAS-SZAMLA-LAP-HELYE',
      ).toEqual({
        missing: { code: 1, last: `nincs zold lap. ${all}` },
        notJson: { code: 1, last: `nincs zold lap. ${all}` },
        beforeLive: off('P..G behind, G..S ok'),
        otherBranch: off('P..G diverged, G..S diverged'),
        unknownCommit: off('P..G Not Found, G..S Not Found'),
        noAnswer: off('P..G olvashatatlan, G..S olvashatatlan'),
        stale: { code: 1, last: 'a zold lap commitja dddddddddddd ota ujabb szamlazasi valtozas jott. Commitok: 3eeeeeee' },
        gsUnreadable: { code: 1, last: 'nem tudni, erint-e szamlazast, ami a kapu ota jott (G..S): no file list in the GitHub answer' },
        manyFiles: true,
      })
    })
  })

  it('ELES-FELHOZAS-ROGZITES: a pin that did not take stops before any deploy and unpins; --nez stops if the pin cannot be read', () => {
    const pins = ['api', 'web', 'partner'].map((a) => `PATCH applications/${APPS[a as keyof typeof APPS]}`)
    const webHead = run({ live: true, pinRead: { web: 'HEAD' } })
    const unreadable = run({ live: true, pinRead: { partner: '' } })
    expect(
      {
        webHead: { ...brief(webHead), deploys: webHead.calls.filter((c) => c.startsWith('POST')).length, patches: webHead.calls.filter((c) => c.startsWith('PATCH')) },
        unreadable: { ...brief(unreadable), deploys: unreadable.calls.filter((c) => c.startsWith('POST')).length },
        told: webHead.calls.filter((c) => /^(agent-msg|daily-log)\.sh/.test(c)).length,
        nezUnreadable: brief(run({ pinRead: { api: '' } })),
      },
      'ELES-FELHOZAS-ROGZITES',
    ).toEqual({
      webHead: {
        code: 1,
        last: `MEGALLT: a(z) web rogzitese nem sikerult (git_commit_sha=HEAD, nem ${s12}); semmi nem telepult`,
        deploys: 0,
        // three pins to S, then three unpins to HEAD
        patches: [...pins, ...pins],
      },
      unreadable: { code: 1, last: `MEGALLT: a(z) partner rogzitese nem sikerult (git_commit_sha=olvashatatlan, nem ${s12}); semmi nem telepult`, deploys: 0 },
      told: 2,
      nezUnreadable: { code: 1, last: 'MEGALLT: a Coolify nem adja vissza a(z) api git_commit_sha mezojet: a rogzites nem volna ellenorizheto' },
    })
  })

  it('ELES-FELHOZAS-TELEPIT: pinned and read back: api, then web, then partner; a web that names another commit, or none, stops before the partner', () => {
    const ok = run({ live: true })
    const webOther = run({ live: true, webAfter: 'c'.repeat(40) })
    const webSilent = run({ live: true, webAfter: null })
    const deploys = (r: ReturnType<typeof run>) => r.calls.filter((c) => c.startsWith('POST')).map((c) => c.replace(/^POST deploy\?uuid=/, ''))
    expect(
      {
        ok: { ...brief(ok), deploys: deploys(ok), unpinned: ok.calls.filter((c) => c.startsWith('PATCH')).length },
        webOther: { ...brief(webOther), deploys: deploys(webOther) },
        webSilent: { ...brief(webSilent), deploys: deploys(webSilent) },
      },
      'ELES-FELHOZAS-TELEPIT',
    ).toEqual({
      // the live Mediatar check runs after the KESZ line (its own test below), so its line is the last one now
      ok: { code: 0, last: 'Mediatar eles utoellenorzes: ELES-UTOELLENORZES ok=3 red=0.', deploys: [APPS.api, APPS.web, APPS.partner], unpinned: 6 },
      webOther: {
        code: 1,
        last: `MEGALLT: a web telepites utan az eles web /health commit cccccccccccccccccccccccccccccccccccccccc, nem ${s12} (az API mar ${s12}, a partner nem telepult)`,
        deploys: [APPS.api, APPS.web],
      },
      webSilent: {
        code: 1,
        last: `MEGALLT: a web telepites utan az eles web /health commit ures, nem ${s12} (az API mar ${s12}, a partner nem telepult)`,
        deploys: [APPS.api, APPS.web],
      },
    })
  })

  // THE MEDIATAR IN THE LIVE SHAPE (acrobot, task os-mediatar-smoke-kapu, 2026-12-07): the live Mediatar was empty after its release while
  // the test was green, because the test's Immich account owned the pictures and the live one only sees a shared album. The smoke
  // (scripts/lib/mediatar_megosztott_smoke.py, here a stand-in) runs on the test before every rollout. WHAT TURNS IT RED: a red smoke, or one
  // that could not run (exit 2), letting the rollout go on or pin and deploy; the stop not naming the red check; --nez not showing the
  // result; the smoke running AFTER a gate that saves state (a stopped rollout must not leave an accepted baseline behind).
  it('ELES-FELHOZAS-MEDIATAR-SMOKE: green passes and --nez shows it; red or unable to run stops, names why, and deploys nothing', () => {
    const green = run()
    const red = run({ smoke: { code: 1, out: 'OK a megosztott album listazva van\nRED album nelkul a kereses nulla talalat (az eles alak): talalat: 13\nSMOKE ok=5 red=1' } })
    const redLive = run({ live: true, smoke: { code: 1, out: 'RED album nelkul a kereses nulla talalat (az eles alak): talalat: 13\nSMOKE ok=5 red=1' } })
    const cannot = run({ smoke: { code: 2, out: 'NEM FUTOTT: a smoke jelszo-fajlja nem olvashato (admin-password: No such file or directory)' } })
    const early = run({ savedKeys: null, smoke: { code: 1, out: 'RED x: y\nSMOKE ok=0 red=1' } })
    expect(
      {
        green: { ...brief(run()), ran: green.smokeRan, shown: green.log.includes('Mediatar megosztott-album smoke a teszten: SMOKE ok=6 red=0') },
        red: { ...brief(red), ran: red.smokeRan },
        redLive: { code: redLive.code, writes: redLive.writes, told: redLive.calls.some((l) => l.startsWith('agent-msg.sh')) },
        cannot: brief(cannot),
        earlyNoBaseline: existsSync(join(early.allapot, 'env-kulcsok.txt')),
      },
      'ELES-FELHOZAS-MEDIATAR-SMOKE',
    ).toEqual({
      green: { code: 0, last: `--nez: itt telepitene ${s12}-t (api, web, partner); a rogzites most: api=HEAD web=HEAD partner=HEAD`, ran: true, shown: true },
      red: {
        code: 1,
        last: 'MEGALLT: a Mediatar megosztott-album smoke PIROS a teszten: RED album nelkul a kereses nulla talalat (az eles alak): talalat: 13 (scripts/lib/mediatar_megosztott_smoke.py; a teszt Immich alakjat a scripts/immich-stage-megosztott-init.mjs allitja vissza)',
        ran: true,
      },
      redLive: { code: 1, writes: 0, told: true },
      cannot: {
        code: 1,
        last: 'MEGALLT: a Mediatar megosztott-album smoke nem futtathato, igy nem tudni, hogy a Mediatar az eles alakban mukodik: NEM FUTOTT: a smoke jelszo-fajlja nem olvashato (admin-password: No such file or directory)',
      },
      earlyNoBaseline: false,
    })
  })

  // THE LIVE MEDIATAR AFTER THE ROLLOUT (acrobot, task mediatar-eles-utoellenorzes, 2026-12-07): a read-only check of the live Mediatar runs after
  // the deploy (here a stand-in; the real one is tested on its own). It does NOT stop the rollout (it has gone out): red or unable to run messages
  // acrobot and logs, and the finding stands beside the KESZ line in the daily log. WHAT TURNS IT RED: a red or unrunnable check that stays silent,
  // or one that makes the rollout exit non-zero; the finding missing from the message or the daily log; the check running on --nez, when there is
  // nothing to bring up, or after a rollout that stopped (nothing went out then).
  it('ELES-FELHOZAS-ELES-MEDIATAR-UTO: green is logged beside KESZ; red or unrunnable messages acrobot and logs, and the rollout still ends 0', () => {
    const green = run({ live: true })
    const red = run({ live: true, uto: { code: 1, out: 'OK az eles Mediatar albumai listazva vannak\nRED az alapertelmezett album keresese kepeket ad (ezzel nyilik a Mediatar): talalat: 0 (HTTP 200)\nELES-UTOELLENORZES ok=2 red=1' } })
    const cannot = run({ live: true, uto: { code: 2, out: 'NEM FUTOTT: az eles flotta jelszo-fajlja nem olvashato (.os-flotta-jelszo: Permission denied)' } })
    const daily = (r: ReturnType<typeof run>) => r.calls.filter((l) => l.startsWith('daily-log.sh')).join('|')
    const told = (r: ReturnType<typeof run>) => r.calls.some((l) => l.startsWith('agent-msg.sh'))
    expect(
      {
        green: { code: green.code, ran: green.utoRan, told: told(green), kesz: green.log.includes('KESZ: az eles OS'), note: daily(green).includes('Mediatar eles utoellenorzes: ELES-UTOELLENORZES ok=3 red=0.') },
        red: {
          code: red.code,
          told: told(red),
          msg: red.msgs.includes('[ELES-UTOELLENORZES] A kiadas kiment (' + s12 + ')') && red.msgs.includes('RED az alapertelmezett album keresese kepeket ad') && red.msgs.includes('A felhozas nem allt meg'),
          logged: red.log.includes('Mediatar ELES UTOELLENORZES PIROS (kilepes 1)'),
          note: daily(red).includes('PIROS'),
        },
        cannot: { code: cannot.code, told: told(cannot), msg: cannot.msgs.includes('NEM FUTOTT: az eles flotta jelszo-fajlja nem olvashato'), logged: cannot.log.includes('(kilepes 2)') },
        notRun: {
          nez: run({}).utoRan,
          nothingToDo: run({ live: true, eles: S }).utoRan,
          stopped: run({ live: true, webAfter: 'c'.repeat(40) }).utoRan,
        },
      },
      'ELES-FELHOZAS-ELES-MEDIATAR-UTO',
    ).toEqual({
      green: { code: 0, ran: true, told: false, kesz: true, note: true },
      red: { code: 0, told: true, msg: true, logged: true, note: true },
      cannot: { code: 0, told: true, msg: true, logged: true },
      notRun: { nez: false, nothingToDo: false, stopped: false },
    })
  })

  // Balazs 2026-12-13 08:06:41 UTC (OS thread, msg 1581583125484408953): the daily 05:30 rollout runs automatically again,
  // reported afterwards. It must carry --kiadas (without it the script refuses, #522), and it must equal the live line byte
  // for byte (crontab-ensure matches whole lines; another spelling would be appended as a second, flagless-or-duplicate run).
  it('MARVEEN-CRON-ELES-FELHOZAS: marveen.cron schedules the rollout daily at 05:30 with --kiadas, and the script still calls the gate', () => {
    const live = readFileSync(join(process.cwd(), 'scripts', 'crontab', 'marveen.cron'), 'utf-8')
      .split('\n')
      .filter((l) => l.includes('eles-napi-felhozas.sh') && !l.startsWith('#'))
    const src = readFileSync(SCRIPT, 'utf-8')
    expect(
      { live, kiadas: live.every((l) => / --kiadas( |$)/.test(l)), script: existsSync(SCRIPT), callsGate: src.includes('"$HERE/lib/migracio_kapu.py"'), gate: existsSync(GATE) },
      'MARVEEN-CRON-ELES-FELHOZAS',
    ).toEqual({
      live: ['30 5 * * * /home/marveen/marveen/scripts/eles-napi-felhozas.sh --kiadas >>/home/marveen/marveen/store/eles-napi-felhozas-cron.log 2>&1'],
      kiadas: true,
      script: true,
      callsGate: true,
      gate: true,
    })
  })
})
