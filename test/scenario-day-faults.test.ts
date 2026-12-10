// Cjeloviti scenariji, 4. dio: dnevni sažetak u ponoć i kvarovi
// (odspojen senzor, bez SD kartice, kartica izvađena u radu).
// Samostalno pokretanje: node --import tsx --test test/scenario-day-faults.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addSeconds, csvRow, Run, utc } from './scenario-helpers.js';

const HEADER = 'datum_vrijeme,temperatura_c,stanje';
const SUMMARY_HEADER = 'datum,broj_mjerenja,min_c,max_c,prosjek_c,izvan_raspona_s,broj_alarma,neuspjela_ocitanja';

function pressButton(run: Run) {
  const from = run.lines.length;
  run.system.press('btn1');
  run.board.runFor(300);
  run.system.release('btn1');
  run.board.runFor(500);
  return run.lines.slice(from).map((l) => l.text).filter((t) => !t.startsWith('[MJERENJE]'));
}

describe('scenarij: dnevni sažetak', () => {
  test('preko ponoći: točan sažetak dana ispisan i zapisan u sazetak.csv; novi dan počinje ispočetka', async () => {
    // Očitanja u 23:55:01, :11, ... -> 30 očitanja na dan 17\.11\.2026 (do 23:59:51).
    // Očitanja 1-6 na 5 C, od očitanja 7 (23:56:01) nadalje 10 C; alarm na očitanju 20 (23:58:11).
    // Dan: min 5, max 10, prosjek (6*5 + 24*10) / 30 = 9.00, 24 očitanja izvan raspona
    // (svako broji 10 s prije sebe) = 240 s, 1 alarm, 0 neuspjelih očitanja.
    const run = await Run.boot({ temperatures: { temp1: 5 }, rtcTime: utc(2026, 11, 17, 23, 55, 0) });
    run.waitMeasurements(6);
    run.system.setTemperature('temp1', 10);
    run.waitMeasurements(33);

    const ms = run.measurements();
    assert.equal(ms[0].time, '17.11.2026 23:55:01');
    ms.forEach((m, i) => assert.equal(m.time, addSeconds(ms[0].time, 10 * i)));
    assert.equal(ms[29].time, '17.11.2026 23:59:51');
    assert.equal(ms[30].time, '18.11.2026 00:00:01');
    assert.equal(ms[19].state, 'ALARM');
    assert.deepEqual(run.find('[ALARM] ').map((l) => l.text), [
      '[ALARM] temperatura 10.00 C izvan raspona 2.0-8.0 C vec 2 min 10 s',
    ]);

    const daily = run.find('[DNEVNI SAZETAK]');
    assert.deepEqual(daily.map((l) => l.text), [
      '[DNEVNI SAZETAK] 17.11.2026: mjerenja 30, min 5.00 C, max 10.00 C, prosjek 9.00 C, izvan raspona 4 min 0 s, alarma 1, neuspjelih 0',
    ]);
    // ispisuje se pri prvom očitanju novog dana, prije njegova retka
    const idx = run.lines.findIndex((l) => l.text.startsWith('[DNEVNI SAZETAK]'));
    assert.match(run.lines[idx + 1].text, /^\[MJERENJE\] 18\.11\.2026 00:00:01 \| 10\.00 C \| ALARM$/);
    assert.equal(run.card('sazetak.csv'), `${SUMMARY_HEADER}\n17.11.2026,30,5.00,10.00,9.00,240,1,0\n`);
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.map(csvRow)].join('\n') + '\n');

    // Novi dan: zasad 3 očitanja, sva na 10 C dok alarm još traje (ne broji se ponovno).
    const lines = pressButton(run);
    assert.deepEqual(lines.slice(0, 3), [
      '[TIPKALO] pritisak',
      '[POTVRDA] alarm potvrden, LED ugasena do novog prekoracenja',
      '[SAZETAK] 18.11.2026: mjerenja 3, min 10.00 C, max 10.00 C, prosjek 10.00 C, izvan raspona 0 min 30 s, alarma 0, neuspjelih 0',
    ]);
    assert.equal(run.led, false);
    run.noTraceback();
  });
});

