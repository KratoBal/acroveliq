// (18) WEBSHOP ORDERS A GIFT CARD PAID (#3720, #3722, #3724) AND AN ORDER BELOW ZERO (#3723). TEST OS only, standalone:
//   node lepes18.mjs fedezett                the gift card paid it in full: murena's #332 (USES IT UP: an invoice is issued)
//   node lepes18.mjs visszairt               pro forma out, then covered, 500 Ft written back to the card: murena's #333 (USES IT UP)
//   node lepes18.mjs negativ order_...       total below zero: nothing may be issued (the order stays as it was)
//     made for it: #345, order_01MAP8NNSS1CYVW00GJYAFK9VY, total -8 500 Ft (16 500 points, then 4 pieces cut to 1 in the OS)
// The orders were made by murena for this gate (81642, 81650). A confirmation always sends its letter (OS #3785), so only an order of an
// @example.test buyer is confirmed here; the invoice goes without "Elküldöm e-mailben". NOT measured: `fizetve=true` in the outgoing XML (the stub's page does not show it).
import { browser, run, runDir, newStamp, api, apiLogin, WEB } from "./kozos.mjs";

const ORDERS = {
  fedezett: { id: "order_01MAN84NBGPAHVCZHZ344K458P", number: 332, returned: 0 },
  visszairt: { id: "order_01MANRD79G2MPAZDSPW0XWV4CP", number: 333, returned: 500 },
};
const textOf = async (loc) => (await loc.innerText().catch(() => "")).replace(/\s+/g, " ");
const detailOf = async (id) => {
  const r = await api("GET", `/webshop-orders/${id}`);
  if (r.status !== 200) throw new Error(`order ${id}: HTTP ${r.status}`);
  return r.body;
};
const invoiceButton = (page) => page.getByRole("button", { name: "Számla kiállítása" }).first();

