#!/usr/bin/env python3
"""ANSWERS: Van-e az uj boltban rendeles, amivel baj van (nem ment ki a levele, nincs terhelve a kartyaja), es tud-e rola valaki?

rendeles-or.py -- runs the order check (os-t10-elso-24-ora-ellenor.py, read only) from cron every 15 minutes and tells acrobot what it
found (card d42be4a0, acrobot 86050). Not an LLM. The case it is for: the mail that goes when an order is PLACED carries the terms and the
withdrawal notice; when it is stuck the shop writes one log line, nobody is told, and the order can be moved on.

  python3 rendeles-or.py               the cron run
  ... --nem-kuld                       one look: prints what it would send; no state is read or written, nothing is sent
  ... --allapot                        when did it last measure everything: 0 within 30 minutes, 1 older or never. Reads only its state file
  ... --minta <file> --nem-kuld        the same on the check's sample file (calibration)

WHEN IT SPEAKS (to acrobot, over agent-msg; he writes to the colleague)
  - An alert of the check: at once, then once a day for the same order and the same reason while it stands. A number that only counts
    minutes is not a new reason; a stuck-mail count that grew is.
  - Something could not be read: only at the fourth run in a row (an hour), then once a day. An alert found meanwhile is told all the same.
  - Its state file is damaged or cannot be written, or the guard itself failed: every time.
The message holds order numbers, states and counts; no name and no address (the check prints none).

HOW FAR BACK: 48 hours, so an order that stays wrong is told again the next day too. After an outage 24 hours more than the time since the
order list was last read, at most 30 days; if even that is too short, it says so.
SWITCHES, both off: the check reads the payments without an order with MEDUSA_ADMIN_BASE and MEDUSA_ADMIN_KULCS (a file), the storefront's CSP
reports with KIRAKAT_BASE and KIRAKAT_HOZZAFERES (a file). They are set in the cron line and handed on as they are.
NOT SEEN: an order older than the window (a shipped card order that was never charged is looked for two weeks back by the check itself); if cron itself stands still, this says nothing (--allapot does).

EXIT 0 nothing wrong; 1 there is an alert (told now or before); 2 something was not measured, a message did not go out, or the guard itself
failed; 3 the state file was damaged or cannot be written. The greater number wins.
Test hooks (env): RENDELES_OR_STATE, RENDELES_OR_MSG, RENDELES_OR_NOW (epoch seconds).
"""
import argparse
import datetime as dt
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
CHECK = os.path.join(HERE, 'os-t10-elso-24-ora-ellenor.py')
STATE = os.environ.get('RENDELES_OR_STATE') or os.path.join(HERE, '..', 'store', 'rendeles-or.json')
MSG = os.environ.get('RENDELES_OR_MSG') or os.path.join(HERE, 'agent-msg.sh')
ISMETLES_MP = 24 * 3600 - 600  # once a day; ten minutes of slack, so it does not slip a run later every day
VAK_FUTAS = 4  # so many runs in a row without a full measurement, and it speaks
FRISS_MP = 30 * 60
ABLAK_ORA, RAHAGYAS_ORA, ABLAK_MAX_ORA = 48, 24, 720
IDOKORLAT_MP = 600  # under the 15 minutes of the cron line, so two runs never meet


def new_state():
    return {'lastGood': None, 'lastRead': None, 'blindRuns': 0, 'blindTold': None, 'told': {}}


def load():
    """(state, what is wrong with the file or None). No file is the first run: it starts quietly, what stands is simply told."""
    try:
        with open(STATE, encoding='utf-8') as f:
            state = json.load(f)
        ok = (isinstance(state, dict) and all(state[k] is None or type(state[k]) is int for k in ('lastGood', 'lastRead', 'blindTold'))
              and type(state['blindRuns']) is int and all(type(t['at']) is int and type(t['level']) is int for t in state['told'].values()))
        if not ok:
            raise ValueError
        return state, None
    except FileNotFoundError:
        return new_state(), None
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        return new_state(), f'az allapotfajl nem olvashato vagy serult ({type(error).__name__}): ujat kezdek, ami mar elhangzott, ujra elhangzik'


