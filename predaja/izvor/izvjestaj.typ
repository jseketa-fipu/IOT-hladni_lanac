#set document(
  title: "Internet stvari: Drugi programski zadatak – Nadzor hladnog lanca",
  author: ("Luka Batarelo", "Marko Pribisalić", "Josip Šeketa"),
)
#set page(paper: "a4", margin: (x: 2.2cm, y: 2cm), numbering: "1")
#set text(lang: "hr", size: 10.5pt)
#set par(justify: true)
#show heading: set block(above: 1.2em, below: 0.7em)
#show heading.where(level: 1): set text(size: 13pt)
#show figure.caption: set text(size: 9pt)
#show raw.where(block: true): set text(size: 8pt)
#show raw.where(block: true): set par(justify: false)
#show raw.where(block: true): block.with(fill: luma(244), inset: 7pt, radius: 3pt, width: 100%)
#show link: set text(fill: rgb("#1a5fb4"))
#set table(stroke: 0.5pt + luma(170), inset: 4.5pt)
#show figure.where(kind: table): set block(breakable: true)
#show table: set text(size: 9.5pt)
#show table.cell.where(y: 0): set text(weight: "bold")

#align(center)[
  #text(size: 10pt)[Fakultet informatike u Puli · Internet stvari · Drugi programski zadatak] \
  #v(0.3em)
  #text(size: 19pt, weight: "bold")[Nadzor hladnog lanca] \
  #v(0.1em)
  #text(size: 11pt, style: "italic")[Tema 10: DS18B20, microSD i LED na Raspberry Pi Pico W (MicroPython)] \
  #v(0.4em)
  Grupa 10: Luka Batarelo, Marko Pribisalić, Josip Šeketa
]
#v(0.6em)

= 1. Uvod

Lijekovi i cjepiva čuvaju se na 2–8 °C. Ako temperatura dulje vrijeme izađe iz tog raspona, roba može postati neupotrebljiva, pa se u hladnom lancu bilježi svako prekoračenje i koliko je trajalo. Naš sustav nadzire temperaturu u hladnjači:

- svakih 10 s mjeri temperaturu senzorom DS18B20,
- svako mjerenje zapisuje u CSV datoteku na microSD kartici, s datumom i vremenom sa sata DS1307,
- pali LED i ispisuje poruku ako je temperatura izvan 2–8 °C dulje od 2 minute,
- na pritisak tipkala ispisuje trenutni sažetak i zadnje retke CSV-a te potvrđuje alarm,
- u ponoć ispisuje i zapisuje dnevni sažetak: minimum, maksimum, prosjek i ukupno vrijeme izvan raspona (dodatni zahtjev).

Program je pisan u MicroPythonu za Raspberry Pi Pico W i radi u simulatoru Wokwi. Poveznice na projekt i kod nalaze se na kraju izvještaja.

= 2. Sklop

#figure(
  image("../shema-spajanja.png", width: 82%),
  caption: [Shema spajanja u Wokwiju],
)

#figure(
  table(
    columns: (auto, auto, auto, 1fr),
    align: (left, left, left, left),
    [Dio], [Pin dijela], [Pin na Picu], [Napomena],
    [microSD], [SCK / DI / DO / CS], [GP2 / GP3 / GP4 / GP5], [SPI0; VCC na 3V3, GND na GND],
    [DS18B20], [DQ], [GP15], [otpornik 4,7 kΩ između DQ i 3V3; VCC na 3V3],
    [DS1307], [SDA / SCL], [GP8 / GP9], [I²C0; 5V na VBUS, jer čip treba 4,5–5,5 V],
    [LED], [anoda], [GP16], [preko otpornika 220 Ω, katoda na GND],
    [Tipkalo], [2.r / 1.l], [GP14 / GND], [u kodu `Pin.PULL_UP`; spojeno dijagonalno],
  ),
  caption: [Tablica spojeva],
)

Otpornik od 4,7 kΩ drži 1-Wire liniju senzora na visokoj razini; bez njega se senzor ne pronalazi. Tipkalo je spojeno dijagonalno jer su nožice na istoj strani (1.l–1.r i 2.l–2.r) iznutra uvijek spojene, pa tek pritisak spaja GP14 s GND.

= 3. Rad sustava

Kod je podijeljen u dvije datoteke. U `main.py` je sklopovlje i raspored, a sva logika odluke (raspon, alarm, sažetak, tipkalo) je u `hladni_lanac.py`, koji ne ovisi o sklopovlju. Zato se ista logika izvodi na Picu i u običnom Pythonu na računalu, gdje se testira bez simulatora.

