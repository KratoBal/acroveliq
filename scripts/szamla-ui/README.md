# Számlázási felület-kapu (barracuda, acrobot 75141, kártya 755826c0)

A TESZT OS-en a felületen kattint végig, ahogy Luca és Balázs. Minden lépés állítással (szám a mezőből és az összesítőből, felirat, gomb, és visszaolvasás az API-ból), és képpel.

    node /home/marveen/marveen/scripts/szamla-ui/kapu.mjs            # minden lépés (1-14, 16, 17, 20)
    node /home/marveen/marveen/scripts/szamla-ui/kapu.mjs 3,4        # csak a lánc és a sztornó

Kimenet: soronként OK/FAIL, a végén ZOLD vagy PIROS (kilépési kód 0 vagy 1). Képek és eredmeny.json: `futasok/<UTC idő>/`.

**Hová ír, és mivel fut.** `SZAMLA_KAPU_KI`: a mappa, ahová a lap, a `futasok/` és a 20. lépés készletfájlja kerül. `SZAMLA_KAPU_BONGESZO`: a rögzített Playwright, böngésző és pdfjs mappája. Mindkettő teljes út. Nélkülük a kapu barracuda mappájába ír (`agents/barracuda/szamla-ui`), és nautilus rögzített böngészőjét használja; az éjszakai futás marveen saját mappáit adja meg, a kiadás csak az ottani lapnak hisz.

**Egyszerre egy kapu fut.** Ha a zár foglalt, a `kapu.mjs` 75-ös kóddal kilép, és semmihez nem nyúl, a laphoz sem. A zár a repó `scripts/szamla-ui` mappáján van (`flock`), ezért más mappából és más felhasználóval indított kapura is érvényes. A külön futó lépésekre (15, 18, 19, 21) nem.

**Takarítás a teljes futás elején** (acrobot 82027, 82034): a 11. és a 17. lépés korábbi, nyitott rendeléseinek lezárása (`kapu-rendeles-zar.mjs`; a lezárásról nem megy levél), és a 14 napnál régebbi képek törlése (`futasok-takarit.mjs`). Ha nem sikerül, egy `TAKARÍTÁS:` sor mondja ki, a kaput nem teszi pirossá. A 6. és a 9. lépés a saját nyitott előlegét a végén sztornózza; ez viszont állítás (6.3, 9.4), mert az előleg sztornóját más lépés nem méri.

**A futás jele** (cégnevekben, címekben, hivatkozásokban) nap és idő: `261225165420`. A 2026-12-26 előtti rendeléseken csak idő van, a minták azt is ismerik.

**Kiadási kapu (acrobot 75141):** számlázást érintő éles kiadás csak zöld futás után. A PIROS sor neve megmondja, mi hibás.

## A gépi lap: `utolso-kapu.json` (acrobot 81688, kártya 8397a6af)

Az éles kiadás ebből tudja, lefutott-e a teljes kapu. A szabályai a `kapu-lap.mjs`-ben vannak, a próbái a `kapu-lap.test.mjs`-ben (`node --test`, hálózat nélkül).

- **Az olvasó a `green` mezőt nézze**, és vesse össze a `commit`-ot azzal, amit kiadna. A `failed` zöld lapon sem üres: az ismert környezeti piros (9.3) teljes névvel benne van.
- `green: true` csak akkor, ha minden lépés lefutott, a piros sorok mind ismert kivételek (a teljes nevük szerint, nem a számuk szerint: a teszt-fiókon a 9.3 valódi állítás), és a teszt OS commitja a futás elején és végén ugyanaz. Egyébként a `reasons` mondja meg, miért nem.
- Csak a teljes futás írja. Részfutás (`kapu.mjs 11,16`) és az előnézet nélküli futás (`KAPU_ELONEZET_NELKUL`) nem nyúl hozzá.
- Induláskor `green: false` kerül rá, így félbeszakadt futás után sem marad rajta régi zöld.
- A `kapu.mjs` kilépési kódja a 9.3 miatt zöld lapnál is 1.
- A `folder` a futás képmappája.

