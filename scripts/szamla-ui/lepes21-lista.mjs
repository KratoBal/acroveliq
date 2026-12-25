// Read-only helper of step 21: orders of the TEST OS whose list state is REFUNDED, or whose bank transfer goes back.
//   node lepes21-lista.mjs            every order with REFUNDED / PARTIALLY_REFUNDED on the list, any status
//   node lepes21-lista.mjs 315 355    these order numbers
import { api, apiLogin } from "./kozos.mjs";
const want = process.argv.slice(2).map(Number);
await apiLogin();
console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
const items = [];
for (let page = 1; ; page++) {
  const r = await api("GET", `/webshop-orders?view=all&pageSize=100&page=${page}`);
  if (r.status !== 200) throw new Error(`list HTTP ${r.status}`);
  items.push(...r.body.items);
  if (!r.body.items.length || items.length >= r.body.total) break;
}
console.log(`rendelések: ${items.length}`);
for (const o of items.filter((i) => (want.length ? want.includes(i.displayId) : /REFUNDED/.test(i.payment.state ?? "")))) {
  const d = (await api("GET", `/webshop-orders/${o.id}`)).body;
  console.log(`#${o.displayId} ${o.id} | ${o.customer.email.split("@")[1]} | státusz ${o.status.code} ${o.status.label} lemondva ${o.cancelled ?? false} | ${o.payment.method} | lista ${o.payment.state}, transferReceived ${o.transferReceived} | lap ${d?.payment?.state} levonva ${d?.payment?.captured} vissza ${d?.payment?.refunded} | utalás ${JSON.stringify(d?.transferRefund ?? null)} | kézi ${JSON.stringify(d?.manualRefund ?? null).slice(0, 90)} | előzmény ${JSON.stringify((d?.history ?? []).map((h) => h.text)).slice(0, 300)}`);
}
