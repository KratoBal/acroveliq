// (21) THE BANK TRANSFER OF A CANCELLED ORDER (#3737, #3738; acrobot 81949): the page says what has to be sent back, never that it went
// back; "Visszautaltuk" records it once, with the day and the name; a card-paid cancelled order still says "Visszatérítve". TEST OS only.
//   node lepes21.mjs order_...                 the whole step on an order of lepes21-elokeszit.mjs, cancelled in Medusa. USES IT UP.
//   node lepes21.mjs order_... --csak-olvas    only what can be read, records nothing; any order (#315 too). Calibration: on 9ec76741
//                                              (before #3738) 21.4 MUST be red, the other lines green. On eda69fcd (before #3740)
//                                              21.14 and 21.15 MUST be red.
// NOT measured: that money moved (nothing moves it, a person does that in the bank), the buyer's own page, a partly returned transfer.
import { browser, run, api, apiLogin, WEB } from "./kozos.mjs";

const CARD = "order_01M3VP1P582JMH4KPV7QSGZME6"; // #31: cancelled, paid by card, the card refunded; only read
const READ_ONLY = process.argv.includes("--csak-olvas"), id = process.argv[2] ?? "";
if (!/^order_[A-Z0-9]+$/.test(id)) throw new Error("order_...");
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const { shot, check, finish } = run(`/home/marveen/marveen/agents/barracuda/szamla-ui/futasok/${stamp}-21${READ_ONLY ? "-olvas" : ""}`);
const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const textOf = async (loc) => flat(await loc.innerText().catch(() => ""));
// every amount printed after a label: "Visszautalandó: 11 199 Ft"
const amountAfter = (text, label) => { const m = text.match(new RegExp(`${label}: ([\\d ]+(?:,\\d+)?) Ft`)); return m ? Number(m[1].replace(/ /g, "").replace(",", ".")) : null; };
const REFUNDED = /visszatérítve/i;
const day = (d) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(d);
const dayText = (iso) => `${iso.replaceAll("-", ". ")}.`; // the page's form since #3738: 2026. 12. 25.