*Mjerenje.* Glavna petlja ne koristi `sleep(10)`, nego uspoređuje vrijeme funkcijom `ticks_diff`. Svakih 10 s pokreće pretvorbu senzora, a rezultat čita 750 ms kasnije, koliko senzoru treba. Petlja se u međuvremenu vrti dalje, pa tipkalo reagira i tijekom mjerenja. Očitanje od točno 85 °C (vrijednost senzora nakon uključenja) i vrijednosti izvan −55 do 125 °C odbacuju se, da jedno lažno očitanje ne pokrene alarm.

*Zapis.* Svako mjerenje je jedan redak u `/sd/hladnjaca.csv`: datum i vrijeme, temperatura na dvije decimale i stanje. Zaglavlje se piše samo u novu datoteku. Neuspjelo očitanje zapisuje se kao `greska`, da rupa u podacima bude vidljiva. Ako kartice nema ili zapis ne uspije, nadzor i alarm rade dalje, a kartica se ponovno traži pri svakom mjerenju.

*Alarm.* Logika ima tri stanja. `U_RASPONU` znači 2,0–8,0 °C, s uključenim granicama. Prvo mjerenje izvan raspona pokreće `ODBROJAVANJE`. Ako temperatura ostane izvan raspona neprekidno dulje od 120 s, stanje postaje `ALARM`: pali se LED i ispisuje se jedna poruka. Povratak u raspon gasi alarm i ispisuje koliko je prekoračenje ukupno trajalo. Neuspjelo očitanje ne mijenja stanje, jer izostalo mjerenje nije dokaz da je temperatura u redu.

*Tipkalo.* Pritisak (prijelaz s 1 na 0, uz debounce od 200 ms) ispisuje sažetak tekućeg dana i zadnjih 10 redaka CSV-a. Tijekom alarma pritisak ujedno potvrđuje alarm: LED se gasi do sljedećeg prekoračenja, a stanje u zapisu ostaje `ALARM`.

*Dnevni sažetak.* Kad se datum na satu promijeni, program ispisuje sažetak završenog dana i dodaje ga u `/sd/sazetak.csv`. Sažetak sadrži broj mjerenja, minimum, maksimum, prosjek, ukupno vrijeme izvan raspona, broj alarma i broj neuspjelih očitanja.

= 4. Rezultati testiranja

Sustav smo testirali po scenarijima iz tablice i automatskim testovima. Scenariji uz koje je navedena slika izvedeni su ručno u Wokwiju, a ostali istim programom u simulatoru pico-sim (opisan niže). Svi su prošli.

#figure(
  table(
    columns: (auto, 1fr, 1fr),
    align: (left, left, left),
    [Scenarij], [Očekivano], [Rezultat],
    [5 °C, normalan rad], [redak svakih 10 s, LED ugašena], [prošlo (slika 2)],
    [10 °C jednu minutu, pa 5 °C], [odbrojavanje, bez alarma], [prošlo: 5 redaka `ODBROJAVANJE`, bez alarma],
    [10 °C dulje od 2 min], [alarm i LED], [prošlo: alarm 2 min 10 s nakon prvog mjerenja izvan raspona (slika 3)],
    [0 °C dulje od 2 min], [alarm i LED], [prošlo],
    [Pritisak tijekom alarma], [LED se gasi, ispis sažetka], [prošlo (slika 4)],
    [Povratak na 5 °C], [poruka s trajanjem, LED ugašena], [prošlo: „ukupno izvan raspona 2 min 50 s”],
    [Granice 2,0 i 8,0 °C], [u rasponu], [prošlo],
    [Tipkalo u normalnom radu], [jedan ispis po pritisku], [prošlo (slika 5)],
    [Sat na 23:58, ponoć], [dnevni sažetak jednak ručnom izračunu], [prošlo, vidi ispis dolje],
    [Bez SD kartice], [poruka, mjerenje i alarm rade], [prošlo],
  ),
  caption: [Scenariji iz plana testiranja],
)

#grid(
  columns: (1fr, 1fr),
  gutter: 10pt,
  figure(image("slike/1-normalan-rad.jpg"), caption: [Normalan rad na 4,5 °C]),
  figure(image("slike/2-alarm.jpg"), caption: [Alarm nakon 2 min 10 s na 10 °C, LED svijetli]),
)

