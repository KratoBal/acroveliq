#!/usr/bin/env node
// SZÁMLÁZÁSI FELÜLET-KAPU (barracuda, acrobot 75141, 2026-12-16): a TESZT OS-en a felületen kattintva, ahogy Luca és Balázs.
// Minden lépés ÁLLÍTÁSSAL (szám, felirat, gomb), és képpel. Kimenet: ZOLD/PIROS (exit 0/1) és egy kép-mappa.
// Használat: node kapu.mjs [lepesek, pl. 1,2,3,4] ; alapból minden kész lépés.
// A kiállítás a teszt OS-en a Számlázz.hu TESZT-fiókjára megy (acrobot 75141 engedélye); papír alapú, hogy levél ne menjen ki.
// Egyszerre egy kapu fut: ha a zár foglalt, 75-ös kóddal kilép, és semmihez nem nyúl.
import { browser, run, runDir, newStamp, seedOf, holdLock, api, apiLogin, WEB } from "./kozos.mjs";
import { FULL, endPage, isFull, startPage, writeEnd, writePage } from "./kapu-lap.mjs";
import { zarKorabbiakat } from "./kapu-rendeles-zar.mjs";
import { takaritFutasok } from "./futasok-takarit.mjs";

await holdLock();
const VEVO = { id: "cmuwjklzn0004ry07ewrfc8qt", nev: "Teszt Elek" };
const stamp = newStamp(), seed = seedOf(stamp);
const OUT = runDir(stamp);
const want = (process.argv[2] ?? FULL.join(",")).split(",").map(Number);
const { shot, check, finish, results } = run(OUT);
// utolso-kapu.json: only a full run writes it, and first of all it takes the old result off (kapu-lap.mjs)
const startedAt = new Date().toISOString(), full = isFull(want);
if (full) writePage(startPage(startedAt, OUT));
// a number from a field or a printed amount: "7 620 Ft", "166,67", "166.6667", "-1 121 819 Ft"
const ft = (s) => Number(String(s ?? "").replace(/[^\d,.-]/g, "").replace(",", "."));

await apiLogin();
const health = await api("GET", "/health");
console.log(`teszt OS commit ${health.body?.application?.commit ?? "?"}`);
// Housekeeping before a full run: the gate's own earlier orders closed, the old pictures deleted. It says nothing about billing, so what
// fails here is a line of its own and never makes the gate red.
if (full) {
  try {
    const z = await zarKorabbiakat({ mode: "all" });
    console.log(`TAKARÍTÁS: korábbi saját rendelés lezárva: ${z.closed.length}, nem sikerült: ${z.failed.length}${z.failed.length ? " (" + z.failed.join("; ").slice(0, 500) + ")" : ""}${z.truncated ? "; a rendelés-lista csonka volt, régebbi nyitott kapu-rendelés maradhatott" : ""}`);
  } catch (e) { console.log(`TAKARÍTÁS: a korábbi rendelések lezárása elmaradt: ${e.message}`); }
  try {
    console.log(`TAKARÍTÁS: 14 napnál régebbi képmappa törölve: ${takaritFutasok()}`);
  } catch (e) { console.log(`TAKARÍTÁS: a régi képek törlése elmaradt: ${e.message}`); }
}
const { b, page } = await browser();

async function newInvoice() {
  await page.goto(`${WEB}/penzugy/szamlazas/uj`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1, name: "Új számla" }).waitFor();
}
async function pickCustomer() {
  const box = page.getByPlaceholder(/Partner neve/);
  await box.fill(VEVO.nev);
  const option = page.getByText(VEVO.nev, { exact: false }).nth(1);
  await option.waitFor({ timeout: 15000 });
  await option.click();
}
async function customLine(description, qty, unitNet) {
  await page.getByRole("button", { name: "Egyedi tétel" }).click();
  const rows = page.getByLabel(/tétel megnevezése$/);
  const idx = (await rows.count()) - 1;
  await rows.nth(idx).fill(description);
  await page.getByLabel(`${description} mennyisége`).fill(qty);
  if (unitNet !== null) await page.getByLabel(`${description} nettó egységára`).fill(unitNet);
}
// The summary card ("… összesen"): the value printed right after a label line, read from the card's own text.
async function summaryValue(label) {
  return page.evaluate((label) => {
    const h = [...document.querySelectorAll("h2")].find((e) => /összesen$|^Összesítés$/.test(e.textContent.trim()));
    let card = h; for (let i = 0; i < 6 && card && !/Bruttó|Fizetendő/.test(card.innerText.replace(h.textContent, "")); i++) card = card.parentElement;
    const lines = (card?.innerText ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    const i = lines.indexOf(label);
    return i >= 0 ? lines[i + 1] ?? "" : "";
  }, label);
}

const dayText = (plus = 0) => { const d = new Date(Date.now() + plus * 86400000); return `${d.getFullYear()}. ${String(d.getMonth() + 1).padStart(2, "0")}. ${String(d.getDate()).padStart(2, "0")}.`; };
const todayText = () => dayText(0);
// The dates and the format a person sets on a draft that came from another document: paper (no mail goes out), today, due in 8 days.
async function prepareDraft() {
  await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
  await page.getByLabel(/tétel megnevezése$|megnevezése$/).first().waitFor({ timeout: 30000 }).catch(() => undefined);
  const paper = page.getByLabel("Papír alapú", { exact: true }).first();
  if (await paper.isVisible().catch(() => false)) { await paper.check(); await page.waitForTimeout(300); }
  for (const [label, plus] of [["Teljesítés dátuma", 0], ["Fizetési határidő", 8]]) {
    const f = page.getByRole("textbox", { name: label }).first();
    if ((await f.isVisible().catch(() => false)) && !(await f.inputValue()).trim()) { await f.click(); await f.fill(dayText(plus)); await f.press("Tab"); }
  }
  check("előkészítés: papír alapú, teljesítés és határidő kitöltve", await paper.isChecked().catch(() => true) && (await page.getByRole("textbox", { name: "Teljesítés dátuma" }).first().inputValue()).trim() !== "", "");
}

// An action button on a document page: in the header, or behind "Továbbiak".
async function findAction(name) {
  await page.getByRole("heading", { level: 2, name: "Kapcsolódó bizonylatok" }).waitFor({ timeout: 20000 }).catch(() => undefined);
  let btn = page.getByRole("button", { name });
  if (await btn.first().isVisible().catch(() => false)) return btn.first();
  const more = page.getByRole("button", { name: "Továbbiak" });
  if (await more.isVisible().catch(() => false)) { await more.click(); await page.waitForTimeout(500); }
  btn = page.getByRole("button", { name }).or(page.getByRole("link", { name }));
  return (await btn.first().isVisible().catch(() => false)) ? btn.first() : null;
}

// Issue the document open in the editor through the window, as a person does; then read it back from the API.
async function issueHere(label, { otherWork = false } = {}) {
  const button = page.getByRole("button", { name: /kiállítása$|^Kiállítás és kiküldés$/ });
  await button.first().click();
  const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog"));
  const confirmBtn = dialog.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ });
  // otherWork: the test customer has open advances from earlier runs, so a plain invoice for an unrelated step gets the soft
  // warning (#3539); the step then ticks "másik munkáról", as a person would. Steps 6 measure the warning itself.
  const tick = dialog.getByLabel(/másik munkáról/).first();
  // the confirm button turns on only after the window has loaded the server's summary: wait for it, up to 30 s
  let ready = await confirmBtn.first().waitFor({ timeout: 20000 }).then(() => true, () => false);
  for (let i = 0; ready && i < 30 && !(await confirmBtn.first().isEnabled()); i++) {
    if (otherWork && (await tick.isVisible().catch(() => false)) && !(await tick.isChecked())) await tick.check();
    else await page.waitForTimeout(1000);
  }
  ready = ready && (await confirmBtn.first().isEnabled());
  await shot(page, `${label.replace(/\s+/g, "-")}-megerosites`);
  if (!ready) {
    const text = (await dialog.first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
    // "someone else saved it meanwhile": the window tells a person to reload; the gate records it and does what the person would
    if (/időközben más is mentette/.test(text) && !issueHere.retried) {
      check(`${label}: a kiállító ablak NEM áll meg „időközben más is mentette” hibával (előnézet után)`, false, text.slice(0, 160));
      issueHere.retried = true;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
      const again = await issueHere(`${label}-ujratoltve`);
      issueHere.retried = false;
      return again;
    }
    return { status: "REFUSED", refusal: text || "nincs megerősítő gomb" };
  }
  // the document id from the issue call the page itself makes (the page may navigate several times after it)
  const issueCall = page.waitForResponse((r) => r.request().method() === "POST" && /\/billing\/documents\/[^/]+\/issue$/.test(new URL(r.url()).pathname), { timeout: 120000 }).catch(() => null);
  await confirmBtn.first().click();
  const resp = await issueCall;
  let id = resp ? decodeURIComponent(new URL(resp.url()).pathname.split("/").slice(-2)[0]) : null;
  if (process.env.KAPU_DEBUG) console.log(`  [debug] issue call ${resp ? resp.status() + " " + resp.url() : "NINCS"}; oldal ${page.url()}`);
  await page.waitForTimeout(1500);
  let doc = null;
  for (let i = 0; id && i < 30; i++) {
    doc = (await api("GET", `/billing/documents/${id}`)).body;
    if (doc?.status && doc.status !== "ISSUING") break;
    await page.waitForTimeout(2000);
  }
  const refusal = doc?.status === "ISSUED" ? null : (await page.locator("[role=alert]").first().innerText().catch(() => "")).slice(0, 300);
  const number = doc?.documentNumber ?? doc?.szamlazz?.documentNumber ?? null;
  return { id, status: doc?.status ?? "?", number, gross: doc?.totals?.grossAmount, mode: /^TESZT-/.test(number ?? "") ? "álszámlázó" : "Számlázz.hu teszt-fiók", refusal };
}

