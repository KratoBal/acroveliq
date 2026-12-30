#!/usr/bin/env python3
"""ANSWERS: All-e vevoi penz kartyan zarolva vagy terhelve ugy az uj boltban, hogy a kosarbol nem lett rendeles?

arva-zarolas-or.py -- the hourly guard of the new shop (task t-20261226-arva-zarolas-or, card 6bfe8bc8), not an LLM. Neither the shop's
nor the OS's order list shows such a payment, only Stripe does, and a held amount stays held for days.

IT ONLY READS, through the OS, as the fleet's account: one login and one GET, /health/webshop-unmatched-payments, the same question the T10
check asks (scripts/lib/medusa_olvaso.py). The fleet holds no key of the shop. It releases no hold and writes no order.

  python3 arva-zarolas-or.py        the live OS (OS_FLOTTA_BASE, OS_FLOTTA_EMAIL, OS_FLOTTA_JELSZO=<file> for another one)
  ... --nem-kuld    one look: prints every payment found and the message it would send; no state is read or written, nothing is sent
  ... --orak 72     how far back (72 to 168 hours; 168 is the default and the shop's own limit)

WHEN IT SPEAKS
  - A payment without an order: only when two runs at least 30 minutes apart both found it (acrobot 82743). The shop's own 30 minutes count
    from the OPENING of the card step, so a customer who is paying just now looks the same in one run. Then once a day while it stands.
    In the last two hours of the window one look is enough: the next run would not see it any more.
    It goes to ALERT_DISCORD_CHANNEL_ID over the direct Discord path; without a channel, or if that fails, to acrobot.
  - It could not measure (no answer, an intent Stripe gave no answer for, a list that reached its cap): to acrobot, when there was no
    full measurement yet or for three hours, once a day. What WAS found is told all the same.
  - Its state file is missing, damaged or cannot be written: to acrobot, with the number of payments seen. Without it "two runs" means nothing.
  - Anything unexpected in the guard itself: to acrobot, every time.
The message holds the amount, the time and the Stripe id; no name, e-mail or card.

NOT SEEN, by the shop's question itself: a card step opened more than 168 hours ago, and a session deleted from the cart. The missing pickup
half of a mixed cart is not this (its intent has an order); the OS's warning list holds it (acrobot 82662). A payment refunded by hand in
Stripe stays on the list until the window ends. If cron itself stands still, this says nothing.

EXIT 0 measured, none; 1 there is at least one (told now, told before, or seen for the first time); 2 not fully measured, a message did not
go out, or the guard itself failed; 3 the state file was missing, damaged or cannot be written. The greater number wins.
Test hooks (env): ARVA_ZAROLAS_STATE, ARVA_ZAROLAS_MSG, ARVA_ZAROLAS_NOW (epoch seconds), DISCORD_API_BASE, DISCORD_ENV_FILE.
"""
import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.parse
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'lib'))
from medusa_olvaso import FIZETES_ORAK_MAX, FIZETES_TURES_PERC, Unreadable, money, os_session, parse_time, payment_window, read_unmatched  # noqa: E402

BASE = (os.environ.get('OS_FLOTTA_BASE') or 'https://api.acropora.hu').rstrip('/')
PASSWORD_FILE = os.environ.get('OS_FLOTTA_JELSZO') or '/home/marveen/marveen/store/.os-flotta-jelszo'
EMAIL = os.environ.get('OS_FLOTTA_EMAIL') or 'flotta@acropora.hu'
STATE = os.environ.get('ARVA_ZAROLAS_STATE') or os.path.join(HERE, '..', 'store', 'arva-zarolas-or.json')
MSG = os.environ.get('ARVA_ZAROLAS_MSG') or os.path.join(HERE, 'agent-msg.sh')
ISMETLES_MP = 24 * 3600 - 600  # once a day; ten minutes of slack, so an hourly run does not slip to the 25th hour
ABLAK_VEGE_MP = 2 * 3600  # this close to the end of the window the next run may not see the payment
VAK_MP = 3 * 3600  # without a full measurement for this long, it speaks
A_LEVELBEN = 5  # so many payments one by one, the rest is a number


def new_state(base):
    return {'base': base, 'lastGood': None, 'blindTold': None, 'payments': {}}