#grid(
  columns: (1fr, 1fr),
  gutter: 10pt,
  figure(image("slike/3-potvrda-alarma.jpg"), caption: [Potvrda alarma tipkalom: LED ugašena, ispis CSV-a]),
  figure(image("slike/5-sazetak-na-tipkalo.png"), caption: [Kraj alarma i sažetak na tipkalo]),
)

Dnevni sažetak provjerili smo tako da je sat postavljen na 23:58, a temperatura je 50 s bila na 10 °C. Do ponoći je bilo 12 mjerenja: 7 na 5 °C i 5 na 10 °C. Ručni izračun daje prosjek (7 · 5 + 5 · 10) / 12 = 7,08 °C i 5 · 10 s = 50 s izvan raspona, što se poklapa s ispisom:

```
[MJERENJE] 07.12.2026 23:59:51 | 5.00 C | U_RASPONU
[DNEVNI SAZETAK] 07.12.2026: mjerenja 12, min 5.00 C, max 10.00 C, prosjek 7.08 C,
                 izvan raspona 0 min 50 s, alarma 0, neuspjelih 0
[MJERENJE] 08.12.2026 00:00:01 | 5.00 C | U_RASPONU
```

*Automatski testovi.* Uz scenarije iz tablice napisali smo 123 automatska testa. Pokreću se naredbom `npm test` i pri svakoj promjeni koda na GitHubu. Zadnje pokretanje (10. 12. 2026.): *svih 123 testa prolazi*. Potpuni ispis, s imenom i rezultatom svakog testa, nalazi se u priloženoj datoteci `rezultati-testova.txt`.

#figure(
  table(
    columns: (auto, 1fr, auto),
    align: (left, left, center),
    [Skupina], [Što provjerava], [Prošlo],
    table.cell(colspan: 3, fill: luma(235))[*Logika: `hladni_lanac.py` u običnom Pythonu, bez simulatora*],
    [Alarm], [prijelazi stanja, alarm na 130 s, poništavanje, prijelaz iznad/ispod raspona, neuspjelo očitanje, preljev brojača vremena], [13 / 13],
    [Dnevni sažetak], [minimum, maksimum, prosjek, vrijeme izvan raspona, broj alarma, dan bez mjerenja], [9 / 9],
    [Oblik ispisa], [retci CSV-a i serijskog monitora, trajanja, datumi], [6 / 6],
    [Promjena dana], [novi dan, sat vraćen unatrag, gubitak i povratak sata], [6 / 6],
    [Tipkalo], [jedan pritisak po pritisku, debounce pri pritisku i otpuštanju], [5 / 5],
    [Očitanje, raspon, potvrda], [odbacivanje 85 °C i nemogućih vrijednosti, granice 2,0 i 8,0 °C, potvrda alarma], [6 / 6],
    table.cell(colspan: 3, fill: luma(235))[*Simulacija: cijeli `main.py` na MicroPythonu u emulatoru mikrokontrolera RP2040*],
    [Scenariji programa], [20 scenarija rada, popis u tablici 4], [20 / 20],
    [Cijeli sklop], [program sa svim dijelovima, bez dijelova i s postojećim CSV-om; pokretanje na Pico i Pico W], [11 / 11],
    [Modeli dijelova], [DS18B20 (3), DS1307 (11), microSD i FAT (6): ponašaju li se kao pravi čipovi], [20 / 20],
    [Ožičenje], [ispravnost sheme, prepoznavanje krivo spojenih dijelova, pull-up otpornici], [23 / 23],
    [Pokretanje iz terminala], [alat `npm run sim` i njegove provjere], [4 / 4],
    table.cell(colspan: 2)[*Ukupno*], [*123 / 123*],
  ),
  caption: [Automatski testovi po skupinama i rezultat zadnjeg pokretanja],
)

