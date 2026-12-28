#!/usr/bin/env python3
# Guard for scripts/host/naplo-szuro.py (the no-command-line plan, point G; barracuda APPROVE and its three PR points).
# WHAT TURNS THIS RED:
#   - a secret shape the filter lists getting through (a header, a bearer, a URL credential, a named value in the plain, the
#     JSON and the ESCAPED-JSON form, a known token prefix, a JWT, a PEM block, a long run);
#   - a thing a log needs being thrown away (a commit sha, a UUID, an absolute path, a timestamp, a short hex word, an
#     error text that says "token expired" with no value);
#   - the filter releasing anything when it fails (an input over the limit: exit 3 and an EMPTY stdout);
#   - a line over 2000 characters or an output over 256 KiB getting out whole;
#   - the replacement count line missing or wrong;
#   - a buyer's data in the shapes of the shop's two logs getting through (card fdf05cc9), or a record id, an own address, a
#     version or a time being taken for one; the NEWEST lines being the ones dropped over the output limit.
# Every person, address and number below is made up.
# The secrets are ASSEMBLED HERE at run time from short pieces: a literal token in this file would be what the repository's own
# secret scan stops, and no test sample is a real credential.
import importlib.util
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PROGRAM = os.path.join(HERE, '..', 'host', 'naplo-szuro.py')
spec = importlib.util.spec_from_file_location('naplo_szuro', PROGRAM)
ns = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ns)

fails = 0


def check(name, want, got):
    global fails
    ok = want == got
    fails += 0 if ok else 1
    print('  [%s] %s%s' % ('PASS' if ok else 'FAIL', name, '' if ok else ' (got %r, want %r)' % (got, want)))