// The final draft open in the editor: add the extra item, save, check the deduction line, the payable and the preview. Returns its id.
async function finalDraft(adv, step) {
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/").slice(-2)[0]);
  await prepareDraft();
  await customLine("Kapu többlet", "1", "50000");
  await page.getByRole("button", { name: "Vázlat mentése" }).click();
  await page.waitForTimeout(2500);
  await page.reload({ waitUntil: "domcontentloaded" });
  const row = page.getByTestId("billing-advance-deduction-line").first();
  const seen = await row.waitFor({ timeout: 20000 }).then(() => true, () => false);
  const rowText = seen ? (await row.innerText()).replace(/\s+/g, " ") : "";
  check(`${step}.5 a végszámla-vázlatban a levonó sor: az előleg száma és -127 000`, seen && rowText.includes(adv.number) && /-\s?127\s?000/.test(rowText), rowText.slice(0, 160));
  const payable = await summaryValue("Fizetendő");
  const items = await summaryValue("Tételek bruttó");
  check(`${step}.6 az összesítő: tételek bruttó 190 500, fizetendő 63 500`, ft(items) === 190500 && ft(payable) === 63500, `tételek ${items}, fizetendő ${payable}`);
  await shot(page, `${step}-vegszamla-vazlat`);
  if (process.env.KAPU_ELONEZET_NELKUL) return id;
  const popup = page.context().waitForEvent("page", { timeout: 30000 }).catch(() => null);
  await page.getByRole("button", { name: "Előnézet", exact: true }).click();
  // in step 3 the issue follows the preview AT ONCE, as a quick hand does (#3541: the two saves raced, the second got a 409)
  if (step === "3") { finalDraft.pendingPreview = popup; return id; }
  const tab = await popup;
  const err = await page.locator("[role=alert]").first().innerText({ timeout: 2000 }).catch(() => "");
  check(`${step}.7 az előnézet megnyílik, hiba nélkül`, !!tab && !/hiba|nem sikerült/i.test(err), tab ? tab.url().slice(0, 80) : `nincs új lap; ${err.slice(0, 160)}`);
  if (tab) await tab.close();
  return id;
}

/** The advance a step leaves open is cancelled at its end: the issue window names only the customer's newest five open advances, so leftovers
 *  of several runs on one day pushed the step's own one out (6.2). */
async function stornoAdvance(label, id) {
  const r = id ? await api("POST", `/billing/documents/${id}/storno`, { reason: "Kapu takaritas" }) : { status: 0 };
  let c = null;
  for (let i = 0; id && r.status < 300 && i < 15; i++) {
    c = (await api("GET", `/billing/documents/${id}`)).body?.cancellation;
    if (c?.state === "ISSUED") break;
    await page.waitForTimeout(2000);
  }
  check(label, c?.state === "ISSUED", `HTTP ${r.status}, sztornó ${c?.stornoNumber ?? c?.state ?? "nincs"}${r.status >= 300 ? ": " + String(r.body?.message ?? "").slice(0, 160) : ""}`);
}

// Setup for (6) through the API (not the UI under test): an issued proforma and its issued advance, no final invoice.
async function openAdvanceViaApi(ref, customerId = VEVO.id) {
  const today = new Date().toISOString().slice(0, 10);
  const due = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
  const line = { productId: null, description: `Kapu6 előleg ${ref}`, quantity: "1", unit: "db", unitNet: "100000", vatRatePercent: "27", discountPercent: null, comment: null };
  const base = { invoiceFormat: "PAPER", fulfillmentDate: today, dueDate: due, paymentMethod: "Átutalás", currency: "HUF", language: "hu", note: null, sourceType: "MANUAL", sourceId: null, customerId, reference: ref };
  const issueApi = async (id) => {
    const d = (await api("GET", `/billing/documents/${id}`)).body;
    const s = (await api("GET", `/billing/documents/${id}/issue-summary`)).body;
    return (await api("POST", `/billing/documents/${id}/issue`, { expectedUpdatedAt: d.updatedAt, issueDate: s.issueDate, fulfillmentDate: s.fulfillmentDate, dueDate: s.dueDate, fingerprint: s.fingerprint })).body;
  };
  const { randomUUID } = await import("node:crypto");
  const pf = (await api("POST", "/billing/documents", { ...base, id: randomUUID(), documentType: "PROFORMA", invoiceFormat: null, lines: [line] })).body;
  if (!pf?.id) return null;
  await issueApi(pf.id);
  const adv0 = (await api("POST", `/billing/documents/${pf.id}/advance`)).body;
  if (!adv0?.id) return null;
  const adv = (await api("PUT", `/billing/documents/${adv0.id}`, { ...base, expectedUpdatedAt: adv0.updatedAt, documentType: "ADVANCE_INVOICE", reference: adv0.reference, sourceType: adv0.sourceType ?? "MANUAL", sourceId: adv0.sourceId ?? null, lines: adv0.lines.map((l) => ({ productId: null, description: l.description, quantity: l.quantity, unit: l.unit, unitNet: l.unitNet, vatRatePercent: l.vatRatePercent, discountPercent: null, comment: l.comment ?? null })) })).body;
  const issued = await issueApi(adv.id);
  const number = issued?.documentNumber ?? issued?.szamlazz?.documentNumber ?? null;
  return number ? { id: adv.id, number } : null;
}