def load(base):
    """(state, what is wrong with the file or None). A file of another shop is not this shop's memory."""
    try:
        with open(STATE, encoding='utf-8') as f:
            state = json.load(f)
        ok = (isinstance(state, dict) and isinstance(state['base'], str) and all(state[k] is None or type(state[k]) is int for k in ('lastGood', 'blindTold'))
              and all(type(p['first']) is int and (p['told'] is None or type(p['told']) is int) for p in state['payments'].values()))
        if not ok:
            raise ValueError
    except FileNotFoundError:
        return new_state(base), 'nincs allapotfajl (elso futas, vagy eltunt): ujat kezdek'
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        return new_state(base), f'az allapotfajl nem olvashato vagy serult ({type(error).__name__}): ujat kezdek'
    if state['base'] != base:
        return new_state(base), 'az allapotfajl masik bolte: ujat kezdek'
    return state, None


def save(state):
    """None, or why it could not be written. Whole or not at all: a half file would lose what was already told."""
    try:
        fd, name = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(STATE)), prefix='.arva-zarolas-or-')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(state, f)
            os.replace(name, STATE)
        except BaseException:
            os.unlink(name)
            raise
    except OSError as error:
        return f'az allapotfajl nem irhato ({type(error).__name__}): most minden talalat riaszt'
    return None


def to_discord(text):
    channel = os.environ.get('ALERT_DISCORD_CHANNEL_ID') or ''
    if not channel:
        return False
    # the token stays inside bash, never on a command line
    return run(['bash', '-c', '. "$1"; send_discord_message "$(discord_bot_token)" "$2" "$3"', 'x', os.path.join(HERE, 'lib', 'send-discord.sh'), channel, text], None, 'Discord')


def to_acrobot(text):
    return run(['bash', MSG, 'acrobot', 'acrobot', '-'], f'[ARVA-ZAROLAS] {text}\n', 'agent-msg')


def run(command, stdin, name):
    try:
        done = subprocess.run(command, input=stdin, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f'  {name}: nem ment el ({type(error).__name__})')
        return False
    if done.returncode:
        print(f'  {name}: nem ment el (rc={done.returncode}) {(done.stderr or done.stdout).strip()[:300]}')
    return done.returncode == 0


def local(moment):
    try:
        return moment.astimezone(ZoneInfo('Europe/Budapest')).strftime('%Y.%m.%d %H:%M')
    except (OSError, ValueError, KeyError):  # an empty zone file has happened here (2026-08): the message must not be lost for it
        return moment.astimezone(dt.timezone.utc).strftime('%Y.%m.%d %H:%M UTC')


def described(payment):
    at = parse_time(payment['at'])
    return (f'{money(payment)}, {"terhelve" if payment["status"] == "succeeded" else "zárolva"}, a fizetési lépés megnyitva: '
            f'{local(at) if at else "ismeretlen időpont"}, Stripe azonosító: {payment["intent"]}')


def last_look(payment, now, hours):
    at = parse_time(payment['at'])
    return at is not None and now - at.timestamp() >= hours * 3600 - ABLAK_VEGE_MP


