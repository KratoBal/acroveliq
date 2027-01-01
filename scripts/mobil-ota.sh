#!/usr/bin/env bash
# ANSWERS: Hogyan megy ki egy eteren at kuldott (OTA) frissites a telefonokra, es
# MI LESZ a runtimeVersion-je -- a kiadas ELOTT, ellenorizhetoen.
#
# === MIERT LETEZIK (merve 2026-09-17) ===
#
# A flotta harom EAS-eszkozt tart a BUILD korul (mobil-build.sh, eas-feltoltes.sh,
# eas-keret.sh), es EGYIK SEM ad ki frissitest. Az `eas update` parancs a fejben
# allt, nem a lemezen -- es ketszer sult el rosszul emiatt:
#
#   1. APP_VARIANT nelkul a kiadas MAS runtimeVersion-t szamol, mint a telepitett
#      build, es a frissites NEMAN nem talal celba (nem hibazik: senki nem kapja meg).
#   2. `--environment` nelkul a parancs el sem indul -- lasd lent, MIERT.
#
# Ez a kilencedik korlat-tipus a lapomon: a KEPESSEG megvan, a parancs nincs.
#
# === AMIT LEMERTEM, ES AMI MIATT EZ IGY NEZ KI ===
#
# BAZIS: aa2982de (origin/main, 2026-09-17), @expo/fingerprint 0.20.6,
# projekt-utvonal `apps/mobile`. Egy ujjlenyomat-szam CSAK ezekkel egyutt ertheto:
# mas utvonalra, mas CLI-vel mas szam jon.
#
#   ios,     APP_VARIANT nelkul       3f4966325b3b6e20f295f8da21cc45f668d1f8e9
#   ios,     APP_VARIANT=production   ba70c226689d4c6daa860b11d67156e9cb873aee
#
# A masodik BETURE (mind a 40 karakteren) az, amit a 2026-09-17 13:22-es eles
# kiadas kiirt. Vagyis a cel a kiadas ELOTT ismert, es utana ELLENORIZHETO --
# nem remelheto.
#
# === ES AZ ANDROID SZAMA HELYBEN NEM REPRODUKALHATO. EZ NEM HIBA, HANEM HATAR ===
#
#   android, APP_VARIANT=production, HELYBEN   2c93a7558e97a7f57e6e503645f96e3d31dc098c
#   ugyanaz a kiadasbol (EAS oldalon)          a5666bdb49dd06f9f9ed7a0e168327661c56e650
#
# Az ok merve: a `google-services.json` a `.gitignore` alatt all, a build gepen EAS
# titokkent jelenik meg, es a TARTALMA benne van az android ujjlenyomatban. Helyben
# a fajl NEM LETEZIK, tehat az itt szamolt android szam egy HARMADIK allapotrol
# szol. A szaraz ag ezert az android erteket KULON megjeloli -- egy mero, ami
# olyat allit, amit nem mert, rosszabb a hianyzo merestnel.
#
# === ES EGY HATAR A SZARAZ AG ERTEKEN: KET KULONBOZO IMPLEMENTACIO SZAMOLJA ===
#
# A szaraz ag a repo SAJAT `@expo/fingerprint`-jevel szamol (0.20.6, a
# node_modules-bol), a valodi kiadas viszont az `eas-cli` BEEPITETT szamitasat
# hasznalja. A ketto MA egyezik -- a 2026-09-17 13:22-es eles kiadas ugyanazt a
# ba70c226... erteket irta ki, amit a szaraz ag ad --, de ezt semmi nem
# garantalja elore.
#
# ES A `@latest` MAR MOZDULT EGY NAP ALATT: a scripts/mobil-build.sh fejlece
# 24.6.0-t mer (2026-09-16), ma 24.7.0 jon. Vagyis a szaraz ag erteke NEM
# jóslat, hanem egy MASODIK meres ugyanarra a kerdesre -- es epp ezert hasznos:
# ha a kiadas MAST ir ki, mint amit itt lattal, az ONMAGABAN lelet.
#
# A zaro blokk ezert keri az osszevetest, ahelyett hogy a szaraz erteket
# igazsagnak nevezne.
#
# === ES EGY HARMADIK ALLAPOT, MERVE 2026-09-18 01:5x: A WORKTREE NEM A KLON ===
#
# Kezenfekvonek latszik, hogy ha a klon piszkos vagy mas commiton all, akkor egy
# `git worktree` mappara szamoltatjuk az ujjlenyomatot, es a CLI-t a klonbol
# hivjuk meg (`fingerprint:generate <utvonal>`). A hivas LEFUT es szamot ad --
# csak nem ugyanazt:
#
#   klonban, 6e2ba89f fejen                ba70c226...  (= amit a kiadas kiirt)
#   worktree UGYANARRA a commitra          a8417fbe...
#   worktree + belinkelt node_modules      439c0e2a...
#
# Harom szam ugyanarra a commitra, es a masodik-harmadik EGYIKE SEM a cel. A
# node_modules belinkelese nem hozza vissza, csak egy harmadik erteket ad.
#
# EZ UGYANAZ A CSALAD, MINT FENT AZ ANDROID: a szam nem hibas, csak MASROL szol,
# es kivulrol megkulonboztethetetlen a jotol. Aki calibracio nelkul veszi at,
# egy nem letezo runtimeVersion-re adna ki frissitest -- ami NEM hibazik, csak
# senki nem kapja meg.
#
# AMIRE VISZONT JO, ES EZT IS MERTEM: KULONBSEG-JELZONEK. Ket worktree ugyanazzal
# a modszerrel szamolva osszevetheto egymassal (6e2ba89f es ee771a76 mindketto
# a8417fbe-t adott, tehat a ket commit kozott a felulet nem mozdult). Abszolut
# ertekként hasznalni tilos, kulonbsegkent szabad.
#
# === MIERT KELL AZ `--environment`, ES MIERT NEM AZERT, AMIT A HIBAUZENET MOND ===
#
# A nem-interaktiv proba ezzel all meg:
#   "The `--environment` flag must be set when running in `--non-interactive` mode."
#
# Ebbol konnyu azt olvasni, hogy a `--non-interactive` teszi kotelezove. A parancs
# SAJAT sugoja mast mond, es az tagabb:
#   "Environment to use for the server-side defined EAS environment variables
#    during command execution. Required for projects using Expo SDK 55 or greater."
#
# Merve: ez a projekt expo 57.0.11-en all, tehat 55 FOLOTT. A kapcsolo tehat
# interaktiv modban is kell -- ott a CLI vart is ra, csak megkerdezi. A
# `--non-interactive` annyit tesz hozza, hogy nincs kit megkerdezni.
# (FELTEVES, es igy is jeloljuk: interaktiv modban NEM probaltam ki.)
#
# === EGY NYITOTT KERDES, AMIT EZ A SZKRIPT NEM DONT EL ===
#
# Az `--environment production` a SZERVER-OLDALI EAS valtozokat tolti be a parancs
# futasa alatt. Ha az EAS `production` kornyezeteben all egy `APP_VARIANT=production`
# bejegyzes, akkor a lenti `APP_VARIANT=` ELOTAG FOLOSLEGES. Ha nem all ott, akkor
# kell. A ketto kivulrol MEGKULONBOZTETHETETLEN: mindketto ugyanazt a hasht adja.
#
# INNEN NEM MERHETO: a lekerdezes (`eas env:list --environment production`) tokent
# kiván, a token pedig a `store/.expo-token` fajlban all, `marveen:sec-expo` 640
# modban. ACROBOT LATJA (o fut `marveen` alatt), egy olvaso paranccsal.
#
# Amig nyitva van, a szkript MINDKETTOT beallitja. Ez a biztonsagos irany: egy
# folosleges kornyezeti valtozo nem ront el semmit, egy hianyzo viszont nemán
# melle kuldi a frissitest.
#
# === HASZNALAT ===
#
#   bash .../mobil-ota.sh                                  <- SZARAZ: csak szamol, NEM ad ki
#   OTA_AG=preview bash .../mobil-ota.sh kiadas "uzenet"   <- valodi kiadas a preview agra
#   bash .../mobil-ota.sh kiadas "az uzenet"               <- valodi kiadas a production agra (2026-10-21 ota)
#   OTA_AG=mas-ag bash .../mobil-ota.sh kiadas "uzenet"    <- NEM ad ki: kiirja Balazsnak a sort
#   OTA_PLATFORM=ios bash .../mobil-ota.sh kiadas "uzenet" <- csak az iOS csomag (all | ios | android, alap: all)
#   A szaraz mod semmit nem ad ki, de ha a node_modules nem a lockfile-e, az `npm ci` ott is lefut (a klon node_modules mappajat csereli).
#
# === A PLATFORM-VALASZTO, ES MIERT (kartya a9054f30, merve 2026-11-05) ===
#
# Az `eas update` `--platform` nelkul mindket csomagot (ios es android) egy futasban exportalja, es a 8 GB-os
# gepen ez OOM-mal halt meg. Az `OTA_PLATFORM=ios`, majd egy MASODIK futas `OTA_PLATFORM=android`-dal ugyanazt
# adja ki, ket lepesben (ket frissites-csoport, platformonkent egy). Az alap `all` marad: a mai viselkedes nem
# valtozik, aki eddig egy futassal adott ki, annak ugyanugy mukodik.
#
# HA A KET LEPES KOZUL CSAK AZ ELSO SIKERUL, a ket platform kulonbozo kodot futtat: a masodikat azonnal ujra
# kell futtatni (ugyanarrol a fejrol). A szkript ezt nem tudja helyetted megjegyezni: a zaro sor kiirja,
# melyik platform ment ki.
#
# === A FLOTTA A PREVIEW ES A PRODUCTION AGRA AD KI (2026-10-21 12:44 UTC ota) ===
#
# Balazs D5 dontese (A valtozat, 2026-10-15 12:24 UTC) szerint az elest eleinte o futtatta, a sajat
# Expo-belepesevel, es a flotta csak a preview agra adott ki. 2026-10-21 12:44 UTC-kor az Expo robotot
# (eas-submit) Release Managerre emelte, mert a sajat gepe ketszer idegen runtime-ot szamolt: azota a
# flotta a production agra is kiad. A `kiadas` tehat a `preview` es a `production` agra fut le; minden
# mas agnal (orzo-meres, barmi ismeretlen, egy elirt nev) a szkript a token olvasasa es barmilyen hivas
# ELOTT megall, kiirja a Balazs gepen futtatando sort, es 5-tel lep ki.
# Engedelylista, nem tiltolista: egy uj vagy elirt agnev is a megallasra esik.
#
# Az engedely a PARRA szol: az ag ES az azonos nevu kornyezet (a preview build is
# `environment: preview`, `APP_VARIANT=preview` mellett epul, apps/mobile/eas.json).
# A kornyezet alaperteke ezert az ag neve: OTA_AG=preview -> --environment preview.
# Egy preview ag production kornyezettel az eles valtozokkal epulne (barracuda, #199).
#
# A KIIRT SOR BALAZS SHELLJEBE KERUL, ezert a hivo szovege nyersen nem mehet bele: az ag
# es a kornyezet neve szuk mintara illeszkedik (kulonben nincs kiirt parancs, csak
# megallas), az uzenet egyes idezojelben, escape-elve all (barracuda, #199).
#
# AMIRE AZ ORZO TAMASZKODIK, ES AMIT NEM MER: hogy egy frissites kihez jut el, az Expo
# csatorna-ag lekepezesen mulik. Az orzo az ag NEVET nezi; ha a production csatornat
# valaki a preview agra allitana, a preview-kiadas elesre menne. A csatorna szerkesztese
# a production csatorna vedette tetele utan (B49 / D5, `channel:protect production`)
# vedett muvelet, amit a flotta robotja nem vegezhet. Lekepezes-ellenorzes a szkriptben
# nincs, mert a `channel:view` kimenetenek alakjat nem mertem.
#
# A szaraz ag az ALAPERTELMEZES, szandekosan: egy `eas update` sikeres futasa utan
# egy KIADAS marad a vilagban, tehat muvelet, nem meres.

