#!/usr/bin/env python3
"""ANSWERS: Rendben van-e az eles Wallet-lanc (Apple push, Google osztaly, a kartya-level ujrakuldes)? Egy sor: OK, vagy RIASZT az okkal.

Kartya ec749b25 (acrobot 66019): az eles OS GET /health/wallet vegpontjat olvassa (#3197, orders.view), a flotta OS-fiokjaval
(flotta@acropora.hu, a jelszo store/.os-flotta-jelszo, 0600), mint az os-husegpont-ellenor.py. Csak olvas: egy bejelentkezes es egy GET,
a sutit nem menti. A vegpont csak darabszamot, idot es kimenet-nevet ad, vevoadatot nem; ez a sor sem tartalmaz ilyet.

NEV: NEM `os-wallet-ellenor.py`, mert az mar a kartya-LINK ellenorzoje (#429). Ez az EGESZSEG ellenorzoje.

  python3 os-wallet-egeszseg-ellenor.py                      # az eles OS, egy sor
  python3 os-wallet-egeszseg-ellenor.py --minta valasz.json  # a halozat helyett egy fajlbol (kalibralas, kezi ujraertekeles)
  python3 os-wallet-egeszseg-ellenor.py --stdin              # az osszesito JSON a stdin-rol (mint az os-husegpont-ellenor.py)
  python3 os-wallet-egeszseg-ellenor.py --wallet-be-kell     # RIASZT akkor is, ha a Wallet ki van kapcsolva (lasd lent)

KILEPES: 0 OK, 1 RIASZT, 2 nem olvashato. A 2 nem riasztas: egy figyelo ne mondjon OK-t olyasmire, amit nem tudott elolvasni, de ne is
kiabaljon olyan miatt, ami meg nincs elesben. Ide tartozik, hogy a vegpont meg 404 (a #3197 nincs elesben: a Wallet-egeszseg vegpont
ismeretlen), a bejelentkezes, a HTTP 401/403/5xx, a JSON, es egy 200-as valasz, aminek nincs switches, google, apple, oldCards es
refreshMail objektuma.

RIASZT, KUSZOBOKKAL ES INDOKKAL (a kuszobok a fajl elejen allo allandok):

  1. APNS PUSH HIBA 24 ORAN BELUL, kodokkal. RIASZT, ha az utolso push-kor NEM tiszta (outcome partial vagy failed), VAGY az elmult 24 oran
     osszes hibaja >= 3 (PUSH_HIBA_KUSZOB).
     Indok: a push ritka (egy szovegmentes, egy kep) es ismetlodik, ezert EGY atmeneti hiba egy eszkozon (APNS_TIMEOUT) a kovetkezo tiszta
     korrel elmuluk: riasztani ra zaj. Amit latni kell: az UTOLSO kor meg hibas (a lanc most nem mukodik), vagy sorozatos hiba. A
     halott token torlese (removed, HTTP 410) NEM hiba: az eszkoz ujra regisztral, ha ujra hozzaadja a kartyat. A kimenet a kodokat
     nevezi meg (a vegpont rovid, rogzitett kodjai: APNS_TIMEOUT, HTTP <allapot> <ok>, REGISTRATIONS_UNREADABLE...).
  2. A GOOGLE OSZTALY not_found, MIUTAN MAR VOLT SIKERES FRISSITES. RIASZT, ha az utolso frissites kimenete not_found ES van korabbi
     sikeres (lastSuccessAt, kisebb, mint az utolso ideje).
     Indok: a not_found onmagaban NORMALIS, amig senki nem mentett kartyat (az elso mentes hozza letre az osztalyt). Ha viszont az osztaly
     mar letezett (volt `updated`), es most nincs, az torles vagy mas kibocsato: a kiadott Google kartyak nem frissulnek tobbe.
  3. A KARTYA-LEVEL UJRAKULDES BEAKADT SORAI, ORAKBAN MERVE. RIASZT, ha a legregebbi NYITOTT (sentAt nelkuli) sor `oldestOpenAt` ideje
     legalabb UJRAKULDES_BEAKADT_ORA (2) oraval regebbi a vegpont sajat ideje (`generatedAt`) elott.
     Indok: egy 200 levelbol allo kuldes percekig tart, a foglalas 30 perc utan jar le; az atmeneti hiba (egy levelezo-hiba) utan Balazs
     ujra kuldhet, ezert egy ELSO beakadas nem riaszt: a 2 ora annyi, hogy a kovetkezo, ember inditotta probalkozas (vagy az ellenor
     kovetkezo orajas futasa) lefusson, es meg ne legyen napokig tarto, tennivalo nelkuli piros. A kor a sor LEGUTOBBI foglalasanak
     ideje (egy atvetel megujitja), tehat "az utolso probalkozas ota eltelt ido". A pending (fut) sor is nyitott, de frissen nem riaszt.
     A kor a vegpont idejehez van merve, nem a helyi orahoz: az orak kozti elteres ne riasszon.
     REGI VEGPONT (az `oldestOpenAt` mezo nelkul, a #3197 elso valtozata): a korabbi szabaly marad, az `unconfirmed` > 0 riaszt (legalabb
     fel orja allo sor), mert a mezo hianyaban nincs kor.

  4. AZ APPLE TANUSITVANY LEJARATA (task wallet-tanusitvany-lejarat, kartya 63b460ec). RIASZT, ha az aloiro (Pass Type ID) vagy a WWDR
     koztes tanusitvany `daysLeft` erteke 30 (TANUSITVANY_LEJARAT_NAP) alatt van, a lejart (0 vagy negativ) maskent nevezve, VAGY a
     `notAfter` / `daysLeft` nem olvashato (a PEM nem ertelmezheto: egy olvashatatlan tanusitvanyra nem mondunk OK-t).
     Indok: az aloiro tanusitvany EGYSZERRE irja ala a pass-t ES ez a Wallet push TLS kliens-tanusitvanya, tehat egy lejarat mindkettot
     elviszi, es az 1. szabaly csak UTANA szolna (a push-hiba kodja nem a lejaratot nevezi meg). A 30 nap eleg egy ujitasra (Apple
     fejlesztoi portal, uj PEM, ujrainditas: a konfig az indulaskor toltodik be). A mezo a `GET /health/wallet` `apple.certificates`
     agabol jon (acropora-os #3252); a regi vegpontnal (a mezo nelkul) NEM riaszt, csak az OK sor vegen jelzi, hogy a lejarat nem
     merheto (mint az `oldestOpenAt` regi alakja). Ha az Apple be van allitva (`apple.configured` igaz), de a `certificates` null, az is RIASZT: a vegpont ezt nem adhatja (az
     appleReady a betoltott konfigot kivanja), tehat a lejarat csendben nem merodne.
     A mobil APNs kulcs (.p8) nem tanusitvany, ennek nincs lejarata, ez nem resze.

AMIT NEM RIASZT (kimondva, hogy ne az legyen a kerdes):
  - A GOOGLE OSZTALY not_found, AMIG MEG NEM VOLT SIKERES FRISSITES: az OK sor kimondja a miertet (az osztalyt az elso Google-mentes hozza letre).
    A 'soha nem letezett' es az 'eltunt' csak elozmeny alapjan kulonboztetheto meg; a vegpont a Google-mentesek szamat nem adja.
  - A KIKAPCSOLT WALLET (`switches.walletEnabled` hamis): alapbol OK, a sor vegen "Wallet KI" jelzessel. SZANDEKOS: a figyelo nem tudhatja,
    hogy a kikapcsolas szandekos-e (egy meg nem eloesitett vagy szandekosan leallitott Wallet is igy nez ki). Ahol a Wallet elesben BE KELL,
    hogy legyen (a telepites utan elveszett kornyezeti valtozo ugyanigy nez ki), az utemezes a `--wallet-be-kell` kapcsolot adja: akkor a
    kikapcsolt Wallet RIASZT. A kapcsolot az ellenorzes ute (acrobot) kapcsolja be, amint a Wallet elesben bekapcsolt.
  - A Google `rejected` vagy `failed` utolso kimenet. A Google-frissites csak egy mentes
vagy egy indulas utan fut, tehat egy elutasitas napokig az "utolso" maradhat gyogyulas nelkul is: tartosan piros lenne, anelkul hogy
barki tehetne valamit. A sor a kimenetet kiirja (OK soraban is), de nem riaszt. Ha ez kell, a koveto lepes egy "elutasitas ota X ora" mezo.

A sorban csak darabszam, ido es kimenet-nev all, vevo-adat nem.
"""
import http.cookiejar
import datetime as dt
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
PATH = '/health/wallet'