async function openOrder(page, id) {
  await page.goto(`${WEB}/webshop/rendelesek/${id}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Számla", exact: true }).first().waitFor({ timeout: 30000 });
}
/** Out of "Feldolgozásra vár" (no invoice before that); its letter goes to the test collector. */
async function confirmOrder(page, id) {
  const before = await detailOf(id);
  if (before.status.code !== "pending_processing") return;
  if (!/@example\.test$/i.test(before.customer?.email ?? "")) throw new Error(`order ${id}: a confirmation sends a letter, and its buyer is not @example.test: nothing done`);
  await page.getByRole("button", { name: "Státusz módosítása" }).click();
  const d = page.getByRole("dialog").first();
  await d.getByLabel("Következő státusz").selectOption({ label: "Visszaigazolva" });
  const notify = d.getByLabel("Vevő értesítése");
  // since OS #3785 a confirmation always sends its letter and the box is locked; on the test OS it lands in the collector
  if ((await notify.isChecked().catch(() => false)) && (await notify.isEnabled())) await notify.uncheck();
  await d.getByRole("button", { name: "Státusz módosítása" }).click();
  for (let i = 0; i < 30 && (await detailOf(id)).status.code === "pending_processing"; i++) await page.waitForTimeout(1000);
  await openOrder(page, id);
}

/** An order with nothing left to pay: shown as paid by the card, waits for no transfer, and its invoice is a settled 0 Ft one. */
export async function lepes18covered({ page, check, shot, order }) {
  const label = `#${order.number}`;
  const o = await detailOf(order.id);
  // a DRAFT is not an invoice: opening the window saves one. An older one, saved before the write-back, has to be rebuilt by the issue.
  if (Math.round(o.totals.total) !== 0 || (o.invoice && o.invoice.status !== "DRAFT") || o.cancelledInvoice) throw new Error(`${label} is not a fresh 0 Ft order (total ${o.totals.total}, invoice ${o.invoice?.status}): nothing done`);
  if (o.invoice) console.log(`  régi vázlat áll rajta, bruttó ${(await api("GET", `/billing/documents/${encodeURIComponent(o.invoice.id)}`)).body?.totals?.grossAmount}`);
  const cards = (o.totals.credits ?? []).filter((c) => c.kind === "gift_card");
  const back = cards.reduce((n, c) => n + (c.returned ?? 0), 0), paid = cards.reduce((n, c) => n + c.amount, 0);
  check(`18.1 ${label}: a rendelés ajándékkártyával fizetettnek látszik (#3718, #3720)`, o.payment?.method === "Ajándékkártya" && o.payment.state === "CAPTURED" && paid > 0 && o.payment.paidByCredits === paid, `${o.payment?.method}, ${o.payment?.state}, kártyáról ${o.payment?.paidByCredits}, a sorok szerint ${paid}`);
  await openOrder(page, order.id);
  await confirmOrder(page, order.id);
  const main = await textOf(page.locator("main"));
  if (order.returned) {
    check(`18.2 ${label}: a kártya sora kimondja, mennyi ment vissza rá (#3724)`, back === order.returned && /\(500\s?Ft visszaírva a kártyára\)/.test(main), `visszaírva ${back}`);
    check(`18.3 ${label}: a díjbekérő kiment, mégsem vár utalásra, és kínálja a számlát (#3722)`, o.proforma?.status === "ISSUED" && !/az utalás beérkezése után állítható ki/.test(main) && (await invoiceButton(page).isVisible()), `díjbekérő: ${o.proforma?.number ?? "nincs"}`);
  } else {
    check(`18.3 ${label}: nem vár utalásra, és kínálja a számlát (#3720)`, !/az utalás beérkezése után állítható ki/.test(main) && (await invoiceButton(page).isVisible()));
  }
  await shot(page, `18-${order.number}-rendeles`);
  await invoiceButton(page).click();
  const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first();
  const ok = dialog.getByRole("button", { name: /^Kiállítom/ }).first();
  await ok.waitFor();
  for (let i = 0; i < 30 && !(await ok.isEnabled()); i++) await page.waitForTimeout(1000);
  const shown = await textOf(dialog);
  await shot(page, `18-${order.number}-ablak`);
  check(`18.4 ${label}: az ablak fizetési módja Ajándékkártya, és nem kér pénztári választást (#3720)`, (await ok.isEnabled()) && /Ajándékkártya/.test(shown) && (await dialog.getByRole("radio").count()) === 0, shown.slice(0, 300));
  if (!(await ok.isEnabled())) return;
  const call = page.waitForResponse((r) => r.request().method() === "POST" && /\/webshop-orders\/[^/]+\/invoice$/.test(new URL(r.url()).pathname), { timeout: 120000 });
  await ok.click();
  const status = (await call).status();
  await page.waitForTimeout(3000);
  const id = (await detailOf(order.id)).invoice?.id;
  const doc = id ? (await api("GET", `/billing/documents/${encodeURIComponent(id)}`)).body : null;
  check(`18.5 ${label}: a számla kiállt, 0 Ft, „Ajándékkártya”, a határidő a kiállítás napja (#3720)`, doc?.status === "ISSUED" && Number(doc.totals.grossAmount) === 0 && doc.paymentMethod === "Ajándékkártya" && !!doc.issueDate && doc.dueDate === doc.issueDate, `HTTP ${status}; ${doc?.documentNumber}, bruttó ${doc?.totals?.grossAmount}, ${doc?.paymentMethod}, kiállítva ${doc?.issueDate}, határidő ${doc?.dueDate}`);
  // the card's line carries what the card really paid, after what went back
  const minus = (doc?.lines ?? []).filter((l) => Number(l.unitNet) < 0 || Number(l.quantity) < 0);
  check(`18.6 ${label}: a számla levonó sora a kártyáról ténylegesen fizetett összeg (#3724)`, minus.length > 0 && Math.abs(minus.reduce((n, l) => n + Number(l.quantity) * Number(l.unitNet) * (1 + Number(l.vatRatePercent || 0) / 100), 0) + paid) < 1, `levonó sorok: ${minus.map((l) => `${l.quantity} × ${l.unitNet} @${l.vatRatePercent}%`).join("; ")}; várt ${-paid}`);
  await openOrder(page, order.id);
  await shot(page, `18-${order.number}-szamlazva`);
}

/** An order below zero: the page says why and offers no button, the server refuses, and no document exists after it. */
export async function lepes18negative({ page, check, shot, id }) {
  const o = await detailOf(id);
  if (!(Math.round(o.totals.total) < 0) || o.invoice) throw new Error(`not a fresh order below zero (total ${o.totals.total}, invoice ${!!o.invoice}): nothing done`);
  await openOrder(page, id);
  await confirmOrder(page, id);
  const note = page.getByTestId("webshop-negative-total");
  const said = await note.waitFor({ timeout: 20000 }).then(() => true, () => false);
  check("18.7 a negatív végösszegű rendelés lapja kimondja az okot, és nem kínál számlát (#3723)", said && /végösszege negatív/.test(await textOf(note)) && !(await invoiceButton(page).isVisible().catch(() => false)), said ? await textOf(note) : "nincs mondat");
  await shot(page, "18-negativ");
  // the server's own refusal, without the page: the summary makes the draft the issue would use
  const summary = await api("POST", `/webshop-orders/${id}/invoice/summary`, {});
  check("18.8 a szerver is megtagadja, ugyanazzal az okkal (#3723)", summary.status >= 400 && summary.status < 500 && /negatív/.test(JSON.stringify(summary.body)), `HTTP ${summary.status}: ${String(summary.body?.message ?? "").slice(0, 160)}`);
  check("18.9 utána sincs bizonylat a rendelésen", !(await detailOf(id)).invoice);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [which, id] = process.argv.slice(2);
  if (!ORDERS[which] && !(which === "negativ" && /^order_[A-Z0-9]+$/.test(id ?? ""))) throw new Error("fedezett | visszairt | negativ order_...");
  const { shot, check, finish } = run(runDir(`${newStamp()}-18-${which}`));
  await apiLogin();
  console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
  if ((await api("GET", "/billing/issue-mode")).body?.testIssuer !== true) throw new Error("the issuer is not the stub");
  const { b, page } = await browser();
  try {
    if (which === "negativ") await lepes18negative({ page, check, shot, id });
    else await lepes18covered({ page, check, shot, order: ORDERS[which] });
  } catch (e) {
    check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
    await shot(page, "hiba").catch(() => undefined);
  }
  await b.close();
  process.exit(finish());
}
