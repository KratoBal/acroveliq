// Setup of step 21 (acrobot 81949): the gate's own prepaid order on the TEST shop, its proforma, and the transfer recorded as received.
//   node lepes21-elokeszit.mjs              a new order
//   node lepes21-elokeszit.mjs order_...    goes on with an order this script made (its e-mail is kapu21.<stamp>@example.test)
// After it acrobot cancels the order in the test Medusa admin, then `node lepes21.mjs order_...`. The setup goes through the API: it is
// not what the step measures. One letter (the proforma) goes to the test collector, to an @example.test address; and the test OS tells its
// own "Webshop befizetés-felelős" users that a transfer came in, as at every recorded transfer.
import { randomUUID } from "node:crypto";
import { browser, api, apiLogin } from "./kozos.mjs";
import { placeOrder, TAX_A } from "./lepes11.mjs";
import { takarit } from "./kapu11-takarit.mjs";

const seed = new Date().toISOString().replace(/[-:]/g, "").slice(9, 15);
const must = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
await apiLogin();
console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
if (must(await api("GET", "/billing/issue-mode"), "mode").testIssuer !== true) throw new Error("the issuer is not the stub");
// the collector must be where the proforma's letter lands: it took a letter in the last 7 days
const since = new Date(Date.now() - 7 * 86400000).toISOString();
if (!(must(await api("GET", `/notifications/test-mails?since=${encodeURIComponent(since)}&limit=1`), "collector").items ?? []).length) throw new Error("the test mail collector took nothing in 7 days: nothing is sent");
let id = process.argv[2];
if (id && !/^order_[A-Z0-9]+$/.test(id)) throw new Error("order_...");
if (!id) {
  const clean = await takarit();
  if (clean.failed) throw new Error(`the earlier Kapu11 partners' tax number could not be cleared (${clean.failed})`);
  const { b } = await browser();
  try {
    id = await placeOrder(b, { company: `Kapu21 Kft ${seed}`, tax: TAX_A, email: `kapu21.${seed}@example.test`, shipping: /MPL házhoz/i, payment: /^Előre utalás/ });
  } finally {
    await b.close();
  }
}
let o = must(await api("GET", `/webshop-orders/${id}`), "order");
if (!/^kapu21\.\d{6}@example\.test$/.test(o.customer?.email ?? "")) throw new Error("not an order of this script: nothing done");
console.log(`rendelés #${o.displayId} ${id}`);
if (o.proforma?.status !== "ISSUED") {
  // the window's values first, then the send with them, as the page does
  const s = must(await api("POST", `/webshop-orders/${id}/proforma/summary`, {}), "proforma summary");
  o = must(await api("POST", `/webshop-orders/${id}/proforma`, { issueDate: s.issueDate, fulfillmentDate: s.fulfillmentDate, dueDate: s.dueDate ?? null, fingerprint: s.fingerprint, grossAmount: s.grossAmount, requestId: randomUUID(), mode: "SEND" }), "proforma");
}
console.log(`díjbekérő ${o.proforma?.number} ${o.proforma?.status}`);
if (!o.transferReceipt) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(new Date());
  o = must(await api("POST", `/webshop-orders/${id}/transfer-received`, { receivedOn: today, reference: `KAPU21-${seed}` }), "transfer-received");
}
console.log(`#${o.displayId} ${id} | végösszeg ${o.totals.total} | fizetés ${o.payment?.method} ${o.payment?.state}, levonva ${o.payment?.captured} | beérkezés ${JSON.stringify(o.transferReceipt).slice(0, 200)}`);
if (o.payment?.state !== "CAPTURED") { console.log("PIROS: a webshop oldalán nem kifizetett, így lemondva nem ezt az esetet mérné"); process.exit(1); }
console.log("KÉSZ: a teszt Medusa adminban lemondható");
