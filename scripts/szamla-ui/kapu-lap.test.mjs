// node --test kapu-lap.test.mjs   (no network, no test OS)
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FULL, endPage, isFull, startPage, writeEnd, writePage } from "./kapu-lap.mjs";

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
