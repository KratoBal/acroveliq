#!/usr/bin/env python3
"""ANSWERS: Rendben ment-e a webshop az atallas utani elso orakban? Egy sor: OK, vagy RIASZT az okokkal (atallasi terv T10, acrobot 77337).

CSAK OLVAS: egy bejelentkezes az OS-be (a flotta fiokjaval, mint a tobbi os-*-ellenor.py), es GET-ek. Semmit nem ir, a sutit nem menti.
Ugyanaz a merce, mint a nautilus kalibralt T10-merojeben (agents/nautilus/scripts/t10/elso-24-ora.mjs, barracuda 76914 es 76929 utan),
heartbeat-alakban: kilepesi kod es egy osszesito sor.

  python3 os-t10-elso-24-ora-ellenor.py                       # az ELES OS, az utolso 24 ora
  python3 os-t10-elso-24-ora-ellenor.py --orak 6              # az utolso 6 ora
  python3 os-t10-elso-24-ora-ellenor.py --minta adat.json     # a halozat helyett egy fajlbol (kalibralas)
  python3 os-t10-elso-24-ora-ellenor.py --reszletes           # a sor utan rendelesenkent egy sor (szam, mod, allapot, fizetes, szamla)

  A TESZTEN: OS_FLOTTA_BASE=https://api-staging.acropora.hu OS_FLOTTA_EMAIL=flotta-smoke-admin@acropora.hu
             OS_FLOTTA_JELSZO=/home/marveen/marveen/exchange/stage-smoke/admin-password python3 os-t10-elso-24-ora-ellenor.py

  A Medusa-oldali egyeztetes OPCIONALIS: MEDUSA_ADMIN_BASE (pl. https://commerce.acropora.hu) es MEDUSA_ADMIN_KULCS (egy fajl utja, benne
  a Medusa titkos admin kulcsa). Nelkule a sor kimondja, hogy nem mert. A kulcs a fajlban marad, a sorba sosem kerul.
  Ugyanezzel a kulccsal kerdezi a RENDELES NELKULI FIZETEST is (GET /admin/stripe-settlement/unmatched-payments, commerce #1214).

  A CSP-JELENTESEK szama a kirakattol jon (GET /api/csp-jelentes, commerce #1215): KIRAKAT_BASE es KIRAKAT_HOZZAFERES (a
  kirakat-vedelem `felhasznalo:jelszo` FAJLJA) mellett, ugyanazok a valtozok, mint a cutover-nap-ellenor.py-nal.

  A KET TITOK (Medusa-kulcs, kirakat-hozzaferes) csak https-en megy, es atiranyitast nem kovet: egy 3xx valasz NEM MERT.

KILEPES: 0 OK, 1 RIASZT, 2 nem olvashato (a bejelentkezes, a rendeleslista, a reszletek vagy a BEALLITOTT Medusa-egyeztetes nem
olvashato). A 2 nem riasztas: egy figyelo ne mondjon OK-t arra, amit nem tudott elolvasni.
AZ ELAKADT LEVELEK SZAMA a GET /health/webshop-mail-outbox `stuck` mezoje (acropora-os #3645), a flotta fiokjanak jogaval. Regebbi
OS-en (404) a teljes lista (GET /webshop-mail-outbox) a tartalek: az SETTINGS_MANAGE jogot ker, ami a flotta fiokjanak elesen nincs
(acrobot 77731: a ket SETTINGS_MANAGE vegpont 403). Ha nem olvashato, a sor kimondja (NEM MERT: elakadt levelek), a tobbi itelet ATTOL MEG LEFUT: egy
riasztas ezert nem vesz el egy 403 mogott. Riasztassal 1, anelkul 2 (nem 0: egy reszt nem mertunk).
--elakadt-nelkul (acrobot 77770, B dontes): az elakadt leveleket TUDATOSAN nem olvassa (a GET el sem megy), a sor kimondja
(KIHAGYVA: elakadt levelek), es a kilepes 0 vagy 1. Igy egy orankenti figyelo nem szokja meg a mindig szolo 2-t, es egy valodi
olvashatatlansag (belepes, rendeleslista) tovabbra is 2. Ha a flotta fiokja olvasasi jogot kap, a kapcsolot nem kell hasznalni.

RIASZT:
  1. A rendeles-visszaigazolo level failed, vagy 10 perc (LEVEL_TURES_PERC) utan sincs kint. ELESEN a "collected" (gyujtobe ment) is
     hiba: az eles bolt nem gyujthet, a vevo nem kapta meg. NEM kerdezi ket rendelesnel, amelynek nincs sajat visszaigazolasa: a vegyes
     kosar bolti felenel (a kosar egy visszaigazolasa a kiszallitott felen all) es egy masikbol szetbontott rendelesnel (a szetbontas
     sajat levelet kuld). A teszten merve 2026-12-22: #303, #296 bolti fel, #291 a #290-bol szetbontva.
  2. Egy allapot-level failed, ELESEN collected, vagy 10 percnel tovabb pending.
  3. Kartyas rendeles Kiszallitas vagy Lezart allapotban, de a kartya nincs terhelve (a payment.state nem CAPTURED).
  4. Kartyas rendeles, amelynek a fizetese elbukott vagy megszunt (FAILED, CANCELED), es a rendeles NINCS lezarva sikertelenkent vagy
     torolve (ott a fizetes megszunese varhato); vagy 30 percnel (KARTYA_TURES_PERC) tovabb var a vevo 3DS-lepesere (REQUIRES_ACTION),
     ami addig atmeneti allapot (barracuda, #535).
  5. Elakadt level a webshopban (a szama > 0): egy 422 ott vegleges, kezzel kell ujraprobalni.
  6. A rendeleslista csonka (truncated), vagy a lapozas (20 x 100) betelt: a legujabb rendelesek hianyozhatnak.
  7. (Ha a Medusa be van allitva) a Medusa tobb rendelest ad az ablakra, mint az OS listaja. Az OS listaja maga is a Medusabol olvas,
     tehat ez nem egy 'at nem ert' rendelest mer, hanem azt, hogy a ket olvasas elter (egy kozben jott rendeles, vagy a lista hianya;
     barracuda, #535).
  8. (Ha a Medusa be van allitva) RENDELES NELKULI FIZETES: a Stripe a vevo penzet terhelte vagy zarolja, de a kosarbol nem lett
     rendeles. A bolt a sajat fizetesi munkameneteibol szamolja, 30 perc turelemmel. Ha egy fizetest nem tudott megkerdezni, vagy a
     lista korlatba utkozott, a sor NEM MERT-kent mondja, nem nullakent.
     Az ablaka legalabb 72 ora, a --orak-tol fuggetlenul: a bolt a fizetesi lepes MEGNYITASATOL szamol, nem a fizetestol. Emiatt a
     30 perc turelem is a megnyitastol megy: egy epp most fizeto vevo egy futasra riasztast adhat, amig a rendelese letrejon, ezert
     egyetlen riasztasnal a kovetkezo futast is nezd meg. A Stripe-ban kezzel visszateritett fizetes az ablak vegeig itt marad.

FIGYELEM (a sorban, nem riaszt):
  - a kirakat ERVENYESITETT (nem csak jelento) CSP-szabalya letiltott valamit: a vevonel hianyozhat egy elem. Azert nem riaszt, mert a
    jelentest barki bekuldheti; a reszlet a kirakat naplojaban all;
  - fizetett (kartya CAPTURED vagy beerkezett utalas), de 6 ora (SZAMLA_TURES_ORA) utan sincs szamlaja;
  - kiszallitott vagy lezart, de nincs szamlaja; a statusz regota all; a kartya-zarolas lejar; a dijbekero hianyzik vagy lejart.

NEM FEDI, ES A SOR KIMONDJA, AMIG IGY VAN: a rendeles nelkuli fizetest es a CSP-jelenteseket, ha a hozzajuk kello valtozo nincs
beallitva, vagy a bolt meg nem ismeri a vegpontot (404, a kirakaton 405). Ez nem 2-es kilepes. Ha be van allitva es a vegpont mas
hibat ad, az NEM MERT, es a kilepes 2 (riasztassal 1).
A CSP-szamlalo a kirakat indulasa ota szamol (a sor kiirja, miota), es egy ujrainditas nullazza.

A sorban csak rendelesszam, darabszam, allapot es ido all; nev, cim, e-mail nem.
"""
import argparse
import base64
import datetime as dt
import http.cookiejar
import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('OS_FLOTTA_BASE') or 'https://api.acropora.hu'
PASSWORD_FILE = os.environ.get('OS_FLOTTA_JELSZO') or '/home/marveen/marveen/store/.os-flotta-jelszo'
EMAIL = os.environ.get('OS_FLOTTA_EMAIL') or 'flotta@acropora.hu'
MEDUSA_BASE = os.environ.get('MEDUSA_ADMIN_BASE') or ''
MEDUSA_KEY_FILE = os.environ.get('MEDUSA_ADMIN_KULCS') or ''

