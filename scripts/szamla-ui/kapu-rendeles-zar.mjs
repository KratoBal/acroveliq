// Gate housekeeping (acrobot 82034): the gate's OWN earlier test orders (steps 11 and 17) on the TEST OS go to "Sikertelenül lezárt",
// WITHOUT notifying the buyer. The webshop cancels the order first, so its stock reservation is freed. There is no way back.
// Every full gate run starts with it; its failure is a line of the run, never a red one.
//   node kapu-rendeles-zar.mjs            only lists what it would close
//   node kapu-rendeles-zar.mjs --egy      closes ONE (the oldest) and reads it back
//   node kapu-rendeles-zar.mjs --mind     closes all of them
// Never touched: step 21's orders (kapu21, acrobot cancels those), an order cancelled in the shop (step 19 needs it that way), an order
// with captured money (the close would refund it), an order younger than 3 hours (it may belong to a run still going).
import { api, apiLogin, API, WEB } from "./kozos.mjs";

const TEST_API = "https://api-staging.acropora.hu";
const TEST_WEB = "https://staging.acropora.hu";
// the mark is a time (orders before 2026-12-26) or a day and a time (seedOf in kozos.mjs)
export const OWN = /^(?:kapu11a|kapu11b|kapu17)\.(?:\d{6}|\d{12})@example\.test$/;
const ENDED = new Set(["closed", "closed_unsuccessfully"]);
const MIN_AGE_MS = 3 * 3600000;

/**
 * The open orders. A cut list (more orders than the OS reads: until the shop knows the open view, commerce #1342, the OS reads all of them) is
 * no reason to close none: every order is read by itself before the write. What the cut hides is said, not passed over.
 */
const openOrders = async () => {
  const items = [];
  for (let page = 1; ; page++) {
    const r = await api("GET", `/webshop-orders?view=open&pageSize=100&page=${page}`);
    if (r.status !== 200 || !Array.isArray(r.body?.items)) throw new Error(`order list HTTP ${r.status}`);
    items.push(...r.body.items);
    if (!r.body.items.length || items.length >= r.body.total) return { items, truncated: r.body.truncated === true };
  }
};

/** @param {{ mode: "list" | "one" | "all" }} options */
export async function zarKorabbiakat({ mode }) {
  if (API !== TEST_API || WEB !== TEST_WEB) throw new Error("test OS only");
  if ((await api("GET", "/billing/issue-mode")).body?.testIssuer !== true) throw new Error("the issuer is not the stub");
  const { items, truncated } = await openOrders();
  const own = items.filter((o) => OWN.test(o.customer?.email ?? ""));
  const result = { truncated, own: own.length, ended: 0, cancelled: 0, young: 0, paid: 0, open: 0, closed: [], failed: [] };
  const open = [];
  for (const o of own) {
    if (ENDED.has(o.status?.code)) result.ended++;
    else if (o.cancelled) result.cancelled++;
    else if (!(Date.now() - Date.parse(o.createdAt) >= MIN_AGE_MS)) result.young++;
    else open.push(o);
  }
  open.sort((a, b) => a.displayId - b.displayId);
  result.open = open.length;
  result.openIds = open.map((o) => `#${o.displayId}`);
  if (mode === "list") return result;
  for (const o of open) {
    if (mode === "one" && result.closed.length + result.failed.length > 0) break;
    // read again right before the write: the e-mail and the money from the order itself, not from the list
    const d = (await api("GET", `/webshop-orders/${o.id}`)).body;
    if (!OWN.test(d?.customer?.email ?? "")) { result.failed.push(`#${o.displayId}: unreadable`); continue; }
    if (typeof d.payment?.captured !== "number") { result.failed.push(`#${o.displayId}: captured amount unreadable`); continue; }
    if (d.payment.captured > 0) { result.paid++; continue; }
    const r = await api("POST", `/webshop-orders/${o.id}/status`, { status: "closed_unsuccessfully", notifyCustomer: false });
    const after = r.status < 300 ? (await api("GET", `/webshop-orders/${o.id}`)).body : null;
    if (after?.status?.code === "closed_unsuccessfully") result.closed.push({ order: `#${o.displayId}`, id: o.id, from: o.status.code, mail: r.body?.mail ?? null });
    else result.failed.push(`#${o.displayId}: HTTP ${r.status} ${String(r.body?.message ?? "").slice(0, 160)}`);
  }
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = process.argv[2];
  const mode = { undefined: "list", "--egy": "one", "--mind": "all" }[String(flag)];
  if (!mode) throw new Error("--egy or --mind");
  await apiLogin();
  console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}`);
  const r = await zarKorabbiakat({ mode });
  console.log(JSON.stringify(r, null, 1));
  console.log(`lezárva: ${r.closed.length}, nem sikerült: ${r.failed.length}`);
  process.exit(r.failed.length ? 1 : 0);
}
