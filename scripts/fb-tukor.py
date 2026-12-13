#!/usr/bin/env python3
"""ANSWERS: Mi van most a Facebook oldalon (kiküldött és ütemezett posztok), és lekerül-e az Acropora OS teszt példányának Tartalom menüjébe tükrözött, csak olvasható sorként?

Tartalom menüpont, B alak, S2 (kártya 35d02676, task tartalom-b-s2; acrobot 67272). A FLOTTA exportálója: a Facebook oldal posztjait CSAK OLVASSA (Graph GET), és a teszt OS gépi bejáratán (`/content/agent/mirror`) tükrözött (MIRROR) sorokat hoz létre vagy frissít, IDEMPOTENSEN: ugyanaz a lista kétszer, másodszor minden `unchanged`. Új titok az OS-be nem kerül: a Facebook token a flottánál marad (`store/.fb-page-token`), az OS-nek a MEGLÉVŐ gépi tartalom-tokent adjuk (`store/.stage-content-agent-token`).

  python3 fb-tukor.py plan                 # alapértelmezett: olvas a Facebookról, kiírja mit küldene, az OS felé NEM megy semmi
  python3 fb-tukor.py apply                # a teszt OS-re ír
  python3 fb-tukor.py plan --minta fb.json # a Graph helyett egy fájlból (kalibrálás, kézi újraértékelés)

SZERKEZETI KORLÁTOK (nem ígéretek):
  - A Facebook host KÖTÖTT (graph.facebook.com), csak GET megy. A lapozót a saját kurzorunkkal járjuk, NEM a válaszban kapott `next` címmel:
    egy távoli válasz nem mondhatja meg, hova küldjük a tokent.
  - Az OS host KÖTÖTT: csak a TESZT OS (api-staging.acropora.hu). Az éles cím (api.acropora.hu) nem választható és nincs kapcsoló rá: az éles
    futtatás külön döntés, és ehhez a szkriptet kell módosítani. (A tesztekhez egy 127.0.0.1 cím állítható be, semmi más.)
  - A kimenet NEM hordoz poszt-szöveget: azonosító, állapot, nap, számok. A poszt szövege idegen szöveg (az oldalra bárki írhat), és ide nem kell.

A LAPOZÓ VÉGIGJÁRÁSA A HÍVÓ DOLGA, ÉS EZ NÉMA HIBA FORRÁSA (a `content-sent-reconciliation.ts` fejléke, mérve 2026-09-01: a Graph alapértelmezett
limitje TÍZ). Ezért a szkript kimondja, hogy az olvasás TELJES volt-e. Az eltűnt ütemezett posztok elvetése (`mirror/reconcile`) CSAK teljes
ütemezett-olvasás után megy; hiányos olvasásnál kimarad, és a kimenet ezt mondja.

KILÉPÉS: 0 minden olvasás teljes és minden tétel rendben; 1 az olvasás hiányos VAGY van `failed` tétel VAGY egy poszt képe nem került át VAGY az elvetés kimaradt (a kimenet megmondja); 2 nem
indulhatott (nincs token, az OS elutasította a tokent, a Facebook olvasása elbukott).

A POSZT KÉPE (acrobot 71572, Balázs 2026-12-13 16:40 UTC, emlék 3194): a kiküldött posztok `full_picture` mezője `imageUrl` kulcsként megy
(csak https, legfeljebb 2000 karakter, különben None; az ütemezett ágon nincs). KAPCSOLÓ MÖGÖTT: `FB_TUKOR_KEP=1`, alapból KI. Mérve 2026-12-13
(acropora-os f36e745e, a teszt OS is ezen fut): a mirror tétel-DTO-ja nem ismeri az `imageUrl`-t, és a globális ValidationPipe
`forbidNonWhitelisted`, tehát a kulcs ma az egész csomagot 400-zal buktatná. A fogadást murena OS PR-ja hozza; addig a kapcsoló ki.

AMIT NEM IGAZOLTAM: élő Facebook olvasást ebben a szkriptben (a token a `sec-fb` csoporté, a szerzőnek nincs hozzáférése; a tesztek helyi csonk szerverekkel
futnak), és azt, hogy a mostani token olvassa-e az ütemezett posztokat (az `fb-calendar-sync.sh` ugyanezt a végpontot használja). A token `data_access_expires_at`
értéke 2026-11-16 volt (acrobot 67254): ha az olvasás elakad, ez az első gyanú.
"""
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