set -uo pipefail

KLON="${MOBIL_KLON:-/home/marveen/work/acropora-os}"
# the runtime helper next to this script, as an ABSOLUTE path: the script changes directory before it uses it
HELPER="$(cd "$(dirname "$0")" && pwd)/mobil-ota-runtime.py"
TOKEN_FILE="/home/marveen/marveen/store/.expo-token"
AG_NEV="${OTA_AG:-production}"
PLATFORM="${OTA_PLATFORM:-all}"
VALTOZAT="${OTA_VALTOZAT:-$AG_NEV}"

MIT="${1:-szaraz}"
UZENET="${2:-}"

case "$MIT" in
  szaraz|kiadas) ;;
  *)
    echo "hasznalat: mobil-ota.sh [szaraz|kiadas] [uzenet]" >&2
    exit 2
    ;;
esac

# a platform szuk listabol: a kiirt sorba (Balazs shellje) es a hivasba is ez kerul, tehat mas nem mehet at
case "$PLATFORM" in
  all|ios|android) ;;
  *)
    echo "MEGALLOK: az OTA_PLATFORM erteke all, ios vagy android lehet, nem '$PLATFORM'." >&2
    exit 2
    ;;
esac

# (lasd fent) kiadni csak a listan allo agra, az aggal azonos nevu kornyezettel. Ez az ELSO lepes:
# elotte nincs klon, token, npx, tehat egy nem engedett kiadasnak semmilyen resze nem indul el.
# 2026-10-21 12:44 UTC: Balazs raised the Expo robot (eas-submit) to Release Manager so the fleet publishes
# production too (his Mac computed a foreign runtime twice). The branch and its environment must still match.
KIADHATO_AGAK="preview production"
# az elso karakter betu vagy szam: egy `-`-tel kezdodo nev a kiirt sorban uj kapcsolonak latszana
NEV_MINTA='^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'