PUSH_HIBA_KUSZOB = 3  # the 24 hour failures from which a push alone raises the alarm, whatever the last run was
UJRAKULDES_BEAKADT_ORA = 2  # hours since the oldest open re-send row's last claim from which it is stuck
TANUSITVANY_LEJARAT_NAP = 30  # whole days left on an Apple certificate below which it alerts (a renewal needs a portal visit and a restart)
REQUIRED_KEYS = ('switches', 'google', 'apple', 'oldCards', 'refreshMail')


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
    """Why the answer is not the Wallet summary, or None. Only the top-level keys and their kind: the fields under them may be added to."""
    if not isinstance(summary, dict):
        return 'nem objektum'
    missing = [key for key in REQUIRED_KEYS if not isinstance(summary.get(key), dict)]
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


def itelet(summary, require_wallet=False):
    """The verdict: (alerts, ok_line). Pure: the same summary gives the same answer (the calibration runs it on sample files)."""
    alerts = []
    push = ((summary.get('apple') or {}).get('push')) or {}
    last = push.get('last') or None
    day = push.get('last24h') or {}
    failed = _int(day.get('failed'))
    codes = push.get('failureCodes24h') or {}
    last_dirty = bool(last) and last.get('outcome') in ('partial', 'failed')
    if last_dirty or failed >= PUSH_HIBA_KUSZOB:
        why = []
        if last_dirty:
            why.append(f'az utolso kor {last.get("outcome")}')
        if failed >= PUSH_HIBA_KUSZOB:
            why.append(f'24 oran {failed} hiba')
        listed = ', '.join(f'{code} x{count}' for code, count in sorted(codes.items())[:5]) or 'kod nelkul'
        alerts.append(f'APNs push hiba ({"; ".join(why)}; kodok: {listed})')

    google = summary.get('google') or {}
    glast = google.get('last') or None
    success = google.get('lastSuccessAt')
    if glast and glast.get('outcome') == 'not_found' and success and success < glast.get('at', ''):
        alerts.append('a Google osztaly not_found, pedig mar volt sikeres frissites (a kiadott Google kartyak nem frissulnek)')

    refresh = summary.get('refreshMail') or {}
    stuck = _int(refresh.get('unconfirmed'))
    if 'oldestOpenAt' in refresh:
        oldest = _parse_time(refresh.get('oldestOpenAt'))
        now = _parse_time(summary.get('generatedAt')) or dt.datetime.now(dt.timezone.utc)
        if oldest is not None:
            hours = (now - oldest).total_seconds() / 3600
            if hours >= UJRAKULDES_BEAKADT_ORA:
                alerts.append(
                    f'a kartya-level ujrakuldes legregebbi nyitott sora {hours:.1f} oraja all '
                    f'(kuszob {UJRAKULDES_BEAKADT_ORA} ora; fut {_int(refresh.get("pending"))}, lejart {stuck})')
    elif stuck > 0:
        alerts.append(f'a kartya-level ujrakuldes {stuck} sora beakadt (foglalt, sentAt nelkul, a foglalas lejart: legalabb fel orja)')

    cert_text = ''
    apple = summary.get('apple') or {}
    certificates = apple.get('certificates')
    if apple.get('configured') and isinstance(certificates, dict):
        shown = []
        for key, label in (('signer', 'alairo'), ('wwdr', 'WWDR')):
            cert = certificates.get(key)
            days = cert.get('daysLeft') if isinstance(cert, dict) else None
            if not isinstance(days, int) or isinstance(days, bool) or not _parse_time(cert.get('notAfter')):
                alerts.append(f'az Apple {label} tanusitvany lejarata nem olvashato (a PEM nem ertelmezheto)')
            elif days <= 0:
                alerts.append(f'az Apple {label} tanusitvany LEJART ({cert.get("notAfter")}): a pass-alairas es a Wallet push is elbukik')
            elif days < TANUSITVANY_LEJARAT_NAP:
                alerts.append(f'az Apple {label} tanusitvany {days} nap mulva jar le ({cert.get("notAfter")}; kuszob {TANUSITVANY_LEJARAT_NAP} nap)')
            else:
                shown.append(f'{days} nap ({label})')
        if shown:
            cert_text = '; Apple tanusitvany ' + ', '.join(shown)
    elif apple.get('configured') and 'certificates' not in apple:
        cert_text = '; Apple tanusitvany lejarata nem merheto (a vegpont meg nem adja)'
    elif apple.get('configured') and 'certificates' in apple:
        # the endpoint says Apple is ready AND has no certificates: appleReady needs the loaded Apple config, so this cannot be a real state
        # (barracuda on #441): the expiry would silently go unmeasured
        alerts.append('az Apple be van allitva (apple.configured igaz), de a vegpont nem ad tanusitvany-lejaratot (apple.certificates null): a lejarat nem merodik')

    switches = summary.get('switches') or {}
    if require_wallet and not switches.get('walletEnabled'):
        alerts.append('a Wallet ki van kapcsolva (switches.walletEnabled hamis), pedig be kell legyen')
    registrations = (summary.get('apple') or {}).get('registrations') or {}
    glast_text = f'{glast.get("outcome")} {glast.get("at")}' if glast else 'meg nem volt'
    if glast and glast.get('outcome') == 'not_found':
        # only reachable without an earlier success (the rule above alerts otherwise): said in the line so that an OK next to a not_found is
        # not read as a missed alarm (acrobot, task wallet-google-not-found)
        glast_text += ' (meg nem volt sikeres frissites: az osztalyt az elso Google-mentes hozza letre, ez nem riasztas)'
    ok_line = (
        f'OK wallet: Apple push 24 oran {_int(day.get("runs"))} kor, {_int(day.get("sent"))} elkuldve, {failed} hiba, '
        f'{_int(day.get("removed"))} torolt regisztracio; regisztralt eszkoz {_int(registrations.get("devices"))} '
        f'(24 oran +{_int(registrations.get("createdLast24h"))}); Google osztaly {google.get("classState", "?")}, utolso: {glast_text}; '
        f'ujrakuldes elkuldve {_int(refresh.get("sent"))}, fut {_int(refresh.get("pending"))}; '
        f'Wallet {"be" if switches.get("walletEnabled") else "KI"}{cert_text}'
    )
    return alerts, ok_line


def main(argv):
    if ENV_MIXED and '--stdin' not in argv and '--minta' not in argv:
        print('NEM OLVASHATO wallet: a kornyezet vegyes: egy OS_FLOTTA_* nev hianyzik, mellette OS_HUSEGPONT_* all (az uj jelszo a regi cimre menne); valassz egy generaciot')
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
        reason = ' (a #3197 vegpont meg nincs elesben)' if e.code == 404 else ''
        print(f'NEM OLVASHATO wallet: az osszesito nem olvashato (HTTP {e.code}){reason}')
        return 2
    except (urllib.error.URLError, OSError, ValueError, IndexError) as e:
        print(f'NEM OLVASHATO wallet: az osszesito nem olvashato ({type(e).__name__})')
        return 2
    problem = shape_problem(summary)
    if problem:
        print(f'NEM OLVASHATO wallet: az osszesito nem olvashato ({problem})')
        return 2
    alerts, ok_line = itelet(summary, require_wallet='--wallet-be-kell' in argv)
    if alerts:
        print('RIASZT wallet: ' + '; '.join(alerts))
        return 1
    print(ok_line)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
