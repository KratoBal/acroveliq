#!/usr/bin/env python3
"""ANSWERS: Mukodik-e a torzskartya Wallet-linkje es a pass frissitese az eles OS-ben? Soronkent OK, HIBA vagy NEM MERT.

Kartya e295215d es ec749b25 (acrobot 65776, 65885): a LOYALTY_WALLET es a pass-frissites (#3188-#3193) eles kiadasa utan egy futas
eldonti, hogy a Wallet-vegpontok azt adjak-e, amit egy telefon var. A link alairt es egy vevohoz kotott, csak a kartya-levelben all:
a futas a level ket gombjanak cimet kapja (egy eles kartya-levelbol). CSAK OLVAS: GET-ek, atiranyitast nem kovet; egyetlen POST a
tulmeretes naplo-torzs, amit a szervernek a torzs-korlaton el kell utasitania (ha megis atengedi, az HIBA, es a naploba legfeljebb a
jelzo szoveg kerul). A link tokenjet, a pass authenticationToken-jet es a vevo adatat nem irja ki, csak hogy megvan es hany karakter.

  python3 /home/marveen/marveen/scripts/os-wallet-ellenor.py < linkek.txt
  (a fajl soronkent egy link, apple vagy google; a platformot a link utja mondja meg; ures sor es # kezdetu sor kimarad)

A LINK NEM MEGY A PARANCSSORBA (barracuda, #427): egy vevo 180 napig elo kartya-linkje a shell elozmenyeiben es futas kozben a
folyamatlistaban is latszana. Ezert csak a standard bemenetrol jon; argumentummal a futas HIBA-val all meg, kerest nem kuld.

Amit mer (soronkent egy sor):
  - hamis link (ugyanazon a vegponton, egy kitalalt tokennel): 404 kell, kulonben a vegpont alairatlan linket is kiszolgal.
  - Apple letoltes: 200, application/vnd.apple.pkpass, ZIP pass.json, manifest.json (minden SHA-1 helyes) es signature,
    "pass." passTypeIdentifier.
  - Apple webServiceURL (#3193 utan kotelezo): megvan, https, ugyanarra a hostra mutat, mint a link (az eles API a web /api utjan),
    es az utja .../public/loyalty-wallet/apple-ws. authenticationToken: megvan, legalabb 16 karakter (csak a hossza latszik).
  - Apple frissitesi cimke: NEM MERT. A pass.json nem hordoz cimket; az eszkoz listaja adja (lastUpdated), egy valodi, regisztralt
    eszkozzel, ami ebbol a futasbol nem merheto.
  - Apple webszolgaltatas: GET {webServiceURL}/v1/devices/<proba-eszkoz>/registrations/<passTypeId> hitelesites nelkul: 204 vagy
    404 kell (nem 5xx); a /v1/log tulmeretes torzsre (a torzs-korlat folott) 4xx-et kell adjon.
  - Google: 302 a pay.google.com mentes-cimere; a JWT (alairas-ellenorzes nelkul) typ savetowallet, aud google; az osztaly azonositoja
    <kibocsato>.acropora_torzskartya (docs/LOYALTY-WALLET.md), es ha az OS_WALLET_GOOGLE_KIBOCSATO meg van adva, a kibocsato az;
    az objektum azonositoja megvan, ugyanazzal a kibocsatoval, es az objektum osztalya az osztaly; a programlogo 200 image/png.
A link csak *.acropora.hu cimre mutathat https-en (a teszt egy helyi cimet enged meg, OS_WALLET_ENGED_HOST).

Kilepes: 0, ha nincs HIBA (a NEM MERT nem hiba), 1, ha van. A sorokban allapotkod, darabszam, a pass tipusa, a webServiceURL es a
Google osztaly azonositoja all; vevo-adat, token es az objektum azonositoja (benne a vevoszam) nem.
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
WEB_SERVICE_PATH = '/public/loyalty-wallet/apple-ws'
PROBE_DEVICE = 'os-wallet-ellenor-proba'
GOOGLE_CLASS_SUFFIX = 'acropora_torzskartya'
# above the API's JSON body limit (Express' default, 100 KB): the server must refuse it before the log handler reads it
OVERSIZED_LOG = json.dumps({'logs': ['os-wallet-ellenor tulmeretes-torzs proba ' + 'x' * 150_000]}).encode()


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
    """The pass type, the file count, the problems and the pass.json (or None) of a .pkpass body."""
    problems = []
    try:
        archive = zipfile.ZipFile(io.BytesIO(body))
    except zipfile.BadZipFile:
        return None, 0, ['a csomag nem ZIP'], None
    names = set(archive.namelist())
    for required in ('pass.json', 'manifest.json', 'signature'):
        if required not in names:
            problems.append(f'hianyzik: {required}')
    if problems:
        return None, len(names), problems, None
    try:
        manifest = json.loads(archive.read('manifest.json'))
        pass_json = json.loads(archive.read('pass.json'))
    except ValueError:
        return None, len(names), ['a pass.json vagy a manifest.json nem JSON'], None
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
    return pass_type, len(names), problems, (pass_json if isinstance(pass_json, dict) else None)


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


def google_ids(body):
    """(class id, object id, class id of the object) from the JWT payload; None where it is missing or not text."""
    payload = body.get('payload') if isinstance(body.get('payload'), dict) else {}
    classes = payload.get('loyaltyClasses')
    objects = payload.get('loyaltyObjects')
    first = lambda items: items[0] if isinstance(items, list) and items and isinstance(items[0], dict) else {}
    text = lambda value: value if isinstance(value, str) and value else None
    return text(first(classes).get('id')), text(first(objects).get('id')), text(first(objects).get('classId'))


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


class Report:
    """The lines, in order: OK, HIBA (an error) or NEM MERT (not measurable here)."""

    def __init__(self):
        self.lines = []

    def ok(self, text):
        self.lines.append(f'OK {text}')

    def hiba(self, text):
        self.lines.append(f'HIBA {text}')

    def nem_mert(self, text):
        self.lines.append(f'NEM MERT {text}')

    @property
    def failed(self):
        return any(line.startswith('HIBA ') for line in self.lines)


def post(url, data):
    """(status) of a POST with a JSON body; a 4xx is an answer, not an error."""
    request = urllib.request.Request(url, data=data, method='POST', headers={'Content-Type': 'application/json'})
    try:
        with OPENER.open(request, timeout=30) as response:
            response.read()
            return response.status
    except urllib.error.HTTPError as e:
        return e.code


def check_web_service(report, link_origin, pass_json):
    """The pass's update address and token, and the web service's two public answers."""
    url = pass_json.get('webServiceURL')
    token = pass_json.get('authenticationToken')
    pass_type = pass_json.get('passTypeIdentifier')
    if not isinstance(url, str) or not url:
        report.hiba('apple webServiceURL: nincs a pass.json-ban (a pass nem frissitheto)')
        url = None
    else:
        parts = urllib.parse.urlsplit(url)
        same_host = f'{parts.scheme}://{parts.netloc}' == link_origin
        https = parts.scheme == 'https' or (TEST_HOST and parts.hostname == TEST_HOST)
        if not https or not same_host or not parts.path.endswith(WEB_SERVICE_PATH):
            report.hiba(f'apple webServiceURL: {url} (https, a link hostja es ...{WEB_SERVICE_PATH} kell)')
            url = None
        else:
            report.ok(f'apple webServiceURL: {url}')
    if isinstance(token, str) and len(token) >= 16:
        report.ok(f'apple authenticationToken: megvan, {len(token)} karakter')
    elif isinstance(token, str) and token:
        report.hiba(f'apple authenticationToken: csak {len(token)} karakter, legalabb 16 kell')
    else:
        report.hiba('apple authenticationToken: nincs a pass.json-ban')
    report.nem_mert('apple frissitesi cimke: a pass.json nem hordozza, egy regisztralt eszkoz listajaban jon (lastUpdated)')
    if not url:
        report.nem_mert('apple webszolgaltatas: webServiceURL nelkul nincs mit kerdezni')
        return
    base = url.rstrip('/')
    status, _, _ = get(f'{base}/v1/devices/{PROBE_DEVICE}/registrations/{urllib.parse.quote(str(pass_type), safe="")}')
    if status in (204, 404):
        report.ok(f'apple webszolgaltatas lista (ismeretlen eszkoz): {status}')
    else:
        report.hiba(f'apple webszolgaltatas lista (ismeretlen eszkoz): {status}, 204 vagy 404 kellett')
    status = post(f'{base}/v1/log', OVERSIZED_LOG)
    if 400 <= status < 500:
        report.ok(f'apple webszolgaltatas log (tulmeretes torzs): {status}')
    else:
        report.hiba(f'apple webszolgaltatas log (tulmeretes torzs): {status}, 4xx kellett (a torzs a naploig juthatott)')


def check_google_ids(report, body):
    class_id, object_id, object_class = google_ids(body)
    issuer = os.environ.get('OS_WALLET_GOOGLE_KIBOCSATO', '').strip()
    expected = re.compile(rf'^{re.escape(issuer)}\.{GOOGLE_CLASS_SUFFIX}$' if issuer else rf'^\d+\.{GOOGLE_CLASS_SUFFIX}$')
    if not class_id:
        report.hiba('google osztaly: nincs loyaltyClass azonosito a JWT-ben')
    elif not expected.match(class_id):
        report.hiba(f'google osztaly: {class_id}, {issuer or "<kibocsato>"}.{GOOGLE_CLASS_SUFFIX} kellett')
    else:
        report.ok(f'google osztaly: {class_id}')
    class_issuer = class_id.split('.', 1)[0] if class_id else None
    if not object_id:
        report.hiba('google objektum: nincs azonosito a JWT-ben')
    elif class_issuer and not object_id.startswith(f'{class_issuer}.'):
        report.hiba('google objektum: az azonosito nem az osztaly kibocsatojaval kezdodik')
    elif object_class != class_id:
        report.hiba('google objektum: az objektum osztalya nem az osztaly')
    else:
        report.ok('google objektum: azonosito megvan, ugyanazzal a kibocsatoval, az osztalyhoz kotve')


def main(argv, stdin_text=None):
    report = Report()
    if argv:
        # never a link on the command line: it would stay in the shell history and the process list
        print('HIBA bemenet: a link a standard bemenetrol jon (python3 os-wallet-ellenor.py < linkek.txt), nem argumentumbol')
        return 1
    try:
        links = read_links(sys.stdin.read() if stdin_text is None else stdin_text)
        if not links:
            raise BadInput('nincs link a bemenetben')
        parsed = {platform: parse_link(url, platform) for platform, url in links.items()}
    except BadInput as e:
        print(f'HIBA bemenet: {e}')
        return 1
    try:
        for platform, (origin, prefix, _token) in parsed.items():
            status, _, _ = get(f'{origin}{prefix}/public/loyalty-wallet/{platform}/{FORGED_TOKEN}')
            if status == 404:
                report.ok(f'hamis {platform}-link: 404')
            else:
                report.hiba(f'hamis {platform}-link: {status}, 404 kellett (alairatlan linket is kiszolgal)')

        if 'apple' in parsed:
            origin, prefix, token = parsed['apple']
            status, headers, body = get(f'{origin}{prefix}/public/loyalty-wallet/apple/{token}')
            content_type = (headers.get('Content-Type') or '').split(';')[0].strip().lower()
            pass_json = None
            if status != 200:
                report.hiba(f'apple letoltes: {status}, 200 kellett')
            elif content_type != PKPASS:
                report.hiba(f'apple letoltes: Content-Type {content_type or "nincs"}, {PKPASS} kellett')
            else:
                pass_type, count, problems, pass_json = check_pkpass(body)
                for problem in problems:
                    report.hiba(f'apple letoltes: {problem}')
                if not problems:
                    report.ok(f'apple letoltes: 200 pkpass ({pass_type}, {count} fajl)')
            if pass_json is not None:
                check_web_service(report, origin, pass_json)
            else:
                report.nem_mert('apple webServiceURL, token es webszolgaltatas: a pass nem olvashato')

        if 'google' in parsed:
            origin, prefix, token = parsed['google']
            status, headers, _ = get(f'{origin}{prefix}/public/loyalty-wallet/google/{token}')
            location = headers.get('Location') or ''
            if status != 302:
                report.hiba(f'google mentes: {status}, 302 kellett')
            elif not location.startswith(GOOGLE_SAVE):
                report.hiba('google mentes: a Location nem a pay.google.com mentes-cime')
            else:
                try:
                    body = jwt_body(location)
                    _class_id, problems = check_google_jwt(body)
                except ValueError:
                    body, problems = None, ['a mentes-link JWT-je olvashatatlan']
                for problem in problems:
                    report.hiba(f'google mentes: {problem}')
                if not problems:
                    report.ok('google mentes: 302 pay.google.com, savetowallet')
                if body is not None:
                    check_google_ids(report, body)
            status, headers, _ = get(f'{origin}{prefix}/public/loyalty-wallet/logo.png')
            content_type = (headers.get('Content-Type') or '').split(';')[0].strip().lower()
            if status == 200 and content_type == 'image/png':
                report.ok('google programlogo: 200 image/png')
            else:
                report.hiba(f'google programlogo: {status} {content_type or "-"}, 200 image/png kellett')
    except (urllib.error.URLError, OSError) as e:
        report.hiba(f'a cim nem erheto el ({type(e).__name__})')
    for line in report.lines:
        print(line)
    return 1 if report.failed else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
