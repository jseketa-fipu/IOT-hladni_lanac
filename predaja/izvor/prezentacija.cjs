// Izrađuje ../prezentacija.pptx.  Pokretanje: node predaja/izvor/prezentacija.cjs
const path = require('path');
const pptxgen = require('pptxgenjs');

const OUT = path.join(__dirname, '..', 'prezentacija.pptx');
const IMG = (name) => path.join(__dirname, 'slike', name);
const SHEMA = path.join(__dirname, '..', 'shema-spajanja.png');

const THEME = {
  name: 'Hladni lanac',
  headFontFace: 'Cambria',
  bodyFontFace: 'Calibri',
  colors: {
    // tamna, svijetla, pa naglasci: plava, crvena (alarm), zelena (u rasponu), žuta (odbrojavanje)
    dk1: '0B2B36', lt1: 'FFFFFF', dk2: '0E4A5C', lt2: 'E6F2F6',
    accent1: '1C7293', accent2: 'E4572E', accent3: '2E9E6B', accent4: 'F2B134',
    accent5: '6C8794', accent6: '9AD1E3', hlink: '1C7293', folHlink: '6C8794',
  },
};

const pres = new pptxgen();
pres.layout = 'LAYOUT_16x9'; // 10 x 5.625 in
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
pres.title = 'Nadzor hladnog lanca';
pres.author = 'Luka Batarelo, Marko Pribisalić, Josip Šeketa';
// Boje po ulogama (iste kao u temi), zapisane izravno pa prezentaciji ne treba dodatna obrada.
const K = THEME.colors;
const C = { text1: K.dk1, text2: K.dk2, background1: K.lt1, background2: K.lt2, accent1: K.accent1, accent2: K.accent2, accent3: K.accent3, accent4: K.accent4, accent5: K.accent5, accent6: K.accent6 };

pres.defineSlideMaster({
  title: 'Naslovni',
  background: { color: THEME.colors.dk1 },
  objects: [
    { placeholder: { options: { name: 'title', type: 'title', x: 0.7, y: 0.9, w: 8.6, h: 1.2, fontSize: 44, bold: true, color: C.background1, align: 'left', valign: 'bottom', margin: 0 }, text: '' } },
    { placeholder: { options: { name: 'body', type: 'body', x: 0.7, y: 2.3, w: 8.6, h: 2.7, fontSize: 16, color: C.accent6, align: 'left', valign: 'top', margin: 0 }, text: '' } },
  ],
});
pres.defineSlideMaster({
  title: 'Sadrzaj',
  background: { color: THEME.colors.lt1 },
  objects: [
    { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.3, w: 9.0, h: 0.8, fontSize: 32, bold: true, color: C.text1, align: 'left', valign: 'middle', margin: 0 }, text: '' } },
    { text: { text: 'Nadzor hladnog lanca · Grupa 10', options: { x: 0.5, y: 5.2, w: 6, h: 0.3, fontSize: 10, color: C.accent5, margin: 0 } } },
  ],
  slideNumber: { x: 9.0, y: 5.2, w: 0.5, h: 0.3, fontSize: 10, color: THEME.colors.accent5, align: 'right' },
});

const text = (slide, t, o) => slide.addText(t, { isTextBox: true, margin: 0, fontSize: 14, color: C.text1, valign: 'top', ...o });
const card = (slide, x, y, w, h, fill = C.background2) =>
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.08, fill: { color: fill }, line: { color: fill, width: 0 } });
const bullets = (items) => items.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < items.length - 1, paraSpaceAfter: 6 } }));

// 1 ─ naslov
pres.addSection({ title: 'Uvod' });
let s = pres.addSlide({ masterName: 'Naslovni', sectionTitle: 'Uvod' });
s.addText('Nadzor hladnog lanca', { placeholder: 'title' });
s.addText(
  [
    { text: 'Internet stvari · Drugi programski zadatak · Tema 10', options: { breakLine: true } },
    { text: 'Raspberry Pi Pico W, MicroPython, simulator Wokwi', options: { breakLine: true } },
    { text: ' ', options: { breakLine: true } },
    { text: 'Grupa 10: Luka Batarelo, Marko Pribisalić, Josip Šeketa', options: { color: C.background1 } },
  ],
  { placeholder: 'body' },
);
s.addNotes('Predstaviti temu i grupu. Sustav nadzire temperaturu u hladnjači i bilježi sva prekoračenja.');

