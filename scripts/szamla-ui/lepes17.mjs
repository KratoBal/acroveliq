// (17) ONE PRESS, ONE LETTER (#3675, #3678, #3683): the order page's proforma send on a prepaid order of the gate's own. TEST OS only.
//   node lepes17.mjs               the gate step
//   node lepes17.mjs --kalibral    CALIBRATION: the repeated requests lose their `requestId` and `mode`, as a page before #3675 sent
//                                  them (the server serves such a page as before). 17.3 and 17.5 MUST turn red; the others stay green.
// Letters are counted in the test OS's own collector, by the proforma's PDF name. The buyer is @example.test, so no letter has a real
// addressee. NOT measured: "we do not know" (MAIL_OUTCOME_UNKNOWN, #3677, #3683) and a failed send: the collector always answers.
import { randomUUID } from "node:crypto";
import { browser, run, api, apiLogin, WEB } from "./kozos.mjs";
import { placeOrder, TAX_A } from "./lepes11.mjs";
import { takarit } from "./kapu11-takarit.mjs";

export async function lepes17({ b, page, check, shot, stamp, OLD_PAGE = false }) {
const seed = stamp.slice(-6);
if ((await api("GET", "/billing/issue-mode")).body?.testIssuer !== true) throw new Error("the issuer is not the stub");
// the collector must be the place letters land: it answers, and it took a letter in the last 7 days
const since7 = new Date(Date.now() - 7 * 86400000).toISOString();
const recent = await api("GET", `/notifications/test-mails?since=${encodeURIComponent(since7)}&limit=1`);
if (recent.status !== 200 || !(recent.body?.items ?? []).length) throw new Error(`the test mail collector took nothing in 7 days (HTTP ${recent.status}): no letter is sent`);

const startedAt = new Date(Date.now() - 60000).toISOString();
const seen = new Map();
async function letters(number) {
  const list = await api("GET", `/notifications/test-mails?since=${encodeURIComponent(startedAt)}&limit=200`);
  if (list.status !== 200) throw new Error(`collector HTTP ${list.status}`);
  if (list.body.items.length === 200) throw new Error("the collector list is full: the count would be cut");
  let n = 0;
  for (const m of list.body.items) {
    if (!m.attachmentCount) continue;
    if (!seen.has(m.id)) seen.set(m.id, ((await api("GET", `/notifications/test-mails/${m.id}`)).body?.attachments ?? []).map((a) => a.filename));
    if (seen.get(m.id).includes(`${number}.pdf`)) n++;
  }
  return n;
}

const ownRoute = (u) => /\/webshop-orders\/[^/]+\/proforma$/.test(u.pathname);
try {
  const clean = await takarit();
  if (clean.failed) throw new Error(`the earlier Kapu11 partners' tax number could not be cleared (${clean.failed})`);
  const orderId = await placeOrder(b, { company: `Kapu11P Kft ${seed}`, tax: TAX_A, email: `kapu17.${seed}@example.test`, shipping: /MPL házhoz/i, payment: /^Előre utalás/ });
  const orderNow = async () => (await api("GET", `/webshop-orders/${orderId}`)).body;
  // prepaid is offered with MPL shipping only (decision, acrobot 81628): the order is placed as a customer would place it
  console.log("  rendelés", orderId, "fizetés:", (await orderNow()).payment?.state ?? "?");

  // every proforma POST of the page is recorded; `drop` lets the server do its work and loses the answer; the old page sent no key
  const sent = [];
  let drop = false, stripKey = false;
  await page.route(ownRoute, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const body = JSON.parse(request.postData() ?? "{}");
    sent.push({ requestId: body.requestId, mode: body.mode });
    if (stripKey) { delete body.requestId; delete body.mode; }
    const response = await route.fetch({ postData: JSON.stringify(body), timeout: 120000 });
    sent.at(-1).status = response.status();
    return drop ? route.abort("failed") : route.fulfill({ response });
  });
  const settled = async (count) => { for (let i = 0; i < 120 && !(sent.length >= count && sent[count - 1].status); i++) await page.waitForTimeout(1000); await page.waitForTimeout(4000); };

  await page.goto(`${WEB}/webshop/rendelesek/${orderId}`, { waitUntil: "domcontentloaded" });
  // the first send, through the window
  await page.getByRole("button", { name: "Díjbekérő kiküldése" }).first().click({ timeout: 30000 });
  const dialog = page.getByTestId("billing-issue-confirm").or(page.getByRole("dialog")).first();
  const ok = dialog.getByRole("button", { name: "Díjbekérő kiküldése" }).first();
  await ok.waitFor();
  for (let i = 0; i < 30 && !(await ok.isEnabled()); i++) await page.waitForTimeout(1000);
  await shot(page, "17-elso-kuldes-ablak");
  await ok.click();
  await settled(1);
  const proforma = (await orderNow()).proforma;
  const number = proforma?.number;
  if (!number) throw new Error(`no proforma after the first send: HTTP ${sent[0]?.status}`);
  let before = 0, now = await letters(number);
  check("17.1 az első kiküldés: a díjbekérő kiállt, és EGY levél ment", proforma.status === "ISSUED" && now === 1, `${number}, HTTP ${sent[0].status}, levél ${now}`);
  if (now !== 1) throw new Error("not exactly one letter in the collector: nothing more is sent");

  const resend = async () => {
    await page.getByRole("button", { name: "Díjbekérő újraküldése" }).first().click({ timeout: 30000 });
    const d = page.getByRole("dialog").last();
    await d.getByRole("button", { name: "Díjbekérő újraküldése" }).click();
  };
  // a resend whose answer is lost: the letter went, the page says it failed
  before = now; drop = true;
  await resend(); await settled(2);
  drop = false; now = await letters(number);
  const alert = (await page.getByRole("alert").allInnerTexts()).join(" | ").replace(/\s+/g, " ").slice(0, 160);
  check("17.2 az újraküldés válasza elveszett: a levél kiment, a lap hibát mutat", sent[1]?.status === 200 && now - before === 1 && alert.length > 0, `szerver HTTP ${sent[1]?.status}, levél +${now - before}, a lapon: ${alert}`);
  await shot(page, "17-elveszett-valasz");
  // the person presses again: the same send, no second letter
  before = now; stripKey = OLD_PAGE;
  await resend(); await settled(3);
  stripKey = false; now = await letters(number);
  check("17.3 az ismételt nyomás UGYANAZ a kérés, és nem küld még egy levelet (#3675)", sent[2]?.status === 200 && !!sent[2].requestId && sent[2].requestId === sent[1].requestId && now === before, `kulcs azonos: ${sent[2]?.requestId === sent[1]?.requestId}, mód ${sent[2]?.mode}, HTTP ${sent[2]?.status}, levél +${now - before}`);
  // after a success the next press is meant: a new key and one more letter
  before = now;
  await resend(); await settled(4);
  now = await letters(number);
  check("17.4 a siker utáni újabb nyomás szándékos újraküldés: új kulcs, egy levél", sent[3]?.status === 200 && sent[3].requestId !== sent[2].requestId && now - before === 1, `HTTP ${sent[3]?.status}, levél +${now - before}`);
  // a stale page that still shows "first send": refused, nothing goes
  before = now;
  const stale = await api("POST", `/webshop-orders/${orderId}/proforma`, OLD_PAGE ? {} : { requestId: randomUUID(), mode: "SEND" });
  await page.waitForTimeout(3000);
  now = await letters(number);
  check("17.5 a régi állapotú lap „első küldése” a már kiment díjbekérőre 409, levél nem megy (#3675)", stale.status === 409 && now === before, `HTTP ${stale.status}, levél +${now - before}: ${String(stale.body?.message ?? "").slice(0, 140)}`);
  const after = (await orderNow()).proforma;
  check("17.6 végig EGY díjbekérő volt, ugyanazzal a számmal", after?.id === proforma.id && after.number === number, `${number} -> ${after?.number}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Díjbekérő újraküldése" }).first().waitFor({ timeout: 30000 }).catch(() => undefined);
  await shot(page, "17-vege");
} finally {
  await page.unroute(ownRoute).catch(() => undefined);
}
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const OLD_PAGE = process.argv.includes("--kalibral"), stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  const { shot, check, finish } = run(`/home/marveen/marveen/agents/barracuda/szamla-ui/futasok/${stamp}-17${OLD_PAGE ? "-kalibracio" : ""}`);
  await apiLogin();
  console.log(`teszt OS commit ${(await api("GET", "/health")).body?.application?.commit ?? "?"}${OLD_PAGE ? "; KALIBRÁCIÓ: 17.3 és 17.5 pirosat várunk" : ""}`);
  const { b, page } = await browser();
  try {
    await lepes17({ b, page, check, shot, stamp, OLD_PAGE });
  } catch (e) {
    check("futás", false, `${e.name}: ${String(e.message).split("\n")[0].slice(0, 300)}`);
    await shot(page, "hiba").catch(() => undefined);
  }
  await b.close();
  process.exit(finish());
}
