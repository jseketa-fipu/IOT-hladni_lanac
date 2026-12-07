// Model senzora DS18B20 kojim upravljaju moduli onewire / ds18x20 pravog MicroPythona na GP15.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Board } from '../src/board.js';
import { DS18B20 } from '../src/devices/ds18b20.js';
import { crc8 } from '../src/devices/onewire-crc.js';
import { bootBoard } from './helpers.js';

// main.py definira pomoćne funkcije i vraća se u REPL; test ih poziva redak po redak.
// Svaka pomoćna funkcija ispisuje jedan redak koji počinje s "=> " (to se nikad ne upisuje,
// pa se REPL-ov odjek naredbe ne može zamijeniti s odgovorom).
const MAIN = `
import onewire, ds18x20, time
from machine import Pin
ow = onewire.OneWire(Pin(15))
ds = ds18x20.DS18X20(ow)

def hx(b):
    return ''.join('%02x' % x for x in b)

def out(*a):
    print('=>', *a)

def scan():
    try:
        out(' '.join(hx(r) for r in ds.scan()) or 'none')
    except Exception as e:
        out('ERR', type(e).__name__)

def temp(rom, convert=True, wait=750):
    try:
        if convert:
            ds.convert_temp()
            time.sleep_ms(wait)
        out(repr(ds.read_temp(bytes.fromhex(rom))))
    except Exception as e:
        out('ERR', type(e).__name__)

def busy():
    ds.convert_temp()
    a = ow.readbit()
    time.sleep_ms(700)
    b = ow.readbit()
    time.sleep_ms(60)
    c = ow.readbit()
    out(a, b, c)

def readrom():
    ow.reset(True)
    ow.writebyte(0x33)
    b = bytearray(8)
    ow.readinto(b)
    out(hx(b))

def romcrc():
    out(' '.join(str(ow.crc8(r)) for r in ds.scan()))

def power():
    ow.reset(True)
    ow.writebyte(0xCC)
    ow.writebyte(0xB4)
    out(ow.readbit())

def scratch(rom):
    out(hx(ds.read_scratch(bytes.fromhex(rom))))

def setcfg(rom, th, tl, cfg):
    ow.reset(True)
    ow.select_rom(bytes.fromhex(rom))
    ow.writebyte(0x4E)
    ow.write(bytes([th, tl, cfg]))
    out('ok')

print('READY')
`;

async function boot(): Promise<Board> {
  const board = await bootBoard([{ name: 'main.py', content: MAIN }]);
  // main.py ispiše READY i završi; MicroPython tada prikaže REPL-ov prompt.
  assert.ok(board.runUntil(() => /READY[\s\S]*>>> /.test(board.output), 5000, 5), board.output);
  return board;
}

