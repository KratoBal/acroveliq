#!/usr/bin/env python3
"""
ANSWERS: Lathatja-e az Acropora OS Mediatar a megosztott albumot ugy, hogy az Immich-fiok SEMMIT nem birtokol?

WHY IT EXISTS (acrobot, task os-mediatar-smoke-kapu, 2026-12-07): the live Mediatar was empty after its release while the stage looked fine.
The Immich search without an album covers only the account's OWN pictures; the live business account owns none and only sees one
shared album, the stage account owned the pictures. The stage now has the live SHAPE (task os-mediatar-stage-megosztott-album): a business
account that owns nothing and one album ("Megosztott proba", 5 synthetic pictures) shared with it read-only. This check runs on the
stage BEFORE every production rollout (eles-napi-felhozas.sh) and fails if the OS does not work in that shape.

WHAT IT CHECKS (all read-only; nothing is linked, shared or changed), through the stage OS API as the stage smoke admin:
  1. the shared album is listed, and it is the ONLY album (the business account sees only what is shared with it)
  2. a search WITHOUT an album finds nothing (the shape is the live one: if this finds pictures, the stage account owns pictures again
     and the check has stopped meaning anything)
  3. a search WITH the album finds exactly the expected pictures
  4. the thumbnail of every one of them answers 200 through the shared album
  5. the album filter combines with another filter (VIDEO in an album of photos: none)
  6. THE TAGGING GATE (OS #3292: pictures go to the AI provider only from the album named by MEDIA_TAGGING_ALBUM_ID): a picture that is in no
     album is refused by the gate (SKIPPED, NOT_IN_TAGGING_ALBUM) without a call to anyone
  7. a picture of the shared album is NOT refused by the gate (DONE, or SKIPPED as ALREADY_TAGGED, or an AI failure: anything but the album
     refusal and a library that cannot answer). The tagging album must therefore be the shared album on the stage.
What the screens do with an empty own-pictures search (open the first album) is tested in the OS repo's web tests; this is the environment.

NOT PURELY READ-ONLY, AND SAID SO: check 7 posts ONE tagging run of one synthetic picture, `apply: false`, thumbnail size, low detail. The
first time it is a single call to the AI provider with a synthetic picture (no tag is written, the answer stays on the run row); after that the
same run is SKIPPED as ALREADY_TAGGED, so a release does not cost a call. Check 6 uses a picture id that exists nowhere: the gate refuses it
before anything is read or sent. The smoke refuses to run against anything but the test OS (the base host must be staging.acropora.hu, localhost or 127.0.0.1, exactly).

EXIT: 0 all checks green; 1 at least one red (the RED lines say which); 2 it could not run (no password file, login refused, stage
unreachable): that is not a pass either. Output: one "OK <name>" or "RED <name>: <detail>" line per check, then a summary. The password
and the session cookie are never printed.

ENVIRONMENT (defaults in brackets):
  MEDIATAR_SMOKE_BASE (https://staging.acropora.hu)  MEDIATAR_SMOKE_EMAIL (flotta-smoke-admin@acropora.hu)
  MEDIATAR_SMOKE_PASSWORD_FILE (/home/marveen/marveen/exchange/stage-smoke/admin-password)
  MEDIATAR_SMOKE_ALBUM (Megosztott proba)  MEDIATAR_SMOKE_EXPECTED (5)
To rebuild the stage fixture: scripts/immich-stage-megosztott-init.mjs.
"""
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("MEDIATAR_SMOKE_BASE", "https://staging.acropora.hu").rstrip("/")
EMAIL = os.environ.get("MEDIATAR_SMOKE_EMAIL", "flotta-smoke-admin@acropora.hu")
PASSWORD_FILE = os.environ.get("MEDIATAR_SMOKE_PASSWORD_FILE", "/home/marveen/marveen/exchange/stage-smoke/admin-password")
ALBUM = os.environ.get("MEDIATAR_SMOKE_ALBUM", "Megosztott proba")
EXPECTED = int(os.environ.get("MEDIATAR_SMOKE_EXPECTED", "5"))
# The OS upload album is shared with the business account on purpose, on the stage and live (the upload route puts the
# uploaded picture there and the OS lists it). It is the one other album the business account may see; any third is red.
UPLOAD_ALBUM = os.environ.get("MEDIATAR_SMOKE_UPLOAD_ALBUM", "OS feltoltes")
# Told by its ID when this is set (barracuda on #507: by the name, a second album of the same name would pass too). Unset, the name is
# the test, and then at most ONE album of that name is accepted; the output says which one ran.
UPLOAD_ALBUM_ID = os.environ.get("MEDIATAR_SMOKE_UPLOAD_ALBUM_ID", "").strip()
TIMEOUT = 30
UNKNOWN_PICTURE = "00000000-0000-4000-8000-0000000fffff"


