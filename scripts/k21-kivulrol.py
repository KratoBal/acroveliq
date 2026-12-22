#!/usr/bin/env python3
"""ANSWERS: A K21 biztonsagi lista kivulrol, HTTP-n merheto tetelei rendben vannak-e egy kirakaton es egy commerce hatteren?
Tetelenkent egy sor: OK, HIBA vagy NEM MERT (az ok megnevezve). Megbizas: acrobot 77630; a lista:
exchange/commerce/K21-biztonsagi-lista-2026-12-15.md.

CSAK OLVAS: GET, HEAD es OPTIONS. Nem ir, nem regisztral, nem kuld webhookot. A hosztokat argumentumban kapja; beegetett
cim nincs, tehat eles hoszt ellen csak az fut, aki oda iranyitja.

  python3 k21-kivulrol.py --kirakat https://shop-staging.acropora.hu --backend https://commerce-stage.acropora.hu \\
      --kirakat-hozzaferes <fajl: felhasznalo:jelszo> --publikus-kulcs <fajl, benne pk_...> [--csp kikenyszerit|jelento]

  --kirakat-hozzaferes  a kirakat-vedelem (KIRAKAT_VEDELEM) Basic hozzaferese; csak https-cimre megy, a kimenetbe nem kerul.
  --publikus-kulcs      a bolt publikus kulcsa: a /store utak fejlecehez es egy termekoldal kivalasztasahoz.
  --csp                 a CSP elvart modja: kikenyszerit (Content-Security-Policy) vagy jelento (csak Report-Only).

TETELEK (a lista azonositoival):
  A1  a kirakat eles buildje: a HTML-ben nincs fejlesztoi build jele (development chunk, react-refresh, dev overlay)
  B1  a Medusa admin felulet (/app) kivulrol: 401, 403 vagy 404 (nem 200); --admin nyitva, ha a dontes az, hogy elesen marad
  B2  az /admin/* API token nelkul: 401
  B3  CORS: idegen es localhost Origin-re a /store, /admin es /auth elofeszitett kerese, es egy egyszeru GET a /store-ra, nem
      kap engedo ACAO-t
  B4  a hatter fejlecei: HSTS es nosniff
  C   a sutik jelzoi a kirakat lapjain es a hatteren: Secure es SameSite mindegyiken (a HttpOnly hianya kulon INFO sor, nem OK)
  D1  a kirakat fejlecei a kezdolapon, egy termekoldalon es a kepvagon: HSTS, nosniff, Referrer-Policy, Permissions-Policy, es
      keretezes-tiltas (frame-ancestors vagy X-Frame-Options); mindegyik pontosan EGYSZER
  D2  a CSP modja: kikenyszeritett vagy csak jelento (az elvart modhoz merve, ha meg van adva)
  D3  a hibaoldal nem arul el belsot: egy nem letezo termek a kirakaton es a hatteren, stack trace, belso ut, fajlnev nelkul;
      a kirakaton CSAK a 404 OK (/hu/termek/..., a lap utja), egy atiranyitas NEM MERT

KIVULROL NEM MERHETO, ES A SOR KIMONDJA, MIERT: A2-A7 (titkok es env-ertekek: a kontenerben), D4 (az X-Real-IP: csak korlatozott,
iro vagy kulso szolgaltatast hivo vegpontokon hat, a naplo dont), A4 webhook (a Medusa a /hooks/payment-re aláírás nelkul is 200-at
ad, es az alairast utana, aszinkron ellenorzi), E2 (REDIS_URL), F (iras kellene).

KILEPES: 0 ha nincs HIBA, 1 ha van, 2 ha egy megadott hoszt nem erheto el, vagy egy fajl nem olvashato.
"""
import argparse
import base64
import json
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

IDEGEN = ('https://idegen.example', 'http://localhost:9000', 'http://localhost:8000')
DEV_JELEK = ('/_next/static/development/', 'react-refresh', '__nextjs_original-stack-frame', 'webpack-hmr')
BELSO_JELEK = (re.compile(r'\n\s+at [\w.<>]+ \('), re.compile(r'node_modules/'), re.compile(r'/app/(apps|src|dist)/'),
               re.compile(r'\.(ts|tsx|js):\d+:\d+'), re.compile(r'(?i)\bselect .+ from "'))
KIRAKAT_FEJLECEK = ('strict-transport-security', 'x-content-type-options', 'referrer-policy', 'permissions-policy')


