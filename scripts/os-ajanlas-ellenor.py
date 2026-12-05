#!/usr/bin/env python3
"""ANSWERS: Rendben van-e az eles vizmeresi termekajanlas (kartya 2b3983e1)? Egy sor: OK, vagy RIASZT az okkal.

Task t-20261205-ajanlas-heartbeat (acrobot 66673; uzemeltetesi kovetelmeny: az ismetlodo ellenorzes automatizalt, nem kezi futas). Az eles
OS GET /aquariums/measurement-recommendations/summary vegpontjat olvassa (acropora-os #3236, #3238; aquariums.view es belso fiok), a flotta
OS-fiokjaval (flotta@acropora.hu, a jelszo store/.os-flotta-jelszo, 0600), mint az os-wallet-egeszseg-ellenor.py. Csak olvas: egy
bejelentkezes es egy GET, a sutit nem menti. A vegpont szoveget nem ad (szam, azonosito, ido, hossz, cimek neve); ez a sor sem tartalmaz
mast, es a jelszo soha nem kerul a kimenetbe.

  python3 os-ajanlas-ellenor.py                      # az eles OS, egy sor
  python3 os-ajanlas-ellenor.py --minta valasz.json  # a halozat helyett egy fajlbol (kalibralas, kezi ujraertekeles)
  python3 os-ajanlas-ellenor.py --stdin              # az osszesito JSON a stdin-rol: igy hivja a kezi eles-vegigmeres.mjs is,
                                                     # hogy a dontesi szabalyok EGY helyen alljanak (ez a fajl)

KILEPES: 0 OK, 1 RIASZT, 2 nem olvashato (a bejelentkezes, HTTP 401/403/404/5xx, a JSON, vagy egy 200-as valasz rows, latestDrafts es
jevSupply objektum nelkul). A 404 azt jelenti, hogy a #3236 vegpont nincs elesben; a 403, hogy a fiok nem latja (aquariums.view).

RIASZT (az 1-4. kodbol kovetkezo invarians, kuszob nelkul; az 5. egy 24 oras ablak):
  1. JOVAHAGYOTT SOR SZOVEG NELKUL (rows.approvedWithoutText > 0): a vevo levelebe ures ajanlas kerulne.
  2. AJANLAS-SOR REEFCLUB-MEDENCEN (rows.onReefClubAquariums > 0): az irasi ut elutasitja, tehat ilyen sor nem keletkezhet.
  3. UJ VAZLAT A HAROM RESZ NELKUL: a legujabb vazlatok kozul, amelyet HAROM_RESZ_TOL (2026-10-15, az AI #37 utan) vagy kesobb kertek,
     barmelyikbol hianyzik a Velemeny, a Javaslat vagy az Ajanlott termekek cime. A korabbi vazlat (elesen ket okt. 13-i DRAFT) nem riaszt:
     a #37 elott a harom resz nem jart.
  4. AJANLAS-SOR AI-VALASZ NELKUL (rows.total > rows.aiAnswered): sort csak a sikeres AI-keres hoz letre (measurement-recommendation.service.ts,
     a request() upsert-je, mindig vazlattal), tehat egy vazlat nelkuli sor szerkezeti hiba.
  5. BUKOTT AI-KERES, AMIT NEM KOVETETT SIKERES (acropora-os #3241, t-20261205-ajanlas-bukott-keres; murena 66698): a failedRequests.lastFailedAt
     az utolso 24 orabol valo (az osszesito countedAt-jahoz merve, nem a helyi orahoz), ES a rows.lastRequestedAt (az utolso SIKERES keres)
     null vagy regebbi nala. Egy mulo hiba, amit sikeres ujraprobalas kovet, nem piros. A NOT_CONFIGURED is szamit: elesen a funkcio be van
     kapcsolva, tehat egy elveszett beallitas valodi hiba. A sor a kategoriat es a 24 oras bontast nevezi meg.
     A failedRequests HIANYA (a #3241 elotti kiadas) nem riaszt: a sor kiirja, hogy nincs a kiadasban.

AMIT NEM RIASZT: a JEV-kinalat (jevSupply.usable). A sor kiirja, de nulla jelolt mellett a funkcio meg mukodik (az AI jelolt nelkul is
ad velemenyt), es egy ures katalogus-szelet napokig tarto, tennivalo nelkuli piros lenne.
"""
import datetime as dt
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.request

