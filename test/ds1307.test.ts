// Model sata DS1307 i driver project/ds1307.py, od početka do kraja na pravom MicroPythonu.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import type { Board } from '../src/board.js';
import { DS1307 } from '../src/devices/ds1307.js';
import { bootBoard, ROOT } from './helpers.js';

const MAIN = `
from machine import I2C, SoftI2C, Pin
import time
from ds1307 import DS1307
i2c = I2C(0, sda=Pin(8), scl=Pin(9), freq=100000)
rtc = DS1307(i2c)
def roll(t):
    rtc.datetime(t)
    time.sleep_ms(20000)
    return rtc.datetime()
def probe(addr):
    try:
        i2c.writeto(addr, b'\\x00')
        return 'acked'
    except OSError as e:
        return e.errno
print('ready')
`;

const utc = (y: number, mo: number, d: number, h: number, mi: number, s: number) => new Date(Date.UTC(y, mo - 1, d, h, mi, s));
/** N-torka koju driver u MicroPythonu vraća za Date (ISO dan u tjednu, kao u setTime modela). */
const tuple = (d: Date) =>
  `(${d.getUTCFullYear()}, ${d.getUTCMonth() + 1}, ${d.getUTCDate()}, ${((d.getUTCDay() + 6) % 7) + 1}, ${d.getUTCHours()}, ${d.getUTCMinutes()}, ${d.getUTCSeconds()})`;