class Elerhetetlen(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=ssl.create_default_context()))


def keres(method, url, headers=None):
    """(status, headers as a list of (name lower, value), body text cut at 200 KB). A redirect is an answer, not followed."""
    req = urllib.request.Request(url, method=method, headers={'User-Agent': 'k21-kivulrol', **(headers or {})})
    try:
        with OPENER.open(req, timeout=30) as r:
            return r.status, [(k.lower(), v) for k, v in r.getheaders()], r.read(200_000).decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, [(k.lower(), v) for k, v in e.headers.items()], e.read(200_000).decode('utf-8', 'replace')
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise Elerhetetlen(f'{urllib.parse.urlparse(url).netloc}: {type(e).__name__}') from None


def fejlec(headers, name):
    return [v for k, v in headers if k == name]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--kirakat')
    ap.add_argument('--backend')
    ap.add_argument('--kirakat-hozzaferes')
    ap.add_argument('--publikus-kulcs')
    ap.add_argument('--csp', choices=('kikenyszerit', 'jelento'))
    ap.add_argument('--admin', choices=('zarva', 'nyitva'), default='zarva')
    a = ap.parse_args()
    if not a.kirakat and not a.backend:
        print('NEM MERHETO K21: sem --kirakat, sem --backend')
        return 2
    sorok = []

    def sor(allapot, tetel, mit, reszlet=''):
        sorok.append((allapot, tetel, mit, reszlet))

    kirakat_auth = {}
    if a.kirakat_hozzaferes:
        # the password travels in the header: https only (plain http only to this machine, for the tests' stand-in)
        cim = urllib.parse.urlparse(a.kirakat or '')
        if cim.scheme != 'https' and cim.hostname not in ('127.0.0.1', 'localhost'):
            print('NEM MERHETO K21: a kirakat-hozzaferest csak https-cimre kuldom')
            return 2
        try:
            cred = open(a.kirakat_hozzaferes, encoding='utf-8').read().strip()
        except OSError as e:
            print(f'NEM MERHETO K21: a kirakat hozzaferes-fajlja nem olvashato ({type(e).__name__})')
            return 2
        kirakat_auth = {'Authorization': 'Basic ' + base64.b64encode(cred.encode()).decode()}
    pk = None
    if a.publikus_kulcs:
        try:
            pk = re.search(r'pk_[A-Za-z0-9]+', open(a.publikus_kulcs, encoding='utf-8').read()).group(0)
        except (OSError, AttributeError) as e:
            print(f'NEM MERHETO K21: a publikus kulcs nem olvashato ({type(e).__name__})')
            return 2
    store_h = {'x-publishable-api-key': pk} if pk else {}

    try:
        termek_ut, kep = None, None
        if a.backend:
            b = a.backend.rstrip('/')
            # the expected state is a decision (E2: DISABLE_MEDUSA_ADMIN; barracuda, #542): closed by default, --admin nyitva when it stays
            st, _, _ = keres('GET', b + '/app')
            zarva = st in (401, 403, 404)
            sor('OK' if zarva == (a.admin == 'zarva') else 'HIBA', 'B1', f'admin felulet /app (elvart {a.admin})', f'HTTP {st}')
            st, _, _ = keres('GET', b + '/admin/customers')
            sor('OK' if st == 401 else 'HIBA', 'B2', '/admin/customers token nelkul', f'HTTP {st}')
            for ut, modszer in (('/store/products', 'GET'), ('/admin/users', 'GET'), ('/auth/customer/emailpass', 'POST')):
                for origin in IDEGEN:
                    st, h, _ = keres('OPTIONS', b + ut, {'Origin': origin, 'Access-Control-Request-Method': modszer})
                    acao = fejlec(h, 'access-control-allow-origin')
                    rossz = any(v.strip() in ('*', origin) for v in acao)
                    sor('HIBA' if rossz else 'OK', 'B3', f'CORS {ut} <- {origin}', f'ACAO {acao or "nincs"}')
            # a simple GET goes without a preflight in the browser: its own answer's ACAO counts too (barracuda, #542)
            for origin in IDEGEN:
                _, hg, _ = keres('GET', b + '/store/products?limit=1&fields=id', {**store_h, 'Origin': origin})
                acao = fejlec(hg, 'access-control-allow-origin')
                rossz = any(v.strip() in ('*', origin) for v in acao)
                sor('HIBA' if rossz else 'OK', 'B3', f'CORS GET /store/products <- {origin}', f'ACAO {acao or "nincs"}')
            st, h, body = keres('GET', b + '/store/products?limit=1&fields=handle,thumbnail', store_h)
            hiany = [n for n in ('strict-transport-security', 'x-content-type-options') if not fejlec(h, n)]
            sor('HIBA' if hiany else 'OK', 'B4', 'hatter fejlecei', f'hianyzik: {", ".join(hiany)}' if hiany else f'HTTP {st}')
            if pk and st == 200:
                try:
                    p = (json.loads(body).get('products') or [None])[0] or {}
                    # the product page is /hu/termek/{handle} (commerce SEO P0 7d); the old /products/ path only answers a 301
                    termek_ut, kep = (f'/hu/termek/{p["handle"]}' if p.get('handle') else None), p.get('thumbnail')
                except ValueError:
                    pass
            for n, v in h:
                if n == 'set-cookie':
                    sutik_ellenor(sor, 'hatter', v)
            st, _, body = keres('GET', b + '/store/products/prod_k21_nincs_ilyen', store_h)
            belso = [r.pattern for r in BELSO_JELEK if r.search(body)]
            sor('HIBA' if belso else 'OK', 'D3', 'hatter: nem letezo termek', f'HTTP {st}' + (f', belso jel: {belso}' if belso else ''))
        else:
            sor('NEM MERT', 'B1-B4', 'a hatter', 'nincs --backend')

        if a.kirakat:
            k = a.kirakat.rstrip('/')
            # WITHOUT A PUBLISHABLE KEY the product page and the image optimizer come from the home page's own links (acrobot 77632:
            # the key is not in the storefront's client bundles): the first /hu/termek/<handle> link and the first /_next/image src
            kep_ut = None
            if not termek_ut:
                st0, _, html = keres('GET', k + '/hu', kirakat_auth)
                if st0 == 200:
                    m = re.search(r'href="(/hu/termek/[^"?#]+)"', html)
                    termek_ut = m.group(1) if m else None
                    m = re.search(r'src(?:set)?="(/_next/image\?[^" ]+)', html)
                    kep_ut = m.group(1).replace('&amp;', '&') if m else None
            lapok = [('kezdolap', '/hu')]
            lapok.append(('termekoldal', termek_ut) if termek_ut else ('termekoldal', None))
            if kep:
                lapok.append(('kepvago', '/_next/image?' + urllib.parse.urlencode({'url': kep, 'w': 64, 'q': 75})))
            elif kep_ut:
                lapok.append(('kepvago', kep_ut))
            csp_modok = set()
            for nev, ut in lapok:
                if ut is None:
                    sor('NEM MERT', 'D1', f'kirakat {nev}', 'sem publikus kulcs, sem termek-link a kezdolapon')
                    continue
                st, h, body = keres('GET', k + ut, kirakat_auth)
                if st == 401 and not kirakat_auth:
                    sor('NEM MERT', 'D1', f'kirakat {nev}', 'HTTP 401: a kirakat-vedelem mogott all, kell a --kirakat-hozzaferes')
                    continue
                if 300 <= st < 400:
                    # a redirect is not the page: its headers say nothing about the page's (barracuda 77684)
                    sor('NEM MERT', 'D1', f'kirakat {nev}', f'HTTP {st} -> {(fejlec(h, "location") or ["?"])[0]}: atiranyitas, nem a lapot merte')
                    continue
                problemak = []
                for n in KIRAKAT_FEJLECEK:
                    db = sum(len(v.split(',')) if n == 'strict-transport-security' else 1 for v in fejlec(h, n))
                    if db != 1:
                        problemak.append(f'{n} {db}x')
                csp = fejlec(h, 'content-security-policy')
                csp_ro = fejlec(h, 'content-security-policy-report-only')
                keret = any('frame-ancestors' in v for v in csp) or bool(fejlec(h, 'x-frame-options'))
                if not keret:
                    problemak.append('keretezes-tiltas (frame-ancestors a kikenyszeritett CSP-ben vagy X-Frame-Options) nincs')
                sor('HIBA' if problemak else 'OK', 'D1', f'kirakat {nev} fejlecei', '; '.join(problemak) or f'HTTP {st}')
                if csp:
                    csp_modok.add('kikenyszerit')
                elif csp_ro:
                    csp_modok.add('jelento')
                for n, v in h:
                    if n == 'set-cookie':
                        sutik_ellenor(sor, f'kirakat {nev}', v)
                if nev == 'kezdolap':
                    dev = [j for j in DEV_JELEK if j in body]
                    sor('HIBA' if dev else 'OK', 'A1', 'kirakat eles build (a HTML-ben nincs fejlesztoi jel)', f'jel: {dev}' if dev else '')
            if csp_modok:
                mod = 'kikenyszerit' if csp_modok == {'kikenyszerit'} else 'jelento' if csp_modok == {'jelento'} else 'vegyes'
                if a.csp and mod != a.csp:
                    sor('HIBA', 'D2', 'CSP mod', f'{mod}, az elvart {a.csp}')
                else:
                    sor('OK', 'D2', 'CSP mod', mod + ('' if a.csp else ' (elvart mod nelkul csak kiiras)'))
            elif any(s[1] == 'D1' and s[0] != 'NEM MERT' for s in sorok):
                sor('HIBA', 'D2', 'CSP mod', 'se kikenyszeritett, se jelento CSP nincs')
            st, h, body = keres('GET', k + '/hu/termek/k21-nincs-ilyen-termek', kirakat_auth)
            if st == 401 and not kirakat_auth:
                sor('NEM MERT', 'D3', 'kirakat: nem letezo termek', 'HTTP 401: kirakat-vedelem')
            elif 300 <= st < 400:
                # the notFound page was not reached (barracuda 77684): a redirect is not a 404
                sor('NEM MERT', 'D3', 'kirakat: nem letezo termek', f'HTTP {st} -> {(fejlec(h, "location") or ["?"])[0]}: atiranyitas, a hibaoldalt nem latta')
            else:
                belso = [r.pattern for r in BELSO_JELEK if r.search(body)]
                sor('HIBA' if belso or st != 404 else 'OK', 'D3', 'kirakat: nem letezo termek', f'HTTP {st}' + ('' if st == 404 else ', az elvart 404') + (f', belso jel: {belso}' if belso else ''))
        else:
            sor('NEM MERT', 'A1,D1-D3', 'a kirakat', 'nincs --kirakat')
    except Elerhetetlen as e:
        print(f'NEM MERHETO K21: {e}')
        return 2

    for tetel, ok in (('A2-A7', 'titkok es env-ertekek: a kontenerben merhetok (printenv), kivulrol nem'),
                      ('A4 webhook', 'a Medusa a /hooks/payment-re alairas nelkul is 200-at ad, az alairast aszinkron ellenorzi: kivulrol nem dontheto el, ezert nem kuldom'),
                      ('D4', 'az X-Real-IP csak korlatozott (iro vagy kulso szolgaltatast hivo) vegpontokon hat; a naplo dont'),
                      ('E2', 'a REDIS_URL a kontenerben'), ('F1-F7', 'iras kellene (regisztracio, import)')):
        sor('NEM MERT', tetel, 'kivulrol nem merheto', ok)
    hiba = sum(1 for s in sorok if s[0] == 'HIBA')
    print(f'{"RIASZT" if hiba else "OK"} K21 KIVULROL: OK {sum(1 for s in sorok if s[0] == "OK")}, HIBA {hiba}, NEM MERT '
          f'{sum(1 for s in sorok if s[0] == "NEM MERT")}, INFO {sum(1 for s in sorok if s[0] == "INFO")} | kirakat {a.kirakat or "-"}, hatter {a.backend or "-"}')
    for allapot, tetel, mit, reszlet in sorok:
        print(f'  {allapot:<8} {tetel:<10} {mit}' + (f' | {reszlet}' if reszlet else ''))
    return 1 if hiba else 0


def sutik_ellenor(sor, hol, ertek):
    nev = ertek.split('=', 1)[0].strip()
    attr = [x.strip().lower() for x in ertek.split(';')[1:]]
    hianyzik = [n for n in ('secure',) if n not in attr]
    if not any(x.startswith('samesite=') for x in attr):
        hianyzik.append('samesite')
    sor('HIBA' if hianyzik else 'OK', 'C', f'suti {nev} ({hol})', f'hianyzik: {", ".join(hianyzik)}' if hianyzik else '')
    if 'httponly' not in attr:
        sor('INFO', 'C', f'suti {nev} ({hol}) HttpOnly nelkul', 'kliensoldali suti lehet szandekos; a listaval vesd ossze')


if __name__ == '__main__':
    sys.exit(main())
