// Shared parts of the billing UI gate (barracuda, acrobot 75141): TEST OS only, the smoke admin, Playwright from nautilus's install.
// The password is read from its file and is never printed or written anywhere.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";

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
  const PW = "/home/marveen/marveen/agents/nautilus/acropora-os/apps/web/node_modules/@playwright/test/index.mjs";
  const LIBS = "/home/marveen/marveen/agents/nautilus/caparium-pg/libs/root/usr/lib/x86_64-linux-gnu";
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/home/marveen/marveen/agents/nautilus/pw-browsers";
  if (existsSync(LIBS)) process.env.LD_LIBRARY_PATH = [LIBS, `${LIBS}/nss`, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  const { chromium } = await import(PW);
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
