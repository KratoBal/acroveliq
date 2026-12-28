#!/usr/bin/python3 -I
"""naplo-szuro: the secret and personal data filter every log that leaves the host goes through (the no-command-line plan, point G; design
sheet v1, barracuda APPROVE and its three PR points).

  stdin: a container's log (stdout AND stderr, merged by the caller)   stdout: the same, with the listed shapes replaced

The gate's `app-log` and the host executor's `naplo` pipe `docker logs ... 2>&1` and `docker compose logs` through this BEFORE
anything is sent to the fleet. It is a list of KNOWN SHAPES, not a certificate: a secret of a shape not listed passes. The
second layer is the quarantine reader on the fleet's side (scripts/naplo-olvas.sh), which summarises the text inside an
<untrusted> envelope with its own secret check and a length limit.

WHAT IT REPLACES (a match becomes `[TITOK]`; the line stays, so the log still reads):
  - the value of an Authorization or Proxy-Authorization header, `Bearer <token>`, `Basic <token>`;
  - credentials in a URL (`scheme://user:password@host`), so also postgres://, redis://, amqp:// connection strings;
  - `name=value`, `name: value` and JSON `"name": "value"` (also the ESCAPED form `\\"name\\":\\"value\\"` of a JSON object
    inside a JSON string, as pino and others write it) where the name holds KEY, SECRET, TOKEN, PASSWORD, PASSWD, PASS,
    CREDENTIAL, DSN, COOKIE, SESSION, AUTH or SIGNATURE;
  - well known token prefixes: ghp_ gho_ ghu_ ghs_ ghr_, github_pat_, xox[abprs]-, sk-, sk_live_ pk_live_ rk_live_ and the _test
    forms, AKIA, AIza, a JWT (eyJ..eyJ..);
  - a PEM private-key block: the BEGIN line, and everything after it up to its END line (to the end of the input if there is none);
  - a gift card code of the shop (four groups of four, `XXXX-XXXX-XXXX-XXXX`): whoever has it can spend it;
  - any run of 32 or more hex digits or base64-like characters.
AND THE PERSONAL DATA THE SHOP'S TWO LOGS CARRY (card fdf05cc9; a match becomes `[ADAT]`). Medusa writes one JSON line per request
with the visitor's address and the whole URL, and its error lines hold the database's own text with the values in it:
  - an e-mail address, also with a percent-encoded `@`; a Hungarian phone number and any number written with a `+`; a Hungarian tax
    number, bank account number and IBAN;
  - a public IP address (a private, loopback, link-local or Tailscale one stays: it says which service did not answer);
  - the value of a URL parameter whose name is a search (`q`, `query`, `search`) or a personal field;
  - a quoted value whose name is a personal field (an e-mail, phone, address, city, postal code, company, tax number or a
    first/last/full/customer/recipient... name), and the unquoted `first_name: value` form for the names written with `_`;
  - in the text of an SQL statement every '...' literal, and in PostgreSQL's DETAIL the `Key (...)=(...)` and `Failing row contains
    (...)` values. A Medusa record id (`order_01...`) stays in both, and everywhere else: it is what a log line is looked up by.
THE EXEMPTIONS, and the holes they leave, said aloud: a UUID (8-4-4-4-12) and a 40-digit LOWER-case hex word (a git commit sha) are
kept, and so is each SHORT part of a path, because a log without commit ids, request ids and paths is of no use. A run that
starts with `/` is read as a path and cut at its `/`s: every part is judged on its own, so `/app/node_modules/pino/lib` stays
(every part is short) and `/password-reset/<a long token>` becomes `/password-reset/[TITOK]` (barracuda, point G review 2). A
`/`-led run that holds a `+` or an `=` is not a path but base64 and goes whole.
**Holes in the personal rules: a name or an address in free text, under a bare `name`, or in the unquoted `city: value` form; a phone
number with neither 06, 36 nor `+` in front; a gift card code typed without its dashes or in lower case. A browser's user agent and the
record ids are kept on purpose; a cart id is also what the shop's public API reads that cart by.**
**Holes in the secret rules: several services issue API keys that are exactly 40 hex digits, and one of those with no name in front of it passes (with
a name it is caught by the name rule); a base64 value that starts with `/` and has `/`s inside it so that every part is under 32
characters passes too (about one random base64 value in sixty-four starts with `/`, and then it must also split that way).**
They are not made narrower here: the quarantine reader is the second layer.

FAIL CLOSED: output is written only when the whole input was filtered. An error, an input over the limit, anything unexpected:
exit 3, nothing on stdout. A line is cut at 16 KiB BEFORE any pattern runs (the cost of the patterns must not depend on how long an outsider's line is), and at
2000 characters after (`[...]`), the output at 256 KiB: the OLDEST lines go, a first line says so (a shop request is a 500 byte line, so
256 KiB is about 600 of them, and the question is nearly always about the newest). The name pattern starts only at the first character of a name, the
URL one at the `://`: tried from every character, a long run of name characters costs the square of its length. The last
line of the output is `# szurve: <N> elem` (how many replacements it made), so a reader sees whether there was anything.

Exit: 0 filtered; 3 failed (nothing on stdout). Python 3, stdlib only.
"""
import ipaddress
import re
import sys