#figure(
  table(
    columns: (auto, 1fr, auto),
    align: (left, left, center),
    [Područje], [Scenarij i očekivano ponašanje], [Rezultat],
    table.cell(rowspan: 5)[Mjerenje i zapis], [5 °C: prvo mjerenje odmah, zatim svakih 10 s, retci u CSV-u, LED ugašena], [prošao],
    [vrijednost 85 °C nakon uključenja senzora nikad se ne zapisuje], [prošao],
    [10 °C 60 s pa 5 °C: odbrojavanje, bez alarma, LED se ne pali], [prošao],
    [granice: 2,0 i 8,0 °C u rasponu, 1,9375 i 8,0625 °C izvan], [prošao],
    [bez sata: oznake vremena `+HH:MM:SS`, zapis radi], [prošao],
    table.cell(rowspan: 4)[Alarm], [10 °C 200 s: jedan alarm na +130 s, LED svijetli; 5 °C: kraj alarma, LED ugašena], [prošao],
    [0 °C 3 min: alarm, pa poruka „izvan raspona 3 min 0 s”], [prošao],
    [pretoplo pa prehladno bez povratka u raspon: jedno prekoračenje, alarm], [prošao],
    [pretoplo već pri uključenju: sažetak i poruka o kraju alarma daju isto trajanje], [prošao],
    table.cell(rowspan: 3)[Tipkalo], [jedan ispis po pritisku, i uz titranje kontakata i dok se tipka drži], [prošao],
    [potvrda alarma: LED se gasi, alarm ostaje zapisan, novo prekoračenje opet alarmira], [prošao],
    [cijeli CSV preko REPL-a: `ispisi_csv(None)` ispiše svaki redak s kartice], [prošao],
    [Dnevni sažetak], [preko ponoći: točan sažetak dana ispisan i zapisan u `sazetak.csv`, novi dan kreće od nule], [prošao],
    table.cell(rowspan: 7)[Kvarovi], [senzor iskopčan tijekom rada: retci `greska`, jedna poruka, bez alarma; nakon vraćanja mjeri dalje], [prošao],
    [pad napajanja senzora tijekom pretvorbe: 85 °C se odbacuje], [prošao],
    [bez SD kartice: jasna poruka, nadzor i alarm rade], [prošao],
    [kartica izvađena pa vraćena: jedna poruka o grešci, zapis se nastavlja], [prošao],
    [senzor priključen tek nakon uključenja: prvo očitanje je ispravno], [prošao],
    [sat vraćen unatrag preko ponoći: jedan redak sažetka po datumu, uz upozorenje], [prošao],
    [kartica umetnuta tek nakon uključenja: zapis kreće od sljedećeg mjerenja], [prošao],
  ),
  caption: [Scenariji programa u automatskim testovima (20) i rezultati],
)

Za te testove izradili smo vlastiti simulator u pregledniku (pico-sim), s modelima senzora, kartice i sata. Pri izradi smo pronašli i popravili grešku u emulatoru rp2040js, koji koristi i Wokwi; popravak su autori prihvatili (wokwi/rp2040js, PR \#163).

= 5. Ograničenja

- *Kašnjenje alarma.* Temperatura se provjerava svakih 10 s, a „dulje od 2 min” znači strogo više od 120 s. Alarm se zato pali 130 s nakon prvog mjerenja izvan raspona, odnosno 130–140 s nakon stvarne promjene temperature. Prekoračenje do 2 min 10 s prolazi bez alarma, a do 2 min 20 s može proći, ovisno o trenutku mjerenja.
- *Razlučivost senzora.* DS18B20 mjeri u koracima od 1/16 °C, pa 8,04 °C očita kao 8,06 °C, što je već izvan raspona.
- *SD kartica.* Mjerenja nastala dok kartice nema nisu zapisana na karticu, samo ispisana. Kartica u Wokwiju prazni se pri svakom pokretanju simulacije. Wokwijeva kartica ne odgovara na naredbu CMD16, pa smo u `sdcard.py` promijenili jedan redak: za SDHC kartice, koje uvijek imaju blokove od 512 bajtova, odgovor se ne zahtijeva.
- *Sat.* U Wokwiju DS1307 pokazuje stvarno vrijeme i ne može se postaviti na 23:58, pa je test ponoći izveden u simulatoru pico-sim.

= 6. Zaključak

Sustav ispunjava sve obavezne zahtjeve teme i dodatni zahtjev dnevnog sažetka. Odvajanje logike od sklopovlja pokazalo se korisnim: alarm i sažetak mogli su se testirati prije nego što su senzor i kartica radili, a automatski testovi otkrili su više grešaka u rubnim slučajevima nego ručno isprobavanje.

*Poveznice*

- Wokwi projekt: #link("https://wokwi.com/projects/482770411713910785")
- Izvorni kod i testovi: #link("https://github.com/jseketa-fipu/IOT-hladni_lanac")
- Simulator pico-sim: #link("https://jseketa-fipu.github.io/IOT-hladni_lanac/")
