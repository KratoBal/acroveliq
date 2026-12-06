# Tárolt szöveg olvasása: származás és keretezés (Security Baseline B45)

Egy ágensüzenetet a kézbesítéskor a FELADÓ megbízható profilja szerint keretez a router (`team-trust.ts`, B52): aki a profilja szerint
webet olvas, annak az üzenete `<untrusted>` marad. A TÁROLT szöveg (amit egy másik munkamenet később olvas vissza) ezt eddig
megkerülte: nyers JSON-ként jött, tehát amit egy webet olvasó ágens beleírt, az keret nélkül ért el a következő munkamenetig.

## A szabály

Ugyanaz, mint az üzenetnél, a szöveg ÍRÓJÁRA (`stored-text-trust.ts`): a szöveg `<untrusted source="<fajta>:<író>">` keretben jön, ha
az író nem ismert ágens, vagy a megbízható biztonsági profilja szerint webet olvas, vagy a keresés, ami ezt eldönti, elhasal (zár).
Különben a szöveg változatlan marad, csak egy `provenance` kerül mellé. A főágens íróként nem kérdez profilt. A tulajdonos saját
dashboard-munkamenete (`session`) megbízható író, és olvasóként nyersen kapja a sort a `provenance`-szel (kivéve az átadó rekordot, #456: az MINDEN olvasónak keretez, a tulajdonos session-jének is; a postaláda, #459, a #477 óta a session-nek nyersen adja a szöveget, a `trust` mezővel, és a dashboard Üzenetek nézete jelvénnyel jelöli a nem megbízható forrást; az eszköz-kulcs a keretes oldalon marad).

Az ÍRÓT a szerver a hitelesítő adatból rögzíti (`actor-claims.ts`, `web/stored-writer.ts`), nem a kérés törzséből: az ágens saját
tokenje az ágens neve; a tulajdonos munkamenete `session`; a közös token a törzs állítása, hitelesítetlenül.

A keretezés okai: `unknown-author` (az író nem ismert ágens), `web-reader` (a megbízható profilja szerint webet olvas), `lookup-failed` (a
keresés elhasalt: zár) és `unverified` (az író rögzített, de a hitelesítő adat NEM nevezte meg: a közös token a naplózó pozícióban a törzs
nevét írja, `written_verified` 0; egy megbízható ágens NEVE egy ilyen sorban állítás, nem azonosság). Az író nélküli sor (a
`written_by` oszlop előtti) nem `unverified`: a sor saját nevére esik vissza, és emiatt nem keretezett.

## Hol tart (2026-12-06, a beolvadt PR-ok szerint)

| Út | Állapot |
| --- | --- |
| átadó rekord (`GET /api/tasks/<t>/handoffs/latest`) | kész (#456): a szerző a tokenből; a rekord minden szövege keretezett, nevezett szerkezeti kivételekkel (`task.id`, `status`, `project`, `kind`, `state.phase`, a `code` repo/ág/fej mezője), és egy szerkezeti mező csak akkor marad keret nélkül, ha az értéke is szerkezetinek látszik (#464); a rekord definiálatlan kulcsa nem a saját nevén jön vissza, hanem `extra_field_<n>` alatt, a névvel együtt keretezve (`docs/task-handoff.md`) |
| memória (`GET /api/memories`, `/api/memories/<id>`, a recall memóriasorai) | kész (#458): `written_by`, `written_verified`; az emlék szerkesztése az írót a szerkesztőre cseréli (`docs/memory-system.md`) |
| kanban- és ötlet-komment (`GET /api/kanban/<id>/comments`, `GET /api/ideas/<id>/comments`, a recall `comments` része) | kész (#460): `written_by`, `written_verified` a `kanban_comments` és `idea_comments` táblán; a megjelenített `author` az ágens tokenjéé, ha az nevezi meg |
| postaláda-olvasás (`GET /api/messages`, `/api/messages/<id>`, `/api/messages/threads`) | kész (nautilus, #459, #467, #477): az olvasó út ugyanazzal a besorolással keretez, mint a kézbesítés; a `result` mezőt annak írója szerint (aki lezárta az üzenetet), nem a címzett szerint. A tulajdonos session-je a szöveget nyersen kapja a `trust`/`resultTrust` mezővel, a dashboard forrás-jelvényt mutat (#477); minden más olvasó, az eszköz-kulcs is, keretben |
| kanban kártya címe és leírása: a szerző rögzítése és a KIOSZTÁSI ÜZENET | kész (#461): `text_written_by`, `text_written_verified` a `kanban_cards` táblán (a szerver a tokenből írja, a szöveg szerkesztése az írót a szerkesztőre cseréli, a törzs nem állíthatja). A kiosztási üzenet (`fireKanbanDispatch`) a FŐÁGENS nevében megy, tehát a router `<trusted-peer>`-ként keretezi, és a router a trusted-peer szövegből kiszedi a beágyazott `<untrusted>` címkét: ezért egy nem megbízható író kártyájának szövege NEM kerül az üzenetbe, az üzenet megmondja, miért, és a táblára mutat. Az író nélküli (régebbi) kártya változatlan: nincs rögzítve, nem keretezett (a határ). A `breakdown/accept` a szülő szövegéből modellel származtatott alfeladatokat az untrusted szülő írójával rögzíti (#466) |
| kanban kártya címe és leírása olvasáskor (lista, archivált, gyerekkártyák, heartbeat-összefoglaló, recall `cards`) és a kártya-események (`actor`) | kész (#462): token-olvasónak a nem megbízható író kártyájának címe és leírása keretben jön, `provenance`-szel (csak a keretezett kártyán: a lista több száz sor); a heartbeat-összefoglaló címeit a VÁGÁS UTÁN keretezzük, hogy a keret ne vágódjon el; az esemény `actor`-a és a self-move szabály a token neve (a törzs értéke csak a tulajdonos session-jénél). A `fleet-api.sh kanban-list` és `kanban-keres` figyelmeztet; a `kanban-keres --cim` a MEGJELENÍTETT címre illeszkedik |
| a napi napló sorai (`GET /api/daily-log`, a recall `logs` része) és az audit-log `diary` forrása (napló- ÉS memóriasorok) | kész (#463): `written_by`, `written_verified` a `daily_logs` táblán; az audit-log (`OLVASO` osztály, token-olvasható) memóriasorai a #458 olvasó útjai közül kimaradtak, ez zárta |
| az ötletdoboz saját szövege (`GET /api/ideas`: cím és leírás) | kész (#468): `text_written_by`, `text_written_verified` az `idea_box` táblán; az ötletből előléptetett kártya (`promote`) és a `promote-breakdown` szülő- és gyerekkártyái az ÖTLET íróját viszik, akárki nyomja meg a gombot; az író nélküli régi ötlet változatlan; a `category` és a `source` rövid címke, nem keretezett |
| a dashboard `/api/overview` legutóbbi-tevékenység sorai és `GET /api/open-matters` (nautilus) | kész (#469): a szövegek ugyanúgy keretezettek, ahogy a saját olvasó útjuk adja (memória, átadó rekord kérdése, várakozó kártya címe, üzenet-részlet), a részletek a keretezés ELŐTT vágva; a tulajdonos session-je nyersen kapja |
| a feladat-tábla szövegei (`tasks`: cím, cél, utolsó esemény hivatkozás) és a döntés-sorok (`decisions.ts`, jóváhagyások) | nyitott (nautilus következő szelete): a `tasks` tábla nem rögzít írót |
| `exchange/` fájlok | nyitott, külön tétel (jog-szűkítés Balázs listáján, nautilus #465 draft): olvasáskor nem jelölhető (fájlrendszer); írás-oldali szerző-fejléc, jog-szűkítés vagy a karantén-olvasó |
| `scripts/dream-query.py` | szunnyadó (nincs ütemezett hívója), közvetlenül SQLite-ból olvas: ha bekötik, ugyanez a rés |
| a modellhívások (`generateBreakdown`: a kártya és az ötlet szövege egy modellnek megy) | megnevezve, nem érintve: a modell kimenetét a `breakdown/accept` és a `promote-breakdown` az untrusted szülő írójával rögzíti |

**Korlátok, kimondva.** (1) Az író nélküli sor (a `written_by`, `text_written_by` oszlop előtti kártya, ötlet, napló, emlék) változatlan: a kártyánál és az ötletnél nincs rögzítve, nem keretezett (acrobot döntése: több száz élő kártya keretezése megállítaná a táblát); az emléknél, kommentnél és naplónál a sor saját nevére (`agent_id`, `author`) esik vissza, `basis` jelzi. (2) Hogy egy federation-kapcsolat olvashat-e ezeken az útvonalakon, nincs lemérve: a keret csak a `kind: token` olvasónak megy. (3) A `fleet-api.sh` figyelmeztetései (stderr) csak a segédparancsokra vonatkoznak; egy nyers `curl` a keretet a szövegben kapja, a figyelmeztetést nem.

## A figyelmeztetés az ágensnek

A keretezett sorok számát az `X-Stored-Text-Framed` fejléc adja. A segédparancsok (`fleet-api.sh memory-search`, `fleet.py mem-search`,
`fleet-api.sh kanban-comments`, `fleet-api.sh handoff-read`) a keret jelentését STDERR-re írják (a stdout a JSON marad, mert gépi
olvasók parsolják).
