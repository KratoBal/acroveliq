#!/usr/bin/env python3
"""
ANSWERS: Mukodik-e az ELES Acropora OS Mediatar a kiadas UTAN ugy, ahogy a boltnak kell?

WHY IT EXISTS (acrobot, task mediatar-eles-utoellenorzes, 2026-12-07): the live Mediatar was empty after its release while the test was green
(the Immich search without an album covers only the account's own pictures; the live business account owns none). The pre-release smoke
(mediatar_megosztott_smoke.py) guards the TEST before a rollout; nothing measured the LIVE Mediatar after it. This check runs on production right
after the daily rollout (eles-napi-felhozas.sh) and says at once if the live Mediatar shows nothing.

WHAT IT CHECKS, READ-ONLY (GETs and the session's own two POSTs: the login at the start and the LOGOUT at the end; nothing else is written, nothing is
sent to anyone), through the live OS API as the fleet admin (flotta@acropora.hu, ADMIN, has mediatar.view). The logout (`POST /auth/logout`) closes the
server-side session, so a daily run does not leave a session standing until it expires; the CSRF token of the session goes in its header, as the OS asks
of a write. A logout that fails is noted ("FIGYELEM") and changes nothing in the result:
  1. the library's albums are listed (at least one)
  2. the search of the DEFAULT album (what the screen opens with nothing chosen: the first album with pictures, else the first) finds pictures
  3. the thumbnail of one of them answers 200 through the album
The names and the pictures are not printed: only counts and statuses.

EXIT: 0 green; 1 at least one red (non-zero, so a caller that reads the exit code sees a red); 2 it could not run (no password file, login refused, the live OS not reachable). The release script treats 1 and 2
alike: it messages acrobot and logs; the rollout is NOT stopped (it has already gone out).

ENVIRONMENT (defaults in brackets):
  MEDIATAR_ELES_BASE (https://app.acropora.hu: must be on the host list below)  MEDIATAR_ELES_EMAIL (flotta@acropora.hu)
  MEDIATAR_ELES_PASSWORD_FILE (/home/marveen/marveen/store/.os-flotta-jelszo)
  MEDIATAR_ELES_ALBUM_ID (unset: the default album as above; a test sets it to a made-up id to see the check go red)
Run by hand once to see it: python3 scripts/lib/mediatar_eles_utoellenorzes.py
"""
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("MEDIATAR_ELES_BASE", "https://app.acropora.hu").rstrip("/")
EMAIL = os.environ.get("MEDIATAR_ELES_EMAIL", "flotta@acropora.hu")
PASSWORD_FILE = os.environ.get("MEDIATAR_ELES_PASSWORD_FILE", "/home/marveen/marveen/store/.os-flotta-jelszo")
FORCED_ALBUM = os.environ.get("MEDIATAR_ELES_ALBUM_ID")
# the host must be on this list (a part of a name would let a look-alike through); localhost is for the tests
ALLOWED_HOSTS = ("app.acropora.hu", "localhost", "127.0.0.1")
TIMEOUT = 30


def cannot_run(reason):
    print(f"NEM FUTOTT: {reason}")
    sys.exit(2)


_host = urllib.parse.urlparse(BASE).hostname or ""
if _host not in ALLOWED_HOSTS:
    cannot_run(f"az eles utoellenorzes csak az eles OS-en fut (app.acropora.hu), nem ezen: {_host}")

try:
    password = open(PASSWORD_FILE, encoding="utf-8").read().strip()
except OSError as error:
    cannot_run(f"az eles flotta jelszo-fajlja nem olvashato ({os.path.basename(PASSWORD_FILE)}: {error.strerror})")
if not password:
    cannot_run("az eles flotta jelszo-fajlja ures")

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def call(method, path, body=None, fatal=True):
    """(status, parsed JSON or raw bytes); an HTTP error is a status, an unreachable server is `cannot_run`, unless `fatal` is False (then it is
    (None, None): only the logout asks for that, because a logout that cannot reach the OS must not turn a green run into "could not run")."""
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
        if not fatal:
            return None, None
        cannot_run(f"az eles OS nem elerheto ({method} {path}: {type(error).__name__})")
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, raw


# the first of the two writes: the login (it makes the session cookie; the password goes to the OS and nowhere else); the second is the logout below
status, _ = call("POST", "/auth/login/password", {"email": EMAIL, "password": password})
if status >= 300:
    cannot_run(f"az eles OS elutasitotta a belepest (HTTP {status})")

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"OK {name}" if ok else f"RED {name}: {detail}")


s_albums, albums = call("GET", "/mediatar/albums")
listed = albums if s_albums == 200 and isinstance(albums, list) else []
check("az eles Mediatar albumai listazva vannak", len(listed) > 0, f"albumok: {len(listed)} (HTTP {s_albums})")

# the album the screen opens with (effectiveAlbum in apps/web mediatar-format.ts): the first album with pictures, else the first. On live the OS upload
# album came first with 0 pictures (2026-12-09); measuring listed[0] would have kept this red while the screen opened on the library album.
default_album = next((a for a in listed if isinstance(a.get("assetCount"), int) and a["assetCount"] > 0), listed[0] if listed else None)
album_id = FORCED_ALBUM or (default_album.get("id") if default_album else None)
items = []
if album_id:
    s_search, found = call("GET", f"/mediatar/search?albumId={urllib.parse.quote(str(album_id))}&size=5")
    items = found.get("items", []) if s_search == 200 and isinstance(found, dict) else []
    check("az alapertelmezett album keresese kepeket ad (ezzel nyilik a Mediatar)", len(items) > 0, f"talalat: {len(items)} (HTTP {s_search})")
else:
    check("az alapertelmezett album keresese kepeket ad (ezzel nyilik a Mediatar)", False, "nincs album, amit keresni lehetne")

if items:
    s_thumb, _ = call("GET", f"/mediatar/assets/{urllib.parse.quote(str(items[0]['id']))}/thumbnail")
    check("az egyik kep belyegkepe 200 az albumon at", s_thumb == 200, f"allapot: {s_thumb}")
else:
    check("az egyik kep belyegkepe 200 az albumon at", False, "nincs kep, amin merni lehetne")

# the second write: the logout closes the server-side session. It is not a check: a failure is noted and changes neither the result nor the exit code.
_s_out, _ = call("POST", "/auth/logout", fatal=False)
if _s_out is None:
    print("FIGYELEM kijelentkezes: nem elerheto (a session a lejaratig el)")
elif _s_out < 300:
    print("kijelentkezes: rendben")
else:
    print(f"FIGYELEM kijelentkezes: HTTP {_s_out} (a session a lejaratig el)")

red = sum(1 for _, ok in results if not ok)
print(f"ELES-UTOELLENORZES ok={len(results) - red} red={red}")
sys.exit(1 if red else 0)