// 2 ─ problem
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Uvod' });
s.addText('Problem: roba mora ostati na 2–8 °C', { placeholder: 'title' });
text(s, bullets([
  'Lijekovi i cjepiva čuvaju se na 2–8 °C',
  'Kratko odstupanje (otvorena vrata) nije problem, dugo jest',
  'Treba zapis svakog mjerenja i trajanja prekoračenja',
  'Osoblje mora odmah vidjeti da nešto nije u redu',
]), { x: 0.5, y: 1.4, w: 4.6, h: 3.2, fontSize: 16 });
[['2–8 °C', 'dopušteni raspon', C.accent1], ['10 s', 'razmak između mjerenja', C.accent3], ['> 2 min', 'izvan raspona pali alarm', C.accent2]].forEach(([big, small, color], i) => {
  const y = 1.35 + i * 1.22;
  card(s, 5.6, y, 3.9, 1.05);
  text(s, big, { x: 5.85, y: y + 0.12, w: 1.9, h: 0.8, fontSize: 30, bold: true, color, valign: 'middle', fontFace: THEME.headFontFace });
  text(s, small, { x: 7.75, y: y + 0.12, w: 1.6, h: 0.8, fontSize: 14, valign: 'middle' });
});
s.addNotes('Zadatak: očitavanje DS18B20 svakih 10 s, zapis u CSV na microSD, alarm LED-om i porukom ako je temperatura izvan 2–8 °C dulje od 2 min. Dodatno: dnevni sažetak.');

// 3 ─ komponente
pres.addSection({ title: 'Sklop' });
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Sklop' });
s.addText('Komponente', { placeholder: 'title' });
[
  ['Pico W', 'Izvodi MicroPython', 'mikrokontroler RP2040'],
  ['DS18B20', 'Temperatura, 1-Wire', 'GP15, otpornik 4,7 kΩ'],
  ['microSD', 'Zapis CSV-a, SPI0', 'GP2, GP3, GP4, GP5'],
  ['DS1307', 'Datum i vrijeme, I²C0', 'GP8, GP9, napajanje 5 V'],
  ['LED', 'Pokazatelj alarma', 'GP16, otpornik 220 Ω'],
  ['Tipkalo', 'Korisnički ulaz', 'GP14 na GND, PULL_UP'],
].forEach(([name, what, pins], i) => {
  const x = 0.5 + (i % 3) * 3.07, y = 1.35 + Math.floor(i / 3) * 1.85;
  card(s, x, y, 2.87, 1.65);
  text(s, name, { x: x + 0.2, y: y + 0.15, w: 2.5, h: 0.45, fontSize: 20, bold: true, color: C.accent1, fontFace: THEME.headFontFace });
  text(s, what, { x: x + 0.2, y: y + 0.65, w: 2.5, h: 0.4, fontSize: 14 });
  text(s, pins, { x: x + 0.2, y: y + 1.1, w: 2.5, h: 0.4, fontSize: 12, color: C.accent5 });
});
s.addNotes('Tipkalo je obavezni korisnički ulaz iz općih uputa. DS1307 daje datum i vrijeme za CSV i dnevni sažetak.');

// 4 ─ shema
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Sklop' });
s.addText('Shema spajanja', { placeholder: 'title' });
s.addImage({ path: SHEMA, x: 0.5, y: 1.3, w: 6.4, h: 3.19, altText: 'Shema spajanja u Wokwiju' });
text(s, bullets([
  'Otpornik 4,7 kΩ drži 1-Wire liniju na 3,3 V',
  'DS1307 se napaja s VBUS (5 V)',
  'Tipkalo je spojeno dijagonalno: tek pritisak spaja GP14 s GND',
  'LED ide preko 220 Ω na GND',
]), { x: 7.15, y: 1.3, w: 2.35, h: 3.4, fontSize: 14 });
s.addNotes('Snimka iz Wokwija. Proći redom: kartica lijevo, sat gore desno, senzor s pull-up otpornikom, LED i tipkalo.');

