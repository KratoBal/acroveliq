#!/usr/bin/env python3
"""ANSWERS: Melyik termek katalogus-gazdaja valt (vagy valtana) UNAS-rol ACROPORA-ra egy azonosito-listan, es mi lett az eredmeny
termekenkent? (Az atallasi terv T7a sora, acrobot 77455 es 77457.)

A VALTAS EGYIRANYU, VISSZAUT NINCS: az OS-ben csak a POST /products/<id>/catalog-authority/acropora letezik, ACROPORA -> UNAS vegpont
nem (product.controller.ts). Ezert az alapertelmezes a SZARAZ FUTAS: csak olvas (GET /products/<id>), es megmondja, mi tortenne. Ir-
ni csak a --apply ir, termekenkent egy POST-tal, utana visszaolvas.

  python3 katalogus-gazda-atvetel.py ids.txt                    # szaraz futas az ELES OS-en: elotte-allapot es a vart eredmeny
  python3 katalogus-gazda-atvetel.py ids.txt --apply --eles     # az atvetel ELESEN: soronkent elotte, POST, utana
  python3 katalogus-gazda-atvetel.py ids.txt --teszt [--apply]  # a teszt OS, a flotta smoke-fiokjaval

  AZ IRAS KET KAPCSOLO (barracuda, #539): a --apply mellett a celt is ki kell mondani, --eles vagy --teszt. Nelkule a szkript 2-vel
  kilep, es egyetlen POST-ot sem kuld: aki a teszten akart atvenni, es a --teszt-et elfelejti, ne az eles termekeket irja at.
  ELESEN ADMIN-FIOK KELL: a flotta@ fioknak nincs products.catalog-authority.transfer joga, tehat az OS_FLOTTA_EMAIL es az
  OS_FLOTTA_JELSZO egy admin-fiokra mutasson.

  ids.txt: soronkent egy OS termek-azonosito; az ures es a #-sal kezdodo sor nem szamit, egy azonosito egyszer.
  KORNYEZET (felulirja az alapot): OS_FLOTTA_BASE, OS_FLOTTA_EMAIL, OS_FLOTTA_JELSZO (a jelszo FAJLJA).
  JOG: products.catalog-authority.transfer, ami csak az admine. Ha az elso POST 403, a szkript MEGALL (a tobbi is az lenne), es
  kimondja, hany termek maradt ki; a sorban a szerver sajat uzenete all (jog vagy CSRF), nem egy feltetelezett ok.
  BELEPES: a mobil jelszavas belepes Bearer tokenje, nem a sutis munkamenet: a sutis irast az OS CSRF-ore 403-mal utasitja el.

AMIT EGY ATVETEL TESZ (az OS kodjabol): feltetelesen valt (csak UNAS-rol), tehat ismetelheto; a sajat arat az UNAS-tukorbol tolti, de
csak ahol a variansnak nincs sajat ara; attol fogva az UNAS-szinkron a termek mezoit nem irja. Ha a gazda null: 409
PRODUCT_CATALOG_AUTHORITY_UNRESOLVED, ezt a szkript kulon szamolja.

KIMENET: egy osszesito sor, utana termekenkent egy: azonosito | elso cikkszam | elotte | utana | eredmeny. Nev nincs benne.
  eredmeny: ATVENNE / ATVEVE (UNAS -> ACROPORA), MAR ACROPORA, UNRESOLVED (a gazda null, 409), NINCS (404), HIBA (mas HTTP-kod).
KILEPES: 0 ha minden termek ATVEVE, ATVENNE vagy MAR ACROPORA; 1 ha van UNRESOLVED, NINCS vagy HIBA (vagy a 403 megallitott);
2 ha a lista, a jelszo vagy a belepes nem olvashato.
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

ELES = {'os': 'https://api.acropora.hu', 'email': 'flotta@acropora.hu', 'jelszo': '/home/marveen/marveen/store/.os-flotta-jelszo'}
TESZT = {'os': 'https://api-staging.acropora.hu', 'email': 'flotta-smoke-admin@acropora.hu',
         'jelszo': '/home/marveen/marveen/exchange/stage-smoke/admin-password'}
UNRESOLVED = 'PRODUCT_CATALOG_AUTHORITY_UNRESOLVED'


class Unreadable(Exception):
    pass


def call(token, method, url):
    """(status, json body or None). An HTTP error is an answer here, not an exception: its code is the result."""
    req = urllib.request.Request(url, method=method, headers={'Accept': 'application/json', 'Authorization': f'Bearer {token}'},
                                 data=b'' if method == 'POST' else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read().decode('utf-8')
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as error:
        try:
            body = json.loads(error.read().decode('utf-8'))
        except ValueError:
            body = None
        return error.code, body
    except (urllib.error.URLError, TimeoutError) as error:
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: {type(error).__name__}') from None


def login(cfg):
    """A Bearer token from the mobile password login. NOT the cookie session: the OS refuses every cookie-session write with 403
    "CSRF-ellenorzes sikertelen" (measured on the test OS, 2026-12-21 21:41Z: the first POST stopped the run), while a GET passes."""
    try:
        password = open(cfg['jelszo'], encoding='utf-8').read().strip()
    except OSError as error:
        raise Unreadable(f'a jelszofajl nem olvashato ({type(error).__name__})') from None
    req = urllib.request.Request(cfg['os'] + '/auth/mobile/login/password',
                                 data=json.dumps({'email': cfg['email'], 'password': password}).encode(),
                                 headers={'Content-Type': 'application/json'}, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            token = json.loads(r.read().decode('utf-8')).get('token')
    except urllib.error.HTTPError as error:
        raise Unreadable(f'OS belepes: HTTP {error.code}') from None
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise Unreadable(f'OS belepes: {type(error).__name__}') from None
    if not isinstance(token, str) or not token:
        raise Unreadable('OS belepes: nincs token a valaszban')
    return token


def authority(body):
    a = (body or {}).get('catalogAuthority') if isinstance(body, dict) else None
    return a if a in ('UNAS', 'ACROPORA') else 'null'


def first_sku(body):
    variants = (body or {}).get('variants') if isinstance(body, dict) else None
    skus = sorted(v.get('sku') for v in variants or [] if isinstance(v, dict) and isinstance(v.get('sku'), str))
    return skus[0] if skus else '-'


def server_message(body):
    """The server's own message (a 403 can be a missing right or a refused CSRF check: the message says which), cut short."""
    msg = body.get('message') if isinstance(body, dict) else None
    return (msg if isinstance(msg, str) else json.dumps(msg or ''))[:120]


