#!/usr/bin/env python3
"""ANSWERS: Eleri-e Sutyerak MA az OS-t, vagyis kap-e valodi valaszt az a dolgozo, aki kerdez tole?

sutyerak-or.py -- asks Sutyerak one real question a day on the way an employee's question goes (OS, gateway, model, OS), and tells acrobot
when no real answer came (card bb05b3dd). It costs one model answer a day. The case it is for: from 2026-12-07 to 12-30 every run started
without its tools, the employees got tool calls written out as text, and nobody was told.

  python3 sutyerak-or.py               the cron run
  ... --nem-kuld                       asks, prints what it would tell; nothing is sent

A GOOD ANSWER is all of these: the stream ends in `done`, the answer is not empty and holds no tool call written out as text, and
Sutyerak's own tool log has an OS reading of THIS thread with HTTP 200. That last one is the proof: a model without tools can also say a number.
IT SPEAKS (to acrobot, over agent-msg) after two failures in a row, WAIT_S apart, and again every day while it stands.
NOT SEEN: whether the answer is TRUE; a fault that starts after today's question (the gateway itself tells a run without tools at once); and
if cron itself stands still, this says nothing.

EXIT 0 a real answer came; 1 none came, acrobot was told; 2 none came, and the message did not go out either.
Env: OS_FLOTTA_BASE, OS_FLOTTA_JELSZO (a file), OS_FLOTTA_EMAIL. Test hooks: SUTYERAK_OR_NAPLO, SUTYERAK_OR_MSG, SUTYERAK_OR_VAR (seconds).
"""
import http.client
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.environ.get('OS_FLOTTA_BASE') or 'https://api.acropora.hu'
PASSWORD_FILE = os.environ.get('OS_FLOTTA_JELSZO') or '/home/marveen/marveen/store/.os-flotta-jelszo'
EMAIL = os.environ.get('OS_FLOTTA_EMAIL') or 'flotta@acropora.hu'
TOOL_LOG = os.environ.get('SUTYERAK_OR_NAPLO') or '/home/marveen/sutyerak/log/tools.jsonl'
MSG = os.environ.get('SUTYERAK_OR_MSG') or os.path.join(HERE, 'agent-msg.sh')
WAIT_S = int(os.environ.get('SUTYERAK_OR_VAR') or 120)
QUESTION = 'Hány nyitott hibajegy van most az Acropora OS-ben? Nézd meg, és egy mondatban válaszolj.'
WRITTEN_OUT = re.compile(r'<\s*/?\s*(antml:|function_calls|invoke|parameter|tool_call|tool_use)|mcp__sutyerak__')


class NoAnswer(Exception):
    """Why no real answer came; the text goes to acrobot, so it names no secret and quotes no answer."""


def post(path, body, token=None, timeout=30):
    headers = {'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})}
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            return answer.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as error:
        raise NoAnswer(f'{path}: HTTP {error.code}') from None
    except (OSError, ValueError, http.client.HTTPException) as error:  # URLError and a timeout are OSError, an answer cut in half is not
        raise NoAnswer(f'{path}: {type(error).__name__}') from None


def os_readings(thread):
    """The statuses of the OS readings Sutyerak made in this thread."""
    try:
        with open(TOOL_LOG, encoding='utf-8') as log:
            rows = [json.loads(line) for line in log if thread in line]
    except (OSError, ValueError) as error:
        raise NoAnswer(f'Sutyerák eszköznaplója nem olvasható ({type(error).__name__})') from None
    return [row.get('status') for row in rows if row.get('thread') == thread and row.get('tool') == 'os_get']


def ask():
    """How many OS readings stand behind the answer. Raises NoAnswer."""
    try:
        with open(PASSWORD_FILE, encoding='utf-8') as file:
            password = file.read().strip()
        token = json.loads(post('/auth/mobile/login/password', {'email': EMAIL, 'password': password}))['token']
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise NoAnswer(f'a kérdező belépése nem sikerült ({type(error).__name__})') from None
    try:
        stream = post('/assistant/ask', {'question': QUESTION, 'context': {'page': '/'}}, token, timeout=150)
    finally:
        try:
            post('/auth/logout', {}, token)
        except NoAnswer:
            pass  # the session ends by itself
    try:
        events = {event['type']: event for event in map(json.loads, filter(str.strip, stream.splitlines()))}
    except (ValueError, KeyError, TypeError):
        raise NoAnswer('a válasz nem értelmezhető') from None
    if 'done' not in events:
        raise NoAnswer('hibamondat jött: ' + str(events.get('error', {}).get('message', 'üres válasz'))[:200])
    text = str(events['done'].get('answer') or '')
    if not text.strip():
        raise NoAnswer('üres válasz jött')
    if WRITTEN_OUT.search(text):
        raise NoAnswer('a válaszban kiírt eszközhívás áll, tehát eszköz nélkül futott')
    statuses = os_readings(str(events.get('thread', {}).get('threadId')))
    if 200 not in statuses:
        raise NoAnswer(f'válasz jött, de OS-olvasás nem áll mögötte (olvasások: {statuses or "nincs"})')
    return len(statuses)


def tell(text):
    try:
        return subprocess.run(['bash', MSG, 'acrobot', 'acrobot', '-'], input=text, text=True, capture_output=True, timeout=120).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def main():
    stamp = time.strftime('%Y-%m-%d %H:%M')
    reasons = []
    for attempt in range(2):
        if attempt:
            time.sleep(WAIT_S)
        try:
            print(f'{stamp} RENDBEN: valódi válasz jött, {ask()} OS-olvasással')
            return 0
        except NoAnswer as why:
            reasons.append(str(why))
        except Exception as error:  # a fault of this script is no real answer either, and must not end without a message
            reasons.append(f'váratlan hiba az őrben ({type(error).__name__})')
    text = ('[SUTYERAK-OR] A napi próbakérdésre kétszer sem jött valódi válasz, tehát a dolgozók sem kapnak.\n'
            + ''.join(f'- {i}. próba: {why}\n' for i, why in enumerate(reasons, 1))
            + 'Először: /etc/claude-code/managed-settings.json engedélyezett szerverei, majd /home/marveen/sutyerak/log/conversations.jsonl vége.')
    print(f'{stamp} {text}')
    if '--nem-kuld' in sys.argv[1:]:
        return 1
    if tell(text):
        return 1
    print(f'{stamp} AZ ÜZENET NEM MENT KI')
    return 2


if __name__ == '__main__':
    sys.exit(main())
