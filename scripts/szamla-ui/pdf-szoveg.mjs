// Read-only: extracts a PDF's text with pdfjs (nautilus's install) and reports whether given phrases occur in it.
// Usage: node pdf-szoveg.mjs <file.pdf> <phrase> [<phrase> ...]   Prints found / not found per phrase, never the document text.
import { readFileSync } from "node:fs";

const PDFJS = "/home/marveen/marveen/agents/nautilus/acropora-os/node_modules/.pnpm/pdfjs-dist@6.2.108/node_modules/pdfjs-dist/legacy/build/pdf.mjs";

/** The PDF's text, page by page, items joined with spaces, whitespace collapsed. */
export async function pdfText(buffer) {
  const pdfjs = await import(PDFJS);
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((item) => item.str ?? "").join(" "));
  }
  await task.destroy();
  return pages.join("\n").replace(/\s+/g, " ");
}

/** Does the phrase occur, whitespace-insensitively (a PDF may split a phrase into several text items)? */
export async function pdfHas(buffer, phrase) {
  const squash = (s) => s.replace(/\s+/g, "");
  return squash(await pdfText(buffer)).includes(squash(phrase));
}

if (process.argv[1]?.endsWith("pdf-szoveg.mjs")) {
  const [file, ...phrases] = process.argv.slice(2);
  const buffer = readFileSync(file);
  for (const p of phrases) console.log(`${(await pdfHas(buffer, p)) ? "MEGVAN" : "NINCS"}: ${p}`);
}