/** Izvrši jedan redak u REPL-u i vrati tekst iza "=> " u retku s odgovorom. */
function call(board: Board, line: string, maxMs = 5000): string {
  const from = board.output.length;
  board.send(line + '\r');
  let answer: string | null = null;
  const ok = board.runUntil(() => {
    const m = /=> ([^\r\n]*)\r?\n/.exec(board.output.slice(from));
    if (m) answer = m[1];
    return answer !== null;
  }, maxMs, 5);
  assert.ok(ok, `no answer to ${line}; output:\n${board.output.slice(from)}`);
  const at = from + board.output.slice(from).indexOf('=> ');
  assert.ok(board.runUntil(() => board.output.indexOf('>>> ', at) >= 0, 1000, 5), 'no prompt after answer');
  return answer!;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

test('DS18B20: pretraga, pretvorbe, scratchpad, ROM naredbe', async () => {
  const board = await boot();
  const sensor = new DS18B20(board, 15, { temperature: 21.5, serial: [0x11, 0x22, 0x33, 0x44, 0x55, 0x66] });
  const rom = hex(sensor.rom);
  assert.equal(sensor.rom[0], 0x28);
  assert.equal(crc8(sensor.rom), 0);

  // Search ROM nalazi točno ovaj senzor, a crc8 iz samog firmwarea prihvaća njegov ROM.
  assert.equal(call(board, 'scan()'), rom);
  assert.equal(call(board, 'romcrc()'), '0');

  // Prije prve pretvorbe scratchpad sadrži početnu vrijednost nakon uključenja, 85.0 C.
  assert.equal(call(board, `temp('${rom}', convert=False)`), '85.0');

  for (const t of [21.5, -10.5, 5.0625, 2.0, 8.0, 0, -0.0625, 125, -55, 85]) {
    sensor.temperature = t;
    assert.equal(Number(call(board, `temp('${rom}')`)), t, `temperature ${t}`);
  }

  // Zaokruženo na korak od 1/16 C (12 bita) i ograničeno na raspon senzora.
  sensor.temperature = 23.03;
  assert.equal(call(board, `temp('${rom}')`), '23.0');
  sensor.temperature = 200;
  assert.equal(sensor.temperature, 125);

  // Vrijednost se sprema kad pretvorba završi: ako se temperatura promijeni bez pretvorbe,
  // ili se čita prije isteka 750 ms, i dalje se dobiva prethodno mjerenje.
  sensor.temperature = 30;
  assert.equal(call(board, `temp('${rom}')`), '30.0');
  sensor.temperature = 40;
  assert.equal(call(board, `temp('${rom}', convert=False)`), '30.0');
  assert.equal(call(board, `temp('${rom}', wait=100)`), '30.0');
  board.runFor(700);
  assert.equal(call(board, `temp('${rom}', convert=False)`), '40.0');

  // Bitovi pročitani nakon CONVERT T: 0 dok pretvorba traje (750 ms), 1 kad je gotova.
  assert.equal(call(board, 'busy()'), '0 0 1');

  // READ ROM i READ POWER SUPPLY.
  assert.equal(call(board, 'readrom()'), rom);
  assert.equal(call(board, 'power()'), '1');

  // Cijeli scratchpad: temp 40.0 = 0x0280, TH 0x4B, TL 0x46, konfiguracija 0x7F, FF 0C 10, CRC.
  const pad = call(board, `scratch('${rom}')`);
  assert.equal(pad.slice(0, 16), '80024b467fff0c10');
  assert.equal(crc8(Buffer.from(pad, 'hex')), 0);

  // WRITE SCRATCHPAD: razlučivost 9 bita -> koraci od 0.5 C, pretvorba traje 93.75 ms.
  assert.equal(call(board, `setcfg('${rom}', 0x50, 0x0A, 0x1F)`), 'ok');
  assert.equal(call(board, `scratch('${rom}')`).slice(4, 10), '500a1f');
  sensor.temperature = 5.0625;
  assert.equal(call(board, `temp('${rom}', wait=100)`), '5.0');
  sensor.temperature = 5.3;
  assert.equal(call(board, `temp('${rom}', wait=100)`), '5.5');
});

test('DS18B20: iskopčanog senzora nema na sabirnici', async () => {
  const board = await boot();
  const sensor = new DS18B20(board, 15, { temperature: 12.25 });
  const rom = hex(sensor.rom);
  sensor.connected = false;
  assert.equal(call(board, 'scan()'), 'none');
  assert.equal(call(board, `temp('${rom}')`), 'ERR OneWireError');
  assert.equal(board.pin(15).inputValue, true, 'idle line reads high');
  sensor.connected = true;
  assert.equal(call(board, 'scan()'), rom);
  assert.equal(call(board, `temp('${rom}')`), '12.25');
  sensor.detach();
  assert.equal(call(board, 'scan()'), 'none');
});

test('DS18B20: dva senzora na istom pinu oba su pronađena i čitaju se zasebno', async () => {
  const board = await boot();
  const a = new DS18B20(board, 15, { temperature: 18.75, serial: [0x01, 0x00, 0x00, 0x00, 0x00, 0x00] });
  // Serijski broj razlikuje se od a-ovog u više bitova, pa se Search ROM mora granati više puta.
  const b = new DS18B20(board, 15, { temperature: -3.125, serial: [0x03, 0x80, 0x00, 0x7f, 0x00, 0x00] });
  const roms = call(board, 'scan()').split(' ').sort();
  assert.deepEqual(roms, [hex(a.rom), hex(b.rom)].sort());
  for (const r of roms) assert.equal(crc8(Buffer.from(r, 'hex')), 0);
  // Jedan CONVERT T uz SKIP ROM pokreće pretvorbu na oba; MATCH ROM odabire svaki posebno.
  assert.equal(call(board, `temp('${hex(a.rom)}')`), '18.75');
  assert.equal(call(board, `temp('${hex(b.rom)}', convert=False)`), '-3.125');

  // Tri senzora, zadani serijski brojevi (različiti za svaku instancu).
  const c = new DS18B20(board, 15, { temperature: 50 });
  const roms3 = call(board, 'scan()').split(' ');
  assert.equal(roms3.length, 3);
  assert.ok(roms3.includes(hex(c.rom)));
  assert.equal(call(board, `temp('${hex(c.rom)}')`), '50.0');
});
