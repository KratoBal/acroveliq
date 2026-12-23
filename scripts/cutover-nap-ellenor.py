#!/usr/bin/env python3
"""ANSWERS: Hol tart az atallas napja, amit merni lehet belole? Egy sor az atallasi terv T- es E-lepeseinek merheto allapotairol
(acrobot 77434): az UNAS-import kapcsoloja, az OS -> UNAS keszletkuldes, a Medusa-vetites frissessege, az atiranyitasok szama a
Store API-n, es a T10 figyelo (os-t10-elso-24-ora-ellenor.py) osszesito sora. Utana a reszletek, soronkent.

CSAK OLVAS: egy bejelentkezes az OS-be (a flotta fiokjaval, mint a tobbi os-*-ellenor.py), harom GET (/health, /health/unas-import,
/health/medusa-projection), egy GET a Medusa Store API-n (/store/redirects, a publikus kulccsal), es a T10 szkript futtatasa (az is
csak olvas). Semmit nem ir.

  python3 cutover-nap-ellenor.py                                    # az ELES OS es az eles bolt
  python3 cutover-nap-ellenor.py --teszt                            # a teszt OS es a teszt bolt (a flotta smoke-fiokjaval)
  python3 cutover-nap-ellenor.py --unas-import off --keszlet-kuldes on --atiranyitas-min 2000
                                                                    # az atallas utan elvart allapot: elteres = RIASZT
  python3 cutover-nap-ellenor.py --t10-nelkul                       # a T10 nelkul (gyors)
  python3 cutover-nap-ellenor.py --minta adat.json --most 2026-12-21T20:00:00Z   # a halozat helyett egy fajlbol (kalibralas)

  T9 (acrobot 77508): a Wallet kapcsoloi (K24) az OS GET /health/wallet `switches` mezojebol; a merokodok (K13) a kirakat
  /api/health/release `merokodok` mezojebol (commerce #1191), csak KIRAKAT_BASE es KIRAKAT_HOZZAFERES (a kirakat-vedelem
  `felhasznalo:jelszo` FAJLJA) mellett. Elvart ertek: --wallet on|off (on mellett az Apple es a Google is kesz kell legyen),
  --merokodok on|off (on: mind a harom). Elvart ertek nelkul csak kiirja.
  E6 (acrobot 77759, barracuda 77756): a kitoltetlen jogi szovegek szama a kirakat /api/health/lablec-szovegek
  `legal_placeholder_count` mezojebol (commerce #1195), ugyanazzal a kirakat-hozzaferessel. ELESEN az elvart ertek 0: ha mert es
  nem 0, RIASZT (a valasz `status`-a ettol szandekosan nem valtozik); ELESEN a NEM MERT is riaszt (nincs kirakat-cim vagy
  hozzaferes, vagy a kirakat meg nem mondja): egy elfelejtett kirakat-valtozo ne adjon zoldet. A teszten csak kiirja, hacsak a
  --jogi-helyorzo N ki nem mondja az elvarast: akkor ott is.
  JOGI VERZIO (barracuda 77902, acrobot 77903): a bolt GET /health/legal-version valasza (commerce #1200, hitelesites nelkul): melyik
  jogi verziot rogziti most a kassza, es honnan. Rossz OS-token (401) mellett a kassza CSENDBEN a tartalek verziot rogziti, mikozben a
  level-render masik verzio szoveget kuldi. ELESEN RIASZT: a forras `fallback`; `os-stale` 10 percnel regebbi (vagy ido nelkuli)
  olvasassal; az OS aktiv verzioja nem teljes (`os_complete` false); a kassza nem az OS-bol rogzit (`record_uses_os` false); vagy a
  valasz nem mert (regi bolt). A teszten ugyanezek FIGYELEM-kent allnak.
  KORNYEZET (felulirja az alapot): OS_FLOTTA_BASE, OS_FLOTTA_EMAIL, OS_FLOTTA_JELSZO (a jelszo FAJLJA), MEDUSA_STORE_BASE es
  MEDUSA_STORE_KULCS (egy fajl utja, benne a bolt publikus kulcsa, pk_...). Kulcs nelkul az atiranyitas-szam NEM MERHETO, es a sor
  kimondja. A T10 ugyanezt az OS-t kapja.

MIT MOND ES MIT NEM:
  - Az UNAS-import es a keszletkuldes allapotat MERI (az OS maga mondja meg a hatasos allapotot). Elvart ertek nelkul csak kiirja;
    a --unas-import es a --keszlet-kuldes adja meg, mi a helyes az adott lepesnel. Ha a kapcsolo off, de egy UNAS -> OS munka megis
    bekapcsoltnak latszik, az onmagaban RIASZT (a kapcsolonak mindet le kell vinnie).
  - A MEDUSA_PROJECT_OMNIBUS erteket egyik health sem mutatja: a sor mindig NEM MERHETO-kent nevezi meg.
  - A vetites: ki van kapcsolva, a legutolso kor FAILED vagy ERROR, vagy ket kor idejenel (+10 perc) regebben futott -> RIASZT. Ha
    meg nem futott kor (frissen indult), az FIGYELEM. Az arfutas hibai (priceFailures) FIGYELEM, darabszammal.
  - Az atiranyitasok: a /store/redirects sorainak szama. A --atiranyitas-min alatt RIASZT (alap: 1, tehat az ures lista riaszt).

KILEPES: 0 OK, 1 RIASZT, 2 nem olvashato (a bejelentkezes, egy health, a BEALLITOTT Store API, vagy a T10 maga 2-vel lepett ki).
"""
import argparse
import base64
import http.cookiejar
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
T10 = os.path.join(HERE, 'os-t10-elso-24-ora-ellenor.py')
ELES = {'os': 'https://api.acropora.hu', 'email': 'flotta@acropora.hu', 'jelszo': '/home/marveen/marveen/store/.os-flotta-jelszo',
        'store': 'https://commerce.acropora.hu'}