REPL = '[TITOK]'
PERSONAL = '[ADAT]'
MAX_INPUT = 4 * 1024 * 1024
MAX_OUTPUT = 256 * 1024
MAX_LINE = 2000
PRE_CUT = 16 * 1024

_Q = r'(?:\\+["\']|["\'])'  # a quote, plain or escaped any number of times (a JSON object inside a JSON string)
# a whole name, taken only from its first character: tried from every character, a 16 KiB run of them cost 0.2 s (and the scheme of
# URL_CREDS, tried the same way, 0.7 s: it starts at the `://` now)
_NAME = (r'(?<![A-Za-z0-9_.-])(?=[A-Za-z0-9_.-]*?(?:key|secret|token|passw(?:or)?d|passwd|pass|credential|dsn|cookie|session|auth|signature))'
         r'[A-Za-z0-9_.-]+')

# an Authorization header: the rest of the value up to a quote that closes it, or the end of the line
HEADER = re.compile(r'(?i)((?:proxy-)?authorization' + _Q + r'?\s*[:=]\s*' + _Q + r'?)([^"\'\\\n]+)')
SCHEME = re.compile(r'(?i)\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{8,}')
URL_CREDS = re.compile(r'(://)[^\s/:"\'\\]*:[^\s/"\'\\]+@')  # to the LAST `@`: a user name can be an e-mail address, a password can hold one
NAMED_QUOTED = re.compile(r'(?i)(' + _NAME + r')(' + _Q + r')?(\s*[:=]\s*)(' + _Q + r')(.*?)(' + _Q + r')')
NAMED_BARE = re.compile(r'(?i)(' + _NAME + r')(' + _Q + r')?(\s*[:=]\s*)(?!' + _Q + r')(?!\[TITOK\])([^\s,;&}\]"\'\\]+)')
PREFIXES = re.compile(
    r'\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bsk-[A-Za-z0-9_-]{16,}'
    r'|\b[spr]k_(?:live|test)_[A-Za-z0-9]{10,}|\bAKIA[0-9A-Z]{16}|\bAIza[0-9A-Za-z_-]{30,}'
    r'|\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*'
)
PEM_BEGIN = re.compile(r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----')
PEM_END = re.compile(r'-----END [A-Z0-9 ]*PRIVATE KEY-----')
LONG = re.compile(r'(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{32,}={0,2}')  # an `=` on either side does not shield it: `?sig=<a long value>`
UUID = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
SHA40 = re.compile(r'^[0-9a-f]{40}$')
# a Medusa record id: a lower-case prefix and a ULID (26 Crockford base32 characters, the first one 0 until the year 3084)
RECORD_ID = re.compile(r'^[a-z]{2,16}(?:_[a-z]{2,8})?_0[0-9A-HJKMNP-TV-Z]{25}$')
_CROCKFORD4 = r'[0-9A-HJKMNP-TV-Z]{4}'
GIFT_CARD = re.compile(r'(?<![A-Za-z0-9-])' + _CROCKFORD4 + r'(?:-' + _CROCKFORD4 + r'){3}(?![A-Za-z0-9-])')

# ---- personal data ----
# names that mean a person's data even with no quotes around the value (nobody writes `first_name:` in prose)
_P_COMPOUND = (r'(?:first|last|full|customer|recipient|contact|buyer|guest|sender|billing|shipping|company)[_-]?name'
               r'|(?:tax|vat)[_-]?(?:number|id)|(?:postal|zip)[_-]?code|phone[_-]?number|address[_-]?(?:line[_-]?)?[12]')
_P_SIMPLE = r'e-?mail(?:[_-]?address)?|(?:tele)?phone|telefon(?:szam)?|mobile|address|line[12]|street|city|province|company|recipient|adoszam|irsz|iban|bank[_-]?account'
_P_LEAD = r'(?<![A-Za-z0-9])(?:customer|billing|shipping|recipient|contact|buyer|guest)?[_-]?'
P_QUOTED = re.compile(r'(?i)(' + _P_LEAD + r'(?:' + _P_COMPOUND + '|' + _P_SIMPLE + r')(?:' + _Q + r')?\s*[:=]\s*)(\\*["\'])(.*?)((?<!\\)\2|$)')
P_BARE = re.compile(r'(?i)(' + _P_LEAD + r'(?:' + _P_COMPOUND + r')(?:' + _Q + r')?\s*[:=]\s*)(?![\s\[{"\'\\]|(?:null|undefined|true|false)\b)([^,;&}\])"\'\\]+)')
P_PARAM = re.compile(r'([?&])([^=&\s"\'\\?]{1,64})=([^&\s"\'\\#]+)')
BRACKET = re.compile(r'%5[BbDd]')
P_PARAM_NAME = re.compile(r'(?i)^(?:q|query|search)(?:\[|$)|(?<![A-Za-z0-9])(?:' + _P_COMPOUND + '|' + _P_SIMPLE + r')(?![A-Za-z0-9])')
# from the `@` on; what is before it is walked back by hand (a pattern that starts at the local part tries it from every character)
EMAIL_AT = re.compile(r'(?:@|%(?:25){0,2}40)(?:[\w-]{1,63}\.){1,8}[A-Za-z]{2,24}(?![A-Za-z])')
EMAIL_LOCAL = re.compile(r"[\w.%+'-]")
SQL = re.compile(r'(?i)\b(?:insert\s+into\s|update\s+\S{1,80}\s+set\s|delete\s+from\s|values\s*\(|where\s+\S{1,80}\s*(?:=|<>|in|i?like)[\s(])')
SQL_LITERAL = re.compile(r"'((?:[^'\\]|''|\\.)*)(?:'|$)")
PG_KEY = re.compile(r'(Key \([^=\n]{1,200}\)=\()([^)]*)')
PG_ROW = re.compile(r'(Failing row contains \()(?:.*?)(\)\.(?=["\'\\]|\s*$)|$)')
_SEP = r'(?:[ ()/.-]|%20){0,3}'
PHONE = re.compile(r'(?<![\w.+-])(?:(?:(?:\+|%2[Bb]|00)36|06)' + _SEP + r'[1-9](?:' + _SEP + r'\d){7,8}|(?:\+|%2[Bb])[1-9](?:' + _SEP + r'\d){7,13}|36(?:1\d{7}|[2-9]\d{7,8}))(?!\d)')
HU_NUMBERS = re.compile(r'(?<![\w-])(?:\d{8}-\d-\d{2}|\d{8}-\d{8}(?:-\d{8})?|HU\d{2}(?: ?\d{4}){6})(?![\w-])')
IPV4 = re.compile(r'(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w]|\.\d)')
IPV6 = re.compile(r'(?<![\w:.])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\w:])')
OWN_NETS = [ipaddress.ip_network(n) for n in ('0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
                                             '192.168.0.0/16', '::/127', 'fc00::/7', 'fe80::/10')]


class Failed(Exception):
    pass


def _long_part(part, counter):
    """One run or one part of a path: kept if short, a UUID or a commit sha; otherwise replaced."""
    if len(part) < 32 or UUID.match(part) or SHA40.match(part) or RECORD_ID.match(part):
        return part
    counter[0] += 1
    return REPL


def _long_run(m, counter):
    run = m.group(0)
    # a run led by `/` is a path unless it holds a character only base64 has: cut at the `/`s, judge each part on its own
    if run.startswith('/') and '+' not in run and '=' not in run:
        return '/'.join(_long_part(part, counter) for part in run.split('/'))
    if UUID.match(run) or SHA40.match(run) or RECORD_ID.match(run):
        return run
    counter[0] += 1
    return REPL


def _emails(line, counter):
    out, done = [], 0
    for m in EMAIL_AT.finditer(line):
        start = m.start()
        while start > done and EMAIL_LOCAL.match(line, start - 1):
            start -= 1
        if start == m.start():
            continue  # nothing before the `@`: a package name (`@medusajs/...`), not an address
        counter[0] += 1
        out += [line[done:start], PERSONAL]
        done = m.end()
    return ''.join(out) + line[done:]


def _is_address(text):
    try:
        return ipaddress.ip_address(text)
    except ValueError:
        return None


def _public_ip(m, counter):
    """A visitor's address goes, a machine's own stays; `131.0.0.0` is a browser's version, `12:34:56` is a time."""
    ip = _is_address(m.group(0))
    if ip is None or m.group(0).endswith('.0.0.0') or any(ip in net for net in OWN_NETS if net.version == ip.version):
        return m.group(0)
    counter[0] += 1
    return PERSONAL


def filter_personal(line, counter):
    """The personal shapes that come with a name or a structure around them (the rest: `filter_line`)."""
    def value(m, head, body, end=''):
        # nothing to hide: an empty value, one that is already replaced, a record id, and the address a connection failed on
        if not body.strip() or body in (REPL, PERSONAL) or RECORD_ID.match(body) or _is_address(body):
            return m.group(0)
        counter[0] += 1
        return head + PERSONAL + end

    sql = SQL.search(line)
    if sql:
        line = line[:sql.start()] + SQL_LITERAL.sub(lambda m: value(m, "'", m.group(1), "'"), line[sql.start():])
    line = PG_KEY.sub(lambda m: value(m, m.group(1), m.group(2)), line)
    line = PG_ROW.sub(lambda m: value(m, m.group(1), 'row', m.group(2)), line)
    line = P_PARAM.sub(lambda m: value(m, m.group(1) + m.group(2) + '=', m.group(3)) if P_PARAM_NAME.search(BRACKET.sub('[', m.group(2))) else m.group(0), line)
    line = P_QUOTED.sub(lambda m: value(m, m.group(1) + m.group(2), m.group(3), m.group(4)), line)
    return P_BARE.sub(lambda m: value(m, m.group(1), m.group(2)), line)


def filter_line(line, counter):
    """One line, every shape; `counter[0]` counts the replacements."""
    def sub(rx, repl, text):
        out, n = rx.subn(repl, text)
        counter[0] += n
        return out

    line = sub(HEADER, lambda m: m.group(1) + REPL, line)
    line = sub(SCHEME, lambda m: m.group(1) + m.group(2) + REPL, line)
    line = sub(URL_CREDS, lambda m: m.group(1) + REPL + '@', line)
    line = sub(NAMED_QUOTED, lambda m: m.group(1) + (m.group(2) or '') + m.group(3) + m.group(4) + REPL + m.group(6), line)
    line = sub(NAMED_BARE, lambda m: m.group(1) + (m.group(2) or '') + m.group(3) + REPL, line)
    line = filter_personal(line, counter)
    line = _emails(line, counter)  # before the long run: a long local part must not leave its domain behind
    line = sub(GIFT_CARD, REPL, line)
    line = sub(PREFIXES, REPL, line)
    line = LONG.sub(lambda m: _long_run(m, counter), line)
    line = sub(PHONE, PERSONAL, line)
    line = sub(HU_NUMBERS, PERSONAL, line)
    line = IPV4.sub(lambda m: _public_ip(m, counter), line)
    return IPV6.sub(lambda m: _public_ip(m, counter), line)


def filter_text(text):
    """The whole log. Returns (filtered text, number of replacements). Raises Failed rather than returning anything partial."""
    if len(text) > MAX_INPUT:
        raise Failed('input over the limit')
    counter = [0]
    out, in_pem = [], False
    for raw in text.split('\n'):
        if in_pem:
            if PEM_END.search(raw):
                in_pem = False
            continue
        if PEM_BEGIN.search(raw):
            counter[0] += 1
            out_line = PEM_BEGIN.split(raw)[0] + REPL
            in_pem = not PEM_END.search(raw)
        else:
            if len(raw) > PRE_CUT:
                raw = raw[:PRE_CUT] + '[...]'
            out_line = filter_line(raw, counter)
        if len(out_line) > MAX_LINE:
            out_line = out_line[:MAX_LINE] + '[...]'
        out.append(out_line)
    while out and out[-1] == '':
        out.pop()
    # over the output limit the NEWEST lines stay
    size, first = 0, len(out)
    while first and size + len(out[first - 1]) + 1 <= MAX_OUTPUT:
        first -= 1
        size += len(out[first]) + 1
    if first:
        out = [f'# levagva: a kimenet elerte a 256 KiB-ot, a legregebbi {first} sor kimaradt'] + out[first:]
    out.append(f'# szurve: {counter[0]} elem')
    return '\n'.join(out) + '\n', counter[0]


def main():
    try:
        data = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(data) > MAX_INPUT:
            raise Failed('input over the limit')
        text, _ = filter_text(data.decode('utf-8', 'replace'))
    except Exception as e:  # anything at all: nothing goes out
        print(f'naplo-szuro: {e.__class__.__name__}: a naplot nem adom ki', file=sys.stderr)
        return 3
    sys.stdout.write(text)
    sys.stdout.flush()
    return 0


if __name__ == '__main__':
    sys.exit(main())
