# Az éjszakai frissítés: a két gép felügyelt frissítése és újraindítása

A `frissites-*` igék a kapu részei: `docs/fleet-gate.md`, a műveletek táblája.
**Balázs döntése:** 2026-12-11 10:27:33 UTC, OS szál, msg 1580893800711196763 („mehet”), a javaslatra
(msg 1580893609387884545): a két gép (`acropora-prod-01`, `acropora-ai-stage-01`) frissítése és
újraindítása FELÜGYELT, éjjel, és CSAK az ő aznapi igenére. Nincs `unattended-upgrades`, és nincs
újraindítás jelölő nélkül. A reggeli ellenőrzés a flotta oldalán van, nem itt.

**Hogyan működik:**

1. Egy root időzítő (`fleet-ejjeli-frissites.timer`) minden éjjel 01:30-kor (Europe/Budapest) elindítja a
   `/usr/local/sbin/fleet-ejjeli-frissites` szkriptet (`scripts/host/ejjeli-frissites.sh`). `Persistent=false`: egy elmulasztott
   éjszakát nem pótol (a jóváhagyás arra az éjszakára szólt, és egy későbbi indulás nem futtathatja).
   **Miért 01:30:** a mentések 03:00 és 05:00 között futnak (a hosti OS 03:0x, a dokumentumtár 03:30, a Commerce 04:0x, plusz a flotta
   03:00, 03:30, 04:10, 05:00 feladatai); 01:00 és 02:00 között csend van.
2. A szkript CSAK akkor dolgozik, ha a `/var/lib/fleet-frissites/jovahagyas` jelölő: rendes fájl (nem symlink), tulajdonosa `fleet`,
   legfeljebb 64 bájt, és tartalma PONTOSAN a mai budapesti dátum (`ÉÉÉÉ-HH-NN`, legfeljebb egy sorvéggel). Minden más: kilépés 0-val,
   egy naplósor („nincs jovahagyas” vagy „ervenytelen jovahagyas”), és nem történik semmi.
3. Egyezésnél a jelölőt ELŐSZÖR elfogyasztja (átnevezi `jovahagyas.felhasznalt-<dátum>`-ra), és csak utána dolgozik: **egy igen egy
   éjszaka**. Ha a frissítés vagy az újraindítás rosszul sül el, másnap éjjel nem fut újra magától.
4. A munka: szabad-e a dpkg/apt zár (ha nem: naplósor, kilépés); `dpkg --audit` tiszta-e (ha egy félig telepített csomag van, vagy a parancs hibával áll meg: naplósor, kilépés, a jelölő elfogyott, nincs újraindítás); `apt-get update`; `DEBIAN_FRONTEND=noninteractive apt-get -y -o
   Dpkg::Options::=--force-confold --with-new-pkgs upgrade` (NEM `full-upgrade`: csomag nem törlődik). Hiba esetén (a zár foglalt, az
   `update` vagy az `upgrade` hibával áll meg) NINCS újraindítás. Ha az `upgrade` rendben lefutott, és a `/var/run/reboot-required`
   létezik: naplósor, majd `systemctl reboot`; különben nem indul újra.
5. A napló: `/var/log/fleet-frissites.log` (0644), soronként időbélyeg, eredmény, a frissített csomagok száma, kilépési kód, újraindítás
   igen/nem.
6. Az `apt-get update` és az `upgrade` kimenetének utolsó 200-200 sora a `/var/log/fleet-frissites-apt-<nap>.log` fájlba kerül (0600, root):
   ez a diagnózis-fájl, a gépen marad. A `frissites-allapot` ezt NEM adja ki, csak a fő naplót (a fő naplóban nincs apt-kimenet).

**A jelölőt a flotta a kapun át adja, Balázs aznapi igenje után:**

```bash
ssh <gép> frissites-jovahagy 2026-12-12      # CSAK a mai vagy a holnapi budapesti dátum; egy fájl, atomikusan
ssh <gép> frissites-allapot                  # a jelölő és a napló utolsó 40 sora
ssh <gép> frissites-visszavon                # a jelölő törlése (ha Balázs meggondolja magát az éjszaka előtt)
```

