#!/usr/bin/env python3
"""ANSWERS: Rendben van-e a bolti pont UNAS-irasa az eles OS-ben? Egy sor: OK, vagy RIASZT az okkal.

Kartya e184b859 (acrobot 65438): a bolti pont 2026-12-03 09:26 ota elesen ir a UNAS-ba, abszolut ertekkel. Egy ELTERES (a
visszaolvasott egyenleg mas) vagy egy beragadt PENDING sor eddig csak az alkalmazas naplojaban latszott. Az eles OS
GET /health/pos-loyalty-unas vegpontjat olvassa (orders.view), a flotta OS-fiokjaval (flotta@acropora.hu, a jelszo
store/.os-flotta-jelszo, 0600), mint az os-hianyzo-honapok.py. Csak olvas: egy bejelentkezes es egy GET, a sutit nem menti.

  python3 /home/marveen/marveen/scripts/os-husegpont-ellenor.py            # az eles OS, egy sor
  python3 /home/marveen/marveen/scripts/os-husegpont-ellenor.py --stdin    # az osszesito JSON a stdin-rol (a teszt es a kezi ujraertekeles)

RIASZT, ha (a jovairasnal es a UNAS-os visszavonasnal kulon-kulon):
  - van ELTERES sor, ami az utolso ABLAK_ORA-ban (26) valtozott: ember dont rola, a vevo egyenlege nem az, aminek lennie kellene;
  - van PENDING sor, ami egy oranal regebbi: a probak tizpercenkent jonnek, ennyi utan a sor beragadt;
  - a pont a UNAS-ra megy (enabled), de az iras ki van kapcsolva vagy nincs jovahagyas: a sorok csak probafuttatasok (DRY_RUN),
    a vevo nem kap pontot. Ez egy telepites utan elveszett kornyezeti valtozo is lehet.
A BOLTI BEVALTAS a UNAS-egyenlegbol (e295215d, task t-20261203-bevaltas-diverged-lista; a `redemptions` szakasz, ha az OS adja):
  - van ELTERES sor az utolso ABLAK_ORA-ban: a sor azonositoja (eladasa nincs) es az oka; ember dont rola;
  - van FELOLDATLAN ELTERES (byState.DIVERGED, ablak nelkul): amig ember nem dont, a vevo pontja all, tehat a riasztas sem all le;
  - van nyitott sor (visszairasra var, vagy eladas nelkuli levonas), ami egy oranal regebben mozdult: az utemezo 15 perc utan
    nyul hozza, ennyi utan a vevo pontja beragadt.
  Egy regebbi OS valaszaban nincs `redemptions`: az nem hiba, a resz kimarad.
A BOLTI VISSZAVETELLEL VISSZAJARO PONT (3b24c63d; a `returnCredits` szakasz, ha az OS adja): a webshop fokonyvebe megy, mi tartozunk vele.
  - van ELTERES (byState.DIVERGED, ablak nelkul): az eladas szama es az ok; amig ember nem dont, a vevo nem kapta meg a pontjat;
  - van PENDING sor, ami egy oranal regebbi: az utemezo ennyi ido alatt tobbszor probalta.
A valasz olvashatatlansaga (bejelentkezes, HTTP, JSON, vagy egy 200-as valasz, aminek nincs switches, accruals es reversals
objektuma) is RIASZT, kulon kilepesi koddal: egy figyelo ne mondjon OK-t olyasmire, amit nem tudott elolvasni.

Kilepes: 0 OK, 1 RIASZT, 2 az osszesito nem olvashato. A sorban csak darabszam, ido es az eladas szama all, vevo-adat nem.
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
PATH = '/health/pos-loyalty-unas'
ABLAK_ORA = 26
LABELS = {'accruals': 'jovairas', 'reversals': 'visszavonas'}


def _parse_time(text):
    return dt.datetime.fromisoformat(text.replace('Z', '+00:00'))


def _in_window(row, window_start):
    """A row's time against the window; a missing or unreadable time counts as INSIDE it: better an alert than silence (barracuda, #432)."""
    try:
        return _parse_time(row['updatedAt']) >= window_start
    except (KeyError, TypeError, ValueError, AttributeError):
        return True


