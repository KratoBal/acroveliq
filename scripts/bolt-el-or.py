#!/usr/bin/env python3
"""ANSWERS: Meg tudja-e most nyitni a vevo az uj boltot: elindul-e a fooldal, a kategoria, a termeklap a kosargombbal, a kosar es a kartyas fizetes?

bolt-el-or.py -- the five-minute guard of the open shop (task t-20261226-bolt-el-or, card fbadb109), not an LLM. The other checks watch orders,
letters and payments; none of them notices that the pages do not open.

ONE ROUND, GET only, plain HTTP: at most ten requests, no cookie kept, no script run (so no consent or analytics counts it), nothing goes into
a cart. The User-Agent names the guard.
  Store API   1 /store/regions   2 /store/products (100, with price and stock)   3 /store/payment-providers: is Stripe there
  storefront  4 /hu: opens and holds product links   5 one script file and   6 one style file of it: without them no button works
              7 a category page the home page links to   8 /hu/cart   9 a product page: its name and its own cart button (10: another one, once)
The button and the empty cart are known by the storefront's own markers (data-testid), never by their words: Luca can rewrite those in the OS,
and the cards of related products carry a "Kosárba" too.
The product comes from the shop's own list in that round, another one each round, one on stock if there is any; when none of the hundred
is, the page has to open with its name and no button is asked for. A sold-out or renamed product is therefore no outage. A redirect counts
as a page that did not open: these addresses give the buyer none.

  KIRAKAT_BASE=https://... MEDUSA_STORE_BASE=https://... MEDUSA_STORE_KULCS=<file with the publishable key> python3 bolt-el-or.py
  KIRAKAT_HOZZAFERES=<file, user:password or two lines>   only while the storefront is behind a login. Once the shop is open, leave it out: a login
                                                          that was left on is then an outage, as it is for the buyer.
  ... --nem-kuld    one look: prints every request and the message it would send; no state is read or written, nothing is sent

WHEN IT SPEAKS (into the fleet thread, ALERT_DISCORD_CHANNEL_ID, over the direct Discord path; without a channel, or if that fails, to acrobot)
  - two failed rounds in a row: once, in words, what a buyer cannot do. Again after 2 hours if it still stands.
  - the first good round after an alert: one sentence. One failed round alone is never told, only logged.
  - its state file cannot be written: two rounds cannot be told apart then, so acrobot is told, twice an hour.
  - bad settings (a key file gone or unreadable) or anything unexpected in the guard itself: to acrobot, twice an hour. That is no outage of
    the shop, only blindness.
NOT SEEN: the last steps of the checkout (they need a cart), the payment itself (arva-zarolas-or.py), a category page that opens with an empty
product list (some are empty), a fault that only a browser shows, and a fault only outside our network. If cron or this machine stands still, this says nothing.

EXIT 0 all opened; 1 something did not; 2 bad settings, a message did not go out, or the guard itself failed; 3 the state file was damaged or cannot be written.
Test hooks (env): BOLT_EL_STATE, BOLT_EL_MSG, BOLT_EL_NOW (epoch seconds), BOLT_EL_TIMEOUT, DISCORD_API_BASE, DISCORD_ENV_FILE.
"""
import argparse
import base64
import fcntl
import html
import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.environ.get('BOLT_EL_STATE') or os.path.join(HERE, '..', 'store', 'bolt-el-or.json')
MSG = os.environ.get('BOLT_EL_MSG') or os.path.join(HERE, 'agent-msg.sh')
TIMEOUT = float(os.environ.get('BOLT_EL_TIMEOUT') or 20)  # ten times this has to fit into the five minutes
REPEAT = 2 * 3600 - 60  # a minute of slack, so the repeat does not slip a round
AGENT = 'acropora-bolt-el-or/1.0 (uptime check; no browser)'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """The storefront's password must not travel to another address, and a page that sends the buyer elsewhere did not open."""

    def redirect_request(self, *args, **kwargs):
        return None


class Down(Exception):
    pass