**Amit ez NEM old fel:** a jelölőt a `fleet` felhasználó írja, tehát a flotta kulcsával bárki, aki a kaput eléri, ezt az egy fájlt
létrehozhatja a mai vagy a holnapi dátummal. A védelem nem a jelölő titkossága, hanem az, hogy a szkript EGYETLEN dolgot tud
elvégezni (apt `upgrade`, szükség esetén újraindítás), ezt is csak a jelölő napján, egyszer, és hogy a jelölő kiírása a kapun át naplózott
(`fleet-gate` címke). A jelölő a flotta fegyelme: acrobot csak Balázs aznapi igenje után ír.

### Telepítés (Balázs, rootként; előbb `acropora-ai-stage-01`, és csak ha ott rendben ment, az éles)

A négy fájl a PR beolvadása és a flotta frissítése után itt áll: `/opt/marveen-docker/data/marveen/scripts/host/`
(`fleet-gate.sh`, `ejjeli-frissites.sh`, `ejjeli-frissites.service`, `ejjeli-frissites.timer`). Vidd át őket a gép `/tmp`-jébe úgy, mint
a kaput (`docs/fleet-gate.md`). **A kapu új változata is kell** (a három `frissites-*` ige a kapu része): előbb a `docs/fleet-gate.md` „Telepítés, gépenként”
`fleet-gate` lépése, az ottani sha256-tal.

```bash
cd /root
install -d -o fleet -g fleet -m 0755 /var/lib/fleet-frissites
install -o root -g root -m 0750 /tmp/ejjeli-frissites.sh /usr/local/sbin/fleet-ejjeli-frissites
install -o root -g root -m 0644 /tmp/ejjeli-frissites.service /etc/systemd/system/fleet-ejjeli-frissites.service
install -o root -g root -m 0644 /tmp/ejjeli-frissites.timer /etc/systemd/system/fleet-ejjeli-frissites.timer
echo '38fc10c0be78fab429c0675cfd47e8c8dd87ed5e800e72d63a30b2e02f3c92f8  /usr/local/sbin/fleet-ejjeli-frissites' | sha256sum -c
echo '841559bcf604b3d52f6c72acc39b5df0ede60613da8983fff7e2e653ea5d4f48  /etc/systemd/system/fleet-ejjeli-frissites.service' | sha256sum -c
echo '1da79741a636b68bf1c0e9fd6d43ad0dbd6b00843b7fab88088ab1a3533b4575  /etc/systemd/system/fleet-ejjeli-frissites.timer' | sha256sum -c
                                             # mind a három: OK. Ha nem: állj meg, és szólj.
systemctl daemon-reload
systemctl enable --now fleet-ejjeli-frissites.timer
systemctl list-timers fleet-ejjeli-frissites.timer
                                             # NEXT: a következő 01:30 (Europe/Budapest); jelölő nélkül a futás semmit nem csinál
stat -c '%n %U:%G %a' /var/lib/fleet-frissites /usr/local/sbin/fleet-ejjeli-frissites
                                             # /var/lib/fleet-frissites fleet:fleet 755, a szkript root:root 750
```

A három lenyomat a repó fájljaié (a teszt `GATE-FRISS-SHA` őrzi, hogy ez a három sor nem marad le).

**Az első éjszaka előtt (a stage gépen; ELŐTTE a `frissites-allapot` mondja: „jóváhagyás: nincs”, mert egy mai jelölővel a szkript dolgozna, nem csak próbálna):**

```bash
cd /root && /usr/local/sbin/fleet-ejjeli-frissites; tail -n 3 /var/log/fleet-frissites.log
                                             # "nincs jovahagyas (nap: ...)": a szkript jelölő nélkül nem csinál semmit
```

### Visszaállítás (rootként)

```bash
cd /root
systemctl disable --now fleet-ejjeli-frissites.timer
rm -f /var/lib/fleet-frissites/jovahagyas
```

Ezzel az éjszakai futás megszűnik; a szkript és az `apt` által frissített csomagok maradnak (a frissítés csomagot nem töröl, de a
visszagörgetése a csomagkezelő dolga). A `/var/lib/fleet-frissites` és a napló maradhat.
