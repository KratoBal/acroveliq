# futtat: strukturált parancsfuttató

Az acrovelIQ token-brief 2. pontja (2026-10-12). A nagy kimenetű parancsok (teszt, build,
typecheck, diff, nagy keresés) kimenete ne ömöljön a kontextusba, de semmi ne vesszen el.

## Futtatás

```bash
bash /home/marveen/marveen/scripts/futtat.sh run --feladat <kartya-id> -- pnpm test
bash /home/marveen/marveen/scripts/futtat.sh run --projekt acropora --feladat <kartya-id> --fajta typecheck --kontextus 10 -- pnpm typecheck
```

- **A teljes kimenet** a `logs/<projekt>/<feladat>/<időbélyeg>-<fajta>.log` fájlba kerül.
  A titkok és a személyes adatok még az írás előtt maszkolódnak.
- **A kontextusba az összefoglaló jön:**
  - kilépési kód, időtartam, fajta, sorok száma;
  - fajta szerinti kivonat:
    - teszt: a bukott tesztek neve és az első hibájuk, valamint az összesítő sorok;
    - typecheck és build: a hibák helye (`fájl:sor:oszlop TSxxxx üzenet`);
    - diff: fájlonként a `+/-`, és az összesen;
  - **hibánál mindig az első hibasor és az előtte álló N sor** (`--kontextus`, alapból 10);
  - mindig a napló útvonala, a kihagyott sorok száma és a cserék száma.
- **A kilépési kód a futtatott parancsé**, tehát egy `&&` lánc ugyanúgy megáll. Kivétel, ha a parancs el sem
  indult: `2` rossz hívásnál, `3` hiányzó vagy olvashatatlan lenyomat-listánál.
- **A fajta** a parancsból adódik (`test`, `typecheck`, `build`, `diff`, `kereses`, `egyeb`);
  `--fajta`-val felülírható.
- **Az összefoglaló** a napló mellett `.summary.json`-ként is megmarad.

## Célzott visszaolvasás

```bash
bash /home/marveen/marveen/scripts/futtat.sh olvas <naplo> --sorok 120-160
bash /home/marveen/marveen/scripts/futtat.sh keres <naplo> 'not ok' --kontextus 5
```

A keresés a fejlécet (a parancs sorát) kihagyja, a sorszámok a naplóéval egyeznek.

## Titok-szűrés és személyes adat

A szűrés sorrendben három lépés:

1. **Ismert titkok, egyirányú lenyomattal.** A `store/secret-hashes.txt` fájl sha256-okat
   tartalmaz. A futtató a kimenet minden legalább 8 karakteres szavát (és annak `=`, `:`, `@`
   menti darabjait) lenyomatolja, és ami a listán van, azt `[TITOK]`-ra cseréli. Magát a titkot
   a futtató nem tárolja.

   ```bash
   bash /home/marveen/marveen/scripts/futtat.sh lenyomat-hozzaad < titkok.txt   # soronként egy érték, csak a lenyomat íródik
   ```

   Egy meglévő lista csoportja és csoport-bitjei a hozzáadáskor nem változnak, a világ-bitjei
   viszont lekerülnek (egy kézzel 0644-re hagyott lista így 0640 lesz). Egy új lista rögtön a
   végső móddal jön létre: a projekt csoportjával 0640, nélküle 0600.

   **A lista kötelező.** Ha hiányzik vagy nem olvasható, a futtató nem fut csökkentett
   védelemmel: nem futtatja a parancsot, nem ír naplót, és `3`-as kóddal, egyértelmű
   üzenettel áll meg. Egy üres lista lista, azzal fut, de a kimenet, a napló fejléce és az összefoglaló
   kiírja, hogy üres, és csak a minták szűrtek. Ha egy ágenst most vettek fel a
   `logs-<projekt>` csoportba, a tagság a következő indulásától él, addig a futtató megáll.
   Kikapcsolni csak a `FUTTAT_LENYOMAT_NEM_KOTELEZO=1` környezeti változóval lehet (tesztekhez);
   ilyenkor a kimenet, a napló fejléce és az összefoglaló is kiírja, hogy ki van kapcsolva.

