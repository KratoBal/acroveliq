// node --test kapu-lap.test.mjs   (no network, no test OS)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FULL, endPage, isFull, startPage, writeEnd, writePage } from "./kapu-lap.mjs";
import { regiFutasok } from "./futasok-takarit.mjs";
import { OWN } from "./kapu-rendeles-zar.mjs";
import { newStamp, seedOf } from "./kozos.mjs";

const ENV = { step: "9.3 KÖRNYEZET: a teszt OS a Számlázz.hu teszt-fiókján fut", ok: false };
const all = () => [...FULL.map((n) => ({ step: `${n}.1 állítás`, ok: true })), ENV];
const end = (over = {}) => endPage({ startedAt: "s", finishedAt: "f", commitBefore: "aaa", commitAfter: "aaa", results: all(), ...over });

test("every step ran, only the known environment line is red: green, and the red line is still listed", () => {
  const p = end();
  assert.equal(p.green, true);
  assert.deepEqual(p.failed, [ENV.step]);
  assert.deepEqual(p.steps, FULL);
  assert.equal(p.total, FULL.length + 1);
});
test("one other red line: not green, though the number of red lines is one", () => {
  assert.equal(end({ results: [...all().filter((r) => r !== ENV), { step: "3.8 a végszámla kiállítva", ok: false }] }).green, false);
});
test("the REAL 9.3 (the text on the issued PDF) is not the known exception", () => {
  assert.equal(end({ results: [...all().filter((r) => r !== ENV), { step: "9.3 a kiállított előlegszámla PDF-jén: „Pénzügyi teljesítést nem igényel”", ok: false }] }).green, false);
});
test("a run stopped by an error, and a red line without a number, are not green", () => {
  for (const step of ["futás", "végszámla: a kiállító ablak NEM áll meg"]) assert.equal(end({ results: [...all(), { step, ok: false }] }).green, false);
});
test("a step that left no line: not green, and named", () => {
  const p = end({ results: all().filter((r) => !r.step.startsWith("13.")) });
  assert.equal(p.green, false);
  assert.match(p.reasons.join(), /nem futott le: 13$/);
});
test("the commit changed, or could not be read: not green, with its own reason", () => {
  assert.match(end({ commitAfter: "bbb" }).reasons.join(), /megváltozott: aaa -> bbb/);
  assert.equal(end({ commitAfter: "bbb" }).green, false);
  assert.equal(end({ commitAfter: undefined }).green, false);
  assert.equal(end({ commitBefore: undefined, commitAfter: undefined }).green, false);
});
test("only the full run counts as full", () => {
  assert.equal(isFull(FULL, {}), true);
  assert.equal(isFull([...FULL].reverse(), {}), true);
  assert.equal(isFull([11, 16], {}), false);
  assert.equal(isFull(FULL.slice(1), {}), false);
  assert.equal(isFull(FULL, { KAPU_ELONEZET_NELKUL: "1" }), false);
});
test("the start wipes an old green; an older run's end does not overwrite a later start", () => {
  const file = join(mkdtempSync(join(tmpdir(), "kapu-lap-")), "p.json"), read = () => JSON.parse(readFileSync(file, "utf8"));
  writePage({ ...end(), started_at: "old" }, file);
  assert.equal(read().green, true);
  writePage(startPage("new"), file);
  assert.equal(read().green, false);
  assert.equal(writeEnd({ ...end(), started_at: "old" }, file), false);
  assert.equal(read().green, false);
  assert.equal(writeEnd({ ...end(), started_at: "new" }, file), true);
  assert.equal(read().green, true);
});
test("the page names the run's picture folder, at the start and at the end", () => {
  assert.equal(startPage("s", "/x/futasok/1").folder, "/x/futasok/1");
  assert.equal(end({ folder: "/x/futasok/1" }).folder, "/x/futasok/1");
});
test("pictures: only the gate's own names are deleted, and only after 14 days", () => {
  const now = Date.UTC(2026, 11, 31, 12), shop = (days) => `bolt-hiba-${now - days * 86400000}.png`;
  const old = ["20261217T115959", "20261216T105340-18-fedezett", shop(15)];
  const kept = ["20261217T120001", "20261231T110000-21-olvas", shop(13), "eredmeny.json", "20261201", "20261201T100000 masolat", "sajat", ".."];
  assert.deepEqual(regiFutasok([...kept, ...old], now), old);
});
test("the run's mark holds the day, and the closer knows both forms of its own addresses, nobody else's", () => {
  const seed = seedOf(newStamp(new Date("2026-12-25T16:54:20.123Z")));
  assert.equal(seed, "261225165420");
  for (const mine of ["kapu11a", "kapu11b", "kapu17"]) for (const s of [seed, "165420"]) assert.match(`${mine}.${s}@example.test`, OWN);
  for (const other of [`kapu21.${seed}@example.test`, `kapu11a.${seed}@example.com`, `x.kapu11a.${seed}@example.test`, "kapu11a.1654@example.test", "luca@example.test"]) assert.doesNotMatch(other, OWN);
});

// the lock, on a folder of the test's own; `inside` runs only while the lock is held
const { SZAMLA_KAPU_ZAR: _, ...env } = process.env;
const holding = (dir, inside) => ["--input-type=module", "-e", `const { holdLock } = await import(${JSON.stringify(new URL("./kozos.mjs", import.meta.url).href)}); await holdLock(${JSON.stringify(dir)}); ${inside}`];
test("the lock: free, the gate runs and its exit code comes through; taken, it exits with 75 and does nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "kapu-zar-")), args = holding(dir, "console.log('BENT'); process.exit(3)");
  const free = spawnSync(process.execPath, args, { encoding: "utf8", env });
  assert.deepEqual([free.status, /BENT/.test(free.stdout)], [3, true], free.stderr);
  const taken = spawnSync("flock", [dir, process.execPath, ...args], { encoding: "utf8", env });
  assert.deepEqual([taken.status, /BENT/.test(taken.stdout)], [75, false], taken.stderr);
});
test("the lock: a stopped gate (the night's time limit) does not go on in the background holding it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kapu-zar-")), gate = spawn(process.execPath, holding(dir, "console.log('BENT'); setInterval(() => {}, 1000)"), { env, stdio: ["ignore", "pipe", "inherit"] });
  await once(gate.stdout, "data");
  assert.equal(spawnSync("flock", ["-n", dir, "true"]).status, 1);
  gate.kill("SIGTERM");
  await once(gate, "exit");
  assert.equal(spawnSync("flock", ["-n", dir, "true"]).status, 0);
});
