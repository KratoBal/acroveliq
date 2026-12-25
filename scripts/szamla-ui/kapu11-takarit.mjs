// Gate housekeeping (steps 11 and 21): the gate's OWN test partners on the TEST OS (display name starting "Kapu11 " or "Kapu21 ") lose
// their tax number, so a fixed test tax number matches only the run's fresh partner, and no generated number (which may be a real
// taxpayer's) stays on them. Kapu21 since 2026-12-25: the second order of lepes21-elokeszit.mjs matched the first one's partner (409).
// Touches nothing else. Prints counts only, never tax numbers or names of others. Usage: node kapu11-takarit.mjs
import { api, apiLogin } from "./kozos.mjs";

export async function takarit() {
  const rows = [];
  // every page is read before the first write (a write moves a row to another page), and a list that cannot be read is an error, not "none"
  for (const own of ["Kapu11", "Kapu21"]) {
    for (let page = 1, pages = 1; page <= pages; page++) {
      const found = await api("GET", `/customers?search=${encodeURIComponent(own)}&status=ALL&pageSize=100&page=${page}`);
      pages = found.body?.pagination?.totalPages;
      if (found.status !== 200 || !Array.isArray(found.body?.items) || typeof pages !== "number") throw new Error(`the list of the gate's partners: HTTP ${found.status}`);
      rows.push(...found.body.items.filter((r) => (r.displayName ?? "").startsWith(own)));
    }
  }
  let cleared = 0;
  let failed = 0;
  for (const row of rows.filter((r) => r.taxNumber)) {
    const full = (await api("GET", `/customers/${row.id}`)).body;
    if (!full?.taxNumber) { failed++; continue; }
    const r = await api("PATCH", `/customers/${row.id}`, { taxNumber: null, expectedUpdatedAt: full.updatedAt });
    if (r.status >= 200 && r.status < 300) cleared++;
    else failed++;
  }
  return { partners: rows.length, cleared, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await apiLogin();
  console.log(JSON.stringify(await takarit()));
}