LEVEL_TURES_PERC = 10  # minutes an order's own mail may take before it is missing
SZAMLA_TURES_ORA = 6  # hours a paid order may stay without an invoice before it is named (a warning)
LISTA_LAPOK = 20  # pages of 100: the list's reading limit
SHIPPED = ('out_for_delivery', 'closed')
CARD_FAILED = ('FAILED', 'CANCELED')
CARD_WAITING = 'REQUIRES_ACTION'  # a 3DS step the customer has to finish: transient, so it alerts only after the grace
KARTYA_TURES_PERC = 30  # minutes a card payment may wait for the customer's 3DS step
CLOSED_UNPAID = ('closed_unsuccessfully', 'canceled')  # a lost or canceled order: its payment ending is expected, no alert
FIZETES_TURES_PERC = 30  # minutes a checkout may take between the held card and its order
FIZETES_ORAK_MAX = 168  # the shop's own limit for the window of the payments without an order
# the shop counts from the OPENING of the payment step: one opened two days ago and paid now is outside a 24 hour window, and would be
# read as none (barracuda 78809). So this question looks back at least this long, whatever the window of the orders is.
FIZETES_ORAK_MIN = 72
FIZETES_A_SORBAN = 5  # so many payments are written out one by one, the rest is a number
CSP_DIRECTIVES = frozenset((
    'default-src script-src script-src-elem script-src-attr style-src style-src-elem style-src-attr img-src font-src connect-src '
    'media-src object-src frame-src child-src worker-src manifest-src form-action frame-ancestors base-uri').split())
