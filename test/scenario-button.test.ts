// Cjeloviti scenariji, 3. dio: tipkalo na GP14 (sažetak + zadnji retci CSV-a, potvrda alarma).
// Samostalno pokretanje: node --import tsx --test test/scenario-button.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { csvRow, Run } from './scenario-helpers.js';

const HEADER = 'datum_vrijeme,temperatura_c,stanje';

/**
 * Istitravanje kontakata: tipkalo mijenja stanje svakih `stepMs` tijekom `spanMs` i završava
 * u stanju `final` (pritisnuto ili otpušteno). Počinje bridom prema stanju `final`.
 */
function bounce(run: Run, final: boolean, spanMs: number, stepMs: number) {
  let down = final;
  for (let t = 0; t < spanMs; t += stepMs) {
    if (down) run.system.press('btn1');
    else run.system.release('btn1');
    run.board.runFor(stepMs);
    down = !down;
  }
  if (final) run.system.press('btn1');
  else run.system.release('btn1');
}

/** Pritisak s istitravanjem, držanje, otpuštanje s istitravanjem, pa ispis programa. Vraća nove retke. */
function press(run: Run, { holdMs = 300, bounceMs = 0, stepMs = 0.7 } = {}) {
  const from = run.lines.length;
  bounce(run, true, bounceMs, stepMs);
  run.board.runFor(holdMs);
  bounce(run, false, bounceMs, stepMs);
  run.board.runFor(500);
  return run.lines.slice(from).map((l) => l.text).filter((t) => !t.startsWith('[MJERENJE]'));
}

/** Retci koje ispiše jedan pritisak dok nema alarma: sažetak, zatim zadnji retci CSV-a s kartice. */
function expectedReport(run: Run, summary: string) {
  const rows = run.card('hladnjaca.csv')!.trimEnd().split('\n').slice(1);
  const tail = rows.slice(-10);
  return [
    '[TIPKALO] pritisak',
    summary,
    `[CSV] --- /sd/hladnjaca.csv: zadnjih ${tail.length} od ${rows.length} redaka ---`,
    HEADER,
    ...tail,
    '[CSV] --- kraj ---',
  ];
}

const summary5 = (n: number) =>
  `[SAZETAK] 2026-11-17: mjerenja ${n}, min 5.00 C, max 5.00 C, prosjek 5.00 C, izvan raspona 0 min 0 s, alarma 0, neuspjelih 0`;

