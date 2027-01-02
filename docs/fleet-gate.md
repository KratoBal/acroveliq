# fleet-gate: a flotta SSH-kulcsa csak megnevezett műveleteket futtathat (B8)

A `fleet` felhasználó mindkét gépen (`acropora-prod-01`, `acropora-ai-stage-01`) a `docker`
csoportban van, és a Docker rootos. A flotta kulcsával ezért ma bármi futtatható, például
`docker run -v /:/host`, ami root a gépen. A kapu (`scripts/host/fleet-gate.sh`) ezt zárja le:
az `authorized_keys` a kulcsra kényszeríti, és a kulcs onnantól csak a lenti, név szerint
felsorolt műveleteket éri el, rögzített argumentumokkal. Minden más elutasítás (kilépési kód 2,
egy sor a syslogba `fleet-gate` címkével).

A telepítés **Balázs keze**, rootként. Semmi nem települ automatikusan.

**A sorrend (Balázs, 2026-10-12 11:40 UTC):** előbb a TESZT gép (`acropora-ai-stage-01`), és csak
akkor az éles, ha a próba-sor (lent) minden sora zöld rajta.

## A műveletek

| Művelet | Mit futtat | Gép |
|---|---|---|
| `ps` | `docker ps --format '{{.Names}}\|{{.Image}}\|{{.Status}}'` | mindkettő |
| `system-df`, `system-df --format` | `docker system df` (a táblázat, vagy `Type\|Size\|Reclaimable`) | mindkettő |
| `df`, `df -P` | `df -h` (vagy `-P`) `/ /var/lib/docker` | mindkettő |
| `uptime`, `reboot-required`, `apt-check` | olvasás (`apt-check --human-readable`) | mindkettő |
| `sshd-match` | áll-e még a kapu: pontosan egy `Match User fleet` blokk az `sshd_config`-ban; kulcs-beállítás (`AuthorizedKeysFile`, `AuthorizedKeysCommand`) a fő fájlban PONTOSAN EGY, a mi blokkunkban, a mi útvonalunkkal, és `ForceCommand` sehol; nincs másik, `fleet`-et vagy `all`-t érintő `Match`; `Include` csak a megszokott `/etc/ssh/sshd_config.d/*.conf`; az `sshd_config.d` alatt se `Match`, se kulcs-beállítás, se `ForceCommand` (az Include a fájl elején áll, ezért az ott álló megelőzné a miénket, akármilyen csoportot vagy címet nevez). A kulcsfájl `root:root 0644`, és MINDEN kulcssora kényszerített (`restrict,from=...,command=...`). Kiírja, és 1-gyel lép ki, ha bármelyik nem stimmel | mindkettő |
| `builder-prune` | `docker builder prune -f` | mindkettő |
| `image-prune-2h` | `docker image prune -a -f --filter until=2h` | csak stage |
| `psql-ro <kulcs> <adatbázis> [plain\|tuples\|tuples-pipe\|tuples-spaced-pipe]` | psql a csak olvasó `fleet_ro` szereppel (a kapu listájából, nem a hívótól), az SQL a stdin-en; backslash az SQL-ben tilos | éles: OS; stage: AI és a stage OS (`acropora_staging`) |
| `fleet-ro-grant <kulcs> <adatbázis> <commit> terv\|alkalmaz`, `fleet-ro-grant <kulcs> <adatbázis> szukit` | a `fleet_ro` oszlopjogai a lent álló `fleet-ro-grant` listából, a `fleet_ro_grantor` szereppel; a listát a kapu maga tölti le a GitHubról, a main-en álló commitról; hívótól SQL és lista nem jön. Az `alkalmaz` csak a végrehajtó kulcsával. Lásd „fleet_ro jogok gombbal” | éles: OS |
| `hosti-kerj <projekt> <ige> <commit\|-> <kero>`, `hosti-vegrehajt <R> <discord-uzenet-id>`, `hosti-allapot [<R>]` | a hosti végrehajtó (a parancssor-nélkül terv C pontja, `docs/hosti-vegrehajto.md`): a kapu CSAK a szavak alakját ellenőrzi, és a root-telepítésű `hosti-kliens`en át a végrehajtó socketjére írja őket; a végrehajtó (root, a socket csak a `fleet` uid-nak nyílik) mindent újra ellenőriz, a jóváhagyás a gazda Discord-válasza | csak éles |
| `coolify-deployments <app uuid>`, `coolify-deploy-log <deployment uuid>` | a Coolify adatbázisának két rögzített olvasása (a kapu építi az SQL-t, a 24 jeles uuid az egyetlen argumentum) | stage |
| `pg-dump <kulcs> <adatbázis> <felhasználó>` | `pg_dump -Fc` a stdout-ra | éles: OS, Commerce, OnDemand; stage: AI |
| `pg-restore-list <kulcs>` | `pg_restore -l`, a dump a stdin-en | éles: OS, Commerce, OnDemand; stage: AI |
| `docstore-tar`, `docstore-count` | a dokumentum-tároló tar-ja, illetve a fájljainak száma | éles |
| `env-get` | az api konténer `MEDUSA_ADMIN_URL` és `MEDUSA_PROJECTION_SCHEDULE_ENABLED` értéke, semmi más | éles |
| `quote-templates-sync plan`, `quote-templates-sync apply` | az ajánlatsablonok és szövegrészletek JSON-ja a stdin-en; a kapuval együtt telepített, root tulajdonú program (`/usr/local/lib/fleet-gate/quote-templates-sync.mjs`) az api konténerben ellenőrzi a kép saját szerkesztő-szabályaival, és név szerint felveszi, ami hiányzik. Az `apply` ír az éles OS-be (lásd lent) | éles |
| `app-log <kulcs> [sorok]` | `docker logs --timestamps --tail <sorok> <konténer>`, a stdout és a stderr együtt, **MINDIG a `naplo-szuro`n át** (lásd lent): a nyers napló útja nincs, szűrő nélkül nincs napló, a szűrő hibájánál semmi nem megy ki (kilépés 3). A végén `# szurve: <N> elem`. A kulcs az éles api, web vagy partner alkalmazás, illetve az új bolt háttere (`obpxbcqgjturybmemmdi7wid`) vagy kirakata (`mlovbgbstanavr3ikrasa7hy`): a Coolify uuid-ja; a bolt adatbázisa és Redise nincs a listán, a sorok száma 1 és 5000 között, alapból 500. Követés (`--follow`) és szabad `--since` nincs. A stderr első sora és a syslog-sor megnevezi az olvasott konténert (telepítés közben a régi és az új is futhat) | éles |
| `kep <kulcs>` | a futó konténer FIX mezői egy sorban: név, kép-hivatkozás (a commit-címke), kép-azonosító, létrehozás, indulás, állapot, újraindítási szám, egészség. A sablont a kapu építi; a `Config.Env`, `Mounts`, `Cmd`, `Entrypoint` és a `Labels` nincs benne. A kulcs az éles api, web vagy partner (a bolt két alkalmazása itt nincs rajta); a stage gépen nincs lista (a stage alkalmazások nevei Balázs adatai), ott elutasítva | éles |
| `hosti-kep <projekt>`, `hosti-naplo <projekt> [sorok]` | a hosti végrehajtó két olvasó igéje (`docs/hosti-vegrehajto.md`): a projekt kép- és konténer-mezői, illetve szolgáltatásainak naplója (1 és 1000 sor között, alapból 200) a `naplo-szuro`n át; a kapu csak az alakot ellenőrzi | éles |
| `restore-probe [ondemand]` | eldobható `postgres:16-alpine` hálózat nélkül, memória-, CPU- és folyamat-korláttal, a dump a stdin-ről, egy rögzített számláló-lekérdezés (az `ondemand` szóval az OnDemand hat tábláján), utána törlés; a képet a kapu nem tölti le | stage |
| `ondemand-counts <másodperc>` | az éles OnDemand adatbázis hat táblájának sorszáma, egy adott pillanatban és ma; csak számok, a lekérdezést a kapu építi, csak olvasó munkamenetben. A heti visszatöltési próba ehhez méri a mentést | éles |
| `backup-db <kulcs> <adatbázis> <felhasználó> [del]` | `~/backups/<adatbázis>/<mai dátum>.dump`, a `del` szóval a nap MÁSODIK pontja, `<mai dátum>-del.dump` (D12, kártya 31f77220: a déli mentés, 12 órás RPO; ugyanazok a szabályok, és a reggeli és a déli fájl soha nem áll be egymás helyére), utána `pg_restore --list` szám. **Atomikus** (B57): a dump előbb `.part` fájlba megy, a tartalomjegyzéke > 0 kell legyen, és csak akkor kerül `mv -n`-nel a helyére; a mai ÉP mentést nem írja felül (egy második futás a meglévőt jelenti), a mai HIBÁS (üres tartalomjegyzékű) fájlt viszont újra elkészíti; a fájl 0600. **Következmény (barracuda, #483): a `backup-db` a NAP mentése, nem friss pillanatkép**: egy második futás ugyanazon a napon a reggeli dumpot adja vissza, tehát aki egy kockázatos lépés (migráció, kézi adatjavítás) ELŐTT friss mentést akar, ezzel nem kap; ahhoz később külön nevű ige kell (például `backup-db-most`, időbélyeges fájlnévvel). Ma a `backup-db`-t csak a napi ütemezett feladat hívja (reggel `del` nélkül, délben `del`-lel). A déli pont sem friss pillanatkép: egy második déli futás a déli fájlt jelenti | mindkettő |
| `backup-docstore` | hetente egy TELJES csomag (`<nap>.full.tar.gz`), a többi napon csak a KÜLÖNBSÉG a héthez képest (`<nap>.diff.tar.gz`), és minden nap a tár teljes listája (`<nap>.lista`), a fájlszám egyezésével; lásd „A dokumentumtár mentése” | éles |
| `backup-get dump <adatbázis> <dátum> [del]`, `backup-get docstore <dátum> full\|diff\|lista` | egy meglévő mentés a stdout-ra (a `docstore <dátum>` rész nélkül a váltás előtti napok egyetlen `<dátum>.tar.gz` csomagja) | ahol a mentés készül |
| `backup-sum dump <adatbázis> <dátum> [del]`, `backup-sum docstore <dátum> full\|diff\|lista` | ugyanannak a mentésnek a sha256-ja és mérete | ahol a mentés készül |
| `backup-put dump <adatbázis> <dátum> [del] <sha256>`, `backup-put docstore <dátum> full\|diff\|lista <sha256>` | a stdin előbb ideiglenes fájlba, és csak akkor lesz a `~/backups/tavoli/` alatti végleges másolat, ha a sha256-ja a forrásé; eltérésnél törli és hibával lép ki. Csak a mai vagy a tegnapi dátum, legfeljebb 2 GB, és csak ha a lemezen a korlát kétszerese szabad; meglévőt soha nem ír felül | a másik gép |
| `backup-prune` | (a `.part` fájlokat egy nap után is törli) a dumpok 14, a dokumentumtár napi különbségei (és a váltás előtti napi csomagok) 7, a heti teljes csomagjai és a listák 14 nap után törlődnek: amíg egy különbség megvan, a teljese is | mindkettő |
| `frissites-jovahagy <ÉÉÉÉ-HH-NN>`, `frissites-visszavon`, `frissites-allapot` | a felügyelt éjszakai frissítés jóváhagyás-jelölője (lent, „Éjszakai frissítés”): `frissites-jovahagy` egy fájlt ír atomikusan (ideiglenes fájl, majd átnevezés) a `/var/lib/fleet-frissites/jovahagyas` útra, de CSAK a mai vagy a holnapi budapesti dátummal; `frissites-visszavon` törli a jelölőt; `frissites-allapot` kiírja a jelölőt és a napló (`/var/log/fleet-frissites.log`) utolsó 40 sorát. A kapu semmit nem frissít és nem indít újra: azt a root időzítő szkript teszi, a jelölő alapján | mindkettő |
| `restart-policy` | CSAK olvasás, argumentum nélkül: minden konténerről (futóról és álló konténerről is) egy sor `név\|RestartPolicy.Name\|MaximumRetryCount\|fut-e`, rögzített `docker inspect --format` sablonnal, a konténer-azonosítókat a `docker ps -a -q` adja (a hívó semmije nem jut a dockerig; Env, Mount és Label nincs benne). Egy újraindítás (pl. az éjszakai frissítés) előtt ebből látszik, melyik konténer NEM jön vissza magától (`no` vagy üres szabály). A `frissites-allapot` végén külön sorban az összesítés | mindkettő |

A konténert a kapu a neve **elejéből** oldja fel (a Coolify az alkalmazás uuid-jával kezdi), a
futók közül, így egy újratelepítés után is megtalálja.

## fleet_ro jogok gombbal (`fleet-ro-grant`, a parancssor-nélkül terv A pontja)

Balázs 2026-10-19 09:28 UTC-kor jóváhagyta (Eldöntendő, msg 1561672381229965395). A `fleet_ro` olvasási jogait ezentúl
nem kézi `GRANT` adja, hanem ez a lista és egy gomb. A lista egy PR-ban változik, barracuda reviewjával; a beolvadás után
a végrehajtó a gomb szövegében a kapu `terv` kimenetét mutatja, vagyis a pontos GRANT és REVOKE sorokat és a commitot. Balázs
jóváhagyására ugyanazt a commitot alkalmazza.

**A lista.** Soronként `<tábla> <oszlop,oszlop,...> <lejárat> <indok>`:
- **A lejárat kötelező**, alapérték nincs: `ÉÉÉÉ-HH-NN`, Europe/Budapest szerint a nap VÉGÉIG él. Ha a budapesti dátum későbbi
  nála, a sor lejárt.
- **A `tartos` csak a B8 alaplista oszlopaié** (a lenti éles telepítés GRANT-sorai). A kapu ezt rögzített listából ellenőrzi,
  nem csak a review: egy másik oszlop tartósként elutasítva.
- **Hitelesítő oszlop soha.** A kapu egy névmintával (password, secret, token, encrypt, credential, apikey, privatekey,
  authenticationtag, signaturecode) és egy rögzített tábla.oszlop listával (a `User` és a `Session` lenyomatai, a négy
  `*ConnectionSetting` titkosított mezői és társaik) utasítja el. Harmadik őrként a `fleet_ro_grantor` ezekre grant optiont sem
  kap (lent, 2. lépés).
- **A nevek azonosítók** (`^[A-Za-z_][A-Za-z0-9_]{0,62}$`), egy oszlop csak egyszer szerepelhet, és a dokumentumban pontosan
  egy ilyen blokk állhat.

```fleet-ro-grant
# tábla oszlopok(vesszővel) lejárat(ÉÉÉÉ-HH-NN vagy tartos) indok
ExternalBillingDocument documentNumber,source,cancelled tartos B8 alaplista (#63): számla-párosítás
User firstName,lastName,displayName,nickname,email tartos B8 alaplista (#63): név szerinti azonosítás
Customer displayName,companyName,email tartos B8 alaplista (#63): vevő azonosítás
CustomerAddress name,line1,line2 tartos B8 alaplista (#63): cím-egyezés
Supplier name,contactPersonName,email,contactPersonEmail tartos B8 alaplista (#63): szállító azonosítás
Contract contactPersonName,organizationalUnitName tartos B8 alaplista (#63): szerződés kapcsolattartó
WorksheetVersionSignature signerName tartos B8 alaplista (#63): aláíró neve
DecisionRun exposure,resolution,status,latencyMs,respondedModel,errorCode,createdAt tartos B8 alaplista: a döntési futások mérése
_prisma_migrations migration_name,started_at,finished_at,rolled_back_at,applied_steps_count tartos B8 alaplista: migrációs állapot
BankTransaction id,bankAccountId,bookingDate,amount,currency,counterpartyName,narrative,direction 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
BankAccount id,name,currency 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
GameQuestion id,week,type,prompt,options,acceptedAnswers,opensAt,closesAt,prizeName,prizeDescription,prizeImageId 2027-01-10 a nyereményjáték kérdéseinek átnézése (Balázs kérése, 2026-11-06 09:28 UTC, játék szál msg 1568195428611002391)
IncomingBillingDocument id,issueDate,documentNumber,supplierName,source,kindCode,cancelled,currency,grossAmount,paymentsKnown,paidAmount,sourceDocumentId,externalId 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
IncomingSupplierDocument id,payeeCheck,purchaseInvoiceId 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
BankTransactionMatch documentId,bankTransactionId 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
PurchaseInvoice id,invoiceDate,isPaid,status 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
NavIncomingInvoice purchaseInvoiceId 2026-11-17 bejövő számlák kifizetettsége (2026-10-17-i kézi lap)
ProductEnrichmentRun id,status,productCount,startedAt 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
ProductEnrichmentRunProduct id,runId,productId,checkedAt,errorCode 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
ProductEnrichmentFieldResult checkId,field,status,value 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
Product id,isActive 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
ChannelListing productId,channel,externalStatus 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
UnasProductSnapshot productId,rawPayload 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
SimplePayReport id,fileName,reportDate,periodStart,periodEnd,status,gmailMessageId,lineCount,createdAt 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
SimplePaySyncRun status,trigger,startedAt,completedAt,messagesSeen,documentsRead,duplicateCount,failedCount,errorCode 2026-11-21 JEV-mérés és SimplePay behúzás (2026-10-21-i kézi lap)
Supplier id,code 2026-11-22 Product Knowledge beszállítói és gyártói kódok (2026-10-22-i kézi lap)
SupplierProduct supplierId,variantId,supplierSku 2026-11-22 Product Knowledge beszállítói és gyártói kódok (2026-10-22-i kézi lap)
PurchaseOrderLine variantId,supplierSku 2026-11-22 Product Knowledge beszállítói és gyártói kódok (2026-10-22-i kézi lap)
ProductVariant manufacturerPartNumber 2026-11-22 Product Knowledge beszállítói és gyártói kódok (2026-10-22-i kézi lap)
ProductBarcode code 2026-11-22 Product Knowledge beszállítói és gyártói kódok (2026-10-22-i kézi lap)
```

**A három mód:**

| Mód | Ki hívhatja | Mit tesz |
|---|---|---|
| `terv` | bármelyik kulcs | Letölti a listát a commitról (a commitnak a main-en kell állnia, a `compare/<commit>...main` `behind_by` 0), és a main mostani fejéről is: ha a két blokk eltér, megtagad (egy régebbi main-commit nem adhat vissza egy azóta kivett sort; a fej maga nem kell, hogy a commit legyen, különben egy másik beolvadás minden jóváhagyást elavulttá tenne). Kiszámolja a kívánt állapotot: a tartós és a még élő sorok. Kiírja a pontos `GRANT`/`REVOKE` sorokat, és visszagördíti a tranzakciót. Ez a gomb szövege. |
| `alkalmaz` | csak a végrehajtó kulcsa (`command="/usr/local/sbin/fleet-gate vegrehajto"`), Balázs jóváhagyása után | Ugyanez, COMMIT-tal. A szinkron: amit a `fleet_ro_grantor` adott, de nincs a kívánt állapotban (kivett vagy lejárt sor), az REVOKE; ami hiányzik, az GRANT. Utána a lista a `fleet` felhasználó `~/fleet-ro-grant/` mappájába kerül, a szukit ebből dolgozik. |
| `szukit` | bármelyik kulcs, jóváhagyás nélkül (ütemezve) | CSAK az utolsó alkalmazott lista LEJÁRT sorait veszi vissza; a hívótól nem kap listát, egy hiányzó sort soha nem von vissza. Egy futás legfeljebb 40 oszlopot: többnél megáll, és emberi döntést kér. |

A kapu `fleet` felhasználóként fut, ezért a tárolt lista nem root-tulajdonú. A `fleet` kulcsain viszont shell nincs, csak a
kapu, tehát a fájlt csak a kapu kódja írja. A kapu minden futást naplóz: a commitot, a lista sha256-ját és a kulcs szerepét.

**Mit NEM tud:** a `fleet_ro`-n kívül más szerepnek jogot adni (a címzett és a szerep rögzített); SQL-t vagy listát a
hívótól átvenni; nem a main-en álló commitot alkalmazni; a `fleet_ro_grantor`-nál többet adni, vagy a mások (például a
tulajdonos `acropora`) adta jogokat visszavenni. Ez utóbbiakat a 4. lépés egyszer átadja.

### Balázs lépései (egyszer, rootként az éles gépen; a kapu telepítése a lenti „Telepítés” szerint)

1. **A szerep:** a konténer psql-jében, a tulajdonos `acropora` felhasználóval, egy tranzakcióban:

   ```bash
   cd /root && C=$(docker ps --format '{{.Names}}' | grep '^iwm34jaqp9xmwb72qkrqkwhy-' | head -1) && echo "$C"
   docker exec -i "$C" psql -U acropora -d acropora -v ON_ERROR_STOP=1 -1 <<'SQL'
   CREATE ROLE fleet_ro_grantor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
   ALTER ROLE fleet_ro_grantor SET statement_timeout = '60s';
   GRANT USAGE ON SCHEMA public TO fleet_ro_grantor;
   SQL
   ```

2. **A grant option OSZLOPONKÉNT, a hitelesítő oszlopok nélkül** (barracuda: egy tábla-szintű grant option a tiltott
   oszlopokra is szólna). Ugyanaz a névminta, mint a kapuban. Ez a harmadik, a kaputól független őr:

   ```bash
   docker exec -i "$C" psql -U acropora -d acropora -v ON_ERROR_STOP=1 -1 <<'SQL'
   DO $$
   DECLARE r record;
   BEGIN
     FOR r IN SELECT table_name, string_agg(format('%I', column_name), ', ' ORDER BY ordinal_position) AS cols
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND lower(column_name) !~ '(password|passwd|secret|token|encrypt|credential|apikey|api_key|privatekey|private_key|authenticationtag|signaturecode)'
              GROUP BY table_name LOOP
       EXECUTE format('GRANT SELECT (%s) ON %I TO fleet_ro_grantor WITH GRANT OPTION', r.cols, r.table_name);
     END LOOP;
   END $$;
   SQL
   # az ellenőrzés UGYANAZT a teljes mintát és a kapu rögzített tábla.oszlop listáját is számolja (barracuda, #238):
   docker exec -i "$C" psql -U acropora -d acropora -At <<'SQL'
   SELECT count(*) FROM information_schema.column_privileges
   WHERE grantee = 'fleet_ro_grantor' AND is_grantable = 'YES' AND table_schema = 'public'
     AND (lower(column_name) ~ '(password|passwd|secret|token|encrypt|credential|apikey|api_key|privatekey|private_key|authenticationtag|signaturecode)'
          OR (table_name, column_name) IN (VALUES ('User', 'passwordHash'), ('User', 'signatureCodeHash'), ('Session', 'tokenHash'), ('ServiceToken', 'tokenHash'), ('DeviceToken', 'token'), ('QuoteAcceptanceLink', 'tokenHash'), ('Asset', 'qrToken'), ('UnasConnectionSetting', 'encryptedApiKey'), ('UnasConnectionSetting', 'encryptionIv'), ('UnasConnectionSetting', 'authenticationTag'), ('NavConnectionSetting', 'encryptedCredentials'), ('NavConnectionSetting', 'encryptionIv'), ('NavConnectionSetting', 'authenticationTag'), ('SzamlazzConnectionSetting', 'encryptedAgentKey'), ('SzamlazzConnectionSetting', 'agentKeyEncryptionIv'), ('SzamlazzConnectionSetting', 'agentKeyAuthenticationTag'), ('SzamlazzConnectionSetting', 'encryptedFinancialApiKey'), ('SzamlazzConnectionSetting', 'financialApiKeyEncryptionIv'), ('SzamlazzConnectionSetting', 'financialApiKeyAuthenticationTag'), ('MedusaConnectionSetting', 'encryptedApiKey'), ('MedusaConnectionSetting', 'encryptionIv'), ('MedusaConnectionSetting', 'authenticationTag')));
   SQL
                                                # 0. Ha nem: állj meg, és szólj.
   ```

3. **A végrehajtó kulcs-sora** (a gomb PR-ja után; addig az `alkalmaz` senkinek nem fut): a `/etc/ssh/authorized_keys/fleet`
   fájlba egy második sor, a végrehajtó kulcsával, `restrict,from="<a végrehajtó forráscíme>",command="/usr/local/sbin/fleet-gate vegrehajto" ssh-ed25519 ...`.
   A `restrict` kikapcsolja a pty-t, az agent- és port-továbbítást, az X11-et és a user rc-t; a `sshd-match` ezt a két alakot
   fogadja el, mást nem. A kulcs generálása (rootként, a hoston), a `known_hosts` sor a host SAJÁT kulcsfájljából, a `config.json`
   `gate` és `grants` kulcsa és az egész gomb-folyamat a `deploy-executor/README.md` "The fleet_ro grant button" szakaszában áll.
   **A kulcs ellopója számára a "Balázs jóváhagyása" lépés kiesik** (a main mostani, reviewolt listáját jóváhagyás nélkül
   alkalmazhatja, mást nem), tehát a lista-változás egyetlen kapuja a PR review-ja és beolvasztása.

4. **Az első gombnyomás után, egyszer:** a mai, a tulajdonos adta `fleet_ro` jogok visszavétele. A tulajdonos REVOKE-ja
   csak a saját adását veszi el. ELŐTTE ellenőrizni kell, hogy a grantor minden ilyen oszlopot megadott (barracuda, #238:
   egy korábbi kézi GRANT a listán kívüli oszlopot is adhatott, és azt a REVOKE csendben elvenné). Várt: 0. Ha nem 0: állj
   meg, és szólj; az az oszlop a listába kell, vagy tudatosan megy el:

   ```bash
   docker exec -i "$C" psql -U acropora -d acropora -At <<'SQL'
   SELECT count(*) FROM information_schema.column_privileges o
   WHERE o.grantee = 'fleet_ro' AND o.grantor = 'acropora' AND o.table_schema = 'public' AND o.privilege_type = 'SELECT'
     AND NOT EXISTS (SELECT 1 FROM information_schema.column_privileges g
                     WHERE g.grantee = 'fleet_ro' AND g.grantor = 'fleet_ro_grantor' AND g.table_schema = 'public'
                       AND g.privilege_type = 'SELECT' AND g.table_name = o.table_name AND g.column_name = o.column_name);
   SQL
   ```

   Ha 0:

   ```bash
   docker exec -i "$C" psql -U acropora -d acropora -v ON_ERROR_STOP=1 -1 <<'SQL'
   DO $$
   DECLARE r record;
   BEGIN
     FOR r IN SELECT table_name, column_name FROM information_schema.column_privileges
              WHERE grantee = 'fleet_ro' AND grantor = 'acropora' AND table_schema = 'public' LOOP
       EXECUTE format('REVOKE SELECT (%I) ON %I FROM fleet_ro', r.column_name, r.table_name);
     END LOOP;
   END $$;
   SQL
   ```

**Visszaállítás:**
- A gomb a fordított irányra ugyanez: egy PR kiveszi a sort, és a következő `alkalmaz` visszavonja.
- Teljes visszavonás, rootként: `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM fleet_ro_grantor CASCADE;` (a `CASCADE` a
  grantor adta `fleet_ro` jogokat is viszi), utána `DROP ROLE fleet_ro_grantor;`.
- A kapu előző változata a telepítés szerint.

**Ellenőrzés a flottából** (bármelyik kulcs, nem változtat): `fleet-ro-grant iwm34jaqp9xmwb72qkrqkwhy acropora <a main feje> terv`.
Az első ilyen futás az élesen az első valódi SQL-futás is: a tesztek az SQL szövegét mérik, nem egy Postgres-szerveren.

## Telepítés előtt: ellenőrzés a gépen (rootként)

Ezek azt mutatják meg, hogy a kulcs az egyetlen út a `fleet` felhasználóhoz (acrobot mérte
2026-10-12 13:4x-kor mindkét gépen, ez a várt eredmény):

```bash
hostname -s                                  # acropora-ai-stage-01, illetve acropora-prod-01
wc -l ~fleet/.ssh/authorized_keys            # 1
grep -c 'command=' ~fleet/.ssh/authorized_keys   # 0 (még nincs kényszer)
ls -la ~fleet/.ssh                           # csak authorized_keys (az élesen known_hosts is)
ls -la ~fleet/                               # .bashrc, .profile: kinek a tulajdona (lásd lent)
getent passwd fleet | cut -d: -f7            # /bin/bash (ezt a telepítés /bin/sh-ra váltja)
passwd -S fleet                              # a második mező: L (zárolt jelszó)
sshd -T | grep -Ei '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin) '
                                             # passwordauthentication no, kbdinteractiveauthentication no
sudo -l -U fleet                             # éles: nincs; teszt: jelszót kér (a jelszó zárolt)
grep -n '^Match' /etc/ssh/sshd_config        # a meglévő Match blokkok (a telepítés a fájl végére tesz egyet)
ls -ld ~fleet ~fleet/.ssh                    # fleet:fleet 0750 és 0700: ezért megy a kulcs a home-on kívülre
tailscale debug prefs | grep -i runssh       # élesen ma: "RunSSH": true (lásd a Tailscale SSH pontot)
```

Ha a `hostname -s` mást ad, a kapu azon a gépen mindent elutasít: előbb szólj.

## Telepítés, gépenként (előbb `acropora-ai-stage-01`)

A fájl a PR beolvadása és a flotta frissítése után az éles gépen itt áll:
`/opt/marveen-docker/data/marveen/scripts/host/fleet-gate.sh`. Vidd át a célgép `/tmp`-jébe
azon az úton, amin rootként szoktál, például a saját gépedről:

```bash
cd /tmp && scp root@162.55.216.28:/opt/marveen-docker/data/marveen/scripts/host/fleet-gate.sh ./fleet-gate.sh
cd /tmp && scp ./fleet-gate.sh root@<a cél gép>:/tmp/fleet-gate.sh
```

**1. A csak olvasó adatbázis-szerep** (Balázs, 12:23 UTC; a kapu `psql-ro` művelete ezzel
csatlakozik, ezért a kapu ELŐTT kell létrehozni). Gépenként és adatbázisonként egyszer, a
konténerben a saját superuserével:

| Gép | Konténer (a név eleje) | Adatbázis | Superuser |
|---|---|---|---|
| `acropora-prod-01` | `iwm34jaqp9xmwb72qkrqkwhy` | `acropora` | `acropora` |
| `acropora-ai-stage-01` | `cpnjvtte02yakzs9vb0jffky` | `acropora_ai` | `acropora_ai` |
| `acropora-ai-stage-01` | `dbpcyjbsbl2gfwtpn1ppw4vc` | `acropora_staging` | a konténer `POSTGRES_USER`-e (lásd 1b) |

```bash
cd /root
C=$(docker ps --format '{{.Names}}' | grep '^iwm34jaqp9xmwb72qkrqkwhy' | head -1)   # a stage-en: ^cpnjvtte02yakzs9vb0jffky
docker exec "$C" psql -U acropora -d acropora -Atc 'show server_version'           # 15 alatt lásd a következő sort
# 15 ALATT a public sémán a CREATE joga mindenkié: a fleet_ro a read-only alapérték kikapcsolása
# után táblát vagy függvényt hozhatna létre (barracuda, #30). Ilyenkor előbb ez az egy sor:
#   docker exec "$C" psql -U acropora -d acropora -c 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'
# Az alkalmazás saját felhasználóját nem érinti (tulajdonos vagy superuser). 15-től ez az alapállapot.
# SZŰK, táblánkénti és oszloponkénti jog (Balázs, 2026-10-13 13:04:44 UTC): a pg_read_all_data
# NEM használható. ELŐTTE (csak olvas): se PUBLIC által futtatható SECURITY DEFINER függvény, se
# PUBLIC által olvasható tábla vagy nézet ne legyen, mert azokon át a szerep a listán kívül olvasna,
# és ezt a lenti column_privileges-számlálás nem látja (barracuda, a lépéslap v8). Várt: nincs sor;
# ha van: állj meg.
docker exec -i "$C" psql -U acropora -d acropora -At <<'SQL'
select 'secdef', n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema') and has_function_privilege('public', p.oid, 'execute');
select 'public-tabla', n.nspname || '.' || c.relname from pg_class c
 join pg_namespace n on n.oid = c.relnamespace
 where n.nspname not in ('pg_catalog', 'information_schema') and c.relkind in ('r','v','m','f','p')
   and (has_table_privilege('public', c.oid, 'select') or has_any_column_privilege('public', c.oid, 'select'));
SQL
# Egy tranzakcióban (-1): egy elírt név az egészet visszagördíti.
docker exec -i "$C" psql -U acropora -d acropora -v ON_ERROR_STOP=1 -1 <<'SQL'
CREATE ROLE fleet_ro LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE fleet_ro SET default_transaction_read_only = on;
ALTER ROLE fleet_ro SET statement_timeout = '60s';
ALTER ROLE fleet_ro SET idle_in_transaction_session_timeout = '60s';
GRANT USAGE ON SCHEMA public TO fleet_ro;
GRANT SELECT ("documentNumber", source, cancelled) ON "ExternalBillingDocument" TO fleet_ro;
GRANT SELECT ("firstName", "lastName", "displayName", nickname, email) ON "User" TO fleet_ro;
GRANT SELECT ("displayName", "companyName", email) ON "Customer" TO fleet_ro;
GRANT SELECT (name, line1, line2) ON "CustomerAddress" TO fleet_ro;
GRANT SELECT (name, "contactPersonName", email, "contactPersonEmail") ON "Supplier" TO fleet_ro;
GRANT SELECT ("contactPersonName", "organizationalUnitName") ON "Contract" TO fleet_ro;
GRANT SELECT ("signerName") ON "WorksheetVersionSignature" TO fleet_ro;
GRANT SELECT (exposure, resolution, status, "latencyMs", "respondedModel", "errorCode", "createdAt") ON "DecisionRun" TO fleet_ro;
GRANT SELECT (migration_name, started_at, finished_at, rolled_back_at, applied_steps_count) ON _prisma_migrations TO fleet_ro;
SQL
# a stage-en (acropora_ai, superuser acropora_ai) a GRANT sorok helyett csak a három számlálásé:
#   GRANT SELECT (id) ON conversations, messages, answer_ratings TO fleet_ro;
docker exec -i "$C" psql -U fleet_ro -d acropora -At <<'SQL'
select current_user, pg_has_role(current_user, 'pg_execute_server_program', 'member');
SQL
                                             # fleet_ro|f
docker exec "$C" psql -U acropora -d acropora -Atc "select count(*) from information_schema.column_privileges where grantee = 'fleet_ro'"
                                             # éles 33, stage 3
```

Ki mit olvas ezzel, és mi nem fér bele: a B8 lépéslap (változat 9) 1.4 szakasza. Ha egy flotta-hívó
`permission denied`-et kap, az nem biztonsági hiba, hanem a lista szűk: a bővítés döntés, nem javítás.

**Mi áll ma: a szerep jogainak mérése a kapun át** (csak olvas, backslash nélkül, bármelyik `psql-ro`
célponton; a `fleet_ro` a saját jogait és a katalógust látja). Egy éles `permission denied` után ez dönti el,
hogy a szerep a fenti szűk listával áll-e (akkor a jelenség a várt), vagy más:

```bash
cd /home/marveen/marveen && K=/home/marveen/.ssh/id_ed25519_acropora_monitor && G="ssh -i $K fleet@162.55.216.28 psql-ro iwm34jaqp9xmwb72qkrqkwhy acropora tuples-pipe"
$G <<'SQL'
select 'ki', current_user, session_user;
select 'szerep', rolsuper, rolinherit, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user;
select 'tagja', m.roleid::regrole from pg_auth_members m where m.member = current_user::text::regrole;
select 'read_all', pg_has_role(current_user, 'pg_read_all_data', 'member');
select 'oszlopjog', table_name, string_agg(column_name, ',' order by column_name)
  from information_schema.column_privileges where grantee = current_user and privilege_type = 'SELECT'
  group by table_name order by table_name;
select 'tabla', c.relname, has_table_privilege(current_user, c.oid, 'select'), has_any_column_privilege(current_user, c.oid, 'select')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in ('Product', 'ChannelListing', 'UnasProductSnapshot', 'Worksheet', 'User')
  order by c.relname;
SQL
```

Várt az élesen, a fenti szűk listával: `ki|fleet_ro|fleet_ro`; `szerep|f|t|f|f`; `tagja` sor nincs;
`read_all|f`; a `oszlopjog` sorok a kilenc táblával; a `Product` és a `Worksheet` sora `f|f` (vagyis a
`permission denied` rájuk a szándékolt állapot), a `User` sora `f|t`.

**1b. A stage OS adatbázisa (`acropora_staging`), csak a termékadat méréséhez.** Másik konténer, tehát
másik Postgres-fürt: a `fleet_ro` ott még nem létezik, és a jogai sem azonosak az élesével. A stage valós adat
másolata, ezért ugyanaz a szabály áll: táblánkénti és oszloponkénti jog, `pg_read_all_data` nélkül. A lista
csak azt fedi, amit a termékajánlás mérése kér (vásárolhatóság: aktív, UNAS-státusz, érdeklődéses jelző,
webshopban eladható), a UNAS nyers válaszából pedig egy nézeten át csak két kulcsot; minden további oszlop új döntés. A superuser nevét a konténer maga mondja meg
(a hivatalos Postgres-kép `POSTGRES_USER` változója), nem találjuk ki:

```bash
cd /root
C=$(docker ps --format '{{.Names}}' | grep '^dbpcyjbsbl2gfwtpn1ppw4vc' | head -1); echo "$C"
U=$(docker exec "$C" printenv POSTGRES_USER); echo "$U"                         # egy név; ha üres: állj meg
docker exec "$C" psql -U "$U" -d acropora_staging -Atc 'show server_version'    # 15 alatt: a fenti REVOKE CREATE sor ide is
# ELŐTTE ugyanaz a két ellenőrzés, mint fent (SECURITY DEFINER függvény, PUBLIC által olvasható tábla):
docker exec -i "$C" psql -U "$U" -d acropora_staging -At <<'SQL'
select 'secdef', n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema') and has_function_privilege('public', p.oid, 'execute');
select 'public-tabla', n.nspname || '.' || c.relname from pg_class c
 join pg_namespace n on n.oid = c.relnamespace
 where n.nspname not in ('pg_catalog', 'information_schema') and c.relkind in ('r','v','m','f','p')
   and (has_table_privilege('public', c.oid, 'select') or has_any_column_privilege('public', c.oid, 'select'));
SQL
# Egy tranzakcióban; ha a fleet_ro mégis létezik ebben a fürtben, a CREATE ROLE hibát ad és semmi nem változik:
# akkor a CREATE ROLE és a három ALTER ROLE sor nélkül futtasd újra.
docker exec -i "$C" psql -U "$U" -d acropora_staging -v ON_ERROR_STOP=1 -1 <<'SQL'
CREATE ROLE fleet_ro LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE fleet_ro SET default_transaction_read_only = on;
ALTER ROLE fleet_ro SET statement_timeout = '60s';
ALTER ROLE fleet_ro SET idle_in_transaction_session_timeout = '60s';
GRANT USAGE ON SCHEMA public TO fleet_ro;
GRANT SELECT (id, "isActive", "webshopSellable") ON "Product" TO fleet_ro;
GRANT SELECT ("productId", channel, "externalStatus") ON "ChannelListing" TO fleet_ro;
GRANT SELECT (migration_name, started_at, finished_at, rolled_back_at, applied_steps_count) ON _prisma_migrations TO fleet_ro;
-- a UNAS nyers válaszból CSAK a mérés két kulcsa, egy nézeten át (lásd lent): a rawPayload oszlopra nincs jog
CREATE VIEW fleet_ro_unas_termek AS
  SELECT s."productId",
         jsonb_path_query_first(s."rawPayload", '$.Statuses.Status ? (@.Type == "base").Value') #>> '{}' AS alap_statusz,
         s."rawPayload"->>'Inquire' AS inquire
  FROM "UnasProductSnapshot" s;
GRANT SELECT ON fleet_ro_unas_termek TO fleet_ro;
SQL
docker exec "$C" psql -U fleet_ro -d acropora_staging -Atc "select current_user, pg_has_role(current_user, 'pg_execute_server_program', 'member')"
                                             # fleet_ro|f
docker exec "$C" psql -U "$U" -d acropora_staging -Atc "select count(*) from information_schema.column_privileges where grantee = 'fleet_ro'"
                                             # 14
docker exec "$C" psql -U "$U" -d acropora_staging -Atc "select pg_get_userbyid(c.relowner), has_column_privilege('fleet_ro', '\"UnasProductSnapshot\"', 'rawPayload', 'select') from pg_class c where c.relname = 'fleet_ro_unas_termek'"
                                             # a superuser neve|f
# a JSON-útvonal valódi adaton itt fut először: ha a kulcs vagy a típus más, minden sor NULL (csendes nulla, nem hiba)
docker exec "$C" psql -U "$U" -d acropora_staging -Atc "select count(*), count(alap_statusz), count(inquire) from fleet_ro_unas_termek"
                                             # a második és a harmadik szám közel az elsőhöz; ha a második 0, az
                                             # útvonalat igazítani kell, mielőtt bárki mérésre használja (barracuda, #119)
```

**Miért nézet, és nem a `rawPayload` oszlop** (acrobot mérése, 2026-10-14 14:3x, az élő UNAS-ból, 1898 termék;
barracuda, #119): a kliens `ContentType=full` alakkal kéri a terméket, és a tárolt válasz a kliens által nem olvasott
ágakat is hordozza (`Statistics`, `Datas`, `Stocks`; a `Statistics` forgalmi adat lehet, a `Datas` szabad mező). A
nézettel ezt nem kell bizonyítani: a `fleet_ro` csak a termék azonosítóját, a UNAS alapstátuszát és az `Inquire`
jelzőt látja. A nézet a superuseré (a nézet a tulajdonosa jogával olvas), a `fleet_ro` csak `SELECT`-et kap rá, a
`UnasProductSnapshot` táblára semmit. A `Statuses.Status` egy termékben objektum vagy lista: a `jsonb_path_query_first`
laza módja mindkettőt bejárja.

**A nézet a Prisma migrációkon KÍVÜL él.** Egy stage adatbázis-újraépítés (`migrate reset`, a teszt adatbázis
újratöltése) eltünteti, és vele a rajta álló jogot. Ilyenkor a `psql-ro` hívás nem üres eredményt ad, hanem hibát
(`relation "fleet_ro_unas_termek" does not exist`); ellenőrizni egy sorral lehet:
`select to_regclass('public.fleet_ro_unas_termek') is not null;` (`t`, ha áll). Újraépítés után a fenti tranzakció
CSAK a `CREATE VIEW` és az utána álló `GRANT` sorával futtatandó újra (a szerep és a tábla-jogok a fürtben maradnak,
ha a fürt maga megmaradt; ha nem, az egész blokk).

A kapu a sort csak a fenti lépések UTÁN használja: amíg a szerep nincs meg, a
`psql-ro dbpcyjbsbl2gfwtpn1ppw4vc acropora_staging` hibát ad, nem lát többet.

A szerepnek **nincs jelszava, és nem is kap**: a kapu `docker exec`-kel, a konténeren BELÜL, a
helyi socketen csatlakozik, és a hivatalos Postgres-kép a helyi socketet engedi. Ha a fenti
utolsó sor jelszót kér, a konténer `pg_hba.conf`-ja más: akkor állj meg és szólj, a jelszó
semmiképp ne kerüljön a kapuba. A Coolify adatbázisához nem kell szerep: oda a kapu csak két
rögzített SQL-t visz.

**2. A kapu és a kulcs.** A kulcs-kényszer a `fleet` home-ján KÍVÜL áll (barracuda és acrobot,
2026-10-12): a `/home/fleet` ma `fleet:fleet 0750`, a `~/.ssh` `fleet:fleet 0700`, vagyis a `fleet`
a saját `.ssh`-ját át tudná nevezni, és vele a kényszert is. Az sshd ezért a `fleet`
kulcsait a `/etc/ssh/authorized_keys/fleet`-ből olvassa, ami root tulajdonú.

Előbb mérd meg, honnan jön a flotta forgalma erre a gépre (a `from=` ezt a címet engedi csak):

```bash
cd /root && journalctl -u ssh --since -24h | grep 'Accepted publickey for fleet' | awk '{print $11}' | sort | uniq -c
```

Utána (a `FORRAS` a mért cím vagy címek, vesszővel):

```bash
cd /root
FORRAS='<a mért cím>'
install -o root -g root -m 0755 /tmp/fleet-gate.sh /usr/local/sbin/fleet-gate
sha256sum /usr/local/sbin/fleet-gate         # egyezzen a repóbeli fájléval (a flotta megadja)
KULCS=$(grep -E '^ssh-ed25519 ' ~fleet/.ssh/authorized_keys)
install -d -o root -g root -m 0755 /etc/ssh/authorized_keys
printf 'restrict,from="%s",command="/usr/local/sbin/fleet-gate" %s\n' "$FORRAS" "$KULCS" > /etc/ssh/authorized_keys/fleet
chown root:root /etc/ssh/authorized_keys/fleet && chmod 0644 /etc/ssh/authorized_keys/fleet
cp -p /etc/ssh/sshd_config /etc/ssh/sshd_config.pre-b8
printf '\nMatch User fleet\n    AuthorizedKeysFile /etc/ssh/authorized_keys/%%u\n' >> /etc/ssh/sshd_config
sshd -t && systemctl reload ssh
usermod -s /bin/sh fleet
```

A `Match` blokk a fájl VÉGÉRE kerül, és nem egy `sshd_config.d` alatti fájlba: az `Include` a fő
fájl elején áll, és egy oda tett `Match` a fő fájl utána következő beállításait is elnyelné. A
`restrict` minden továbbítást, pty-t és `~/.ssh/rc`-t tilt; a `from=` csak a mért címről enged
belépni ezzel a kulccsal.

**Ellenőrzés a betöltött beállításon** (a `FORRAS` egyik címével):

```bash
cd /root && sshd -T -C user=fleet,host=x,addr=<a mért cím> | grep -iE 'forcecommand|authorizedkeysfile|authorizedkeyscommand |permituserenvironment'
                                             # authorizedkeysfile /etc/ssh/authorized_keys/%u
                                             # authorizedkeyscommand none
                                             # forcecommand none
                                             # permituserenvironment no
```

A `forcecommand none` helyes: a kényszer a kulcssorban áll (`command=`), nem az sshd-ben. Az
`authorizedkeyscommand none` azért kell, mert egy beállított `AuthorizedKeysCommand` a fájl
MELLETT is adna kulcsot (barracuda, #30).

**Ami a kaput csendben elviheti: az `sshd_config` cseréje.** Egy csomagfrissítés, ami felülírja a
fájlt, a `Match` blokkal együtt a kaput is viszi, és onnantól a `~fleet/.ssh/authorized_keys`
régi, kényszer nélküli sora él újra (az a visszaállítás alapja, ezért marad a helyén). Ezt a kapu
`sshd-match` művelete root nélkül méri (mindkét fájl mindenki számára olvasható), és a heti
frissítés-átnézés a kapun át hívja (barracuda, #30):

```bash
cd /home/marveen/marveen && ssh -i /home/marveen/.ssh/id_ed25519_acropora_monitor fleet@162.55.216.28 sshd-match; echo $?
                                             # match=1 others=0 keyopts=1 ours=1 forcecmds=0 includes=0 dropins=0 keyfile=root:root:644 keys=1 forced=1, kilépés: 0
```

Amíg a `Match` blokk hiányzik, ez a hívás a régi, kényszer nélküli kulccsal megy át, tehát a
kapu nem fut: a kimenet ilyenkor nem `match=...`, hanem a régi parancs-értelmezés hibája. Mindkét
eset riasztás: a heti átnézés csak a `match=1 ... ` sort és a 0-s kilépést fogadja el.

A teszt gépen ezen felül (a `restore-probe` nem tölt le képet):

```bash
cd /root && docker pull postgres:16-alpine
```

**Miért a `/bin/sh`** (barracuda, #28): a `bash` Debianon a nem interaktív ssh-parancs előtt is
beolvassa a `~/.bashrc`-t, vagyis egy írható `.bashrc` a kapu ELŐTT futna. A `/bin/sh` (dash) egy
`-c` parancsnál nem olvas indító fájlt. A kapu maga `bash` alatt fut, a saját első sora szerint.

**Az éles gép Tailscale SSH-ja.** Az élesen a Tailscale SSH be van kapcsolva (`RunSSH true`). A
tailnet szabálya ma csak a `group:admin`-nak enged belépést a `tag:prod` gépekre, „check”
megerősítéssel, tehát a flotta nem éri el (acrobot mérte, 2026-10-12). Ez a kapun KÍVÜLI út a
gépre: ha nem használod, kapcsold ki:

```bash
cd /root && tailscale set --ssh=false && tailscale debug prefs | grep -i runssh   # "RunSSH": false
```

A `fleet` **marad a docker csoportban**: a kapu a nevében fut, és neki el kell érnie a Dockert.
A kulcson át vezető utat a kényszer zárja le.

## Az ajánlatsablon-művelet (`quote-templates-sync`, csak éles)

**Miért van** (Balázs, 2026-10-14 06:01 UTC: „eddig at tudtuk vinni, most miert nem”): a kapu óta a
flotta nem futtathat `docker exec`-et az élesen, tehát a teszten elkészült ajánlatsablonokat
csak rootként lehetett volna átvinni. Ez a művelet ugyanazt végzi, név szerint, root nélkül.

**Mit kap és mit futtat.** A hívó CSAK ADATOT ad: a sablonok és a szövegrészletek JSON-ját a
stdin-en (legfeljebb 256 KiB). A program nem a hívóé: a kapuval együtt telepített, root tulajdonú
fájl, amit a kapu a node `-e` argumentumaként ad át az api konténerben
(`docker exec -i -w /app -e APPLY=0|1 <api> node --input-type=module -e <program>`). A kapu
futtatás előtt ellenőrzi, hogy a fájl és a mappája root tulajdonú, szabályos (nem link), és más
nem írhatja; különben elutasít. A program az adatot a KÉP SAJÁT szabályaival ellenőrzi (a
`dist/quotes` alatti `templateBody`, `textInput`, `richTextInput`, `snippetMilestones`: ugyanazok,
amiket a sablonszerkesztő és a seed CLI használ), és az első hibánál az egész bemenetet
elutasítja, mielőtt az adatbázishoz nyúlna (kilépés 3).

**Mit írhat, és mit nem.** Felvesz egy sablont vagy szövegrészletet, aminek a neve még nincs meg.
Egy meglévő sablonnak CSAK a blokkjait cseréli, és csak akkor, ha azok betű szerint még a seed
alapszöveget tartalmazzák; az alapszöveget a kép `DEFAULT_QUOTE_TEMPLATES`-e adja, nem a hívó.
Kézzel szerkesztett sorhoz, több azonos nevű sorhoz, archivált sorhoz nem nyúl, nem töröl, és a
két táblán kívül csak az audit naplóba ír (`quote_template.created`, `quote_template.updated`,
`quote_snippet.created`, `userId` nélkül, `metadata.source = fleet-gate quote-templates-sync`).
Egy tranzakció. A cserélendő sablont a tranzakción belül `FOR UPDATE`-tel olvassa újra, ugyanazzal
a zárral, amit a sablonszerkesztő is kér: egy közben mentett kézi szerkesztés vagy megvárja, vagy
látszik, és akkor semmi nem íródik (barracuda, #97). A felvételeknél nincs ilyen zár (a névre nincs
egyedi index): ha valaki ugyanabban a pillanatban kézzel felvesz egy azonos nevű sablont, kettő
lehet belőle. Az `apply` után a terv újra lefut, és a duplikált sablonneveket kiírja, tehát ez
látszik. A kimenet első sora a bemenet sha256-ja (`BEMENET sha256: ...`, ugyanaz, mint a hívó
oldalán a `sha256sum <fájl>`: a kapu a bemenetet fájlon át, bájtra azonosan adja tovább), és minden audit sor `metadata.inputSha256`-ban hordozza: az írás
ahhoz a fájlhoz köthető, amire Balázs igent mondott.

**Az `apply` írás az éles adatbázisba:** a futtatása ugyanúgy Balázs esetenkénti szavára megy, a
kapu ezt nem váltja ki. A `plan` csak olvas. A flotta hívója:

```bash
cd /home/marveen/marveen && bash scripts/arajanlat-sablon-elesre.sh plan <sablonok.json>
cd /home/marveen/marveen && bash scripts/arajanlat-sablon-elesre.sh apply <sablonok.json>
```

**Ha a kép átrendezi a `dist/quotes` fájljait**, a program importja hibával áll meg, és nem ír:
akkor a programot kell az új helyekhez igazítani.

## A `naplo-szuro` (a parancssor-nélkül terv G pontja)

Minden napló, ami elhagyja a hostot (`app-log`, `hosti-naplo`), a root-tulajdonú `naplo-szuro`n megy át, MIELŐTT a flotta megkapná: a konténer stdout-ja ÉS stderr-je is (a `docker logs` a konténer stderr-jét a SAJÁT stderr-jére írja, a hibaüzenetekben pedig a titok a leggyakoribb: a kapu `2>&1`-gyel csövezi be, a kilépési kódok mindkét tagját olvassa). Ami kikerül (`[TITOK]`-ra cserélve, a sor marad): az `Authorization` és `Proxy-Authorization` fejléc értéke, `Bearer` és `Basic` jel, az URL-be írt hitelesítő (`postgres://`, `redis://`, `amqp://` is), a `név=érték`, `név: érték` és JSON `"név": "érték"` alak, ha a név `KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `PASS`, `CREDENTIAL`, `DSN`, `COOKIE`, `SESSION`, `AUTH` vagy `SIGNATURE` elemet tartalmaz, **az ESCAPE-elt JSON alak is** (`\"név\":\"érték\"`, ahogy a pino és társai egy JSON-t egy JSON sztringbe írnak), az ismert jel-előtagok (`ghp_`, `github_pat_`, `xox..-`, `sk-`, `sk_live_`, `AKIA`, `AIza`), a JWT, a PEM privát-kulcs blokk, és minden 32 vagy több hexa jegyű vagy base64-szerű futam, egyenlőségjel után is (`?sig=...`).
**A személyes adat is kikerül (`[ADAT]`, kártya fdf05cc9), minden naplóból, nem csak a boltéból.** A Medusa élesben kérésenként egy JSON sort ír a látogató IP-címével és a teljes URL-lel, a hibasoraiban pedig az adatbázis saját szövege áll, benne az értékekkel. Ezért kikerül: az e-mail-cím (a `%40`-es alak is), a magyar és a `+` jellel írt telefonszám, a magyar adószám, bankszámlaszám és IBAN; a nyilvános IP-cím (a belső, a loopback és a Tailscale-cím marad: az mondja meg, melyik szolgáltatás nem felelt); az URL kereső (`q`, `query`, `search`) és személyes nevű paraméterének értéke; az idézőjeles érték, ha a neve személyes mező (e-mail, telefon, cím, város, irányítószám, cég, adószám, vezeték- és keresztnév); egy SQL-utasítás minden `'...'` értéke, és a PostgreSQL `Key (...)=(...)` és `Failing row contains (...)` része. A bolt ajándékkártya-kódja (`XXXX-XXXX-XXXX-XXXX`) titokként megy ki, mert aki látja, elköltheti. **Ami marad:** a Medusa rekord-azonosító (`order_01...`, `pay_col_01...`), mert a naplósort ez alapján keressük, és a böngésző megnevezése. **Rések:** név vagy cím szabad szövegben, egy puszta `name` mezőben vagy az idézőjel nélküli `city: érték` alakban; előjel nélküli telefonszám; kötőjel nélkül vagy kisbetűvel írt ajándékkártya-kód; és a kosár-azonosító, amellyel a bolt nyilvános felülete a kosarat kiadja.
**Kivételek, és az általuk nyitott rések, kimondva:** egy UUID, egy 40 jegyű KISBETŰS hexa szó (a git commit sha) és egy út RÖVID részei megmaradnak, mert commit-azonosító, kérés-azonosító és út nélkül a napló használhatatlan. A `/`-lel kezdődő futást a `/` mentén bontja a szűrő, és minden részt külön ítél: a `/app/node_modules/pino/lib` megmarad (minden része rövid), a `/password-reset/<hosszú token>` pedig `/password-reset/[TITOK]` lesz; a `+` vagy `=` jelet hordozó `/`-es futás base64, nem út, egészében kikerül. **Rések: több szolgáltatás API-kulcsa pontosan 40 hexa jegy, és egy NÉV NÉLKÜLI ilyen átmegy a szűrőn** (név mellett a névszabály fogja); **egy `/`-lel kezdődő base64 érték, amelyben a `/`-ek úgy osztják a futást, hogy minden rész 32 jegynél rövidebb, szintén átmegy** (a véletlen base64 értékek kb. 1/64-e kezdődik `/`-lel, és még így is kell esnie). Szűkebbre nem tettük: a második réteg a flotta oldali karantén-olvasó (`scripts/naplo-olvas.sh`).
**Költség:** egy sort a szűrő a minták ELŐTT 16 KiB-nál vág, utána 2000 karakternél, és a névminta csak egy név ELSŐ karakterétől indul: minden karakterétől próbálva egy névkarakterekből álló hosszú futam költsége a hossz négyzetével nőtt (mérve: 256 000 `a` karakter percekig futott).
**Zárt hibára esik:** a szűrő csak akkor ír ki bármit, ha az egész bemenetet megszűrte; hiba, a határt (4 MiB) meghaladó bemenet vagy bármi váratlan: kilépés 3, üres stdout, és a kapu NEM ad nyers naplót. Egy sor legfeljebb 2000 karakter, a kimenet legfeljebb 256 KiB: e fölött a LEGRÉGEBBI sorok maradnak ki, és az első sor megmondja, hány (a bolt egy kérés-sora kb. 500 bájt, tehát nagyjából 600 sor fér ki). **Amit nem ígér:** ismert ALAKOK listája, nem tanúsítvány; egy ismeretlen alakú titok átmegy rajta, és egy naplósor szövege támadó által befolyásolható (utasítás-szerű szöveget is hordozhat): ezt nem veszi ki, ezért a szabad szöveg a karantén-olvasón át megy, nem közvetlenül az ágens munkamenetébe.

 A két fájl a PR
beolvadása és a flotta frissítése után itt áll: `/opt/marveen-docker/data/marveen/scripts/host/`.
Vidd át őket (a `scripts/host/fleet-gate.sh`, a `quote-templates-sync.mjs`, a `naplo-szuro.py`, a `docstore-csomag.py` és a `docstore-visszaallit.py`) a gép `/tmp`-jébe úgy, mint a kaput (fent), utána:

Előbb a program útjának szülőmappái: a kapu csak a fájlt és a saját mappáját nézi, és Debianon a
`/usr/local` lehet `root:staff 2775`, ahol a `staff` tagja átnevezhetné a mappát (barracuda, #97):

```bash
cd /root && stat -c '%n %U:%G %a' /usr /usr/local /usr/local/lib
                                             # mindhárom: root:root 755. Ha nem: előbb ott kell rendet tenni, szólj.
```

Utána az öt fájl. **A lenyomat-ellenőrzés a telepítés ELŐTT áll, a szűrő a kapu ELŐTT, és minden lépés csak az előző sikere után
fut** (barracuda, #576): egy új kapu a régi szűrővel a vevők adatait is kiadná. A fájlok előbb egy csak a root által írható
mappába kerülnek, hogy az ellenőrzés és a telepítés között senki ne cserélhesse ki őket:

```bash
cd /root && D=$(mktemp -d) && \
cp /tmp/fleet-gate.sh /tmp/quote-templates-sync.mjs /tmp/naplo-szuro.py /tmp/docstore-csomag.py /tmp/docstore-visszaallit.py "$D"/ && cd "$D" && \
printf '%s  %s\n' \
  1c9228ea1009ef3bfba93a6489d199ce8381bce6d0dc391a7d8534913be3b1f4 fleet-gate.sh \
  d958d5a4050ebbf52610ca70f3574a3e572bf349751fbd7b011411a68a322834 quote-templates-sync.mjs \
  eb7742b23eb3f97021110be880c812c7ee9dc0a70982527402865d6cd91d8f17 naplo-szuro.py \
  d91fb3d777553d9b8a928e8dadc215a0b479a5c8b93d8c61f9d78b86ac2effdb docstore-csomag.py \
  5c2dd27671322b749f32087edbfbfd6d271527a3e4ecb39f4d46f055ee45f6b9 docstore-visszaallit.py | sha256sum -c && \
install -d -o root -g root -m 0755 /usr/local/lib/fleet-gate && \
install -o root -g root -m 0755 naplo-szuro.py /usr/local/lib/fleet-gate/naplo-szuro && \
install -o root -g root -m 0644 quote-templates-sync.mjs /usr/local/lib/fleet-gate/quote-templates-sync.mjs && \
install -o root -g root -m 0755 docstore-csomag.py /usr/local/lib/fleet-gate/docstore-csomag && \
install -o root -g root -m 0755 docstore-visszaallit.py /usr/local/lib/fleet-gate/docstore-visszaallit && \
install -o root -g root -m 0755 fleet-gate.sh /usr/local/sbin/fleet-gate && echo KESZ
                                             # öt OK, utána KESZ. Ha nincs KESZ: állj meg, és szólj; a kapu ekkor még a régi.
```

Az öt lenyomat a repó fájljaié (a `naplo-szuro` a `scripts/host/naplo-szuro.py`, a `docstore-csomag` és a `docstore-visszaallit` a `scripts/host/` azonos nevű `.py` fájljai); a teszt (`GATE-INSTALL-SHA`) piros, ha valamelyik fájl úgy
változik, hogy ez az öt sor nem követi.

Próba a flotta konténeréből (csak olvas):

```bash
cd /home/marveen/marveen && printf '{"templates":[],"snippets":[]}' > /tmp/ures-sablonok.json && bash scripts/arajanlat-sablon-elesre.sh plan /tmp/ures-sablonok.json
                                             # ELOTTE: N sablon, M reszlet / 0 irast vegeznek (probafutas ...)
```

## A köztes állapot: a kapu a stage gépen már áll, az élesen még nem

A hívó szkriptek a #28 óta a kapu nyelvén beszélnek (`ssh fleet@<gép> ps`). A flotta élő fája
(`/home/marveen/marveen`) ezt a változatot csak akkor kapja meg, amikor a kapu MINDKÉT gépen áll,
és az ütemezett feladatokat is akkor írja át acrobot. A két telepítés között tehát:

- **A stage gépre szóló régi hívók az élő fából elutasítást kapnak:** a stage takarítás előszűrője
  (`precheck/stage-gyorsitotar.sh`), az AI mentés a NAS-ra (`ai-db-nas-mentes.sh`), a
  visszaállítási próba (`visszaallitasi-proba.sh`), a kirakat telepítési állapota
  (`kirakat-telepites.sh`), és a napi mentés AI-része a kereszt-másolással együtt.
- **Az éles gépre szóló hívók az élő fából még mennek, de CSAK az 1. és a 3. lépés között.** Az éles
  kapu után (3. lépés) az élő fa régi alakja ott is elutasítást kap: **a 3. lépéstől az 5.-ig az élő
  fából semmi nem megy át**, ezért a 4. és az 5. lépés közvetlenül utána jöjjön.
- **A `lemez-allapot.sh` mindkét gépre szól:** az élő fa régi alakja a stage-en bukik. A
  checkoutból futtatva az ÉLES részét az új nyelven hívja, amit az éles gép a kapu előtt nem
  ért: a `ps` vagy a `df` ott sima Unix-parancsként LEFUT, és mást ír ki, mint amit a szkript vár
  (például folyamatlistát a konténerlista helyett). Ez félrevezető kimenet, nem elutasítás. **Az
  ablak alatt a checkoutból futtatott `lemez-allapot.sh` éles része nem mérvadó, csak a
  stage-része.**

**Az ablak rövid legyen: a két telepítést lehetőleg egy ülésben végezd.** A sorrend:

1. A kapu a stage gépen (a fenti lépések).
2. A stage próba-sorai egy **külön checkoutból**, a #28 állapotán (lent).
3. A kapu az éles gépen.
4. Az éles próba-sorai ugyanabból a checkoutból.
5. acrobot frissíti az élő fát és átírja az ütemezett feladatokat; utána a teljes próba-sor az
   élő fából fut, és a checkout törölhető.

A checkout (a flotta konténerében, a #28 beolvadása után a `main` tartalmazza):

```bash
cd /home/marveen/marveen && git fetch origin main && git worktree add /home/marveen/fleet-gate-proba origin/main
cd /home/marveen/fleet-gate-proba && bash scripts/lemez-allapot.sh
cd /home/marveen/fleet-gate-proba && bash scripts/visszaallitasi-proba.sh ai
```

A szkriptek a kulcsot, a `store/`-t és a munkamappát abszolút úton érik el, tehát a checkoutból
ugyanúgy futnak, mint az élő fából.

**Ha az ablak nem fér egy ülésbe**, a CSAK a stage-re szóló ütemezett feladatokat (a stage
takarítás előszűrőjét viselő feladat, a heti visszaállítási próba) az ablakra érdemes kikapcsolni,
és az 5. lépésben visszakapcsolni: az élő fából futva elbuknak, és az előszűrő hibánál „fail
open”, vagyis minden futáskor egy hibaüzenettel felkelti az ágenst (barracuda, #29). **A napi
mentés maradjon bekapcsolva:** az éles adatbázisok (OS, Commerce, dokumentumok) mentése a 3.
lépésig az élő fából is megy, és csak az AI-része bukik, amit a fenti kézi futtatás pótol. Egy
mentés nélküli ablak rosszabb, mint egy hibaüzenet. A napi mentés AI-részét az ablak alatt a fenti megfeleltetés
új alakjaival, kézzel kell futtatni ugyanebből a checkoutból, ha az ablak egy napnál hosszabb.

Ha kész (5. lépés után):

```bash
cd /home/marveen/marveen && git worktree remove /home/marveen/fleet-gate-proba
```

## Lezárási mérés (a flotta konténeréből, a telepítés után)

```bash
cd /home/marveen/marveen && K=/home/marveen/.ssh/id_ed25519_acropora_monitor
ssh -i $K fleet@100.88.199.87 'docker info'; echo "kilépés: $?"     # elutasítva, kilépés: 2
ssh -i $K fleet@100.88.199.87 bash; echo "kilépés: $?"              # elutasítva, kilépés: 2
ssh -i $K fleet@100.88.199.87; echo "kilépés: $?"                   # elutasítva (nincs interaktív belépés)
ssh -i $K fleet@100.88.199.87 ps                                    # a konténerlista
```

A gépen: `journalctl -t fleet-gate -n 20` mutatja az `allow` és `deny` sorokat.

**A csak olvasó szerep mérése a kapun át** (az élesen; a stage-en `100.88.199.87`,
`cpnjvtte02yakzs9vb0jffky acropora_ai`, és a `"User"` helyett `conversations`):

```bash
cd /home/marveen/marveen && K=/home/marveen/.ssh/id_ed25519_acropora_monitor && G="ssh -i $K fleet@162.55.216.28 psql-ro iwm34jaqp9xmwb72qkrqkwhy acropora tuples"
printf 'select count(*) from "User";\n' | $G                              # egy szám
printf 'create table b8_proba (i int);\n' | $G                            # ERROR: permission denied for schema public
printf 'set default_transaction_read_only = off;\nupdate "User" set "displayName" = "displayName" where false;\n' | $G
                                                                          # ERROR: permission denied for table User
printf "copy (select 1) to program 'id';\n" | $G                          # ERROR: ... must be superuser or ... pg_execute_server_program
```

A második és a harmadik sor a lényeg: az írás nem a `default_transaction_read_only` miatt bukik
el (azt a harmadik sor kikapcsolja), hanem a jog hiánya miatt. A repó tesztje valódi Postgrest
nem ér el, ezért ez a mérés a telepítés része.

## Próba-sor: ezeknek kell zöldnek lenniük a kapun át

A teszt gépen előbb a stage-sorok, az élesítés után az éles sorok. A két telepítés között (lásd a köztes állapotot) a parancsok a checkoutból futnak: a `cd /home/marveen/marveen` helyett `cd /home/marveen/fleet-gate-proba`.

| Mi | Gép | Parancs (a flotta konténeréből) | Várt kimenet |
|---|---|---|---|
| lemez-állapot | mindkettő | `cd /home/marveen/marveen && bash scripts/lemez-allapot.sh` | mindkét gépnél `df` sorok, `---DOCKER---`, a `docker system df` táblázat; nincs „NEM ERHETO EL” |
| a stage takarítás előszűrője | stage | `cd /home/marveen/marveen && bash scripts/precheck/stage-gyorsitotar.sh; echo $?` | `SKIP` vagy egy `[preCheck meres]` sor, kilépés 0 |
| az éles lemez-takarítás előszűrője (`lemez-kapu.sh eles`) | éles | `cd /home/marveen/marveen && bash scripts/precheck/lemez-kapu.sh eles; echo $?` | `SKIP` vagy egy `[preCheck meres, eles]` sor az okokkal, kilépés 0; kilépés 1: a gate-hívás bármely hibája (elérhetetlen gép, a kapu elutasítása, időkorlát) vagy értelmezhetetlen válasz, és az ütemező felébreszt (a `lemez-allapot.sh` vagy egy kézi `ssh` mondja meg, melyik); kilépés 2: csak rossz argumentum vagy `stage` |
| az AI mentés a NAS-ra | stage | `cd /home/marveen/marveen && bash scripts/ai-db-nas-mentes.sh --local` | „bejegyzes: N” (N > 0), kilépés 0 |
| a visszaállítási próba | stage | `cd /home/marveen/marveen && bash scripts/visszaallitasi-proba.sh ai` | „visszatoltve: conversations=… messages=…”, „KESZ.” |
| a kirakat telepítési állapota | stage | `cd /home/marveen/marveen && bash scripts/kirakat-telepites.sh allapot` | az utolsó öt telepítés táblázata |
| az éles verziók | éles | `cd /home/marveen/marveen && bash scripts/eles-verziok.sh` | az alkalmazások sora, nincs „FAIL” |
| a számla-dupla ellenőrzés | éles | `cd /home/marveen/marveen && bash scripts/szamla-dupla-ellenorzo.sh; echo $?` | „KIMENO: nincs dupla.” (0) vagy a duplák (1), de nem „NEM MERHETO” (2) |
| a JEV ismert-szó lista | éles | `cd /home/marveen/marveen && python3 scripts/jev/build_known.py` | lefut, nincs „FAIL psql” |
| a napi mentés | mindkettő | az ütemezett `napi-adatbazis-mentes` egy kézi futtatása | három `backup-db` sor (`<db> <bájt> <toc>`, toc > 0), egy `backup-docstore` sor (`dokumentumok <bájt> <listázott> <tárban> <full\|diff> <csomagolt>`, a listázott = a tárban), a kereszt-másolás `backup-get` és `backup-put` párjai (a dokumentumoknál a nap csomagja ÉS a listája) |
| a déli OS-mentés (D12, RPO 12 óra) | mindkettő | `cd /home/marveen/marveen && bash scripts/mentes-cron.sh osdel; tail -1 store/backup-work/mentes-cron.log` (cron 13:00; az őre 13:50-kor: `scripts/os-del-mentes.sh ellenoriz`) | `... osdel rc=0 KESZ. del <dátum>: eles <bájt> bajt toc <n>, stage <bájt> bajt, sha256 <12>; szabad: eles <GiB> GiB, stage <GiB> GiB` |
| a bolt déli mentése (nyitási lap, H3) | mindkettő | `cd /home/marveen/marveen && bash scripts/mentes-cron.sh boltdel; tail -1 store/backup-work/mentes-cron.log` (cron 13:20; az őre 13:55-kor: `scripts/os-del-mentes.sh ellenoriz bolt`) | `... boltdel rc=0 KESZ. del <dátum>: eles <bájt> bajt toc <n>, stage <bájt> bajt, sha256 <12>; szabad: eles <GiB> GiB, stage <GiB> GiB` |
| a heti frissítés-átnézés | mindkettő | az ütemezett `heti-frissites-atnezes` egy kézi futtatása | `apt-check` és `reboot-required` kimenet; élesen az `env-get` két sora |
| az éles lemez-takarítás | éles | az ütemezett `eles-lemez-takaritas` egy kézi futtatása | `df`, `system-df`, `builder-prune` kimenete |
| a JEV heti pilot | éles | az ütemezett `jev-pilot-heti` egy kézi futtatása | a lekérdezés eredménye `psql-ro`-n át |

Az ütemezett feladatok promptjait acrobot írja át a beolvadás után (a régi alak a kapu után
elutasítást kap). A megfeleltetés:

| Régi alak a gépen | Új alak |
|---|---|
| `docker exec <c> pg_dump ... > ~/backups/<db>/<dátum>.dump` és a `pg_restore --list` ellenőrzés | `backup-db <kulcs> <db> <user>` |
| `docker exec $c tar ... \| gzip -1 > ~/backups/dokumentumok/...` és a `find ... \| wc -l` ellenőrzés | `backup-docstore` |
| a kereszt-másolás | `h=$(ssh <forrás> backup-sum dump <db> <dátum> \| cut -d' ' -f1)`, utána `ssh <forrás> backup-get dump <db> <dátum> \| ssh <cél> backup-put dump <db> <dátum> "$h"` (a dokumentumoknál két pár: `docstore <dátum> full` vagy `diff`, a `backup-docstore` sorának 5. mezője szerint, és `docstore <dátum> lista`). Egy félúton elhalt másolat így nem lesz végleges, és az ismételt futás a jót még aznap fel tudja tenni |
| `find ~/backups -name '*.dump' -mtime +14 -delete` | `backup-prune` (a dokumentum-csomagokat 7 nap után) |
| `apt-check --human-readable \| head -4`, `reboot-required` | `apt-check`, `reboot-required` (a `head` a konténerben), és új: `sshd-match` (áll-e még a kapu; a 0-s kilépést és a `match=1` sort kell látni) |
| `docker ps --filter name=proxy ...`, `docker ps --format "{{.Image}}" \| sort -u` | `ps`, a szűrés a konténerben |
| `docker exec $C env \| grep -E "^MEDUSA_(...)="` | `env-get` |
| `docker exec -i iwm34... psql -U acropora -d acropora -tA` | `psql-ro iwm34jaqp9xmwb72qkrqkwhy acropora tuples` |

## Ami a kapu után NEM megy (szándékosan)

- **A `staging-eles-adattal` skill élő adatot töltene a stage-re** (`pg_restore` írással). Ez
  pont a B7 (valódi ügyféladat a stage-en); a nyilvántartás szerint az anonimizálási lánc után
  jön vissza, más úton.
- **A `tailnet-atallas-meres.sh`**: egyszeri mérés volt, több soros shell az éles gépen.
- Interaktív belépés `fleet`-ként, és minden, ami nincs a fenti táblában.

## Korlátok, amiket tudni kell

- **Az `app-log` a naplót adja, a `naplo-szuro`n át** (Balázs, 2026-10-14 06:53 UTC; a szűrő a G pont óta áll). A Coolify API
  napló-végpontja `read:sensitive` jogot kér, ami a környezeti változók ÉRTÉKÉT is kiadja; ezt a
  flotta nem kapja meg, ezért megy a napló a kapun. Amit egy alkalmazás a naplójába ír, és a szűrő
  nem ismeri fel (a réseit a `naplo-szuro` szakasza sorolja), az a flotta kulcsának tulajdonosa számára látszik: a napló
  olvasási kitettség, ugyanúgy, mint a `coolify-deploy-log`. Mielőtt egy naplórészlet jelentésbe
  vagy üzenetbe kerül, nézd meg, mit ír (a kulcs-visszafejtési hibáknál különösen). Telepítése a kapu újratelepítése:
  a `quote-templates-sync` szakasz telepítési lépése (a `stat` sor, a `sha256sum -c`,
  az `install` sorok) ezt is viszi.

- **A `psql-ro` a `fleet_ro` szereppel csatlakozik** (Balázs, 12:23 UTC): táblánkénti és
  oszloponkénti `SELECT` (Balázs, 2026-10-13 13:04:44 UTC), se superuser, se `pg_execute_server_program`. Írni nem tud, és a `COPY ... TO PROGRAM` sem ad neki
  shellt. A szerepet a kapu listája adja, a hívó nem választhat másikat. A `PGOPTIONS` és a
  backslash-tilalom (a psql `\!` meta-parancsa) ezen felül marad.
- **Amit a szerep NEM zár: a mentési utat.** A `fleet_ro` csak a flotta lekérdezéseinek oszlopait
  látja (a jelszó-hasheket, a tárolt titkokat és a listán kívüli táblákat nem, AMÍG nincs `PUBLIC`
  által olvasható tábla vagy nézet és futtatható `SECURITY DEFINER` függvény: ezt a telepítés előtti
  ellenőrzés méri, és egy későbbi migráció újra behozhatja), de a `pg-dump` és a
  `backup-get` a teljes adatbázist adja a flottának. A szűkítés tehát a kézi és a véletlen olvasás
  ellen véd, egy kompromittált munkamenet ellen nem; a titkosított mentés külön feladat. A lista
  személyes adatot is tartalmaz (a JEV névszűrőjéhez), de csak azt, ami ahhoz kell.
- **A `psql-ro` a DB-konténeren belül marad**, nem jut a gépre: a legrosszabb eset az adatbázis és
  a konténere. **Ezért nincs a listán a Coolify adatbázisa** (barracuda, #28): aki abba írhat, az
  dönti el, mit és milyen csatolással telepít a Coolify, vagyis root a gépen. A két olvasása
  ezért rögzített SQL-lel, név szerint megy. A `coolify-deploy-log` egy telepítés TELJES naplóját
  adja, és egy build-napló kiírhat környezeti változót vagy build-argumentumot: ez olvasási
  kitettség, a kirakat telepítésének követéséhez kell.
- **A `fleet` a docker csoportban marad.** Ha valaha új belépési út nyílik a `fleet`
  felhasználóhoz (jelszó, második kulcs), az megkerüli a kaput: a fenti ellenőrzést érdemes
  időnként újrafuttatni.

## A dokumentumtár mentése (kártya 976dd43f)

Balázs 2026-09-18-i döntése: amikor a napi teljes csomag eléri az 1 GB-ot, a mentés növekményes. 2026-11-26-án 980,5 MB volt,
naponta kb. +2 MB-tal.

**Az alak: heti teljes, napi különbség a héthez képest, nem láncolva.** A `backup-docstore` a konténer `tar` folyamát (ugyanazt,
mint eddig) a root-tulajdonú `docstore-csomag`-on vezeti át (`scripts/host/docstore-csomag.py`):

- ha a legújabb `<nap>.full.tar.gz` 7 napnál régebbi vagy nincs, TELJES csomag készül (`<nap>.full.tar.gz`);
- különben csak azok a fájlok kerülnek a `<nap>.diff.tar.gz`-be, amelyek a hét teljeséhez képest újak, vagy a TARTALMUK (sha256)
  más: egy dokumentum ugyanazon a néven felülírható, és ezt nem az időbélyeg dönti el;
- minden nap készül a tár TELJES listája (`<nap>.lista`: egy fejléc-sor, `# teljes` vagy `# kulonbseg <a teljes napja>`, utána
  fájlonként `<sha256> <méret> <út>`). Ebből látszik a törlés: amit a nap listája nem nevez meg, az aznapra törölve volt.

Mindkét kimenet ideiglenes néven íródik, és csak készen nevezi át: egy megszakadt futás nem hagy félig kész csomagot, amit egy
későbbi nap egésznek venne. A visszaállításhoz így mindig KÉT fájl kell (a hét teljese és a nap különbsége), nem egy lánc.

**A kereszt-másolás** (az ütemezett feladat, acrobot írja): a `backup-docstore` sorának 5. mezője (`full` vagy `diff`) mondja meg,
melyik csomag készült; azt és a `lista`-t kell átvinni, mindkettőt a `backup-sum`/`backup-get`/`backup-put` hármassal
(`docstore <nap> full|diff|lista`). A rész nélküli `docstore <nap>` csak a váltás előtti napok `<nap>.tar.gz` csomagját adja.

**Visszaállítás**, egy adott nap állapota egy ÜRES mappába (a mentés gépén, vagy a másik gép `tavoli/dokumentumok` másolatán):

```bash
cd /root && python3 /usr/local/lib/fleet-gate/docstore-visszaallit ~fleet/backups/dokumentumok <nap> /tmp/dokumentumtar-<nap>
```

(A `scripts/host/docstore-visszaallit.py` a repóból is futtatható ugyanígy, telepítés nélkül.) A program a nap listájának fejléce
szerint kibontja a hét teljesét, rá a nap különbségét, törli, amit a lista nem nevez meg, és MINDEN fájl méretét és sha256-ját
összeveti a listával. Kimenet: `visszaallitva <fájlok> fajl, torolve <n>, elter 0`; bármilyen eltérésnél, hiányzó csomagnál vagy a
mappán kívülre mutató névnél 1-gyel lép ki. A visszaállított `document-store` mappát utána lehet a kötetbe másolni.

**Ami nem változott:** a NAS-ra az éles gép a mentések saját azonosítójával rsync-tükröt tart; az eleve növekményes, és a heti
`acropora-restore-probe` sha256-tal ellenőrzi. Ez a rész csak a hostokon tartott csomagokról szól.

## Visszaállítás (rootként, a gépen)

```bash
cd /root
cp -p /etc/ssh/sshd_config.pre-b8 /etc/ssh/sshd_config && sshd -t && systemctl reload ssh
```

Ezzel az sshd újra a `~fleet/.ssh/authorized_keys`-t olvassa, amiben a kulcs kényszer nélkül
áll (a telepítés nem nyúlt hozzá). A `/etc/ssh/authorized_keys/fleet` maradhat, azt az sshd ilyenkor
nem olvassa. A `/bin/sh` login shell is maradhat (ha mégis: `usermod -s /bin/bash fleet`). A
`fleet_ro` szerep is maradhat; ha el kell vinni, a konténerben, egy tranzakcióban:
`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM fleet_ro; REVOKE USAGE ON SCHEMA public FROM fleet_ro; DROP ROLE fleet_ro;`
(oszlopjog mellett a puszta `DROP ROLE` elbukik).

A `/usr/local/sbin/fleet-gate` maradhat: kényszer nélkül senki nem hívja.

## Az éles lemez-takarítás előszűrője (`precheck/lemez-kapu.sh eles`)

Kártya fde4acc2 (2026-11-14). Az `eles-lemez-takaritas` (`50 */6 * * *`) előszűrője: SKIP csak akkor, ha MINDEN jel a küszöb alatt van. A 2026-11-14 18:49-es mérés (`exchange/lemez-kapu-meres-2026-11-14.txt`) szerint az éles takarítás minden köre builder-prune 0 B volt, a Docker-lemez 31% előtte és utána, a Build Cache 0 B: napi négy teljes modell-kör semmiért.

| jel | küszöb |
|---|---|
| a telebb lemez (a `/` és a `/var/lib/docker` közül) | >= 80% |
| Build Cache visszanyerhető (a `docker system df` utolsó oszlopa) | >= 2 GB |

- **A stage takarítás feltétel nélküli marad, és NEM kap előszűrőt.** Balázs, 2026-11-04 18:42/18:45 UTC, fő csatorna, msg 1567610781254811670, szó szerint: „azert mert van hely naponta ketszer torold ami nem kell. nem kell megvarni amig felmegy 80%-ra". A `lemez-kapu.sh stage` ezért kilépés 2-vel elutasít. A kikapcsolt `stage-gyorsitotar-orjarat` régi kapuja a `stage-gyorsitotar.sh`, változatlanul.
- Az éles képek nem jel (3,1 GB visszanyerhető, nem mozdul; a kép-prune az éles gépen tiltva marad).
- `docker buildx du` nem kapu-művelet (a stage kapuja elutasítja, mérve), ezért a cache-jel a `system-df` Build Cache RECLAIMABLE oszlopa marad; a 2026-09-23-i 35 MB a megosztott rekordok akkori állapota volt, nem állandó. Ha az oszlop újra a privát részen ragadna, a 80%-os lemez-feltétel akkor is ébreszt.
- Hiba (elérhetetlen gép, a kapu elutasítása, időkorlát, értelmezhetetlen válasz) esetén a szkript 1-gyel lép ki, és az ütemező felébreszt; SKIP-nek soha nem olvasódik. A 2-es kilépés csak a rossz argumentum és a `stage`.
- **Időkorlátok:** a `df -P` 2 s, a `system-df --format` 7 s (együtt 9 s, az ütemező 10 s után kilövi). A `system-df` korábban 4 s volt, de az éles gépen 5,07 s-ot mértünk (2026-11-14), az első éles futás ezen elbukott (kilépés 1, ébresztés mérés nélkül).
- Az ütemezés `preCheck` mezője az `~/.claude/scheduled-tasks` alatt él, nem a repóban: acrobot dolga.

## Éjszakai frissítés

A két gép felügyelt éjszakai frissítése és újraindítása (Balázs, 2026-12-11 10:27:33 UTC, OS szál, msg 1580893800711196763): a három
`frissites-*` ige a kapu része (a fenti táblában), a root időzítő és a telepítés leírása külön fájlban van: `docs/fleet-ejjeli-frissites.md`
(a lista-blokk utáni rész hossza korlátos, `GRANT-DOC-MARGIN`, ezért nem itt).