# overridable only for the test (a local stand-in server and a password file); live: the production OS and the fleet account
# the fleet's neutral names, shared by the three production checks (acrobot 66689); the old OS_HUSEGPONT_* names are still read
# until every caller has moved. The GENERATION is chosen once, for the address and the password together: a half-set new pair beside an
# old name would send the new password to the old address (barracuda on #435), so that is refused (exit 2, no network), never mixed.
_NEW_ENV = (os.environ.get('OS_FLOTTA_BASE'), os.environ.get('OS_FLOTTA_JELSZO'))
_OLD_ENV = (os.environ.get('OS_HUSEGPONT_BASE'), os.environ.get('OS_HUSEGPONT_JELSZO'))
ENV_MIXED = any(_NEW_ENV) and not all(_NEW_ENV) and any(_OLD_ENV)
_CHOSEN_ENV = _NEW_ENV if any(_NEW_ENV) else _OLD_ENV
BASE = _CHOSEN_ENV[0] or 'https://api.acropora.hu'
PASSWORD_FILE = _CHOSEN_ENV[1] or '/home/marveen/marveen/store/.os-flotta-jelszo'
EMAIL = 'flotta@acropora.hu'
PATH = '/aquariums/measurement-recommendations/summary'

HEADINGS = ('Vélemény', 'Javaslat', 'Ajánlott termékek')
HAROM_RESZ_TOL = dt.datetime(2026, 10, 15, tzinfo=dt.timezone.utc)  # the AI #37 (313eb17, 2026-10-14) and after: three parts expected
REQUIRED_KEYS = ('rows', 'latestDrafts', 'jevSupply')


def read_live():
    password = open(PASSWORD_FILE, encoding='utf-8').read().strip()
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    login = urllib.request.Request(BASE + '/auth/login/password',
                                   data=json.dumps({'email': EMAIL, 'password': password}).encode(),
                                   headers={'Content-Type': 'application/json'}, method='POST')
    opener.open(login, timeout=30).read()
    with opener.open(urllib.request.Request(BASE + PATH, headers={'Accept': 'application/json'}), timeout=60) as r:
        return json.loads(r.read().decode('utf-8'))


def shape_problem(summary):
    """Why the answer is not the summary, or None. Only the top-level keys and their kind: the fields under them may be added to."""
    if not isinstance(summary, dict):
        return 'nem objektum'
    kinds = {'rows': dict, 'latestDrafts': list, 'jevSupply': dict}
    missing = [key for key in REQUIRED_KEYS if not isinstance(summary.get(key), kinds[key])]
    return f'hianyzo kulcs: {", ".join(missing)}' if missing else None