def is_unresolved(body):
    return isinstance(body, dict) and UNRESOLVED in json.dumps(body)


def run(cfg, ids, apply):
    token = login(cfg)
    rows, stopped = [], None
    for i, pid in enumerate(ids):
        path = f'{cfg["os"]}/products/{urllib.parse.quote(pid, safe="")}'
        status, body = call(token, 'GET', path)
        if status == 404:
            rows.append((pid, '-', '-', '-', 'NINCS'))
            continue
        if status != 200:
            rows.append((pid, '-', '-', '-', f'HIBA (GET HTTP {status})'))
            continue
        before, sku = authority(body), first_sku(body)
        if not apply:
            result = {'UNAS': 'ATVENNE', 'ACROPORA': 'MAR ACROPORA', 'null': 'UNRESOLVED'}[before]
            rows.append((pid, sku, before, '-', result))
            continue
        if before == 'ACROPORA':
            rows.append((pid, sku, before, before, 'MAR ACROPORA'))
            continue
        status, body = call(token, 'POST', path + '/catalog-authority/acropora')
        if status == 403:
            stopped = len(ids) - i - 1
            rows.append((pid, sku, before, before, f'HIBA (POST HTTP 403: {server_message(body)})'))
            break
        if status == 409 and is_unresolved(body):
            rows.append((pid, sku, before, before, 'UNRESOLVED'))
            continue
        if status not in (200, 201):
            rows.append((pid, sku, before, '?', f'HIBA (POST HTTP {status})'))
            continue
        status, body = call(token, 'GET', path)
        after = authority(body) if status == 200 else '?'
        rows.append((pid, sku, before, after, 'ATVEVE' if after == 'ACROPORA' else f'HIBA (utana {after})'))
    return rows, stopped


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('lista')
    ap.add_argument('--apply', action='store_true')
    cel = ap.add_mutually_exclusive_group()
    cel.add_argument('--teszt', action='store_true')
    cel.add_argument('--eles', action='store_true')
    a = ap.parse_args()
    cim = ('TESZT' if a.teszt else 'ELES') + (' APPLY' if a.apply else ' SZARAZ')
    if a.apply and not (a.eles or a.teszt):
        print(f'NEM MERHETO KATALOGUS-GAZDA {cim}: a --apply mellett a cel is kell (--eles vagy --teszt); nem irt semmit')
        return 2
    alap = TESZT if a.teszt else ELES
    cfg = {'os': os.environ.get('OS_FLOTTA_BASE') or alap['os'], 'email': os.environ.get('OS_FLOTTA_EMAIL') or alap['email'],
           'jelszo': os.environ.get('OS_FLOTTA_JELSZO') or alap['jelszo']}
    try:
        with open(a.lista, encoding='utf-8') as f:
            ids = list(dict.fromkeys(line.strip() for line in f if line.strip() and not line.strip().startswith('#')))
    except OSError as error:
        print(f'NEM MERHETO KATALOGUS-GAZDA {cim}: a lista nem olvashato ({type(error).__name__})')
        return 2
    if not ids:
        print(f'NEM MERHETO KATALOGUS-GAZDA {cim}: a lista ures')
        return 2
    try:
        rows, stopped = run(cfg, ids, a.apply)
    except Unreadable as error:
        print(f'NEM MERHETO KATALOGUS-GAZDA {cim}: {error}')
        return 2

    def count(prefix):
        return sum(1 for r in rows if r[4].startswith(prefix))
    valtas = count('ATVEVE') if a.apply else count('ATVENNE')
    rossz = count('UNRESOLVED') + count('NINCS') + count('HIBA')
    print(f'{"RIASZT" if rossz or stopped else "OK"} KATALOGUS-GAZDA {cim}: {len(ids)} azonosito; '
          f'{"atveve" if a.apply else "atvenne"} {valtas}, mar ACROPORA {count("MAR ACROPORA")}, UNRESOLVED {count("UNRESOLVED")}, '
          f'nincs {count("NINCS")}, hiba {count("HIBA")}'
          + (f' | MEGALLT a 403-nal: {stopped} azonosito nem futott' if stopped else '')
          + ('' if a.apply else ' | szaraz futas: semmit nem irt'))
    for pid, sku, before, after, result in rows:
        print(f'  {pid} | {sku} | {before} | {after} | {result}')
    return 1 if rossz or stopped else 0


if __name__ == '__main__':
    sys.exit(main())
