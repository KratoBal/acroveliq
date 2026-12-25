// (20) THE TILL RETURN AND THE SALE'S INVOICE (#3666, #3671). TEST OS only. Last step of the full gate; standalone:
//   node lepes20.mjs
// One till sale (3 of a product, a package, a typed line, 10% off): a part comes back, one piece damaged; the invoice holds what was
// kept; a return whose answer is lost is recorded once; the invoice then says it holds returned goods; at last everything comes back.
// Refuses to write unless the issuer is the stub, the UNAS stock worker is off and UNAS writing is blocked. The stock goes back at the end;
// the sale, its returns and the cancelled invoice stay on the test OS. NOT measured: older sales (`wholeOnly`), points, two tills at once.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { browser, run, runDir, newStamp, OUT_ROOT, api, apiLogin, WEB } from "./kozos.mjs";
const P1 = "teszt0002", PKG = "FaunamarinColorsPack250", VEVO = "Teszt Elek";
// The stock as it was before the step, from the first write until it is put back. A run killed halfway leaves the file, and the next one
// puts the stock back from it first; without it the next run would take the leftover for the original. After the test OS gets a fresh copy
// of the live data an old file would be wrong: delete it by hand then.
const PENDING = `${OUT_ROOT}/keszlet-fuggo.json`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const must = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
const textOf = async (loc) => (await loc.innerText().catch(() => "")).replace(/\s+/g, " ");
const digits = (s) => Number(String(s).replace(/[^\d]/g, ""));
async function product(sku) {
  for (const item of must(await api("GET", `/products?search=${encodeURIComponent(sku)}&pageSize=20`), "search").items ?? []) {
    const d = must(await api("GET", `/products/${item.id}`), "product"), v = d.variants?.find((x) => x.sku === sku && x.isActive);
    if (v) return { d, v };
  }
  throw new Error("no active variant " + sku);
}

