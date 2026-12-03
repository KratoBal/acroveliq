#!/usr/bin/env python3
"""ANSWERS: Mukodik-e a torzskartya Wallet-linkje az eles OS-ben a bekapcsolas utan? Egy sor: OK, vagy RIASZT az okkal.

Kartya e295215d (acrobot 65776): a LOYALTY_WALLET bekapcsolasakor egy futas eldonti, hogy a ket Wallet-vegpont azt adja-e, amit
egy telefon var. A link alairt es egy vevohoz kotott, csak a kartya-levelben all: a futas a level ket gombjanak cimet kapja
(az elso eles kartya-levelbol). CSAK GET, atiranyitast nem kovet, a link tokenjet es a vevo adatat nem irja ki.

  python3 /home/marveen/marveen/scripts/os-wallet-ellenor.py < linkek.txt
  (a fajl soronkent egy link, apple vagy google; a platformot a link utja mondja meg; ures sor es # kezdetu sor kimarad)

A LINK NEM MEGY A PARANCSSORBA (barracuda, #427): egy vevo 180 napig elo kartya-linkje (a neve es a vevoszama nyilik vele) a shell
elozmenyeiben es futas kozben a folyamatlistaban is latszana. Ezert csak a standard bemenetrol jon; a --apple / --google alak
megszunt, es ha valaki megis igy hivja, a futas 2-vel all meg, kerest nem kuld.

Amit mer:
  - hamis link (ugyanazon a vegponton, egy kitalalt tokennel): 404 kell. Ha mas, a vegpont alairatlan linket is kiszolgal: RIASZT.
  - Apple: 200, Content-Type application/vnd.apple.pkpass, a csomag ZIP, benne pass.json, manifest.json es signature; a manifest
    minden mas fajl SHA-1 kivonatat helyesen adja; a pass.json passTypeIdentifier-e "pass." elotagu.
  - Google: 302, Location https://pay.google.com/gp/v/save/<jwt>; a JWT torzse typ savetowallet, aud google, es van benne
    loyaltyObject, aminek az osztalya a kibocsato azonositojaval kezdodik. A Google a programlogot nyilvanos cimrol tolti le:
    a logo.png 200 image/png kell.
A link csak *.acropora.hu cimre mutathat https-en (a teszt egy helyi cimet enged meg, OS_WALLET_ENGED_HOST).

Kilepes: 0 OK, 1 RIASZT, 2 rossz bemenet vagy a cim nem erheto el. A sorban csak allapotkod, darabszam, a pass tipusa es a Google
osztaly azonositoja all, vevo-adat nem.
"""
import base64
import hashlib
import io
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile

PKPASS = 'application/vnd.apple.pkpass'
GOOGLE_SAVE = 'https://pay.google.com/gp/v/save/'
PATH = re.compile(r'^(?P<prefix>(?:/[A-Za-z0-9_-]+)*)/public/loyalty-wallet/(?P<platform>apple|google)/(?P<token>[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$')
# only for the test: a local stand-in server (http, 127.0.0.1); live links are https on acropora.hu
TEST_HOST = os.environ.get('OS_WALLET_ENGED_HOST', '')
FORGED_TOKEN = 'WyJ4IiwiYXBwbGUiLDBd.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # never follow: the Location itself is what is checked
        return None


OPENER = urllib.request.build_opener(NoRedirect)


class BadInput(Exception):
    pass


def parse_link(url, platform):
    """The link's origin, the path prefix (the web's /api, or none) and the token; BadInput if it is not a Wallet link."""
    parts = urllib.parse.urlsplit(url.strip())
    host = parts.hostname or ''
    allowed = (parts.scheme == 'https' and (host == 'acropora.hu' or host.endswith('.acropora.hu'))) or (
        TEST_HOST and parts.scheme == 'http' and host == TEST_HOST)
    if not allowed:
        raise BadInput(f'a {platform} link nem acropora.hu https cim')
    match = PATH.match(parts.path)
    if not match or match.group('platform') != platform or parts.query or parts.fragment:
        raise BadInput(f'a {platform} link nem Wallet-link alaku')
    return f'{parts.scheme}://{parts.netloc}', match.group('prefix'), match.group('token')


def get(url):
    """(status, headers, body); a 3xx and a 4xx are answers, not errors."""
    request = urllib.request.Request(url, method='GET', headers={'Accept': '*/*'})
    try:
        with OPENER.open(request, timeout=30) as response:
            return response.status, response.headers, response.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def check_pkpass(body):
    """The pass type, the file count, and the problems of a .pkpass body."""
    problems = []
    try:
        archive = zipfile.ZipFile(io.BytesIO(body))
    except zipfile.BadZipFile:
        return None, 0, ['a csomag nem ZIP']
    names = set(archive.namelist())
    for required in ('pass.json', 'manifest.json', 'signature'):
        if required not in names:
            problems.append(f'hianyzik: {required}')
    if problems:
        return None, len(names), problems
    try:
        manifest = json.loads(archive.read('manifest.json'))
        pass_json = json.loads(archive.read('pass.json'))
    except ValueError:
        return None, len(names), ['a pass.json vagy a manifest.json nem JSON']
    content = names - {'manifest.json', 'signature'}
    if set(manifest) != content:
        problems.append('a manifest nem pontosan a csomag fajljait sorolja')
    bad = [name for name in sorted(content & set(manifest))
           if hashlib.sha1(archive.read(name)).hexdigest() != str(manifest[name]).lower()]
    if bad:
        problems.append(f'rossz SHA-1 a manifestben: {len(bad)} fajl')
    pass_type = pass_json.get('passTypeIdentifier')
    if not (isinstance(pass_type, str) and pass_type.startswith('pass.')):
        problems.append('a passTypeIdentifier nem pass. elotagu')
        pass_type = None
    if not archive.read('signature'):
        problems.append('ures signature')
    return pass_type, len(names), problems