try {
  // (1) ÚJ SZÁMLA, EGYEDI TÉTEL, 6 DB: az egységár a nettó mezőn, majd a bruttó mezőn (Balázs 2026-12-16 hibája)
  if (want.includes(1)) {
    await newInvoice();
    await page.getByLabel("Papír alapú").check();
    await pickCustomer();
    await customLine("Kapu tétel A", "6", "1000");
    await page.waitForTimeout(500);
    const lineText = (await page.locator("tbody tr").first().innerText().catch(() => "")).replace(/\s+/g, " ");
    check("1.1 nettó egységár 1000, 6 db: a sor összege 7 620 Ft látszik a sorban", /7\s?620/.test(lineText), lineText.slice(0, 160));
    const total = await summaryValue("Bruttó");
    check("1.2 az összesítő bruttója 7 620 Ft", ft(total) === 7620, `összesítő: ${total}`);
    await shot(page, "1-netto-egysegar");
    // the gross field, as Balázs used it: a person types the UNIT gross (1270 for one piece). Wanted (#3540): the unit net 1000,
    // the line 6 x 1270 = 7620, and the column says "Bruttó egységár". Before #3540 the field was the line total: red there.
    const grossInput = page.getByLabel(/Kapu tétel A bruttó/).first();
    await grossInput.fill("1270");
    await page.waitForTimeout(500);
    const net = await page.getByLabel("Kapu tétel A nettó egységára").inputValue();
    const total2 = await summaryValue("Bruttó");
    check("1.3 a bruttó mezőbe írt 1270 EGY DARAB ára: a nettó egységár 1000, a sor és az összesítő 7 620 Ft", Math.abs(ft(net) - 1000) < 0.01 && ft(total2) === 7620, `nettó egységár: ${net}; összesítő: ${total2}`);
    const header = await page.locator("thead").first().innerText().catch(() => "");
    check("1.4 a bruttó oszlop fejléce egységárat mond (Bruttó egységár), és a sor összese külön látszik", /bruttó egységár/i.test(header) && (await page.getByText(/Sor összesen/).first().isVisible().catch(() => false)), `fejléc: "${header.replace(/\s+/g, " ").slice(0, 120)}"`);
    await shot(page, "1-brutto-mezo");
  }

  // (2) TÍPUSVÁLTÁS: számla -> díjbekérő -> szállítólevél -> díjbekérő, mentés (#3530)
  if (want.includes(2)) {
    await newInvoice();
    await pickCustomer();
    await customLine("Kapu tétel B", "2", "500");
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 120)));
    for (const [radio, heading] of [["Díjbekérő", "Új díjbekérő"], ["Szállítólevél", "Új szállítólevél"], ["Díjbekérő", "Új díjbekérő"]]) {
      await page.getByLabel(radio, { exact: true }).check();
      const ok = await page.getByRole("heading", { level: 1, name: heading }).waitFor({ timeout: 8000 }).then(() => true, () => false);
      check(`2. váltás: ${radio}, a cím "${heading}"`, ok && errors.length === 0, errors.join(" | "));
    }
    await shot(page, "2-dijbekero-valtas-utan");
    await page.getByRole("button", { name: "Vázlat mentése" }).click();
    const saved = await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 20000 }).then(() => true, () => false);
    const id = saved ? decodeURIComponent(new URL(page.url()).pathname.split("/").slice(-2)[0]) : null;
    const d = id ? await api("GET", `/billing/documents/${id}`) : null;
    check("2.4 a mentett vázlat díjbekérő, a tétel megvan", d?.body?.documentType === "PROFORMA" && d?.body?.lines?.length === 1, `id ${id}, típus ${d?.body?.documentType}, sorok ${d?.body?.lines?.length}`);
    await page.reload({ waitUntil: "domcontentloaded" });
    const okReload = await page.getByLabel("Kapu tétel B mennyisége").waitFor({ timeout: 15000 }).then(() => true, () => false);
    check("2.5 újratöltés után a lap áll, a tétel szerkeszthető", okReload && errors.length === 0, errors.join(" | "));
    await shot(page, "2-mentve-ujratoltve");
  }
  // (3) LÁNC: díjbekérő kiállítása -> előlegszámla belőle -> végszámla az előlegből: levonó sor, fizetendő, előnézet, kiállítás
  // (4) a végszámla sztornója a részleteken -> az előleg lapján újra "Végszámla készítése" -> új vázlat -> kiállítás
  if (want.includes(3) || want.includes(4)) {
    const ref = `KAPU-${seed}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    // 3.1 proforma, 1 x 100 000 Ft net at 27%
    await newInvoice();
    await page.getByLabel("Díjbekérő", { exact: true }).check();
    await pickCustomer();
    await page.getByLabel("Hivatkozási szám").fill(ref);
    await customLine("Kapu előleg-alap", "1", "100000");
    await shot(page, "3-dijbekero-vazlat");
    const pf = await issueHere("díjbekérő");
    check("3.1 a díjbekérő kiállítva", pf.status === "ISSUED", `${pf.number} (${pf.mode}), bruttó ${pf.gross}${pf.refusal ? "; " + pf.refusal : ""}`);
    // 3.2 advance from the proforma, on its page
    await page.goto(`${WEB}/penzugy/szamlazas/${pf.id}`, { waitUntil: "domcontentloaded" });
    const makeAdvance = await findAction(/Előlegszámla készítése/);
    check("3.2 a díjbekérő lapján látszik az Előlegszámla készítése", !!makeAdvance);
    await shot(page, "3-dijbekero-lap");
    await makeAdvance.click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    await prepareDraft();
    await shot(page, "3-eloleg-vazlat");
    const adv = await issueHere("előleg");
    check("3.3 az előlegszámla kiállítva, bruttó 127 000", adv.status === "ISSUED" && ft(adv.gross) === 127000, `${adv.number}, bruttó ${adv.gross}`);
    // 3.4 the final invoice from the advance
    await page.goto(`${WEB}/penzugy/szamlazas/${adv.id}`, { waitUntil: "domcontentloaded" });
    const makeFinal = await findAction(/Végszámla készítése/);
    check("3.4 az előleg lapján látszik a Végszámla készítése", !!makeFinal);
    await shot(page, "3-eloleg-lap");
    await makeFinal.click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    const fin = await finalDraft(adv, "3");
    // 3.8 issue, right after the preview click (no wait between them)
    const finIssued = await issueHere("végszámla");
    if (finalDraft.pendingPreview) {
      const tab = await finalDraft.pendingPreview;
      check("3.7 az előnézet megnyílt (a kiállítással egy időben)", !!tab, tab ? tab.url().slice(0, 80) : "nincs új lap");
      if (tab) await tab.close();
      finalDraft.pendingPreview = null;
    }
    check("3.8 a végszámla kiállítva, a tárolt bruttó a fizetendő (63 500)", finIssued.status === "ISSUED" && ft(finIssued.gross) === 63500, `${finIssued.number}, bruttó ${finIssued.gross}${finIssued.refusal ? "; ELUTASÍTVA: " + finIssued.refusal : ""}`);
    const fd = (await api("GET", `/billing/documents/${fin}`)).body;
    const dl = fd?.advanceDeduction?.lines ?? [];
    check("3.9 a kiállított végszámla levonó sora az előleg számával, -127 000", dl.length === 1 && ft(dl[0].grossAmount) === -127000 && (dl[0].description ?? "").includes(adv.number), JSON.stringify(dl).slice(0, 200));
    await page.goto(`${WEB}/penzugy/szamlazas/${fin}`, { waitUntil: "domcontentloaded" });
    const rowSeen = await page.getByTestId("billing-advance-deduction-line").first().waitFor({ timeout: 20000 }).then(() => true, () => false);
    check("3.10 a részleteken a levonó sor és a Fizetendő 63 500 Ft", rowSeen && ft(await summaryValue("Fizetendő")) === 63500, `fizetendő: ${await summaryValue("Fizetendő")}`);
    await shot(page, "3-vegszamla-kiallitva");

    if (want.includes(4)) {
      // 4.1 storno on the details page
      let storno = page.getByRole("button", { name: "Sztornó", exact: true });
      if (!(await storno.isVisible().catch(() => false))) { await page.getByRole("button", { name: "Továbbiak" }).click(); storno = page.getByRole("button", { name: "Sztornó", exact: true }); }
      await storno.click();
      await page.getByRole("button", { name: "Sztornózom" }).waitFor({ timeout: 10000 });
      await shot(page, "4-sztorno-ablak");
      await page.getByRole("button", { name: "Sztornózom" }).click();
      const stornoed = await page.getByText(/Sztornózva/).first().waitFor({ timeout: 90000 }).then(() => true, () => false);
      check("4.1 a végszámla sztornózva a részleteken", stornoed);
      await shot(page, "4-sztornozva");
      // 4.2 the advance page offers the final invoice again
      await page.goto(`${WEB}/penzugy/szamlazas/${adv.id}`, { waitUntil: "domcontentloaded" });
      const again = await findAction(/Végszámla készítése/);
      check("4.2 sztornó után az előleg lapján újra látszik a Végszámla készítése (Luca hibája)", !!again);
      await shot(page, "4-eloleg-lap-sztorno-utan");
      if (again) {
        await again.click();
        await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
        const fin2 = await finalDraft(adv, "4");
        check("4.3 az új vázlat másik bizonylat, nem a sztornózott", fin2 !== fin, `${fin2}`);
        const fin2Issued = await issueHere("új végszámla");
        check("4.4 az új végszámla kiállítva, bruttó 63 500", fin2Issued.status === "ISSUED" && ft(fin2Issued.gross) === 63500, `${fin2Issued.number}, bruttó ${fin2Issued.gross}${fin2Issued.refusal ? "; ELUTASÍTVA: " + fin2Issued.refusal : ""}`);
        await page.goto(`${WEB}/penzugy/szamlazas/${fin2}`, { waitUntil: "domcontentloaded" });
        await page.getByTestId("billing-advance-deduction-line").first().waitFor({ timeout: 20000 }).catch(() => undefined);
        await shot(page, "4-uj-vegszamla-kiallitva");
      }
    }
  }
  // (5) AJÁNLAT: az Új cég és az Új magánszemély űrlapja, ajánlat létrehozása. (A projekt és a mérföldkő-díjbekérő a következő változatban.)
  if (want.includes(5)) {
    await page.goto(`${WEB}/ajanlatok/uj`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { level: 1, name: "Új árajánlat" }).waitFor();
    await page.getByRole("button", { name: "Új cég" }).click();
    const companyForm = await page.getByRole("button", { name: "Kitöltés a NAV-ból" }).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    check("5.1 az ajánlaton az Új cég a NAV-kitöltős vevő-űrlapot nyitja (#3535)", companyForm);
    await shot(page, "5-uj-ceg-urlap");
    const cancel = page.getByRole("button", { name: "Mégse" }).first();
    if (await cancel.isVisible().catch(() => false)) await cancel.click();
    await page.getByRole("button", { name: "Új magánszemély" }).click();
    const personForm = await page.getByRole("textbox", { name: /Név|Vezetéknév/ }).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    check("5.2 az Új magánszemély űrlapja megnyílik", personForm);
    await shot(page, "5-uj-maganszemely-urlap");
    await page.goto(`${WEB}/ajanlatok/uj`, { waitUntil: "domcontentloaded" });
    await page.getByPlaceholder(/Partner|partner/).first().fill(VEVO.nev);
    await page.getByText(VEVO.nev, { exact: false }).nth(1).click();
    await page.getByLabel("Ajánlat címe").fill(`Kapu ajánlat ${stamp}`);
    await page.getByRole("button", { name: "Ajánlat létrehozása" }).click();
    const opened = await page.waitForURL((u) => /\/ajanlatok\/[^/]+/.test(u.pathname) && !/\/uj$/.test(u.pathname), { timeout: 30000 }).then(() => true, () => false);
    check("5.3 az ajánlat létrejön a vevővel, és megnyílik", opened, page.url().replace(WEB, ""));
    await shot(page, "5-ajanlat-letrehozva");
    // 5.4 the quote's chain on the UI (acrobot 75829): a chapter with one item (100 000 net, 27%), milestones 60/40, publish,
    // record the acceptance, start the project; the first milestone's proforma draft is ready, 60% of the gross (76 200).
    const quoteId = new URL(page.url()).pathname.split("/")[2];
    await page.getByRole("button", { name: "Fejezet hozzáadása" }).first().click();
    await page.getByRole("button", { name: "+ Tétel hozzáadása" }).first().click();
    await page.getByLabel("Megnevezés").first().fill("Kapu ajánlati tétel");
    await page.getByLabel("Mennyiség").first().fill("1");
    await page.getByLabel("Nettó egységár").first().fill("100000");
    await page.getByRole("button", { name: "Tétel mentése" }).click();
    await page.getByRole("button", { name: "+ Mérföldkő" }).click();
    await page.getByLabel("1. mérföldkő neve").fill("Előleg");
    await page.getByLabel("1. mérföldkő százaléka").fill("60");
    await page.getByRole("button", { name: "+ Mérföldkő" }).click();
    await page.getByLabel("2. mérföldkő neve").fill("Átadás");
    await page.getByLabel("2. mérföldkő százaléka").fill("40");
    await page.getByRole("button", { name: "Ütemezés mentése" }).click();
    await page.waitForTimeout(1500);
    await shot(page, "5-ajanlat-tetel-utemezes");
    await page.goto(`${WEB}/ajanlatok/${quoteId}`, { waitUntil: "domcontentloaded" });
    // the header button opens a confirmation with its own "Publikálás" button (the second one on the page)
    await page.getByRole("button", { name: "Publikálás" }).first().click();
    await page.waitForTimeout(1000);
    const publishButtons = page.getByRole("button", { name: "Publikálás" });
    if ((await publishButtons.count()) > 1) await publishButtons.last().click();
    await page.getByRole("button", { name: "Elfogadás rögzítése" }).waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "Elfogadás rögzítése" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /Rögzítem/ }).click();
    await page.getByRole("button", { name: "Projekt indítása" }).first().waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "Projekt indítása" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Projekt indítása" }).last().click();
    const draftLink = page.getByRole("link", { name: /Díjbekérő \(vázlat\)/ }).first();
    const started = await draftLink.waitFor({ timeout: 30000 }).then(() => true, () => false);
    const projectText = (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
    check("5.4 elfogadás és projektindítás után a projekt áll, és az 1. mérföldkő (Előleg 60%) díjbekérő-vázlata elkészült", started && /PRJ-\d+/.test(projectText) && /Előleg \(60\s?%\)/.test(projectText), (projectText.match(/PRJ-\d+[^·]*/) ?? ["nincs projekt"])[0].slice(0, 80));
    check("5.5 a 2. mérföldkőnél (Átadás 40%) a díjbekérő még csak előkészíthető", await page.getByRole("button", { name: "Díjbekérő előkészítése" }).first().isVisible().catch(() => false));
    await shot(page, "5-projekt-elinditva");
    if (started) {
      await draftLink.click();
      await page.waitForURL((u) => /\/penzugy\/szamlazas\//.test(u.pathname), { timeout: 30000 });
      // the link opens the proforma's DETAILS page (a draft): the totals card, the reference and the one 60% line are read from it
      await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
      const gross = await summaryValue("Bruttó");
      const pageText = (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
      const quoteNumber = (projectText.match(/AJ-\d{4}-\d+/) ?? [""])[0];
      const refOk = !!quoteNumber && new RegExp(`Hivatkozás ${quoteNumber}`).test(pageText);
      const lineOk = !!quoteNumber && new RegExp(`Előleg \\(60\\s?%\\), ${quoteNumber}`).test(pageText);
      check("5.6 a mérföldkő-díjbekérő: bruttó 76 200 Ft (a 127 000 60%-a), egy „Előleg (60%), <ajánlatszám>” sor, a hivatkozás az ajánlat száma", ft(gross) === 76200 && refOk && lineOk, `bruttó ${gross}, ajánlat ${quoteNumber || "?"}, hivatkozás ${refOk}, sor ${lineOk}`);
      await shot(page, "5-merfoldko-dijbekero");
    }
  }

  // (6) SIMA SZÁMLA UGYANARRA A MUNKÁRA (L6, #3533) és MÁS MUNKÁRA (lágy jelzés, #3539).
  // Előkészítés az API-n (nem a vizsgált felület): egy kiállított díjbekérő és előleg, végszámla nélkül.
  if (want.includes(6)) {
    const ref6 = `KAPU6-${seed}`;
    // 6.1 same reference: refused. The draft first, so the advance is made for the customer the UI actually picked (names repeat).
    await newInvoice();
    await page.getByLabel("Papír alapú").check();
    await pickCustomer();
    await page.getByLabel("Hivatkozási szám").fill(ref6);
    await customLine("Kapu sima ugyanarra", "1", "100000");
    await page.getByRole("button", { name: "Vázlat mentése" }).click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    const draft6 = (await api("GET", `/billing/documents/${decodeURIComponent(new URL(page.url()).pathname.split("/").slice(-2)[0])}`)).body;
    const customer6 = draft6?.customer?.id ?? draft6?.customerId;
    const adv6 = await openAdvanceViaApi(ref6, customer6);
    check("6.0 előkészítés: nyitott előleg UGYANANNAK a vevőnek", !!adv6, adv6 ? `${adv6.number}, vevő ${customer6}, hivatkozás ${ref6}` : `vevő ${customer6}`);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
    const same = await issueHere("sima-ugyanarra");
    let why = "";
    if (same.status === "ISSUED" && same.id) {
      const s = (await api("GET", `/billing/documents/${same.id}`)).body;
      const a = (await api("GET", `/billing/documents/${adv6?.id}`)).body;
      why = ` | KIÁLLT: ${same.number}; számla: vevő ${s?.customer?.id ?? s?.customerId}, hivatkozás "${s?.reference}", forrás ${s?.sourceType}; előleg: vevő ${a?.customer?.id ?? a?.customerId}, hivatkozás "${a?.reference}", állapot ${a?.status}, végszámla ${JSON.stringify(a?.finalInvoice ?? null).slice(0, 60)}`;
    }
    check("6.1 ugyanarra a munkára a sima számla NEM áll ki, és az ablak megnevezi az előleget (L6)", same.status !== "ISSUED" && (same.refusal ?? "").includes(adv6?.number ?? "???"), ((same.refusal ?? same.status) + why).slice(0, 420));
    await page.keyboard.press("Escape").catch(() => undefined);
    // 6.2 another reference, the SAME customer (the refused draft, its reference changed): the soft warning with the tick
    await page.goto(`${WEB}/penzugy/szamlazas/${draft6.id}/szerkesztes`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
    await page.getByLabel("Hivatkozási szám").fill(`${ref6}-MAS`);
    await page.getByRole("button", { name: /kiállítása$|^Kiállítás és kiküldés$/ }).first().click();
    const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first();
    await dialog.waitFor({ timeout: 20000 });
    await page.waitForTimeout(3000);
    const text = (await dialog.innerText()).replace(/\s+/g, " ");
    const tick = dialog.getByLabel(/másik munkáról/);
    const hasTick = await tick.isVisible().catch(() => false);
    const confirm = dialog.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ }).first();
    const offBefore = hasTick && !(await confirm.isEnabled());
    if (hasTick) await tick.check();
    const onAfter = hasTick && (await confirm.isEnabled());
    check("6.2 más munkára az ablak megnevezi a nyitott előleget, és a Kiállítom csak a pipa után él (#3539)", text.includes(adv6?.number ?? "???") && offBefore && onAfter, `előleg a szövegben: ${text.includes(adv6?.number ?? "???")}, pipa: ${hasTick}, előtte tiltva: ${offBefore}, utána él: ${onAfter}`);
    await shot(page, "6-lagy-jelzes");
    await dialog.getByRole("button", { name: "Mégsem" }).click().catch(() => undefined);
    await stornoAdvance("6.3 a lépés nyitott előlege a végén sztornózva", adv6?.id);
  }

  // (8) KIFIZETÉS RÖGZÍTÉSE FRISSEN KIÁLLÍTOTT SZÁMLÁN (#3543, E-CRPR-2026-39): a Számlázz.hu adata még nem érkezett meg, a
  // szerver mégis a számla bruttójából méri a nyitott összeget. A bruttó fölött a „nyitott összeg” mondattal tilt (NEM a „nem
  // nyitott / az adat még nem érkezett meg” mondattal), a bruttóig rögzít, és utána a saját jelölés csökkenti a nyitottat.
  if (want.includes(8)) {
    await newInvoice();
    await page.getByLabel("Papír alapú").check();
    await pickCustomer();
    await page.getByLabel("Hivatkozási szám").fill(`KAPU8-${seed}`);
    await customLine("Kapu8 tétel", "1", "1000");
    await prepareDraft();
    const inv8 = await issueHere("számla-8", { otherWork: true });
    check("8.1 a számla kiállítva (bruttó 1 270)", inv8.status === "ISSUED" && ft(inv8.gross) === 1270, `${inv8.number} (${inv8.mode}), bruttó ${inv8.gross}`);
    await page.goto(`${WEB}/penzugy/szamlazas/${inv8.id}`, { waitUntil: "domcontentloaded" });
    const payForm = async () => {
      await page.getByRole("button", { name: "Kifizetés rögzítése" }).first().click();
      await page.getByLabel("Összeg").waitFor({ timeout: 20000 });
    };
    const submitPay = async (amount) => {
      if (!(await page.getByLabel("Összeg").isVisible().catch(() => false))) await payForm();
      await page.getByLabel("Összeg").fill(amount);
      const call = page.waitForResponse((r) => r.request().method() === "POST" && /payment/i.test(new URL(r.url()).pathname), { timeout: 60000 }).catch(() => null);
      await page.getByRole("button", { name: "Rögzítés a Számlázz.hu-ban" }).click();
      const resp = await call;
      await page.waitForTimeout(1500);
      const text = (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
      return { status: resp?.status() ?? 0, text };
    };
    await payForm();
    const defaultAmount = await page.getByLabel("Összeg").inputValue();
    check("8.2 az űrlap a kiállított bruttót kínálja (1270)", ft(defaultAmount) === 1270, `alapérték "${defaultAmount}"`);
    // the server allows 2 Ft over the open amount (rounding tolerance, outgoing-payment-marks.ts): "over" is gross + 3
    const over = await submitPay("1273");
    const overMsg = (over.text.match(/Nem rögzítettem.{0,200}/) ?? [""])[0];
    check("8.3 a bruttó + 3 Ft fölött (1273) NEM rögzít, és a nyitott összeget nevezi meg (1270), nem azt, hogy az adat még nem érkezett meg", over.status >= 400 && /nyitott összege \(1[\s  ]?270/.test(overMsg) && !/nem nyitott|még nem érkezett/.test(overMsg), `HTTP ${over.status}; ${overMsg.slice(0, 180)}`);
    await shot(page, "8-brutto-folott");
    const exact = await submitPay("1270");
    check("8.4 a frissen kiállított számlán a bruttóig (1270) rögzít, hiba nélkül", exact.status >= 200 && exact.status < 300 && !/Nem rögzítettem/.test(exact.text), `HTTP ${exact.status}`);
    await shot(page, "8-rogzitve");
    const again = await submitPay("100");
    const againMsg = (again.text.match(/Nem rögzítettem.{0,200}/) ?? [""])[0];
    check("8.5 a saját rögzítés után nincs nyitott összeg: újabb 100 Ft-ot nem rögzít (nincs dupla kifizetés)", again.status >= 400, `HTTP ${again.status}; ${againMsg.slice(0, 180)}`);
    await shot(page, "8-masodik-tiltva");
  }

  // (9) ELŐLEGSZÁMLA A BIZONYLAT SZÖVEGÉVEL (#3563, acrobot 75510): díjbekérő, előleg a felületen, és a KIÁLLÍTOTT PDF-ben a
  // „Pénzügyi teljesítést nem igényel”. A PDF szövegét a pdfjs olvassa (pdf-szoveg.mjs; kalibrálva egy #3563 előtti valódi
  // teszt-fiókos előlegen: a fejléc megvan, a mondat nincs). Álszámlázón (TESZT- szám) a PDF minta, ott a sor KÖRNYEZET-piros.
  if (want.includes(9) || want.includes(10)) {
    const { pdfHas } = await import("./pdf-szoveg.mjs");
    const ref9 = `KAPU9-${seed}`;
    await newInvoice();
    await page.getByLabel("Díjbekérő", { exact: true }).check();
    await pickCustomer();
    await page.getByLabel("Hivatkozási szám").fill(ref9);
    await customLine("Kapu9 előleg-alap", "1", "10000");
    const pf9 = await issueHere("díjbekérő-9");
    check("9.1 a díjbekérő kiállítva", pf9.status === "ISSUED", `${pf9.number} (${pf9.mode})`);
    await page.goto(`${WEB}/penzugy/szamlazas/${pf9.id}`, { waitUntil: "domcontentloaded" });
    const make9 = await findAction(/Előlegszámla készítése/);
    if (!make9) throw new Error("9: nincs Előlegszámla készítése gomb");
    await make9.click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    await prepareDraft();
    const adv9 = await issueHere("előleg-9");
    check("9.2 az előlegszámla kiállítva", adv9.status === "ISSUED", `${adv9.number} (${adv9.mode})`);
    if (adv9.mode === "álszámlázó") {
      check("9.3 KÖRNYEZET: a teszt OS a Számlázz.hu teszt-fiókján fut (álszámlázón a PDF minta, a bizonylat szövege nem mérhető)", false, `${adv9.number}`);
      // (10) the OUTGOING XML's header note: since #3585 the stub writes it, without accents, onto its TESZT PDF. This measures what
      // we send to Számlázz.hu, not what Számlázz.hu prints (that is 9.3, on the test account).
      if (want.includes(10)) {
        const pdf = await api("GET", `/billing/documents/${adv9.id}/pdf`);
        const ok = !!pdf.pdf && (await pdfHas(pdf.pdf, "Penzugyi teljesitest nem igenyel"));
        check("10.1 az előlegszámla kimenő XML-jének fejléc-megjegyzésében: „Pénzügyi teljesítést nem igényel” (#3563, az álszámlázó lapján, #3585)", ok, pdf.pdf ? `${pdf.pdf.length} bájt` : `HTTP ${pdf.status}`);
      }
    } else {
      const pdf = await api("GET", `/billing/documents/${adv9.id}/pdf`);
      const ok = !!pdf.pdf && (await pdfHas(pdf.pdf, "Pénzügyi teljesítést nem igényel"));
      check("9.3 a kiállított előlegszámla PDF-jén: „Pénzügyi teljesítést nem igényel” (#3563)", ok, pdf.pdf ? `${pdf.pdf.length} bájt` : `HTTP ${pdf.status}`);
    }
    await page.goto(`${WEB}/penzugy/szamlazas/${adv9.id}`, { waitUntil: "domcontentloaded" });
    await shot(page, "9-eloleg-kiallitva");
    await stornoAdvance("9.4 a lépés nyitott előlege a végén sztornózva", adv9.id);
  }

  // (11) WEBSHOP-RENDELÉSBŐL SZÁMLA: üres című OS-partner az adószámra (Balázs #210, acrobot 75977); lepes11.mjs
  if (want.includes(11)) {
    const { lepes11 } = await import("./lepes11.mjs");
    await lepes11({ b, page, check, shot, stamp });
  }
  // (16) ÚJ SZÁMLA A RENDELÉS LAPJÁRÓL SZTORNÓ UTÁN (#3652), és a sor egysége (#3653): a 11. lépés A rendelésén; lepes16.mjs
  if (want.includes(16)) {
    if (!want.includes(11)) throw new Error("a 16. lépés a 11. lépés rendelésén fut: 11,16");
    const { lepes16 } = await import("./lepes16.mjs");
    await lepes16({ page, check, shot, company: `Kapu11A Kft ${seed}` });
  }
  // (17) EGY NYOMÁS, EGY LEVÉL (#3675): a díjbekérő kiküldése a rendelés lapjáról, a teszt-gyűjtőben számolva; lepes17.mjs
  if (want.includes(17)) {
    const { lepes17 } = await import("./lepes17.mjs");
    await lepes17({ b, page, check, shot, stamp });
  }

  // (12) A MÓDOSÍTOTT AJÁNLAT VÉGSZÁMLÁJA (S2, #3514, #3614; acrobot 77368): egy 100%-os mérföldkő, díjbekérő és előleg belőle,
  // utána az elfogadott ajánlat ÚJ VERZIÓJA egy többlet-tétellel (50 000 nettó, 27%), publikálás (az elfogadás átszáll), és a
  // végszámla az előlegből: a díjbekérő sora, a különbözet-sor („Módosítás a díjbekérő óta”), a levonás. Tételek bruttó 190 500
  // (127 000 + 63 500), fizetendő 63 500. A Számlázz.hu-oldali mérés (f1adf305) a tesztfiókon már megvolt; ez a FELÜLETET méri.
  if (want.includes(12)) {
    await page.goto(`${WEB}/ajanlatok/uj`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { level: 1, name: "Új árajánlat" }).waitFor();
    await page.getByPlaceholder(/Partner|partner/).first().fill(VEVO.nev);
    await page.getByText(VEVO.nev, { exact: false }).nth(1).click();
    await page.getByLabel("Ajánlat címe").fill(`Kapu12 módosított ajánlat ${stamp}`);
    await page.getByRole("button", { name: "Ajánlat létrehozása" }).click();
    await page.waitForURL((u) => /\/ajanlatok\/[^/]+/.test(u.pathname) && !/\/uj$/.test(u.pathname), { timeout: 30000 });
    const quoteId = new URL(page.url()).pathname.split("/")[2];
    await page.getByRole("button", { name: "Fejezet hozzáadása" }).first().click();
    await page.getByRole("button", { name: "+ Tétel hozzáadása" }).first().click();
    await page.getByLabel("Megnevezés").first().fill("Kapu12 alap-tétel");
    await page.getByLabel("Mennyiség").first().fill("1");
    await page.getByLabel("Nettó egységár").first().fill("100000");
    await page.getByRole("button", { name: "Tétel mentése" }).click();
    await page.getByRole("button", { name: "+ Mérföldkő" }).click();
    await page.getByLabel("1. mérföldkő neve").fill("Teljes");
    await page.getByLabel("1. mérföldkő százaléka").fill("100");
    await page.getByRole("button", { name: "Ütemezés mentése" }).click();
    await page.waitForTimeout(1500);
    const publish = async () => {
      await page.goto(`${WEB}/ajanlatok/${quoteId}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "Publikálás" }).first().waitFor({ timeout: 30000 });
      await page.getByRole("button", { name: "Publikálás" }).first().click();
      await page.waitForTimeout(1000);
      const buttons = page.getByRole("button", { name: "Publikálás" });
      if ((await buttons.count()) > 1) await buttons.last().click();
      await page.waitForTimeout(2500);
    };
    await publish();
    await page.getByRole("button", { name: "Elfogadás rögzítése" }).waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "Elfogadás rögzítése" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /Rögzítem/ }).click();
    await page.getByRole("button", { name: "Projekt indítása" }).first().waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "Projekt indítása" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Projekt indítása" }).last().click();
    const draftLink = page.getByRole("link", { name: /Díjbekérő \(vázlat\)/ }).first();
    const started = await draftLink.waitFor({ timeout: 30000 }).then(() => true, () => false);
    const projectText = (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
    const quoteNumber = (projectText.match(/AJ-\d{4}-\d+/) ?? [""])[0];
    check("12.0 előkészítés a felületen: ajánlat (1 tétel, 100 000 nettó, 27%), egy 100%-os mérföldkő, elfogadás, projekt, díjbekérő-vázlat", started && !!quoteNumber, quoteNumber || "nincs ajánlatszám");
    await shot(page, "12-projekt");
    if (!started) throw new Error("12: nincs díjbekérő-vázlat");
    await draftLink.click();
    await page.waitForURL((u) => /\/penzugy\/szamlazas\//.test(u.pathname), { timeout: 30000 });
    const pfId = decodeURIComponent(new URL(page.url()).pathname.split("/")[3]);
    await page.goto(`${WEB}/penzugy/szamlazas/${pfId}/szerkesztes`, { waitUntil: "domcontentloaded" });
    await prepareDraft();
    const pf = await issueHere("díjbekérő-12");
    check("12.1 a mérföldkő-díjbekérő kiállítva, bruttó 127 000", pf.status === "ISSUED" && ft(pf.gross) === 127000, `${pf.number} (${pf.mode}), bruttó ${pf.gross}${pf.refusal ? "; " + pf.refusal : ""}`);
    await page.goto(`${WEB}/penzugy/szamlazas/${pfId}`, { waitUntil: "domcontentloaded" });
    const makeAdvance = await findAction(/Előlegszámla készítése/);
    if (!makeAdvance) throw new Error("12: nincs Előlegszámla készítése gomb");
    await makeAdvance.click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    await prepareDraft();
    const adv = await issueHere("előleg-12");
    check("12.2 az előlegszámla kiállítva, bruttó 127 000", adv.status === "ISSUED" && ft(adv.gross) === 127000, `${adv.number}, bruttó ${adv.gross}`);
    // the amendment: a new version of the ACCEPTED quote, one more item, published (the acceptance carries over)
    await page.goto(`${WEB}/ajanlatok/${quoteId}`, { waitUntil: "domcontentloaded" });
    const newVersionBtn = page.getByRole("button", { name: "Új verzió" }).first();
    const canAmend = await newVersionBtn.waitFor({ timeout: 20000 }).then(() => true, () => false);
    check("12.3 az elfogadott, előleggel bíró ajánlaton látszik az Új verzió (a módosítás a végszámláig nyitva)", canAmend);
    await shot(page, "12-ajanlat-elfogadva-eloleggel");
    if (!canAmend) throw new Error("12: nincs Új verzió gomb");
    await newVersionBtn.click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    await page.getByRole("button", { name: "+ Tétel hozzáadása" }).first().click();
    await page.getByLabel("Megnevezés", { exact: true }).last().fill("Kapu12 módosítás-tétel");
    await page.getByLabel("Mennyiség", { exact: true }).last().fill("1");
    await page.getByLabel("Nettó egységár", { exact: true }).last().fill("50000");
    await page.getByRole("button", { name: "Tétel mentése" }).click();
    await page.waitForTimeout(1500);
    await shot(page, "12-v2-szerkesztes");
    // an ACCEPTED quote's draft (#3625, card a105f221): the details page's primary button is the draft's Publikálás, the v1's
    // Kiküldés is secondary. The PDF page's "Verzió publikálása" stays as the control (seen, not clicked).
    await page.goto(`${WEB}/ajanlatok/${quoteId}/pdf`, { waitUntil: "domcontentloaded" });
    const pdfPublish = await page.getByRole("button", { name: "Verzió publikálása" }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
    await page.goto(`${WEB}/ajanlatok/${quoteId}`, { waitUntil: "domcontentloaded" });
    const headerPublish = page.getByRole("button", { name: "Publikálás" }).first();
    const seen = await headerPublish.waitFor({ timeout: 30000 }).then(() => true, () => false);
    const send = page.getByRole("button", { name: "Kiküldés" }).first();
    const sendSecondary = await send.isVisible().catch(() => false)
      ? await send.evaluate((el, pub) => el.className !== pub, await headerPublish.evaluate((el) => el.className).catch(() => ""))
      : true;
    check("12.4 a v2 piszkozat a részleteken publikálható: a Publikálás az elsődleges, a v1 Kiküldése másodlagos (#3625); a PDF-lap útja is megvan", seen && sendSecondary && pdfPublish, `részletek Publikálás: ${seen}, Kiküldés másodlagos: ${sendSecondary}, PDF-lap Verzió publikálása: ${pdfPublish}`);
    if (!seen) throw new Error("12: a részleteken nincs Publikálás");
    await shot(page, "12-reszletek-publikalas");
    await headerPublish.click();
    await page.getByRole("dialog").getByRole("button", { name: "Publikálás" }).click();
    await page.waitForTimeout(3000);
    const q = (await api("GET", `/quotes/${quoteId}`)).body;
    const accepted = q?.versions?.find((v) => v.id === q?.acceptedVersionId);
    check("12.5 a v2 publikálva, és az elfogadás átszállt rá", q?.status === "ACCEPTED" && accepted?.versionNumber === 2, `állapot ${q?.status}, elfogadott verzió ${accepted?.versionNumber ?? "?"}`);
    await shot(page, "12-v2-publikalva");
    // the final invoice from the advance: the proforma's line, the difference line, the deduction
    await page.goto(`${WEB}/penzugy/szamlazas/${adv.id}`, { waitUntil: "domcontentloaded" });
    const makeFinal = await findAction(/Végszámla készítése/);
    if (!makeFinal) throw new Error("12: nincs Végszámla készítése gomb");
    await makeFinal.click();
    await page.waitForURL((u) => /\/szerkesztes$/.test(u.pathname), { timeout: 30000 });
    const finId = decodeURIComponent(new URL(page.url()).pathname.split("/").slice(-2)[0]);
    await prepareDraft();
    await page.getByRole("button", { name: "Vázlat mentése" }).click();
    await page.waitForTimeout(2500);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
    const draft = (await api("GET", `/billing/documents/${finId}`)).body;
    const diff = (draft?.lines ?? []).filter((l) => /Módosítás a díjbekérő óta/.test(l.description ?? ""));
    check("12.6 a végszámla-vázlatban egy különbözet-sor: „Módosítás a díjbekérő óta”, 50 000 nettó, 27%", diff.length === 1 && ft(diff[0].unitNet) * ft(diff[0].quantity) === 50000 && ft(diff[0].vatRatePercent) === 27, JSON.stringify(diff.map((l) => ({ d: l.description, q: l.quantity, n: l.unitNet, r: l.vatRatePercent }))).slice(0, 200));
    const items = await summaryValue("Tételek bruttó");
    const payable = await summaryValue("Fizetendő");
    check("12.7 az összesítő: tételek bruttó 190 500, fizetendő 63 500", ft(items) === 190500 && ft(payable) === 63500, `tételek ${items}, fizetendő ${payable}`);
    await shot(page, "12-vegszamla-vazlat");
    const fin = await issueHere("végszámla-12");
    check("12.8 a végszámla kiállítva, a tárolt bruttó a fizetendő (63 500)", fin.status === "ISSUED" && ft(fin.gross) === 63500, `${fin.number}, bruttó ${fin.gross}${fin.refusal ? "; ELUTASÍTVA: " + fin.refusal : ""}`);
    await page.goto(`${WEB}/penzugy/szamlazas/${finId}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 }).catch(() => undefined);
    await shot(page, "12-vegszamla-kiallitva");
  }

  // (13) KÁRTYÁS SZÁMLA KIFIZETETT-JELÖLÉSE A STRIPE ELSZÁMOLÁSBÓL (#3631), próba állásban; lepes13.mjs
  if (want.includes(13)) {
    const { lepes13 } = await import("./lepes13.mjs");
    await lepes13({ page, check, shot });
  }
  // (14) SZÁMLASZÁM A CELLA-ELVÁLASZTÓVAL SZÉTESŐ CÍMKÉBŐL (#3627), rögzített mintafájllal; lepes14.mjs
  if (want.includes(14)) {
    const { lepes14 } = await import("./lepes14.mjs");
    await lepes14({ check });
  }

  // (7) PARTNER ŰRLAP: Kitöltés a NAV-ból (#3534)
  if (want.includes(7)) {
    await page.goto(`${WEB}/partnerek/uj`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 120)));
    await page.getByLabel("Adószám").fill("12345678-2-42");
    const btn = page.getByRole("button", { name: "Kitöltés a NAV-ból" });
    check("7.1 magyar adószámnál látszik a Kitöltés a NAV-ból", await btn.isVisible().catch(() => false));
    const call = page.waitForResponse((r) => /\/integrations\/nav\/taxpayer\//.test(r.url()), { timeout: 30000 }).catch(() => null);
    await btn.click();
    const resp = await call;
    await page.waitForTimeout(1500);
    const name = await page.getByLabel("Név").inputValue().catch(() => "");
    // the message under the tax number field (the field's block, minus its own label and the country hint)
    // the smallest block holding both the field and the country hint under it: its lines minus the label, the button and the hint
    const block = await page.getByLabel("Adószám").evaluate((input) => {
      let el = input; while (el.parentElement && !/Az Ország mezőt/.test(el.innerText)) el = el.parentElement;
      return el.innerText;
    }).catch(() => "");
    const alert = block.split("\n").map((s) => s.trim()).filter((s) => s && !/^Adószám$|^Kitöltés a|^NAV-ból$|Az Ország mezőt/.test(s)).join(" ");
    const status = resp?.status() ?? 0;
    check("7.2 a NAV-lekérdezés nem 403 (a partner-jog elég)", status !== 403 && status !== 0, `HTTP ${status}`);
    check("7.3 a gomb után a név kitöltődik, vagy egy EMBERI mondat mondja ki, mi történt (nem nyers hibakód), lapszintű hiba nélkül", errors.length === 0 && (name.trim() !== "" || (alert.length > 0 && !/^[A-Z0-9_ ]+$/.test(alert.replace(/12345678-2-42/, "").trim()))),`név: "${name}", HTTP ${status}, üzenet: "${alert.slice(0, 140)}"${errors.length ? ", lapszintű hiba: " + errors.join(" | ") : ""}`);
    if (status === 503) check("7.4 KÖRNYEZET: a teszt OS NAV-hozzáférése működik (503 = a NAV-kulcs a teszt OS-en nem olvasható)", false, "a felület hibája nem, de a kitöltést így nem lehet végigmérni");
    await shot(page, "7-partner-nav");
  }

  // (20) PÉNZTÁRI VISSZAVÉTEL ÉS AZ ELADÁS SZÁMLÁJA (#3666, #3671), saját teszt-eladáson; a készletet visszaállítja; lepes20.mjs
  if (want.includes(20)) {
    const { lepes20 } = await import("./lepes20.mjs");
    await lepes20({ page, check, shot, stamp, OUT });
  }
} catch (e) {
  check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 200)}`);
  await shot(page, "hiba").catch(() => undefined);
}
await b.close();
const code = finish();
if (full) {
  const after = await api("GET", "/health").catch(() => null);
  const last = endPage({ startedAt, finishedAt: new Date().toISOString(), folder: OUT, commitBefore: health.body?.application?.commit, commitAfter: after?.body?.application?.commit, results });
  const written = writeEnd(last);
  console.log(`utolso-kapu.json: ${written ? `green ${last.green}` : "NEM íródott, közben újabb teljes futás indult"}${last.reasons.length ? "; " + last.reasons.join("; ") : ""}`);
}
process.exit(code);
