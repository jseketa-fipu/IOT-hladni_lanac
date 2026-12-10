// Cjeloviti scenariji, 1. dio: mjerenje i zapis bez alarma.
// Pravi program (project/*.py) na cijelom sklopu iz project/diagram.json, ubrzano.
// Samostalno pokretanje: node --import tsx --test test/scenario-measuring.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addSeconds, csvRow, Run, withoutPart } from './scenario-helpers.js';

const HEADER = 'datum_vrijeme,temperatura_c,stanje';

describe('scenarij: mjerenje i zapis', () => {
  test('rad na 5.0 C: početne poruke, prvo očitanje odmah pa svakih 10 s, retci CSV-a, LED ugašena', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitStarted();
    run.waitMeasurements(1);
    const first = run.measurements()[0];
    // Izvodi do 60.5 s nakon prvog očitanja: očitanja na 0, 10, ..., 60 s -> točno 7.
    run.board.runFor(first.ms + 60_500 - run.board.simMs);

    const texts = run.lines.map((l) => l.text);
    assert.deepEqual(texts.slice(0, 7), [
      '[START] Nadzor hladnog lanca',
      '[START] raspon 2.0 - 8.0 C, mjerenje svakih 10 s, alarm nakon 120 s izvan raspona',
      '[SD] kartica montirana na /sd',
      '[SD] nova datoteka /sd/hladnjaca.csv, zapisano zaglavlje',
      '[RTC] sat: 17.11.2026 10:00:00',
      '[SENZOR] pronaden DS18B20 (2801005e1d0000be)',
      '[START] tipkalo (GP14): sazetak i zadnji retci CSV-a, tijekom alarma i potvrda alarma',
    ]);

    // Prvo očitanje odmah nakon pokretanja: jednu pretvorbu (750 ms) kasnije, a ne nakon 10 s.
    const ready = run.find('[START] tipkalo')[0].ms;
    assert.ok(first.ms - ready < 1000, `first reading ${first.ms - ready} ms after start-up`);
    assert.ok(first.time >= '17.11.2026 10:00:00' && first.time <= '17.11.2026 10:00:02', first.time);

    const ms = run.measurements();
    assert.equal(ms.length, 7, run.text());
    ms.forEach((m, i) => {
      assert.equal(m.time, addSeconds(first.time, 10 * i), 'RTC time steps of exactly 10 s');
      assert.equal(m.temp, '5.00');
      assert.equal(m.state, 'U_RASPONU');
      if (i > 0) {
        const gap = m.ms - ms[i - 1].ms;
        assert.ok(Math.abs(gap - 10_000) <= 1000, `interval ${gap} ms`);
      }
    });

    // CSV: zaglavlje jednom, zatim po jedan redak za svako očitanje s istim vremenom, 5.00, U_RASPONU.
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.map(csvRow)].join('\n') + '\n');
    assert.equal(run.card('sazetak.csv'), null, 'no daily summary on the first day');


    assert.deepEqual(run.ledLog.map((l) => l.on), [false], 'LED never lit');
    run.noTraceback();
  });

  test('vrijednost nakon uključenja: 85.0 C iz scratchpada DS18B20 ne čita se i ne zapisuje', async () => {
    // Model počinje s 85.0 C u scratchpadu, kao i pravi senzor. Program mora pokrenuti
    // pretvorbu i pričekati je prije prvog čitanja, pa je prvi redak 5.00.
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(3);
    assert.deepEqual(run.measurements().map((m) => m.temp), ['5.00', '5.00', '5.00']);
    assert.ok(!run.text().includes('85'), run.text());
    assert.ok(!run.text().includes('[SENZOR] greska'), 'not even a rejected 85.0 reading');
    assert.ok(!run.card('hladnjaca.csv')!.includes('85'));
    run.noTraceback();
  });

  test('kratko prekoračenje: 10 C kroz 60 s pa 5 C -> odbrojavanje, bez alarma, LED se ne pali', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(2);
    run.system.setTemperature('temp1', 10);
    run.waitMeasurements(8); // očitanja 3..8 na 10 C (60 s)
    run.system.setTemperature('temp1', 5);
    run.waitMeasurements(11);

    const ms = run.measurements();
    assert.deepEqual(
      ms.map((m) => `${m.temp} ${m.state}`),
      [
        '5.00 U_RASPONU',
        '5.00 U_RASPONU',
        ...Array(6).fill('10.00 ODBROJAVANJE'),
        '5.00 U_RASPONU',
        '5.00 U_RASPONU',
        '5.00 U_RASPONU',
      ],
    );
    assert.deepEqual(run.find('[ALARM'), [], 'no [ALARM] or [ALARM KRAJ]');
    assert.deepEqual(run.ledLog.map((l) => l.on), [false], 'LED never lit');
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.map(csvRow)].join('\n') + '\n');
    run.noTraceback();
  });

  test('granice raspona: 2.0 i 8.0 su u rasponu, 8.0625 i 1.9375 nisu', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    const plan = [2.0, 8.0, 8.0625, 5, 1.9375, 5];
    run.waitMeasurements(1);
    plan.forEach((t, i) => {
      run.system.setTemperature('temp1', t);
      run.waitMeasurements(i + 2);
    });
    const ms = run.measurements();
    assert.deepEqual(
      ms.map((m) => m.state),
      ['U_RASPONU', 'U_RASPONU', 'U_RASPONU', 'ODBROJAVANJE', 'U_RASPONU', 'ODBROJAVANJE', 'U_RASPONU'],
    );
    assert.deepEqual(
      ms.map((m) => Number(m.temp)),
      [5, 2, 8, 8.06, 5, 1.94, 5],
    );
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.map(csvRow)].join('\n') + '\n');
    run.noTraceback();
  });

  test('bez RTC-a u sklopu: vremenske oznake od pokretanja +HH:MM:SS, zapis i dalje radi', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 }, diagram: withoutPart('rtc1') });
    run.waitStarted();
    run.waitMeasurements(4);
    assert.equal(run.find('[RTC]').length, 1);
    assert.equal(
      run.find('[RTC]')[0].text,
      '[RTC] sat nije dostupan ([Errno 110] ETIMEDOUT), koristim vrijeme od pokretanja (+HH:MM:SS)',
    );
    const ms = run.measurements();
    assert.ok(['+00:00:00', '+00:00:01'].includes(ms[0].time), ms[0].time);
    const s0 = Number(ms[0].time.slice(-2));
    assert.deepEqual(
      ms.map((m) => m.time),
      [0, 10, 20, 30].map((d) => `+00:00:${String(s0 + d).padStart(2, '0')}`),
    );
    assert.ok(ms.every((m) => m.temp === '5.00' && m.state === 'U_RASPONU'));
    assert.equal(run.card('hladnjaca.csv'), [HEADER, ...ms.map(csvRow)].join('\n') + '\n');
    run.noTraceback();
  });
});