def jwt_body(location):
    token = location[len(GOOGLE_SAVE):]
    parts = token.split('.')
    if len(parts) != 3:
        raise ValueError('a mentes-link nem JWT')
    padded = parts[1] + '=' * (-len(parts[1]) % 4)
    body = json.loads(base64.urlsafe_b64decode(padded))
    # a JSON that is not an object (a list, a number) is unreadable, not a traceback (barracuda, #427)
    if not isinstance(body, dict):
        raise ValueError('a JWT torzse nem objektum')
    return body


def check_google_jwt(body):
    """The class id, and the problems of the save-link JWT's body (the signature is the Google's to check, not ours)."""
    problems = []
    if body.get('typ') != 'savetowallet':
        problems.append('a JWT typ nem savetowallet')
    if body.get('aud') != 'google':
        problems.append('a JWT aud nem google')
    payload = body.get('payload')
    objects = payload.get('loyaltyObjects') if isinstance(payload, dict) else None
    if not isinstance(objects, list) or not objects or not isinstance(objects[0], dict):
        return None, problems + ['nincs loyaltyObject a JWT-ben']
    class_id = objects[0].get('classId')
    if not (isinstance(class_id, str) and re.match(r'^\d+\.[A-Za-z0-9._-]+$', class_id)):
        return None, problems + ['a loyaltyObject osztalya nem <kibocsato>.<nev> alaku']
    return class_id, problems


def read_links(text):
    """platform -> link from the standard input: one link a line, the platform from its path; BadInput on a repeat or an unknown line."""
    links = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        match = re.search(r'/public/loyalty-wallet/(apple|google)/', line)
        if not match:
            raise BadInput('a bemenet egy sora nem Wallet-link')
        if match.group(1) in links:
            raise BadInput(f'ket {match.group(1)} link a bemenetben')
        links[match.group(1)] = line
    return links


def main(argv, stdin_text=None):
    if argv:
        # never a link on the command line: it would stay in the shell history and the process list
        print('RIASZT wallet: a link a standard bemenetrol jon (python3 os-wallet-ellenor.py < linkek.txt), nem argumentumbol')
        return 2
    try:
        links = read_links(sys.stdin.read() if stdin_text is None else stdin_text)
    except BadInput as e:
        print(f'RIASZT wallet: rossz bemenet ({e})')
        return 2
    if not links:
        print('RIASZT wallet: nincs link a bemenetben')
        return 2
    alerts, notes = [], []
    try:
        parsed = {platform: parse_link(url, platform) for platform, url in links.items()}
        for platform, (origin, prefix, _token) in parsed.items():
            status, _, _ = get(f'{origin}{prefix}/public/loyalty-wallet/{platform}/{FORGED_TOKEN}')
            if status != 404:
                alerts.append(f'hamis {platform}-link HTTP {status}, 404 kellett')

        if 'apple' in parsed:
            origin, prefix, token = parsed['apple']
            status, headers, body = get(f'{origin}{prefix}/public/loyalty-wallet/apple/{token}')
            content_type = (headers.get('Content-Type') or '').split(';')[0].strip().lower()
            if status != 200:
                alerts.append(f'Apple HTTP {status}')
            elif content_type != PKPASS:
                alerts.append(f'Apple Content-Type {content_type or "nincs"}, {PKPASS} kellett')
            else:
                pass_type, count, problems = check_pkpass(body)
                alerts.extend(f'Apple: {p}' for p in problems)
                if not problems:
                    notes.append(f'Apple 200 pkpass ({pass_type}, {count} fajl)')

        if 'google' in parsed:
            origin, prefix, token = parsed['google']
            status, headers, _ = get(f'{origin}{prefix}/public/loyalty-wallet/google/{token}')
            location = headers.get('Location') or ''
            if status != 302:
                alerts.append(f'Google HTTP {status}, 302 kellett')
            elif not location.startswith(GOOGLE_SAVE):
                alerts.append('Google: a Location nem a pay.google.com mentes-cime')
            else:
                try:
                    class_id, problems = check_google_jwt(jwt_body(location))
                except ValueError:
                    class_id, problems = None, ['a mentes-link JWT-je olvashatatlan']
                alerts.extend(f'Google: {p}' for p in problems)
                if not problems:
                    notes.append(f'Google 302 mentes ({class_id})')
            status, headers, _ = get(f'{origin}{prefix}/public/loyalty-wallet/logo.png')
            content_type = (headers.get('Content-Type') or '').split(';')[0].strip().lower()
            if status != 200 or content_type != 'image/png':
                alerts.append(f'Google programlogo HTTP {status} {content_type or "-"}, 200 image/png kellett')
    except BadInput as e:
        print(f'RIASZT wallet: rossz bemenet ({e})')
        return 2
    except (urllib.error.URLError, OSError) as e:
        print(f'RIASZT wallet: a cim nem erheto el ({type(e).__name__})')
        return 2
    if alerts:
        print('RIASZT wallet: ' + '; '.join(alerts))
        return 1
    print('OK wallet: ' + '; '.join(notes))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