# egyes idezojelbe tesz egy szoveget ugy, hogy egy shell egyetlen szokent, szo szerint lassa
egyes() {
  local v="$1"
  printf "'%s'" "${v//\'/\'\\\'\'}"
}

if ! [[ "$AG_NEV" =~ $NEV_MINTA ]] || ! [[ "$VALTOZAT" =~ $NEV_MINTA ]]; then
  echo "MEGALLOK: az ag vagy a kornyezet neve nem illeszkedik a mintara ($NEV_MINTA)."
  echo "   Parancsot nem irok ki: a kiirt sor Balazs shelljebe kerulne."
  exit 5
fi

if [ "$MIT" = "kiadas" ] && { [[ " $KIADHATO_AGAK " != *" $AG_NEV "* ]] || [ "$VALTOZAT" != "$AG_NEV" ]; }; then
  echo "MEGALLOK: a(z) '$AG_NEV' ag '$VALTOZAT' kornyezettel nem adhato ki a flottabol (csak a listan allo ag, azonos nevu kornyezettel; Balazs, 2026-10-21)."
  echo "   A flotta ezekre az agakra ad ki, az aggal azonos nevu kornyezettel: $KIADHATO_AGAK"
  echo
  echo "--- Balazsnak: a friss main-en, a sajat gepeden ---"
  echo "  cd acropora-os && git pull --ff-only origin main && cd apps/mobile && \\"
  echo "    npx eas-cli@24.8.0 update --branch $AG_NEV --environment $VALTOZAT --platform $PLATFORM \\"
  echo "    --message $(egyes "${UZENET:-<uzenet>}")"
  echo
  echo "Elotte, ha meg nem vagy belepve: cd acropora-os/apps/mobile && npx eas-cli@24.8.0 login"
  exit 5
