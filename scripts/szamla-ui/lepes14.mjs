// Gate step 14 (acrobot 78850): #3627, the invoice number label split by the PDF cell separator ("Invoice | # | 73645128").
// The fixed sample goes to the TEST OS's "PDF csatolása" on an incoming invoice with ANOTHER number, WITHOUT the confirmation: the OS
// reads the PDF and answers 409 with the number it found. Nothing is stored (measured in 14.3), so the step can run any time.
// Before #3627 the answer was PDF_NUMBER_UNVERIFIED (no number found): calibrated in minta-3627-regi-kod.mjs.
import { api, apiUpload } from "./kozos.mjs";
import { SZAM, HIVATKOZOTT, sajat, hivatkozott } from "./minta-3627.mjs";

export async function lepes14({ check }) {
  const list = (await api("GET", "/billing/incoming-documents?pageSize=100")).body?.items ?? [];
  const compact = (s) => String(s ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  // a stored row (no "mailbox:" or "purchase:" prefix) without a PDF, its number nothing like the sample's two
  const row = list.find((i) => !i.id.includes(":") && i.hasPdf === false && compact(i.documentNumber).length >= 6 && ![SZAM, HIVATKOZOTT].some((n) => n.includes(compact(i.documentNumber)) || compact(i.documentNumber).includes(n)));
  if (!row) { check("14.0 van PDF nélküli bejövő számla a teszten, amin a mintafájl mérhető", false, `${list.length} sor`); return; }
  const own = await apiUpload(`/billing/incoming-documents/${row.id}/pdf`, "kapu14-minta.pdf", sajat());
  check(`14.1 a cella-elválasztóval széteső „Invoice | # |” címkéből az OS kiolvassa a számot (${SZAM}, #3627)`, own.status === 409 && own.body?.code === "PDF_NUMBER_MISMATCH" && own.body?.foundNumber === SZAM, `HTTP ${own.status} ${own.body?.code ?? ""}, talált szám ${own.body?.foundNumber ?? "nincs"}, a sor száma ${row.documentNumber}`);
  const ref = await apiUpload(`/billing/incoming-documents/${row.id}/pdf`, "kapu14-hivatkozott.pdf", hivatkozott());
  check("14.2 a „Previous | Invoice | # |” hivatkozott számot nem veszi a dokumentum saját számának", ref.status === 409 && ref.body?.code === "PDF_NUMBER_UNVERIFIED" && !ref.body?.foundNumber, `HTTP ${ref.status} ${ref.body?.code ?? ""}, talált szám ${ref.body?.foundNumber ?? "nincs"}`);
  const after = (await api("GET", `/billing/incoming-documents/${row.id}`)).body;
  check("14.3 a minta nem tárolódott el: a soron továbbra sincs PDF", after?.hasPdf === false, `hasPdf ${after?.hasPdf}`);
}