// 5 ─ tok programa
pres.addSection({ title: 'Program' });
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Program' });
s.addText('Tok programa: svakih 10 s', { placeholder: 'title' });
['Očitanje senzora', 'Provjera kraja dana', 'Stanje alarma', 'LED', 'Redak u CSV', 'Sažetak i ispis'].forEach((step, i) => {
  const x = 0.5 + i * 1.52;
  card(s, x, 1.45, 1.38, 1.25, i === 2 ? C.accent2 : C.accent1);
  text(s, String(i + 1), { x, y: 1.52, w: 1.38, h: 0.45, fontSize: 20, bold: true, color: C.background1, align: 'center', fontFace: THEME.headFontFace });
  text(s, step, { x: x + 0.08, y: 1.98, w: 1.22, h: 0.65, fontSize: 12, color: C.background1, align: 'center' });
});
text(s, bullets([
  'Bez sleep(10): petlja uspoređuje vrijeme (ticks_diff), pa tipkalo reagira odmah',
  'Pretvorba senzora traje 750 ms; rezultat se čita kasnije, bez čekanja',
  'Stanje alarma računa se na jednom mjestu, pa LED, CSV i ispis uvijek govore isto',
  'Logika je u hladni_lanac.py, odvojena od sklopovlja, i testira se na računalu',
]), { x: 0.5, y: 3.0, w: 9.0, h: 2.0, fontSize: 14 });
s.addNotes('Redoslijed je bitan: CSV bilježi stanje nakon provjere alarma. Mjerenje u 00:00:05 pripada novom danu, pa se dan zatvara prije alarma.');

// 6 ─ logika alarma
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Program' });
s.addText('Logika alarma: tri stanja', { placeholder: 'title' });
[
  ['U_RASPONU', '2,0–8,0 °C, granice uključene', C.accent3],
  ['ODBROJAVANJE', 'izvan raspona, još ne 2 min', C.accent4],
  ['ALARM', 'neprekidno izvan dulje od 120 s', C.accent2],
].forEach(([name, desc, color], i) => {
  const x = 0.5 + i * 3.2;
  const ink = i === 1 ? C.text1 : C.background1; // tamna slova na žutoj kartici
  card(s, x, 1.45, 2.6, 1.35, color);
  text(s, name, { x, y: 1.6, w: 2.6, h: 0.5, fontSize: 18, bold: true, color: ink, align: 'center', fontFace: THEME.headFontFace });
  text(s, desc, { x: x + 0.15, y: 2.12, w: 2.3, h: 0.55, fontSize: 12, color: ink, align: 'center' });
  if (i < 2) s.addShape(pres.shapes.RIGHT_ARROW, { x: x + 2.7, y: 1.95, w: 0.4, h: 0.35, fill: { color: C.accent5 }, line: { color: C.accent5, width: 0 } });
});
text(s, bullets([
  'Povratak u raspon gasi alarm i ispisuje koliko je prekoračenje trajalo',
  'Neuspjelo očitanje ne mijenja stanje: izostalo mjerenje nije dokaz da je sve u redu',
  'Alarm se pali 130 s nakon prvog mjerenja izvan raspona (uzorkovanje svakih 10 s)',
  'Jedna poruka po alarmu, da se serijski monitor ne zatrpa',
]), { x: 0.5, y: 3.1, w: 9.0, h: 1.9, fontSize: 14 });
s.addNotes('„Dulje od 2 min” je strogo više od 120 s. Mjerenje na točno 120 s još nije alarm, pa se alarm pali na 14. mjerenju izvan raspona.');

