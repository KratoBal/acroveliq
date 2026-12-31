// Gate step 11 (acrobot 75977): an invoice from a WEBSHOP ORDER on the TEST OS, from the UI. Balázs's #210 (2026-12-17 10:51 UTC):
// a company order whose tax number matched an OS partner with an EMPTY address; the window refused with the address „, ”.
// Wanted after the fix: (a) the test window says no real invoice is made; (b) the empty partner fields fill from the order and
// Kiállítom is on; (c) the invoice goes to the order's company and tax number; (d) a partner field with a DIFFERENT value still
// shows the difference, and „Partner frissítése a rendelés adataival” resolves it. Own test orders only; Balázs's are never touched.
import { SHOP, WEB, api, runDir, seedOf, shopPage } from "./kozos.mjs";
import { takarit } from "./kapu11-takarit.mjs";

/*
  THE TEST TAX NUMBERS (acrobot 76011): two real, PUBLIC company tax numbers that the test OS's NAV lookup knows ("valid": true),
  checked on 2026-12-17 to have no partner on the test OS. Test OS only, stub billing: no real invoice is ever made with them.
  With these a NAV "no such tax number" answer is a real fault, not test data. Generated numbers are NOT used any more: a
  well-formed made-up number turned out to be a real private taxpayer's (2026-12-17). Each run first takes the tax number off the
  gate's own earlier "Kapu11" partners (kapu11-takarit.mjs), so the number matches only this run's fresh partner.
*/
export const TAX_A = "10625790-4-44";
const TAX_B = "10537914-4-44";