def message(payments, where, hours):
    lines = [f'Rendelés nélküli kártyás fizetés a boltban (az OS szerint, {where}): {len(payments)} darab. A pénz a vevő kártyáján zárolva vagy már terhelve van, de a kosarából nem lett rendelés.']
    lines += [f'• {described(p)}' for p in payments[:A_LEVELBEN]]
    if len(payments) > A_LEVELBEN:
        lines.append(f'• és még {len(payments) - A_LEVELBEN}')
    lines.append('A zárolást a Stripe felületén lehet feloldani, magától csak a lejáratakor oldódik. A kézzel visszatérített fizetés az ablak végéig itt marad.')
    lines.append(f'Mérve: az utolsó {hours} órában megnyitott fizetések, {FIZETES_TURES_PERC} perc türelemmel. Naponta egyszer szól, amíg fennáll.')
    return '\n'.join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description='rendeles nelkuli kartyas fizetes (csak olvas)')
    parser.add_argument('--orak', type=int, default=FIZETES_ORAK_MAX)
    parser.add_argument('--nem-kuld', action='store_true', help='egy nezes: kiir mindent, nem kuld es nem ir allapotot')
    args = parser.parse_args(argv)
    base = BASE
    where = urllib.parse.urlparse(base).hostname
    hours = payment_window(args.orak)
    now = int(os.environ.get('ARVA_ZAROLAS_NOW') or time.time())
    stamp = dt.datetime.fromtimestamp(now, dt.timezone.utc).strftime('%Y-%m-%dT%H:%MZ')

    found, blind = [], []
    try:
        answer = read_unmatched(os_session(base, EMAIL, PASSWORD_FILE), base, hours)
        for payment in answer['found']:
            # the id is the memory's key and goes into a message: an odd one is said to be unmeasured, never printed
            (found if re.fullmatch(r'pi_[A-Za-z0-9_]{6,80}', str(payment['intent'])) else blind).append(payment)
        blind = ([f'{len(blind)} talalatnak nincs ertelmes azonositoja'] if blind else [])
        if answer['unread']:
            blind.append(f'{answer["unread"]} fizetesre a Stripe nem adott valaszt')
        if answer['truncated']:
            blind.append('a lista korlatba utkozott')
    except Unreadable as error:
        blind = ['az OS meg nem ismeri a kerdest (404)' if error.status == 404 else str(error)]

    head = f'{stamp} {where}, ablak {hours} ora, turelem {FIZETES_TURES_PERC} perc'
    if args.nem_kuld:
        print(f'{head}: {len(found)} rendeles nelkuli fizetes' + (f' | NEM MERT: {"; ".join(blind)}' if blind else ''))
        if found:
            print(f'--- ezt kuldene (ha egy masik futas is latta):\n{message(found, where, hours)}')
        return 2 if blind else 1 if found else 0

    state, trouble = load(base)
    known = state['payments']
    if not blind:
        for gone in set(known) - {p['intent'] for p in found}:
            print(f'  mar nincs a listan: {gone}')
            del known[gone]
        state['lastGood'], state['blindTold'] = now, None
    for payment in found:
        known.setdefault(payment['intent'], {'first': now, 'told': None})
    unwritable = save(state)  # before anything is sent: what is sent must be possible to remember
    trouble = unwritable or trouble
    due = [p for p in found if unwritable or ((now - known[p['intent']]['first'] >= FIZETES_TURES_PERC * 60 or last_look(p, now, hours))
                                              and (known[p['intent']]['told'] is None or now - known[p['intent']]['told'] >= ISMETLES_MP))]
    print(f'{head}: {len(found)} rendeles nelkuli fizetes, ebbol most szolok {len(due)}' + (f' | NEM MERT: {"; ".join(blind)}' if blind else '')
          + (f' | ALLAPOT: {trouble}' if trouble else ''))

    unsent = False
    if due:
        text = message(due, where, hours)
        if to_discord(text) or to_acrobot(text):
            for payment in due:
                known[payment['intent']]['told'] = now
        else:
            unsent = True
    if blind and (state['lastGood'] is None or now - state['lastGood'] >= VAK_MP) and (state['blindTold'] is None or now - state['blindTold'] >= ISMETLES_MP):
        since = f'{(now - state["lastGood"]) // 3600} oraja nincs teljes meres' if state['lastGood'] else 'meg egy teljes meres sem volt'
        if to_acrobot(f'A rendeles nelkuli kartyas fizetesek ore nem tudott merni ({where}): {"; ".join(blind)}; {since}. A nulla talalat most nem jelent semmit.'):
            state['blindTold'] = now
        else:
            unsent = True
    if trouble and not to_acrobot(f'A rendeles nelkuli kartyas fizetesek ore ({where}): {trouble}. Fajl: {os.path.normpath(STATE)}. Ebben a futasban latott arva fizetes: {len(found)}.'):
        unsent = True
    if not unwritable:
        unwritable = save(state)
    if unwritable or trouble:
        return 3
    return 2 if blind or unsent else 1 if found else 0


def guarded(argv):
    """Whatever nobody thought of: python's own exit code for it would be 1, which here means a payment was found."""
    try:
        return main(argv)
    except Exception as error:  # noqa: BLE001
        where = traceback.extract_tb(error.__traceback__)[-1]
        what = f'{type(error).__name__} ({os.path.basename(where.filename)}:{where.lineno})'  # not its text: that may quote an answer
        print(f'VARATLAN HIBA: {what}')
        if '--nem-kuld' not in argv:
            to_acrobot(f'A rendeles nelkuli kartyas fizetesek ore varatlan hibaval leallt: {what}. Ez a futas nem mert.')
        return 2


if __name__ == '__main__':
    sys.exit(guarded(sys.argv[1:]))
