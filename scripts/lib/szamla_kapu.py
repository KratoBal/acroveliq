#!/usr/bin/env python3
"""ANSWERS: Does this Acropora OS release touch billing, and does the last billing UI gate run speak for it?

Used by scripts/eles-napi-felhozas.sh and szamla-kapu-ejjel.sh (card 8397a6af). Balazs's order (2026-12-16): every release that touches billing
goes out after a green run of the billing UI gate (scripts/szamla-ui/kapu.mjs). Nothing enforced it, and
several billing releases went live without a run between 12-23 and 12-25.

P is the live commit, S the one to release, G the commit of the gate's page (utolso-kapu.json).
  - P..S touches no billing file: the gate is not needed.
  - otherwise the page must be green, G must lie on P..S (or be S), and G..S must touch no billing file.
The page's `green` field decides, never the exit code of kapu.mjs: that is 1 on a green page too (step 9.3).
A missing, unreadable or malformed page is not green.

    szamla_kapu.py fajlok <compare.json>          the billing files of a GitHub compare answer, one per line
    szamla_kapu.py commitok <commits folder>      one line per commit that touches billing, oldest first
                                                  (<nnn>.json files: the answers of GET /repos/.../commits/<sha>)
    szamla_kapu.py lap <utolso-kapu.json>         first line: G if the page is green, or "-"; second line: its state in words
    szamla_kapu.py futas <utolso-kapu.json> <S> <ISO time the run was started>
                                                  what that run came to: zold | piros | mozdult (it measured another commit, or the
                                                  commit moved under it) | felbeszakadt (the page is not this run's, or has no end);
                                                  second line: the page in words, with the run's folder; third line: the red
                                                  steps that are no known fault of the test environment, or "-"
    exit 0: answered (an empty list is an answer); exit 2: the input cannot be judged, the reason on stderr.

The caller must stop on every exit code but 0.
"""
import json
import os
import re
import sys

# GitHub cuts the file list of a compare, and one page of a commit's, at 300: a full list may be a cut one. A list that
# compare_teljes.py took from git is whole, and says so ("files_from").
FILE_LIMIT = 300

