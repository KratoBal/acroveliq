// Read-only helper of step 21: the payment card and the history of one order's page, then its row on the order list, as text and picture.
//   node lepes21-lap.mjs order_...
import { browser, run, api, apiLogin, WEB } from "./kozos.mjs";
const id = process.argv[2] ?? "";
if (!/^order_[A-Z0-9]+$/.test(id)) throw new Error("order_...");
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const { shot } = run(`/home/marveen/marveen/agents/barracuda/szamla-ui/futasok/${stamp}-21-lap`);
const flat = (s) => s.replace(/\s+/g, " ").trim();
await apiLogin();
const order = await api("GET", `/webshop-orders/${id}`);
if (order.status !== 200) throw new Error(`order HTTP ${order.status}`);
const { b, page } = await browser();
await page.goto(`${WEB}/webshop/rendelesek/${id}`, { waitUntil: "domcontentloaded" });
for (const name of ["Fizetés", "Előzmények"]) {
  const card = page.getByRole("region", { name, exact: true });
  await card.waitFor({ timeout: 30000 });
  console.log(flat(await card.innerText()));
}
const main = flat(await page.locator("main").innerText());
console.log(`a lapon mindenhol: ${JSON.stringify(main.match(/.{0,50}(visszatérítve|visszautal|utánvét).{0,50}/gi) ?? [])}`);
console.log(await shot(page, "lap"));
await page.goto(`${WEB}/webshop/rendelesek?view=all&q=${encodeURIComponent(order.body.customer.email)}`, { waitUntil: "domcontentloaded" });
const row = page.locator(`[aria-label^="#${order.body.displayId} megnyitása"]`).first();
await row.waitFor({ timeout: 30000 });
console.log(`lista: ${flat(await row.innerText())}`);
console.log(await shot(page, "lista"));
await b.close();
