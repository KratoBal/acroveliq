"""The read-only questions about the shop that more than one check asks: os-t10-elso-24-ora-ellenor.py (the orders) and
arva-zarolas-or.py (every hour). They go to the OS, as the fleet's account; the OS asks the shop with its own connection. The fleet
holds no admin key of the shop (acrobot 86741). GET only, after one login; the password goes only into the login's body.

CARD MONEY WITHOUT AN ORDER (GET /health/webshop-unmatched-payments): the shop answers from its own payment sessions. It counts from the
OPENING of the card step, not from the payment, and it says itself what it could not measure (`unread`, `truncated`). What it does not
see is written in the shop's own unmatched.ts. An OS that could not get a whole answer says 503, never an empty list.
"""
import datetime as dt
import http.client
import http.cookiejar
import json
import math
import re
import urllib.error
import urllib.parse
import urllib.request

FIZETES_TURES_PERC = 30  # minutes a checkout may take between the held card and its order
FIZETES_ORAK_MAX = 168  # the shop's own limit for the window of the payments without an order
# the shop counts from the OPENING of the payment step: one opened two days ago and paid now is outside a 24 hour window, and would be
# read as none (barracuda 78809). So this question looks back at least this long, whatever the window of the orders is.
FIZETES_ORAK_MIN = 72
UNMATCHED_PATH = '/health/webshop-unmatched-payments'
ORDER_IDS_PATH = '/health/webshop-order-ids'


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


def parse_time(text):
    if not isinstance(text, str):
        return None
    try:
        parsed = dt.datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def money(payment):
    amount, currency = payment.get('amount'), str(payment.get('currency') or '').upper()
    if isinstance(amount, bool) or not isinstance(amount, (int, float)):
        return 'ismeretlen osszeg'
    return f'{amount} {currency if re.fullmatch("[A-Z]{3}", currency) else "?"}'


def count_of(value):
    """A count as the answer gives it, or None: a missing or odd value must never be read as zero."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def get_json(opener, url, headers=None):
    try:
        with opener.open(urllib.request.Request(url, headers={'Accept': 'application/json', **(headers or {})}), timeout=60) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as error:
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: HTTP {error.code}', error.code) from None
    except (OSError, http.client.HTTPException, ValueError) as error:
        # urllib wraps only the sending: a connection cut before or during the answer comes out bare (barracuda, #574)
        raise Unreadable(f'{urllib.parse.urlparse(url).path}: {type(error).__name__}') from None


def get_with_secret(base, path, auth):
    """A GET with a secret in its header: https only (plain http only to this machine, for the tests' stand-in), and no redirect."""
    where = urllib.parse.urlparse(base)
    if where.scheme != 'https' and where.hostname not in ('127.0.0.1', 'localhost'):
        raise Unreadable(f'{urllib.parse.urlparse(path).path}: a cim nem https, a titkot nyilt csatornan nem kuldom')
    return get_json(urllib.request.build_opener(NoRedirect), base + path, auth)


def os_session(base, email, password_file):
    """An opener logged in to the OS as the fleet's account; its cookie stays in memory. https only (plain http only to this machine)."""
    where = urllib.parse.urlparse(base)
    if where.scheme != 'https' and where.hostname not in ('127.0.0.1', 'localhost'):
        raise Unreadable('OS belepes: a cim nem https, a jelszot nyilt csatornan nem kuldom')
    try:
        with open(password_file, encoding='utf-8') as f:
            password = f.read().strip()
    except (OSError, UnicodeDecodeError) as error:
        raise Unreadable(f'a jelszofajl nem olvashato ({type(error).__name__})') from None
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedirect)
    login = urllib.request.Request(base + '/auth/login/password', data=json.dumps({'email': email, 'password': password}).encode(),
                                   headers={'Content-Type': 'application/json'}, method='POST')
    try:
        with opener.open(login, timeout=30) as r:
            r.read()
    except urllib.error.HTTPError as error:
        raise Unreadable(f'OS belepes: HTTP {error.code}') from None
    except (OSError, http.client.HTTPException) as error:
        raise Unreadable(f'OS belepes: {type(error).__name__}') from None
    return opener


def payment_window(hours):
    return min(FIZETES_ORAK_MAX, max(FIZETES_ORAK_MIN, math.ceil(hours)))


def read_unmatched(opener, base, hours):
    """Card money with no order behind it, as the shop counts it. `found` keeps the fields of the answer this fleet uses; whoever prints
    one of them checks its shape first. Raises Unreadable (its `status` is 404 on an OS that does not know the question)."""
    asked = payment_window(hours)
    query = urllib.parse.urlencode({'hours': asked, 'grace_minutes': FIZETES_TURES_PERC})
    body = get_json(opener, f'{base}{UNMATCHED_PATH}?{query}')
    found, unread = (body.get('unmatched'), count_of(body.get('unread'))) if isinstance(body, dict) else (None, None)
    if not isinstance(found, list) or not all(isinstance(p, dict) for p in found) or unread is None or not isinstance(body.get('truncated'), bool):
        raise Unreadable(f'{UNMATCHED_PATH}: a valasz alakja ismeretlen')
    if body.get('hours') != asked:
        raise Unreadable(f'{UNMATCHED_PATH}: nem a kert ablakot merte')
    return {'found': [{'intent': p.get('payment_intent'), 'status': p.get('status'), 'at': p.get('session_created_at'),
                       'amount': p.get('amount'), 'currency': p.get('currency')} for p in found],
            'unread': unread, 'truncated': body['truncated']}


def read_order_ids(opener, base, since):
    """The ids of the orders created from `since` on, from the shop's own order list. Raises Unreadable like read_unmatched."""
    body = get_json(opener, f'{base}{ORDER_IDS_PATH}?{urllib.parse.urlencode({"since": since.isoformat()})}')
    ids = body.get('ids') if isinstance(body, dict) else None
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise Unreadable(f'{ORDER_IDS_PATH}: a valasz alakja ismeretlen')
    return ids