fi

cd "$KLON" 2>/dev/null || { echo "NINCS KLON: $KLON" >&2; exit 1; }

AG="$(git rev-parse --abbrev-ref HEAD)"
FEJ="$(git rev-parse --short HEAD)"
TAVOLI="$(git rev-parse --short origin/main 2>/dev/null || echo ismeretlen)"

echo "--- mobil-ota ($(date '+%Y-%m-%d %H:%M:%S %Z')) ---"
echo "mod        $MIT"
echo "klon       $KLON"
echo "ag         $AG"
echo "fej        $FEJ"
echo "origin     $TAVOLI"
echo "EAS ag     $AG_NEV"
echo "valtozat   $VALTOZAT"
echo "platform   $PLATFORM"

# ORZO: ami ITT all, az megy ki a telefonra. Egy elavult klonbol egy OTA
# frissites REGI kodot kuld ki -- es az nem hibazik, csak rossz.
if [ "$FEJ" != "$TAVOLI" ]; then
  echo
  echo "MEGALLOK: a klon feje NEM egyezik az origin/main fejevel."
  echo "   Egy OTA frissites AZONNAL a telefonokra megy: ami itt all, az megy ki."
  echo "   Huzd ra eloszor:"
  echo "     bash /home/marveen/marveen/scripts/git-auth.sh -C $KLON pull --ff-only origin main"
  exit 3
fi

# ES A MASODIK ORZO, AMIT A FEJ-EGYEZES NEM FED LE: a NEM COMMITOLT valtozas.
# Az `eas update` a MUNKAFABOL csomagol (a Metro a fajlrendszerbol olvas), nem a
# git-bol -- tehat egy felkesz szerkesztes ugyanugy kimegy a telefonokra, mint
# egy beolvadt commit, es a fenti fej-osszevetes ezt NEM latja: a fej attol meg
# egyezik. (Hogy a csomagolas pontosan a munkafat veszi, FELTEVES: `--input-dir`
# nelkul nem tudtam kozvetlenul merni. A szigor iranya viszont eldontheto: egy
# folosleges megallas HANGOS es egy sorral feloldhato, egy kimeno felkesz kod
# NEMA.)
PISZOK="$(git status --porcelain | head -20)"
if [ -n "$PISZOK" ]; then
  echo
  echo "MEGALLOK: a munkafa NEM tiszta. Ami itt all, az megy ki a telefonokra:"
  echo "$PISZOK" | /usr/bin/sed 's/^/     /'
  echo "   Commitold vagy tedd felre, mielott kiadsz."
  exit 5
fi

cd "$KLON/apps/mobile" || exit 1