def itelet(summary, now):
    """The verdict from the endpoint's summary: (alerts, ok_line). No alert: the OK line names the day's writes and the last one."""
    alerts = []
    window_start = now - dt.timedelta(hours=ABLAK_ORA)
    for key, label in LABELS.items():
        ledger = summary.get(key) or {}
        diverged = [row for row in ledger.get('diverged') or [] if _in_window(row, window_start)]
        if diverged:
            numbers = ', '.join(' '.join(str(row.get('orderNumber')).split()) for row in diverged[:5])
            more = f' (+{len(diverged) - 5})' if len(diverged) > 5 else ''
            alerts.append(f'ELTERES ({label}) {len(diverged)}: {numbers}{more}')
        ages = ledger.get('pendingByAge') or {}
        stuck = int(ages.get('under24h') or 0) + int(ages.get('over24h') or 0)
        if stuck:
            alerts.append(f'beragadt PENDING ({label}) {stuck}, egy oranal regebbi')
    redemptions = summary.get('redemptions')
    if isinstance(redemptions, dict):
        diverged = [row for row in redemptions.get('diverged') or [] if _in_window(row, window_start)]
        if diverged:
            rows = ', '.join(f"{str(row.get('redemptionId'))[:12]} {' '.join(str(row.get('reason')).split())}" for row in diverged[:5])
            more = f' (+{len(diverged) - 5})' if len(diverged) > 5 else ''
            alerts.append(f'ELTERES (bevaltas) {len(diverged)}: {rows}{more}')
        # AN UNRESOLVED ONE ALERTS UNTIL A PERSON DECIDES (barracuda, acrobot on #432): a DIVERGED redemption holds a customer's points,
        # and the 26 hour window would fall silent on it; the count is the OS's, without a window (byState)
        unresolved = int((redemptions.get('byState') or {}).get('DIVERGED') or 0)
        if unresolved:
            alerts.append(f'feloldatlan bevaltas-elteres {unresolved}, ember dont rola')
        ages = redemptions.get('openByAge') or {}
        stuck = int(ages.get('under24h') or 0) + int(ages.get('over24h') or 0)
        if stuck:
            alerts.append(f'beragadt bevaltas {stuck}, egy oranal regebben nyitott')
    credits = summary.get('returnCredits')
    if isinstance(credits, dict):
        # points WE owe the customer: no window, it alerts until a person decides, and the list (at most 50) only names some of them
        unresolved = int((credits.get('byState') or {}).get('DIVERGED') or 0)
        if unresolved:
            rows = ', '.join(f"{' '.join(str(row.get('orderNumber')).split())} {' '.join(str(row.get('reason')).split())}"
                             for row in (credits.get('diverged') or [])[:5])
            alerts.append(f'visszavetel pontja nem ment vissza {unresolved}: {rows or "nincs megnevezve"}')
        ages = credits.get('pendingByAge') or {}
        stuck = int(ages.get('under24h') or 0) + int(ages.get('over24h') or 0)
        if stuck:
            alerts.append(f'beragadt PENDING (visszavetel pontja) {stuck}, egy oranal regebbi')
    switches = summary.get('switches') or {}
    if switches.get('enabled') and not switches.get('write'):
        reason = 'nincs jovahagyas' if not switches.get('approvalSet') else 'az iras ki van kapcsolva'
        alerts.append(f'a UNAS-iras nem megy ({reason}): a pont csak probafuttatas, a vevo nem kapja meg')
    accruals = summary.get('accruals') or {}
    last = accruals.get('lastDoneAt')
    last_text = _parse_time(last).strftime('%Y-%m-%d %H:%M UTC') if last else 'meg nem volt'
    fresh = int((accruals.get('pendingByAge') or {}).get('under15m') or 0) + int(
        (accruals.get('pendingByAge') or {}).get('under1h') or 0)
    ok_line = (f'OK husegpont: 24 oran belul {int(accruals.get("doneLast24h") or 0)} iras, utolso: {last_text}, '
               f'friss PENDING {fresh}')

    return alerts, ok_line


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


# the summary's own keys: a 200 with another shape ({} or an error object) is unreadable, never an empty OK (barracuda, #426)
REQUIRED_KEYS = ('switches', 'accruals', 'reversals')


def shape_problem(summary):
    """Why the answer is not the summary, or None. Only the top-level keys and their kind: the fields under them may be added to."""
    if not isinstance(summary, dict):
        return 'nem objektum'
    missing = [key for key in REQUIRED_KEYS if not isinstance(summary.get(key), dict)]
    return f'hianyzo kulcs: {", ".join(missing)}' if missing else None


def main(argv):
    if ENV_MIXED and '--stdin' not in argv and '--minta' not in argv:
        print('RIASZT husegpont: a kornyezet vegyes: egy OS_FLOTTA_* nev hianyzik, mellette OS_HUSEGPONT_* all (az uj jelszo a regi cimre menne); valassz egy generaciot')
        return 2
    try:
        summary = json.load(sys.stdin) if '--stdin' in argv else read_live()
    except urllib.error.HTTPError as e:
        print(f'RIASZT husegpont: az osszesito nem olvashato (HTTP {e.code})')
        return 2
    except (urllib.error.URLError, OSError, ValueError) as e:
        print(f'RIASZT husegpont: az osszesito nem olvashato ({type(e).__name__})')
        return 2
    problem = shape_problem(summary)
    if problem:
        print(f'RIASZT husegpont: az osszesito nem olvashato ({problem})')
        return 2
    alerts, ok_line = itelet(summary, dt.datetime.now(dt.timezone.utc))
    if alerts:
        print('RIASZT husegpont: ' + '; '.join(alerts))
        return 1
    print(ok_line)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
