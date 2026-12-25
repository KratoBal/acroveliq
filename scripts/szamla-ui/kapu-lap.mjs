// The machine page of the last FULL gate run (acrobot 81688, card 8397a6af): utolso-kapu.json. The release reads `green` from it.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { OUT_ROOT } from "./kozos.mjs";

export const FULL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 20];
export const PAGE = `${OUT_ROOT}/utolso-kapu.json`;
// By NAME, not by the number alone: "9.3" is also the name of a real check when the test OS runs on the Számlázz.hu test account.
const KNOWN = [{ step: "9.3", starts: "9.3 KÖRNYEZET:" }];

/** Only a full run writes the page: every step asked for, and nothing switched off inside a step. */
export const isFull = (want, env = process.env) =>
  !env.KAPU_ELONEZET_NELKUL && new Set(want).size === FULL.length && FULL.every((n) => want.includes(n));

/** The page at the start: never green, so a run that stops halfway leaves no old green behind. `folder`: the run's pictures. */
export const startPage = (startedAt, folder) => ({
  commit: null, started_at: startedAt, finished_at: null, folder, steps: [], total: 0, failed: [],
  known_environment_failures: KNOWN.map((k) => k.step), green: false, reasons: ["a futás még nem ért véget, vagy félbeszakadt"],
});

export function endPage({ startedAt, finishedAt, folder, commitBefore, commitAfter, results }) {
  const ran = new Set(results.map((r) => Number((r.step.match(/^(\d+)\./) ?? [])[1])).filter(Boolean));
  const failed = results.filter((r) => !r.ok).map((r) => r.step);
  const unknown = failed.filter((name) => !KNOWN.some((k) => name.startsWith(k.starts)));
  const missing = FULL.filter((n) => !ran.has(n));
  const reasons = [];
  if (!commitBefore || !commitAfter) reasons.push("a teszt OS commitja nem olvasható");
  else if (commitBefore !== commitAfter) reasons.push(`a commit a futás alatt megváltozott: ${commitBefore} -> ${commitAfter}`);
  if (missing.length) reasons.push(`nem futott le: ${missing.join(", ")}`);
  if (unknown.length) reasons.push(`piros, és nem ismert környezeti kivétel: ${unknown.length} állítás`);
  return {
    commit: commitBefore ?? null, started_at: startedAt, finished_at: finishedAt, folder, steps: FULL.filter((n) => ran.has(n)), total: results.length, failed,
    known_environment_failures: KNOWN.map((k) => k.step), green: reasons.length === 0, reasons,
  };
}

// whole or not at all: a reader never sees half a file
export function writePage(page, file = PAGE) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(page, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}
/** The end is written only over this run's own start: a full run that began later owns the page. */
export function writeEnd(page, file = PAGE) {
  let current = null;
  try { current = JSON.parse(readFileSync(file, "utf8")); } catch { /* unreadable: not ours */ }
  if (current?.started_at !== page.started_at) return false;
  writePage(page, file);
  return true;
}