def save(state):
    """None, or why it could not be written. Whole or not at all: a half file would lose what was already told."""
    try:
        fd, name = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(STATE)), prefix='.rendeles-or-')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(state, f)
            os.replace(name, STATE)
        except BaseException:
            os.unlink(name)
            raise
    except OSError as error:
        return f'az allapotfajl nem irhato ({type(error).__name__}): minden futas ujra szol'
    return None


def reason(alert):
    """(what the alert is about without its running numbers, how many). The same reason is told once a day, a grown count at once."""
    for pattern in (r'(elakadt level az OS-ben): (\d+)', r'(es meg) (\d+) rendeles nelkuli', r'(a Medusa) (\d+) rendelessel tobbet'):
        m = re.match(pattern, alert)
        if m:
            return m.group(1), int(m.group(2))
    return re.sub(r'\d+ perc', 'N perc', alert), 0


def look(hours, args, now):
    """The check's own answer: {line, alerts, notMeasured, read}. Whatever goes wrong with it is an unmeasured run, never a quiet one."""
    command = [sys.executable, CHECK, '--json', '--orak', str(hours)]
    if args.minta:
        command += ['--minta', args.minta, '--eles', '--most', dt.datetime.fromtimestamp(now, dt.timezone.utc).isoformat()]
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=IDOKORLAT_MP)
        answer = json.loads(done.stdout)
        texts = [answer['line'], *answer['alerts'], *answer['notMeasured']]
        if type(answer['read']) is not bool or not all(isinstance(t, str) for t in texts):
            raise ValueError
        # the exit code and the answer must say the same: a check that broke after its answer is not a measurement
        if done.returncode != (1 if answer['alerts'] else 2 if answer['notMeasured'] else 0):
            raise ValueError
        return answer
    except subprocess.TimeoutExpired:
        why = f'az ellenor {IDOKORLAT_MP} mp alatt nem vegzett'
    except (OSError, ValueError, KeyError, TypeError) as error:
        why = f'az ellenor valasza nem ertheto ({type(error).__name__})'
    return {'line': f'NEM MERHETO: {why}', 'alerts': [], 'notMeasured': [why], 'read': False}


def to_acrobot(text):
    try:
        done = subprocess.run(['bash', MSG, 'acrobot', 'acrobot', '-'], input=f'[RENDELES-OR] {text}\n', capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f'  agent-msg: nem ment el ({type(error).__name__})')
        return False
    if done.returncode:
        print(f'  agent-msg: nem ment el (rc={done.returncode}) {(done.stderr or done.stdout).strip()[:300]}')
    return done.returncode == 0


def window(state, now):
    """(hours, a sentence if the outage was longer than what can be read back)."""
    if state['lastRead'] is None:
        return ABLAK_ORA, None
    needed = max(ABLAK_ORA, math.ceil((now - state['lastRead']) / 3600) + RAHAGYAS_ORA)
    if needed <= ABLAK_MAX_ORA:
        return needed, None
    return ABLAK_MAX_ORA, f'{(now - state["lastRead"]) // 86400} napja nem olvasta a rendeleseket, csak az utolso {ABLAK_MAX_ORA // 24} napot nezte at'


def message(alerts, hours):
    return '\n'.join([f'Rendelés-ellenőr: {len(alerts)} riasztás a webshopban (az utolsó {hours} óra rendelései).', *(f'- {a}' for a in alerts),
                      'Ugyanerről 24 óráig nem szól újra. Ha a rendelés-visszaigazoló levél áll: OS, Levélsablonok, Elakadt webshop levelek; az ok javítása után kézzel újra sorba. '
                      'Addig a csomag ne menjen ki, mert a jogi szövegek ebben a levélben mennek.'])