# === A TELEPITES A LOCKFILE-E (acrobot 76243, merve 2026-12-17) ===
#
# A MERT ESET: december 9 ota EGYIK telefonos OTA sem ert celba. A 26. build (82f66d15) iOS runtime-ja c46f20c7, a 12-15-i
# production OTA-ke 56e821bc. Az apps/mobile nativ fajljai (minden, ami nem src) a ket commit kozott AZONOSAK voltak. Az ok a
# kiado klon node_modules-a: 2026-10-06-i telepites (expo 57.0.11, expo-updates 57.0.12, react-native 0.86.2), mikozben a
# lockfile mar SDK 58 (expo 58.1.1, react-native 0.88.1). Az `eas update` a helyi node_modules-bol szamolja az ujjlenyomatot ES
# abbol is csomagol: ugyanazon a fejen az elavult telepitessel 56e821bc jott, egy friss `npm ci` utan c46f20c7. A fej-egyezes
# es a tiszta munkafa ezt NEM latja: a node_modules gitignore alatt all.
#
# EZERT: ha a node_modules nem a lockfile-e, `npm ci` (merve: 11 masodperc), es utana ujra merunk. Ha akkor sem egyezik, megallunk.
if ! /usr/bin/python3 "$HELPER" telepites . >/dev/null; then
  echo
  echo "A node_modules NEM a lockfile-e: $(/usr/bin/python3 "$HELPER" telepites . | head -c 300)"
  echo "   friss telepites (npm ci), mielott barmit szamolnank vagy kiadnank..."
  # futasonkent sajat fajl: egy rogzitett nev a /tmp-ben az elso felhasznaloe marad, a masik nem tud bele irni (acrobot 88597)
  NPM_NAPLO="$(mktemp "${TMPDIR:-/tmp}/mobil-ota-npm-ci.XXXXXX")" || { echo "MEGALLOK: nem tudok naplofajlt letrehozni (${TMPDIR:-/tmp})." >&2; exit 6; }
  if ! npm ci --no-audit --no-fund >"$NPM_NAPLO" 2>&1; then
    echo "MEGALLOK: az npm ci elbukott ($NPM_NAPLO)." >&2
    exit 6
  fi
  if ! /usr/bin/python3 "$HELPER" telepites . >/dev/null; then
    echo "MEGALLOK: az npm ci utan sem egyezik a node_modules a lockfile-lal: $(/usr/bin/python3 "$HELPER" telepites .)" >&2
    exit 6
  fi
  echo "   a node_modules most a lockfile-e."
fi

# A VART runtimeVersion, a kiadas ELOTT. Ez a lepes teszi a kiadast
# ellenorizhetove: utana a kiirt ertek OSSZEVETHETO azzal, amit a CLI mond.
# ES ITT AZ ELOTAG MARAD, HOLOTT A KIADASBOL KIVETTUK. Ez NEM kovetkezetlenseg:
# a ket hivas ket kulonbozo rendszerbol veszi a valtozot.
#
#   eas update                az `--environment production` betolti a SZERVER
#                             oldali EAS valtozokat, koztuk az APP_VARIANT-ot
#   @expo/fingerprint CLI     NEM hitelesit es nem lat EAS-kornyezetet, tehat
#                             csak a HELYI process.env-bol dolgozik
#
# Merve: elotag nelkul a helyi szamolas 3f496632-t ad (a "development" valtozat),
# elotaggal ba70c226-ot -- es a masodik az, amit a kiadas kiir. Ha valaki
# "egysegesitesbol" innen is kiveszi, a szaraz ag egy HAMIS CELT fog mutatni,
# es a kiadas utani osszevetes ertelmetlenne valik.
ujjlenyomat() {
  local platform="$1"
  APP_VARIANT="$VALTOZAT" npx --no-install @expo/fingerprint \
    fingerprint:generate . --platform "$platform" 2>/dev/null \
    | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin)["hash"])' 2>/dev/null
}

