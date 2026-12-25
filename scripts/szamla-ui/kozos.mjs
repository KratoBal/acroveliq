// Shared parts of the billing UI gate (barracuda, acrobot 75141): TEST OS only, the smoke admin, the pinned browser.
// The password is read from its file and is never printed or written anywhere.
import { spawn } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

// WHERE A RUN WRITES (SZAMLA_KAPU_KI: the page, futasok/, step 20's stock file) AND WHICH BROWSER IT USES (SZAMLA_KAPU_BONGESZO). The night
// run gives marveen's own folders under store/; the release believes only the page there. Without them: barracuda's folder, for a run by hand.
const folder = (name, fallback) => {
  const dir = process.env[name] || fallback;
  if (!isAbsolute(dir)) throw new Error(`${name}: an absolute path is needed`);
  return dir.replace(/\/+$/, "");
};
export const OUT_ROOT = folder("SZAMLA_KAPU_KI", "/home/marveen/marveen/agents/barracuda/szamla-ui");
export const BROWSER_ROOT = folder("SZAMLA_KAPU_BONGESZO", "/home/marveen/marveen/agents/nautilus/szamla-kapu-bongeszo");
/** The folder of one run's pictures. The name starts with the run's stamp: futasok-takarit.mjs reads its age from it. */
export const runDir = (name) => `${OUT_ROOT}/futasok/${name}`;
/** 20261225T165420, UTC. */
export const newStamp = (at = new Date()) => at.toISOString().replace(/[-:]/g, "").slice(0, 15);
/** 261225165420: the run's mark in test names, addresses and references. With the day: two runs at the same time of two days differ. */
export const seedOf = (stamp) => stamp.slice(2).replace("T", "");

export const LOCK_TAKEN = 75;
/**
 * ONE GATE AT A TIME, whoever starts it: goes on only while holding the lock, else exits with 75 having touched nothing (the page too).
 * Node has no flock, so the process starts itself again under flock(1). The lock is on the repo's folder and not on a file: everyone can read
 * that, and nobody has to create anything. `-F`: flock becomes the gate itself, so a signal reaches it and its end frees the lock.
 */
export async function holdLock(dir = "/home/marveen/marveen/scripts/szamla-ui") {
  const on = existsSync(dir) ? dir : dirname(fileURLToPath(import.meta.url));
  if (process.env.SZAMLA_KAPU_ZAR === on) return;
  const child = spawn("flock", ["-F", "-n", "-E", String(LOCK_TAKEN), on, process.execPath, ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, SZAMLA_KAPU_ZAR: on } });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("exit", (c) => resolve(c ?? 1)); });
  if (code === LOCK_TAKEN) console.log(`fut egy másik kapu (${on}): ez nem indult el, a lap érintetlen`);
  process.exit(code);
}

export const API = "https://api-staging.acropora.hu";
export const WEB = "https://staging.acropora.hu";
if (!/staging/.test(API) || !/staging/.test(WEB)) throw new Error("test OS only");
export const EMAIL = "flotta-smoke-admin@acropora.hu";
const password = () => readFileSync("/home/marveen/marveen/exchange/stage-smoke/admin-password", "utf8").trim();

let token = null;
export async function apiLogin() {
  const r = await fetch(`${API}/auth/mobile/login/password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: password() }) });
  const body = await r.json().catch(() => ({}));
  if (!body.token) throw new Error(`api login ${r.status}`);
  token = body.token;
}
export async function api(method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get("content-type") ?? "";
  if (ct.includes("application/pdf")) return { status: r.status, pdf: Buffer.from(await r.arrayBuffer()) };
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  return { status: r.status, body: json };
}

/** One PDF in the multipart field "file", as the web's upload sends it. */
export async function apiUpload(path, fileName, buffer) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "application/pdf" }), fileName);
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, accept: "application/json" }, body: form });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  return { status: r.status, body: json };
}

export async function browser() {
  // Playwright and its browser belong together: both from the one pinned folder, whatever the environment says
  const LIBS = `${BROWSER_ROOT}/libs`;
  process.env.PLAYWRIGHT_BROWSERS_PATH = `${BROWSER_ROOT}/browsers`;
  process.env.LD_LIBRARY_PATH = [LIBS, `${LIBS}/nss`, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  const { chromium } = await import(`${BROWSER_ROOT}/node_modules/@playwright/test/index.mjs`);
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(`${WEB}/login`, { waitUntil: "domcontentloaded" });
  await page.locator("#login-email").fill(EMAIL);
  await page.locator("#login-password").fill(password());
  await page.locator("#login-password").press("Enter");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
  return { b, page };
}

// The TEST storefront (shop-staging), behind its basic auth; the credentials are read from their file and never printed.
export const SHOP = "https://shop-staging.acropora.hu";
if (!/staging/.test(SHOP)) throw new Error("test shop only");
export async function shopPage(b) {
  const [username, pw] = readFileSync("/home/marveen/marveen/exchange/stage-smoke/basic-auth", "utf8").trim().split("\n");
  const ctx = await b.newContext({ httpCredentials: { username, password: pw }, viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  return page;
}

export function run(outDir) {
  mkdirSync(outDir, { recursive: true });
  const results = [];
  let n = 0;
  const shot = async (page, name) => {
    n += 1;
    const file = `${outDir}/${String(n).padStart(2, "0")}-${name}.png`;
    await page.waitForTimeout(600);
    await page.screenshot({ path: file, fullPage: true });
    return file;
  };
  const check = (step, ok, detail) => {
    results.push({ step, ok: !!ok, detail });
    console.log(`${ok ? "OK  " : "FAIL"} ${step}${detail ? ": " + detail : ""}`);
    return !!ok;
  };
  const finish = () => {
    writeFileSync(`${outDir}/eredmeny.json`, JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${failed.length === 0 ? "ZOLD" : "PIROS"}: ${results.length - failed.length}/${results.length} allitas; kepek: ${outDir}`);
    return failed.length === 0 ? 0 : 1;
  };
  return { shot, check, finish, results };
}

// The visible controls of a page, for building the steps: buttons, radios, inputs with their labels, headings.
export async function controls(page) {
  return page.evaluate(() => {
    const out = [];
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    for (const e of document.querySelectorAll("h1,h2,h3,button,[role=radio],input,select,textarea,a[href]")) {
      if (!vis(e)) continue;
      const label = e.getAttribute("aria-label") || (e.labels && e.labels[0] && e.labels[0].textContent) || e.textContent || e.getAttribute("placeholder") || "";
      const t = label.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!t) continue;
      out.push(`${e.tagName.toLowerCase()}${e.getAttribute("role") ? "[" + e.getAttribute("role") + "]" : ""}${e.type ? "(" + e.type + ")" : ""}: ${t}${e.tagName === "A" ? " -> " + e.getAttribute("href") : ""}`);
    }
    return [...new Set(out)];
  });
}