/** A guest company order on the test shop (GLS házhoz, Utánvét unless named otherwise; prepaid is offered with MPL only); returns the Medusa order id. */
export async function placeOrder(b, { company, tax, email, shipping = /GLS házhoz/i, payment = /^Utánvét/, also = [] }) {
  const shop = await shopPage(b);
  try {
    return await orderOn(shop, { company, tax, email, shipping, payment, also });
  } catch (e) {
    // where the shop stopped: the step (no query beyond it) and a picture, so a deploy or a changed label is told apart
    const file = runDir(`bolt-hiba-${Date.now()}.png`);
    await shop.screenshot({ path: file, fullPage: true }).catch(() => undefined);
    throw new Error(`bolt: ${new URL(shop.url()).pathname} ${new URL(shop.url()).searchParams.get("step") ?? ""}: ${String(e.message).replace(/\s+/g, " ").slice(0, 200)}; kép: ${file}`);
  }
}
async function orderOn(shop, { company, tax, email, shipping, payment, also }) {
  const T = (id) => shop.locator(`[data-testid="${id}"]`).first();
  for (const handle of ["modern-reef-metal-d-tox-nehezfemmegkoto-folyadek-kimert-10ml", ...also]) {
    await shop.goto(`${SHOP}/hu/termek/${handle}`, { waitUntil: "networkidle", timeout: 60000 });
    await shop.getByRole("button", { name: /Csak a sz/i }).click({ timeout: 3000 }).catch(() => undefined);
    await T("add-product-button").click();
    await shop.waitForTimeout(2500);
  }
  await shop.goto(`${SHOP}/hu/checkout?step=address`, { waitUntil: "networkidle", timeout: 60000 });
  await T("shipping-last-name-input").fill("Kapu");
  await T("shipping-first-name-input").fill("Tizenegy");
  await T("shipping-address-input").fill("Teszt utca 11.");
  await T("shipping-postal-code-input").fill("1106");
  await T("shipping-city-input").fill("Budapest");
  await T("shipping-email-input").fill(email);
  await T("shipping-phone-input").fill("+36201234567");
  await T("ceges-vasarlas-pipa").check();
  await shop.waitForTimeout(500);
  await T("adoszam-mezo").fill(tax);
  await shop.waitForTimeout(3500);
  await T("shipping-company-input").fill(company);
  if (!(await T("ceges-vasarlas-pipa").isChecked())) await T("ceges-vasarlas-pipa").check();
  await T("submit-address-button").click();
  await shop.waitForURL(/step=delivery/, { timeout: 30000 });
  await shop.waitForTimeout(2500);
  await shop.getByText(shipping).first().click();
  await shop.waitForTimeout(1500);
  await T("submit-delivery-option-button").click();
  await shop.waitForURL(/step=payment/, { timeout: 30000 });
  await shop.waitForTimeout(4000);
  await shop.getByText(payment).first().click();
  await shop.waitForTimeout(3000);
  await shop.getByRole("button", { name: /Tovább az ellenőrzéshez/ }).click();
  await shop.waitForTimeout(4000);
  for (const el of await shop.locator('input[type="checkbox"]').all()) if (!(await el.isChecked().catch(() => true))) await el.check({ force: true }).catch(() => undefined);
  await shop.getByRole("button", { name: /Megrendel/ }).click();
  await shop.waitForURL(/\/order\//, { timeout: 90000 });
  const id = (shop.url().match(/order_[A-Za-z0-9]+/) ?? [""])[0];
  await shop.context().close();
  if (!id) throw new Error("11: a teszt-rendelés nem jött létre");
  return id;
}

/** The order page in the OS: confirmed (its letter goes to the test collector), then the invoice window opened (not issued). */
async function openInvoiceWindow(page, orderId) {
  await page.goto(`${WEB}/webshop/rendelesek/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Státusz módosítása" }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Státusz módosítása" }).click();
  const sd = page.getByRole("dialog").first();
  await sd.getByLabel("Következő státusz").selectOption({ label: "Visszaigazolva" });
  const notify = sd.getByLabel("Vevő értesítése");
  // since OS #3785 a confirmation always sends its letter and the box is locked; on the test OS it lands in the collector
  if ((await notify.isChecked().catch(() => false)) && (await notify.isEnabled())) await notify.uncheck();
  await sd.getByRole("button", { name: "Státusz módosítása" }).click();
  await page.getByRole("button", { name: "Számla kiállítása" }).first().waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Számla kiállítása" }).first().click();
  const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first();
  await dialog.waitFor({ timeout: 20000 });
  await page.waitForTimeout(5000);
  return dialog;
}

const textOf = async (loc) => (await loc.innerText().catch(() => "")).replace(/\s+/g, " ");

export async function lepes11({ b, page, check, shot, stamp }) {
  const seed = seedOf(stamp);
  // (A) the partner with the order's tax number and NO address (Balázs's case)
  const clean = await takarit();
  if (clean.failed) throw new Error(`11: a korábbi Kapu11 partnerek adószámát nem sikerült levenni (${clean.failed})`);
  const taxA = TAX_A;
  const companyA = `Kapu11A Kft ${seed}`;
  const pA = await api("POST", "/customers", { type: "COMPANY", displayName: companyA, companyName: companyA, taxNumber: taxA, addresses: [] });
  if (!pA.body?.id) throw new Error(`11: a partner nem jött létre (HTTP ${pA.status})`);
  // the second product is sold by "10 ml" in the OS: step 16 reads the invoice line's unit on this order (#3653)
  const orderA = await placeOrder(b, { company: companyA, tax: taxA, email: `kapu11a.${seed}@example.test`, also: ["fauna-marin-elementals-chrom-cr-krom-10ml-kimert"] });
  const dA = await openInvoiceWindow(page, orderA);
  const tA = await textOf(dA);
  const confirmA = dA.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ }).first();
  await shot(page, "11-ures-partner-ablak");
  check("11.1 a teszt OS kiállító ablaka kimondja, hogy NEM készül valódi számla", !/valódi számla készül/.test(tA) && /nem (készül|lesz) valódi|teszt/i.test(tA), tA.slice(0, 200));
  const enabledA = await confirmA.isEnabled().catch(() => false);
  check("11.2 az üres partner-cím a rendelésből töltődik: nincs eltérés-mondat, a Kiállítom él", enabledA && !/eltérnek a rendelés számlázási adataitól/.test(tA), tA.slice(0, 300));
  if (enabledA) {
    const call = page.waitForResponse((r) => r.request().method() === "POST" && /\/webshop-orders\/[^/]+\/invoice$/.test(new URL(r.url()).pathname), { timeout: 120000 }).catch(() => null);
    await confirmA.click();
    const resp = await call;
    await page.waitForTimeout(3000);
    await page.goto(`${WEB}/webshop/rendelesek/${orderA}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: /Megnyitás a Számlázásban/ }).or(page.getByRole("button", { name: /Megnyitás a Számlázásban/ })).first().click({ timeout: 30000 });
    await page.waitForURL((u) => /\/penzugy\/szamlazas\//.test(u.pathname), { timeout: 30000 });
    await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
    const doc = await textOf(page.locator("main"));
    check("11.3 a kiállított számla vevője a rendelés cége és adószáma", doc.includes(companyA) && doc.includes(taxA), `HTTP ${resp?.status() ?? "?"}; cég ${doc.includes(companyA)}, adószám ${doc.includes(taxA)}`);
    await shot(page, "11-kiallitott-szamla");
  } else {
    check("11.3 a kiállított számla vevője a rendelés cége és adószáma", false, "nem állítható ki (11.2 piros)");
    await dA.getByRole("button", { name: "Mégsem" }).click().catch(() => undefined);
  }
  // (B) the partner with a DIFFERENT address: the difference stays, and the update button resolves it (not issued)
  const taxB = TAX_B;
  const companyB = `Kapu11B Kft ${seed}`;
  const pB = await api("POST", "/customers", { type: "COMPANY", displayName: companyB, companyName: companyB, taxNumber: taxB, addresses: [{ type: "BILLING", postalCode: "9999", city: "Másváros", line1: "Régi utca 1." }] });
  if (!pB.body?.id) throw new Error(`11: a B partner nem jött létre (HTTP ${pB.status})`);
  const orderB = await placeOrder(b, { company: companyB, tax: taxB, email: `kapu11b.${seed}@example.test` });
  const dB = await openInvoiceWindow(page, orderB);
  const tB = await textOf(dB);
  const update = page.getByRole("button", { name: /Partner frissítése a rendelés adataival/ }).first();
  const hasUpdate = await update.isVisible().catch(() => false);
  await shot(page, "11-elteres-ablak");
  // #3591: the test-server sentence in EVERY state of the window, also when the summary refuses (here: the difference)
  check("11.6 eltérés-állapotban is a TESZT-SZERVER mondat áll, nem a valódi számla ígérete (#3591)", /TESZT-SZERVER/.test(tB) && !/valódi számla készül/.test(tB), tB.slice(0, 160));
  check("11.4 más értékű partner-címnél az eltérés megmarad, és ott a „Partner frissítése a rendelés adataival” gomb", /eltérnek a rendelés számlázási adataitól/.test(tB) && /Régi utca 1/.test(tB) && hasUpdate, `gomb: ${hasUpdate}; ${tB.slice(0, 220)}`);
  if (hasUpdate) {
    await update.click();
    await page.waitForTimeout(5000);
    const dB2 = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first();
    const tB2 = await textOf(dB2);
    const on = await dB2.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ }).first().isEnabled().catch(() => false);
    check("11.5 a frissítés után az eltérés eltűnik, és a Kiállítom él (nem állítjuk ki)", on && !/eltérnek a rendelés számlázási adataitól/.test(tB2), tB2.slice(0, 200));
    await shot(page, "11-partner-frissitve");
  } else {
    check("11.5 a frissítés után az eltérés eltűnik, és a Kiállítom él (nem állítjuk ki)", false, "nincs frissítő gomb (11.4 piros)");
  }
  await page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first().getByRole("button", { name: "Mégsem" }).click().catch(() => undefined);
}