# THE BILLING FILES OF KratoBal/acropora-os, IN THIS ONE PLACE. Each entry is the start of a path.
# HOW IT WAS MADE (2026-12-25, main eda69fcd4): the import edges were collected by a program, both ways: everything the billing,
# orders, pos, quotes, missing-invoices, maintenance-invoice and settlement code imports directly (from @acropora/types by the
# imported name), and everything that imports billing. Each edge is either in the list or in the exceptions below; a first list
# written from the folders alone had missed percent-text.ts, which prints the percent on the invoice line (barracuda on #566).
# Generous on purpose: an entry too many costs a gate run of eight minutes, a missing one lets an unmeasured billing change out.
#
# NOT IN IT, knowingly:
#   - auth, app.module and medusa.module, the assistant's page context, the web's API client and navigation: every screen stands on
#     them, so a fault there is not a billing fault, and nearly every change would ask for the gate
#   - the sorting and searching of lists (common/list-sort, common/search-words, lib/navigation, settings-list-search, products/
#     list-state): they choose which rows are shown, and touch no document
#   - the UNAS connection and import (imports/unas) and unas-variant.util: the old shop, which issues nothing here
#   - push notifications and the material requests of a project: a quote's hand-over calls them, no document is made of them
#   - packages/jev: it suggests which bank payment belongs to an incoming invoice, and a person accepts it
#   - the dashboard and the search: they only read billing rows to show them
#   - lib/api/attendance.ts and rentals.ts: they take only the file download helper from the billing client
#   - apps/api/src/documents: it reaches the documents through shared tables, and its clean-up leaves the billing ones alone
#   - pnpm-lock.yaml, though a PDF library's new version comes in there too: it moves with every dependency (acrobot's decision)
#   - packages/types/src/index.ts, which only re-exports: the file it names is in the same diff
BILLING = (
    # documents, issuing, payments, and what they are sent and stored with
    "apps/api/src/billing/",
    "apps/api/src/maintenance-invoice/",
    "apps/api/src/maintenance-package/",
    "apps/api/src/missing-invoices/",
    "apps/api/src/documents/pdf/",
    "apps/api/src/service-assets/document-store/",
    "apps/api/src/notifications/mail/",
    "apps/api/src/integrations/szamlazz/",
    "apps/api/src/integrations/webshop-invoice/",
    "apps/api/src/integrations/webshop-tax/",
    "apps/api/src/integrations/webshop-wallet/",
    "apps/api/src/integrations/nav/",
    "apps/api/src/integrations/vies/",
    "apps/api/src/integrations/ebiz/",
    "apps/api/src/integrations/simplepay/",
    "apps/api/src/integrations/stripe-settlement/",
    "apps/api/src/integrations/foxpost/",
    "apps/api/src/integrations/gls/",
    "apps/api/src/integrations/carriers/",
    "apps/api/src/integrations/google/",
    "apps/api/src/integrations/webshop-live-invoices.ts",
    "apps/api/src/knowledge-base/extraction/pdf-full-text.ts",
    "apps/api/src/service-drafts/ticket-mail/ticket-mail-message.ts",
    "apps/api/src/common/ip-rate-limit.ts",
    "apps/api/src/common/prisma-error.util.ts",
    # the shop: its orders and its prices
    "apps/api/src/integrations/medusa/medusa-admin.client.ts",
    "apps/api/src/integrations/medusa/medusa-connection.types.ts",
    "apps/api/src/integrations/medusa/medusa-credential.provider.ts",
    "apps/api/src/integrations/medusa/medusa-price-source.ts",
    "apps/api/src/integrations/medusa/medusa-pricing.policy.ts",
    "apps/api/src/integrations/medusa/medusa-publication.policy.ts",
    "apps/api/src/integrations/medusa/webshop-stock-gate.ts",
    # what a document is made from
    "apps/api/src/orders/",
    "apps/api/src/pos/",
    "apps/api/src/cash-registers/",
    "apps/api/src/quotes/",
    "apps/api/src/contracts/",
    "apps/api/src/completion-certificates/",
    "apps/api/src/purchasing/",
    "apps/api/src/customers/",
    "apps/api/src/partner-duplicates/",
    "apps/api/src/suppliers/",
    "apps/api/src/webshop-gift-cards/",
    "apps/api/src/webshop-coupons/",
    "apps/api/src/webshop-customer-discounts/",
    "apps/api/src/webshop-price-rules/",
    # the stock and the points a document moves
    "apps/api/src/inventory/",
    "apps/api/src/loyalty-",
    "apps/api/src/imports/unas/unas-points-amount.ts",
    "apps/api/src/common/inventory-movement-writer.ts",
    "apps/api/src/common/package-stock.ts",
    "apps/api/src/common/stock-item-writer.ts",
    "apps/api/src/common/stock-ledger.util.ts",
    "apps/api/src/common/unas-package-product.util.ts",
    "apps/api/src/common/warehouse.util.ts",
    "apps/api/src/common/webshop-stock-lock.ts",
    # its number, its day, its price, and two people issuing at once
    "apps/api/src/common/code-generator.util.ts",
    "apps/api/src/common/transaction-retry.util.ts",
    "apps/api/src/common/unique-code.util.ts",
    "apps/api/src/dashboard/budapest-day.ts",
    "apps/api/src/products/catalog-authority.ts",
    "apps/api/src/products/local-product-sku.ts",
    "apps/api/src/products/own-sale.ts",
    # the pages
    "apps/web/src/app/(shell)/penzugy/",
    "apps/web/src/app/(shell)/pos/",
    "apps/web/src/app/(shell)/ajanlatok/",
    "apps/web/src/app/(shell)/partnerek/",
    "apps/web/src/app/(shell)/vevok/",
    "apps/web/src/app/(shell)/raktar/",
    "apps/web/src/app/(shell)/keszlet-",
    "apps/web/src/app/(shell)/beszerzes/nav-szamlak/",
    "apps/web/src/app/(shell)/webshop/rendelesek/",
    "apps/web/src/app/(shell)/admin/integrations/szamlazz/",
    "apps/web/src/components/billing/",
    "apps/web/src/components/common/unsaved-changes-guard.tsx",
    "apps/web/src/components/contracts/",
    "apps/web/src/components/customers/",
    "apps/web/src/components/finance/",
    "apps/web/src/components/inventory/",
    "apps/web/src/components/partner-orders/",
    "apps/web/src/components/pilot/",
    "apps/web/src/components/pos/",
    "apps/web/src/components/purchasing/",
    "apps/web/src/components/quotes/",
    "apps/web/src/components/settings/mail-image-picker.tsx",
    "apps/web/src/components/suppliers/",
    "apps/web/src/components/vies/",
    "apps/web/src/components/webshop-orders/",
    "apps/web/src/components/webshop/webshop-orders-page.tsx",
    "apps/web/src/components/service-jobs/maintenance-invoice-",
    "apps/web/src/lib/api/bank-transfers.ts",
    "apps/web/src/lib/api/billing-documents.ts",
    "apps/web/src/lib/api/customers.ts",
    "apps/web/src/lib/api/due-invoices.ts",
    "apps/web/src/lib/api/feed-backfill.ts",
    "apps/web/src/lib/api/foxpost-settlements.ts",
    "apps/web/src/lib/api/gls-settlements.ts",
    "apps/web/src/lib/api/inventory.ts",
    "apps/web/src/lib/api/lost-answer.ts",
    "apps/web/src/lib/api/maintenance-invoice.ts",
    "apps/web/src/lib/api/missing-invoices.ts",
    "apps/web/src/lib/api/nav-",
    "apps/web/src/lib/api/paid-marks.ts",
    "apps/web/src/lib/api/partner-orders.ts",
    "apps/web/src/lib/api/pos.ts",
    "apps/web/src/lib/api/postal-code.ts",
    "apps/web/src/lib/api/products.ts",
    "apps/web/src/lib/api/public-quotes.ts",
    "apps/web/src/lib/api/purchasing.ts",
    "apps/web/src/lib/api/quotes.ts",
    "apps/web/src/lib/api/simplepay-settlements.ts",
    "apps/web/src/lib/api/stock-corrections.ts",
    "apps/web/src/lib/api/stripe-settlements.ts",
    "apps/web/src/lib/api/suppliers.ts",
    "apps/web/src/lib/api/szamlazz-connection.ts",
    "apps/web/src/lib/api/unas-orders.ts",
    "apps/web/src/lib/api/vies-vat.ts",
    "apps/web/src/lib/api/webshop-orders.ts",
    "apps/web/src/lib/format/",
    "apps/web/src/lib/integrations/connection-error-text.ts",
    # the shared packages
    "packages/database/prisma/schema.prisma",
    "packages/database/prisma/migrations/",
    "packages/database/src/database.ts",
    "packages/types/src/bank-transfer-pairing.ts",
    "packages/types/src/billing-",
    "packages/types/src/buyer-tax-number.ts",
    "packages/types/src/cash-registers.ts",
    "packages/types/src/company.ts",
    "packages/types/src/contract-billing.ts",
    "packages/types/src/customer-management.ts",
    "packages/types/src/due-invoices.ts",
    "packages/types/src/hu-tax-number.ts",
    "packages/types/src/integrations/foxpost-settlement.ts",
    "packages/types/src/integrations/gls-settlement.ts",
    "packages/types/src/integrations/nav-",
    "packages/types/src/integrations/simplepay-settlement.ts",
    "packages/types/src/integrations/stripe-settlement.ts",
    "packages/types/src/integrations/szamlazz-connection.ts",
    "packages/types/src/inventory",
    "packages/types/src/lost-answer.ts",
    "packages/types/src/loyalty-",
    "packages/types/src/mail-template.ts",
    "packages/types/src/maintenance-invoice.ts",
    "packages/types/src/missing-invoices.ts",
    "packages/types/src/number-format.ts",
    "packages/types/src/operations-report.ts",
    "packages/types/src/percent-text.ts",
    "packages/types/src/pos-",
    "packages/types/src/pos.ts",
    "packages/types/src/product-catalog.ts",
    "packages/types/src/quote-",
    "packages/types/src/quotes.ts",
    "packages/types/src/supplier-management.ts",
    "packages/types/src/vies-address.ts",
    "packages/types/src/webshop-gift-cards.ts",
    "packages/types/src/webshop-order-",
    "packages/types/src/webshop-orders.ts",
    "packages/ui/src/",
    "packages/rich-text/src/",
)

