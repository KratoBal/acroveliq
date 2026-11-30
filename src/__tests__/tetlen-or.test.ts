// scripts/tetlen-or.sh, the idle watchdog (not an LLM), run on a fake tree: agent-pane.sh, agent-msg.sh and
// zar-varakozok.py are stand-ins. WHAT TURNS THIS RED (acrobot 43759): a process waiting on the fleet lock past the
// threshold not reported because the panel shows nothing idle (murena, 2026-11-05: "shell still running", two hours on
// its own parent's lock); a deadlock not called one; a report repeated within the hour for the same state.
// TETLEN-OR-NAPFORDULO (acrobot, kartya 427c8f5e): the panel's "done 11:33 AM" has no date, so the minutes were always
// counted back to the latest 11:33 (1227p at 08:00 on 11-29 AND 11-30) and idleness past a day never showed.
import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const SCRIPT = join(process.cwd(), "scripts", "tetlen-or.sh");
const root = mkdtempSync(join(tmpdir(), "tetlen-or-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function tree(waiters: string, pane = 'echo "esc to interrupt"') {
  const dir = mkdtempSync(join(root, "fa-"));
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "store"));
  const sent = join(dir, "sent.txt");
  const put = (name: string, body: string) => {
    writeFileSync(join(dir, "scripts", name), body);
    chmodSync(join(dir, "scripts", name), 0o755);
  };
  // a panel with a turn in flight: nobody idle by the panel's measure
  put("agent-pane.sh", `#!/usr/bin/env bash\n${pane}\n`);
  put(
    "agent-msg.sh",
    `#!/usr/bin/env bash\nprintf '%s\\n' "$3" >> '${sent}'\n`,
  );
  put(
    "zar-varakozok.py",
    `#!/usr/bin/env python3\nprint(${JSON.stringify(waiters)}, end="")\n`,
  );
  const run = (now?: number) =>
    spawnSync("bash", [SCRIPT, "20"], {
      env: {
        ...process.env,
        TETLEN_OR_ROOT: dir,
        TETLEN_OR_HOUR: "20",
        ...(now ? { TETLEN_OR_NOW: String(now) } : {}),
      },
      encoding: "utf-8",
    });
  const messages = () =>
    existsSync(sent) ? readFileSync(sent, "utf-8").trim().split("\n") : [];
  return { run, messages, dir };
}

describe("tetlen-or", () => {
  it("TETLEN-OR-ZAR: a deadlocked wait on the fleet lock is reported while the panel looks busy, once an hour", () => {
    const t = tree("murena 4242 35 4200 holtpont\n");
    t.run();
    t.run();
    const quiet = tree("");
    quiet.run();
    const sent = t.messages();
    expect(
      {
        count: sent.length,
        names: sent[0]?.includes(
          "A flotta-zaron var: murena(35p, pid 4242, HOLTPONT",
        ),
        idle: sent[0]?.includes("Tetlenul all"),
        quiet: quiet.messages(),
      },
      "TETLEN-OR-ZAR",
    ).toEqual({ count: 1, names: true, idle: false, quiet: [] });
  });

  // local wall clock, like the script's own `date`
  const at = (m: number, d: number, h = 8) =>
    new Date(2026, m - 1, d, h, 0, 0).getTime() / 1000;
  const idleMin = (msg: string | undefined) =>
    msg?.match(/murena\((\d+)p\)/)?.[1];
  const readPane = 'cat "$(dirname "$0")/../pane-$1.txt" 2>/dev/null';

  it("TETLEN-OR-NAPFORDULO: the same done stamp seen on the next days keeps counting past 24 hours", () => {
    const t = tree("", readPane);
    writeFileSync(join(t.dir, "pane-murena.txt"), "done 11:33 AM\n");
    t.run(at(11, 29));
    t.run(at(11, 30));
    t.run(at(12, 1));
    // 08:00 minus the latest 11:33 AM is 20h27 on the first sight, then +24h each morning
    expect(t.messages().map(idleMin), "TETLEN-OR-NAPFORDULO").toEqual([
      "1227",
      "2667",
      "4107",
    ]);
  });

  it("TETLEN-OR-NAPFORDULO-FUTAS: a running turn forgets the old stamp, so the next turn at the same minute starts over", () => {
    const t = tree("", readPane);
    const pane = join(t.dir, "pane-murena.txt");
    writeFileSync(pane, "done 11:33 AM\n");
    t.run(at(11, 29));
    writeFileSync(pane, "esc to interrupt\n");
    t.run(at(11, 30, 7));
    writeFileSync(pane, "done 11:33 AM\n");
    t.run(at(12, 1));
    expect(t.messages().map(idleMin), "TETLEN-OR-NAPFORDULO-FUTAS").toEqual([
      "1227",
      "1227",
    ]);
  });

  it("TETLEN-OR-NAPFORDULO-OLVASHATATLAN: an unreadable panel keeps the remembered stamp instead of resetting it", () => {
    const t = tree("", readPane);
    const pane = join(t.dir, "pane-murena.txt");
    writeFileSync(pane, "done 11:33 AM\n");
    t.run(at(11, 29));
    rmSync(pane);
    t.run(at(11, 30, 7));
    writeFileSync(pane, "done 11:33 AM\n");
    t.run(at(11, 30));
    expect(
      t.messages().map(idleMin),
      "TETLEN-OR-NAPFORDULO-OLVASHATATLAN",
    ).toEqual(["1227", "2667"]);
  });
});
