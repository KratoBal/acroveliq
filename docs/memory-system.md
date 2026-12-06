# Memória-rendszer

> Az asszisztens nem felejt két üzenet között. Réteges memória hibrid kereséssel, ami magától priorizál és felejt, mint az emberi emlékezet.

---

## 🎯 Mit tud / miért érdekes

A nyelvi modellek alapból "amnéziásak": minden munkamenet üres lappal indul. Marveen ezt egy **réteges, öntisztító memóriával** oldja meg, ami az emberi emlékezetet utánozza:

- **hot** — ami MOST történik (aktív feladatok, függő döntések)
- **warm** — stabil tudás (preferenciák, konfiguráció, projekt-kontextus)
- **cold** — hosszútávú tanulságok, történeti döntések, archívum
- **shared** — más ügynököknek is releváns infó

A memóriák **salience decay**-en mennek át: ami sokáig nincs használva, halványul; ami gyakran előkerül, az "elöl" marad. A keresés **hibrid** (kulcsszó + jelentés szerint egyszerre), és minden este készül egy **napi napló** — emberi összefoglaló arról, mi történt aznap.

**Kuriózum:** az ügynök nem "adatbázist kérdez le" — ugyanúgy olvassa a memória-bejegyzéseket, mint bármi mást a kontextusában. Ettől az élmény természetes: valódi emlékezés, nem keresés. Minden adat helyi (SQLite + helyi embedding), nincs felhő-függőség, és munkamenet-újraindítást is túléli — amit az ügynök megtanult, megmarad. A dashboardon Obsidian-stílusú kapcsolati gráfban is böngészhető.

---

## 🛠 Hogyan működik

### Tárolás és tier-ek

SQLite (`store/`), FTS5 indexszel. Minden emlék: tartalom + tier + kulcsszavak + időbélyegek + opcionális 768-dimenziós embedding.

| Tier | Mikor | Példa |
|------|-------|-------|
| **hot** | aktív feladat, függő döntés | "folyamatban lévő kutatás" |
| **warm** | stabil konfig, preferencia | "tömör válaszokat kér" |
| **cold** | tanulság, történeti döntés | "a cache TTL 5 perc volt optimális" |
| **shared** | más ügynöknek is kell | "az X API kulcs a vaultban van" |

Réteg-választás automatikus: feladat kész → hot-ból törlés + napi naplóba; preferencia → warm; tanulság → cold; több ügynöknek → shared.

### Hibrid keresés (FTS5 + Vektor + RRF)

A keresés két párhuzamos csatornán fut, majd fúzionál:

- **FTS5** — SQLite natív full-text, pontos szóegyezés, gyors.
- **Vektor** — minden emlék mentéskor kap egy 768-dim embedding-et (Ollama `nomic-embed-text`); cosine similarity rangsorol, a jelentést érti, nem csak a szavakat.
- **RRF (Reciprocal Rank Fusion, k=60)** — a két lista összefésülése: `score(d) = Σ 1/(k + rank)`. Előnye: nem kell a pontszámokat normalizálni, csak a rangsor számít.

Az Ollama opcionális — nélküle is megy, csak FTS5-tel.

### Salience decay

- Első **7 nap**: nincs decay.
- 7 nap után: **0,5%/nap** csökkenés (`salience * 0.995`).
- Minimum **0,01** — sosem törlődik, csak háttérbe kerül.
- Hozzáféréskor **+0,1 boost** (max 5,0) — amit gyakran keresnek, releváns marad.

A "gentle decay": a régi emlékek nem zavarják a keresést, de mindig visszakereshetők. Az éjszakai [dream-engine](dream-engine.md) mozgatja az elavult hot tételeket cold-ba (sosem törlés).

### Napi napló

Append-only, ágensenként: automatikus bejegyzések napközben + 23:00-kor napi összefoglaló. Nem módosul — kronológiai archívum, ez kerül reggel a napindítóba.

### PreCompact hook (automatikus mentés)

Mielőtt a Claude Code kontextusablaka tömörítődik, a `PreCompact` hook átnézi a beszélgetést, kiemeli a fontos döntéseket/preferenciákat/tanulságokat, elmenti a megfelelő tierbe, és napi napló bejegyzést ír — így a tömörítéskor semmi fontos nem vész el.

### Gráf nézet + embedding backfill

A dashboard memória-oldalán force-directed (HTML5 Canvas) gráf: zoom/pan, keresés-highlight, kattintásra kibontható panel, a kulcsszó-kapcsolatokat mutatja ágensek közt. A régi, embedding nélküli emlékek automatikusan (és `POST /api/memories/backfill`-lel manuálisan) kapnak vektort.

### Ki írta, és hogyan jön vissza (Security Baseline B45)

Egy emléknek két neve van, és nem ugyanaz: az `agent_id` a HATÓKÖR (kié az emlék; a kérés törzse nevezi meg, és az ágensek `shared`-be
vagy másik ágens listájába is írnak), a `written_by` pedig az ÍRÓ, amit a szerver a hitelesítő adatból rögzít a mentéskor és a
szerkesztéskor (`written_verified`: 1, ha a token nevezte meg). Az ágens saját tokenje az ágens nevét adja, akármit mond a törzs;
a tulajdonos dashboard-munkamenete `session`; a közös token a törzs állítását viszi, hitelesítetlenül. Egy szerkesztés az írót a
szerkesztőre cseréli (különben egy webet olvasó ágens egy megbízható emlék szövegét átírhatná a megbízható neve alatt). A
`written_by` előtti sor írója NULL: az olvasó az `agent_id`-re esik vissza, és ezt `basis: "agent_id"`-val jelzi.

Olvasáskor (`GET /api/memories`, `GET /api/memories/<id>`) minden sor kap egy `provenance`-t: `{author, verified, basis, framed, reason}`.
Tokennel olvasó kapja a keretet: ha az író nem ismert ágens, vagy a megbízható biztonsági profilja szerint webet olvas, vagy a keresés
elhasal (zár), a `content` és a `keywords` `<untrusted source="memory:<író>">` keretben jön (ugyanaz a szabály, mint az ágensüzenetnél,
`team-trust.ts`, B52, és az átadó rekordnál, `docs/task-handoff.md`). A keretezett sorok számát az `X-Stored-Text-Framed` fejléc adja; a
`fleet-api.sh memory-search` és a `fleet.py mem-search` ezt STDERR-re írja ki figyelmeztetésként (a stdout a JSON-tömb marad). A `GET /api/recall` (`?q=` és `?date=` ág) ugyanezeket a memóriasorokat adja, ezért ugyanígy keretez, ugyanazzal a fejléccel (barracuda, #458). NEM keretezett még, következő szelet: a recall `logs` (a napi napló sorai, szerzőjük a törzsből jön) és `comments`/`cards` részei. A
tulajdonos saját dashboard-munkamenete a sort keret nélkül kapja, a `provenance`-szel (ott az `reason` megmondja, mi lett volna). A többi
mező (azonosítók, kategória, idők, hatókör) érintetlen.

### API

```bash
POST /api/memories                       # mentés (agent_id, content, tier, keywords)
GET  /api/memories?agent=&q=&tier=        # keresés (kulcsszó)
GET  /api/memories/search?agent=&q=&hybrid=true   # hibrid (FTS5 + vektor)
POST /api/daily-log                       # napi napló (append-only)
POST /api/memories/backfill               # embedding backfill
```

Zero-config: az SQLite automatikusan létrejön, az embedding mentéskor generálódik.