def tail(n, seed='Xk3Qz9'):
    """n characters of a made-up token body."""
    return (seed * (n // len(seed) + 1))[:n]


def run(text):
    """The text through the filter; returns (filtered body without the count line, the count)."""
    out, n = ns.filter_text(text)
    lines = out.rstrip('\n').split('\n')
    assert lines[-1].startswith('# szurve: '), lines[-1]
    return '\n'.join(lines[:-1]), int(lines[-1].split(': ')[1].split()[0])


def gone(secret, text):
    body, n = run(text)
    return secret not in body and '[TITOK]' in body and n >= 1


try:
    print('the listed shapes are replaced, and the line stays')
    t = tail(40)
    check('an Authorization header', True, gone(t, f'GET /x authorization: Bearer {t} 200'))
    check('a Proxy-Authorization header', True, gone(t, f'Proxy-Authorization: Basic {t}'))
    digest = 'Authorization: Digest username=mary realm=api response=' + tail(32, 'ab12')
    body, n = run('req ' + digest + ' ok')
    check('a header with another scheme (Digest): the WHOLE value goes, not only its first word', True, 'response=' not in body and 'mary' not in body and n >= 1)
    check('the header\'s name and the line around it remain', 'GET /x Authorization: [TITOK]', run(f'GET /x Authorization: {t}')[0])
    check('a bearer token in prose', True, gone(t, f'sent bearer {t} to upstream'))
    check('a basic token in prose', True, gone(t, f'sent Basic {t} to upstream'))
    check('URL credentials', 'connect postgres://[TITOK]@db:5432/x ok', run(f'connect postgres://app:{t}@db:5432/x ok')[0])
    check('URL credentials after a scheme glued to a name', 'x_postgres://[TITOK]@db/x', run(f'x_postgres://app:{t}@db/x')[0])
    check('URL credentials with an @ in the user name and in the password', 'smtp://[TITOK]@mail:25', run('smtp://bolt@ex.hu:pw1@pw2@mail:25')[0])
    check('a redis URL with a password and no user', 'redis://[TITOK]@cache:6379/0', run('redis://:hunter2pw@cache:6379/0')[0])
    check('a URL with no host name and no credentials stays', ('listening on http://:9000/x and http://:::9000', 0), run('listening on http://:9000/x and http://:::9000'))
    check('an amqp URL', True, gone(t, f'amqp://guest:{t}@mq/'))
    for name in ('API_KEY', 'apiKey', 'client_secret', 'ACCESS_TOKEN', 'password', 'DB_PASSWD', 'db_pass', 'credentials', 'DATABASE_DSN',
                 'cookie', 'sessionId', 'Auth', 'x-signature'):
        check(f'name=value with {name}', True, gone('s3cretvalue1', f'{name}=s3cretvalue1 next'))
        check(f'name: value with {name}', True, gone('s3cretvalue1', f'{name}: s3cretvalue1 next'))
    check('JSON "name": "value"', 'ok {"user":"a","token":"[TITOK]","n":1}', run('ok {"user":"a","token":"s3cretvalue1","n":1}')[0])
    check('a quoted value with spaces', "msg password='two words here' end", run("msg password='two words here' end")[0].replace('[TITOK]', 'two words here'))
    print('the ESCAPED JSON form (a JSON object inside a JSON string, as pino writes it)')
    esc = '{"msg":"{\\"token\\":\\"s3cretvalue1\\",\\"ok\\":true}"}'
    body, n = run(esc)
    check('escaped quotes: the value is gone', True, 's3cretvalue1' not in body and n >= 1)
    check('escaped quotes: the structure around it stays', True, '\\"ok\\":true' in body and body.startswith('{"msg":"'))
    esc2 = '{"msg":"{\\\\\\"password\\\\\\":\\\\\\"s3cretvalue1\\\\\\"}"}'  # escaped twice
    check('twice-escaped quotes', True, 's3cretvalue1' not in run(esc2)[0])
    check('an escaped header inside JSON', True, gone(t, '{"req":"{\\"authorization\\":\\"Bearer %s\\"}"}' % t))
    print('the known prefixes, a JWT, a PEM block, long runs')
    for label, secret in (('ghp', 'gh' + 'p_' + tail(36)), ('gho', 'gh' + 'o_' + tail(36)), ('ghs', 'gh' + 's_' + tail(36)),
                          ('github_pat', 'github' + '_pat_' + tail(40)), ('slack', 'xox' + 'b-' + tail(24, '1234-ab')),
                          ('sk-', 's' + 'k-' + tail(30)), ('sk_live', 's' + 'k_live_' + tail(24)), ('pk_live', 'p' + 'k_live_' + tail(24)),
                          ('rk_test', 'r' + 'k_test_' + tail(24)), ('aws', 'AK' + 'IA' + tail(16, 'ABCD1234')), ('google', 'AI' + 'za' + tail(35)),
                          ('jwt', 'ey' + 'J' + tail(20) + '.ey' + 'J' + tail(20) + '.' + tail(20))):
        check('prefix ' + label, True, gone(secret, f'token seen {secret} here'))
    pem = '-----BEGIN ' + 'RSA PRIVATE KEY-----'
    end = '-----END ' + 'RSA PRIVATE KEY-----'
    body, n = run(f'before\n{pem}\n{tail(60)}\n{tail(60, "Zq")}\n{end}\nafter')
    check('a PEM block is one [TITOK] line, the lines around stay', ['before', '[TITOK]', 'after'], body.split('\n'))
    check('a PEM block without its END swallows the rest (fail closed)', ['before', '[TITOK]'], run(f'before\n{pem}\n{tail(60)}\nmore\n')[0].split('\n'))
    check('a long hex run (not 40 lower-case)', True, gone('ab12' * 9, 'hash ' + 'ab12' * 9 + ' done'))
    check('a long upper-case 40 hex word is NOT the commit exemption', True, gone('AB12' * 10, 'x ' + 'AB12' * 10 + ' y'))
    check('a 64 hex run', True, gone('0f' * 32, 'sha256 ' + '0f' * 32))
    check('a long base64-like run', True, gone(tail(44, 'aB9+/x'), 'blob ' + tail(44, 'aB9+/x') + ' end'))

    for name in ('sig', 'state', 'jegy', 'fbclid', 'gclid'):
        check(f'a long value after an = goes, whatever its name: {name}', f'/x?{name}=[TITOK]&n=1', run(f'/x?{name}=' + '0f' * 32 + '&n=1')[0])
    check('a long run with an = and more text after it', 'x [TITOK]b y', run('x ' + tail(40, 'aB9x') + '=b y')[0])
    check('a base64 run with its == and text right after', 'x [TITOK]z y', run('x ' + tail(40, 'aB9x') + '==z y')[0])
    check('what is kept is kept after an = too', ('sha=' + 'a1b2c3d4e5' * 4 + ' id=3f2504e0-4f89-41d3-9a0c-0305e82c3301 --config=/app/node_modules/some-package/lib/nested/file', 0),
          run('sha=' + 'a1b2c3d4e5' * 4 + ' id=3f2504e0-4f89-41d3-9a0c-0305e82c3301 --config=/app/node_modules/some-package/lib/nested/file'))
    check('a secret name longer than 64 characters on either side of the word', True, gone('s3cretvalue1', 'a' * 70 + '_token_' + 'b' * 70 + '=s3cretvalue1 next'))
    check('a name after another assignment', True, gone('s3cretvalue1', 'a=b=token=s3cretvalue1 next'))

    print('what a log needs stays')
    keep = [
        ('a commit sha (40 lower-case hex)', 'deploy of ' + 'a1b2c3d4e5' * 4 + ' finished'),
        ('a UUID', 'request 3f2504e0-4f89-41d3-9a0c-0305e82c3301 ok'),
        ('an absolute path', 'at /app/node_modules/some-package/lib/deeply/nested/module/file loaded'),
        ('an ISO timestamp', '2026-10-19T14:48:53.123456789Z start'),
        ('a short hex word', 'id 3f2504e0 ok'),
        ('an error text with the word token and no value', 'Error: token expired, please sign in again'),
        ('a status line', 'HTTP/1.1 401 Unauthorized'),
        ('the word password in prose', 'the password field is required'),
        ('an image reference', 'pulled levelkozvetito:local sha256 is not shown'),
    ]
    for label, text in keep:
        check(label, (text, 0), run(text))

    print('the hole, said aloud: a 40-hex API key with no name in front of it passes (the exemption is for commit ids)')
    bare = 'cafe0123' * 5
    check('a bare 40-digit lower-case hex word is kept', True, bare in run('x ' + bare + ' y')[0])
    check('the same word with a name in front of it is caught by the name rule', True, gone(bare, 'api_key=' + bare))

    print('a path with a token in it is not a path (barracuda, point G review 2, point 1)')
    tok = tail(44, 'Qw3Zk9')
    for label, text in (('a password-reset URL path', f'GET /password-reset/{tok} 200'), ('an invite path', f'POST /invite/{tok}'),
                        ('a webhook path', f'POST /webhook/{tok} 204'), ('a signed-URL path', f'GET /files/signed/{tok}?x=1')):
        body, n = run(text)
        check(label + ': the token goes, the route stays', True, tok not in body and '[TITOK]' in body and n >= 1)
    check('the route text itself stays', 'GET /password-reset/[TITOK] 200', run(f'GET /password-reset/{tok} 200')[0])
    b64 = '/' + tail(43, 'aB9x')
    check('a base64 value that starts with / and has no / inside', True, gone(b64[1:], 'blob ' + b64 + ' end'))
    # split by the / into parts under 32 characters: as a path it would stay, the + says it is base64
    b64p = '/' + tail(14, 'aB9x') + '/' + tail(10, 'Zk') + '+' + tail(15, 'Mq')
    check('a /-led run with a plus is base64, not a path: it goes whole even when its parts are short', True, gone(tail(14, 'aB9x'), 'blob ' + b64p + ' end'))
    check('a long absolute path of short parts stays', 'at /app/node_modules/some-package/lib/deeply/nested/module/file loaded',
          run('at /app/node_modules/some-package/lib/deeply/nested/module/file loaded')[0])
    check('a path part that IS long (32+) goes, its short neighbours stay', 'GET /api/[TITOK]/items', run('GET /api/' + tail(40, 'Mn4pQ') + '/items')[0])
    print('the hole, said aloud: a /-led base64 value split by / into parts under 32 characters passes (and so would a path of such parts)')
    split_b64 = '/' + tail(20, 'Aa1Bb2') + '/' + tail(22, 'Cc3Dd4')
    check('such a value stays (about one random base64 value in 64 starts with /, and it must also split this way)', True, split_b64 in run('v ' + split_b64 + ' e')[0])

    print('a long line costs a bounded time (barracuda, point G review 2, point 2)')
    for label, line in (('1 MiB of token=\" pieces', 'token="' * 150000), ('1 MiB of escaped name pieces', '"key\\":\\"' * 116000),
                        ('1 MiB of @ pieces', 'a@a.' * 270000), ('1 MiB of digits and dashes', '06-1 ' * 210000), ('1 MiB of open SQL literals', "insert into x '" * 70000),
                        ('1 MiB of query names', '&q=' * 350000), ('1 MiB of one name character', 'a' * (1 << 20)), ('1 MiB of ab- pieces', 'ab-' * 350000), ('1 MiB of /a pieces', '/a' * 500000)):
        started = time.monotonic()
        body, n = run(line)
        elapsed = time.monotonic() - started
        check(label + ' is filtered in under 3 s (measured: see the run), and cut', [True, True], [elapsed < 3.0, len(body) <= 2005])
    started = time.monotonic()
    ns.filter_text('x' * (ns.MAX_INPUT - 10))
    check('a 4 MiB line of one name character, the input limit, is filtered in under 3 s', True, time.monotonic() - started < 3.0)
    check('the line is cut at 16 KiB before the patterns', True, ns.PRE_CUT == 16 * 1024)
    # a whole input of lines built to be slow: before, one such line cost 0.9 s, so 4 MiB of them more than three minutes; now about 1.5 s here
    for piece in ('a.', 'billing-', '7K3M-QX9P-2ZRT-H4BW', 'key.'):
        started = time.monotonic()
        ns.filter_text('\n'.join([(piece * 8192)[:16383]] * 64))
        check(f'1 MiB of 16 KiB lines of {piece} is filtered in under 8 s', True, time.monotonic() - started < 8.0)
    # a secret that sits within the first 16 KiB of a very long line is still caught
    check('a secret near the start of a 1 MiB line is still caught', True, gone(tail(20, 'Ss9'), 'password=' + tail(20, 'Ss9') + ' ' + 'z ' * 500000))

    print('the shop (card fdf05cc9): a request line of Medusa in production (its express-loader.js, field by field)')
    ULID = '01KDJ3ZV8Q4M7T2N5R9W1XYABC'

    def request(path, ip='84.2.33.44', referrer='-'):
        return ('{"level":"http","client_ip":"%s","request_id":"-","http_version":"1.1","method":"GET","path":"%s","status":200,'
                '"response_size":"512","request_size":0,"duration":12.4,"referrer":"%s","user_agent":"Mozilla/5.0 (X11; Linux x86_64) '
                'Chrome/131.0.0.0 Safari/537.36","timestamp":"2026-12-28T07:00:00.000Z"}' % (ip, path, referrer))

    def path_of(path):
        return run(request(path, ip='10.0.1.7'))[0].split('"path":"')[1].split('"')[0]

    check('the visitor\'s address goes, everything else on the line stays', (request('/store/products?limit=12', ip='[ADAT]'), 1), run(request('/store/products?limit=12')))
    check('an IPv6 visitor too', (request('/x', ip='[ADAT]'), 1), run(request('/x', ip='2a02:ab88:1234:5600:1c2d:3e4f:5a6b:7c8d')))
    check('a short IPv6 and an IPv4 written as IPv6', 'a [ADAT] b ::ffff:[ADAT] c', run('a 2a02:ab88::5 b ::ffff:84.2.33.44 c')[0])
    for ip in ('10.0.1.7', '172.18.0.4', '192.168.1.2', '127.0.0.1', '100.88.199.87', '::1', 'fd00::12'):
        check('an own address stays: ' + ip, (request('/x', ip=ip), 0), run(request('/x', ip=ip)))
    for label, path, want in (
        ('a customer search', '/admin/customers?q=Minta+Anna&limit=20', '/admin/customers?q=[ADAT]&limit=20'),
        ('a percent-encoded accented search', '/admin/orders?limit=5&q=Pr%C3%B3ba%20B%C3%A9la', '/admin/orders?limit=5&q=[ADAT]'),
        ('a pickup point search (the buyer\'s town and street)', '/store/gls/pickup-points?q=1117+Budapest', '/store/gls/pickup-points?q=[ADAT]'),
        ('a tax number lookup', '/store/tax-lookup?tax_number=12345678-1-42', '/store/tax-lookup?tax_number=[ADAT]'),
        ('an e-mail filter', '/admin/customers?email=anna%40example.com', '/admin/customers?email=[ADAT]'),
        ('a bracketed filter', '/admin/customers?email[$ilike]=anna&offset=0', '/admin/customers?email[$ilike]=[ADAT]&offset=0'),
        ('a nested, percent-encoded filter', '/admin/x?filters%5Blast_name%5D=Minta', '/admin/x?filters%5Blast_name%5D=[ADAT]'),
        ('an e-mail inside a path', '/admin/x/anna@example.com/y', '/admin/x/[ADAT]/y'),
        ('a reset link', '/hu/uj-jelszo?token=abc123def456', '/hu/uj-jelszo?token=[TITOK]'),
    ):
        check(label, want, path_of(path))
    link = tail(118, 'eyJvIjoib3Jk') + '.' + tail(43, 'aB3_dE5-gH')
    check('the payment link: both halves of its token go (and the short word after them)', '/store/order-payment/[TITOK].[TITOK]', path_of(f'/store/order-payment/{link}/session'))
    check('the payment link in a referrer', True, tail(30, 'eyJvIjoib3Jk') not in run(request('/x', referrer=f'https://shop.acropora.hu/hu/rendeles-fizetese/{link}'))[0])
    check('the storefront\'s order view signature: the order stays, the signature goes', f'v 1798441335.order_{ULID}.[TITOK]', run(f'v 1798441335.order_{ULID}.' + '0f' * 32)[0])
    check('Stripe\'s client secret and webhook secret', "a: '[TITOK]', b: '[TITOK]'",
          run("a: 'pi_" + tail(24, '3Qa') + '_sec' + 'ret_' + tail(25, 'Zy9') + "', b: 'wh" + 'sec_' + tail(32, 'k2M') + "'")[0])

    print('a record id is what a log line is looked up by')
    for prefix in ('order', 'cart', 'cus', 'pay', 'pay_col', 'payses', 'variant', 'ordli', 'cuaddr', 'prod'):
        check('a Medusa id stays: ' + prefix, (f'Order {prefix}_{ULID}: the mail waits', 0), run(f'Order {prefix}_{ULID}: the mail waits'))
    check('and as a part of a path', (f'/admin/orders/order_{ULID}/fulfillments', 0), run(f'/admin/orders/order_{ULID}/fulfillments'))
    for label, near in (('one character more', f'order_{ULID}Z'), ('an upper-case prefix', f'ORDER_{ULID}'), ('not a ULID\'s first digit', 'order_7' + ULID[1:]),
                        ('a letter a ULID does not have', 'order_' + ULID[:-1] + 'U')):
        check('not a record id, so a long run: ' + label, 'x [TITOK] y', run(f'x {near} y')[0])

    print('the error lines: the database\'s own words, with the values in them (the shape is the output of Medusa\'s own logger)')
    check('a unique violation as Medusa words it', 'Customer with email: [ADAT], has_account: true, already exists.', run('Customer with email: anna.minta@example.com, has_account: true, already exists.')[0])
    check('its unquoted names', 'Customer address with first_name: [ADAT], postal_code: [ADAT], already exists.',
          run('Customer address with first_name: Anna Zsófia, postal_code: 1117, already exists.')[0])
    sql = ('{"level":"error","message":"insert into \\"customer_address\\" (\\"id\\", \\"first_name\\", \\"phone\\") values (\'cuaddr_' + ULID +
           '\', \'O\'\'Minta Anna\', \'201112233\', NULL, true) - value too long for type character varying(10)","timestamp":"2026-12-28 08:07:03"}')
    check('an SQL statement: every literal goes, the record id, the columns and the reason stay',
          sql.replace("O''Minta Anna", '[ADAT]').replace('201112233', '[ADAT]'), run(sql)[0])
    check('an update and a select', "update \"cart\" set \"x\" = '[ADAT]' where \"id\" = 'cart_%s'" % ULID, run("update \"cart\" set \"x\" = 'Minta utca 1.' where \"id\" = 'cart_%s'" % ULID)[0])
    check('a select\'s condition', "select * from \"customer\" where \"last_name\" = '[ADAT]' limit 1", run("select * from \"customer\" where \"last_name\" = 'Minta' limit 1")[0])
    check('a literal that never closes goes to the end of the line', "insert into t values ('[ADAT]'", run("insert into t values ('Minta Anna, Budapest")[0])
    check('quotes outside an SQL statement stay', ("Cannot find module './x' from 'y'", 0), run("Cannot find module './x' from 'y'"))
    row = '{"cause":"Error: null value {\\n  detail: \'Failing row contains (cus_%s, Anna (Zs), Minta, 201112233).\',\\n  code: \'23502\'\\n}","level":"error"}' % ULID
    check('a failing row goes whole, what follows it stays', row.replace("(cus_%s, Anna (Zs), Minta, 201112233)" % ULID, '([ADAT])'), run(row)[0])
    check('a failing row cut in the middle', 'Failing row contains ([ADAT]', run('Failing row contains (cus_1, Anna, Min')[0])
    check('a duplicate key\'s values', 'Key (last_name, phone)=([ADAT]) already exists.', run('Key (last_name, phone)=(Minta, 201112233) already exists.')[0])
    check('a duplicate key that is a record id stays', (f'Key (order_id)=(order_{ULID}) is not present', 0), run(f'Key (order_id)=(order_{ULID}) is not present'))

    check('a cart id and an order id stay as the value of a parameter', (f'/x?cart_id=cart_{ULID}&order=order_{ULID}', 0), run(f'/x?cart_id=cart_{ULID}&order=order_{ULID}'))

    print('an object printed with its fields, plain, JSON and escaped JSON')
    check('node\'s own print', "  phone: '[ADAT]', address_1: '[ADAT]', customer_id: 'cus_1',", run("  phone: '201112233', address_1: 'Minta utca 1.', customer_id: 'cus_1',")[0])
    check('Stripe\'s address', "address: { line1: '[ADAT]', line2: '', postal_code: '[ADAT]' }", run("address: { line1: 'Minta utca 1.', line2: '', postal_code: '1117' }")[0])
    check('JSON, camel case, a quote inside the value', '{"firstName":"[ADAT]","city":"[ADAT]","n":1}', run('{"firstName":"An\\"na","city":"Budapest","n":1}')[0])
    check('escaped JSON', '{"m":"{\\"last_name\\":\\"[ADAT]\\",\\"ok\\":true}"}', run('{"m":"{\\"last_name\\":\\"Minta\\",\\"ok\\":true}"}')[0])
    check('a value cut in the middle', 'shipping_address.company="[ADAT]', run('shipping_address.company="Minta Kf')[0])
    check('an empty or missing value is not a replacement', ('{"phone":"","city":null,"first_name":null}', 0), run('{"phone":"","city":null,"first_name":null}'))

    print('numbers of a person, wherever they stand')
    for number in ('+36 20 111 2233', '+36201112233', '%2B36201112233', '06 20 111 2233', '06-1-222-3344', '0620/1112233', '(06 30) 111-2233'[1:], '0036 20 111 2233',
                   '36201112233', '+43 660 1234567', '12345678-1-42', '11111111-22222222', '11111111-22222222-33333333', 'HU42117730161111101800000000',
                   'HU42 1177 3016 1111 1018 0000 0000'):
        check('goes: ' + number, 'x [ADAT] y', run(f'x {number} y')[0])
    for mail in ('anna@example.com', 'anna.minta+bolt@mail.example.co.uk', 'anna%40example.com', 'anna%2540example.com', 'ügyfél@example.hu', tail(40, 'anna') + '@example.com'):
        check('goes: ' + mail, 'to [ADAT], sent', run(f'to {mail}, sent')[0])
    card = '7K3M-QX9P-2ZRT-H4BW'
    check('a gift card code is money: it goes as a secret', f'code [TITOK] used', run(f'code {card} used')[0])

    print('what looks like a person\'s data and is not')
    for text in ('2026-12-28T06:20:30.061234567Z start', '2026-12-28 06:20:30 took 1234567 ms at 1798441335000', 'Chrome/131.0.0.0 Edg/131.0.2903.86', 'medusa 2.23.2, node 22.22.0',
                 'at /app/node_modules/.pnpm/@medusajs+framework@2.23.2_@types+node@20.19.43/node_modules/@medusajs/framework/dist/x.js:10:5', '@medusajs/medusa/file-local',
                 "connect ECONNREFUSED 10.0.1.7:5432 { errno: -111, address: '10.0.1.7', port: 5432 }", 'listen EADDRINUSE: address already in use :::9000',
                 'Order X: the confirmation email: BREVO_HTTP_400, not sent', 'capacity: \'12\', velocity="3"', '{"rum":1,"m":"LCP","v":1234.5,"p":"termek"}',
                 '/hu/termek/red-sea-reefer-250?variant=1&page=2', 'request 20261228-1 ok', 'std::vector at 12:34:56'):
        check('stays: ' + text[:60], (text, 0), run(text))

    print('the holes in the personal rules, said aloud')
    for text in ('sent to Minta Anna', "{ name: 'Minta Anna' }", 'called 201112233 back', 'code 7k3mqx9p2zrth4bw', 'city: Budapest'):
        check('passes: ' + text, (text, 0), run(text))

    print('limits, counts and failing closed')
    long_line = 'ab ' * 2000  # words: a 5000-character run would itself be a long-run replacement
    body, n = run(long_line)
    check('a line over 2000 characters is cut', [2005, True], [len(body), body.endswith('[...]')])
    big = '\n'.join('line %06d ordinary text of some length to fill the output up' % i for i in range(20000))
    out, n = ns.filter_text(big)
    check('an output over 256 KiB is cut, and says so', [True, True], [len(out) <= 256 * 1024 + 200, '# levagva' in out])
    kept = out.split('\n')
    check('over the limit the NEWEST lines stay, the first line says how many of the oldest went', [True, True, 20000],
          [kept[0].startswith('# levagva'), kept[-3].startswith('line 019999 '), int(re.search(r'legregebbi (\d+) sor', kept[0]).group(1)) + len(kept) - 3])
    check('an output just under the limit is whole', False, '# levagva' in ns.filter_text('\n'.join(['ab ' * 340] * 256))[0])
    check('the count line says how many replacements were made', 2, run('token=abc12345 and password=def67890')[1])
    check('no replacement: the count is 0', 0, run('nothing secret here')[1])
    check('the count line is the last line', True, ns.filter_text('a\nb\n')[0].endswith('# szurve: 0 elem\n'))
    try:
        ns.filter_text('x' * (ns.MAX_INPUT + 1))
        outcome = 'ok'
    except ns.Failed:
        outcome = 'Failed'
    check('an input over the limit raises', 'Failed', outcome)
    p = subprocess.run([sys.executable, '-I', PROGRAM], input=b'x' * (ns.MAX_INPUT + 10), capture_output=True)
    check('the command line: an input over the limit is exit 3 and an EMPTY stdout', [3, b''], [p.returncode, p.stdout])
    p = subprocess.run([sys.executable, '-I', PROGRAM], input=b'ok line\nAuthorization: Bearer ' + tail(30).encode() + b'\n', capture_output=True)
    check('the command line: a normal run is exit 0', 0, p.returncode)
    check('the command line: the secret is not on stdout or stderr', False, tail(30).encode() in p.stdout + p.stderr)
    p = subprocess.run([sys.executable, '-I', PROGRAM], input=bytes([0xff, 0xfe]) + b' token=abcdef12\n', capture_output=True)
    check('bytes that are not UTF-8 do not crash it and do not leak', [0, False], [p.returncode, b'abcdef12' in p.stdout])

    print('the source')
    src = open(PROGRAM, encoding='utf-8').read()
    check('it imports only the standard library it names', True, all(m in ('ipaddress', 're', 'sys') for m in [l.split()[1] for l in src.splitlines() if l.startswith('import ')]))
    check('it opens no file and no network', False, any(w in src for w in ('open(', 'socket', 'urllib', 'subprocess', 'os.system')))
finally:
    pass

print()
print('%d failed' % fails)
sys.exit(1 if fails else 0)