await apiLogin();
console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}${READ_ONLY ? "; csak olvas, nem rögzít" : ""}`);
const detail = async (order) => { const r = await api("GET", `/webshop-orders/${order}`); if (r.status !== 200) throw new Error(`order HTTP ${r.status}`); return r.body; };
const { b, page } = await browser();
const paymentCard = page.getByRole("region", { name: "Fizetés", exact: true }), historyCard = page.getByRole("region", { name: "Előzmények", exact: true });
const open = async (order) => {
  await page.goto(`${WEB}/webshop/rendelesek/${order}`, { waitUntil: "domcontentloaded" });
  await paymentCard.waitFor({ timeout: 30000 });
  await historyCard.waitFor();
};
// the order's own row on the list, found by its number; the search narrows the list, and all orders are asked, not the open ones
const row = async (o) => {
  await page.goto(`${WEB}/webshop/rendelesek?view=all&q=${encodeURIComponent(o.customer.email)}`, { waitUntil: "domcontentloaded" });
  const r = page.locator(`[aria-label^="#${o.displayId} megnyitása"]`).first(); // the row itself carries this label
  await r.waitFor({ timeout: 30000 });
  return textOf(r);
};
try {
  const o = await detail(id), due = o.transferRefund;
  if (!due?.available || due.sent) throw new Error(`no unrecorded transfer to send back on #${o.displayId}: ${JSON.stringify(due ?? null)}; nothing done`);
  if (!READ_ONLY && !/^kapu21\.\d{6}@example\.test$/.test(o.customer?.email ?? "")) throw new Error("not an order of lepes21-elokeszit.mjs: nothing done");
  console.log(`  #${o.displayId}: a webshop szerint ${o.payment?.state}, levonva ${o.payment?.captured}, vissza ${o.payment?.refunded}; visszautalandó ${due.amount}`);
  // before the record: the whole page, not only the payment card
  await open(id);
  const card = await textOf(paymentCard), main = await textOf(page.locator("main"));
  check("21.1 a lemondott, átutalással fizetett rendelés lapja kimondja: Visszautalandó, a beérkezett összeggel (#3737)", due.amount > 0 && due.amount === Number(o.transferReceipt?.amount) && amountAfter(card, "Visszautalandó") === due.amount, `várt ${Number(o.transferReceipt?.amount)}, a lapon ${amountAfter(card, "Visszautalandó")}`);
  check("21.2 a lapon sehol nincs „Visszatérítve”, amíg a pénz nálunk van (#3737)", !REFUNDED.test(main), (main.match(/.{0,40}visszatérítve.{0,20}/i) ?? [""])[0]);
  await shot(page, "21-visszautalando");
  const own = await row(o);
  check("21.3 a rendelés sora megvan a listán, a fizetési módjával", own.includes(o.payment.method), own.slice(0, 200));
  check("21.4 a lista sem ír „Visszatérítve” állapotot rá (#3738)", !REFUNDED.test(own), own.slice(0, 200));
  check("21.14 a lista sora kimondja: Visszautalandó, és nem „Kifizetve” (#3740)", /Visszautalandó/.test(own) && !/Kifizetve/.test(own), own.slice(0, 200));
  await shot(page, "21-lista");
  // the open view does not hold cancelled orders: the filter must find this one there too, and the tile must count it
  const dueList = (await api("GET", `/webshop-orders?view=open&transferRefund=due&pageSize=100`)).body;
  check("21.15 a szűrő a nyitott nézetben is megtalálja, és a csempe száma egyezik a szűrt listával (#3740)", (dueList?.items ?? []).some((i) => i.id === id) && dueList.transferRefundDue === dueList.total, `szűrve ${dueList?.total}, csempe ${dueList?.transferRefundDue}: ${(dueList?.items ?? []).slice(0, 20).map((i) => `#${i.displayId}`).join(" ")}`);
  // the control: money that did go back by card is still named so, on the page and on the list; without it 21.2 and 21.4 could pass blind
  const c = await detail(CARD);
  if (!c.cancelled || c.payment?.method !== "Stripe" || c.payment.state !== "REFUNDED") throw new Error("the card order is not what it was: #31 cancelled, Stripe, REFUNDED");
  await open(CARD);
  const cardText = await textOf(paymentCard);
  check("21.5 a kártyával fizetett, lemondott rendelés lapján a „Visszatérítve” megmarad, visszautalandó nincs", REFUNDED.test(cardText) && !/Visszautal/.test(cardText), cardText.slice(0, 200));
  await shot(page, "21-kartyas-rendeles");
  const other = await row(c);
  check("21.6 a kártyás rendelés sora a listán „Visszatérítve”", REFUNDED.test(other), other.slice(0, 200));

  if (!READ_ONLY) {
    const post = (refundedOn, amount) => api("POST", `/webshop-orders/${id}/transfer-refund`, { refundedOn, amount });
    const today = day(new Date()), yesterday = day(new Date(Date.now() - 86400000));
    const wrong = await post(today, due.amount - 1);
    check("21.7 más összeget a szerver nem rögzít: 409, a rendelés rögzítetlen marad", wrong.status === 409 && (await detail(id)).transferRefund.sent === null, `HTTP ${wrong.status}: ${flat(wrong.body?.message).slice(0, 160)}`);
    // the record, on the page, as a person does it; the day the dialog offers is today
    await open(id);
    await paymentCard.getByRole("button", { name: "Visszautaltuk", exact: true }).click();
    const dialog = page.getByRole("dialog").first(), offered = await dialog.getByLabel("Az utalás napja").inputValue(), said = await textOf(dialog);
    await shot(page, "21-visszautaltuk-ablak");
    const call = page.waitForResponse((r) => r.request().method() === "POST" && /\/transfer-refund$/.test(new URL(r.url()).pathname), { timeout: 60000 });
    await dialog.getByRole("button", { name: /^(Mentés|Rögzítés|Visszautaltuk)$/ }).first().click();
    const status = (await call).status();
    await dialog.waitFor({ state: "hidden", timeout: 30000 }).catch(() => undefined);
    await open(id);
    const first = (await detail(id)).transferRefund, after = await textOf(paymentCard);
    check("21.8 az ablak a mai napot kínálja, és kimondja, hogy pénzt nem indít", [today, dayText(today)].includes(offered) && /Pénzt ez nem indít/.test(said), `${offered}; ${said.slice(0, 160)}`);
    check("21.9 rögzítés után a lapon: Visszautaltuk, az összeg, a nap és a rögzítő neve", status === 200 && first.sent?.refundedOn === today && !!first.sent.by && amountAfter(after, "Visszautaltuk") === due.amount && after.includes(dayText(today)) && after.includes(first.sent.by) && !/Visszautalandó/.test(after), `HTTP ${status}; ${(after.match(/Visszautaltuk:.{0,90}/) ?? ["nincs"])[0]}`);
    const whole = await textOf(page.locator("main"));
    check("21.12 rögzítés után a lap sehol nem kér újabb utalást", !/Visszautalandó|kell visszautalni/.test(whole), (whole.match(/.{0,60}(Visszautalandó|kell visszautalni).{0,20}/) ?? [""])[0]);
    // the record holds a day only; before #3738 the page added an hour nobody gave ("2026. december 25. 13:00")
    const said2 = (after.match(/Visszautaltuk:.{0,90}/) ?? [""])[0].split(first.sent?.by ?? "\n")[0];
    check("21.13 a visszautalás napja mellett nincs kitalált óra (#3738)", said2 !== "" && !/\d{1,2}:\d{2}/.test(said2), said2);
    await shot(page, "21-rogzitve");
    // the second press, with ANOTHER day: the first record answers, unchanged
    const again = await post(yesterday, due.amount), kept = (await detail(id)).transferRefund;
    check("21.10 a második hívás az első rögzítést adja, a napja és az ideje nem változik", again.status === 200 && JSON.stringify(again.body?.transferRefund?.sent) === JSON.stringify(first.sent) && JSON.stringify(kept.sent) === JSON.stringify(first.sent), `HTTP ${again.status}; első ${JSON.stringify(first.sent)}, második ${JSON.stringify(again.body?.transferRefund?.sent)}`);
    await open(id);
    const history = await textOf(historyCard);
    check("21.11 az Előzményekben egy „Visszautalás rögzítve” sor áll (#3738)", (history.match(/Visszautalás rögzítve/g) ?? []).length === 1, history.slice(-240));
    await shot(page, "21-elozmenyek");
    const done = await row(o);
    check("21.16 rögzítés után a lista sora: Visszautaltuk, már nem Visszautalandó (#3740)", /Visszautaltuk/.test(done) && !/Visszautalandó/.test(done), done.slice(0, 200));
  }
} catch (e) {
  check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
  await shot(page, "hiba").catch(() => undefined);
}
await b.close();
process.exit(finish());
