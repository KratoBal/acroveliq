// (15) STOCK MOVES ONCE (acrobot 79749): A) a recorded till sale's invoice and its storno move nothing (#3660); B) a plain invoice with a
// package takes the parts off once, its storno puts them back once, a repeated click changes nothing (#3655). TEST OS only, standalone:
//   node lepes15.mjs
// Refuses to write unless the issuer is the stub, the UNAS stock worker is off and UNAS writing is blocked. The stock goes back at the end.
import { writeFileSync } from "node:fs";
import { browser, run, api, apiLogin, WEB } from "./kozos.mjs";
const P1 = "teszt0002", PKG = "FaunamarinColorsPack250", VEVO = "Teszt Elek";
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15), OUT = `/home/marveen/marveen/agents/barracuda/szamla-ui/futasok/${stamp}-15`;
const { shot, check, finish } = run(OUT), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const must = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
async function product(sku) {
  for (const item of must(await api("GET", `/products?search=${encodeURIComponent(sku)}&pageSize=20`), "search").items ?? []) {
    const d = must(await api("GET", `/products/${item.id}`), "product"), v = d.variants?.find((x) => x.sku === sku && x.isActive);
    if (v) return { d, v };
  }
  throw new Error("no active variant " + sku);
}
async function outbox() {
  const mode = must(await api("GET", "/billing/issue-mode"), "mode"), box = must(await api("GET", "/integrations/unas/stock-sync/outbox/summary"), "outbox"), unas = must(await api("GET", "/health/unas-import"), "unas");
  if (mode.testIssuer !== true || box.workerEnabled !== false || unas.osToUnas?.writeBlockedBy !== "UNAS_WRITE=off") throw new Error("guards: stub issuer, worker off and UNAS_WRITE=off are required, nothing written");
  return Object.values(box.counts).reduce((a, n) => a + Number(n), 0);
}
await apiLogin();
console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
const rows0 = await outbox(), p1 = await product(P1), pkg = await product(PKG);
const parts = (pkg.d.unasMirror?.packageComponents ?? []).map((p) => ({ sku: p.sku, qty: Number(p.qty) }));
if (!parts.length) throw new Error("the package has no parts");
const all = [P1, ...parts.map((p) => p.sku)];
const stock = async () => { const o = {}; for (const s of all) o[s] = Number((await product(s)).d.stockOnHand ?? 0); return o; };
const setTo = async (sku, n) => { const p = await product(sku), now = p.d.stockOnHand ?? "0"; if (Number(now) !== n) must(await api("POST", "/inventory/stock-corrections", { variantId: p.v.id, expectedOnHand: String(now), onHand: String(n), reason: "Kapu15 proba" }), "correction " + sku); };
const price = (p) => { const g = Number(p.v.sellingGrossPrice ?? p.d.grossPrice); if (!(g > 0)) throw new Error("no price " + p.v.sku); return g; };
const baseline = await stock();
writeFileSync(`${OUT}/eredeti-keszlet.json`, JSON.stringify(baseline));
console.log("eredeti készlet", JSON.stringify(baseline));
if (Object.values(baseline).some((n) => n < 0)) throw new Error("negative baseline: it could not be restored, nothing written");
/** `sign`: -1 out, +1 back, 0 nothing moves. */
async function expectMove(label, sign, action) {
  const before = await stock(), result = await action();
  await sleep(3000);
  const after = await stock();
  const want = Object.fromEntries(all.map((s) => [s, 0])); want[P1] += sign; for (const p of parts) want[p.sku] += sign * p.qty;
  check(label, all.every((s) => after[s] - before[s] === want[s]), `előtte ${Object.values(before)}, utána ${Object.values(after)}, várt eltérés ${Object.values(want).map((n) => n + 0)}`);
  return result;
}
const { b, page } = await browser();
try {
  for (const s of all) await setTo(s, 10);
  // A) the till sale, then its invoice through the pages
  const sale = await expectMove("15.1 a pénztári eladás (1 termék + 1 csomag) egyszer viszi le a készletet", -1, async () => must(await api("POST", "/pos/sales", { paymentMethod: "CASH", lines: [{ variantId: p1.v.id, quantity: 1, unitGross: price(p1) }, { variantId: pkg.v.id, quantity: 1, unitGross: price(pkg) }] }), "sale").detail);
  const id = await expectMove("15.2 az eladásból készült számla kiállítása NEM mozgat készletet (#3660)", 0, async () => {
    await page.goto(`${WEB}/pos/${sale.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Számla készítése" }).click();
    await page.waitForURL((u) => u.pathname === "/penzugy/szamlazas/uj" && u.searchParams.get("eladas") === sale.id);
    await page.getByLabel(/tétel megnevezése$/).nth(1).waitFor();
    await page.getByLabel("Papír alapú").check();
    await page.getByPlaceholder(/Partner neve/).fill(VEVO);
    await page.getByText(VEVO, { exact: false }).nth(1).click();
    await shot(page, "15-eladasbol-szamla");
    await page.getByRole("button", { name: /kiállítása$|^Kiállítás és kiküldés$/ }).first().click();
    const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first(), ok = dialog.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ }).first(), tick = dialog.getByLabel(/másik munkáról/).first();
    await ok.waitFor();
    for (let i = 0; i < 30 && !(await ok.isEnabled()); i++) { if ((await tick.isVisible().catch(() => false)) && !(await tick.isChecked())) await tick.check(); else await sleep(1000); }
    await shot(page, "15-megerosites");
    const call = page.waitForResponse((r) => r.request().method() === "POST" && /\/billing\/documents\/[^/]+\/issue$/.test(new URL(r.url()).pathname), { timeout: 60000 });
    await ok.click();
    return decodeURIComponent(new URL((await call).url()).pathname.split("/").slice(-2)[0]);
  });
  let doc = must(await api("GET", `/billing/documents/${id}`), "read");
  check("15.3 a számla kiállítva, az eladás összegével, minden sora „az eladás már levonta”", doc.status === "ISSUED" && doc.sourceType === "POS_TRANSACTION" && Math.abs(Number(doc.totals?.grossAmount) - price(p1) - price(pkg)) <= 2 && doc.lines.every((l) => l.stockOutcome === "MOVED_BY_SOURCE"), `${doc.documentNumber}, ${doc.status}, bruttó ${doc.totals?.grossAmount}, várt ${price(p1) + price(pkg)}, ${doc.lines.map((l) => l.stockOutcome)}`);
  const from = must(await api("GET", `/billing/documents/pos-sale/${sale.id}`), "pos-sale");
  check("15.4 az eladásból második számla nem indítható", !!from.refusal && from.invoice?.id === id, from.refusal);
  await expectMove("15.5 az eladás számlájának sztornója NEM ad vissza készletet", 0, async () => must(await api("POST", `/billing/documents/${id}/storno`, { reason: "Kapu15 sztorno" }), "storno"));
  // B) a plain invoice with the package
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(new Date());
  const line = (p) => ({ productId: p.d.id, variantId: p.v.id, description: p.d.name.slice(0, 400), quantity: "1", unit: p.v.unit ?? "db", unitNet: (price(p) / (1 + Number(p.v.vatRate) / 100)).toFixed(2), vatRatePercent: String(Number(p.v.vatRate)), discountPercent: null, comment: null });
  const draft = must(await api("POST", "/billing/documents", { documentType: "INVOICE", invoiceFormat: "PAPER", customerId: doc.customer.id, fulfillmentDate: today, dueDate: today, paymentMethod: "Készpénz", currency: "HUF", language: "hu", reference: `KAPU15-${stamp.slice(-6)}`, note: null, sourceType: null, sourceId: null, lines: [line(p1), line(pkg)] }), "draft");
  const current = must(await api("GET", `/billing/documents/${draft.id}`), "draft read"), s0 = must(await api("GET", `/billing/documents/${draft.id}/issue-summary`), "summary"), s = s0.summary ?? s0;
  const issue = () => api("POST", `/billing/documents/${draft.id}/issue`, { expectedUpdatedAt: current.updatedAt, issueDate: s.issueDate, fulfillmentDate: s.fulfillmentDate, dueDate: s.dueDate, fingerprint: s.fingerprint, otherWorkConfirmed: true });
  await expectMove("15.6 a sima számla (1 termék + 1 csomag) egyszer viszi le a terméket és az összetevőket (#3655)", -1, async () => must(await issue(), "issue"));
  doc = must(await api("GET", `/billing/documents/${draft.id}`), "read");
  check("15.7 kiállítva, mindkét sor MOVED", doc.status === "ISSUED" && doc.lines.every((l) => l.stockOutcome === "MOVED"), `${doc.documentNumber}, ${doc.lines.map((l) => l.stockOutcome)}`);
  const second = await expectMove("15.8 a kiállítás megismétlése nem von le újra", 0, issue);
  console.log("  ismételt kiállítás: HTTP", second.status);
  const storno = () => api("POST", `/billing/documents/${draft.id}/storno`, { reason: "Kapu15 sztorno" });
  await expectMove("15.9 a sztornó egyszer adja vissza a terméket és az összetevőket (#3655)", 1, async () => must(await storno(), "storno"));
  const again = await expectMove("15.10 a sztornó megismétlése nem ad vissza újra", 0, storno);
  console.log("  ismételt sztornó: HTTP", again.status);
} catch (e) {
  check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
  await shot(page, "hiba").catch(() => undefined);
} finally {
  for (const s of all) await setTo(s, baseline[s]).catch((e) => check(`visszaállítás ${s}`, false, e.message));
  const end = await stock();
  check("15.11 a készlet visszaállt az eredetire", all.every((s) => end[s] === baseline[s]), JSON.stringify(end));
  const rows1 = await outbox();
  check("15.12 a régi bolt küldősorába nem került új sor", rows1 === rows0, `${rows0} -> ${rows1}`);
  await b.close();
}
process.exit(finish());