describe('scenarij: tipkalo', () => {
  test('pritisak bez alarma: točno jedan sažetak + zadnji retci CSV-a, i uz istitravanje i uz držanje', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(3);

    // Svaki pritisak odmah nakon očitanja, pa izvještaj odgovara trenutačnom sadržaju kartice.
    // Čist pritisak.
    let expected = expectedReport(run, summary5(3));
    assert.deepEqual(press(run), expected);
    // Istitravanje unutar 5 ms pri pritisku i pri otpuštanju (promjena svakih 0.7 ms).
    run.waitMeasurements(4);
    expected = expectedReport(run, summary5(4));
    assert.deepEqual(press(run, { bounceMs: 5, stepMs: 0.7 }), expected);
    // Dulje istitravanje (40 ms, promjena svaka 4 ms), da ga provjera svakih 10 ms stvarno uhvati.
    run.waitMeasurements(5);
    expected = expectedReport(run, summary5(5));
    assert.deepEqual(press(run, { bounceMs: 40, stepMs: 4 }), expected);
    // Držanje 5 s daje jedan pritisak, bez ponavljanja.
    run.waitMeasurements(6);
    expected = expectedReport(run, summary5(6));
    assert.deepEqual(press(run, { holdMs: 5000, bounceMs: 40, stepMs: 4 }), expected);

    // Više od 10 redaka: ispisuje se samo zadnjih 10, a broj kaže koliko ih je ukupno.
    run.waitMeasurements(13);
    expected = expectedReport(run, summary5(13));
    const lines = press(run);
    assert.equal(lines[2], '[CSV] --- /sd/hladnjaca.csv: zadnjih 10 od 13 redaka ---');
    assert.deepEqual(lines, expected);
    assert.deepEqual(lines.slice(4, 14), run.measurements().slice(3).map(csvRow));

    assert.deepEqual(run.ledLog.map((l) => l.on), [false], 'the button never lights the LED');
    run.noTraceback();
  });

  test('potvrda tijekom alarma: LED se gasi uz poruku, alarm ostaje zapisan; novo prekoračenje -> novi alarm', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(1);
    run.system.setTemperature('temp1', 10);
    run.waitMeasurements(15); // očitanje 15 (130 s izvan raspona) je alarm
    assert.equal(run.led, true);

    const ack = press(run);
    assert.deepEqual(ack.slice(0, 3), [
      '[TIPKALO] pritisak',
      '[POTVRDA] alarm potvrden, LED ugasena do novog prekoracenja',
      '[SAZETAK] 2026-11-17: mjerenja 15, min 5.00 C, max 10.00 C, prosjek 9.67 C, izvan raspona 2 min 20 s, alarma 1, neuspjelih 0',
    ]);
    assert.equal(run.led, false, 'LED off after acknowledge');

    // I dalje izvan raspona: u recima ostaje ALARM, LED ostaje ugašena, drugi pritisak ništa ne potvrđuje.
    run.waitMeasurements(17);
    assert.deepEqual(run.measurements().slice(14).map((m) => m.state), ['ALARM', 'ALARM', 'ALARM']);
    assert.equal(run.led, false);
    const again = press(run);
    assert.equal(again[0], '[TIPKALO] pritisak');
    assert.ok(!again.some((t) => t.startsWith('[POTVRDA]')), again.join('\n'));
    assert.match(run.card('hladnjaca.csv')!, /,10\.00,ALARM\n.*,10\.00,ALARM\n.*,10\.00,ALARM\n$/);

    // Povratak u raspon, zatim novo prekoračenje: drugi alarm ponovno pali LED.
    run.system.setTemperature('temp1', 5);
    run.waitMeasurements(18);
    assert.deepEqual(run.find('[ALARM KRAJ]').map((l) => l.text), [
      '[ALARM KRAJ] temperatura 5.00 C ponovno u rasponu, ukupno izvan raspona 2 min 40 s',
    ]);
    run.system.setTemperature('temp1', 10);
    run.waitMeasurements(32); // očitanja 19..32 na 10 C, 14. je alarm
    assert.deepEqual(run.find('[ALARM] ').map((l) => l.text), [
      '[ALARM] temperatura 10.00 C izvan raspona 2.0-8.0 C vec 2 min 10 s',
      '[ALARM] temperatura 10.00 C izvan raspona 2.0-8.0 C vec 2 min 10 s',
    ]);
    assert.equal(run.led, true, 'LED on for the new alarm');
    assert.deepEqual(run.ledLog.map((l) => l.on), [false, true, false, true]);
    run.noTraceback();
  });

  test('cijeli CSV iz REPL-a: Ctrl+C, zatim ispisi_csv(None) ispisuje svaki redak s kartice', async () => {
    const run = await Run.boot({ temperatures: { temp1: 5 } });
    run.waitMeasurements(13); // više redaka od 10 koliko ih ispisuje tipkalo
    run.board.send('\x03'); // Ctrl+C zaustavlja program; REPL zadržava globalne varijable iz main.py
    run.board.runUntilOutput('>>> ', 2000);
    const from = run.lines.length;
    run.board.send('ispisi_csv(None)\r');
    run.board.runUntilOutput('[CSV] --- kraj ---', 5000);
    run.board.runFor(50);
    const printed = run.lines.slice(from).map((l) => l.text);
    const file = run.card('hladnjaca.csv')!.trimEnd().split('\n');
    assert.equal(file.length, 14); // zaglavlje + 13 redaka
    assert.deepEqual(printed, ['>>> ispisi_csv(None)', '[CSV] --- /sd/hladnjaca.csv: cijela datoteka ---', ...file, '[CSV] --- kraj ---']);
  });
});