// 7 ─ tipkalo i sažetak
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Program' });
s.addText('Tipkalo i dnevni sažetak', { placeholder: 'title' });
text(s, [{ text: 'Tipkalo', options: { bold: true, fontSize: 18, color: C.accent1, breakLine: true } }, ...bullets([
  'Ispis sažetka i zadnjih 10 redaka CSV-a',
  'Tijekom alarma potvrđuje alarm: LED se gasi do novog prekoračenja',
  'Debounce 200 ms: jedan pritisak, jedan ispis',
])], { x: 0.5, y: 1.35, w: 4.3, h: 2.0 });
text(s, [{ text: 'Dnevni sažetak', options: { bold: true, fontSize: 18, color: C.accent1, breakLine: true } }, ...bullets([
  'Minimum, maksimum, prosjek',
  'Ukupno vrijeme izvan raspona, broj alarma',
  'Ispis u ponoć i redak u sazetak.csv',
])], { x: 5.2, y: 1.35, w: 4.3, h: 2.0 });
card(s, 0.5, 3.55, 9.0, 1.35, C.text1);
text(s, '[DNEVNI SAZETAK] 07.12.2026: mjerenja 12, min 5.00 C, max 10.00 C,\nprosjek 7.08 C, izvan raspona 0 min 50 s, alarma 0, neuspjelih 0', {
  x: 0.75, y: 3.7, w: 8.5, h: 1.05, fontSize: 14, fontFace: 'Courier New', color: C.background1, valign: 'middle',
});
s.addNotes('Ispis je iz testa: sat na 23:58, 50 s na 10 °C. Ručni izračun: (7·5 + 5·10)/12 = 7,08 °C, što se poklapa.');

// 8 ─ rezultati
pres.addSection({ title: 'Rezultati' });
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Rezultati' });
s.addText('Rezultati testiranja', { placeholder: 'title' });
s.addImage({ path: IMG('1-normalan-rad.jpg'), x: 0.5, y: 1.3, w: 3.0, h: 2.54, altText: 'Normalan rad na 4,5 °C u Wokwiju' });
s.addImage({ path: IMG('2-alarm.jpg'), x: 3.7, y: 1.3, w: 3.0, h: 2.54, altText: 'Alarm nakon 2 min 10 s, LED svijetli' });
text(s, 'Normalan rad: redak svakih 10 s', { x: 0.5, y: 3.9, w: 3.0, h: 0.3, fontSize: 11, color: C.accent5 });
text(s, 'Alarm nakon 2 min 10 s, LED svijetli', { x: 3.7, y: 3.9, w: 3.0, h: 0.3, fontSize: 11, color: C.accent5 });
[['10', 'scenarija iz plana, svi prošli', C.accent1], ['45', 'testova logike', C.accent3], ['78', 'testova u emulatoru', C.accent2]].forEach(([big, small, color], i) => {
  const y = 1.3 + i * 0.9;
  card(s, 6.95, y, 2.55, 0.78);
  text(s, big, { x: 7.1, y, w: 0.85, h: 0.78, fontSize: 28, bold: true, color, valign: 'middle', fontFace: THEME.headFontFace });
  text(s, small, { x: 7.95, y, w: 1.5, h: 0.78, fontSize: 12, valign: 'middle' });
});
text(s, 'Rubni slučajevi u automatskim testovima: kartica izvađena pa vraćena, senzor priključen kasnije, sat vraćen unatrag, rad bez sata.', { x: 0.5, y: 4.35, w: 9.0, h: 0.7, fontSize: 14 });
s.addNotes('Deset scenarija iz plana testiranja (u Wokwiju i u pico-simu): normalan rad, kratko i dugo prekoračenje, ispod raspona, potvrda alarma, povratak, granice, tipkalo, ponoć, rad bez kartice. Sljedeći slajd: 20 scenarija koji se izvode automatski.');

