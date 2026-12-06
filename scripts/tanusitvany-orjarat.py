#!/usr/bin/env python3
"""ANSWERS: Lejar-e, elmaradt-e, vagy rossz-e valamelyik TLS-tanusitvanyunk, MINDEN nevunkon, nem egy kezzel irt listan?

tanusitvany-orjarat.py   (cronbol naponta egyszer, marveen-kent; nem LLM)

WHY (Security Baseline B36, task b36-tanusitvany-orjarat, acrobot 67238): the old check was a language-model turn
once a day over a hand-written list. In v1 (2026-10-13) it watched 4 names and missed 6 (coolify, coolify2,
commerce-stage, shop-staging, partner-staging, commerce). A list typed by hand falls behind the first time someone
adds a domain in Coolify, and nothing says so.

THE NAME LIST IS READ, NOT WRITTEN:
  - every https name in the fqdn / domain fields of both Coolify instances (applications and services, GET only):
      production  http://10.0.1.1:8000 with store/.coolify-token-prod (the gateway: B20 closed the public name; the
                  same constant as scripts/infra-allapot.sh)
      stage (AI)  http://100.88.199.87:8000 with store/.coolify-token-ai (the tailnet address)
  - plus a FIXED list of names that are not Coolify applications: EXTRA_NAMES below.
  A Coolify that cannot be read is itself an alert: a silently shorter list is the failure this replaces.

FOR EVERY NAME, one TLS handshake (openssl s_client, SNI = the name, hostname verification on) gives the
certificate's start and end and the verification result. It alerts when:
  LEJAR      the certificate ends within ALERT_DAYS (21) days, or has ended;
  ELMARADT   the certificate was issued more than STALE_DAYS (75) days ago (a missed renewal; with today's 90-day
             Let's Encrypt certificates the 21-day rule fires first, at day 69, so this one is the net for a
             longer-lived certificate);
  ROSSZ      the chain or the name does not verify (for example Traefik's default certificate when ACME failed:
             fresh dates, wrong name, and none of the date rules would see it);
  NEM VALASZOL  no TLS answer on port 443.

THE ALERT goes over the direct Discord bot REST path (scripts/lib/send-discord.sh, Security Baseline B59), into
ALERT_DISCORD_CHANNEL_ID: one message for all the problems of a run, nothing when every name is fine. Delivery is the
message id. Every run writes one summary line to stdout (the cron log).

  --nem-kuld   measure and print the message instead of sending it
  --lista      print the names and where each came from, and measure nothing

Exit: 0 when every name is fine; 1 when there is a problem (alerted or not); 2 when it could not run at all.

Test hooks (env; empty in production): TANUSITVANY_COOLIFY ("label|url|tokenfile;..."), TANUSITVANY_EXTRA
(space-separated names), TANUSITVANY_CONNECT ("name=host:port,..."), TANUSITVANY_CAFILE, TANUSITVANY_NOW (epoch
seconds), TANUSITVANY_ALERT_DAYS, TANUSITVANY_STALE_DAYS.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = "/home/marveen/marveen"
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

COOLIFY_SOURCES = [
    ("az éles", "http://10.0.1.1:8000", f"{ROOT}/store/.coolify-token-prod"),
    ("a stage", "http://100.88.199.87:8000", f"{ROOT}/store/.coolify-token-ai"),
]
# Names served with TLS that are NOT Coolify applications, so no fqdn field lists them (measured 2026-12-06):
#   coolify, coolify2  the two Coolify panels themselves (Traefik's own router, not an application)
#   acropora.hu, www   the live UNAS webshop (UNAS issues its certificate; an expiry there is still our shop down)
EXTRA_NAMES = ["coolify.acropora.hu", "coolify2.acropora.hu", "acropora.hu", "www.acropora.hu"]
# Who fixes it, said in the alert line, where it is not us (barracuda, review of #445): the UNAS names are ours to watch
# because our shop goes down, but the certificate is UNAS's.
OWNER_NOTES = {
    "acropora.hu": "a UNAS bolt neve, a tanúsítványt a UNAS adja: náluk kell jelezni",
    "www.acropora.hu": "a UNAS bolt neve, a tanúsítványt a UNAS adja: náluk kell jelezni",
}
CRASH_TEXT = "🔴 A tanúsítvány őrjárat ma nem futott le ({kind}). Ma tehát egyetlen nevet sem mért. A részlet a store/tanusitvany-orjarat.log naplóban."

DOMAIN_KEYS = ("fqdn", "domain", "domains")


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "")
    return int(raw) if raw.isdigit() and int(raw) > 0 else default


ALERT_DAYS = env_int("TANUSITVANY_ALERT_DAYS", 21)
STALE_DAYS = env_int("TANUSITVANY_STALE_DAYS", 75)


def coolify_sources() -> list[tuple[str, str, str]]:
    raw = os.environ.get("TANUSITVANY_COOLIFY")
    if raw is None:
        return COOLIFY_SOURCES
    out = []
    for part in raw.split(";"):
        if part.strip():
            label, url, tokenfile = part.split("|", 2)
            out.append((label, url, tokenfile))
    return out


def domain_strings(node) -> list[str]:
    """Every domain string in a Coolify answer, wherever it sits (an application's fqdn, a service's nested
    applications, a compose app's docker_compose_domains, which is JSON inside a string)."""
    found: list[str] = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key in DOMAIN_KEYS and isinstance(value, str):
                found.append(value)
            elif key == "docker_compose_domains" and isinstance(value, str):
                try:
                    found.extend(domain_strings(json.loads(value)))
                except ValueError:
                    pass
            else:
                found.extend(domain_strings(value))
    elif isinstance(node, list):
        for item in node:
            found.extend(domain_strings(item))
    return found


def https_names(values: list[str]) -> tuple[list[str], list[str]]:
    """(https host names, http-only host names) from comma-separated URL lists. The port is dropped: in Coolify a
    port in the fqdn is the container port, the public side is 443."""
    tls, plain = [], []
    for value in values:
        for url in value.split(","):
            url = url.strip()
            if not url:
                continue
            parsed = urllib.parse.urlsplit(url if "://" in url else f"https://{url}")
            host = (parsed.hostname or "").lower().rstrip(".")
            if not host or "*" in host:
                continue
            (tls if parsed.scheme == "https" else plain).append(host)
    return tls, plain


def read_coolify(label: str, url: str, tokenfile: str) -> tuple[list[str], list[str], str | None]:
    """(https names, http-only names, problem or None) for one Coolify."""
    try:
        with open(tokenfile, encoding="utf-8") as f:
            token = f.read().strip()
    except OSError as e:
        return [], [], f"{label} Coolify tokenje nem olvasható ({tokenfile}: {e.strerror})"
    if not token:
        return [], [], f"{label} Coolify tokenje üres ({tokenfile})"
    values: list[str] = []
    for endpoint in ("applications", "services"):
        request = urllib.request.Request(
            f"{url.rstrip('/')}/api/v1/{endpoint}",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                body = json.load(response)
        except urllib.error.HTTPError as e:
            return [], [], f"{label} Coolify {endpoint} listája HTTP {e.code} választ adott"
        except (urllib.error.URLError, OSError, ValueError) as e:
            return [], [], f"{label} Coolify {endpoint} listája nem olvasható ({type(e).__name__})"
        if not isinstance(body, list):
            return [], [], f"{label} Coolify {endpoint} válasza nem lista"
        values.extend(domain_strings(body))
    tls, plain = https_names(values)
    if not tls:
        return [], plain, f"{label} Coolify egyetlen https nevet sem ad (gyanús: rossz token vagy üres válasz)"
    return tls, plain, None


def collect() -> tuple[dict[str, list[str]], list[str], list[str]]:
    """({name: [sources]}, http-only names, problems)."""
    names: dict[str, list[str]] = {}
    plain_all: list[str] = []
    problems: list[str] = []
    for label, url, tokenfile in coolify_sources():
        tls, plain, problem = read_coolify(label, url, tokenfile)
        if problem:
            problems.append(problem)
        for host in tls:
            names.setdefault(host, []).append(f"coolify:{label}")
        plain_all.extend(plain)
    extra = os.environ.get("TANUSITVANY_EXTRA")
    for host in (extra.split() if extra is not None else EXTRA_NAMES):
        names.setdefault(host.lower(), []).append("rogzitett")
    plain_only = sorted(set(plain_all) - set(names))
    return names, plain_only, problems


def connect_target(name: str) -> str:
    for pair in os.environ.get("TANUSITVANY_CONNECT", "").split(","):
        if "=" in pair:
            key, target = pair.split("=", 1)
            if key.strip().lower() == name:
                return target.strip()
    return f"{name}:443"


def parse_openssl_date(value: str) -> datetime:
    return datetime.strptime(value.strip(), "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)


def measure(name: str) -> dict:
    """One handshake: {'ok': bool, 'start', 'end', 'verify', 'error'}."""
    cmd = ["openssl", "s_client", "-connect", connect_target(name), "-servername", name, "-verify_hostname", name]
    cafile = os.environ.get("TANUSITVANY_CAFILE")
    if cafile:
        cmd += ["-CAfile", cafile]
    try:
        run = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "20 másodperc alatt nem válaszolt"}
    pem = re.search(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----", run.stdout, re.S)
    if not pem:
        return {"ok": False, "error": "nincs TLS válasz a 443 porton"}
    dates = subprocess.run(
        ["openssl", "x509", "-noout", "-startdate", "-enddate"], input=pem.group(0), capture_output=True, text=True
    )
    found = dict(line.split("=", 1) for line in dates.stdout.splitlines() if "=" in line)
    if "notBefore" not in found or "notAfter" not in found:
        return {"ok": False, "error": "a tanúsítvány dátumai nem olvashatók"}
    verify = re.search(r"Verify return code: (\d+) \(([^)]*)\)", run.stdout)
    return {
        "ok": True,
        "start": parse_openssl_date(found["notBefore"]),
        "end": parse_openssl_date(found["notAfter"]),
        "verify": (int(verify.group(1)), verify.group(2)) if verify else (-1, "nincs ellenorzesi eredmeny"),
    }


def judge(name: str, m: dict, now: datetime) -> list[str]:
    if not m["ok"]:
        return [f"{name}: NEM VÁLASZOL, {m['error']}"]
    out = []
    left = (m["end"] - now).total_seconds() / 86400
    age = (now - m["start"]).total_seconds() / 86400
    end_day = m["end"].strftime("%Y.%m.%d")
    if left < 0:
        out.append(f"{name}: LEJÁRT, a vége {end_day}")
    elif left < ALERT_DAYS:
        out.append(f"{name}: LEJÁR {int(left)} nap múlva, {end_day}")
    if age > STALE_DAYS:
        out.append(f"{name}: ELMARADT megújítás, a tanúsítvány {int(age)} napja készült")
    code, text = m["verify"]
    if code != 0:
        out.append(f"{name}: ROSSZ tanúsítvány, az ellenőrzés nem megy át ({text})")
    return out


def send(text: str) -> tuple[bool, str]:
    channel = os.environ.get("ALERT_DISCORD_CHANNEL_ID", "")
    if not channel:
        return False, "nincs ALERT_DISCORD_CHANNEL_ID"
    lib = os.path.join(SCRIPT_DIR, "lib", "send-discord.sh")
    # The token stays inside bash (discord_bot_token feeds send_discord_message, which puts it in a header through a
    # process substitution): it is never on a command line.
    run = subprocess.run(
        ["bash", "-c", '. "$1"; send_discord_message "$(discord_bot_token)" "$2" "$3"', "x", lib, channel, text],
        capture_output=True, text=True, timeout=60,
    )
    if run.returncode == 0:
        return True, run.stdout.strip()
    return False, (run.stderr.strip() or run.stdout.strip())[:400]


def main(argv: list[str]) -> int:
    dry = "--nem-kuld" in argv
    names, plain_only, problems = collect()
    if "--lista" in argv:
        for name in sorted(names):
            note = f"; {OWNER_NOTES[name]}" if name in OWNER_NOTES else ""
            print(f"{name}  ({', '.join(names[name])}{note})")
        for name in plain_only:
            print(f"{name}  (csak http, nincs tanusitvany)")
        for problem in problems:
            print(f"GOND: {problem}")
        return 1 if problems else 0
    raw_now = os.environ.get("TANUSITVANY_NOW", "")
    now = datetime.fromtimestamp(int(raw_now) if raw_now.isdigit() else time.time(), tz=timezone.utc)
    nearest = None
    for name in sorted(names):
        m = measure(name)
        found = judge(name, m, now)
        problems.extend(f"{p} ({OWNER_NOTES[name]})" if name in OWNER_NOTES else p for p in found)
        if m["ok"] and (nearest is None or m["end"] < nearest[1]):
            nearest = (name, m["end"])
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    near = f", a legkozelebbi lejarat {nearest[0]} {nearest[1].strftime('%Y.%m.%d')}" if nearest else ""
    if not problems:
        print(f"{stamp} OK: {len(names)} nev, mind rendben{near}")
        return 0
    text = f"🔴 Tanúsítvány őrjárat: {len(names)} név figyelve, {len(problems)} gond:\n" + "\n".join(
        f"{p}" for p in problems
    )
    if dry:
        print(f"{stamp} GOND ({len(problems)}), nem kuldve (--nem-kuld):\n{text}")
        return 1
    sent, detail = send(text)
    if sent:
        print(f"{stamp} GOND ({len(problems)}), riasztas elkuldve (message id {detail}): " + " | ".join(problems))
    else:
        print(f"{stamp} GOND ({len(problems)}), a riasztas NEM ment el ({detail}): " + " | ".join(problems))
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as e:  # a crash must say so in the cron log, not vanish
        print(f"{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')} HIBA: a szkript nem futott le: {type(e).__name__}: {e}")
        # ... and in the fleet thread too (barracuda, review of #445): a watch that stops in silence is the failure B59
        # removes. A fixed text, only the exception's type: its message may quote anything.
        if "--nem-kuld" not in sys.argv and "--lista" not in sys.argv:
            try:
                sent, detail = send(CRASH_TEXT.format(kind=type(e).__name__))
                print(f"  a leallas jelzese {'elkuldve (message id ' + detail + ')' if sent else 'NEM ment el (' + detail + ')'}")
            except Exception as e2:
                print(f"  a leallas jelzese NEM ment el ({type(e2).__name__})")
        sys.exit(2)
