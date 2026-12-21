#!/usr/bin/env python3
"""ANSWERS: Megvan-e az eles commerce (hatter, worker, kirakat) es az eles OS API Coolify-kornyezeteben minden nev, amit az E2 (az elso
eles kirakat-telepites) kivan, es van-e ott olyan, aminek nem szabad? Egy tabla: HIANYZIK / TILOS ELESEN / FOLOSLEGES / NEM MERHETO.

CSAK OLVAS: GET /api/v1/applications/<uuid>/envs a Coolify API-n, egy olvaso tokennel. Semmit nem ir, telepitest nem indit.
ERTEKET NEM IR KI SOHA. A szabalyok forrasa murena listaja: agents/murena/atadas/e2-env-lista-2026-12-18.md (a commerce main 6f0dd86b
kodjabol), az OS-oldali nevek az OS env-sablonjaibol (.env.example, .env.production.example, .env.staging.example; nautilus merte
2026-12-21, mind megvan). Megbizas: acrobot 77409.

  python3 e2-env-osszevet.py --eles --app hatter=<uuid> --app worker=<uuid> --app kirakat=<uuid> --app os=<uuid>
  python3 e2-env-osszevet.py --teszt --app hatter=<uuid> --app kirakat=<uuid> --app os=<uuid>
  python3 e2-env-osszevet.py --eles --alkalmazasok          # csak a Coolify alkalmazaslistaja: uuid es nev, hogy tudd, melyik melyik
  python3 e2-env-osszevet.py --minta adat.json [--teszt]    # a halozat helyett egy fajlbol: {"hatter": [env-sorok], "kirakat": [...]}

  --eles   http://10.0.1.1:8000, token: store/.coolify-token-prod (mint az infra-allapot.sh)
  --teszt  http://100.88.199.87:8000, token: store/.coolify-token-ai (mint a teszt-env.sh); a TILOS ELESEN szabalyok itt nem
           szolnak (a teszt-csonkok es a LEGAL_GATE_MODE=test ott a rend).
  A cim es a tokenfajl felulirhato: COOLIFY_BASE es COOLIFY_TOKEN_FAJL (a tesztek ezt hasznaljak egy helyettesito szerverrel).
  A szerepek: hatter, worker, kirakat, os. Amelyik nincs megadva, azt a tabla nem meri, es az osszesito sor kimondja.

MIT MER ES MIT NEM:
  - A NEVET es a JELENLETET a nem-elonezeti (is_preview false) sorokon: a Coolify minden nevet ketszer sorol (acrobot, 2026-11-11), az
    elonezeti peldany nem szamit. Ha egy nev CSAK elonezetikent all, az hianyzik, es a sor ezt mondja.
  - Az OLDALT, ahol a jelzok megvannak: egy NEXT_PUBLIC_* a build pillanataban eg be, tehat is_build_time kell; a mero-azonositok (GA,
    Ads, Meta) build ES futasi oldalon is (murena merte 2026-12-18). Ha a valasz nem hordoz jelzot, az NEM MERHETO.
  - ERTEKET a Coolify env-listaja nem ad (acrobot merte, 2026-11-11). Ahol a szabaly erteket kot (pontosan `on`, `true`, `production`,
    32 jelnel hosszabb, a kirakattal azonos), az NEM MERHETO sor, a szaballyal egyutt. Ha a valasz megis hoz erteket, a szkript csak azt
    nezi, ures-e, ott, ahol a szabaly ezt mondja; az erteket sosem irja ki.
  - FOLOSLEGES: a commerce alkalmazasokon az a nev, amit a lista nem ismer (a Coolify sajat valtozoit, a SOURCE_COMMIT-et, COOLIFY_*-t,
    SERVICE_*-t kiveve), vagy amit a lista "nem kell"-nek mond. Az OS API-n NINCS ilyen meres: ott a commerce-hez nem tartozo sajat nevek
    szazai allnak, a tabla csak a listazott OS-neveket nezi.

KILEPES: 0 ha nincs HIANYZIK es TILOS ELESEN sor, 1 ha van, 2 ha egy megadott alkalmazas env-listaja nem olvashato (a token, a cim vagy
az uuid rossz). A 2 nem "rendben": amit nem latott, arrol nem mond semmit.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

INSTALL = '/home/marveen/marveen'
ELES = ('http://10.0.1.1:8000', f'{INSTALL}/store/.coolify-token-prod')
TESZT = ('http://100.88.199.87:8000', f'{INSTALL}/store/.coolify-token-ai')
SZEREPEK = ('hatter', 'worker', 'kirakat', 'os')

# The Coolify's own variables and the platform's: never "folosleges".
COOLIFY_SAJAT = re.compile(r'^(SOURCE_COMMIT|COOLIFY_[A-Z0-9_]+|SERVICE_[A-Z0-9_]+|HOST|HOSTNAME|NIXPACKS_[A-Z0-9_]+)$')


def r(nev, fajta, megj='', ertek=None, oldal=None, ha=(), vagy=()):
    """One rule. fajta: kot (E2 requires it), kap (optional), tilos (must be absent on the live shop), nemkell (not needed).
    ertek: the value rule (not measurable from the env list); oldal: 'build', 'futas' or 'mindket'; ha: required when any of these is
    present; vagy: the rule is met when one of these is present instead."""
    return {'nev': nev, 'fajta': fajta, 'megj': megj, 'ertek': ertek, 'oldal': oldal, 'ha': tuple(ha), 'vagy': tuple(vagy)}


def csoport(fajta, nevek, **kw):
    return [r(n, fajta, **kw) for n in nevek]


SECRET32 = '32 jelnel hosszabb, nem sablonertek'
HATTER = [
    # 3.1 the Medusa core
    *csoport('kot', ['DATABASE_URL', 'REDIS_URL', 'MEDUSA_FILE_BACKEND_URL', 'STORE_CORS']),
    r('JWT_SECRET', 'kot', ertek=SECRET32),
    r('COOKIE_SECRET', 'kot', ertek=SECRET32),
    r('ADMIN_CORS', 'kot', ertek='csak https://commerce.acropora.hu; localhost es stage-cim sehol'),
    r('AUTH_CORS', 'kot', ertek='a commerce es az eles kirakat cime; localhost es stage-cim sehol'),
    r('NODE_ENV', 'kot', ertek='production'),
    r('APP_GIT_SHA', 'kot', 'a /health commitja; build-argumentum', oldal='build', vagy=('SOURCE_COMMIT',)),
    *csoport('kap', ['PORT', 'MEDUSA_WORKER_MODE', 'MEDUSA_STEP_TIMEOUT_SECONDS']),
    r('RUN_MIGRATIONS', 'kap', ertek='true vagy false; kulon workeren false'),
    r('DISABLE_MEDUSA_ADMIN', 'kap', 'Balazs dontese, kell-e az admin', ertek='pontosan kisbetus true kapcsol'),
    # 3.2 payment and shipping
    r('STRIPE_API_KEY', 'kot', 'a kartyas mod (ACROPORA_PP_ONLINE_CARD) kulcs nelkul nem megy (barracuda, #536)', ertek='eles modban sk_live_'),
    r('STRIPE_WEBHOOK_SECRET', 'kap', 'kulccsal egyutt kotelezo', ha=('STRIPE_API_KEY',), ertek='eles modban whsec_'),
    r('ACROPORA_PP_ONLINE_CARD', 'kot', 'nelkule a kartya mod csendben nem jelenik meg', ertek='pp_stripe_stripe'),
    *csoport('kap', ['ACROPORA_PP_COD', 'ACROPORA_PP_PAY_AT_STORE', 'ACROPORA_PP_BANK_TRANSFER']),
    r('ACROPORA_STRIPE_MIXED_CART', 'kot', 'Balazs 2026-10-05: nyitva induljon', ertek='pontosan true'),
    r('ACROPORA_PAYMENT_LINK_SECRET', 'kap', 'a fizetesi link Balazs dontese', ertek=SECRET32),
    *csoport('kot', ['ACROPORA_SO_PICKUP', 'ACROPORA_SO_GLS_HOME', 'ACROPORA_SO_GLS_POINT', 'ACROPORA_SO_GLS_HEAVY_HOME',
                     'ACROPORA_SO_GLS_HEAVY_POINT', 'ACROPORA_SO_FOXPOST'], megj='nelkule a teszt-azonosito kerulne be'),
    *csoport('kap', ['ACROPORA_SO_MPL_HOME', 'ACROPORA_SO_MPL_POSTAPONT', 'ACROPORA_SO_MPL_LOCKER']),
    *[r(n, 'kap', 'a harom Foxpost-kulcs mind vagy semmi', ha=tuple(x for x in ('FOXPOST_API_USER', 'FOXPOST_API_PASSWORD', 'FOXPOST_API_KEY') if x != n))
      for n in ('FOXPOST_API_USER', 'FOXPOST_API_PASSWORD', 'FOXPOST_API_KEY')],
    *csoport('kap', ['MPL_POINT_SOURCE', 'MPL_API_ENV', 'MPL_API_CLIENT_ID', 'MPL_API_CLIENT_SECRET', 'MPL_ACCOUNTING_CODE', 'PACKLI_API_TOKEN',
                     'PACKLI_API_URL', 'PACKLI_MPL_SERVICE_IDS_POSTAPONT', 'PACKLI_MPL_SERVICE_ID_LOCKER']),
    # 3.3 the shop's addresses and secrets
    r('ACROPORA_STOREFRONT_URL', 'kot', 'fizetesi link, feedek, Google-visszahivas, OS-level linkek'),
    r('STOREFRONT_REVALIDATE_URL', 'kap'),
    r('STOREFRONT_REVALIDATE_SECRET', 'kot', 'nelkule az arvaltozas a kirakaton a kovetkezo telepitesig nem latszik', ertek=SECRET32 + ', a kirakattal azonos'),
    r('ORDER_VIEW_SECRET', 'kot', 'nelkule a vendeg a rendeleset nem nezheti meg', ertek='a kirakattal azonos'),
    r('ACROPORA_WEBSHOP_URL', 'kot', 'a levelek kepei es az ajandekkartya sora', ertek='https cim'),
    r('MERCHANT_FEED_EXCLUDED_CATEGORY_HANDLES', 'kap'),
    # 3.4 mail
    r('ACROPORA_WEBSHOP_MAIL', 'kot', 'nelkule a bolt egyetlen levele sem megy ki', ertek='pontosan on'),
    *csoport('kot', ['GMAIL_WEBSHOP_CLIENT_ID', 'GMAIL_WEBSHOP_CLIENT_SECRET', 'GMAIL_WEBSHOP_REFRESH_TOKEN'], megj='a levelezes kulcsai'),
    *csoport('kap', ['GMAIL_WEBSHOP_USER', 'GMAIL_WEBSHOP_USER_NAME', 'GMAIL_API_URL', 'GOOGLE_OAUTH_TOKEN_URL']),
    r('ACROPORA_SHOP_ENV', 'kot', 'nem-production bolt atiranyitas nelkul semmit nem kuld', ertek='pontosan production'),
    r('ACROPORA_WEBSHOP_MAIL_REDIRECT_TO', 'tilos', 'teszt-es: elesen a levelek egy cimre mennenek'),
    r('ACROPORA_WEBSHOP_MAIL_RENDERER', 'kot', 'nelkule a regi beepitett szovegek mennek', ertek='os'),
    *csoport('kot', ['ACROPORA_OS_MAIL_RENDER_URL', 'ACROPORA_OS_MAIL_TOKEN'], megj='az OS-sablonokhoz'),
    r('ACROPORA_WEBSHOP_MAIL_ENGLISH', 'kap'),
    r('ACROPORA_PASSWORD_RESET_MAIL', 'kot', 'nelkule a jelszo-visszaallito level csendben nem megy ki', ertek='on'),
    *csoport('kap', ['ACROPORA_NEWSLETTER_CONFIRM_MAIL', 'ACROPORA_STOCK_ALERT', 'ACROPORA_UNAS_CLOSING_MAIL', 'ACROPORA_UNAS_CLOSING_SENDER']),
    # 3.5 newsletter
    r('ACROPORA_BREVO_SYNC', 'kap', 'K23, elesiteskor'),
    *csoport('kap', ['BREVO_API_KEY', 'BREVO_NEWSLETTER_LIST_ID'], megj='a szinkronhoz kotelezo', ha=('ACROPORA_BREVO_SYNC',)),
    *csoport('kap', ['BREVO_WEBHOOK_SECRET', 'BREVO_API_URL']),
    # 3.6 the paths bound to the OS (address + token pairs)
    r('ACROPORA_OS_CUSTOMER_DELETED_URL', 'kap', 'nelkule a fioktorlesrol az OS nem ertesul'),
    r('WEBSHOP_INVOICE_SECRET', 'kap', 'a szamla-letolteshez', ha=('ACROPORA_OS_INVOICE_URL',), ertek=SECRET32 + ', az OS-sel azonos'),
    r('ACROPORA_OS_INVOICE_URL', 'kap', ha=('WEBSHOP_INVOICE_SECRET',)),
    r('ACROPORA_OS_TAX_LOOKUP_URL', 'kap', ha=('ACROPORA_OS_TAX_TOKEN',)),
    r('ACROPORA_OS_TAX_TOKEN', 'kap', ha=('ACROPORA_OS_TAX_LOOKUP_URL',)),
    r('ACROPORA_OS_UNAS_LOGIN_URL', 'kap', ha=('ACROPORA_OS_UNAS_LOGIN_TOKEN', 'ACROPORA_UNAS_LAZY_PASSWORD')),
    r('ACROPORA_OS_UNAS_LOGIN_TOKEN', 'kap', ha=('ACROPORA_OS_UNAS_LOGIN_URL', 'ACROPORA_UNAS_LAZY_PASSWORD')),
    r('ACROPORA_UNAS_LAZY_PASSWORD', 'kap'),
    r('ACROPORA_OS_WALLET_URL', 'kap', ha=('ACROPORA_OS_WALLET_TOKEN',)),
    r('ACROPORA_OS_WALLET_TOKEN', 'kap', ha=('ACROPORA_OS_WALLET_URL',)),
    # 3.7 Google login, the legal gate, feature switches
    r('ACROPORA_GOOGLE_LOGIN', 'kap', 'a V1 utan'),
    *csoport('kap', ['GOOGLE_AUTH_CLIENT_ID', 'GOOGLE_AUTH_CLIENT_SECRET'], megj='a Google-belepeshez', ha=('ACROPORA_GOOGLE_LOGIN',)),
    r('GOOGLE_AUTH_CALLBACK_URL', 'kap'),
    r('FOGYASZTOBARAT_ENABLED', 'kot', 'nelkule a penztar minden rendelest visszautasit', ertek='true'),
    # the storefront's name, read by THIS backend too (webshop-mail/legal-links.ts): without it the order confirmation carries no
    # ASZF and privacy links (acrobot 77436, 77437)
    r('NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED', 'kot', 'nelkule a visszaigazolo levelben nincs ASZF- es adatkezelesi link', ertek='true, a kirakattal azonos'),
    r('FOGYASZTOBARAT_ID_HU', 'kap', ertek='a kirakat NEXT_PUBLIC_FOGYASZTOBARAT_ID ertekevel azonos'),
    r('FOGYASZTOBARAT_ID_EN', 'kot', 'uresen a penztar minden rendelest visszautasit', ertek='nem ures'),
    r('FOGYASZTOBARAT_REFERER', 'kap'),
    r('LEGAL_GATE_MODE', 'tilos', 'elesen hianyozzon: csak a teszt kirakat hostjan ad test-et'),
    r('ACROPORA_GIFT_CARD_LIVE', 'kap', 'Balazs szavara'),
    *csoport('kap', ['ACROPORA_CART_HOLD', 'ACROPORA_CART_HOLD_MINUTES', 'ACROPORA_CART_HOLD_MAX_PER_CART', 'ACROPORA_CART_HOLD_MAX_TOTAL'],
             megj='Balazs kulon szava'),
    r('ACROPORA_LIVESTOCK_PRODUCT_TYPE_IDS', 'kap'),
    *csoport('kap', ['LOYALTY_REDEMPTION_ENABLED', 'LOYALTY_POINT_VALUE_HUF', 'LOYALTY_MIN_ORDER_HUF', 'LOYALTY_MIN_POINTS', 'LOYALTY_MAX_PERCENT'],
             megj='a bevaltas Balazs szavara var'),
]

KIRAKAT = [
    r('NEXT_PUBLIC_MEDUSA_BACKEND_URL', 'kot', 'nelkule a kirakat a sajat gepen keresi a Medusat', oldal='build'),
    r('NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY', 'kot', 'az ELES Medusa kulcsa', oldal='build'),
    r('NEXT_PUBLIC_BASE_URL', 'kot', 'canonical es og:url', oldal='build'),
    r('NEXT_PUBLIC_STRIPE_KEY', 'kot', 'uresen a kirakat nem mutatja a Stripe-ot', oldal='build', ertek='pk_live_'),
    r('NEXT_PUBLIC_FOGYASZTOBARAT_ENABLED', 'kot', 'ki: a regi bolt ASZF-e latszik', oldal='build', ertek='true'),
    r('NEXT_PUBLIC_FOGYASZTOBARAT_ID', 'kap', oldal='build', ertek='a hatter FOGYASZTOBARAT_ID_HU ertekevel azonos'),
    r('NEXT_PUBLIC_DEFAULT_REGION', 'kap', oldal='build'),
    r('NEXT_PUBLIC_LEGAL_GATE_MODE', 'kap', oldal='build', ertek='elesen ures (= enforce)'),
    r('NEXT_PUBLIC_STOCK_ALERT', 'kap', oldal='build'),
    *csoport('kap', ['NEXT_PUBLIC_GA_MEASUREMENT_ID', 'NEXT_PUBLIC_GOOGLE_ADS_ID', 'NEXT_PUBLIC_META_PIXEL_ID'],
             megj='csak az egyik oldalon a mero a lapok egy reszen tolt', oldal='mindket'),
    r('NEXT_PUBLIC_RUM_ARANY', 'kap', 'csak az epites szamolja', oldal='build'),
    r('KIRAKAT_VEDELEM', 'kot', 'nelkule a kirakat vedelem nelkul, nyilvanosan all', ertek='jelszo'),
    r('KIRAKAT_VEDELEM_HOZZAFERES', 'kot', 'hibasan a kirakat 503-mal zar', ertek='felhasznalo:jelszo, a jelszo 12 jelnel hosszabb'),
    r('STOREFRONT_REVALIDATE_SECRET', 'kot', ertek='a hatterrel azonos'),
    r('ORDER_VIEW_SECRET', 'kot', ertek='a hatterrel azonos'),
    r('NODE_ENV', 'kot', ertek='production'),
    *csoport('kap', ['REDIS_URL', 'FOGYASZTOBARAT_REFERER', 'ACROPORA_OS_KEP_ORIGIN', 'CACHE_MERET_HATAR_MB', 'CACHE_MERET_PERC', 'APP_GIT_SHA']),
    r('ACROPORA_A2_AKTIV', 'kap', 'Balazs dontese: melyik kezdolap'),
    r('CSP_ERVENYESITES', 'kap', 'a kikenyszerites Balazs kulon szava'),
    *csoport('tilos', ['HOMEPAGE_PREVIEW_ENABLED', 'ACROPORA_OS_ORIGIN'], megj='teszt-es: a kezdolap-elonezet'),
    r('ACROPORA_TOKEN_MINTALAP', 'tilos', 'teszt-es: a /tokenek mintalap'),
    *csoport('nemkell', ['NEXT_PUBLIC_MEDUSA_PAYMENTS_ACCOUNT_ID', 'NEXT_PUBLIC_MEDUSA_PAYMENTS_PUBLISHABLE_KEY', 'NEXT_PUBLIC_VERCEL_URL',
                         'MEDUSA_CLOUD_S3_HOSTNAME', 'MEDUSA_CLOUD_S3_PATHNAME'], megj='regi Medusa Cloud es Vercel maradvany'),
    *csoport('nemkell', ['SEO_BASE_URL', 'KATALOGUS_IRAS', 'KIRAKAT_KORLAT_REDIS_URL', 'RATE_LIMIT_REDIS_URL', 'STRIPE_PROOF_KEY', 'TEST_TYPE'],
             megj='csak CI es merok'),
]

OS = [
    *csoport('kot', ['MEDUSA_ADMIN_URL', 'MEDUSA_ADMIN_API_KEY'], megj='a vetites a Medusa admin API-ja'),
    r('MEDUSA_WEBSHOP_MAIL_EVENTS', 'kot', 'nelkule a levelkapcsolok lapja 404', ertek='true'),
    r('MEDUSA_PROJECT_OMNIBUS', 'kot', 'az Omnibus-sor a kirakaton', ertek='true'),
    r('MEDUSA_PROJECT_UNAS_SALES', 'kap', 'Balazs 2026-12-16: az uj bolt az UNAS-akciokat elhagyja', ertek='ne legyen true'),
    *csoport('kap', ['MEDUSA_PROJECT_BARCODES', 'MEDUSA_PROJECT_HOMEPAGE_CONTENT', 'MEDUSA_PROJECT_HUSBANDRY', 'MEDUSA_PROJECT_KNOWLEDGE',
                     'MEDUSA_PROJECT_LANDING_PAGES', 'MEDUSA_PROJECT_LIVESTOCK_ARRIVALS', 'MEDUSA_PROJECT_REDIRECTS',
                     'MEDUSA_PROJECT_STORE_CATEGORIES', 'MEDUSA_HANDLE_FROM_WEBSHOP_SLUG', 'MEDUSA_ENSURE_BRAND_COLLECTIONS',
                     'MEDUSA_CLEAR_LEFTOVER_PICKUP', 'MEDUSA_CLEAR_LEFTOVER_KIND', 'MEDUSA_WEBSHOP_SHIPPING_SETTINGS',
                     'MEDUSA_WEBSHOP_PRICE_RULES', 'MEDUSA_WEBSHOP_GIFT_CARDS', 'MEDUSA_WEBSHOP_CUSTOMER_TEXTS', 'MEDUSA_WEBSHOP_COUPONS',
                     'MEDUSA_PROJECTION_SCHEDULE_ENABLED', 'MEDUSA_INVENTORY_SCHEDULE_ENABLED', 'MEDUSA_STOREFRONT_SALES_CHANNEL_ID',
                     'WEBSHOP_WITHDRAWAL_PULL_ENABLED', 'WEBSHOP_COMPLAINT_PULL_ENABLED', 'WEBSHOP_TRANSFER_PAIRING_MODE']),
    r('UNAS_IMPORT', 'kap', 'az UNAS -> OS irasok kapcsoloja', ertek='az atallaskor (T7) off (barracuda, #536)'),
    r('WEBSHOP_INVOICE_SECRET', 'kap', ertek='a commerce hatterevel azonos'),
    r('WEBSHOP_PARCEL_NOTICE_STUB', 'tilos', 'teszt-csonk'),
]

# A separate worker application serves no HTTP, so the three CORS names are optional there (barracuda, #536); everything else is the
# backend's list (the worker sends the mails and runs the subscribers that revalidate the storefront).
WORKER_NEM_KELL = {'STORE_CORS', 'ADMIN_CORS', 'AUTH_CORS'}
WORKER = [dict(s, fajta='kap', megj='a workernek nincs HTTP-utja') if s['nev'] in WORKER_NEM_KELL else s for s in HATTER]
SZABALYOK = {'hatter': HATTER, 'worker': WORKER, 'kirakat': KIRAKAT, 'os': OS}
# The same secret on two applications: present on one, missing on the other means the path is broken (the values cannot be compared).
PAROK = [
    ('STOREFRONT_REVALIDATE_SECRET', 'hatter', 'kirakat'),
    ('ORDER_VIEW_SECRET', 'hatter', 'kirakat'),
    ('WEBSHOP_INVOICE_SECRET', 'hatter', 'os'),
]


class NemOlvashato(Exception):
    pass


def coolify_get(base, token, path):
    req = urllib.request.Request(f'{base}/api/v1/{path}', headers={'Authorization': f'Bearer {token}', 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        raise NemOlvashato(f'{path.split("/")[0]}: HTTP {e.code}') from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise NemOlvashato(f'{path.split("/")[0]}: {type(e).__name__}') from None
    except ValueError:
        raise NemOlvashato(f'{path.split("/")[0]}: nem JSON') from None


def allapot(sorok):
    """name -> {'build': bool|None, 'futas': bool|None, 'ures': bool|None, 'csak_elonezet': bool} from the env rows. Values never leave."""
    out, elonezet = {}, set()
    for e in sorok:
        if not isinstance(e, dict) or not isinstance(e.get('key'), str):
            continue
        if e.get('is_preview'):
            elonezet.add(e['key'])
            continue
        v = e.get('value') if 'value' in e else None
        out[e['key']] = {
            'build': e.get('is_build_time') if isinstance(e.get('is_build_time'), bool) else None,
            'futas': e.get('is_runtime') if isinstance(e.get('is_runtime'), bool) else None,
            'ures': (v.strip() == '') if isinstance(v, str) else None,
        }
    return out, elonezet - set(out)


def itelet(envek, eles):
    """envek: role -> env rows. Returns the table rows (allapot, szerep, nev, miert)."""
    sorok = []
    allapotok = {sz: allapot(envek[sz]) for sz in envek}
    for sz, (jelen, csak_elonezet) in allapotok.items():
        szabalyok = SZABALYOK[sz]
        ismert = {s['nev'] for s in szabalyok}
        for s in szabalyok:
            n, van = s['nev'], s['nev'] in jelen
            if s['fajta'] == 'tilos':
                if van and eles:
                    sorok.append(('TILOS ELESEN', sz, n, s['megj']))
                continue
            if s['fajta'] == 'nemkell':
                if van:
                    sorok.append(('FOLOSLEGES', sz, n, s['megj']))
                continue
            kell = s['fajta'] == 'kot' or (s['ha'] and any(h in jelen for h in s['ha']))
            if not van and kell and not any(v in jelen for v in s['vagy']):
                miert = s['megj'] or 'az E2 kivanja'
                if s['fajta'] != 'kot':
                    miert = f'kell, mert ott all: {", ".join(h for h in s["ha"] if h in jelen)}' + (f' ({s["megj"]})' if s['megj'] else '')
                if n in csak_elonezet:
                    miert += '; csak elonezeti sorkent all'
                sorok.append(('HIANYZIK', sz, n, miert))
                continue
            if not van:
                continue
            a = jelen[n]
            if s['oldal'] in ('build', 'mindket'):
                if a['build'] is None:
                    sorok.append(('NEM MERHETO', sz, n, 'a build-oldal (is_build_time) nem jott a valaszban'))
                elif not a['build']:
                    sorok.append(('HIANYZIK', sz, n, 'build-idoben kell (beeg), de csak futasi valtozo'))
            if s['oldal'] == 'mindket':
                if a['futas'] is False:
                    sorok.append(('HIANYZIK', sz, n, 'futasi oldalon is kell, de csak build-valtozo'))
            if s['ertek']:
                ures_szabaly = s['ertek'] in ('nem ures',) or s['ertek'].startswith('elesen ures')
                if ures_szabaly and a['ures'] is not None:
                    hiba = a['ures'] if s['ertek'] == 'nem ures' else (eles and not a['ures'])
                    if hiba:
                        sorok.append(('HIANYZIK' if s['ertek'] == 'nem ures' else 'TILOS ELESEN', sz, n, f'ertek: {s["ertek"]}'))
                else:
                    sorok.append(('NEM MERHETO', sz, n, f'ertek: {s["ertek"]}'))
        if sz != 'os':
            for n in sorted(set(jelen) - ismert):
                if not COOLIFY_SAJAT.match(n):
                    sorok.append(('FOLOSLEGES', sz, n, 'a lista nem ismeri'))
    for n, a, b in PAROK:
        if a in allapotok and b in allapotok:
            ja, jb = n in allapotok[a][0], n in allapotok[b][0]
            if ja != jb:
                hol, nincs = (a, b) if ja else (b, a)
                if not any(x[1] == nincs and x[2] == n and x[0] == 'HIANYZIK' for x in sorok):
                    sorok.append(('HIANYZIK', nincs, n, f'a parja ott all: {hol}'))
    rend = {'TILOS ELESEN': 0, 'HIANYZIK': 1, 'FOLOSLEGES': 2, 'NEM MERHETO': 3}
    return sorted(sorok, key=lambda x: (rend[x[0]], SZEREPEK.index(x[1]), x[2]))


def main():
    p = argparse.ArgumentParser(add_help=True)
    g = p.add_mutually_exclusive_group()
    g.add_argument('--eles', action='store_true')
    g.add_argument('--teszt', action='store_true')
    p.add_argument('--app', action='append', default=[], metavar='SZEREP=UUID')
    p.add_argument('--minta')
    p.add_argument('--alkalmazasok', action='store_true')
    a = p.parse_args()
    eles = not a.teszt
    cim = 'TESZT' if a.teszt else 'ELES'

    appok = {}
    for x in a.app:
        sz, _, uuid = x.partition('=')
        if sz not in SZEREPEK or not re.fullmatch(r'[a-z0-9]{8,64}', uuid):
            print(f'NEM MERHETO E2-ENV {cim}: ismeretlen --app {x!r} (szerep: {"/".join(SZEREPEK)}, uuid kisbetus-szam)')
            return 2

    envek = {}
    if a.minta:
        try:
            with open(a.minta, encoding='utf-8') as f:
                d = json.load(f)
            envek = {sz: d[sz] for sz in SZEREPEK if isinstance(d.get(sz), list)}
        except (OSError, ValueError) as e:
            print(f'NEM MERHETO E2-ENV {cim}: a minta nem olvashato ({type(e).__name__})')
            return 2
    else:
        alap_base, alap_token = TESZT if a.teszt else ELES
        base = os.environ.get('COOLIFY_BASE', alap_base)
        tokenfajl = os.environ.get('COOLIFY_TOKEN_FAJL', alap_token)
        try:
            with open(tokenfajl, encoding='utf-8') as f:
                token = f.read().strip()
        except OSError as e:
            print(f'NEM MERHETO E2-ENV {cim}: a token nem olvashato ({tokenfajl}: {type(e).__name__})')
            return 2
        if a.alkalmazasok:
            try:
                lista = coolify_get(base, token, 'applications')
            except NemOlvashato as e:
                print(f'NEM MERHETO E2-ENV {cim}: {e}')
                return 2
            for x in lista if isinstance(lista, list) else []:
                if isinstance(x, dict):
                    print(f'{x.get("uuid", "?"):<26} {x.get("name", "?")}')
            return 0
        appok = {}
        for x in a.app:
            sz, _, uuid = x.partition('=')
            appok[sz] = uuid
        if not appok:
            print(f'NEM MERHETO E2-ENV {cim}: nincs --app (lasd --alkalmazasok)')
            return 2
        for sz, uuid in appok.items():
            try:
                lista = coolify_get(base, token, f'applications/{uuid}/envs')
            except NemOlvashato as e:
                print(f'NEM MERHETO E2-ENV {cim}: {sz} env-listaja ({e})')
                return 2
            if not isinstance(lista, list):
                print(f'NEM MERHETO E2-ENV {cim}: {sz} env-listaja nem lista')
                return 2
            envek[sz] = lista

    sorok = itelet(envek, eles)
    db = {k: sum(1 for x in sorok if x[0] == k) for k in ('HIANYZIK', 'TILOS ELESEN', 'FOLOSLEGES', 'NEM MERHETO')}
    rossz = db['HIANYZIK'] + db['TILOS ELESEN']
    nem_mert = [sz for sz in SZEREPEK if sz not in envek]
    fej = 'RIASZT' if rossz else 'OK'
    print(f'{fej} E2-ENV {cim}: hianyzik {db["HIANYZIK"]}, tilos elesen {db["TILOS ELESEN"]}, folosleges {db["FOLOSLEGES"]}, '
          f'nem merheto {db["NEM MERHETO"]} | mert: {", ".join(f"{sz} {len(allapot(envek[sz])[0])} nev" for sz in SZEREPEK if sz in envek) or "semmi"}'
          + (f' | NEM MERT: {", ".join(nem_mert)}' if nem_mert else '')
          + ' | erteket a Coolify env-lista nem ad; az OS-en folosleges-meres nincs')
    for allap, sz, n, miert in sorok:
        print(f'  {allap:<13} {sz:<8} {n:<44} {miert}')
    return 1 if rossz else 0


if __name__ == '__main__':
    sys.exit(main())