// 9 ─ scenariji u automatskim testovima
s = pres.addSlide({ masterName: 'Sadrzaj', sectionTitle: 'Rezultati' });
s.addText('Automatski scenariji: 20 od 20 prošlo', { placeholder: 'title' });
const scenarioColumn = (x, groups) => {
  const runs = [];
  groups.forEach(([group, rows], g) => {
    runs.push({ text: group, options: { bold: true, fontSize: 14, color: C.accent1, breakLine: true, paraSpaceBefore: g ? 9 : 0 } });
    rows.forEach((row) => {
      runs.push({ text: '✓  ', options: { bold: true, color: C.accent3 } });
      runs.push({ text: row, options: { breakLine: true } });
    });
  });
  delete runs[runs.length - 1].options.breakLine;
  card(s, x, 1.25, 4.4, 3.8);
  text(s, runs, { x: x + 0.18, y: 1.37, w: 4.05, h: 3.56, fontSize: 12 });
};
scenarioColumn(0.5, [
  ['Mjerenje i zapis', [
    '5 °C: mjerenje svakih 10 s, LED ugašena',
    '85 °C nakon uključenja senzora se ne zapisuje',
    '10 °C 60 s pa 5 °C: odbrojavanje, bez alarma',
    'Granice 2,0 i 8,0 °C su u rasponu',
    'Bez sata: vrijeme od pokretanja, zapis radi',
  ]],
  ['Alarm', [
    '10 °C 200 s: alarm na +130 s, LED svijetli',
    '0 °C 3 min: alarm, pa poruka o trajanju',
    'Pretoplo pa prehladno: jedno prekoračenje',
    'Pretoplo pri uključenju: točno trajanje',
  ]],
  ['Dnevni sažetak', ['Preko ponoći: točan sažetak, novi dan od nule']],
]);
scenarioColumn(5.1, [
  ['Tipkalo', [
    'Jedan ispis po pritisku, i uz titranje kontakata',
    'Potvrda alarma: LED se gasi, zapis ostaje',
    'Cijeli CSV preko REPL-a: svaki redak s kartice',
  ]],
  ['Kvarovi', [
    'Senzor iskopčan pa vraćen: bez lažnog alarma',
    'Pad napajanja senzora: 85 °C se odbacuje',
    'Bez SD kartice: poruka, nadzor i alarm rade',
    'Kartica izvađena pa vraćena: zapis se nastavlja',
    'Senzor priključen kasnije: prvo očitanje ispravno',
    'Sat vraćen unatrag: jedan sažetak po datumu',
    'Kartica umetnuta kasnije: zapis kreće',
  ]],
]);
s.addNotes('Svaki scenarij je automatski test: cijeli main.py izvodi se na MicroPythonu u emulatoru, ubrzano. Potpuni ispis svih 123 testa je u datoteci rezultati-testova.txt.');

// 10 ─ simulator i zaključak
s = pres.addSlide({ masterName: 'Naslovni', sectionTitle: 'Rezultati' });
s.addText('Zaključak', { placeholder: 'title' });
s.addText(
  [
    { text: 'Ispunjeni su svi obavezni zahtjevi i dodatni dnevni sažetak', options: { bullet: true, breakLine: true, color: C.background1 } },
    { text: 'Ograničenje: alarm kasni 10–20 s zbog mjerenja svakih 10 s', options: { bullet: true, breakLine: true, color: C.background1 } },
    { text: 'Za testove smo izradili vlastiti simulator i pritom popravili grešku u emulatoru koji koristi i Wokwi', options: { bullet: true, breakLine: true, color: C.background1 } },
    { text: ' ', options: { breakLine: true } },
    { text: 'Demo: wokwi.com/projects/482770411713910785', options: { breakLine: true } },
    { text: 'Kod: github.com/jseketa-fipu/IOT-hladni_lanac' },
  ],
  { placeholder: 'body' },
);
s.addNotes('Nakon zaključka pokazati demo u Wokwiju: pokretanje, promjena temperature na 10 °C, alarm, tipkalo.');

(async () => {
  await pres.writeFile({ fileName: OUT });
  console.log(OUT);
})();
