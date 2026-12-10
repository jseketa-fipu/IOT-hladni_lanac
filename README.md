# IOT – hladni lanac (pico-sim)

Raspberry Pi Pico W na kojem se izvodi **pravi MicroPython**, simuliran u pregledniku.
To je naša zamjena za Wokwi u zadatku *Nadzor hladnog lanca*: cijela grupa radi u jednom
Git repozitoriju, a svaki push osvježi objavljeni simulator.

**Otvori:** https://jseketa-fipu.github.io/IOT-hladni_lanac/ i pritisni **▶ Run**.

**Zahtjevi:** [docs/zahtjevi.md](docs/zahtjevi.md) je Lukin plan zadatka u kojem je sve što
smo dodali ili promijenili jasno označeno s **[DODANO]** / **[PROMIJENJENO]**.

**Predaja:** mapa [predaja/](predaja/) sadrži izvještaj, prezentaciju, shemu spajanja i
rezultate testova.

> Tekst na samoj stranici simulatora (gumbi, ploča *Parts*, poruke) i ispis alata u
> terminalu su na engleskom, pa se ovdje navode onako kako pišu na zaslonu.

---

## Sadržaj

- [Brzi početak (na svom računalu)](#brzi-početak-na-svom-računalu)
- [Svakodnevni rad](#svakodnevni-rad)
- [Automatsko osvježavanje](#automatsko-osvježavanje)
- [Testovi](#testovi)
- [Simulator u terminalu (npm run sim)](#simulator-u-terminalu-npm-run-sim)
- [Popis naredbi](#popis-naredbi)
- [Korištenje stranice](#korištenje-stranice)
- [Promjena sklopa](#promjena-sklopa)
- [Pokretanje u Wokwiju](#pokretanje-u-wokwiju)
- [Objava](#objava)
- [Rješavanje problema](#rješavanje-problema)
- [Kako radi](#kako-radi)
- [Raspored projekta](#raspored-projekta)
- [Poznata ograničenja](#poznata-ograničenja)

---

## Brzi početak (na svom računalu)

Jednom treba instalirati:

| Alat | Verzija | Provjera |
|---|---|---|
| [Node.js](https://nodejs.org/) | 22 ili novija | `node -v` |
| [Python](https://www.python.org/) | 3.10 ili novija (samo za testove logike) | `python --version` |
| [Git](https://git-scm.com/) | bilo koja | `git --version` |

Zatim:

```sh
git clone https://github.com/jseketa-fipu/IOT-hladni_lanac.git
cd IOT-hladni_lanac
npm install
npm run dev
```

Otvori **http://localhost:8080** i pritisni **▶ Run**. Prvo pokretanje preuzima MicroPython
firmware (oko 2 MB) u `public/firmware/`; nakon toga sve radi i bez interneta.

---

## Svakodnevni rad

Program koji se izvodi na Picu nalazi se u mapi **`project/`**:

| Datoteka | Što je |
|---|---|
| `project/main.py` | Program: čita senzor, zapisuje na SD karticu, upravlja LED-om, obrađuje tipkalo |
| `project/hladni_lanac.py` | Logika odluke (provjera raspona, alarm, dnevni sažetak), bez koda za sklopovlje |
| `project/diagram.json` | Ožičenje: koji je dio spojen na koji pin |
| `project/sdcard.py`, `project/ds1307.py` | Driveri za SD karticu i sat |

Dobar način rada:

1. U jednom terminalu neka radi **`npm run dev`**, a stranica neka je otvorena u pregledniku.
2. U drugom terminalu neka radi **`npm run test:watch`**.
3. Uredi datoteku u `project/` u svom editoru i spremi je.
4. Stranica se osvježi i ponovno pokrene simulaciju s tvojom promjenom, a u drugom se
   terminalu ponovno pokrenu testovi. Stranica se pokrene za nekoliko sekundi; promjena
   `.py` datoteke pokreće sve testove, što traje oko minute (jedna datoteka s testovima
   traje nekoliko sekundi).
5. Kad si zadovoljan, napravi commit i push. GitHub pokreće iste testove i, ako prođu,
   osvježi objavljenu stranicu.

> Editor koda **na stranici** služi za brze pokuse. Ne sprema na disk, a automatsko
> osvježavanje odbacuje njegove promjene. Pravi posao radi u svom editoru.

---

## Automatsko osvježavanje

`npm run dev` prati tri mape:

| Promijeniš… | Što se dogodi |
|---|---|
| `project/` (main.py, diagram.json, …) | Datoteke se kopiraju, stranica se osvježi, a simulacija se **sama ponovno pokrene** ako je radila |
| `src/` (sam simulator) | Stranica se ponovno izradi i osvježi |
| `public/` (HTML, CSS) | Kopira se, stranica se osvježi |

Stranica i nakon osvježavanja pamti koja je kartica bila otvorena i koja je pločica odabrana.

---

## Testovi

Postoje tri vrste i sve se na tvom računalu izvode jednako kao na GitHubu.

### 1. Testovi logike (Python, ispod sekunde)

`test/python/` testira `project/hladni_lanac.py` običnim CPythonom: granice raspona, kada
se pali alarm, račun dnevnog sažetka, oblik CSV-a. Simulator se pritom ne koristi.

```sh
npm run test:py
```

### 2. Testovi u simulaciji (pravi MicroPython, oko minute)

`test/*.test.ts` pokreću **pravi MicroPython firmware** sa stvarnim datotekama projekta na
simuliranom Picu i dijelovima, pa rade ono što bi radila osoba u laboratoriju: postave
senzor na 10 °C, pričekaju tri minute, pritisnu tipkalo, izvade SD karticu. Provjeravaju
serijski ispis, LED i CSV datoteke na kartici.

Simulirano vrijeme teče onoliko brzo koliko računalo može (minute simuliranog vremena
traju sekunde), pa su brzi i scenariji poput „pretoplo dulje od 2 minute”. Svi testovi
zajedno traju oko 1–1,5 minute, a jedna datoteka 5–60 sekundi. Prvo pokretanje preuzima
MicroPython firmware u `public/firmware/` (jednom treba internet).

```sh
npm run test:sim                                  # svi
node --import tsx --test test/sdcard.test.ts      # samo jedna datoteka
```

### 3. Provjera u pregledniku (po želji)

Prolazi kroz pravu stranicu u Chromeu bez prozora: Run, postavi senzor klizačem na 6,5 °C,
pričeka mjerenje na 6,5 °C, pritisne tipkalo i provjeri sažetak, otvori CSV iz ploče SD
kartice. Svaka greška na stranici ruši provjeru.

```sh
npm run dev            # u jednom terminalu
node test/browser.mjs  # u drugom
```

Chrome se traži na zadanoj putanji za Windows; drugdje postavi `CHROME=/putanja/do/chrome`
ili koristi Firefox: `BROWSER=firefox CHROME=/usr/bin/firefox node test/browser.mjs`.

### Praćenje promjena

```sh
npm run test:watch
```

Pokreće testove pri svakom spremanju, i to samo one koji su bitni:

| Spremiš… | Pokreće se |
|---|---|
| datoteku s testovima `test/xyz.test.ts` | samo ta datoteka |
| bilo koju `.py` datoteku | testovi logike, zatim testovi u simulaciji |
| bilo što u `src/` ili `diagram.json` | testovi u simulaciji |

Pri pokretanju i kad pritisneš **Enter** pokreće sve (testove logike, zatim testove u
simulaciji); **Ctrl+C** ga zaustavlja.

---

## Simulator u terminalu (npm run sim)

Želiš vidjeti što program radi kad je tri minute pretoplo, a da ne čekaš tri minute i ne
pišeš test? `npm run sim` pokreće stvarni projekt (`project/*.py` + `project/diagram.json`,
pravi MicroPython, svi dijelovi) u terminalu, ubrzano prolazi kroz vremenski slijed onoga
što mu radiš, ispisuje serijski ispis sa **simuliranim** vremenom ispred svakog retka i
završava sažetkom: stanja LED-a, poruke alarma, datoteke na SD kartici i njihovi zadnji retci.

Provjere za zadatak koje možeš kopirati:

```sh
# 1. Normalan rad: 5 °C, jedna minuta, bez alarma, LED ugašena
npm run sim -- --temp 5 --for 1m --expect "U_RASPONU" --expect-led led1=off

# 2. Pretoplo dulje od 2 minute: poruka alarma i upaljena LED
npm run sim -- --temp 10 --for 2m30s --expect "[ALARM]" --expect-led led1=on

# 3. Zagrijavanje, povratak u raspon, pa tipkalo ispisuje sažetak i kraj CSV-a
npm run sim -- --temp 5 --at 30s temp=10 --at 3m30s temp=5 --at 4m press --for 5m

# 4. Dnevni sažetak u ponoć (sat kreće od 23:58)
npm run sim -- --rtc "25.11.2026 23:58:00" --for 3m --expect "[DNEVNI SAZETAK]"

# 5. Bez SD kartice: program to javi i mjeri dalje
npm run sim -- --sd out --for 30s --expect "kartica nije dostupna"
```

Kako izgleda (primjer 3, srednji dio izrezan):

```text
00:00:00.670  [RTC] sat: 17.11.2026 10:00:00
00:00:00.694  [SENZOR] pronaden DS18B20 (2801005e1d0000be)
00:00:21.495  [MJERENJE] 17.11.2026 10:00:21 | 5.00 C | U_RASPONU
00:00:30.000  >> temp=10
00:00:31.490  [MJERENJE] 17.11.2026 10:00:31 | 10.00 C | ODBROJAVANJE
...
00:02:41.472  [ALARM] temperatura 10.00 C izvan raspona 2.0-8.0 C vec 2 min 10 s
...
00:03:30.000  >> temp=5
00:03:31.473  [ALARM KRAJ] temperatura 5.00 C ponovno u rasponu, ukupno izvan raspona 3 min 0 s
00:04:00.000  >> press
00:04:00.007  [TIPKALO] pritisak
00:04:00.008  [SAZETAK] 17.11.2026: mjerenja 24, min 5.00 C, max 10.00 C, prosjek 8.75 C, izvan raspona 3 min 0 s, alarma 1, neuspjelih 0
...

---- summary ----
simulated 5 min 0 s in 13.3 s wall time (22.5x)
RTC now: rtc1 17.11.2026 10:05:00
LEDs: led1 off
measurements: 30
alarm messages (2):
  [ALARM] temperatura 10.00 C izvan raspona 2.0-8.0 C vec 2 min 10 s
  [ALARM KRAJ] temperatura 5.00 C ponovno u rasponu, ukupno izvan raspona 3 min 0 s
SD sd1 (inserted)
  hladnjaca.csv  1122 B
    17.11.2026 10:04:31,5.00,U_RASPONU
    17.11.2026 10:04:41,5.00,U_RASPONU
    17.11.2026 10:04:51,5.00,U_RASPONU
```

Retci koji počinju s `>>` su tvoje radnje. U terminalu su alarmi i greške crveni, a sažeci
cijan; kad ispis ide u datoteku ili cjevovod, boja nema.

**Što možeš raditi na vremenskom slijedu** (`--at <vrijeme> <radnja> [<radnja>...]`; vremena
su simulirano vrijeme od uključenja, npr. `500ms`, `30s`, `3m30s`, `1h`):

| Radnja | Značenje |
|---|---|
| `temp=10` / `temp:temp1=4` | postavi temperaturu DS18B20 (svih senzora ili jednog po id-u) |
| `press` / `press:btn1` | pritisni tipkalo na 300 ms |
| `hold:btn1=2s` | drži tipkalo pritisnuto neko vrijeme |
| `sensor=off` / `sensor=on` | iskopčaj senzor / ponovno ga priključi |
| `sd=out` / `sd=in` | izvadi SD karticu / vrati je |
| `rtc="25.11.2026 23:58:00"` | namjesti sat DS1307 |
| `send="tekst"` | upiši u serijski ulaz (rade `\r`, `\n`, `\x03` = Ctrl+C) |

**Opcije:** `--temp`, `--rtc`, `--sd in|out`, `--sensor on|off` postavljaju početne uvjete
(sat kreće od 17.11.2026 10:00:00 ako ne zadaš `--rtc`, pa su pokretanja ponovljiva;
`--rtc` prima i stariji zapis `2026-11-25 23:58:00`).
`--for` je ukupno trajanje (zadano: zadnja radnja + 30 s, najmanje 1 minuta).
`--until "tekst"` zaustavlja čim se tekst ispiše. `--expect "tekst"` (može više puta) i
`--expect-led led1=on|off` pretvaraju pokretanje u provjeru: završava s
`all checks passed` ili `FAIL` i izlaznim kodom 1. `--quiet` ispisuje samo sažetak,
`--sd-dump neka-mapa` kopira datoteke s kartice da možeš otvoriti CSV,
`--firmware pico` koristi firmware za obični Pico, `--realtime` radi stvarnom brzinom.
`npm run sim -- --help` ispisuje sve opcije.

**Dulji scenariji** idu u JSON datoteku s istim opcijama:

```json
{
  "temp": 5,
  "for": "5m",
  "timeline": [
    { "at": "30s", "do": "temp=10" },
    { "at": "3m", "do": "press" },
    { "at": "4m", "do": ["temp=5", "sd=out"] }
  ],
  "expect": ["[ALARM]", "[SAZETAK]", "[SD] greska pri zapisu"],
  "expectLed": { "led1": "off" }
}
```

```sh
npm run sim -- scenario.json            # opcije iza datoteke dodaju se njezinima
```

Pokretanje MicroPythona (prva simulirana sekunda) je spori dio, nekoliko sekundi stvarnog
vremena; nakon toga minute simuliranog vremena traju sekunde.

---

## Popis naredbi

| Naredba | Što radi |
|---|---|
| `npm install` | Instalira ovisnosti (jednom, i nakon povlačenja promjena u `package.json`) |
| `npm run dev` | Lokalni simulator na http://localhost:8080 s automatskim osvježavanjem |
| `npm test` | Svi testovi (logika + simulacija), isto kao na GitHubu |
| `npm run test:py` | Samo testovi logike |
| `npm run test:sim` | Samo testovi u simulaciji |
| `npm run test:watch` | Ponovno pokreće testove pri svakom spremanju |
| `npm run sim -- --temp 10 --for 3m` | Pokreće projekt u terminalu, ubrzano ([detalji](#simulator-u-terminalu-npm-run-sim)) |
| `npm run typecheck` | Provjerava TypeScript simulatora |
| `npm run build` | Izrađuje stranicu u `dist/` (ono što GitHub Pages poslužuje) |

---

## Korištenje stranice

- **▶ Run / ■ Stop**: pokreće ili zaustavlja Pico. Svaki Run je novo uključenje.
- **Board**: Pico W ili Pico, oba s MicroPythonom 1.22.
- **Speed**: koliko brzo teče simulirano vrijeme: 1× (stvarno vrijeme), 5×, 10×, 20× ili Max.
  Program se pri svakoj brzini ponaša potpuno jednako; mijenja se samo čekanje. Za alarm
  LED-om temperatura mora biti izvan raspona **dulje od 2 minute**: na 10× to je oko
  13 sekundi. Najveća brzina ovisi o računalu (obično 15–25×); ako se neka brzina ne može
  postići, statusna traka pokazuje koliko se stvarno postiže. Brzina se može mijenjati
  dok program radi.
- **Circuit**: ožičenje iz `diagram.json`. Dijelovi reagiraju uživo: LED svijetli, a
  tipkalo se može kliknuti. Statusna traka pokazuje simulirano vrijeme i brzinu
  (100 % znači stvarno vrijeme).
- **Parts** (ploča s desne strane): jedna kartica za svaki dio iz `diagram.json`. Sve ovdje
  radi i prije **Run** (uvjeti s kojima program kreće) i dok program radi.
  - **DS18B20**: klizač temperature (−20 do 40 °C) i polje za bilo koju vrijednost od −55
    do 125 °C; makni kvačicu *connected* da iskopčaš senzor. Pravi senzor mjeri u koracima
    od 1/16 °C, pa oznaka u sklopu pokazuje što će javiti: upišeš 8,04, a on javlja
    **8,06**, što je već izvan 2–8 °C. Ploča na to upozori kad se dogodi.
  - **DS1307 clock**: trenutni datum i vrijeme sata, u europskom zapisu (`DD.MM.GGGG HH:MM:SS`,
    24 sata). Upiši novi i pritisni **Set**, ili
    **Jump to 23:58:00** da dvije minute kasnije vidiš dnevni sažetak u ponoć. Kao pravi
    čip s baterijom, sat broji i između pokretanja, a pamti samo godine 2000–2099.
    Vraćanje sata *unatrag* (npr. dva pritiska na Jump) ne zatvara dan dvaput: program
    ispiše upozorenje `[RTC]` i nastavi dodavati u tekući dan.
  - **microSD**: makni kvačicu *inserted* da izvadiš karticu; vrati je i program pri
    sljedećem mjerenju nađe karticu i nastavi pisati (mjerenja dok je bila izvađena nisu
    na kartici, ali su ispisana). Popis datoteka pokazuje što je program zapisao (veličinu
    i vrijeme zadnje promjene); **view** otvara datoteku, **download** je sprema. Kartica
    čuva datoteke između pokretanja, kao prava; **Erase** je formatira.
    Tipkalo ispisuje samo zadnjih 10 redaka CSV-a. Za cijelu datoteku preko serijskog
    monitora (npr. u Wokwiju, koji nema preuzimanje) pritisni **Ctrl+C** u monitoru i
    upiši `ispisi_csv(None)`.
  - Ako je dio krivo spojen (npr. DO kartice na pinu koji nije SPI RX), ploča kaže što
    nije u redu, dio u sklopu dobije crveni isprekidani okvir, a program ondje ne vidi
    nikakav dio, kao na pravoj eksperimentalnoj pločici.
- **Serial monitor**: sve što program ispiše. Upiši tekst u polje ispod i pritisni Enter
  da ga pošalješ. **Ctrl+C** zaustavlja program i daje MicroPython REPL (`>>>`), gdje
  naredbe možeš isprobati ručno.
- **Ctrl+Enter** u editoru pokreće kod.

---

## Promjena sklopa

Ožičenje je u `project/diagram.json`, u istom formatu koji koristi Wokwi:

```json
{ "type": "wokwi-led", "id": "led1", "top": 130, "left": 160, "attrs": { "color": "red" } }
```
```json
[ "pico:GP16", "r1:1", "green", [] ]
```

- `parts`: svaki dio ima vrstu, id i položaj u pikselima.
- `connections`: `[od, do, boja žice, točke puta]`. Točke puta poput `"h20"` (20 px udesno)
  ili `"v-10"` (10 px gore) oblikuju žicu. Bez njih žica ide prvo vodoravno, pa gore ili
  dolje.
- `"rotate": 90` (ili 180, 270) okreće dio u smjeru kazaljke na satu, kao u Wokwiju.
- Imena pinova na Picu: `GP0`–`GP28`, `GND.1`–`GND.8`, `3V3`, `VSYS`, `VBUS`.

Simulacija slijedi ožičenje, a ne kod: ako nožica LED-a nije spojena na GND, LED ostaje
ugašena, baš kao na pravoj eksperimentalnoj pločici.

**Podržani dijelovi** i kako moraju biti spojeni da rade:

| Dio (`type`) | Pinovi | Pravila spajanja |
|---|---|---|
| `wokwi-led` | `A`, `C` | Svijetli kad anoda dolazi do pina na visokoj razini, a katoda do pina na niskoj (otpornici između su u redu) |
| `wokwi-resistor` | `1`, `2` | Vodi struju LED-a; na GPIO ulazu radi kao pull-up ili pull-down. Nije žica: VCC dijela iza otpornika nije napajan |
| `wokwi-pushbutton` | `1.l`, `1.r`, `2.l`, `2.r` | Pritisnuto spaja stranu 1 sa stranom 2 |
| `wokwi-ds18b20` | `GND`, `DQ`, `VCC` | DQ na bilo kojem GPIO, s pull-up otpornikom (4,7 kΩ) od DQ do 3V3. VCC na 3V3 (ili VSYS/VBUS); VCC na GND (parazitsko napajanje) nije podržano. `attrs.temperature` postavlja početnu temperaturu |
| `wokwi-microsd-card` | `CD`, `DO`, `GND`, `SCK`, `VCC`, `DI`, `CS` | SCK, DI i DO na istom SPI sučelju s ispravnim ulogama: SPI0 SCK GP2/6/18/22, DI (TX) GP3/7/19, DO (RX) GP0/4/16/20; SPI1 SCK GP10/14/26, DI GP11/15/27, DO GP8/12/28. CS na bilo kojem GPIO. VCC na 3V3 (prihvaćaju se i VSYS/VBUS, ali bi oštetili pravu karticu) |
| `wokwi-ds1307` | `GND`, `5V`, `SDA`, `SCL`, `SQW` | SDA i SCL na istom I²C sučelju: I2C0 SDA GP0/4/8/12/16/20/28 sa SCL GP1/5/9/13/17/21; I2C1 SDA GP2/6/10/14/18/22/26 sa SCL GP3/7/11/15/19/27. 5V na VBUS ili VSYS (na 3V3 čip ne odgovara) |

Svakom dijelu treba i GND spojen na pin GND te pin napajanja spojen na pin napajanja.
Jedan GPIO može služiti samo jednom pinu dijela: ako dva pina dijelova završe na istom GPIO,
kasniji dio se ne priključuje. Tipkalo ili LED na GPIO koji koristi neki dio u simulatoru
ne radi ništa; ako je spojen izravno na taj GPIO, dobije upozorenje, a iza otpornika ne.
Prijavljuje se i kraj žice koji navodi dio ili pin koji ne postoji (tipfeler). Sve se to
prikazuje kao upozorenja na vrhu ploče Parts.

> **Pravo sklopovlje:** mnogi DS1307 moduli imaju vlastite I²C pull-up otpornike na 5 V
> modula. Na pravom Picu to dovodi 5 V na GP8/GP9, za što mikrokontroler RP2040 nije
> predviđen. Te pull-up otpornike treba ukloniti (ili uzeti modul bez njih) i SDA/SCL
> povući na 3V3.

Ožičenje našeg projekta (`project/diagram.json`):

| Dio | Pinovi na Picu |
|---|---|
| LED + 220 Ω | GP16 → 220 Ω → LED → GND |
| Tipkalo | GP14 i GND (program koristi interni pull-up) |
| DS18B20 | DQ GP15, 4,7 kΩ od DQ do 3V3, VCC 3V3, GND |
| microSD (SPI0) | SCK GP2, DI GP3, DO GP4, CS GP5, VCC 3V3, GND |
| DS1307 (I2C0) | SDA GP8, SCL GP9, 5V VBUS, GND |

Nekoliko se žica na crtežu križa. S ovim pinovima i zadanim redoslijedom pinova na
dijelovima to se ne može izbjeći: pinovi kartice (DO, GND, SCK, VCC, DI, CS) idu drugim
redom nego GP2–GP5, a I²C pinovi sata su na suprotnoj strani Pica. Žice koje se križaju
nisu spojene; spojeni su samo krajevi žica na istom pinu.

---

## Pokretanje u Wokwiju

Isti program radi i u [Wokwiju](https://wokwi.com) (provjereno 10. 12. 2026. s njegovim
MicroPythonom 1.28 za Pico W: SD kartica, sat, senzor, tipkalo i alarm ponašaju se jednako).
Naš projekt: https://wokwi.com/projects/482770411713910785

Za novi projekt:

1. Otvori novi projekt: https://wokwi.com/projects/new/micropython-pi-pico-w
2. Zamijeni `main.py` datotekom `project/main.py`.
3. Zamijeni `diagram.json` datotekom **`wokwi/diagram.json`** (ne `project/diagram.json`:
   ožičenje je isto, ali Wokwijev crtež Pica je druge veličine).
4. U izborniku kartica (▾ → *New file…*) dodaj tri datoteke i zalijepi njihov sadržaj:
   `hladni_lanac.py`, `sdcard.py`, `ds1307.py`.
5. Pritisni ▶. Tijekom simulacije klikni DS18B20 da promijeniš temperaturu.

---

## Objava

Svaki push na `main` pokreće `.github/workflows/pages.yml`: instalacija, izrada, provjera
tipova, **svi testovi**, zatim objava na GitHub Pages. Ako neki test padne, objavljena
stranica ostaje na prethodnoj verziji, a pokretanje je na GitHubu u kartici *Actions*
označeno crveno.

---

## Rješavanje problema

| Problem | Rješenje |
|---|---|
| `npm run test:py` javlja *No Python interpreter found* | Instaliraj Python 3 ili navedi gdje je: `PYTHON=/putanja/do/python npm run test:py` |
| Port 8080 je zauzet | Obično još radi neki raniji `npm run dev`; zatvori ga ili uzmi drugi port: `PORT=8081 npm run dev` |
| Testovi padaju s *firmware missing* | Jednom pokreni `npm run fetch-firmware` (treba internet); `npm run test:sim`, `sim`, `dev` i `build` to rade sami |
| Stranica nakon pusha pokazuje stari kod | Osvježi bez predmemorije: **Ctrl+F5** (GitHub Pages nekoliko minuta drži staru verziju) |
| U serijskom monitoru nema ispisa | Pogledaj ima li u statusnoj traci greške; pritisni **Ctrl+C** u monitoru da vidiš odgovara li REPL |
| Preuzimanje firmwarea ne uspijeva | Provjeri internetsku vezu; nakon prvog preuzimanja firmware ostaje u `public/firmware/` |

---

## Kako radi

- **Procesor i mikrokontroler**: [rp2040js](https://github.com/wokwi/rp2040js) emulira
  mikrokontroler RP2040 (onaj na Picu) instrukciju po instrukciju, s njegovim GPIO-om,
  brojačima vremena, SPI-jem, I²C-om i USB-om.
- **Firmware**: službeni MicroPython `.uf2` s micropython.org izvodi se neizmijenjen.
  Objavljena stranica dobiva iste bajtove kao običnu sliku flash memorije (`.bin`): UF2
  datoteka je dvostruko veća od firmwarea koji nosi.
- **Tvoje datoteke**: `project/` se pakira u LittleFS sliku
  ([littlefs-wasm](https://github.com/wokwi/littlefs-wasm)) na mjesto gdje MicroPython
  očekuje svoj datotečni sustav, pa se `main.py` pokreće pri uključenju, kao u Wokwiju.
- **Dijelovi**: crtaju se Wokwijevom grafikom otvorenog koda
  ([@wokwi/elements](https://github.com/wokwi/wokwi-elements)), a simuliraju ih naši
  modeli u `src/devices/`, koji stvarnim protokolima (1-Wire, SPI, I²C) razgovaraju s
  istim MicroPython driverima koje koristi i pravi Pico.
- **Vrijeme**: simulirano vrijeme u pregledniku drži korak sa stvarnim. Kad program spava,
  sat skače ravno na sljedeći događaj brojača vremena, pa Pico koji miruje ne troši gotovo
  ništa. Testovi preskaču usklađivanje sa stvarnim vremenom i rade najbrže što mogu.
- **Serijska veza**: MicroPythonova USB serijska veza. Emulirani USB domaćin u rp2040js-u
  prije je na svaki zahtjev za primanje odmah odgovarao praznim paketom, što je davalo oko
  35 000 prekida u sekundi i držalo pločicu na oko 20 % brzine. To smo popravili kod
  autora ([wokwi/rp2040js#163](https://github.com/wokwi/rp2040js/pull/163), u rp2040js
  1.4.3): domaćin sada čeka dok ne bude ulaza, kao pravo računalo.

---

## Raspored projekta

| Putanja | Što je |
|---|---|
| `project/` | MicroPython program i ožičenje (`diagram.json`) |
| `wokwi/diagram.json` | Isti sklop raspoređen za Wokwi ([Pokretanje u Wokwiju](#pokretanje-u-wokwiju)) |
| `docs/zahtjevi.md` | Zahtjevi: Lukin plan s označenim našim dodacima i promjenama |
| `predaja/` | Ono što se predaje: izvještaj, prezentacija, shema, kod, rezultati testova |
| `src/board.ts` | Simulirani Pico: firmware, vrijeme, USB serijska veza, ubrzani rad za testove |
| `src/devices/` | Modeli dijelova: DS18B20, microSD kartica (+ FAT16), sat DS1307 |
| `src/system.ts` | Električna strana sklopa (bez crtanja): spojevi, LED-ice, tipkala, pull-up otpornici, koji model dijela je na kojim pinovima, provjere ožičenja. Koriste ga stranica i testovi |
| `src/circuit.ts` | Crta sklop i klikove miša prosljeđuje u `system.ts` |
| `src/controls.ts` | Ploča Parts: upravljanje senzorom, satom i SD karticom, preglednik datoteka |
| `src/main.ts` | Stranica: editor, Run/Stop, serijski monitor, automatsko osvježavanje |
| `src/fs.ts` | Pakira `project/` u flash memoriju Pica |
| `test/` | Testovi u simulaciji (`*.test.ts`), testovi logike u Pythonu (`python/`), provjera u pregledniku |
| `scripts/` | Izrada, razvojni poslužitelj, pokretanje testova |
| `public/` | Statična stranica (HTML, CSS); firmware se preuzima u `public/firmware/` |

---

## Poznata ograničenja

- **Radio na Picu W**: Wi-Fi se ne emulira, a `Pin("LED")` (ugrađena LED, spojena preko
  radijskog čipa) ne radi. Treba koristiti vanjsku LED, kao u ovom projektu.
- **Interna flash memorija je tijekom rada samo za čitanje**: program ne može spremati
  datoteke u vlastiti datotečni sustav Pica. Treba koristiti SD karticu, kako zadatak i traži.
- **Wokwijevi dijagrami**: format je isti, ali crtež Pica je druge veličine, pa koordinate
  žica iz Wokwijevog `diagram.json` treba prilagoditi. Dijelovi kojih nema u tablici pod
  [Promjena sklopa](#promjena-sklopa) ne crtaju se.
- **Električni model**: samo razine uključeno/isključeno. Nema napona ni struja: LED bez
  otpornika svejedno svijetli, a kratki spoj (dva izlaza jedan protiv drugoga) se ne prijavljuje.

---

## Licence uključenih dijelova

rp2040js: MIT · RP2040 boot ROM: BSD-3-Clause (Raspberry Pi) · MicroPython: MIT ·
littlefs: BSD-3-Clause · littlefs-wasm: ISC · @wokwi/elements: MIT ·
sdcard.py (micropython-lib, s jednim promijenjenim retkom da radi i s Wokwijevom SD
karticom, koja ne odgovara na naredbu za postavljanje veličine bloka): MIT.
