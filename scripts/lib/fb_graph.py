"""A Facebook Graph listing read to its END, GET only (task fb-naptar-lapozas, acrobot 67284; the same walk as scripts/fb-tukor.py).

WHY: a Graph edge answers ten items by default and at most `limit` (here 100) per page; a caller that asks once and takes `data` gets the first page
and a read that LOOKS complete (measured 2026-09-01, content-sent-reconciliation.ts). fb-calendar-sync.sh took the first 100 scheduled posts, and a
calendar entry whose post was the 101st counted as "its source is gone" and was DELETED. The missing item is invisible exactly because nothing fails.

THE WALK: our own cursor (`paging.cursors.after`) on a URL WE build, never the `paging.next` address of the answer: a remote answer must not decide
where the token goes. The host is the caller's (pinned there). The answer is COMPLETE only when the paging really ended (no `next`); a missing
cursor, a page cap or an error mid-way is INCOMPLETE and says so. Errors are a short code, never the provider's text.
"""
import json
import urllib.error
import urllib.parse
import urllib.request

PAGE_LIMIT = 100
MAX_PAGES = 100


def graph_page(base, path, params, timeout=60):
    """One GET. (data, after_cursor, more, error)."""
    url = "%s/%s?%s" % (base, path, urllib.parse.urlencode(params))
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            body = json.load(response)
    except urllib.error.HTTPError as error:
        code = "HTTP %s" % error.code
        try:
            detail = json.load(error).get("error", {})
            if isinstance(detail.get("code"), int):
                code += " (Graph kód %d)" % detail["code"]
        except (ValueError, AttributeError):
            pass
        return [], None, False, code
    except (urllib.error.URLError, OSError, ValueError):
        return [], None, False, "hálózati vagy értelmezési hiba"
    paging = body.get("paging") or {}
    return (body.get("data") or []), (paging.get("cursors") or {}).get("after"), bool(paging.get("next")), None


def read_listing(base, token, path, fields, extra=None):
    """Every page of the edge. (items, complete, error, first_page_failed): complete is True only when the paging ended."""
    items, cursor, pages = [], None, 0
    while True:
        pages += 1
        params = {"fields": fields, "limit": PAGE_LIMIT, "access_token": token}
        params.update(extra or {})
        if cursor:
            params["after"] = cursor
        data, cursor, more, error = graph_page(base, path, params)
        if error:
            return items, False, error, pages == 1
        items.extend(data)
        if not more:
            return items, True, None, False
        if not cursor:
            return items, False, "a lapozó folytatódna, de nincs kurzor", False
        if pages >= MAX_PAGES:
            return items, False, "a lapozó %d oldal után sem ért véget" % MAX_PAGES, False
