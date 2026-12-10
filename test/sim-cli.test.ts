// npm run sim (scripts/sim.ts) pokrenut kao podproces, onako kako ga pokreće čovjek:
// izlazni kodovi, ispis uživo s vremenskim oznakama, sažetak i provjere.
// Samostalno pokretanje: node --import tsx --test test/sim-cli.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ROOT } from './helpers.js';

function sim(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts', 'sim.ts'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('npm run sim', () => {
  test('datoteka scenarija: alarm nakon 2 min, sažetak na tipkalo, provjere prolaze, kopija SD kartice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pico-sim-cli-'));
    try {
      const scenario = join(dir, 'alarm.json');
      writeFileSync(scenario, JSON.stringify({
        temp: 5,
        for: '2m50s',
        timeline: [{ at: '10s', do: 'temp=10' }, { at: '2m40s', do: ['press'] }],
        expect: ['[ALARM] temperatura 10.00 C', '[SAZETAK]'],
        expectLed: { led1: 'off' }, // pritisak potvrđuje alarm
      }));
      const { code, out, err } = sim(scenario, '--sd-dump', join(dir, 'card'));
      assert.equal(code, 0, `exit code, stdout:\n${out}\nstderr:\n${err}`);
      assert.doesNotMatch(out, /\x1b\[/, 'no colours when stdout is not a TTY');
      // Ispis uživo: svaki redak počinje simuliranim vremenom; akcije se također ispisuju.
      assert.match(out, /^00:00:01\.\d{3} {2}\[MJERENJE\] 17\.11\.2026 10:00:01 \| 5\.00 C \| U_RASPONU$/m);
      assert.match(out, /^00:00:10\.000 {2}>> temp=10$/m);
      assert.match(out, /^00:02:\d\d\.\d{3} {2}\[ALARM\] temperatura 10\.00 C/m);
      assert.match(out, /^00:02:40\.000 {2}>> press$/m);
      // Sažetak.
      assert.match(out, /simulated 2 min 50 s in /);
      assert.match(out, /LEDs: led1 off/);
      assert.match(out, /alarm messages \(1\):\n {2}\[ALARM\] temperatura 10\.00 C/);
      assert.match(out, /hladnjaca\.csv {2}\d+ B\n.*,10\.00,ALARM/);
      assert.match(out, /all checks passed/);
      const csv = readFileSync(join(dir, 'card', 'hladnjaca.csv'), 'utf8');
      assert.match(csv, /^datum_vrijeme,temperatura_c,stanje\n17\.11\.2026 10:00:01,5\.00,U_RASPONU\n/);
      assert.match(csv, /,10\.00,ALARM\n$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('neuspjele provjere završavaju kodom 1 i kažu što je nedostajalo', () => {
    const { code, out } = sim('--sd', 'out', '--for', '5s', '--quiet', '--expect', 'kartica montirana', '--expect-led', 'led1=on');
    assert.equal(code, 1, out);
    assert.doesNotMatch(out, /\[START\]/, '--quiet prints only the summary');
    assert.match(out, /SD sd1 \(not inserted\): no files/);
    assert.match(out, /FAIL\n {2}expected "kartica montirana" in the output, it was never printed\n {2}expected led1 on, it is off/);
  });

  test('--until zaustavlja ranije; ako se tekst za --until ne ispiše, provjera ne prolazi', () => {
    const hit = sim('--quiet', '--temp', '-3', '--until', '| -3.00 C', '--for', '1m');
    assert.equal(hit.code, 0, hit.out);
    assert.match(hit.out, /simulated 1\.\d s in .*, stopped at "\| -3\.00 C"/);
    const miss = sim('--quiet', '--until', 'nikad', '--for', '3s');
    assert.equal(miss.code, 1, miss.out);
    assert.match(miss.out, /--until "nikad" was not printed within 3\.0 s/);
  });

  test('pogreške u naredbenom retku završavaju kodom 2 uz kratke upute, prije pokretanja simulacije', () => {
    for (const [args, message] of [
      [['--bogus'], 'unknown option --bogus'],
      [['--at', '30s', 'jump'], 'unknown action "jump"'],
      [['--at', '3x', 'temp=1'], 'bad duration "3x"'],
      [['--at', '1m', 'press:nope'], '"press:nope": no pushbutton "nope" in diagram.json (have: btn1)'],
      [['--rtc', '25.11.2026'], 'bad RTC time "25.11.2026"'],
    ] as [string[], string][]) {
      const { code, out, err } = sim(...args);
      assert.equal(code, 2, `${args.join(' ')}: ${err}`);
      assert.equal(out, '', `${args.join(' ')} must not start the simulation`);
      assert.ok(err.includes(`sim: ${message}`), `${args.join(' ')}: ${err}`);
      assert.match(err, /Usage: npm run sim --/);
    }
  });
});
