// (16) THE WEBSHOP ORDER'S INVOICE: the line's unit (#3653), and a new invoice from the order page after a storno (#3652). TEST OS only.
// In the gate it runs right after step 11, on that step's order A. Standalone:
//   node lepes16.mjs "Kapu11A Kft 214238"    the company of an order that step 11 of THIS gate invoiced
import { browser, run, api, apiLogin, WEB } from "./kozos.mjs";
const read = async (id) => (await api("GET", `/billing/documents/${encodeURIComponent(id)}`)).body;

export async function lepes16({ page, check, shot, company }) {
  if (!/^Kapu11A Kft \d{6}$/.test(company)) throw new Error("only the gate's own order: \"Kapu11A Kft <stamp>\"");
  if ((await api("GET", "/billing/issue-mode")).body?.testIssuer !== true) throw new Error("the issuer is not the stub");
  const issueWindow = () => page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first();
  // the gate's own order by its unique test e-mail; its invoice comes from the order's own data
  const email = `kapu11a.${company.slice(-6)}@example.test`;
  const orders = (await api("GET", "/webshop-orders")).body, order = (orders?.items ?? orders?.orders ?? []).find((o) => o.customer?.email === email);
  if (!order) throw new Error(`no order for ${email}: ${JSON.stringify(orders).slice(0, 200)}`);
  const orderId = order.id, invoiceId = (await api("GET", `/webshop-orders/${orderId}`)).body?.invoice?.id;
  if (!invoiceId) throw new Error("the order has no invoice");
  const first = await read(invoiceId);
  if (!JSON.stringify(first).includes(company)) throw new Error("not this gate's invoice");
  const goods = (d) => d.lines.map((l) => `${l.description?.slice(0, 40)} | ${l.quantity} ${l.unit} | ${l.stockOutcome}`);
  console.log("  első számla", first.documentNumber, first.status, orderId, JSON.stringify(goods(first)));
  // the unit against the product's own unit in the OS
  const unitOf = async (sku) => {
    for (const it of (await api("GET", `/products?search=${encodeURIComponent(sku)}&pageSize=20`)).body?.items ?? []) {
      const v = (await api("GET", `/products/${it.id}`)).body?.variants?.find((x) => x.sku === sku);
      if (v) return v.unit;
    }
    return null;
  };
  const rows = [];
  for (const [sku, name] of [["23103kim", /d-tox/i], ["faunacrml", /chrom cr/i]]) rows.push({ sku, os: await unitOf(sku), line: first.lines.find((l) => name.test(l.description ?? "")) });
  // one of the two has to be sold by something else than a piece, or a "db" written into the code would pass
  check("16.1 a webshop-számla sorai a termék OS-beli egységét írják, a „10 ml” egységűé is (#3653)", rows.every((r) => r.line && r.os && r.line.unit === r.os) && rows.some((r) => r.os !== "db"), rows.map((r) => `${r.sku}: számlán ${Number(r.line?.quantity)} „${r.line?.unit}”, OS „${r.os}”`).join("; "));
  // storno on the invoice's page
  await page.goto(`${WEB}/penzugy/szamlazas/${encodeURIComponent(first.id)}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 2, name: "Kapcsolódó bizonylatok" }).waitFor().catch(() => undefined);
  let storno = page.getByRole("button", { name: "Sztornó", exact: true });
  if (!(await storno.isVisible().catch(() => false))) { await page.getByRole("button", { name: "Továbbiak" }).click(); storno = page.getByRole("button", { name: "Sztornó", exact: true }); }
  await storno.click();
  await page.getByRole("button", { name: "Sztornózom" }).click();
  check("16.2 a webshop-számla sztornózva", await page.getByText(/Sztornózva/).first().waitFor({ timeout: 90000 }).then(() => true, () => false));
  // the order page: the storno'd one is named, and a new invoice is offered
  await page.goto(`${WEB}/webshop/rendelesek/${orderId}`, { waitUntil: "domcontentloaded" });
  const note = page.getByTestId("webshop-cancelled-invoice"), noted = await note.waitFor({ timeout: 30000 }).then(() => true, () => false);
  const again = page.getByRole("button", { name: "Számla kiállítása" }).first(), offered = await again.isVisible().catch(() => false);
  check("16.3 a rendelés lapja megnevezi a sztornózott számlát, és újat kínál (#3652)", noted && offered && (await note.innerText()).includes(first.documentNumber), noted ? (await note.innerText()).replace(/\s+/g, " ") : "nincs mondat");
  await shot(page, "16-rendeles-sztorno-utan");
  await again.click();
  const dialog = issueWindow(), ok = dialog.getByRole("button", { name: /^(Kiállítom|Elküldöm)/ }).first();
  await ok.waitFor();
  for (let i = 0; i < 30 && !(await ok.isEnabled()); i++) await page.waitForTimeout(1000);
  await shot(page, "16-uj-szamla-ablak");
  const call = page.waitForResponse((r) => r.request().method() === "POST" && /\/webshop-orders\/[^/]+\/invoice$/.test(new URL(r.url()).pathname), { timeout: 120000 });
  await ok.click();
  const status = (await call).status();
  await page.waitForTimeout(3000);
  await page.goto(`${WEB}/webshop/rendelesek/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: /Megnyitás a Számlázásban/ }).or(page.getByRole("button", { name: /Megnyitás a Számlázásban/ })).first().click({ timeout: 30000 });
  await page.waitForURL((u) => /\/penzugy\/szamlazas\//.test(u.pathname));
  const second = await read(decodeURIComponent(new URL(page.url()).pathname.split("/")[3]));
  console.log("  új számla", second.documentNumber, second.status, JSON.stringify(goods(second)));
  check("16.4 az új számla kiállt, másik bizonylat, ugyanazokkal a sorokkal és összeggel", second.status === "ISSUED" && second.id !== first.id && second.documentNumber !== first.documentNumber && second.totals.grossAmount === first.totals.grossAmount && JSON.stringify(goods(second)) === JSON.stringify(goods(first)), `HTTP ${status}; ${first.documentNumber} -> ${second.documentNumber}, bruttó ${first.totals.grossAmount} -> ${second.totals.grossAmount}`);
  // the order has a live invoice again: no third one
  await page.goto(`${WEB}/webshop/rendelesek/${orderId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: /Megnyitás a Számlázásban/ }).or(page.getByRole("button", { name: /Megnyitás a Számlázásban/ })).first().waitFor({ timeout: 30000 });
  check("16.5 az új számla után a rendelés nem kínál harmadikat", !(await page.getByRole("button", { name: "Számla kiállítása" }).first().isVisible().catch(() => false)));
  await shot(page, "16-rendeles-uj-szamlaval");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  const { shot, check, finish } = run(`/home/marveen/marveen/agents/barracuda/szamla-ui/futasok/${stamp}-16`);
  await apiLogin();
  console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
  const { b, page } = await browser();
  try {
    await lepes16({ page, check, shot, company: process.argv[2] ?? "" });
  } catch (e) {
    check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
    await shot(page, "hiba").catch(() => undefined);
  }
  await b.close();
  process.exit(finish());
}
