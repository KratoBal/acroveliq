#!/usr/bin/env python3
"""
ANSWERS: Mukodik-e az ELES Acropora OS Mediatar a kiadas UTAN ugy, ahogy a boltnak kell?

WHY IT EXISTS (acrobot, task mediatar-eles-utoellenorzes, 2026-12-07): the live Mediatar was empty after its release while the test was green
(the Immich search without an album covers only the account's own pictures; the live business account owns none). The pre-release smoke
(mediatar_megosztott_smoke.py) guards the TEST before a rollout; nothing measured the LIVE Mediatar after it. This check runs on production right
after the daily rollout (eles-napi-felhozas.sh) and says at once if the live Mediatar shows nothing.

WHAT IT CHECKS, READ-ONLY (a login and GETs; NO POST besides the login, nothing is written, nothing is sent to anyone), through the live OS API as
the fleet admin (flotta@acropora.hu, ADMIN, has mediatar.view):
  1. the library's albums are listed (at least one)
  2. the search of the FIRST album (what the screen opens with nothing chosen) finds pictures
  3. the thumbnail of one of them answers 200 through the album
The names and the pictures are not printed: only counts and statuses.

EXIT: 0 green; 1 at least one red; 2 it could not run (no password file, login refused, the live OS not reachable). The release script treats 1 and 2
alike: it messages acrobot and logs; the rollout is NOT stopped (it has already gone out).

ENVIRONMENT (defaults in brackets):
  MEDIATAR_ELES_BASE (https://app.acropora.hu: must be on the host list below)  MEDIATAR_ELES_EMAIL (flotta@acropora.hu)
  MEDIATAR_ELES_PASSWORD_FILE (/home/marveen/marveen/store/.os-flotta-jelszo)
  MEDIATAR_ELES_ALBUM_ID (unset: the first album; a test sets it to a made-up id to see the check go red)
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


def call(method, path, body=None):
    """(status, parsed JSON or raw bytes); an HTTP error is a status, an unreachable server is `cannot_run`."""
    headers = {"Accept": "application/json"}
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
        cannot_run(f"az eles OS nem elerheto ({method} {path}: {type(error).__name__})")
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, raw


# the ONLY write: the login (it makes the session cookie; the password goes to the OS and nowhere else)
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

album_id = FORCED_ALBUM or (listed[0].get("id") if listed else None)
items = []
if album_id:
    s_search, found = call("GET", f"/mediatar/search?albumId={urllib.parse.quote(str(album_id))}&size=5")
    items = found.get("items", []) if s_search == 200 and isinstance(found, dict) else []
    check("az elso album keresese kepeket ad (ezzel nyilik a Mediatar)", len(items) > 0, f"talalat: {len(items)} (HTTP {s_search})")
else:
    check("az elso album keresese kepeket ad (ezzel nyilik a Mediatar)", False, "nincs album, amit keresni lehetne")

if items:
    s_thumb, _ = call("GET", f"/mediatar/assets/{urllib.parse.quote(str(items[0]['id']))}/thumbnail")
    check("az egyik kep belyegkepe 200 az albumon at", s_thumb == 200, f"allapot: {s_thumb}")
else:
    check("az egyik kep belyegkepe 200 az albumon at", False, "nincs kep, amin merni lehetne")

red = sum(1 for _, ok in results if not ok)
print(f"ELES-UTOELLENORZES ok={len(results) - red} red={red}")
sys.exit(1 if red else 0)