class Shop:
    def __init__(self, front, store, key, access):
        self.front, self.store = front, store
        self.headers = {front: {'Authorization': 'Basic ' + base64.b64encode(access.encode()).decode()} if access else {}, store: {'x-publishable-api-key': key}}
        self.opener = urllib.request.build_opener(NoRedirect)
        self.asked = 0

    def get(self, base, path):
        """The body as text, or Down with why. A whole answer only: a cut one is not a page."""
        self.asked += 1
        started = time.monotonic()
        try:
            request = urllib.request.Request(base + path, headers={'User-Agent': AGENT, **self.headers[base]})
            with self.opener.open(request, timeout=TIMEOUT) as answer:
                chunks = []
                while chunk := answer.read1(1 << 16):  # read() would wait for the full 64 KB, and the timeout is per network read: a dripping page would hold us
                    chunks.append(chunk)
                    if time.monotonic() - started > TIMEOUT:
                        raise Down(f'nem töltődött le {TIMEOUT:g} mp alatt')
                if answer.length:
                    raise Down('félbeszakadt a válasz')
                why, body = f'HTTP {answer.status}', b''.join(chunks).decode('utf-8', 'replace')
        except urllib.error.HTTPError as error:
            error.close()
            why, body = f'HTTP {error.code}', None
        except Down as error:
            why, body = str(error), None
        except (OSError, http.client.HTTPException, ValueError) as error:
            reason = getattr(error, 'reason', error)
            why, body = ('nincs válasz' if isinstance(reason, TimeoutError) else f'nem érhető el ({type(reason).__name__})'), None
        print(f'  {why:<28} {time.monotonic() - started:5.2f} mp  {urllib.parse.urlparse(base).hostname}{path.split("?")[0]}')
        if body is None:
            raise Down(why)
        return body

    def json(self, path, field):
        try:
            rows = json.loads(self.get(self.store, path))[field]
        except (ValueError, KeyError, TypeError):
            raise Down('érthetetlen válasz') from None
        if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
            raise Down('érthetetlen válasz')
        return rows


def on_stock(product):
    """Has a price and pieces on stock: its page must offer the button."""
    def ok(variant):
        price = (variant.get('calculated_price') or {}).get('calculated_amount')
        return isinstance(price, (int, float)) and price > 0 and (variant.get('manage_inventory') is False or (variant.get('inventory_quantity') or 0) > 0)
    return any(ok(v) for v in product.get('variants') or [])


def markup(page):
    """Without scripts and styles: the page's data travels in a script too, markers and words included."""
    return re.sub(r'<(script|style)\b[\s\S]*?</\1>', ' ', page)


def seen(page):
    """What a reader sees: no script, no markup, one space."""
    return ' '.join(html.unescape(re.sub(r'<[^>]+>', ' ', markup(page))).split())


def heading(page):
    """The page's own title. The menu says "Kosár" on every page, and the storefront's error page has a title too."""
    found = re.search(r'<h1\b[^>]*>([\s\S]*?)</h1>', page)
    title = seen(found.group(1)) if found else ''
    if not title:
        raise Down('nincs címe a lapnak')
    if title.lower().startswith('hiba'):
        raise Down('a bolt hibaoldala jött')
    return title


def buyable(page, variants):
    """The product's own button lets the buyer go on. With several variants it carries no state until one is chosen, so there it is enough that it stands."""
    button = re.search(r'<button\b[^>]*\bdata-testid="add-product-button"[^>]*>', markup(page))
    if not button:
        raise Down('nincs rajta a termék kosárgombja')
    state = re.search(r'\bdata-elerhetoseg="([^"]*)"', button.group(0))
    state = state.group(1) if state else None
    if state != 'KAPHATO' and not (state is None and variants > 1):
        raise Down(f'a készleten lévő termék gombja nem enged vásárolni ({state or "nincs állapota"})')