# never built into the api or the web image, so no gate run can say anything about them
NOT_SHIPPED = re.compile(r"\.(spec|test)\.tsx?$|\.md$")


class Unreadable(Exception):
    """The input cannot be judged: the release stops."""


def is_billing(path: str) -> bool:
    return path.startswith(BILLING) and not NOT_SHIPPED.search(path)


def billing_files(answer) -> list:
    """The billing files of a compare or a commit answer. A renamed file counts under its old name too."""
    files = answer.get("files") if isinstance(answer, dict) else None
    if not isinstance(files, list):
        raise Unreadable("no file list in the GitHub answer")
    if len(files) >= FILE_LIMIT and answer.get("files_from") != "git":
        raise Unreadable(f"{len(files)} files in the GitHub answer, which cuts the list at {FILE_LIMIT}")
    hits = []
    for f in files:
        if not isinstance(f, dict) or not isinstance(f.get("filename"), str):
            raise Unreadable("a file without a name in the GitHub answer")
        names = [f["filename"], f.get("previous_filename") or ""]
        if any(is_billing(n) for n in names):
            hits.append(f["filename"])
    return hits


def load(path: str):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as e:
        raise Unreadable(f"{os.path.basename(path)}: {type(e).__name__}") from e


def commit_lines(folder: str) -> list:
    """`<sha8> #<PR> <subject> :: <billing files>` per commit. A commit with a cut file list is named, not skipped."""
    out = []
    for name in sorted(os.listdir(folder)):
        answer = load(os.path.join(folder, name))
        sha = answer.get("sha") if isinstance(answer, dict) else None
        if not isinstance(sha, str):
            raise Unreadable(f"{name}: not a commit answer")
        subject = (answer.get("commit") or {}).get("message", "").split("\n")[0].strip()
        pr = re.search(r"^(.*?)\s*\((#\d+)\)$", subject)  # a squash merge's subject ends with its PR
        head = f"{sha[:8]} {pr.group(2)} {one_line(pr.group(1), 100)}" if pr else f"{sha[:8]} {one_line(subject, 100)}"
        try:
            files = billing_files(answer)
        except Unreadable as e:
            out.append(f"{head} :: ({e})")
            continue
        if files:
            out.append(f"{head} :: {' '.join(files)}")
    return out


