// THE FIXED SAMPLE PDFs OF GATE STEP 14 (#3627): made-up invoices, one word per text item, so the OS's reader joins the cells with
// " | " and the label arrives split ("Invoice | # | 73645128"), as the measured ECAMM invoice did. Built by hand, no library: the
// bytes are the same on every run.
import { writeFileSync } from "node:fs";

const escape = (s) => s.replace(/[\\()]/g, "\\$&");

/** One page; `rows` are lines of cells, every cell its own text item at its own x. */
export function minta(rows) {
  const ops = rows
    .flatMap((cells, r) => cells.map((cell, c) => `BT /F1 11 Tf 1 0 0 1 ${50 + c * 90} ${760 - r * 24} Tm (${escape(cell)}) Tj ET`))
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export const SZAM = "73645128";
export const HIVATKOZOTT = "91827364";
/** The document's own number, its label split by the cell separator. */
export const sajat = () => minta([
  ["Kapu", "Sample", "Network", "Invoice"],
  ["1", "Main", "St", "Invoice", "#", SZAM],
  ["United", "States", "Terms", "On-Receipt"],
  ["Total", "$10.00"],
]);
/** Only a REFERENCED invoice's number, split the same way: it must never be read as the document's own. */
export const hivatkozott = () => minta([
  ["Kapu", "Sample", "Network"],
  ["Previous", "Invoice", "#", HIVATKOZOTT],
  ["Total", "$10.00"],
]);

if (process.argv[1]?.endsWith("minta-3627.mjs")) {
  const dir = process.argv[2];
  writeFileSync(`${dir}/sajat.pdf`, sajat());
  writeFileSync(`${dir}/hivatkozott.pdf`, hivatkozott());
}