describe('scenarij: kvarovi', () => {
  test('senzor odspojen u radu: retci greska svakih 10 s, jedna poruka o grešci, bez alarma; spojen -> opet očitava', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(2);
    run.system.setSensorConnected('temp1', false);
    run.waitMeasurements(5); // očitanja 3-5 ne uspijevaju
    run.system.setTemperature('temp1', 6);
    run.system.setSensorConnected('temp1', true);
    run.waitMeasurements(7);

    const ms = run.measurements();
    assert.deepEqual(
      ms.map((m) => `${m.temp ?? 'greska'} ${m.state}`),
      ['5.00 U_RASPONU', '5.00 U_RASPONU', 'greska U_RASPONU', 'greska U_RASPONU', 'greska U_RASPONU', '6.00 U_RASPONU', '6.00 U_RASPONU'],
    );
    ms.forEach((m, i) => assert.equal(m.time, addSeconds(ms[0].time, 10 * i)));
    const errors = run.find('[SENZOR] greska');
    assert.equal(errors.length, 1, 'the same error is printed once, not every 10 s');
    assert.match(errors[0].text, /^\[SENZOR\] greska ocitanja: pretvorba nije uspjela \(OneWireError\)$/);
    assert.deepEqual(run.find('[SENZOR] ocitanje').map((l) => l.text), ['[SENZOR] ocitanje ponovno uspijeva']);
    assert.ok(!run.text().includes('nemoguca'), 'no impossible value after reconnecting');
    assert.deepEqual(run.find('[ALARM'), []);
    assert.deepEqual(run.ledLog.map((l) => l.on), [false]);
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.map(csvRow)].join('\n') + '\n');

    const lines = pressButton(run);
    assert.equal(
      lines[1],
      '[SAZETAK] 17.11.2026: mjerenja 4, min 5.00 C, max 6.00 C, prosjek 5.50 C, izvan raspona 0 min 0 s, alarma 0, neuspjelih 3',
    );
    run.noTraceback();
  });

  test('kratki pad napajanja tijekom pretvorbe: 85 C nakon uključenja odbacuje se, ne zapisuje', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(2);
    // Sljedeća pretvorba počinje ~750 ms prije sljedećeg očitanja, tj. ~9.25 s nakon ovoga.
    const lastRead = run.find('[MJERENJE]').at(-1)!.ms;
    run.board.runFor(lastRead + 9_250 + 200 - run.board.simMs); // sada smo usred te pretvorbe
    run.system.setSensorConnected('temp1', false); // nekoliko ms bez napajanja...
    run.board.runFor(5);
    run.system.setSensorConnected('temp1', true); // ...ponovno pokreće senzor: scratchpad = 85.0 C
    run.waitMeasurements(4);

    const ms = run.measurements();
    assert.deepEqual(
      ms.map((m) => `${m.temp ?? 'greska'} ${m.state}`),
      ['5.00 U_RASPONU', '5.00 U_RASPONU', 'greska U_RASPONU', '5.00 U_RASPONU'],
    );
    assert.deepEqual(run.find('[SENZOR] greska').map((l) => l.text), ['[SENZOR] greska ocitanja: nemoguca vrijednost 85.0']);
    assert.ok(!run.card('hladnjaca.csv')!.includes('85.00'), '85 C never reaches the CSV');
    assert.deepEqual(run.find('[ALARM'), []);
    run.noTraceback();
  });

  test('bez SD kartice pri pokretanju: jasna poruka, nadzor i alarm i dalje rade', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.system.setCardInserted('sd1', false); // prije pokretanja programa
    run.waitStarted();
    const sd = run.find('[SD]');
    assert.equal(sd.length, 1);
    assert.equal(sd[0].text, '[SD] kartica nije dostupna (no SD card), mjerenja se ne zapisuju dok se ne umetne');

    run.waitMeasurements(1);
    run.system.setTemperature('temp1', 10);
    run.waitMeasurements(15);
    assert.deepEqual(run.measurements().map((m) => m.state), [
      'U_RASPONU', ...Array(13).fill('ODBROJAVANJE'), 'ALARM',
    ]);
    assert.deepEqual(run.find('[ALARM] ').map((l) => l.text), [
      '[ALARM] temperatura 10.00 C izvan raspona 2.0-8.0 C vec 2 min 10 s',
    ]);
    assert.equal(run.led, true);
    assert.equal(run.find('[SD]').length, 1, 'no write errors repeated every 10 s');

    const lines = pressButton(run);
    assert.equal(lines.at(-1), '[CSV] kartica nije dostupna, nema zapisa');
    run.system.setCardInserted('sd1', true);
    assert.equal(run.card('hladnjaca.csv'), null, 'nothing was written');
    run.noTraceback();
  });

  test('SD kartica izvađena u radu pa vraćena: jedna poruka o grešci, zapis se nastavlja', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(2);
    const before = run.measurements();
    run.system.setCardInserted('sd1', false);
    run.waitMeasurements(5); // zapis očitanja 3 ne uspijeva; 4 i 5 mjere se dok kartice nema

    const errors = run.find('[SD] greska');
    assert.equal(errors.length, 1, 'the error is printed once, not every 10 s');
    assert.equal(errors[0].text, '[SD] greska pri zapisu u /sd/hladnjaca.csv ([Errno 5] EIO), karticu trazim pri svakom mjerenju');
    assert.deepEqual(run.measurements().map((m) => m.temp), ['5.00', '5.00', '5.00', '5.00', '5.00']);

    run.system.setCardInserted('sd1', true);
    run.waitMeasurements(7);
    const ms = run.measurements();
    // Kartica se ponovno pronalazi pri sljedećem mjerenju i to se očitanje zapisuje.
    const mounts = run.find('[SD] kartica montirana');
    assert.equal(mounts.length, 2, 'mounted at start and again after reinsertion');
    assert.deepEqual(run.find('[SD] /sd/hladnjaca.csv postoji').map((l) => l.text), ['[SD] /sd/hladnjaca.csv postoji, 2 redaka mjerenja']);
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...before.map(csvRow), ...ms.slice(5).map(csvRow)].join('\n') + '\n');
    assert.equal(run.find('[SD] greska').length, 1, 'no new errors after reinsertion');
    run.noTraceback();
  });

  test('senzor spojen tek nakon uključenja: već je prvo očitanje ispravno (nije 85 C)', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.system.setSensorConnected('temp1', false);
    run.waitMeasurements(2);
    run.system.setSensorConnected('temp1', true);
    run.waitMeasurements(4);

    assert.deepEqual(run.measurements().map((m) => m.temp ?? 'greska'), ['greska', 'greska', '5.00', '5.00']);
    assert.ok(!run.text().includes('nemoguca'), 'searching for the new sensor must not cut the 750 ms conversion short');
    run.noTraceback();
  });

  test('sat vraćen unatrag preko ponoći: svaki datum dobiva jedan redak sažetka, uz upozorenje', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 }, rtcTime: new Date(Date.UTC(2026, 10, 17, 23, 59, 30)) });
    run.waitMeasurements(4); // 23:59:31, :41, :51, zatim 00:00:01 zaključuje 17.
    run.system.setRtcTime('rtc1', new Date(Date.UTC(2026, 10, 17, 23, 58, 0))); // npr. opet pritisnuto "Jump to 23:58"
    run.waitMeasurements(4 + 14); // drugi put prelazi ponoć

    assert.deepEqual(run.find('[DNEVNI SAZETAK]').map((l) => l.text.slice(0, 28)), ['[DNEVNI SAZETAK] 17.11.2026:']);
    assert.deepEqual(run.find('[RTC] sat je vracen').map((l) => l.text), [
      '[RTC] sat je vracen unatrag (17.11.2026), dnevni sazetak i dalje vodi dan 18.11.2026',
    ]);
    const rows = run.card('sazetak.csv')!.trim().split('\n').slice(1);
    assert.deepEqual(rows.map((r) => r.split(',')[0]), ['17.11.2026'], 'no duplicate day rows');
    run.noTraceback();
  });

  test('SD kartica umetnuta tek nakon uključenja: zapis počinje od sljedećeg mjerenja', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.system.setCardInserted('sd1', false);
    run.waitMeasurements(2);
    run.system.setCardInserted('sd1', true);
    run.waitMeasurements(4);

    const ms = run.measurements();
    assert.deepEqual(run.find('[SD]').map((l) => l.text), [
      '[SD] kartica nije dostupna (no SD card), mjerenja se ne zapisuju dok se ne umetne',
      '[SD] kartica montirana na /sd',
      '[SD] nova datoteka /sd/hladnjaca.csv, zapisano zaglavlje',
    ]);
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.slice(2).map(csvRow)].join('\n') + '\n');
    run.noTraceback();
  });
});