def look(shop, now):
    """[(what a buyer cannot do, why)], the most important first."""
    down = []

    def step(what, work):
        try:
            return work()
        except Down as why:
            down.append((what, str(why)))
            return None

    def home():
        page = shop.get(shop.front, '/hu')
        if '/hu/termek/' not in page:
            raise Down('egyetlen termék sincs rajta')
        return page

    def part(page, pattern):
        found = re.search(pattern, page)
        if not found:
            raise Down('a főoldal nem nevez meg ilyen fájlt')
        if not shop.get(shop.front, html.unescape(found.group(1))).strip():
            raise Down('üres fájl')

    def product_list():
        region = step_region()
        quoted = urllib.parse.quote(region)
        rows = shop.json(f'/store/products?limit=100&region_id={quoted}&fields=handle,title,*variants.calculated_price,%2Bvariants.inventory_quantity', 'products')
        rows = [p for p in rows if p.get('handle') and p.get('title')]
        if not rows:
            raise Down('egyetlen termék sincs benne')
        if not any((v.get('calculated_price') or {}).get('calculated_amount') for p in rows for v in p.get('variants') or []):
            raise Down('egyetlen terméknek sincs ára')
        stocked = [p for p in rows if on_stock(p)]
        print(f'  a listában {len(rows)} termék, ebből készleten {len(stocked)}')
        turn = lambda list_: list_[now // 300 % len(list_):] + list_[:now // 300 % len(list_)] if list_ else []
        return (turn(stocked) + turn([p for p in rows if p not in stocked]))[:2]

    def step_region():
        rows = shop.json('/store/regions?fields=id', 'regions')
        if not rows or not isinstance(rows[0].get('id'), str):
            raise Down('nincs értékesítési régió')
        regions.append(rows[0]['id'])
        return rows[0]['id']

    def card():
        rows = shop.json(f'/store/payment-providers?region_id={urllib.parse.quote(regions[0])}', 'payment_providers')
        if not any('stripe' in str(p.get('id')) and p.get('is_enabled') is not False for p in rows):
            raise Down('a bolt nem kínál bankkártyás fizetést')

    def product_page(goods):
        why = None
        for product in goods:
            try:
                page = shop.get(shop.front, '/hu/termek/' + urllib.parse.quote(product['handle']))
                heading(page)
                if ' '.join(product['title'].split()) not in seen(page):
                    raise Down('a termék neve nincs a lapon')
                if on_stock(product):
                    buyable(page, len(product['variants']))
                return
            except Down as error:
                why = why or error
        raise why

    def category(page):
        links = list(dict.fromkeys(re.findall(r'href="(/hu/categories/[^"?#]+)"', page)))
        if not links:
            raise Down('a főoldal egyetlen kategóriára sem mutat')
        heading(shop.get(shop.front, html.unescape(links[now // 300 % len(links)])))

    def cart():
        page = shop.get(shop.front, '/hu/cart')
        heading(page)
        if 'data-testid="empty-cart-message"' not in markup(page):  # we never have a cart
            raise Down('nem a kosár jött')

    regions = []
    page = step('nem nyílik meg a főoldal', home)
    if page:
        step('nem töltődik be az oldal működéséhez kellő kód (a gombok nem működnek)', lambda: part(page, r'src="(/_next/static/[^"]+\.js[^"]*)"'))
        step('nem töltődik be az oldal kinézete', lambda: part(page, r'href="(/_next/static/[^"]+\.css[^"]*)"'))
        step('nem nyílik meg a kategóriaoldal', lambda: category(page))
    goods = step('nem érhető el a termékek és az árak listája', product_list)
    if goods:
        step('nem lehet terméket kosárba tenni a termékoldalon', lambda: product_page(goods))
    step('nem nyílik meg a kosár', cart)
    if regions:
        step('nem lehet bankkártyával fizetni', card)
    return down


def clock(epoch):
    from zoneinfo import ZoneInfo
    import datetime as dt
    try:
        return dt.datetime.fromtimestamp(epoch, ZoneInfo('Europe/Budapest')).strftime('%H:%M')
    except (OSError, ValueError, KeyError):  # an empty zone file has happened here (2026-08)
        return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).strftime('%H:%M UTC')


def message(down, where, since, again):
    head = f'A webshop {"MÉG MINDIG " if again else ""}hibás ({where}), {clock(since)} óta. A vevő számára most:'
    return '\n'.join([head] + [f'• {what} ({why})' for what, why in down])


def load(base):
    """(state, what is wrong with the file or None). No file is a first run: nothing is lost by it but one round."""
    fresh = {'base': base, 'since': None, 'told': None}
    try:
        with open(STATE, encoding='utf-8') as f:
            state = json.load(f)
        if not (isinstance(state, dict) and set(state) == set(fresh) and isinstance(state['base'], str)
                and all(state[k] is None or type(state[k]) is int for k in ('since', 'told'))):
            raise ValueError
    except FileNotFoundError:
        return fresh, None
    except (OSError, ValueError) as error:
        return fresh, f'az allapotfajl serult vagy nem olvashato ({type(error).__name__}): ujat kezdek'
    return (state if state['base'] == base else fresh), None


def save(state):
    try:
        fd, name = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(STATE)), prefix='.bolt-el-or-')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(state, f)
            os.replace(name, STATE)
        except BaseException:
            os.unlink(name)
            raise
    except OSError as error:
        return f'az allapotfajl nem irhato ({type(error).__name__})'
    return None


def run(command, stdin, name):
    try:
        done = subprocess.run(command, input=stdin, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f'  {name}: nem ment el ({type(error).__name__})')
        return False
    if done.returncode:
        print(f'  {name}: nem ment el (rc={done.returncode}) {(done.stderr or done.stdout).strip()[:300]}')
    return done.returncode == 0


def tell(text):
    channel = os.environ.get('ALERT_DISCORD_CHANNEL_ID') or ''
    # the token stays inside bash, never on a command line
    if channel and run(['bash', '-c', '. "$1"; send_discord_message "$(discord_bot_token)" "$2" "$3"', 'x', os.path.join(HERE, 'lib', 'send-discord.sh'), channel, text], None, 'Discord'):
        return True
    return to_acrobot(text)


def to_acrobot(text):
    return run(['bash', MSG, 'acrobot', 'acrobot', '-'], f'[BOLT-EL] {text}\n', 'agent-msg')


def half_hour(now):
    """The first round of each half hour: for what has no state to say when it was last told."""
    return now % 1800 < 300


def settings():
    front, store = ((os.environ.get(k) or '').rstrip('/') for k in ('KIRAKAT_BASE', 'MEDUSA_STORE_BASE'))
    for base in (front, store):
        at = urllib.parse.urlparse(base)
        if not at.hostname or (at.scheme != 'https' and at.hostname != '127.0.0.1'):
            raise SystemExit('ALLJ: KIRAKAT_BASE es MEDUSA_STORE_BASE https cim legyen')
    try:
        with open(os.environ.get('MEDUSA_STORE_KULCS') or '', encoding='utf-8') as f:
            key = f.read().strip().split('=')[-1].strip('"\'')
        access = ''
        if os.environ.get('KIRAKAT_HOZZAFERES'):
            with open(os.environ['KIRAKAT_HOZZAFERES'], encoding='utf-8') as f:
                access = ':'.join(f.read().split())
    except OSError as error:
        raise SystemExit(f'ALLJ: egy kulcsfajl nem olvashato ({type(error).__name__})') from None
    if not key.startswith('pk_'):
        raise SystemExit('ALLJ: a MEDUSA_STORE_KULCS nem publikus kulcs (pk_...)')
    return Shop(front, store, key, access)


def main(argv=None):
    parser = argparse.ArgumentParser(description='megnyilik-e a bolt (csak olvas)')
    parser.add_argument('--nem-kuld', action='store_true', help='egy nezes: kiir mindent, nem kuld es nem ir allapotot')
    args = parser.parse_args(argv)
    now = int(os.environ.get('BOLT_EL_NOW') or time.time())
    try:
        shop = settings()
    except SystemExit as error:
        print(error)
        if not args.nem_kuld and half_hour(now):
            to_acrobot(f'bolt-el-or.py: rossz beallitas, a bolt elerhetoseget most nem merem. {error}')
        return 2
    where = urllib.parse.urlparse(shop.front).hostname
    print(time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now)), where)
    down = look(shop, now)
    print(f'  {"HIBA" if down else "RENDBEN"}: {shop.asked} keres' + ''.join(f'\n  - {what} ({why})' for what, why in down))
    if args.nem_kuld:
        if down:
            print('  --nem-kuld, ez menne ki a masodik hibas korben:\n' + message(down, where, now, False))
        return 1 if down else 0

    state, damaged = load(shop.front)
    if damaged:
        print('  ' + damaged)
    sent = True
    if not down:
        if state['told'] is not None:
            sent = tell(f'A webshop újra rendben ({where}). A hiba {clock(state["since"])} és {clock(now)} között állt fenn.')
        if sent:
            state.update(since=None, told=None)
    elif state['since'] is None:
        state['since'] = now
    elif state['told'] is None or now - state['told'] >= REPEAT:
        sent = tell(message(down, where, state['since'], state['told'] is not None))
        if sent:
            state['told'] = now
    failed = save(state)
    if failed:
        print('  ' + failed)
        if half_hour(now):
            sent = to_acrobot(f'bolt-el-or.py: {failed}, ezert ket kort nem tudok egymashoz merni.' + ('\n' + message(down, where, now, False) if down else '')) and sent
    return 3 if damaged or failed else 2 if not sent else 1 if down else 0


if __name__ == '__main__':
    # a slow round must not run beside the next one: the lock is on this file, and the late one simply leaves
    with open(os.path.abspath(__file__), encoding='utf-8') as me:
        try:
            fcntl.flock(me, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('az elozo kor meg fut, ezt kihagyom')
            sys.exit(0)
        try:
            sys.exit(main())
        except Exception as error:  # python's own exit code for this is 1, "something did not open", and nobody would hear of it
            traceback.print_exc()
            if '--nem-kuld' not in sys.argv and half_hour(int(os.environ.get('BOLT_EL_NOW') or time.time())):
                to_acrobot(f'bolt-el-or.py: varatlan hiba ({type(error).__name__}), a bolt elerhetoseget most nem merem. A naplo: store/bolt-el-or.log')
            sys.exit(2)