def one_line(text, limit: int) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 3] + "..."


def page_state(path: str) -> tuple:
    """(G or None, the page's state in words). G only if the page is whole and green."""
    try:
        page = load(path)
    except Unreadable as e:
        return None, f"a kapu lapja nem olvashato ({e})"
    if not isinstance(page, dict) or not isinstance(page.get("green"), bool) or not isinstance(page.get("reasons"), list):
        return None, "a kapu lapja hibas alaku (green vagy reasons hianyzik)"
    commit, finished, reasons = page.get("commit"), page.get("finished_at"), page["reasons"]
    says = f"commit {one_line(commit, 40)}, kezdete {one_line(page.get('started_at'), 30)}, vege {one_line(finished, 30)}"
    if not page["green"]:
        why = one_line("; ".join(str(r) for r in reasons), 300) or "ok nelkul"
        failed = page.get("failed")
        red = one_line("; ".join(str(f) for f in failed), 300) if isinstance(failed, list) and failed else "nincs"
        return None, f"a kapu lapja NEM zold: {why} (piros lepesek: {red}; {says})"
    # a green page that contradicts itself was not written by the gate as it stands
    if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit) or not isinstance(finished, str) or not finished or reasons:
        return None, f"a kapu lapja hibas alaku (zold, de a commit, a vege vagy a reasons nem illik hozza; {says})"
    return commit, f"a kapu lapja zold ({says})"


def run_result(path: str, sha: str, since: str) -> tuple:
    """(what the run started at `since` on commit `sha` came to, in words, its red steps). From the page alone, never the exit code."""
    green, words = page_state(path)
    try:
        page = load(path)
    except Unreadable:
        page = None
    page = page if isinstance(page, dict) else {}
    if isinstance(page.get("folder"), str):
        words += f"; kepek: {one_line(page['folder'], 200)}"
    started, finished = page.get("started_at"), page.get("finished_at")
    # both are the gate's UTC ISO times, which compare as text; an older page is another run's
    if not isinstance(started, str) or started < since or not isinstance(finished, str) or not finished:
        return "felbeszakadt", words, "-"
    known = tuple(f"{k} KÖRNYEZET:" for k in page.get("known_environment_failures") or [])
    red = [str(f) for f in page.get("failed") or [] if not str(f).startswith(known)] if isinstance(page.get("failed") or [], list) else []
    steps = one_line("; ".join(red), 400) or "-"
    if green == sha:
        return "zold", words, steps
    commit = page.get("commit")
    if (isinstance(commit, str) and commit != sha) or any("commit a futás alatt megváltozott" in str(r) for r in page.get("reasons") or []):
        return "mozdult", words, steps
    return "piros", words, steps


def main(argv: list) -> int:
    if len(argv) != {"fajlok": 2, "commitok": 2, "lap": 2, "futas": 4}.get(argv[0] if argv else ""):
        print("hasznalat: szamla_kapu.py fajlok <compare.json> | commitok <mappa> | lap <utolso-kapu.json> | futas <utolso-kapu.json> <S> <kezdet>", file=sys.stderr)
        return 2
    try:
        if argv[0] == "futas":
            print("\n".join(run_result(*argv[1:])))
        elif argv[0] == "lap":
            commit, words = page_state(argv[1])
            print(f"{commit or '-'}\n{words}")
        else:
            lines = billing_files(load(argv[1])) if argv[0] == "fajlok" else commit_lines(argv[1])
            for line in lines:
                print(line)
    except Exception as e:  # whatever went wrong, the caller must not take it for an answer
        print(one_line(e if isinstance(e, Unreadable) else f"{type(e).__name__}: {e}", 200), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