STORE = os.environ.get("FB_TUKOR_STORE", "/home/marveen/marveen/store")
GRAPH_DEFAULT = "https://graph.facebook.com/v21.0"
OS_DEFAULT = "https://api-staging.acropora.hu"
LOCAL = re.compile(r"^http://(127\.0\.0\.1|localhost)(:\d+)?$")
EXTERNAL_ID = re.compile(r"^[A-Za-z0-9_.:-]{3,100}$")
PAGE_LIMIT = 100
MAX_PAGES = 100
BATCH = 20
CHANNEL = "FACEBOOK_POST"
# A "Friss a boltbol" sor szabalya, ahogy az OS kepmasolasa (acropora-os #3477, content-mirror-image.ts): SENT, a cimke EGESZ SZOKENT
# (utana nem betu, szam vagy alahuzas; a Python \w Unicode, tehat az ekezetes betu is szo-folytatas), legfeljebb 60 napos.
# Itt CSAK a kiirashoz kell: az OS dont, ez a szam azt mondja meg, hany kepet varhatunk.
FRESH_TAG = re.compile(r"#acroporafriss(?!\w)", re.IGNORECASE)
FRESH_MAX_AGE = dt.timedelta(days=60)


def pinned(env_name, default):
    """The address: the built-in one, or (tests only) a local one. Anything else is refused, never used."""
    value = os.environ.get(env_name)
    if value is None:
        return default
    value = value.rstrip("/")
    if value == default.rstrip("/") or LOCAL.match(value):
        return value
    die("%s nem engedett (csak a rögzített cím vagy egy helyi, tesztelési cím)" % env_name, 2)


def die(message, code=2):
    print("NEM FUTHAT fb-tukor: " + message)
    sys.exit(code)