echo
echo "--- vart runtimeVersion (APP_VARIANT=$VALTOZAT) ---"
# csak a valasztott platform(ok)ra: amit nem adunk ki, annak a celja itt zaj volna
IOS=""
AND=""
[ "$PLATFORM" != "android" ] && IOS="$(ujjlenyomat ios)"
[ "$PLATFORM" != "ios" ] && AND="$(ujjlenyomat android)"
[ "$PLATFORM" != "android" ] && echo "  ios       ${IOS:-(nem szamolhato)}"
# AZ ANDROID SOR SZOVEGE MERESBOL JON, NEM BEEGETVE -- ES EZT EGY MERT ESET
# TANITOTTA MEG (acrobot, 2026-09-17 18:33). Az elso valtozatom azt ALLITOTTA,
# hogy a kiirt android ertek "NEM a cel". Nalam igaz volt; NALA NEM, mert az o
# klonjaban ott all a google-services.json (1610 bajt, 600 mod). Ugyanaz a
# szoveg ket gepen, az egyiken hazugsag. A dontő adat tehat MERT adat, nem
# feltetelezes.
#
# ES A KRITERIUM NEM A LETEZES, HANEM AZ OLVASHATOSAG (nautilus merese,
# 2026-09-18). A ket eset, amit a `-f` nem valaszt szet:
#
#   a fajl nincs ott           -f hamis, -r hamis   egyeznek
#   ott van, de 600/marveen    -f IGAZ,  -r HAMIS   a `-f` OSSZEVETHETO-t
#                                                   allitana, pedig az ujjlenyomatot
#                                                   szamolo folyamat el sem olvassa
#
# A flotta agensei sajat OS-felhasznalo alatt futnak, a klonokban levo titkok
# marveen tulajdonuak: a masodik eset nem elmeleti.
#
# ES A VALTOZO-AG UGYANEZ: a `-n "$GOOGLE_SERVICES_JSON"` csak azt nezte, hogy
# BE VAN-E ALLITVA, a celt nem -- egy elgepelt utvonal is "megvan"-t adott. Ezert
# hasznaljuk a valtozot UTKENT, es azon futtatunk `-r`-t.
# az android sor es a magyarazata csak akkor, ha az android is kimegy (OTA_PLATFORM all vagy android)
if [ "$PLATFORM" != "ios" ]; then
  TITOK="${GOOGLE_SERVICES_JSON:-google-services.json}"
  if [ -r "$TITOK" ]; then
    ANDROID_MEGJEGYZES="OSSZEVETHETO (a google-services.json megvan)"
  else
    ANDROID_MEGJEGYZES="NEM a cel -- lasd lent"
  fi
  echo "  android   ${AND:-(nem szamolhato)}   <- $ANDROID_MEGJEGYZES"
  echo
  if [ -r "$TITOK" ]; then
    echo "  A google-services.json OLVASHATO ($TITOK), tehat az android ujjlenyomat"
    echo "  kap bemenetet ott, ahol nalad kulonben hianyozna."
    echo
    echo "  DE EZ CSAK AZ OLVASHATOSAGOT MERI, A TARTALMAT NEM -- es a tartalom is"
    echo "  beleszamol."
    echo "  Merve (2026-09-17): ugyanazon a fan a fajl NELKUL 2c93a755, a valodi"
    echo "  kiadassal a5666bdb. A ket szelso ertek pinnelheto, mert a bemenetuk adott."
    echo "  A KOZEPSO NEM: barmilyen nem-valodi tartalom HARMADIK, mind a kettotol"
    echo "  kulonbozo hasht ad -- de hogy MELYIKET, az attol fugg, mi all a fajlban."
    echo "  (A repos parja ugyanide 1ecf6378-at ir, mert MAS dummyval merte. Egyik sem"
    echo "  elavult: egy szam bazis nelkul nem referencia.)"
    echo "  Harom allapot, harom hash. Ha tehat a fenti android ertek nem egyezik a"
    echo "  telepitett buildevel, az"
    echo "  elso kerdes ne az legyen, hogy a kiadas rossz, hanem hogy UGYANAZ-e a fajl,"
    echo "  mint ami a build gepre megy."
  else
    if [ -e "$TITOK" ]; then
      echo "  A google-services.json OTT VAN, DE EZ A FOLYAMAT NEM OLVASSA ($TITOK)."
      echo "  Nem hianyzik: a jogosultsaga zarja ki. Az ujjlenyomat ettol ugyanugy"
      echo "  bemenet nelkul szamol, mintha ott sem lenne."
    else
      echo "  A google-services.json NINCS ITT (gitignore alatt all, a build gepen EAS"
      echo "  titokkent erkezik)."
    fi
    echo "  A TARTALMA benne van az android ujjlenyomatban."
    echo "  A fenti android ertek tehat egy HARMADIK allapotrol szol -- ne hasonlitsd"
    echo "  a telepitett buildehez. Az iOS ertek az, amit ossze lehet vetni."
  fi
fi

