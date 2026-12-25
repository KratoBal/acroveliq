// Gate step 13 (acrobot 78850): #3631, the webshop card (Stripe) invoices the daily run marks paid from the Stripe settlement.
// TEST OS, STRIPE_MARK_PAID=dry: the source's own code plans on the test shop's real test-mode Stripe settlement; nothing is written
// to Számlázz.hu. The expected list is computed HERE from the settlement lines and the billing list, not taken from the OS's plan.
// Not measured here: the write itself (auto). The writer calls the real Számlázz.hu client even on the stub test OS, so the gate
// never starts a run while ANY source stands on `auto` or `live`.
import { WEB, api } from "./kozos.mjs";

const PAYMENT = ["charge", "payment"];
const REFUND = ["refund", "payment_refund"];
const budapestDay = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const key = (m) => `${m.invoiceNumber} | ${Number(m.amount)} Ft | ${m.date} | ${m.sourceRef}`;

/** What must be marked: `lines` are the settlement's lines, `invoices` maps an invoice number to its billing list row. */
export function elvart(lines, invoices) {
  const refunded = new Set(lines.filter((l) => REFUND.includes(l.type)).map((l) => l.paymentIntentId).filter(Boolean));
  const resolved = lines.filter((l) => PAYMENT.includes(l.type) && l.status === "RESOLVED");
  const named = new Map();
  for (const l of resolved) for (const n of new Set(l.invoiceNumbers)) named.set(n, (named.get(n) ?? 0) + 1);
  const marks = [];
  for (const l of resolved) {
    const numbers = [...new Set(l.invoiceNumbers)];
    const rows = numbers.map((n) => invoices.get(n));
    if (!numbers.length || refunded.has(l.paymentIntentId) || l.currency.toLowerCase() !== "huf") continue;
    if (rows.some((r) => !r || r.status !== "ISSUED" || r.cancelled || r.documentType !== "INVOICE")) continue;
    if (numbers.some((n) => named.get(n) > 1)) continue;
    if (rows.reduce((s, r) => s + Number(r.grossAmount), 0) !== Math.abs(Number(l.amount))) continue;
    numbers.forEach((n, i) => marks.push({ invoiceNumber: n, amount: rows[i].grossAmount, date: budapestDay(l.stripeCreatedAt), sourceRef: l.stripeTransactionId }));
  }
  return marks;
}

/** The two lists as sets: what is missing from the plan, and what is in it without a reason. */
export function osszevet(expected, planned) {
  const e = new Set(expected.map(key));
  const p = new Set(planned.map(key));
  return { missing: [...e].filter((k) => !p.has(k)), extra: [...p].filter((k) => !e.has(k)), doubled: planned.length - p.size };
}

async function settlement() {
  const list = await api("GET", "/integrations/stripe/payouts?pageSize=100");
  const payouts = Array.isArray(list.body) ? list.body : list.body?.items ?? list.body?.payouts;
  if (!Array.isArray(payouts)) throw new Error(`13: a Stripe elszámolás nem olvasható (HTTP ${list.status})`);
  const lines = [];
  for (const p of payouts) lines.push(...((await api("GET", `/integrations/stripe/payouts/${p.id}`)).body?.lines ?? []));
  const invoices = new Map();
  for (const n of new Set(lines.flatMap((l) => l.invoiceNumbers ?? []))) {
    const r = await api("GET", `/billing/documents?q=${encodeURIComponent(n)}`);
    const row = (r.body?.items ?? []).find((i) => i.documentNumber === n);
    if (row) invoices.set(n, row);
  }
  return { payouts: payouts.length, lines, invoices };
}

export async function lepes13({ page, check, shot }) {
  const { payouts, lines, invoices } = await settlement();
  const expected = elvart(lines, invoices);
  // without a payable case an empty plan would look right: that run proves nothing, so it is red
  check("13.0 van mérhető eset: a teszt Stripe elszámolásban legalább egy kártyás fizetés, élő, pontosan egyező számlával", expected.length > 0, `${payouts} kifizetés, ${lines.length} sor; elvárt jelölés: ${expected.map(key).join("; ") || "nincs"}`);
  const status = (await api("GET", "/billing/paid-marks/status")).body;
  const modes = (status?.sources ?? []).map((s) => `${s.source}=${s.mode}`).join(", ");
  const writing = (status?.sources ?? []).filter((s) => s.mode === "auto" || s.mode === "live");
  const dry = status?.sources?.find((s) => s.source === "STRIPE")?.mode === "dry";
  const safe = check("13.1 a teszt OS-en a STRIPE forrás PRÓBA állásban (dry), és egyik forrás sem ír", dry && writing.length === 0, modes);
  if (!safe) {
    check("13.2 a próba-futás terve betűre az elvárt lista: számlaszám, bruttó, budapesti nap, Stripe-tétel (#3631)", false, "nem futtatható (13.1 piros)");
    return;
  }
  const startedAt = Date.now();
  const run = await api("POST", "/billing/paid-marks/run", { allTime: true });
  let row = null;
  for (let i = 0; i < 40 && !row; i++) {
    await page.waitForTimeout(1500);
    const latest = (await api("GET", "/billing/paid-marks/latest")).body ?? [];
    row = latest.find((r) => r.source === "STRIPE" && r.finishedAt && Date.parse(r.startedAt) >= startedAt - 60000) ?? null;
  }
  const planned = row?.planned ?? [];
  const diff = osszevet(expected, planned);
  check("13.2 a próba-futás terve betűre az elvárt lista: számlaszám, bruttó, budapesti nap, Stripe-tétel (#3631)", !!row && !row.errorCode && diff.missing.length === 0 && diff.extra.length === 0 && diff.doubled === 0, `HTTP ${run.status} ${run.body?.status ?? ""}; terv ${planned.length}, hiányzik: ${diff.missing.join("; ") || "semmi"}, fölös: ${diff.extra.join("; ") || "semmi"}${row?.errorCode ? "; hiba " + row.errorCode : ""}`);
  const refundedIntents = new Set(lines.filter((l) => REFUND.includes(l.type)).map((l) => l.paymentIntentId));
  const refundedInvoices = new Set(lines.filter((l) => refundedIntents.has(l.paymentIntentId)).flatMap((l) => l.invoiceNumbers ?? []));
  const wrong = planned.filter((m) => refundedInvoices.has(m.invoiceNumber));
  check("13.3 visszatérített kártyás fizetés számlája nincs a tervben", !!row && refundedInvoices.size > 0 && wrong.length === 0, `visszatérített fizetéshez tartozó számla: ${refundedInvoices.size}, ebből a tervben: ${wrong.length}`);
  check("13.4 a futás semmit nem írt (dry, beírva 0)", row?.mode === "dry" && (row?.writtenCount ?? 0) === 0, `mód ${row?.mode ?? "?"}, beírva ${row?.writtenCount ?? "?"}`);
  await page.goto(`${WEB}/penzugy/napi-jeloles`, { waitUntil: "domcontentloaded" });
  const first = expected[0]?.invoiceNumber ?? "???";
  const seen = await page.getByText(first).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
  const text = await page.locator("main").innerText().catch(() => "");
  check("13.5 a Napi jelölés lapon a „Stripe kártyás fizetés” forrás és a tervezett számla látszik", seen && /Stripe kártyás fizetés/.test(text), first);
  await shot(page, "13-napi-jeloles");
}