def read_file(name):
    try:
        with open(os.path.join(STORE, name), encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return None


# ------------------------------------------------------------------ the Facebook side (GET only)
def graph_page(base, path, params):
    """One GET. (data, next_cursor, more, error): the error is a short code, never the provider's text."""
    url = "%s/%s?%s" % (base, path, urllib.parse.urlencode(params))
    try:
        with urllib.request.urlopen(url, timeout=60) as response:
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
    cursor = (paging.get("cursors") or {}).get("after")
    more = bool(paging.get("next"))
    return (body.get("data") or []), cursor, more, None


def read_listing(base, token, page_id, edge, fields):
    """Every page of the edge. (posts, complete, error): complete is True only when the paging really ended."""
    posts, cursor, pages = [], None, 0
    while True:
        pages += 1
        params = {"fields": fields, "limit": PAGE_LIMIT, "access_token": token}
        if cursor:
            params["after"] = cursor
        data, cursor, more, error = graph_page(base, "%s/%s" % (page_id, edge), params)
        if error:
            return posts, False, error
        posts.extend(data)
        if not more:
            return posts, True, None
        if not cursor:
            return posts, False, "a lapozó folytatódna, de nincs kurzor"
        if pages >= MAX_PAGES:
            return posts, False, "a lapozó %d oldal után sem ért véget" % MAX_PAGES


# ------------------------------------------------------------------ mapping
def iso(value):
    return value.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def parse_created(text):
    """Graph times look like 2026-12-01T10:00:00+0000 (no colon in the offset)."""
    return dt.datetime.strptime(re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", text), "%Y-%m-%dT%H:%M:%S%z")


def title_of(message):
    first = next((line.strip() for line in (message or "").splitlines() if line.strip()), "")
    first = re.sub(r"[\x00-\x1f\x7f]", " ", first)
    return (first[:100] if first else "(szöveg nélküli poszt)")


def https_url(value):
    """A link the OS takes: https only, at most 2000 characters; anything else is None."""
    return value if isinstance(value, str) and value.startswith("https://") and len(value) <= 2000 else None


def to_item(post, state, with_image=False):
    """The OS item for one Graph post, or None with a reason when the post cannot be mirrored (counted, never silently dropped).
    with_image (FB_TUKOR_KEP=1): a SENT item also carries `imageUrl`; off, the key is absent, because today's OS refuses an unknown key."""
    external = post.get("id")
    if not isinstance(external, str) or not EXTERNAL_ID.match(external):
        return None, "azonosító"
    try:
        if state == "SCHEDULED":
            at = dt.datetime.fromtimestamp(int(post["scheduled_publish_time"]), dt.timezone.utc)
        else:
            at = parse_created(post["created_time"])
    except (KeyError, TypeError, ValueError):
        return None, "idő"
    message = post.get("message")
    item = {
        "externalPostId": external,
        "title": title_of(message),
        "body": message[:65000] if isinstance(message, str) and message else None,
        "externalUrl": https_url(post.get("permalink_url")),
        "state": state,
        "at": iso(at),
    }
    if with_image and state == "SENT":
        item["imageUrl"] = https_url(post.get("full_picture"))
    return item, None


def build_items(scheduled, published, with_image=False):
    """Scheduled first, then published: a post in both (it went out between the two reads) is SENT. Returns (items, rejected by reason)."""
    items, rejected = {}, {}
    for state, posts in (("SCHEDULED", scheduled), ("SENT", published)):
        for post in posts:
            item, reason = to_item(post, state, with_image)
            if item is None:
                rejected[reason] = rejected.get(reason, 0) + 1
                continue
            items[item["externalPostId"]] = item
    return list(items.values()), rejected


# ------------------------------------------------------------------ the OS side (the test OS only)
def os_post(base, token, path, body):
    request = urllib.request.Request(
        base + path,
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        try:
            detail = json.load(error)
        except ValueError:
            detail = {}
        message = detail.get("message")
        if isinstance(message, list):
            message = "; ".join(str(m) for m in message[:3])
        return error.code, {"message": (message or "")[:200] if isinstance(message, str) else ""}
    except (urllib.error.URLError, OSError, ValueError):
        return 0, {"message": "hálózati vagy értelmezési hiba"}


def main(argv):
    mode = "plan"
    sample = None
    args = list(argv)
    if args and args[0] in ("plan", "apply"):
        mode = args.pop(0)
    while args:
        flag = args.pop(0)
        if flag == "--minta" and args:
            sample = args.pop(0)
        else:
            die("ismeretlen argumentum: %s (használat: fb-tukor.py [plan|apply] [--minta fájl])" % flag)

    if sample:
        try:
            with open(sample, encoding="utf-8") as handle:
                data = json.load(handle)
            scheduled = data["scheduled"]["posts"]
            sched_complete = bool(data["scheduled"]["complete"])
            sched_error = data["scheduled"].get("error")
            published = data["published"]["posts"]
            pub_complete = bool(data["published"]["complete"])
            pub_error = data["published"].get("error")
        except (OSError, ValueError, KeyError, TypeError):
            die("a --minta fájl nem olvasható vagy nem a várt alakú")
    else:
        token, page_id = read_file(".fb-page-token"), read_file(".fb-page-id")
        if not token or not page_id:
            die("nincs olvasható Facebook token vagy oldal-azonosító (store/.fb-page-token, store/.fb-page-id): a futtatónak a sec-fb csoportban kell lennie")
        graph = pinned("FB_TUKOR_GRAPH_BASE", GRAPH_DEFAULT)
        scheduled, sched_complete, sched_error = read_listing(graph, token, page_id, "scheduled_posts", "id,message,scheduled_publish_time,permalink_url")
        published, pub_complete, pub_error = read_listing(graph, token, page_id, "published_posts", "id,message,created_time,permalink_url,full_picture")

    if pub_error:
        die("a kiküldött posztok olvasása elbukott: %s" % pub_error)
    with_image = os.environ.get("FB_TUKOR_KEP") == "1"
    items, rejected = build_items(scheduled, published, with_image)
    sent = sum(1 for i in items if i["state"] == "SENT")
    sch = sum(1 for i in items if i["state"] == "SCHEDULED")
    print("OLVASÁS: kiküldött %d (%s), ütemezett %d (%s)%s" % (
        len(published), "teljes" if pub_complete else "HIÁNYOS", len(scheduled),
        "teljes" if sched_complete and not sched_error else "HIÁNYOS: " + (sched_error or "a lapozó nem ért véget"),
        "" if not rejected else "; nem tükrözhető: " + ", ".join("%s %d" % (k, v) for k, v in sorted(rejected.items()))))
    print("TÜKRÖZENDŐ: %d tétel (kiküldött %d, ütemezett %d)" % (len(items), sent, sch))
    if with_image:
        now = dt.datetime.now(dt.timezone.utc)
        row = [i for i in items if i.get("imageUrl") and i["state"] == "SENT" and FRESH_TAG.search(i.get("body") or "")
               and now - dt.datetime.strptime(i["at"], "%Y-%m-%dT%H:%M:%S.000Z").replace(tzinfo=dt.timezone.utc) <= FRESH_MAX_AGE]
        print("KÉP (FB_TUKOR_KEP=1): %d kiküldött posztnak van küldhető képcíme; ebből a Friss a boltból sorba tartozik (#acroporafriss, legfeljebb 60 napos), ennek a képét másolja az OS: %d" % (
            sum(1 for i in items if i.get("imageUrl")), len(row)))
    incomplete = (not pub_complete) or (not sched_complete) or bool(sched_error) or bool(rejected)

    if mode == "plan":
        print("PLAN: az OS felé nem ment semmi. Az írás: fb-tukor.py apply (csak a teszt OS-re).")
        return 1 if incomplete else 0

    base = pinned("FB_TUKOR_OS_BASE", OS_DEFAULT)
    token = read_file(".stage-content-agent-token")
    if not token:
        die("nincs olvasható teszt OS gépi tartalom-token (store/.stage-content-agent-token)")
    counts = {"created": 0, "updated": 0, "unchanged": 0, "skipped_own": 0, "skipped_possible_own": 0, "failed": 0}
    unknown = {}
    # a poszt-kepek lepese (acropora-os #3477): csomagonkent { copied, cleared, failed }; egy regebbi OS nem kuldi
    images = {"copied": 0, "cleared": 0, "failed": 0}
    images_seen = False
    for start in range(0, len(items), BATCH):
        batch = items[start:start + BATCH]
        status, body = os_post(base, token, "/content/agent/mirror", {"channel": CHANNEL, "items": batch})
        if status in (401, 403):
            die("a teszt OS elutasította a tokent (HTTP %d): a tükör-végponthoz a token azonosítója az ACROPORA_CONTENT_MIRROR_TOKEN_IDS listán is kell (üres lista mindent elutasít)" % status)
        if status != 201 and status != 200:
            die("a teszt OS hibát adott (HTTP %d) a %d. tételnél: %s" % (status, start + 1, body.get("message", "")))
        for key, value in (body.get("counts") or {}).items():
            if not isinstance(value, int):
                continue
            # egy ISMERETLEN kimenet nem tűnhet el az összesítésből (barracuda, #448): kiírjuk, és a futás nem tiszta
            if key in counts:
                counts[key] += value
            else:
                unknown[key] = unknown.get(key, 0) + value
        if isinstance(body.get("images"), dict):
            images_seen = True
            for key, value in body["images"].items():
                if not isinstance(value, int):
                    continue
                if key in images:
                    images[key] += value
                else:
                    unknown["images." + key] = unknown.get("images." + key, 0) + value
    print("OS (teszt): létrehozva %d, frissítve %d, változatlan %d, saját miatt kihagyva %d, lehetséges saját miatt kihagyva %d, hibás %d" % (
        counts["created"], counts["updated"], counts["unchanged"], counts["skipped_own"], counts["skipped_possible_own"], counts["failed"]))
    if counts["skipped_possible_own"]:
        print("MEGJEGYZÉS: %d poszt kimaradt, mert egy azonosító nélküli saját tétel ugyanarra a napra esik (a tükör nem hoz létre ikret; a párosítás külön szelet)" % counts["skipped_possible_own"])
    if images_seen:
        print("KÉPEK (OS): átmásolva %d, törölve %d, sikertelen %d" % (images["copied"], images["cleared"], images["failed"]))
        if images["failed"]:
            # az OS valasza nem hordoz okot: a sikertelen masolas oka (es a poszt azonositoja) az OS API naplojaban all
            print("KÉP-HIBA: %d poszt képe nem került át az OS tárába; a következő futás újrapróbálja, az ok az OS API naplójában áll (a poszt azonosítójával)" % images["failed"])
    if unknown:
        print("ISMERETLEN KIMENET az OS válaszában: %s (a szkript nem ismeri, az összesítés nem teljes)" % ", ".join("%s %d" % (k, v) for k, v in sorted(unknown.items())))

    reconciled = None
    if sched_complete and not sched_error:
        status, body = os_post(base, token, "/content/agent/mirror/reconcile", {
            "channel": CHANNEL, "complete": True,
            "seenIds": [i["externalPostId"] for i in items if i["state"] == "SCHEDULED"],
        })
        if status in (200, 201) and isinstance(body.get("discarded"), int):
            reconciled = body["discarded"]
            print("ELTŰNT ÜTEMEZETTEK: elvetve %d (teljes olvasás után)" % reconciled)
        else:
            print("ELTŰNT ÜTEMEZETTEK: az elvetés elbukott (HTTP %d)" % status)
    else:
        print("ELTŰNT ÜTEMEZETTEK: kimaradt, mert az ütemezett olvasás nem volt teljes (hiányos olvasásnál soha nem vetünk el)")
    return 0 if (not incomplete and counts["failed"] == 0 and images["failed"] == 0 and not unknown and reconciled is not None) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