def _parse_time(text):
    """An ISO time as a UTC datetime, or None when it is missing or unreadable (a bad time is no alert, and no crash)."""
    if not isinstance(text, str):
        return None
    try:
        parsed = dt.datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def _int(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def itelet(summary):
    """The verdict: (alerts, notes, ok_line). Pure: the same summary gives the same answer (the calibration runs it on sample files).
    `notes` are the drafts from before the three parts (FIGY in the manual check), never an alert."""
    rows = summary.get('rows') or {}
    alerts, notes = [], []
    if _int(rows.get('approvedWithoutText')) > 0:
        alerts.append(f'{_int(rows.get("approvedWithoutText"))} jovahagyott sor jovahagyott szoveg nelkul (ures ajanlas menne a vevonek)')
    if _int(rows.get('onReefClubAquariums')) > 0:
        alerts.append(f'{_int(rows.get("onReefClubAquariums"))} ajanlas-sor ReefClub-medencen (az irasi ut elutasitja)')
    if _int(rows.get('total')) > _int(rows.get('aiAnswered')):
        alerts.append(f'{_int(rows.get("total")) - _int(rows.get("aiAnswered"))} ajanlas-sor AI-valasz nelkul (sort csak a sikeres AI-keres ir)')
    new_checked = new_full = 0
    for draft in summary.get('latestDrafts') or []:
        if not isinstance(draft, dict):
            continue
        headings = draft.get('headings') if isinstance(draft.get('headings'), list) else []
        parts = sum(1 for heading in HEADINGS if heading in headings)
        asked = _parse_time(draft.get('aiRequestedAt'))
        label = f'{draft.get("id", "?")} ({draft.get("status", "?")}, {draft.get("aiRequestedAt") or "ido nelkul"}, reszek {parts}/3)'
        if asked is not None and asked < HAROM_RESZ_TOL:
            if parts < 3:
                notes.append(label)
            continue
        new_checked += 1
        if parts == 3:
            new_full += 1
        else:
            alerts.append(f'uj vazlat a harom resz nelkul: {label}')
    failed = summary.get('failedRequests')
    if failed is None:
        failed_text = 'bukott keresek: nincs a kiadasban'
    elif not isinstance(failed, dict):
        failed_text = 'bukott keresek: olvashatatlan'
    else:
        by_category = failed.get('byCategoryLast24h') if isinstance(failed.get('byCategoryLast24h'), dict) else {}
        breakdown = ', '.join(f'{name} {_int(count)}' for name, count in sorted(by_category.items())) or 'nincs'
        last_failed = _parse_time(failed.get('lastFailedAt'))
        last_success = _parse_time(rows.get('lastRequestedAt'))
        now = _parse_time(summary.get('countedAt')) or dt.datetime.now(dt.timezone.utc)
        if last_failed is not None and now - last_failed <= dt.timedelta(hours=24) and (last_success is None or last_success < last_failed):
            alerts.append(
                f'bukott AI-keres {failed.get("lastFailedAt")} ({failed.get("lastFailedCategory") or "kategoria nelkul"}), utana nem volt sikeres; '
                f'24 oran {_int(failed.get("last24h"))} bukas ({breakdown})')
        failed_text = f'bukott 24 oran {_int(failed.get("last24h"))}'
    by_status = rows.get('byStatus') or {}
    supply = summary.get('jevSupply') or {}
    ok_line = (
        f'OK ajanlas: {_int(rows.get("total"))} sor (AI-valasz {_int(rows.get("aiAnswered"))}, jovahagyott {_int(by_status.get("APPROVED"))}, '
        f'vazlat {_int(by_status.get("DRAFT"))}, utolso napban kert {_int(rows.get("requestedLastDay"))}); utolso keres '
        f'{rows.get("lastRequestedAt") or "meg nem volt"}; uj vazlatok harom resszel {new_full}/{new_checked}'
        f'{f", #37 elotti {len(notes)}" if notes else ""}; JEV jeloltet adhat {_int(supply.get("usable"))}; {failed_text}'
    )
    return alerts, notes, ok_line


def main(argv):
    if ENV_MIXED and '--stdin' not in argv and '--minta' not in argv:
        print('NEM OLVASHATO ajanlas: a kornyezet vegyes: egy OS_FLOTTA_* nev hianyzik, mellette OS_HUSEGPONT_* all (az uj jelszo a regi cimre menne); valassz egy generaciot')
        return 2
    try:
        if '--stdin' in argv:
            summary = json.load(sys.stdin)
        elif '--minta' in argv:
            with open(argv[argv.index('--minta') + 1], encoding='utf-8') as handle:
                summary = json.load(handle)
        else:
            summary = read_live()
    except urllib.error.HTTPError as e:
        reason = {404: ' (a #3236 vegpont nincs elesben)', 403: ' (a fiok nem latja: aquariums.view, belso fiok)'}.get(e.code, '')
        print(f'NEM OLVASHATO ajanlas: az osszesito nem olvashato (HTTP {e.code}){reason}')
        return 2
    except (urllib.error.URLError, OSError, ValueError, IndexError) as e:
        print(f'NEM OLVASHATO ajanlas: az osszesito nem olvashato ({type(e).__name__})')
        return 2
    problem = shape_problem(summary)
    if problem:
        print(f'NEM OLVASHATO ajanlas: az osszesito nem olvashato ({problem})')
        return 2
    alerts, _notes, ok_line = itelet(summary)
    if alerts:
        print('RIASZT ajanlas: ' + '; '.join(alerts))
        return 1
    print(ok_line)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