/** Throws on a refused guard or a broken step; the stock is put back either way. */
export async function lepes20({ page, check, shot, stamp, OUT }) {
const TYPED = `Kapu20 kézi tétel ${stamp.slice(-6)}`;
const mode =must(await api("GET", "/billing/issue-mode"), "mode"), box = must(await api("GET", "/integrations/unas/stock-sync/outbox/summary"), "outbox"), unas = must(await api("GET", "/health/unas-import"), "unas");
if (mode.testIssuer !== true || box.workerEnabled !== false || unas.osToUnas?.writeBlockedBy !== "UNAS_WRITE=off") throw new Error("guards: stub issuer, worker off and UNAS_WRITE=off are required, nothing written");
const p1 = await product(P1), pkg = await product(PKG);
const parts = (pkg.d.unasMirror?.packageComponents ?? []).map((p) => ({ sku: p.sku, qty: Number(p.qty) }));
if (!parts.length || parts.some((p) => p.sku === P1)) throw new Error("the package has no parts, or holds the other product");
const all = [P1, ...parts.map((p) => p.sku)];
const stock = async () => { const o = {}; for (const s of all) o[s] = Number((await product(s)).d.stockOnHand ?? 0); return o; };
const setTo = async (sku, n) => { const p = await product(sku), now = p.d.stockOnHand ?? "0"; if (Number(now) !== n) must(await api("POST", "/inventory/stock-corrections", { variantId: p.v.id, expectedOnHand: String(now), onHand: String(n), reason: "Kapu20 proba" }), "correction " + sku); };
const price = (p) => { const g = Number(p.v.sellingGrossPrice ?? p.d.grossPrice); if (!(g > 0)) throw new Error("no price " + p.v.sku); return g; };
if (existsSync(PENDING)) {
  try {
    const left = JSON.parse(readFileSync(PENDING, "utf8"));
    for (const [sku, n] of Object.entries(left)) await setTo(sku, n);
    console.log("félbeszakadt futás után visszaállított készlet", JSON.stringify(left));
  } catch (e) {
    throw new Error(`the stock a cut run left behind could not be put back from ${PENDING}: ${e.message}`);
  }
  rmSync(PENDING);
}
const baseline = await stock();
writeFileSync(`${OUT}/eredeti-keszlet.json`, JSON.stringify(baseline));
console.log("eredeti készlet", JSON.stringify(baseline));
if (Object.values(baseline).some((n) => n < 0)) throw new Error("negative baseline: it could not be restored, nothing written");
writeFileSync(`${PENDING}.tmp`, JSON.stringify(baseline));
renameSync(`${PENDING}.tmp`, PENDING);
/** `one`: the change of the product; `packs`: the change of the package's parts, in packages. */
async function expectMove(label, one, packs, action) {
  const before = await stock(), result = await action();
  await sleep(3000);
  const after = await stock(), want = Object.fromEntries([[P1, one], ...parts.map((p) => [p.sku, packs * p.qty])]);
  check(label, all.every((s) => Math.abs(after[s] - before[s] - want[s]) < 1e-6), `előtte ${Object.values(before)}, utána ${Object.values(after)}, várt eltérés ${Object.values(want).map((n) => n + 0)}`);
  return result;
}
const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(new Date());
const summary = async () => must(await api("GET", `/pos/summary?from=${day}&to=${day}`), "summary").days[0];

try {
  for (const s of all) await setTo(s, 10);
  const sale = await expectMove("20.1 a pénztári eladás levonja a 3 terméket és a csomag összetevőit", -3, -1, async () => must(await api("POST", "/pos/sales", { paymentMethod: "CASH", discountPercent: 10, lines: [{ variantId: p1.v.id, quantity: 3, unitGross: price(p1) }, { variantId: pkg.v.id, quantity: 1, unitGross: price(pkg) }, { description: TYPED, vatRatePercent: 27, quantity: 2, unitGross: 1000 }] }), "sale").detail);
  const returns = async () => must(await api("GET", `/pos/sales/${sale.id}/returns`), "returns");
  const fromSale = async () => must(await api("GET", `/billing/documents/pos-sale/${sale.id}`), "pos-sale");
  const lineOf = (sku) => sale.lines.find((l) => l.sku === sku), L1 = lineOf(P1), LP = lineOf(PKG), LT = sale.lines.find((l) => l.productName === TYPED);
  if (!L1 || !LP || !LT) throw new Error(`the sale's lines are not as sent: ${JSON.stringify(sale.lines.map((l) => [l.sku, l.productName]))}`);
  const state0 = await returns(), paid = Object.fromEntries(state0.lines.map((l) => [l.lineId, Number(l.paidGross)]));
  const total = Number(sale.totalGross);
  check("20.2 a sorokra jutó fizetett összeg kiadja az eladás végösszegét (10% kedvezménnyel)", !state0.refusal && !state0.wholeOnly && Object.values(paid).reduce((a, n) => a + n, 0) === total, `${Object.values(paid)} = ${total}`);

  const openSale = async () => {
    await page.goto(`${WEB}/pos/${sale.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Visszavétel", exact: true }).waitFor({ timeout: 30000 });
  };
  const form = page.getByRole("form", { name: "Visszavétel" }), submit = form.getByRole("button", { name: "Visszavétel", exact: true });
  const qty = (line, n) => form.getByLabel(`Visszavett darab: ${line.productName}`, { exact: true }).fill(String(n));
  const confirm = async () => { await submit.click(); await page.getByRole("dialog").getByRole("button", { name: "Visszavétel rögzítése" }).click(); };
  const recorded = () => page.getByText(/A visszavétel rögzítve/).first().waitFor({ timeout: 60000 });

  // A) one of three back to the stock, the package damaged; the money goes back by card though the sale was cash
  const day0 = await summary();
  await openSale();
  await qty(L1, 1); await qty(LP, 1);
  await form.getByLabel(`Hová kerül: ${LP.productName}`, { exact: true }).selectOption("no");
  await form.getByLabel("Hogyan kapja vissza a pénzt").selectOption("CARD");
  const lockedWithoutNote = !(await submit.isEnabled());
  await form.getByLabel(/^Megjegyzés/).fill("Kapu20: sérült csomag");
  check("20.3 sérült tétel megjegyzés nélkül nem rögzíthető, megjegyzéssel igen", lockedWithoutNote && (await submit.isEnabled()));
  const due = Math.round(paid[L1.id] / 3) + paid[LP.id];
  const shown = digits(((await textOf(form)).match(/Visszajár: ([\d\s]+)/) ?? [])[1] ?? "");
  await shot(page, "20-visszavetel-urlap");
  await expectMove("20.4 a visszavétel az 1 terméket visszateszi a készletre, a sérült csomagot nem", 1, 0, async () => { await confirm(); await recorded(); });
  await shot(page, "20-visszavetel-rogzitve");
  const r1 = (await returns()).returns;
  check("20.5 a visszajáró pénz a fizetett ár arányos része, a lapon és a rögzített visszavételen", r1.length === 1 && Number(r1[0].totalGross) === due && shown === due && r1[0].refundMethod === "CARD", `várt ${due}, a lapon ${shown}, rögzítve ${r1[0]?.totalGross} ${r1[0]?.refundMethod}`);
  const day1 = await summary(), backOf = (d) => Number(d.returned.byMethod.CARD?.totalGross ?? 0);
  const saleNow = must(await api("GET", `/pos/sales/${sale.id}`), "sale read");
  check("20.6 az eladás és a nap eladásai nem változtak, a visszaadott pénz külön, kártyán áll", Number(saleNow.totalGross) === total && day1.total.totalGross === day0.total.totalGross && Math.abs(backOf(day1) - backOf(day0) - due) < 0.01, `nap eladás ${day0.total.totalGross} -> ${day1.total.totalGross}; kártyán vissza ${backOf(day0)} -> ${backOf(day1)}`);

  // B) the invoice from the sale: what was kept, at what it cost
  const invoiceId = await expectMove("20.7 a visszavétel utáni számla kiállítása nem mozgat készletet", 0, 0, async () => {
    await openSale();
    await page.getByRole("button", { name: "Számla készítése" }).click();
    await page.waitForURL((u) => u.pathname === "/penzugy/szamlazas/uj" && u.searchParams.get("eladas") === sale.id);
    await page.getByLabel(/tétel megnevezése$/).nth(1).waitFor();
    await page.getByLabel("Papír alapú").check();
    await page.getByPlaceholder(/Partner neve/).fill(VEVO);
    await page.getByText(VEVO, { exact: false }).nth(1).click();
    await shot(page, "20-szamla-a-megtartottrol");
    await page.getByRole("button", { name: /kiállítása$|^Kiállítás és kiküldés$/ }).first().click();
    const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first(), ok = dialog.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ }).first(), tick = dialog.getByLabel(/másik munkáról/).first();
    await ok.waitFor();
    for (let i = 0; i < 30 && !(await ok.isEnabled()); i++) { if ((await tick.isVisible().catch(() => false)) && !(await tick.isChecked())) await tick.check(); else await sleep(1000); }
    const call = page.waitForResponse((r) => r.request().method() === "POST" && /\/billing\/documents\/[^/]+\/issue$/.test(new URL(r.url()).pathname), { timeout: 60000 });
    await ok.click();
    return decodeURIComponent(new URL((await call).url()).pathname.split("/").slice(-2)[0]);
  });
  const doc = must(await api("GET", `/billing/documents/${invoiceId}`), "read");
  const held = doc.lines.map((l) => `${l.productId === p1.d.id ? P1 : l.productId === pkg.d.id ? PKG : l.description} × ${Number(l.quantity)}`);
  check("20.8 a számlán csak a vevőnél maradt áru van, a visszaadott pénz nélkül (#3666)", doc.status === "ISSUED" && held.length === 2 && held.includes(`${P1} × 2`) && held.includes(`${TYPED} × 2`) && Math.abs(Number(doc.totals?.grossAmount) - (total - due)) <= 2, `${doc.documentNumber}, ${doc.status}; ${held.join("; ")}; bruttó ${doc.totals?.grossAmount}, várt ${total - due}`);
  check("20.9 a visszavétel UTÁN kiállított számla nem kér sztornót", (await fromSale()).invoice?.holdsReturned === false);

  // C) one more piece back, the answer lost on the way: the server records it, the page does not know
  const url = (u) => u.pathname.endsWith(`/pos/sales/${sale.id}/returns`);
  let dropped = 0;
  await expectMove("20.10 elveszett válasz után az újrapróbálás egyszer rögzít: a készlet eggyel nő", 1, 0, async () => {
    await openSale();
    await qty(L1, 1);
    await page.route(url, async (route) => {
      if (route.request().method() !== "POST" || dropped) return route.continue();
      dropped = (await route.fetch()).status();
      return route.abort("connectionreset");
    });
    await confirm();
    const unsure = await page.getByText("Nem tudni, hogy rögzült-e").first().waitFor({ timeout: 60000 }).then(() => true, () => false);
    const retry = page.getByRole("button", { name: "Újrapróbálás" });
    check("20.11 a lap kimondja, hogy nem tudni, rögzült-e, és csak ugyanaz a kérés küldhető újra (#3671)", dropped > 0 && dropped < 300 && unsure && (await retry.isVisible()) && !(await form.isVisible()), `a szerver válasza, ami elveszett: ${dropped}`);
    await shot(page, "20-elveszett-valasz");
    await retry.click();
    await recorded();
    await page.unroute(url);
  });
  check("20.12 a visszavétel egyszer áll az eladáson", (await returns()).returns.length === 2, `${(await returns()).returns.length} visszavétel`);
  await openSale();
  const warned = await page.getByText(/A számlán még rajta van, amit azóta visszavettek/).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
  check("20.13 a számla UTÁNI visszavételnél az eladás lapja sztornót kér (#3671)", warned && (await fromSale()).invoice?.holdsReturned === true);
  await shot(page, "20-szamla-figyelmeztetes");
  const tooMany = await expectMove("20.14 több darab, mint ami a vevőnél van: semmi nem mozdul", 0, 0, () => api("POST", `/pos/sales/${sale.id}/returns`, { key: `kapu20-${stamp}`, refundMethod: "CASH", lines: [{ lineId: L1.id, quantity: 2, restock: true }] }));
  check("20.15 a szerver megmondja, mennyi vehető még vissza: 409", tooMany.status === 409 && /legfeljebb 1 /.test(tooMany.body?.message ?? ""), `HTTP ${tooMany.status}: ${tooMany.body?.message}`);

  // D) the invoice is cancelled, the sale offers what is left; then everything comes back
  await expectMove("20.16 a számla sztornója nem mozgat készletet", 0, 0, async () => must(await api("POST", `/billing/documents/${invoiceId}/storno`, { reason: "Kapu20 sztorno" }), "storno"));
  const left = await fromSale();
  check("20.17 sztornó után az eladásból új számla készíthető, a megmaradt darabokkal", !left.refusal && !left.invoice && left.lines.length === 2 && Number(left.lines.find((l) => l.sku === P1)?.quantity) === 1, left.refusal ?? left.lines.map((l) => `${l.sku} × ${l.quantity}`).join("; "));
  await expectMove("20.18 „Minden tétel”: a maradék is visszajön", 1, 0, async () => { await openSale(); await form.getByRole("button", { name: "Minden tétel" }).click(); await confirm(); await recorded(); });
  const end = await returns(), none = await fromSale();
  check("20.19 a visszavételek összege az eladás végösszege, és nincs mit számlázni", end.returns.reduce((n, r) => n + Number(r.totalGross), 0) === total && /minden tételét visszavették/.test(none.refusal ?? ""), `${end.returns.map((r) => r.totalGross).join(" + ")}, eladás ${total}; ${none.refusal}`);
  await openSale();
  await shot(page, "20-minden-visszaveve");
} finally {
  for (const s of all) await setTo(s, baseline[s]).catch((e) => check(`visszaállítás ${s}`, false, e.message));
  const end = await stock();
  if (check("20.20 a készlet visszaállt az eredetire", all.every((s) => end[s] === baseline[s]), JSON.stringify(end))) rmSync(PENDING);
}
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const stamp = newStamp(), OUT = runDir(`${stamp}-20`);
  const { shot, check, finish } = run(OUT);
  await apiLogin();
  console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
  const { b, page } = await browser();
  try {
    await lepes20({ page, check, shot, stamp, OUT });
  } catch (e) {
    check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
    await shot(page, "hiba").catch(() => undefined);
  }
  await b.close();
  process.exit(finish());
}