describe('Sat DS1307', () => {
  let board: Board;
  let rtc: DS1307;
  const START = utc(2026, 11, 25, 12, 34, 56);

  /** Izvrši Python naredbu u REPL-u, zatim ispiše `expr`; vraća ono što je ispisano. */
  function py(expr: string, maxMs = 5000, stmt = ''): string {
    const from = board.output.length;
    // Oznake se sastavljaju tek pri izvođenju, da se ne podudare s REPL-ovim odjekom unesenog retka.
    board.send(`${stmt ? stmt + '; ' : ''}print('<'+'<', ${expr}, '>'+'>')\r`);
    const re = /<< (.*?) >>/s;
    board.runUntil(() => re.test(board.output.slice(from)), maxMs, 2);
    const m = re.exec(board.output.slice(from));
    assert.ok(m, `no result for ${expr}; output: ${board.output.slice(from)}`);
    return m[1];
  }

  before(async () => {
    board = await bootBoard([
      { name: 'ds1307.py', content: readFileSync(join(ROOT, 'project', 'ds1307.py'), 'utf8') },
      { name: 'main.py', content: MAIN },
    ]);
    rtc = new DS1307(board, { i2c: 0, start: START });
    board.runUntilOutput('ready', 3000);
    assert.ok(board.runUntil(() => board.output.includes('>>> '), 1000), 'no REPL prompt after main.py');
  });

  test('čita početno vrijeme; ono je odmaknulo za simulirano vrijeme pokretanja', () => {
    const got = py('rtc.datetime()');
    const now = rtc.now();
    assert.equal(got, tuple(now));
    assert.equal(now.getTime() - START.getTime(), Math.floor(board.simMs)); // sat je krenuo u simuliranom t=0
    assert.ok(board.simMs < 3000);
    assert.match(got, /^\(2026, 11, 25, 3, 12, 34, 5[6-9]\)$/); // 25. 11. 2026. je srijeda
  });

  test('i2c.scan() nalazi samo 0x68 (adrese ispituje bit-bangingom)', () => {
    assert.equal(py('i2c.scan()'), '[104]');
  });

  test('vrijeme teče sa simuliranim vremenom i preko granica minute i sata', () => {
    const t0 = utc(2026, 11, 25, 10, 59, 0);
    rtc.setTime(t0);
    board.runFor(90000);
    assert.equal(rtc.now().getTime() - t0.getTime(), 90000);
    assert.equal(py('rtc.datetime()'), '(2026, 11, 25, 3, 11, 0, 30)');
  });

  test('vrijeme postavljeno iz MicroPythona prelazi kraj dana, kraj mjeseca i prijestupni dan', () => {
    assert.equal(py('roll((2026, 11, 25, 3, 23, 59, 50))', 25000), '(2026, 11, 26, 4, 0, 0, 10)');
    assert.equal(rtc.now().toISOString().slice(0, 19), '2026-11-26T00:00:10');
    assert.equal(py('roll((2026, 11, 30, 1, 23, 59, 50))', 25000), '(2026, 12, 1, 2, 0, 0, 10)');
    assert.equal(py('roll((2028, 2, 28, 1, 23, 59, 50))', 25000), '(2028, 2, 29, 2, 0, 0, 10)');
    assert.equal(py('roll((2027, 2, 28, 7, 23, 59, 50))', 25000), '(2027, 3, 1, 1, 0, 0, 10)');
    assert.equal(py('roll((2099, 12, 31, 4, 23, 59, 59))', 25000).slice(0, 13), '(2000, 1, 1, '); // dvoznamenkasta godina kreće ispočetka
  });

  test('ostale adrese dobivaju NACK (EIO, kao na pravom Picu), a sljedeći prijenos i dalje radi', () => {
    assert.equal(py('probe(0x50)'), '5'); // MicroPython za rp2 svaki NACK pretvara u EIO
    assert.match(py('rtc.datetime()'), /^\(20\d\d, /);
    assert.equal(py('probe(0x68)'), 'acked');
  });

  test('MicroPython vidi vrijeme postavljeno s računala pomoću setTime()', () => {
    rtc.setTime(utc(2030, 6, 15, 8, 0, 0)); // subota
    assert.equal(py('rtc.datetime()'), '(2030, 6, 15, 6, 8, 0, 0)');
  });

  test('RAM vraća ono što je zapisano, pokazivač prelazi 0x3F -> 0x00, kontrolni registar se pamti', () => {
    py("i2c.writeto_mem(0x68, 0x08, bytes(range(100, 156)))");
    assert.equal(py("list(i2c.readfrom_mem(0x68, 0x08, 56)) == list(range(100, 156))"), 'True');
    rtc.setTime(utc(2030, 6, 15, 8, 0, 42));
    assert.equal(py("list(i2c.readfrom_mem(0x68, 0x3E, 3))"), '[154, 155, 66]'); // 0x42 = BCD 42 s
    py("i2c.writeto_mem(0x68, 0x07, b'\\x10')");
    assert.equal(py("i2c.readfrom_mem(0x68, 0x07, 1)[0]"), '16');
    // Zapisi u RAM i kontrolni registar ne remete vrijeme.
    assert.equal(py('rtc.datetime()'), '(2030, 6, 15, 6, 8, 0, 42)');
  });

  test('CH (clock halt) zaustavlja sat, a brisanjem tog bita sat nastavlja raditi', () => {
    rtc.setTime(utc(2026, 11, 25, 9, 0, 0));
    py('rtc.halt(True)');
    const frozen = py('rtc.datetime()');
    assert.equal(py('rtc.halt()'), 'True');
    board.runFor(10000);
    assert.equal(py('rtc.datetime()'), frozen);
    assert.equal(rtc.now().toISOString().slice(0, 19), '2026-11-25T09:00:00');
    py('rtc.halt(False)');
    assert.equal(py('rtc.halt()'), 'False');
    board.runFor(5000);
    assert.equal(py('rtc.datetime()'), '(2026, 11, 25, 3, 9, 0, 5)');
  });

  test('12-satni način koji postavi program čita se natrag u 12-satnom formatu', () => {
    rtc.setTime(utc(2026, 11, 25, 9, 0, 0));
    py("i2c.writeto_mem(0x68, 0x02, b'\\x71')"); // 12h, PM, 11 -> 23:00
    assert.equal(py('hex(i2c.readfrom_mem(0x68, 0x02, 1)[0])'), '0x71');
    assert.equal(rtc.now().getUTCHours(), 23);
    assert.equal(py('rtc.datetime()[4]'), '23');
    py("i2c.writeto_mem(0x68, 0x02, b'\\x08')"); // natrag na 24h, 08
    assert.equal(py('hex(i2c.readfrom_mem(0x68, 0x02, 1)[0])'), '0x8');
  });

  test('SoftI2C (bit-banging) na istim pinovima također čita i piše', () => {
    py("'ok'", 5000, 's = SoftI2C(sda=Pin(8), scl=Pin(9), freq=100000)');
    rtc.setTime(utc(2026, 11, 25, 9, 15, 30));
    assert.equal(py('DS1307(s).datetime()'), '(2026, 11, 25, 3, 9, 15, 30)');
    py("s.writeto_mem(0x68, 0x10, b'\\xa5\\x5a')");
    assert.equal(py("list(i2c.readfrom_mem(0x68, 0x10, 2))"), '[165, 90]');
    assert.equal(py('s.scan()'), '[104]');
    // Nakon toga opet radi i hardverski I2C.
    assert.equal(py("list(I2C(0, sda=Pin(8), scl=Pin(9)).readfrom_mem(0x68, 0x10, 2))"), '[165, 90]');
  });

  test('detach() uklanja uređaj sa sabirnice', () => {
    rtc.detach();
    assert.equal(py('i2c.scan()'), '[]');
    // Zadani početak: lokalno vrijeme računala, s istim vrijednostima polja u UTC-u.
    const local = new Date();
    rtc = new DS1307(board, { i2c: 0 });
    const asUtc = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), local.getHours(), local.getMinutes(), local.getSeconds(), local.getMilliseconds());
    assert.ok(Math.abs(rtc.now().getTime() - asUtc) < 2000, `${rtc.now().toISOString()} vs local ${local}`);
    assert.equal(py('i2c.scan()'), '[104]');
  });
});