def cannot_run(reason):
    print(f"NEM FUTOTT: {reason}")
    sys.exit(2)


# the smoke posts a tagging run (check 7): it is for the test OS only, never the live one. THE HOST MUST BE ON THIS LIST: a part of a name
# ("staging" somewhere in it) would let "staging.example.com" or "notstaging.acropora.hu" through (barracuda on #498)
ALLOWED_HOSTS = ("staging.acropora.hu", "localhost", "127.0.0.1")
_host = urllib.parse.urlparse(BASE).hostname or ""
if _host not in ALLOWED_HOSTS:
    cannot_run(f"a smoke csak a teszt OS-en fut, nem ezen: {_host}")


try:
    password = open(PASSWORD_FILE, encoding="utf-8").read().strip()
except OSError as error:
    cannot_run(f"a smoke jelszo-fajlja nem olvashato ({os.path.basename(PASSWORD_FILE)}: {error.strerror})")
if not password:
    cannot_run("a smoke jelszo-fajlja ures")

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def call(method, path, body=None):
    """(status, parsed JSON or raw bytes); an HTTP error is a status, an unreachable server is `cannot_run`."""
    headers = {"Accept": "application/json"}
    if method != "GET":
        # the OS asks the CSRF token of the session back in a header on a write
        token = next((c.value for c in jar if c.name == "acropora_csrf"), None)
        if token:
            headers["x-csrf-token"] = urllib.parse.unquote(token)
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    request = urllib.request.Request(f"{BASE}/api{path}", data=data, method=method, headers=headers)
    try:
        with opener.open(request, timeout=TIMEOUT) as response:
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as error:
        status, raw = error.code, error.read()
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        cannot_run(f"a teszt OS nem elerheto ({method} {path}: {type(error).__name__})")
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, raw


status, _ = call("POST", "/auth/login/password", {"email": EMAIL, "password": password})
if status >= 300:
    cannot_run(f"a teszt OS elutasitotta a smoke belepeset (HTTP {status})")

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"OK {name}" if ok else f"RED {name}: {detail}")


s_albums, albums = call("GET", "/mediatar/albums")
names = [a.get("name") for a in albums] if s_albums == 200 and isinstance(albums, list) else []
shared = next((a for a in albums if a.get("name") == ALBUM), None) if names else None
check("a megosztott album listazva van", shared, f"albumok: {names or 'nem olvashato (HTTP %s)' % s_albums}")
if UPLOAD_ALBUM_ID:
    print(f"INFO a feltolto album id szerint: {UPLOAD_ALBUM_ID}")
    others = [a.get("name") for a in (albums if names else []) if a.get("id") != UPLOAD_ALBUM_ID]
else:
    print(f"INFO a feltolto album nev szerint ({UPLOAD_ALBUM}, legfeljebb egy ilyen; MEDIATAR_SMOKE_UPLOAD_ALBUM_ID nincs megadva)")
    others = [n for n in names if n != UPLOAD_ALBUM] + [UPLOAD_ALBUM] * max(0, names.count(UPLOAD_ALBUM) - 1)
check("csak a megosztott album latszik (az uzleti fiok csak azt latja, amit megosztottak vele)", sorted(others) == [ALBUM], f"albumok: {names}")