2. **Titok-alakú minták:**
   - GitHub-, Slack-, OpenAI- és Anthropic-tokenek, AWS-kulcs, JWT;
   - privát kulcs blokk;
   - `Bearer` utáni token;
   - a kapcsolati karakterlánc `felhasználó:jelszó` része;
   - `password=`, `secret=`, `token=`, `api_key=` értéke.
3. **Személyes adat:** e-mail, telefonszám, adószám, IBAN.

A csere csak a talált szakaszt érinti, a sor többi része marad: egy maszkolt e-mail egy
tesztnévben nem rontja el a kivonatot. A napló fejlécében a cserék száma áll (`cserek=N`).

## Hozzáférés és megőrzés

- **Csoport:** projektenként külön, `logs-<projekt>` (például `logs-acropora`), **nem a `fleet`**.
  A mappák 2750-es, a fájlok 0640-es jogot kapnak.
- **Ha a csoport nincs meg**, a futtató a tulajdonosra szűkít (0700/0600), és ezt kiírja: így
  szigorúbb lesz, soha nem lazább. **A csoportot telepítéskor létre kell hozni.**
- **Megőrzés:** a naplók 30 nap után törlődnek. Minden futás után takarít a saját projektjében,
  és kézzel is futtatható: `futtat.sh takarit`. Az összefoglalók megmaradnak.

## Nehéz futások: egyszerre egy a flottában (2026-11-04)

A `test`, `build` és `typecheck` fajta futás a `/tmp/flotta-nehez.lock` záron vár, ha egy másik ágens nehéz futása tart (a gép 4 mag, 8 GB; két párhuzamos tesztsor megfektette). A fájlt olvasásra nyitja, létrehozás nélkül, mert a sticky /tmp-ben más tulajdonában álló fájlt O_CREAT-tel nem nyithat meg (fs.protected_regular=2). Futtatón kívül ugyanez: `( flock 9; <parancs> ) 9</tmp/flotta-nehez.lock`. Felülírás: `FUTTAT_NEHEZ_ZAR`.

A várakozásnak felső határa van (kártya 744ceb69): alapból 1800 másodperc, `FUTTAT_NEHEZ_ZAR_MAX_MP=<mp>` (0: határ nélkül). Várakozáskor a futtató kiírja, ki tartja a zárat (PID és parancs a `/proc/locks`-ból); ha a határ lejár, a parancs NEM indul el, napló sem íródik, a kilépés 75, és az üzenet megint megnevezi a tartót. A 75 azt jelenti: "próbáld újra később", nem hibát (egy jogos, hosszú sor mögött is lejárhat). Csak a pontos `0` jelent határ nélküli várakozást; negatív vagy nem szám érték az alapértékre esik. Ne indítsd a futtatót egy olyan héjból, ami maga flock-olt a zárra: a futtató ezt a saját parancssorában felismeri, a szülő héjban nem, és akkor a határig vár.

## Legfeljebb három mag (2026-12-23)

A futtatott parancs, minden általa indított folyamattal együtt, legfeljebb 3 magot használ (`sched_setaffinity`, ugyanaz, mint a `taskset`; a gyerekek öröklik). Ok: a flotta konténere az éles géppel közös, és egy teljes commerce tesztsor a 8 mag fölé vitte a gép terhelését. Minden futás UGYANAZT a három magot kapja, tehát két egyszerre futó parancs együtt sem visz el többet.

Másik szám: `--magok N`; korlát nélkül: `--magok 0` (egy beágyazott futás a külső korlátját ezzel sem tágítja). A napló fejlécében a `magok=3/8` mutatja, hány magot kapott a futás a neki elérhetőkből.

**A határa:** csak azt fogja vissza, ami a futtatón megy át. Aki közvetlenül indít `pnpm test`-et, arra nem hat. A memóriát nem ez, hanem a heap-plafon és a memória-őr fogja (lent).

