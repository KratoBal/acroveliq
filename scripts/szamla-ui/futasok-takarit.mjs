// Gate housekeeping (acrobot 82027): the pictures of a run are kept for 14 days. Runs at the start of a full gate; alone:
//   node futasok-takarit.mjs            only lists what it would delete
//   node futasok-takarit.mjs --torol    deletes it
import { readdirSync, rmSync } from "node:fs";
import { runDir } from "./kozos.mjs";

const KEEP_MS = 14 * 86400000;

/** The names under futasok/ older than 14 days, by the time IN THE NAME. A name of another form is not the gate's: never listed. */
export function regiFutasok(names, now = Date.now()) {
  return names.filter((name) => {
    const run = name.match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(-[a-z0-9-]+)?$/), shop = name.match(/^bolt-hiba-(\d{13})\.png$/);
    const at = run ? Date.UTC(+run[1], run[2] - 1, +run[3], +run[4], +run[5], +run[6]) : shop ? Number(shop[1]) : NaN;
    return now - at > KEEP_MS;
  });
}
export function takaritFutasok() {
  const old = regiFutasok(readdirSync(runDir("")));
  for (const name of old) rmSync(runDir(name), { recursive: true, force: true });
  return old.length;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === "--torol") console.log(`törölve: ${takaritFutasok()}`);
  else { const old = regiFutasok(readdirSync(runDir(""))); console.log(`14 napnál régebbi: ${old.length}\n${old.join("\n")}`); }
}