KIRAKAT_BASE = os.environ.get('KIRAKAT_BASE') or ''
KIRAKAT_ACCESS_FILE = os.environ.get('KIRAKAT_HOZZAFERES') or ''


class Unreadable(Exception):
    """Something the check needs could not be read: exit 2."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A request that carries a secret follows no redirect: urllib would take the Authorization header to the new address, whatever it
    is (measured by barracuda, #552). A 3xx becomes an HTTP error, so the answer counts as unreadable."""

    def redirect_request(self, *args, **kwargs):
        return None


def _time(text):
    if not isinstance(text, str):
        return None
    try:
        parsed = dt.datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def _is_card(method):
    text = (method or '').lower()
    return 'stripe' in text or 'kártya' in text or 'kartya' in text


def _get(opener, url, headers=None):
    try:
        with opener.open(urllib.request.Request(url, headers={'Accept': 'application/json', **(headers or {})}), timeout=60) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as error:
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: HTTP {error.code}', error.code) from None
    except (urllib.error.URLError, TimeoutError, ValueError) as error:
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: {type(error).__name__}') from None


def read_live(since, hours, with_outbox=True):
    """The orders of the window from the OS, their details, the stuck mails; and the Medusa order ids when the Medusa side is set."""
    try:
        password = open(PASSWORD_FILE, encoding='utf-8').read().strip()
    except OSError as error:
        raise Unreadable(f'a jelszofajl nem olvashato ({type(error).__name__})') from None
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    login = urllib.request.Request(BASE + '/auth/login/password',
                                   data=json.dumps({'email': EMAIL, 'password': password}).encode(),
                                   headers={'Content-Type': 'application/json'}, method='POST')
    try:
        opener.open(login, timeout=30).read()
    except urllib.error.HTTPError as error:
        raise Unreadable(f'OS belepes: HTTP {error.code}') from None
    except (urllib.error.URLError, TimeoutError) as error:
        raise Unreadable(f'OS belepes: {type(error).__name__}') from None

    items, truncated, page_limit_hit = [], False, False
    for page in range(1, LISTA_LAPOK + 1):
        # view=all: the list's default is the OPEN orders only, a closed or canceled order of the window would be missing
        body = _get(opener, f'{BASE}/webshop-orders?view=all&pageSize=100&page={page}')
        page_items = body.get('items') or []
        truncated = truncated or bool(body.get('truncated'))
        fresh = [o for o in page_items if (_time(o.get('createdAt')) or since) >= since]
        items.extend(fresh)
        # newest first: a page with an order older than the window is the last one needed
        if len(fresh) < len(page_items) or len(page_items) < 100:
            break
        if page == LISTA_LAPOK:
            page_limit_hit = True
    details = {item['id']: _get(opener, f'{BASE}/webshop-orders/{urllib.parse.quote(item["id"])}') for item in items}
    # --elakadt-nelkul: knowingly not read (no request at all), named in the line
    outbox = read_outbox(opener) if with_outbox else {'skipped': True}
    return {'items': items, 'details': details, 'outbox': outbox, 'truncated': truncated, 'pageLimitHit': page_limit_hit,
            'hours': hours, 'medusaIds': read_medusa(since) if MEDUSA_BASE else None,
            'unmatched': read_unmatched(hours) if MEDUSA_BASE else None,
            'csp': read_csp() if KIRAKAT_BASE and KIRAKAT_ACCESS_FILE else None}