## Lépések

| # | Mit csinál a felületen | Fő állítások |
|---|---|---|
| 1 | új számla, egyedi tétel, 6 db; nettó egységár, majd a bruttó mezőbe EGY darab ára | sor és összesítő 7 620; a bruttó egységár 1270 a nettó 1000-et adja; a fejléc „Bruttó egységár”, a sor összese külön (#3540) |
| 2 | típusváltás számla, díjbekérő, szállítólevél, díjbekérő; mentés, újratöltés | a cím követi a típust, nincs lapszintű hiba, a mentett vázlat PROFORMA (#3530) |
| 3 | díjbekérő kiállítása, előleg belőle, végszámla az előlegből (+1 többlet-tétel), előnézet, kiállítás | levonó sor az előleg számával, -127 000; tételek 190 500, fizetendő 63 500; a kiállított bruttó 63 500 (#3532) |
| 4 | a végszámla sztornója a részleteken, az előleg lapján újra Végszámla készítése, új vázlat, kiállítás | a gomb újra látszik (#3538), az új vázlat -vegszamla-2, kiállítva 63 500 |
| 5 | ajánlat: Új cég (NAV-os űrlap), Új magánszemély, ajánlat létrehozása; fejezet és tétel (100 000 nettó, 27%), mérföldkő 60/40, publikálás, elfogadás rögzítése, projektindítás | az űrlapok nyílnak (#3535), az ajánlat létrejön; a projekt áll (PRJ-), az 1. mérföldkő díjbekérő-vázlata kész, a 2. még előkészíthető; a vázlat bruttója 76 200, egy „Előleg (60%), <ajánlatszám>” sor, a hivatkozás az ajánlat száma |
| 6 | sima számla ugyanarra a munkára (az előkészítés az API-n), majd más hivatkozással | ugyanarra: nem áll ki, az ablak megnevezi az előleget (#3533); másra: az ablak megnevezi, a Kiállítom csak a pipa után él (#3539) |
| 8 | új sima számla (1 270 bruttó), kiállítás után AZONNAL Kifizetés rögzítése a részleteken: 1273, 1270, majd még 100 | az űrlap a bruttót kínálja; 1273-at nem rögzít, és a nyitott összeget (1270) nevezi meg, nem a hiányzó Számlázz.hu-adatot (#3543); 1270-et rögzít; utána 100-at sem (nincs dupla). A szerver 2 Ft túlfizetést tűr (kerekítés), ezért a „fölötte” 1273. Álszámlázón a szerver a saját kiállítás bruttójából mér; az éles ág (a számla behúzása a Számlázz.hu-ból) itt nem fut |
| 9 | díjbekérő, előleg a felületen, és a kiállított előleg PDF-je (pdf-szoveg.mjs, pdfjs) | a PDF-en „Pénzügyi teljesítést nem igényel” (#3563); álszámlázón (TESZT- szám) KÖRNYEZET-piros, mert a PDF minta |
| 10 | a 9. lépés előlegszámlája, álszámlázón: a kimenő XML fejléc-megjegyzése a TESZT PDF-en (#3585 óta, ékezet nélkül) | „Penzugyi teljesitest nem igenyel” a lapon (#3563). A mi XML-ünket méri, nem a Számlázz.hu nyomtatványát (az a 9.3). Kalibrálva: a #3585 előtti teszt OS-en (640caab7) piros |
| 11 | webshop-rendelésből számla (lepes11.mjs): két saját teszt-rendelés a teszt kirakaton (céges vendég, GLS, utánvét), a rendelés adószámára egy-egy OS-partner az API-n: A cím nélkül, B más címmel (két rögzített, nyilvános, a NAV-ban létező cégadószám, acrobot 76011; futás előtt a korábbi Kapu11 partnerekről lekerül az adószám, kapu11-takarit.mjs); az OS-ben visszaigazolás (a levele a teszt-gyűjtőbe megy), Számla kiállítása | (a) a teszt-ablak kimondja, hogy nem készül valódi számla; (b) A-nál nincs eltérés-mondat, a Kiállítom él; (c) a kiállított számla vevője a rendelés cége és adószáma; (d) B-nél az eltérés megmarad, és a „Partner frissítése a rendelés adataival” gomb oldja (B-t nem állítja ki). Balázs rendeléseihez nem nyúl. A #3587 előtt piros (0/5), utána ZÖLD (5/5, 73684abf). 11.6 (#3591): eltérés-állapotban is TESZT-SZERVER mondat; a 529c2c13-on piros, a df224ad9-en ZÖLD (6/6). A webshop átmeneti 503-ja a frissítés utáni összegzőn piros 11.5-öt adhat: újrafuttatás |
| 12 | módosított ajánlat végszámlája (S2, #3514, #3614): ajánlat egy 100%-os mérföldkővel (100 000 nettó, 27%), elfogadás, projekt, a mérföldkő-díjbekérő és az előleg kiállítva; az elfogadott ajánlat Új verziója egy többlet-tétellel (50 000 nettó), publikálás a részletek Publikálás gombjával (#3625 óta az elsődleges; a PDF-lap Verzió publikálása kontrollként látszik); végszámla az előlegből | a díjbekérő és az előleg 127 000; a v2 elfogadott (az elfogadás átszáll); a vázlatban EGY „Módosítás a díjbekérő óta, <ajánlat> v2” sor 50 000 @27%; tételek 190 500, fizetendő 63 500; kiállítva 63 500. Mellékes tény: az elfogadott ajánlat részletein a v2 piszkozatnak nincs Publikálás gombja (a v1 Kiküldése az elsődleges), a publikálás a PDF-lapon van. Első zöld futás: 20261221T173429, teszt OS 1b91e707 |
| 13 | kártyás webshop-számla kifizetett-jelölése a Stripe elszámolásból (#3631, lepes13.mjs): a teszt bolt valódi teszt-módú Stripe elszámolásán a „Futtatás most” útja korhatár nélkül, PRÓBA (dry) állásban | az elvárt listát a kapu maga számolja (elszámolás-sorok és számla-lista), és a terv betűre ez: számlaszám, bruttó, budapesti nap, Stripe-tétel; visszatérített fizetés számlája nincs benne; beírva 0; a Napi jelölés lapon látszik. FELTÉTEL: a teszt OS-en STRIPE_MARK_PAID=dry, és SOHA nem auto vagy live: az író az álszámlázós teszten is a valódi Számlázz.hu-klienst hívja, ezért ilyenkor a kapu nem indít futást, hanem piros. Kalibráció: lepes13-kalibracio.mjs. NEM méri: magát a beírást (auto) |
| 14 | számlaszám a cella-elválasztóval széteső címkéből (#3627, lepes14.mjs): rögzített mintafájl (minta-3627.mjs) egy PDF nélküli bejövő számla csatolásán, megerősítés nélkül | az OS 409-et ad a kiolvasott számmal (73645128); a „Previous, Invoice, #” hivatkozott számot nem veszi sajátnak; a soron utána sincs PDF (nem tárol). A #3627 előtti kód ugyanezen a fájlon nem talál számot: minta-3627-regi-kod.mjs |
| 15 | KÜLÖN fut (lepes15.mjs), nem része a kapunak: a készlet egyszer mozog, pénztári eladás számlája és csomagos számla (#3655, #3660) | a fájl feje írja le; a végén visszaállítja a készletet |
| 16 | a 11. lépés A rendelésén (ezért csak a 11-gyel együtt: `kapu.mjs 11,16`), lepes16.mjs: a számla sztornója, majd új számla a rendelés lapjáról | a lap megnevezi a sztornózott számlát, és újat kínál; az új ugyanazokkal a sorokkal és összeggel kiáll; harmadikat nem kínál (#3652). NINCS KALIBRÁLVA: a #3652 előtti kódon nem futott. A 16.1 (#3653, a sor egysége) két terméket néz: egy „db” és egy „10 ml” egységűt (faunacrml), így egy beégetett „db” piros lenne. Első futás a „10 ml”-es termékkel: 2026-12-25, 676457bb, zöld |
| 17 | egy nyomás, egy levél (#3675), lepes17.mjs: saját előre utalásos teszt-rendelés MPL házhozszállítással (döntés szerint előre utalás csak MPL-nél választható, acrobot 81628); díjbekérő kiküldése, újraküldés elveszett válasszal, ismételt nyomás, szándékos újraküldés, régi állapotú lap | a levelek száma a teszt OS levélgyűjtőjéből, a díjbekérő PDF-nevére: 1, +1, +0, +1, +0 (409); végig egy díjbekérő. Kalibrálva (2026-12-25, 6ca6c2cd): `lepes17.mjs --kalibral` a kulcs nélkül küld, ahogy a #3675 előtti lap, és pontosan a 17.3 és a 17.5 piros. NEM méri: a „nem tudjuk, kiment-e” ágat (#3677, #3683) és a sikertelen küldést (#3678), mert a gyűjtő mindig válaszol. Futásonként 3 levél megy a gyűjtőbe, @example.test címre |
| 18 | KÜLÖN fut, 2026-12-25, 676457bb: #332 5/5, #333 6/6, #345 2/3 (a 18.8 piros: a szerver a partner-eltérés miatt utasított el, a negatív összeg szabályáig nem jutott; azt a szerver tesztje méri) (lepes18.mjs fedezett / visszairt / negativ order_...): ajándékkártyával fedezett rendelés számlája (#3720, #3722, #3724), és negatív végösszegű rendelés (#3723) | a fájl feje írja le; a fedezett és a visszairt elhasználja a rendelést. NINCS KALIBRÁLVA. NEM méri a kimenő XML „fizetve” jelölését |
| 19 | KÜLÖN fut, 2026-12-25, 676457bb: 5/5 a #327-en; a 19.3 a futás után került a sztornó mögé, abban a formában külön hívással mérve (lepes19.mjs order_...): számlázott, majd a Medusa adminban lemondott rendelés (#3731) | nem kínál státuszt, csomagot, új számlát; a szerver a státuszt és az új számlát 409-cel elutasítja; a számla sztornózható. A csomag tiltását csak a lapon nézi. NINCS KALIBRÁLVA. Elhasználja a rendelést. Menete: a kapu után a 16. lépés Kapu11A rendelését acrobot lemondja a teszt Medusa adminban, és azon kell lefuttatni. Legutóbb 2026-12-25, ed0c0fe2, #361: 5/5 |
| 20 | a teljes kapu utolsó lépése (acrobot 81688), külön is fut; első futás 2026-12-25, 676457bb: 20/20 (lepes20.mjs): pénztári visszavétel és az eladás számlája (#3666, #3671) | részleges visszavétel, sérült darab, a visszajáró pénz és a napi összesítő; a számlán csak a megtartott áru; elveszett válasz után egyszer rögzül; a visszavétel előtti számla sztornót kér; a végén minden visszajön. A készletet visszaállítja; ha a futás közben megszakad, a következő futás teszi vissza a `keszlet-fuggo.json` fájlból (ha a teszt OS közben új adatmásolatot kapott, ezt a fájlt kézzel törölni kell). NINCS KALIBRÁLVA. NEM méri: régi eladások (csak egyben vehető vissza), pontok, két pénztár egyszerre |
| 21 | KÜLÖN fut (lepes21.mjs order_...), mert előtte acrobot lemondja a rendelést a teszt Medusa adminban: lemondott, átutalással fizetett rendelés pénze (#3737, #3738). A rendelést a `lepes21-elokeszit.mjs` csinálja: előre utalás MPL-lel, díjbekérő (egy levél a teszt-gyűjtőbe), beérkezés rögzítve. A `--csak-olvas` semmit nem rögzít, bármelyik rendelésen futhat | a lapon „Visszautalandó: X” a beérkezett összeggel, „Visszatérítve” sem a lapon, sem a listán; más összeg 409; rögzítés után összeg, nap, név, és a lap nem kér újabb utalást; a második hívás (más nappal) az első rögzítést adja; egy „Visszautalás rögzítve” sor az Előzményekben; a kártyás lemondott rendelésen (#31) a „Visszatérítve” megmarad. Kalibrálva az olvasó rész (2026-12-25, 9ec76741, a #3738 előtt, a #315-ön): pontosan a 21.4 piros, 5/6. A nap alakja (2026. 12. 25., óra nélkül: 21.9, 21.13) a #3738 utáni lapot várja. Első teljes futás 2026-12-25, eda69fcd, #356: 12/13; a 21.8 pirosa a kapu hibája volt (a dátummező alakja), javítva 2026-12-25, ed0c0fe2, #358: 16/16. A rögzítő rész NINCS KALIBRÁLVA. NEM méri: hogy a pénz tényleg elment, a vevő saját lapját, a részben visszautalt pénzt. Segéd: `lepes21-lista.mjs` (mely rendelések), `lepes21-lap.mjs` (egy lap szövege és képe), mindkettő csak olvas |
| 7 | partner űrlap: Kitöltés a NAV-ból | a hívás nem 403 (#3534), a név kitöltődik vagy emberi mondat jön; 503-nál a KÖRNYEZET sora piros |

**Nem kalibrált lépések (16, 18, 19, 20).** Egy zöld futásuk azt mutatja, hogy a mostani kód jó, azt nem, hogy a lépés a hibát észrevenné. Külön példányt a javítás előtti kóddal nem állítunk fel (acrobot 81622). Ami a kalibráláshoz kellene, mindegyiknél egy külön teszt OS álszámlázóval:

- 16: a #3652 előtti kód és egy számlázott webshop-rendelés; a 16.1-hez a #3653 előtti kód és egy nem „db” egységű termék.
- 18: a #3718, a #3720, a #3722, a #3723 és a #3724 előtti kód, hozzá a teszt bolt, egy ajándékkártyával teljesen fizetett, egy díjbekérős, visszaírt többletű és egy negatív végösszegű rendelés.
- 19: a #3731 előtti kód és egy számlázott, majd a Medusa adminban lemondott rendelés.
- 20: a #3666 előtt visszavétel nem volt, ott a lépés el sem indul. Az elveszett válaszhoz (20.10-20.12) a #3671 kapcsolathiba-javítása előtti lap, a számlához (20.8) a visszavételt nem levonó számla-kód kellene.

Időzítésfüggő lelet (2026-12-16): a végszámla-vázlaton Előnézet, utána Kiállítás néha „időközben más is mentette” hibával megáll. Ha előjön, a kapu külön PIROS sorban rögzíti, majd újratöltés után folytat, ahogy egy ember tenné.

**Következő lépés (még nincs megírva):** az automatikus előleg (BILLING_AUTO_ADVANCE=on, kifizetett díjbekérő, #3546/#3549).

## Korlátok

- A teszt OS ma álszámlázón fut (TESZT- számok): a kapu a FELÜLETET méri, a Számlázz.hu kész bizonylatát nem. Az utóbbi a teszt-fiókos kivonat (forgatókönyv-lista, 7. szakasz).
- A NAV-lekérdezés a teszt OS-en 2026-12-25-én HTTP 200-zal válaszolt (korábban 503). A 7. lépés érvénytelen adószámot kérdez, ezért a név kitöltését ma sem méri.
- A kapu bizonylatokat állít ki a teszt OS-en (papír alapú; levél a 11., a 17. és a 18. lépésben megy, a teszt-gyűjtőbe: a visszaigazolás levele nem kapcsolható ki, #3785). Éles rendszert nem érint: a cím a kódban `staging`-re szűkítve.
- A jelszó fájlból jön, kiírás nélkül (kozos.mjs).

## Fájlok

- `kapu.mjs`: a lépések. `kozos.mjs`: mappák, zár, belépés, API, futás-napló. `kapu-lap.mjs`: a gépi lap. `kapu-lap.test.mjs`: a lap, a zár, a takarítás és a minták próbái. `kapu11-takarit.mjs`, `kapu-rendeles-zar.mjs`, `futasok-takarit.mjs`: takarítás.
