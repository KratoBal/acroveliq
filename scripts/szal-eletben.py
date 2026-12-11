#!/usr/bin/env python3
"""ANSWERS: Are the Discord threads alive, and if not, bring them back, silently, for a week at a time.

szal-eletben.py [--nez] [thread_id ...]

WHY (Balazs 2026-12-11, card 9461088d, acrobot 70328): the threads must not disappear. Discord archives a thread
after its auto-archive time without a message, and an archived thread drops out of the channel list, so a decision
taken there is out of sight. The bot can keep them alive, but only with the Manage Threads permission: on
2026-12-11 the PATCH answered 403 / 50001 Missing Access while the GET worked. This tool is ready for the moment the
permission arrives, so that it is one step.

WHAT IT DOES:
  --nez     READ ONLY: per thread, archived or not and the auto-archive time in minutes. Nothing is sent.
  default   every archived thread, or one whose auto-archive is shorter than a week, is set to live and to one week
            (PATCH archived=false, auto_archive_duration=10080). No message is posted: the thread's own settings
            change, nobody is notified.
  ids       only these threads (still checked to be threads); without ids, every id of store/discord-szalak.md.

Only channel types 11 and 12 (public and private thread) are touched; a channel, a forum or anything else is skipped
and said so. A 403 on the PATCH (Discord code 50001 Missing Access or 50013 Missing Permissions) is the missing
Manage Threads permission, not a fault of this code: it is said on its own line, and no further thread is tried (each
would answer the same). ONE EXCEPTION (barracuda on #516): a 50001 on a PRIVATE thread (type 12) can be that thread's
own (the bot reads it but is not a member), so it is an error for that thread and the run goes on. A 429 is waited out (its retry_after, at most RETRY_WAIT_MAX seconds, RETRY_MAX times).

THE TOKEN never appears: it is read from $HOME/.claude/channels/discord/.env (DISCORD_BOT_TOKEN) of whoever runs
this, sent only in the Authorization header, and no response body is printed (only the HTTP code and Discord's
numeric error code).

EXIT: 0 every thread is live for a week (or --nez read them all), 1 a thread could not be read or set, 2 usage or no
token, 3 the permission is missing (the 403 line says which).
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

API = "https://discord.com/api/v10"
WEEK = 10080
THREAD_TYPES = (11, 12)
RETRY_MAX = 5
RETRY_WAIT_MAX = 60.0
PERMISSION_CODES = (50001, 50013)
TABLE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "store", "discord-szalak.md")
ENV_FILE = os.path.join(os.path.expanduser("~"), ".claude", "channels", "discord", ".env")


def read_token():
    try:
        text = open(ENV_FILE, encoding="utf-8").read()
    except OSError as error:
        print(f"FAIL: a bot tokenje nem olvashato ({ENV_FILE}: {error.strerror})", file=sys.stderr)
        sys.exit(2)
    match = re.search(r"^\s*DISCORD_BOT_TOKEN\s*=\s*(\S+)", text, re.M)
    if not match:
        print(f"FAIL: nincs DISCORD_BOT_TOKEN sor a {ENV_FILE} fajlban", file=sys.stderr)
        sys.exit(2)
    return match.group(1).strip("'\"")


def table_ids():
    """The thread ids of the table: every `<id>` in a backtick, in the order they stand, once."""
    try:
        text = open(TABLE, encoding="utf-8").read()
    except OSError as error:
        print(f"FAIL: a szal-tabla nem olvashato ({TABLE}: {error.strerror})", file=sys.stderr)
        sys.exit(2)
    return list(dict.fromkeys(re.findall(r"`(\d{17,20})`", text)))


def discord_code(body):
    try:
        return json.loads(body or b"{}").get("code")
    except (ValueError, AttributeError):
        return None


def call(token, method, channel_id, body=None):
    """(status, json or None, discord error code or None); a 429 is waited out here."""
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(RETRY_MAX + 1):
        request = urllib.request.Request(
            f"{API}/channels/{channel_id}",
            method=method,
            data=data,
            headers={
                "Authorization": f"Bot {token}",
                "User-Agent": "fleet-bot (szal-eletben, 1.0)",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                return response.status, json.loads(response.read() or b"{}"), None
        except urllib.error.HTTPError as error:
            raw = error.read()
            if error.code == 429 and attempt < RETRY_MAX:
                try:
                    wait = float(json.loads(raw or b"{}").get("retry_after"))
                except (TypeError, ValueError):
                    wait = float(error.headers.get("Retry-After") or 1) if error.headers else 1.0
                wait = min(max(wait, 0.0), RETRY_WAIT_MAX)
                print(f"VAR {channel_id}: 429, {wait:g} mp kivaras ({attempt + 1}/{RETRY_MAX})")
                time.sleep(wait)
                continue
            return error.code, None, discord_code(raw)
        except urllib.error.URLError as error:
            return None, None, f"halozat: {error.reason}"
    return 429, None, None


def main(argv):
    look_only = "--nez" in argv
    ids = [a for a in argv if a != "--nez"]
    if any(not re.fullmatch(r"\d{17,20}", a) for a in ids):
        print("Hasznalat: szal-eletben.py [--nez] [szal_id ...]", file=sys.stderr)
        return 2
    token = read_token()
    from_table = not ids
    ids = ids or table_ids()
    print(f"{'NEZ (csak olvas)' if look_only else 'ELETBEN TARTAS'}: {len(ids)} azonosito"
          f"{' a store/discord-szalak.md-bol' if from_table else ' a parancssorbol'}")
    counts = {"rendben": 0, "beallitva": 0, "teendo": 0, "nem_szal": 0, "hiba": 0, "kihagyva": 0}
    permission_missing = None
    for channel_id in ids:
        if permission_missing:
            counts["kihagyva"] += 1
            continue
        status, channel, code = call(token, "GET", channel_id)
        if status != 200:
            counts["hiba"] += 1
            print(f"HIBA {channel_id}: a GET {status}{f', Discord-kod {code}' if code else ''} (a bot nem latja vagy nincs ilyen)")
            continue
        name = (channel.get("name") or "")[:50]
        kind = channel.get("type")
        if kind not in THREAD_TYPES:
            counts["nem_szal"] += 1
            print(f"NEM SZAL {channel_id} | {name} | tipus {kind}: kihagyva")
            continue
        meta = channel.get("thread_metadata") or {}
        archived = bool(meta.get("archived"))
        duration = meta.get("auto_archive_duration")
        fine = not archived and duration == WEEK
        line = f"{channel_id} | {name} | archivalt={'igen' if archived else 'nem'} | auto-archive={duration} perc"
        if fine:
            counts["rendben"] += 1
            print(f"RENDBEN {line}")
            continue
        if look_only:
            counts["teendo"] += 1
            print(f"TEENDO {line}")
            continue
        status, _, code = call(token, "PATCH", channel_id, {"archived": False, "auto_archive_duration": WEEK})
        if status == 200:
            counts["beallitva"] += 1
            print(f"BEALLITVA {line} -> elo, {WEEK} perc")
        elif status == 403 and code == 50001 and kind == 12:
            # a PRIVATE thread's Missing Access can be the thread's own (the bot reads it but is not a member), so it does not stop the
            # public ones (barracuda on #516); a missing server permission shows on the next public thread or as 50013
            counts["hiba"] += 1
            print(f"HIBA {channel_id}: a PATCH 403, Discord-kod 50001 egy PRIVAT szalon: a bot nem tagja, vagy nincs joga; a tobbit probalom")
        elif status == 403 and code in PERMISSION_CODES:
            permission_missing = (channel_id, code)
            print(f"JOG HIANYZIK {channel_id}: 403, Discord-kod {code} ({'Missing Access' if code == 50001 else 'Missing Permissions'}). "
                  "A botnak nincs Manage Threads (Szalak kezelese) joga a szerveren; ez nem a kod hibaja. "
                  "A tobbi szalat nem probalom, ugyanezt valaszolnak.")
        else:
            counts["hiba"] += 1
            print(f"HIBA {channel_id}: a PATCH {status}{f', Discord-kod {code}' if code else ''}")
    summary = ", ".join(f"{k} {v}" for k, v in counts.items() if v)
    print(f"OSSZESITO: {summary or 'nincs azonosito'}")
    if permission_missing:
        print(f"KESZ, JOG NELKUL: a Manage Threads jog kell; utana ugyanez a parancs ujra (kihagyva {counts['kihagyva']} szal).")
        return 3
    return 1 if counts["hiba"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