s_own, own = call("GET", "/mediatar/search?size=50")
own_count = len(own.get("items", [])) if s_own == 200 and isinstance(own, dict) else None
check("album nelkul a kereses nulla talalat (az eles alak, a fiok nem tulajdonos)", own_count == 0, f"talalat: {own_count if own_count is not None else 'HTTP %s' % s_own}")

items = []
if shared:
    s_in, inside = call("GET", f"/mediatar/search?albumId={shared['id']}&size=50")
    items = inside.get("items", []) if s_in == 200 and isinstance(inside, dict) else []
    check(f"az albummal a kereses pontosan {EXPECTED} kepet ad", len(items) == EXPECTED, f"talalat: {len(items)} (HTTP {s_in})")
    codes = [call("GET", f"/mediatar/assets/{item['id']}/thumbnail")[0] for item in items]
    check("minden kep belyegkepe 200 a megosztott albumon at", len(codes) == EXPECTED and all(c == 200 for c in codes), f"allapotok: {codes}")
    s_v, video = call("GET", f"/mediatar/search?albumId={shared['id']}&type=VIDEO&size=50")
    video_count = len(video.get("items", [])) if s_v == 200 and isinstance(video, dict) else None
    check("az album-szuro mas szurovel kombinalva is mukodik (VIDEO, nincs)", video_count == 0, f"talalat: {video_count if video_count is not None else 'HTTP %s' % s_v}")
else:
    for name in (f"az albummal a kereses pontosan {EXPECTED} kepet ad", "minden kep belyegkepe 200 a megosztott albumon at", "az album-szuro mas szurovel kombinalva is mukodik (VIDEO, nincs)"):
        check(name, False, "nincs album, amin merni lehetne")


# --- the tagging gate (OS #3292) ------------------------------------------------------------------------------------------------------------
GATE = "a cimkezes kapuja"


def tagging_run(asset_id):
    """(status, the first item of the run's answer or None, the error code of a refusal)."""
    status, body = call(
        "POST",
        "/mediatar/tagging/runs",
        {"assetIds": [asset_id], "imageSize": "thumbnail", "detail": "low", "apply": False},
    )
    item = body["items"][0] if status < 300 and isinstance(body, dict) and body.get("items") else None
    code = body.get("code") if isinstance(body, dict) else None
    return status, item, code


s_out, out_item, out_code = tagging_run(UNKNOWN_PICTURE)
if out_item is None:
    check(f"{GATE}, az albumon kivuli kepet elutasitja", False, f"HTTP {s_out}, kod: {out_code} (nincs beallitva a MEDIA_TAGGING_ALBUM_ID, vagy a cimkezes ki van kapcsolva a teszten?)")
else:
    check(
        f"{GATE}, az albumon kivuli kepet elutasitja",
        out_item.get("status") == "SKIPPED" and out_item.get("errorCode") == "NOT_IN_TAGGING_ALBUM",
        f"allapot: {out_item.get('status')}, kod: {out_item.get('errorCode')}",
    )

if items:
    s_in, in_item, in_code = tagging_run(items[0]["id"])
    if in_item is None:
        check(f"{GATE}, a megosztott album kepet nem utasitja el", False, f"HTTP {s_in}, kod: {in_code}")
    else:
        refused = in_item.get("errorCode") == "NOT_IN_TAGGING_ALBUM" or str(in_item.get("errorCode") or "").startswith("IMMICH_")
        check(
            f"{GATE}, a megosztott album kepet nem utasitja el",
            not refused,
            f"allapot: {in_item.get('status')}, kod: {in_item.get('errorCode')} (a cimkezesi album nem a megosztott album?)",
        )
else:
    check(f"{GATE}, a megosztott album kepet nem utasitja el", False, "nincs kep, amin merni lehetne")

red = sum(1 for _, ok in results if not ok)
print(f"SMOKE ok={len(results) - red} red={red}")
sys.exit(1 if red else 0)
