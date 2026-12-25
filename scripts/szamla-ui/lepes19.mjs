// (19) AN INVOICED ORDER CANCELLED IN THE SHOP'S ADMIN (#3731): the page says so and offers no step, the server refuses, and the invoice
// can still be cancelled (storno). TEST OS only, standalone, needs an order that is INVOICED and cancelled in Medusa (USES IT UP):
//   node lepes19.mjs order_...
// Made for it (acrobot 81646): #327, order_01MAMS8FFBGRJWBPJT4SZ4DPMM, invoice TESZT-2026-6241A009. murena takes a picture of it first.
// The parcel's lock is checked on the page only: a call that got through would ask the carrier for a label.
import { browser, run, api, apiLogin, WEB } from "./kozos.mjs";

const textOf = async (loc) => (await loc.innerText().catch(() => "")).replace(/\s+/g, " ");
const id = process.argv[2] ?? "";
if (!/^order_[A-Z0-9]+$/.test(id)) throw new Error("order_...");
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const { shot, check, finish } = run(`/home/marveen/marveen/agents/barracuda/szamla-ui/futasok/${stamp}-19`);
await apiLogin();
console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
if ((await api("GET", "/billing/issue-mode")).body?.testIssuer !== true) throw new Error("the issuer is not the stub");
const detail = async () => (await api("GET", `/webshop-orders/${id}`)).body;
const visible = (page, name) => page.getByRole("button", { name }).first().isVisible().catch(() => false);
const open = async (page) => {
  await page.goto(`${WEB}/webshop/rendelesek/${id}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Számla", exact: true }).first().waitFor({ timeout: 30000 });
};
const { b, page } = await browser();
try {
  const o = await detail();
  if (o?.status?.cancelled !== true && o?.cancelled !== true) throw new Error(`the order does not read as cancelled (${JSON.stringify(o?.status).slice(0, 200)}): nothing done`);
  if (o.invoice?.status !== "ISSUED") throw new Error("the order has no issued invoice: nothing done");
  await open(page);
  const main = await textOf(page.locator("main"));
  check("19.1 a lemondott rendelés lapja „Lemondva”, és nem kínál státuszt, csomagot, új számlát (#3731)", /Lemondva/.test(main) && !(await visible(page, "Státusz módosítása")) && !(await visible(page, /Csomag (feladása|létrehozása)/)) && !(await visible(page, "Számla kiállítása")), `üzleti státusz: ${o.status.code}`);
  await shot(page, "19-lemondott");
  const move = await api("POST", `/webshop-orders/${id}/status`, { status: "stocking", notifyCustomer: false });
  check("19.2 a szerver sem lépteti a státuszt: 409 (#3731)", move.status === 409 && (await detail()).status.code === o.status.code, `HTTP ${move.status}: ${String(move.body?.message ?? "").slice(0, 160)}`);
  // the storno, from the order's own link
  await page.getByRole("link", { name: /Megnyitás a Számlázásban/ }).first().click({ timeout: 30000 });
  await page.waitForURL((u) => /\/penzugy\/szamlazas\//.test(u.pathname));
  await page.getByRole("heading", { name: "Tételek" }).first().waitFor({ timeout: 30000 });
  const storno = page.getByRole("button", { name: "Sztornó", exact: true });
  if (!(await storno.isVisible().catch(() => false))) await page.getByRole("button", { name: "Továbbiak" }).click();
  await storno.click();
  await page.getByRole("button", { name: "Sztornózom" }).click();
  const done = await page.getByText(/Sztornózva/).first().waitFor({ timeout: 90000 }).then(() => true, () => false);
  const doc = (await api("GET", `/billing/documents/${encodeURIComponent(o.invoice.id)}`)).body;
  check("19.4 a lemondott rendelés számlája sztornózható, a rendelés lapjáról elérve", done && !!doc?.cancellation, `${doc?.documentNumber}, ${doc?.status}`);
  await shot(page, "19-sztorno");
  await open(page);
  check("19.5 sztornó után a lemondott rendelés nem kínál új számlát", /Lemondva/.test(await textOf(page.locator("main"))) && !(await visible(page, "Számla kiállítása")));
  await shot(page, "19-sztorno-utan");
  // only now is it the cancellation that refuses: while the invoice is live, the answer is „már ki van állítva”
  const summary = await api("POST", `/webshop-orders/${id}/invoice/summary`, {});
  check("19.3 sztornó után a szerver a LEMONDÁS miatt nem készít elő új számlát (#3731)", summary.status === 409 && /le van mondva/.test(summary.body?.message ?? ""), `HTTP ${summary.status}: ${String(summary.body?.message ?? "").slice(0, 160)}`);
} catch (e) {
  check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
  await shot(page, "hiba").catch(() => undefined);
}
await b.close();
process.exit(finish());