TESZT = {'os': 'https://api-staging.acropora.hu', 'email': 'flotta-smoke-admin@acropora.hu',
         'jelszo': '/home/marveen/marveen/exchange/stage-smoke/admin-password', 'store': 'https://commerce-stage.acropora.hu'}
JOGI_VERZIO_ELAVULT_PERC = 10  # an os-stale legal version read older than this alerts (barracuda 77902)
VETITES_TURES_PERC = 10  # minutes over two round intervals before the projection counts as stale
T10_IDOKORLAT_MP = 600
OMNIBUS = 'MEDUSA_PROJECT_OMNIBUS (egyik health sem mutatja)'


class Unreadable(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A request that carries a secret follows no redirect: urllib would take the Authorization header to the new address, whatever it
    is (measured by barracuda, #552). A 3xx becomes an HTTP error, so the answer counts as unreadable."""

    def redirect_request(self, *args, **kwargs):
        return None


def _time(text):
    if not isinstance(text, str):
        return None
    try:
        return datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None


def _get(opener, url, headers=None):
    try:
        with opener.open(urllib.request.Request(url, headers={'Accept': 'application/json', **(headers or {})}), timeout=60) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as error:
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: HTTP {error.code}') from None
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: {type(error).__name__}') from None


def read_live(cfg, t10):
    try:
        password = open(cfg['jelszo'], encoding='utf-8').read().strip()
    except OSError as error:
        raise Unreadable(f'a jelszofajl nem olvashato ({type(error).__name__})') from None
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    login = urllib.request.Request(cfg['os'] + '/auth/login/password',
                                   data=json.dumps({'email': cfg['email'], 'password': password}).encode(),
                                   headers={'Content-Type': 'application/json'}, method='POST')
    try:
        opener.open(login, timeout=30).read()
    except urllib.error.HTTPError as error:
        raise Unreadable(f'OS belepes: HTTP {error.code}') from None
    except (urllib.error.URLError, TimeoutError) as error:
        raise Unreadable(f'OS belepes: {type(error).__name__}') from None
    data = {
        'osHealth': _get(opener, cfg['os'] + '/health'),
        'unasImport': _get(opener, cfg['os'] + '/health/unas-import'),
        'projection': _get(opener, cfg['os'] + '/health/medusa-projection'),
        # T9 / K24: the Wallet switches as the OS reads them (GET /health/wallet `switches`; no customer data in the answer)
        'wallet': (_get(opener, cfg['os'] + '/health/wallet') or {}).get('switches'),
        'redirects': None,
        'merokodok': None,
    }
    # T9 / K13: the storefront's own answer (commerce #1191), only with an address and the storefront protection's access file
    if cfg.get('kirakat') and cfg.get('kirakat_hozzaferes'):
        try:
            cred = open(cfg['kirakat_hozzaferes'], encoding='utf-8').read().strip()
        except OSError as error:
            raise Unreadable(f'a kirakat hozzaferes-fajlja nem olvashato ({type(error).__name__})') from None
        # the password travels in the header: https only (plain http only to this machine, for the tests' stand-in)
        cim = urllib.parse.urlparse(cfg['kirakat'])
        if cim.scheme != 'https' and cim.hostname not in ('127.0.0.1', 'localhost'):
            raise Unreadable('a kirakat-cim nem https: a hozzaferest nyilt csatornan nem kuldom')
        auth = 'Basic ' + base64.b64encode(cred.encode('utf-8')).decode('ascii')
        body = _get(urllib.request.build_opener(NoRedirect), cfg['kirakat'] + '/api/health/release', {'Authorization': auth})
        data['merokodok'] = body.get('merokodok') if isinstance(body.get('merokodok'), dict) else 'regi'
        # E6: the unfilled legal texts (commerce #1195); an older storefront does not say it
        body = _get(urllib.request.build_opener(NoRedirect), cfg['kirakat'] + '/api/health/lablec-szovegek', {'Authorization': auth})
        n = body.get('legal_placeholder_count')
        data['jogiHelyorzo'] = n if isinstance(n, int) and not isinstance(n, bool) else 'regi'

    if cfg.get('kulcs'):
        try:
            key = open(cfg['kulcs'], encoding='utf-8').read().strip()
        except OSError as error:
            raise Unreadable(f'a bolt kulcsfajlja nem olvashato ({type(error).__name__})') from None
        body = _get(urllib.request.build_opener(), cfg['store'] + '/store/redirects', {'x-publishable-api-key': key})
        if not isinstance(body.get('redirects'), list):
            raise Unreadable('/store/redirects: nincs redirects lista')
        data['redirects'] = len(body['redirects'])
    # the legal version the checkout records (commerce #1200; public, no key): an older shop answers 404 and is said as not measured
    try:
        body = _get(urllib.request.build_opener(), cfg['store'] + '/health/legal-version')
        data['jogiVerzio'] = body.get('legal_version') if isinstance(body.get('legal_version'), dict) else 'regi'
    except Unreadable as error:
        if not str(error).endswith('HTTP 404'):
            raise
        data['jogiVerzio'] = 'regi'
    if t10:
        env = {**os.environ, 'OS_FLOTTA_BASE': cfg['os'], 'OS_FLOTTA_EMAIL': cfg['email'], 'OS_FLOTTA_JELSZO': cfg['jelszo']}
        try:
            r = subprocess.run([sys.executable, T10], env=env, capture_output=True, text=True, timeout=T10_IDOKORLAT_MP)
            data['t10'] = {'code': r.returncode, 'line': (r.stdout.strip().splitlines() or [''])[0]}
        except subprocess.TimeoutExpired:
            data['t10'] = {'code': 2, 'line': f'NEM MERHETO T10: {T10_IDOKORLAT_MP} mp alatt nem vegzett'}
    return data


def itelet(data, now, elvart):
    """data: the health answers, the redirect count, the T10 result. Returns (alerts, warnings, parts of the line, t10 code)."""
    alerts, warnings, parts = [], [], []

    u = data.get('unasImport') or {}
    state = u.get('unasImport')
    to_os = u.get('unasToOs') or {}
    stock = (u.get('osToUnas') or {}).get('stockPush')
    parts.append(f'unas-import {state if state in ("on", "off") else "?"}' + (f' (elvart {elvart["unas"]})' if elvart.get('unas') else ''))
    if state not in ('on', 'off'):
        alerts.append('az UNAS-import allapota nem olvashato a /health/unas-import valaszabol')
    elif elvart.get('unas') and state != elvart['unas']:
        alerts.append(f'az UNAS-import {state}, az elvart {elvart["unas"]}')
    if state == 'off':
        on = sorted(k for k, v in to_os.items() if v is True)
        if on:
            alerts.append(f'az UNAS-import off, megis bekapcsoltnak latszik: {", ".join(on)}')
    stock_txt = 'on' if stock is True else 'off' if stock is False else '?'
    parts.append(f'keszlet-kuldes {stock_txt}' + (f' (elvart {elvart["keszlet"]})' if elvart.get('keszlet') else ''))
    if stock_txt == '?':
        alerts.append('az OS -> UNAS keszletkuldes allapota nem olvashato')
    elif elvart.get('keszlet') and stock_txt != elvart['keszlet']:
        alerts.append(f'a keszletkuldes {stock_txt}, az elvart {elvart["keszlet"]}')

    p = data.get('projection') or {}
    last = p.get('lastRound') or None
    interval = p.get('intervalMinutes') if isinstance(p.get('intervalMinutes'), (int, float)) else 30
    if p.get('enabled') is not True:
        parts.append('vetites KI')
        alerts.append('a Medusa-vetites ki van kapcsolva (enabled nem true)')
    elif not last:
        parts.append('vetites meg nem futott')
        warnings.append(f'a vetitesnek meg nincs kore (indult: {p.get("schedulerStartedAt") or "?"})')
    else:
        finished = _time(last.get('finishedAt')) or _time(last.get('startedAt'))
        age = round((now - finished).total_seconds() / 60) if finished else None
        outcome = last.get('outcome')
        parts.append(f'vetites {age if age is not None else "?"} perce {outcome or "?"}')
        if outcome in ('FAILED', 'ERROR'):
            alerts.append(f'a legutolso vetito kor {outcome}')
        if age is None:
            alerts.append('a legutolso vetito kor ideje nem olvashato')
        elif age > 2 * interval + VETITES_TURES_PERC:
            alerts.append(f'a vetites {age} perce nem futott (ket kor {2 * interval} perc)')
        failures = last.get('priceFailures') or {}
        if isinstance(failures, dict) and failures:
            warnings.append('arfutas hibai: ' + ', '.join(f'{k} {v}' for k, v in sorted(failures.items())))

    n = data.get('redirects')
    if n is None:
        parts.append('atiranyitas NEM MERT (nincs bolt-kulcs)')
    else:
        parts.append(f'atiranyitas {n}')
        if n < elvart.get('atiranyitas_min', 1):
            alerts.append(f'{n} atiranyitas a Store API-n, a minimum {elvart.get("atiranyitas_min", 1)}')

    w = data.get('wallet')
    if not isinstance(w, dict):
        parts.append('wallet ?')
        alerts.append('a Wallet kapcsoloi nem olvashatok a /health/wallet valaszabol')
    else:
        on = w.get('walletEnabled') is True
        parts.append(f'wallet {"be" if on else "ki"}' + (f' (elvart {elvart["wallet"]})' if elvart.get('wallet') else ''))
        if elvart.get('wallet') and ('on' if on else 'off') != elvart['wallet']:
            alerts.append(f'a Wallet {"be" if on else "ki"}, az elvart {elvart["wallet"]}')
        if on and not (w.get('appleReady') is True and w.get('googleReady') is True):
            alerts.append(f'a Wallet be van kapcsolva, de nem kesz: appleReady {json.dumps(w.get("appleReady"))}, googleReady {json.dumps(w.get("googleReady"))}')

    m = data.get('merokodok')
    if m is None or m == 'regi':
        why = 'nincs kirakat-cim vagy hozzaferes' if m is None else 'a kirakat meg nem mondja'
        parts.append(f'merokodok NEM MERT ({why})')
        # A STATED EXPECTATION CANNOT PASS UNMEASURED (barracuda, #541): a forgotten env variable would turn the T9 check green
        if elvart.get('merokodok'):
            alerts.append(f'a merokodok elvart allapota ({elvart["merokodok"]}) nem mert: {why}')
    else:
        set_ = [k for k in ('ga4', 'ads', 'meta') if m.get(k) is True]
        parts.append(f'merokodok {"+".join(set_) if set_ else "egyik sem"}' + (f' (elvart {elvart["merokodok"]})' if elvart.get('merokodok') else ''))
        if elvart.get('merokodok') == 'on' and len(set_) < 3:
            alerts.append(f'a merokodok nincsenek mind beallitva (ga4/ads/meta), csak: {", ".join(set_) or "egyik sem"}')
        if elvart.get('merokodok') == 'off' and set_:
            alerts.append(f'merokod all, pedig az elvart off: {", ".join(set_)}')

    j = data.get('jogiHelyorzo')
    # live, the expected count is 0 without asking (acrobot 77759); a stated --jogi-helyorzo also makes the unmeasured alert
    jogi_elvart = elvart.get('jogi') if elvart.get('jogi') is not None else (0 if elvart.get('eles') else None)
    if j is None or j == 'regi':
        why = 'nincs kirakat-cim vagy hozzaferes' if j is None else 'a kirakat meg nem mondja'
        parts.append(f'jogi helyorzo NEM MERT ({why})')
        # live the expectation is always there (0), so live an unmeasured count alerts without the switch (barracuda, #546)
        if jogi_elvart is not None:
            alerts.append(f'a jogi helyorzok elvart szama ({jogi_elvart}) nem mert: {why}')
    else:
        parts.append(f'jogi helyorzo {j}' + (f' (elvart {jogi_elvart})' if jogi_elvart is not None else ''))
        if jogi_elvart is not None and j != jogi_elvart:
            alerts.append(f'{j} jogi szoveg kitoltetlen a kirakaton (legal_placeholder_count), az elvart {jogi_elvart}')

    # the legal version the checkout records (barracuda 77902): live a problem alerts, on the test it is a warning
    lv = data.get('jogiVerzio')
    gond = []
    if not isinstance(lv, dict):
        why = 'a bolt meg nem mondja' if lv == 'regi' else 'nincs adat'
        parts.append(f'jogi verzio NEM MERT ({why})')
        gond.append(f'a kassza jogi verzioja nem mert: {why}')
    elif not lv.get('record_uses_os'):
        parts.append(f'jogi verzio nem az OS-bol (mode {lv.get("mode")}, fogyasztobarat {"be" if lv.get("fogyasztobarat_enabled") else "ki"})')
        gond.append('a kassza nem az OS aktiv jogi verziojat rogziti (record_uses_os false)')
    else:
        src, ver = lv.get('source'), lv.get('recorded_now')
        parts.append(f'jogi verzio {ver} ({src})')
        ok = str(lv.get('problem') or '')[:160]
        if src == 'fallback':
            gond.append(f'a kassza a tartalek jogi verziot rogziti ({ver}), az OS nem valaszolt' + (f': {ok}' if ok else ''))
        elif src == 'os-stale':
            read = _time(lv.get('read_at'))
            age = None if read is None else (now - read).total_seconds() / 60
            if age is None or age > JOGI_VERZIO_ELAVULT_PERC:
                gond.append('a kassza jogi verzioja elavult OS-valaszbol jon (' + ('ido nelkul' if age is None else f'{int(age)} perce') + ')')
            else:
                warnings.append(f'a jogi verzio az OS {int(age)} perces valaszabol jon (os-stale)')
        elif src != 'os':
            gond.append(f'a jogi verzio forrasa ismeretlen: {src}')
        if lv.get('os_complete') is False:
            gond.append(f'az OS aktiv jogi verzioja nem teljes (os_complete false): {ver}')
    (alerts if elvart.get('eles') else warnings).extend(gond)

    t10 = data.get('t10')
    t10_code = None
    if t10 is None:
        parts.append('T10 nem futott')
    else:
        t10_code = t10.get('code')
        parts.append({0: 'T10 OK', 1: 'T10 RIASZT', 2: 'T10 NEM MERHETO'}.get(t10_code, f'T10 kilepes {t10_code}'))
        if t10_code == 1:
            alerts.append('a T10 figyelo riaszt (a sora lent)')
    return alerts, warnings, parts, t10_code


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--teszt', action='store_true')
    ap.add_argument('--unas-import', choices=('on', 'off'))
    ap.add_argument('--keszlet-kuldes', choices=('on', 'off'))
    ap.add_argument('--atiranyitas-min', type=int, default=1)
    ap.add_argument('--t10-nelkul', action='store_true')
    ap.add_argument('--wallet', choices=('on', 'off'))
    ap.add_argument('--merokodok', choices=('on', 'off'))
    ap.add_argument('--jogi-helyorzo', type=int, help='a kitoltetlen jogi szovegek elvart szama (elesen alapbol 0)')
    ap.add_argument('--minta')
    ap.add_argument('--most')
    a = ap.parse_args()
    cim = 'TESZT' if a.teszt else 'ELES'
    alap = TESZT if a.teszt else ELES
    cfg = {'os': os.environ.get('OS_FLOTTA_BASE') or alap['os'], 'email': os.environ.get('OS_FLOTTA_EMAIL') or alap['email'],
           'jelszo': os.environ.get('OS_FLOTTA_JELSZO') or alap['jelszo'], 'store': os.environ.get('MEDUSA_STORE_BASE') or alap['store'],
           'kulcs': os.environ.get('MEDUSA_STORE_KULCS') or '', 'kirakat': os.environ.get('KIRAKAT_BASE') or '',
           'kirakat_hozzaferes': os.environ.get('KIRAKAT_HOZZAFERES') or ''}
    now = _time(a.most) if a.most else datetime.now(timezone.utc)
    if now is None:
        print(f'NEM MERHETO CUTOVER {cim}: a --most nem ISO ido')
        return 2
    try:
        if a.minta:
            with open(a.minta, encoding='utf-8') as f:
                data = json.load(f)
        else:
            data = read_live(cfg, not a.t10_nelkul)
    except Unreadable as error:
        print(f'NEM MERHETO CUTOVER {cim}: {error}')
        return 2
    except (OSError, ValueError) as error:
        print(f'NEM MERHETO CUTOVER {cim}: a minta nem olvashato ({type(error).__name__})')
        return 2

    elvart = {'unas': a.unas_import, 'keszlet': a.keszlet_kuldes, 'atiranyitas_min': a.atiranyitas_min, 'wallet': a.wallet,
              'merokodok': a.merokodok, 'jogi': a.jogi_helyorzo, 'eles': not a.teszt}
    alerts, warnings, parts, t10_code = itelet(data, now, elvart)
    commit = str(((data.get('osHealth') or {}).get('application') or {}).get('commit') or '?')[:8]
    head = 'RIASZT' if alerts else 'NEM MERHETO' if t10_code == 2 else 'OK'
    print(f'{head} CUTOVER {cim}: ' + ', '.join(parts) + f' | NEM MERHETO: {OMNIBUS} | os {commit}')
    for x in alerts:
        print(f'  RIASZT    {x}')
    for x in warnings:
        print(f'  FIGYELEM  {x}')
    if data.get('t10'):
        print(f'  T10       {data["t10"].get("line", "")}')
    if alerts:
        return 1
    return 2 if t10_code == 2 else 0


if __name__ == '__main__':
    sys.exit(main())