# KIADAS ELOTT, NEM UTANA: google-services.json nelkul az android runtime-ot nincs mivel osszevetni, es az `eas update` is mas
# bemenetbol szamolna. Utana mar keso: kint van (barracuda, 2027-01-01: a kimaradt osszevetes ZOLD-et irt).
if [ "$MIT" = "kiadas" ] && [ "$PLATFORM" != "ios" ] && [ ! -r "${GOOGLE_SERVICES_JSON:-google-services.json}" ]; then
  echo
  echo "MEGALLOK: android is kimenne, de a google-services.json nem olvashato (${GOOGLE_SERVICES_JSON:-google-services.json})." >&2
  echo "   Add meg a GOOGLE_SERVICES_JSON utvonalat, vagy add ki csak az iOS-t: OTA_PLATFORM=ios." >&2
  exit 7
fi

if [ "$MIT" = "szaraz" ]; then
  echo
  echo "--- a parancs, ami KIADASKOR futna ---"
  echo "  npx --yes eas-cli@24.8.0 update \\"
  echo "    --branch $AG_NEV --environment $VALTOZAT --platform $PLATFORM \\"
  echo "    --message \"<uzenet>\" --non-interactive --json"
  echo "  (kiadas elott: a legutolso $VALTOZAT build runtime-ja egyezzen a fenti ertekkel; kiadas utan: a kiadotte is)"
  if [ "$PLATFORM" = "all" ]; then
    echo
    echo "  Ha a gep keves memoriaval OOM-mal all le az exportnal: OTA_PLATFORM=ios, majd OTA_PLATFORM=android."
  fi
  echo
  echo "SZARAZ FUTAS: semmi nem ment ki. Kiadashoz: mobil-ota.sh kiadas \"az uzenet\""
  exit 0
fi

if [ -z "$UZENET" ]; then
  echo
  echo "MEGALLOK: a kiadashoz uzenet kell (a masodik argumentum)." >&2
  echo "   Az uzenet az, amibol ket het mulva kiderul, MIT kuldtunk ki." >&2
  exit 2
fi

if [ ! -r "$TOKEN_FILE" ]; then
  echo
  echo "MEGALLOK: a token nem olvashato: $TOKEN_FILE" >&2
  echo "   Ez RENDSZER-retegu korlat (fajl-mod es csoport-tagsag), nem harness:" >&2
  echo "   a fajl marveen:sec-expo 640 modban all. Aki marveen alatt fut, latja." >&2
  exit 4
fi

export EXPO_TOKEN
EXPO_TOKEN="$(cat "$TOKEN_FILE")"

# === A CEL LETEZIK-E: a legutolso production build runtime-ja (acrobot 76243) ===
#
# Egy OTA csak azt a buildet eri el, aminek a runtime-ja UGYANAZ. Ha a helyben vart ertek nem egyezik a legutolso production
# buildevel, a frissites egy nem letezo celkozonsegnek menne ki: NEMA hiba (a CLI zold, a telefon a beepitett kodot futtatja).
# Ezert itt megallunk, kiadas ELOTT. Az android is mindig osszevetodik, ha kimegy (az olvashatatlan google-services.json fent megallit).
# A BUILD-PROFIL PLATFORMONKENT MAS (acrobot 76252, merve): az android production build a `production-apk` profillal keszul
# (eas.json: production-apk extends production, apk), a `production` profilon android build nincs, es a lista ures volna. A
# preview mindket platformon `preview`. Felulirhato: ANDROID_BUILD_PROFILE.
build_profile() {
  if [ "$1" = "android" ] && [ "$VALTOZAT" = "production" ]; then
    echo "${ANDROID_BUILD_PROFILE:-production-apk}"
  else
    echo "$VALTOZAT"
  fi
}
# a kiadas koztes fajljai: futasonkent sajat mappa, ugyanazert, amiert a naplo
FUTAS="$(mktemp -d "${TMPDIR:-/tmp}/mobil-ota.XXXXXX")" || { echo "MEGALLOK: nem tudok ideiglenes mappat letrehozni (${TMPDIR:-/tmp})." >&2; exit 1; }
build_runtime() {
  local platform="$1" out="$FUTAS/build-$1.json"
  npx --yes eas-cli@24.8.0 build:list --platform "$platform" --buildProfile "$(build_profile "$platform")" --status finished \
    --limit 1 --json --non-interactive >"$out" 2>/dev/null || return 1
  /usr/bin/python3 "$HELPER" build "$platform" "$out"
}
CEL_HIBA=""
if [ "$PLATFORM" != "android" ]; then
  BUILD_IOS="$(build_runtime ios)"
  echo "  legutolso $VALTOZAT build, ios runtime: ${BUILD_IOS:-(nem olvashato)}"
  if [ -z "$BUILD_IOS" ] || [ "$BUILD_IOS" != "$IOS" ]; then CEL_HIBA="ios: build ${BUILD_IOS:-?}, kiadas ${IOS:-?}"; fi