def _minute(text):
    """A time from an answer, as this script writes it: what is not a time never reaches the line."""
    at = _time(text)
    return at.astimezone(dt.timezone.utc).strftime('%Y-%m-%dT%H:%MZ') if at else 'ismeretlen idopont'


def _directives(names):
    """The blocked directives for the line, from the closed list only. Anybody can send a CSP report and an agent reads the line, so a
    name that is not a real directive is never printed: it is counted as egyeb (barracuda, #552)."""
    known = sorted(k for k in names if k in CSP_DIRECTIVES)
    other = sum(_count(n) or 0 for k, n in names.items() if k not in CSP_DIRECTIVES)
    return ', '.join(known + ([f'egyeb nev alatt {other}'] if other else [])) or '?'


def _money(payment):
    amount, currency = payment.get('amount'), str(payment.get('currency') or '').upper()
    if isinstance(amount, bool) or not isinstance(amount, (int, float)):
        return 'ismeretlen osszeg'
    return f'{amount} {currency if re.fullmatch("[A-Z]{3}", currency) else "?"}'


def _count(value):
    """A count as the answer gives it, or None: a missing or odd value must never be read as zero."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def read_outbox(opener):
    """How many webshop mails are stuck: the count-only health route, and on an older OS (404) the list, which needs another permission."""
    try:
        path, field = '/health/webshop-mail-outbox', 'stuck'
        try:
            body = _get(opener, BASE + path)
        except Unreadable as error:
            if error.status != 404:
                raise
            path, field = '/webshop-mail-outbox', 'count'
            body = _get(opener, BASE + path)
    except Unreadable as error:
        # the rest of the verdict must not be lost behind it
        return {'unreadable': str(error)}
    n = _count(body.get(field) if isinstance(body, dict) else None)
    return {'unreadable': f'{path}: nincs {field} a valaszban'} if n is None else {'count': n}


def _get_with_secret(base, path, auth):
    """A GET with a secret in its header: https only (plain http only to this machine, for the tests' stand-in), and no redirect."""
    where = urllib.parse.urlparse(base)
    if where.scheme != 'https' and where.hostname not in ('127.0.0.1', 'localhost'):
        raise Unreadable(f'{urllib.parse.urlparse(path).path}: a cim nem https, a titkot nyilt csatornan nem kuldom')
    return _get(urllib.request.build_opener(NoRedirect), base + path, auth)


def _medusa_auth():
    """The secret key goes as the Basic user, never printed."""
    try:
        key = open(MEDUSA_KEY_FILE, encoding='utf-8').read().strip()
    except OSError as error:
        raise Unreadable(f'a Medusa-kulcs fajlja nem olvashato ({type(error).__name__})') from None
    return {'Authorization': 'Basic ' + base64.b64encode(f'{key}:'.encode()).decode()}


def payment_window(hours):
    return min(FIZETES_ORAK_MAX, max(FIZETES_ORAK_MIN, math.ceil(hours)))


def read_unmatched(hours):
    """Card money with no order behind it, as the shop counts it (commerce #1214). An older shop (404) does not know it."""
    query = urllib.parse.urlencode({'hours': payment_window(hours), 'grace_minutes': FIZETES_TURES_PERC})
    path = '/admin/stripe-settlement/unmatched-payments'
    try:
        body = _get_with_secret(MEDUSA_BASE, f'{path}?{query}', _medusa_auth())
    except Unreadable as error:
        return {'old': True} if error.status == 404 else {'unreadable': str(error)}
    found, unread = body.get('unmatched') if isinstance(body, dict) else None, _count(body.get('unread')) if isinstance(body, dict) else None
    if not isinstance(found, list) or not all(isinstance(p, dict) for p in found) or unread is None or not isinstance(body.get('truncated'), bool):
        return {'unreadable': f'{path}: a valasz alakja ismeretlen'}
    return {'found': [{'status': p.get('status'), 'at': p.get('session_created_at'), 'amount': p.get('amount'), 'currency': p.get('currency')} for p in found],
            'unread': unread, 'truncated': body['truncated']}


def read_csp():
    """How many CSP reports the storefront received since it started (commerce #1215). An older storefront only accepts them (405)."""
    try:
        cred = open(KIRAKAT_ACCESS_FILE, encoding='utf-8').read().strip()
    except OSError as error:
        return {'unreadable': f'a kirakat hozzaferes-fajlja nem olvashato ({type(error).__name__})'}
    auth = {'Authorization': 'Basic ' + base64.b64encode(cred.encode('utf-8')).decode('ascii')}
    try:
        body = _get_with_secret(KIRAKAT_BASE, '/api/csp-jelentes', auth)
    except Unreadable as error:
        return {'old': True} if error.status in (404, 405) else {'unreadable': str(error)}
    side = {k: body.get(k) if isinstance(body, dict) and isinstance(body.get(k), dict) else {} for k in ('enforced', 'report_only')}
    enforced, report_only = _count(side['enforced'].get('total')), _count(side['report_only'].get('total'))
    if enforced is None or report_only is None:
        return {'unreadable': '/api/csp-jelentes: a valasz alakja ismeretlen'}
    names = side['enforced'].get('by_directive')
    return {'enforced': enforced, 'reportOnly': report_only, 'since': body.get('since'), 'enforcedBy': names if isinstance(names, dict) else {}}


def read_medusa(since):
    """The ids of the Medusa orders created in the window (the shop's own count)."""
    auth = _medusa_auth()
    ids, offset = [], 0
    while True:
        query = urllib.parse.urlencode({'created_at[$gte]': since.isoformat(), 'fields': 'id', 'limit': 100, 'offset': offset})
        body = _get_with_secret(MEDUSA_BASE, f'/admin/orders?{query}', auth)
        orders = body.get('orders') or []
        ids.extend(o.get('id') for o in orders if o.get('id'))
        offset += len(orders)
        if not orders or offset >= int(body.get('count') or 0):
            return ids


def itelet(data, now, live):
    """The verdict: (alerts, warnings, counts). Pure: the same data gives the same answer (the calibration runs it on sample files)."""
    alerts, warnings = [], []
    delivered = ('sent',) if live else ('sent', 'collected')
    if data.get('truncated'):
        alerts.append('az OS rendeleslistaja CSONKA: a legujabb rendelesek hianyozhatnak')
    if data.get('pageLimitHit'):
        alerts.append(f'a lapozasi hatar ({LISTA_LAPOK} x 100) betelt: lehet meg rendeles az ablakban')
    counts = {'orders': 0, 'captured': 0, 'authorized': 0, 'paid': 0, 'invoiced': 0, 'mailProblems': 0}
    details = data.get('details') or {}
    for item in data.get('items') or []:
        counts['orders'] += 1
        d = details.get(item.get('id')) or {}
        history = d.get('history') or []
        tag = f'#{item.get("displayId")}'
        created_at = _time(item.get('createdAt'))
        age_min = (now - created_at).total_seconds() / 60 if created_at else 0
        first = (history[0] if history else {}) or {}
        mail = first.get('mail') or None
        # no confirmation of its own (commerce prepare.ts `pickup_half`, the split's own mail): the pickup half of a mixed cart (its
        # related order is the parent) and an order split off another (measured on the test 2026-12-22: #303, #296, #291)
        related = item.get('relatedOrder') or d.get('relatedOrder') or {}
        own_confirmation = related.get('role') != 'parent' and not (d.get('split') or {}).get('from')
        if own_confirmation and (not mail or mail.get('status') not in delivered):
            if mail and mail.get('status') == 'failed':
                alerts.append(f'{tag}: a rendeles-visszaigazolo level NEM ment ki (failed)')
                counts['mailProblems'] += 1
            elif live and mail and mail.get('status') == 'collected':
                alerts.append(f'{tag}: a rendeles-visszaigazolo level GYUJTOBE ment az eles bolton')
                counts['mailProblems'] += 1
            elif age_min > LEVEL_TURES_PERC:
                alerts.append(f'{tag}: a rendeles-visszaigazolo level {mail.get("status") if mail else "nincs"} {round(age_min)} perc utan')
                counts['mailProblems'] += 1
        for entry in history[1:]:
            m = (entry or {}).get('mail') or {}
            text = (entry or {}).get('text') or ''
            if m.get('status') == 'failed':
                alerts.append(f'{tag}: a "{text}" level NEM ment ki (failed)')
                counts['mailProblems'] += 1
            elif live and m.get('status') == 'collected':
                alerts.append(f'{tag}: a "{text}" level GYUJTOBE ment az eles bolton')
                counts['mailProblems'] += 1
            elif m.get('status') == 'pending' and _time(m.get('at')) and (now - _time(m.get('at'))).total_seconds() / 60 > LEVEL_TURES_PERC:
                alerts.append(f'{tag}: a "{text}" level {round((now - _time(m.get("at"))).total_seconds() / 60)} perce kuldes alatt')
                counts['mailProblems'] += 1
        payment = item.get('payment') or {}
        state = payment.get('state')
        status = (item.get('status') or {}).get('code')
        card = _is_card(payment.get('method'))
        if card and state == 'CAPTURED':
            counts['captured'] += 1
        if card and state == 'AUTHORIZED':
            counts['authorized'] += 1
        if card and state in CARD_FAILED and status not in CLOSED_UNPAID:
            alerts.append(f'{tag}: a kartyas fizetes {state}')
        if card and state == CARD_WAITING and status not in CLOSED_UNPAID and age_min > KARTYA_TURES_PERC:
            alerts.append(f'{tag}: a kartyas fizetes {round(age_min)} perce var a vevo 3DS-lepesere')
        if status in SHIPPED and card and state != 'CAPTURED':
            alerts.append(f'{tag}: kartyas rendeles {status} allapotban, de a kartya NINCS terhelve ({state or "-"})')
        paid_at = None
        if card and state == 'CAPTURED':
            paid_at = created_at
        receipt = d.get('transferReceipt') or None
        if isinstance(receipt, dict):
            paid_at = _time(receipt.get('receivedOn') or receipt.get('at')) or created_at
        if paid_at is not None:
            counts['paid'] += 1
        if item.get('invoiceNumber'):
            counts['invoiced'] += 1
        elif paid_at is not None and (now - paid_at).total_seconds() / 3600 > SZAMLA_TURES_ORA:
            warnings.append(f'{tag}: fizetve, de {SZAMLA_TURES_ORA} ora utan sincs szamlaja')
        if status in SHIPPED and not item.get('invoiceNumber'):
            warnings.append(f'{tag}: {status}, de nincs szamla')
        if (item.get('status') or {}).get('stale'):
            warnings.append(f'{tag}: a statusza regota all')
        if payment.get('holdWarning'):
            warnings.append(f'{tag}: a kartya-zarolas lejar')
        if item.get('proformaMissing'):
            warnings.append(f'{tag}: a dijbekero hianyzik')
        if item.get('proformaExpired'):
            warnings.append(f'{tag}: a dijbekero lejart')
    outbox = data.get('outbox') or {}
    counts['notMeasured'] = []
    counts['skipped'] = ['elakadt levelek (--elakadt-nelkul)'] if outbox.get('skipped') else []
    if outbox.get('unreadable'):
        counts['notMeasured'].append(f'elakadt levelek ({outbox["unreadable"]})')
    stuck = int(outbox.get('count') or 0)
    counts['stuck'] = '?' if outbox.get('unreadable') else '-' if outbox.get('skipped') else stuck
    if stuck > 0:
        alerts.append(f'elakadt level az OS-ben: {stuck} (Elakadt levelek, kezzel ujraprobalni)')
    counts['notCovered'] = []
    unmatched = data.get('unmatched')
    if not unmatched or unmatched.get('old'):
        counts['notCovered'].append(f'rendeles nelkuli fizetes ({"a bolt meg nem mondja" if unmatched else "nincs Medusa-kulcs"})')
    elif unmatched.get('unreadable'):
        counts['notMeasured'].append(f'rendeles nelkuli fizetes ({unmatched["unreadable"]})')
    else:
        found = unmatched['found']
        counts['unmatched'] = f'{len(found)} (az utolso {payment_window(data.get("hours") or 0)} oraban megnyitott fizetesekbol)'
        for p in found[:FIZETES_A_SORBAN]:
            alerts.append(f'rendeles nelkuli fizetes: {_money(p)} '
                          f'{"terhelve" if p.get("status") == "succeeded" else "zarolva"}, a kosar fizetesenek kezdete {_minute(p.get("at"))} (a Stripe-ban keresni)')
        if len(found) > FIZETES_A_SORBAN:
            alerts.append(f'es meg {len(found) - FIZETES_A_SORBAN} rendeles nelkuli fizetes')
        if found:
            # the two harmless reasons, next to the alert: whoever reads the line has to know them (barracuda 78809, acrobot 78812)
            warnings.append('a rendeles nelkuli fizetes lehet egy epp most fizeto vevo is, egyetlen riasztasnal a kovetkezo futast is nezd meg; '
                            'a Stripe-ban kezzel visszateritett fizetes az ablak vegeig riaszt')
        if unmatched['unread'] or unmatched['truncated']:
            why = ([f'{unmatched["unread"]} fizetesre nem jott valasz'] if unmatched['unread'] else []) + (['a lista korlatba utkozott'] if unmatched['truncated'] else [])
            counts['notMeasured'].append(f'rendeles nelkuli fizetes egy resze ({", ".join(why)})')
    csp = data.get('csp')
    if not csp or csp.get('old'):
        counts['notCovered'].append(f'CSP-jelentesek ({"a kirakat meg nem mondja" if csp else "nincs kirakat-cim vagy hozzaferes"})')
    elif csp.get('unreadable'):
        counts['notMeasured'].append(f'CSP-jelentesek ({csp["unreadable"]})')
    else:
        counts['csp'] = f'CSP-jelentes {csp["enforced"]} letiltott, {csp["reportOnly"]} csak jelentett ({_minute(csp.get("since"))} ota)'
        if csp['enforced']:
            warnings.append(f'a kirakat CSP-szabalya letiltott valamit ({_directives(csp.get("enforcedBy") or {})}): a reszlet a kirakat naplojaban')
    medusa_ids = data.get('medusaIds')
    if medusa_ids is not None:
        os_ids = {item.get('id') for item in data.get('items') or []}
        missing = [mid for mid in medusa_ids if mid not in os_ids]
        counts['medusa'] = len(medusa_ids)
        if missing:
            alerts.append(f'a Medusa {len(missing)} rendelessel tobbet ad az ablakra, mint az OS listaja')
    return alerts, warnings, counts


def line(alerts, warnings, counts, hours, live):
    where = 'ELES' if live else 'TESZT'
    medusa = f'Medusa {counts["medusa"]}' if 'medusa' in counts else 'Medusa-egyeztetes nem mert'
    facts = (f'{counts["orders"]} rendeles ({medusa}); kartya terhelt {counts["captured"]}, zarolt {counts["authorized"]}; '
             f'fizetett {counts["paid"]}, szamlazott {counts["invoiced"]}; levelgond {counts["mailProblems"]}; elakadt {counts["stuck"]}')
    if 'unmatched' in counts:
        facts += f'; rendeles nelkuli fizetes {counts["unmatched"]}'
    if 'csp' in counts:
        facts += f'; {counts["csp"]}'
    head = f'RIASZT T10 {where} {hours} ora: ' + '; '.join(alerts) + ' | ' if alerts else f'OK T10 {where} {hours} ora: '
    tail = f' | FIGYELEM: {"; ".join(warnings)}' if warnings else ''
    unmeasured = f' | NEM MERT: {"; ".join(counts["notMeasured"])}' if counts.get('notMeasured') else ''
    skipped = f' | KIHAGYVA: {"; ".join(counts["skipped"])}' if counts.get('skipped') else ''
    if not alerts and unmeasured:
        head = f'NEM MERHETO T10 {where} {hours} ora (reszben): '
    not_covered = f' | NEM FEDI: {"; ".join(counts["notCovered"])}' if counts.get('notCovered') else ''
    return f'{head}{facts}{tail}{unmeasured}{skipped}{not_covered}'


def rows(data):
    out = []
    for item in data.get('items') or []:
        payment = item.get('payment') or {}
        out.append(f'  #{item.get("displayId")} {payment.get("method") or "-"} {(item.get("status") or {}).get("code") or "-"} '
                   f'fizetes {payment.get("state") or "-"} szamla {"van" if item.get("invoiceNumber") else "nincs"}')
    return out


def main(argv=None):
    parser = argparse.ArgumentParser(description='T10: az elso orak egy sorban (csak olvas)')
    parser.add_argument('--orak', type=float, default=24.0)
    parser.add_argument('--minta')
    parser.add_argument('--most', help='a "most" ISO idoponttal (csak a mintahoz)')
    parser.add_argument('--eles', action='store_true', help='eles szabalyok (a collected level hiba); alapbol a cim donti el')
    parser.add_argument('--reszletes', action='store_true')
    parser.add_argument('--elakadt-nelkul', action='store_true',
                        help='az elakadt leveleket tudatosan nem olvassa (a flotta fiokjanak nincs hozza joga); a sor kimondja')
    args = parser.parse_args(argv)
    now = _time(args.most) if args.most else dt.datetime.now(dt.timezone.utc)
    since = now - dt.timedelta(hours=args.orak)
    live = args.eles or ('staging' not in BASE and not args.minta)
    hours = f'{args.orak:g}'
    try:
        if args.minta:
            data = json.load(open(args.minta, encoding='utf-8'))
            data['items'] = [o for o in data.get('items') or [] if (_time(o.get('createdAt')) or since) >= since]
            data['hours'] = args.orak
            if args.elakadt_nelkul:
                data['outbox'] = {'skipped': True}
        else:
            data = read_live(since, args.orak, with_outbox=not args.elakadt_nelkul)
    except Unreadable as error:
        print(f'NEM MERHETO T10 {hours} ora: {error}')
        return 2
    except (OSError, ValueError) as error:
        print(f'NEM MERHETO T10 {hours} ora: {type(error).__name__}')
        return 2
    alerts, warnings, counts = itelet(data, now, live)
    print(line(alerts, warnings, counts, hours, live))
    if args.reszletes:
        print('\n'.join(rows(data)))
    return 1 if alerts else 2 if counts.get('notMeasured') else 0


if __name__ == '__main__':
    sys.exit(main())