## Saját ideiglenes mappa (2026-12-31)

Minden futás saját mappát kap (`/tmp/fut-…`) a `TMPDIR`, a `TMP` és a `TEMP` változóban, és a végén a futtató törli, hibánál és megszakításnál is. Ok: az éles gép közös `/tmp`-jében 279 659 bejegyzés állt, nagyrészt tesztek ott hagyott mappái. Ha egy kilőtt futtató után marad mappa, a következő futás a 3 napnál régebbit törli, csak a sajátját.

**Ami ebből következik:** ami a futás UTÁN is kell, ne a `$TMPDIR`-be menjen. A betű szerint `/tmp`-be író szkriptet ez nem fogja meg. A közvetlenül indított vitest sem jut át rajta: ezért a két tesztbeállító maga takarít.

## Memória: heap-plafon és memória-őr (2026-12-24, kártya 91ab6ff0)

A `/proc/meminfo` a flotta konténerében a GAZDAGÉPÉT mutatja. A szabad memória ezért a gazdagép `MemAvailable` értéke és a konténer saját kerete (cgroup `memory.max` mínusz a vissza nem adható használat) közül a kisebbik. Ugyanezt a számolást használja a `memoria-or.py` (`scripts/kontener_memoria.py`).

**Heap-plafon** (`test`, `build`, `typecheck` fajta): a futás elején szabad memória mínusz 1024 MB, legfeljebb 5120, legalább 512 MB. Ha a memória nem olvasható, 1536 MB, és a napló fejléce kiírja, hogy az őr nem figyel. Ez kerül a `NODE_OPTIONS`-ba, és a nagyobb kézzel írt `--max-old-space-size` is erre csökken: a parancssorban is, és a csomag saját scriptjében is. A scriptben lévőt a futtató nem látja, ezért a futás idejére a `PATH` elejére tesz egy `node` burkolót, amelyik átírja, és továbbadja a valódi node-nak. Teljes útvonallal hívott node (`/usr/bin/node`) a burkolót kikerüli.

Mérve 2026-12-24-én (acropora-os, 8 GB-os konténer): a database `tsc` 1792 MB-on elhal, 2048-on átmegy; az api build 2560-on elhal; az api typecheck 4096-on elhal, 4608-on átmegy (a csomag scriptje 6144-et kér). Ha kevés a szabad memória, az api typecheck heap-hibával leáll: ilyenkor nem a plafont kell megkerülni, hanem megvárni, amíg felszabadul.

**Memória-őr** (minden fajta): a heap-plafon folyamatonként értendő, a turbo és a vitest viszont több folyamatot indít. Ezért a futtató másodpercenként méri a szabad memóriát, és ha kétszer egymás után 1024 MB alatt van, miközben a parancs saját folyamatfája legalább 512 MB-ot tart, a teljes fát leállítja (kisebb futást nem bánt: ha más töltötte meg a konténert, egy git-lépés vagy migráció leölése nem szabadít fel semmit): a kilépés 137, a kimenetben és a napló fejlécében `MEMÓRIA-ŐR` sor áll. A napló fejlécében a `memoria:` sor a parancs csúcsát és a legkisebb szabad helyet mutatja. Turbo-nál a `--concurrency=1` csökkenti a csúcsot; a `pnpm`-nek ehhez a `PATH`-on kell lennie (`export PATH="/home/marveen/.local/bin:$PATH"`), a `corepack pnpm` alakkal a turbo nem találja a csomagkezelőt.

**Megszakítás:** `SIGINT`, `SIGTERM` és `SIGHUP` esetén a futtató leállítja a parancs folyamatfáját, törli a `node` burkoló mappáját, megírja a naplót (`MEGSZAKÍTVA` sorral), és 128 + jelszám kóddal lép ki. `SIGKILL` ellen nincs védelem. Amit a hívó eleve figyelmen kívül hagyatott (`nohup`, háttérben indított héj), azt a futtató is figyelmen kívül hagyja.