def last_measured(now):
    state, trouble = load()
    good = state['lastGood']
    if trouble or good is None:
        print(trouble or 'meg egy teljes meres sem volt')
        return 1
    print(f'utolso teljes meres: {dt.datetime.fromtimestamp(good, dt.timezone.utc):%Y-%m-%dT%H:%MZ}, {(now - good) // 60} perce')
    return 0 if now - good <= FRISS_MP else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description='a rendelesek ellenore cronbol (csak olvas, acrobotnak szol)')
    parser.add_argument('--nem-kuld', action='store_true', help='egy nezes: kiir mindent, nem kuld es nem ir allapotot')
    parser.add_argument('--allapot', action='store_true', help='mikor mert utoljara teljesen')
    parser.add_argument('--minta', help='az ellenor mintafajlja (kalibralas)')
    args = parser.parse_args(argv)
    now = int(os.environ.get('RENDELES_OR_NOW') or time.time())
    if args.allapot:
        return last_measured(now)
    if args.minta and not (args.nem_kuld or os.environ.get('RENDELES_OR_STATE')):
        parser.error('--minta csak --nem-kuld mellett: egy minta riasztasa ne menjen ki')
    stamp = f'{dt.datetime.fromtimestamp(now, dt.timezone.utc):%Y-%m-%dT%H:%MZ}'

    state, trouble = (new_state(), None) if args.nem_kuld else load()
    hours, short = window(state, now)
    answer = look(hours, args, now)
    alerts, blind = answer['alerts'], answer['notMeasured']
    if args.nem_kuld:
        print(f'{stamp} {answer["line"]}')
        if alerts:
            print(f'--- ezt kuldene:\n{message(alerts, hours)}')
        return 1 if alerts else 2 if blind else 0

    if answer['read']:
        state['lastRead'] = now
    if blind:
        state['blindRuns'] += 1
    else:
        state.update(lastGood=now, blindRuns=0, blindTold=None)
    state['told'] = {k: t for k, t in state['told'].items() if now - t['at'] < ISMETLES_MP}
    for key, level in map(reason, alerts):
        if key in state['told']:  # the count fell: the next one that joins is news again
            state['told'][key]['level'] = min(level, state['told'][key]['level'])
    unwritable = save(state)  # before anything is sent: what is sent must be possible to remember
    trouble = unwritable or trouble
    due = [a for a, (key, level) in zip(alerts, map(reason, alerts)) if key not in state['told'] or level > state['told'][key]['level']]
    print(f'{stamp} {answer["line"]} | most szolok: {len(due)}' + (f' | vak futas: {state["blindRuns"]}' if blind else '') + (f' | ALLAPOT: {trouble}' if trouble else ''))

    unsent = False
    if due:
        if to_acrobot(message(due, hours)):
            for alert in due:
                key, level = reason(alert)
                state['told'][key] = {'at': now, 'level': level}
        else:
            unsent = True
    if blind and state['blindRuns'] >= VAK_FUTAS and (state['blindTold'] is None or now - state['blindTold'] >= ISMETLES_MP):
        if to_acrobot(f'A rendelés-ellenőr {state["blindRuns"]} futása óta nem tudott mindent megmérni: {"; ".join(blind)}. A csend most nem jelenti, hogy nincs baj.'):
            state['blindTold'] = now
        else:
            unsent = True
    for sentence in (trouble, short if answer['read'] else None):
        if sentence and not to_acrobot(f'A rendelés-ellenőr: {sentence}. Állapotfájl: {os.path.normpath(STATE)}.'):
            unsent = True
    if not unwritable:
        unwritable = save(state)
    if unwritable or trouble:
        return 3
    return 2 if blind or unsent else 1 if alerts else 0


def guarded(argv):
    """Whatever nobody thought of: python's own exit code for it would be 1, which here means an alert was found."""
    try:
        return main(argv)
    except Exception as error:  # noqa: BLE001
        where = traceback.extract_tb(error.__traceback__)[-1]
        what = f'{type(error).__name__} ({os.path.basename(where.filename)}:{where.lineno})'  # not its text: that may quote an answer
        print(f'VARATLAN HIBA: {what}')
        if '--nem-kuld' not in argv and '--allapot' not in argv:
            to_acrobot(f'A rendelés-ellenőr váratlan hibával leállt: {what}. Ez a futás nem mért.')
        return 2


if __name__ == '__main__':
    sys.exit(guarded(sys.argv[1:]))