fi
if [ "$PLATFORM" != "ios" ]; then
  BUILD_AND="$(build_runtime android)"
  echo "  legutolso $(build_profile android) build, android runtime: ${BUILD_AND:-(nem olvashato)}"
  if [ -z "$BUILD_AND" ] || [ "$BUILD_AND" != "$AND" ]; then CEL_HIBA="${CEL_HIBA:+$CEL_HIBA; }android: build ${BUILD_AND:-?}, kiadas ${AND:-?}"; fi
fi
if [ -n "$CEL_HIBA" ]; then
  echo
  echo "MEGALLOK: a frissites runtime-ja NEM a legutolso $VALTOZAT builde ($CEL_HIBA)." >&2
  echo "   Ez az OTA egyetlen telepitett telefont sem erne el. Uj nativ build kell (mobil-build.sh), vagy a node_modules/fej rossz." >&2
  exit 7
fi

echo
echo "=== KIADAS a(z) $AG_NEV agra, platform: $PLATFORM ==="
# AZ `APP_VARIANT=` ELOTAG SZANDEKOSAN NINCS ITT. A szerver oldalon all
# (merve acrobot altal, 2026-09-17 18:31: az `eas env:list --environment
# production` kiirja), es az `--environment production` betolti. Egy helyi
# elotag CSENDBEN FELULIRNA azt, amit a projekt beallitasa mond -- es epp
# akkor lenne a legveszelyesebb, amikor a ketto ELTER, mert addig ugyanazt
# mondjak, tehat a kulonbseg nem latszik.
#
# HA EZ VALAHA VISSZAKERUL, elotte merd le: all-e meg a szerver oldalon.
KIADAS_JSON="$FUTAS/update.json"
npx --yes eas-cli@24.8.0 update \
  --branch "$AG_NEV" \
  --environment "$VALTOZAT" \
  --platform "$PLATFORM" \
  --message "$UZENET" \
  --non-interactive \
  --json >"$KIADAS_JSON"
allapot=$?
cat "$KIADAS_JSON"

# === KIADAS UTAN: A FRISSITES RUNTIME-JA A BUILDE-E (acrobot 76243) ===
# A CLI-tol kapott (nem a helyben szamolt) runtime-ot vetjuk ossze a legutolso production buildevel. Eltereskor PIROS.
UTANA_HIBA=""
if [ "$allapot" -eq 0 ]; then
  if [ "$PLATFORM" != "android" ]; then
    KI_IOS="$(/usr/bin/python3 "$HELPER" update ios "$KIADAS_JSON")"
    [ "$KI_IOS" = "$BUILD_IOS" ] || UTANA_HIBA="ios: kiadott ${KI_IOS:-?}, build ${BUILD_IOS:-?}"
  fi
  if [ "$PLATFORM" != "ios" ]; then
    KI_AND="$(/usr/bin/python3 "$HELPER" update android "$KIADAS_JSON")"
    [ "$KI_AND" = "$BUILD_AND" ] || UTANA_HIBA="${UTANA_HIBA:+$UTANA_HIBA; }android: kiadott ${KI_AND:-?}, build ${BUILD_AND:-?}"
  fi
  if [ -n "$UTANA_HIBA" ]; then
    echo
    echo "PIROS: a kiadott frissites runtime-ja NEM a legutolso $VALTOZAT builde ($UTANA_HIBA)." >&2
    echo "   A telefonok NEM kapjak meg. Szolj acrobotnak; a javitas uj nativ build vagy egy helyes OTA." >&2
    allapot=8
  else
    echo
    echo "ZOLD: a kiadott frissites runtime-ja a legutolso $VALTOZAT builde (${KI_IOS:-}${KI_AND:+ / $KI_AND})."
  fi
fi

echo
echo "--- utana: VESD OSSZE ---"
if [ "$PLATFORM" != "android" ]; then
  echo "  a fent kiirt ios ertek:  ${IOS:-(nem szamolhato)}"
  echo "  a CLI altal kiirt ios runtimeVersion: lasd a fenti kimenetet"
  echo "  Ha a ketto NEM egyezik, a frissites MAS celkozonsegnek ment ki."
else
  echo "  az android ertek itt csak akkor vetheto ossze, ha fent OSSZEVETHETO allt (lasd a google-services.json sorat)"
fi
if [ "$PLATFORM" != "all" ]; then
  echo
  echo "  CSAK A(Z) $PLATFORM CSOMAG MENT KI (kilepes: $allapot). A masik platformot ugyanarrol a fejrol ($FEJ)"
  echo "  most futtasd: amig nem megy ki, a ket platform mas kodot futtat."
fi
exit "$allapot"
