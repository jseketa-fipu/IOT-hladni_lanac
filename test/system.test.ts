// CircuitSystem: ožičenje iz diagram.json (spojevi, LED-ice, tipkala, pull otpornici) i
// modeli dijelova koje priključuje, sa stvarnim projektom na pravom MicroPythonu.
// Pokretanje samo ovog testa: node --import tsx --test test/system.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { GPIOPinState } from 'rp2040js';
import { CircuitSystem, type Diagram } from '../src/system.js';
import { bootBoard, bootSystem, projectDiagram, projectFiles } from './helpers.js';

const utc = (y: number, mo: number, d: number, h: number, mi: number, s: number) => new Date(Date.UTC(y, mo - 1, d, h, mi, s));

/** Kopija dijagrama u kojoj je svaki kraj žice na `from` premješten na `to` ("" uklanja te žice). */
function rewire(from: string, to: string, diagram = projectDiagram()): Diagram {
  const copy: Diagram = structuredClone(diagram);
  copy.connections = copy.connections
    .filter(([a, b]) => to !== '' || (a !== from && b !== from))
    .map(([a, b, c, w]) => [a === from ? to : a, b === from ? to : b, c, w]);
  return copy;
}

/** Kopija dijagrama u kojoj su krajevi žica na `x` i `y` zamijenjeni. */
function swap(x: string, y: string, diagram = projectDiagram()): Diagram {
  const copy: Diagram = structuredClone(diagram);
  const other = (r: string) => (r === x ? y : r === y ? x : r);
  copy.connections = copy.connections.map(([a, b, c, w]) => [other(a), other(b), c, w]);
  return copy;
}

function withoutPart(id: string, diagram = projectDiagram()): Diagram {
  return {
    parts: diagram.parts.filter((p) => p.id !== id),
    connections: diagram.connections.filter(([a, b]) => !a.startsWith(`${id}:`) && !b.startsWith(`${id}:`)),
  };
}

/** Dijagram projekta bez pull-up otpornika od 4.7k za DS18B20 (DQ i VCC izravno na GP15 i 3V3). */
function withoutPullUp(): Diagram {
  const d = withoutPart('r2');
  d.connections.push(['temp1:DQ', 'pico:GP15', 'orange', []], ['temp1:VCC', 'pico:3V3', 'red', []]);
  return d;
}

function press(board: { runFor(ms: number): void }, system: CircuitSystem, id = 'btn1', holdMs = 300) {
  system.press(id);
  board.runFor(holdMs);
  system.release(id);
}

describe('provjere ožičenja (pločica nije potrebna)', () => {
  test('dijagram projekta ispravno je ožičen', () => {
    const system = new CircuitSystem(projectDiagram(), null);
    assert.deepEqual(system.warnings, []);
    assert.deepEqual(system.sensorIds, ['temp1']);
    assert.deepEqual(system.cardIds, ['sd1']);
    assert.deepEqual(system.rtcIds, ['rtc1']);
    assert.deepEqual(system.pinsOf('temp1'), { DQ: 15 });
    assert.deepEqual(system.pinsOf('sd1'), { SCK: 2, DI: 3, DO: 4, CS: 5, spi: 0 });
    assert.deepEqual(system.pinsOf('rtc1'), { SDA: 8, SCL: 9, i2c: 0 });
  });

  const cases: [string, Diagram, string][] = [
    ['SD DO na pinu koji nije RX', rewire('pico:GP4', 'pico:GP6'), 'sd1: DO must connect to an SPI RX pin (GP0/4/16/20 for SPI0)'],
    ['SD DI i DO zamijenjeni', swap('pico:GP3', 'pico:GP4'), 'sd1: DI must connect to an SPI TX pin (GP3/7/19 for SPI0)'],
    ['SD pinovi podijeljeni između SPI0 i SPI1', rewire('pico:GP4', 'pico:GP12'), 'sd1: DO must connect to an SPI RX pin (GP0/4/16/20 for SPI0)'],
    ['SD VCC nije spojen', rewire('sd1:VCC', ''), 'sd1: VCC must connect to 3V3 or VSYS or VBUS'],
    ['SD GND nije spojen', rewire('sd1:GND', ''), 'sd1: GND must connect to a GND pin of the Pico'],
    ['SD CS nije spojen', rewire('sd1:CS', ''), 'sd1: CS is not connected to a GPIO'],
    ['sat na 3V3', rewire('pico:VBUS', 'pico:3V3'), 'rtc1: 5V must connect to VBUS or VSYS (the DS1307 needs 5 V; on 3V3 it stays in battery backup mode and does not answer)'],
    ['SDA/SCL sata zamijenjeni', swap('pico:GP8', 'pico:GP9'), 'rtc1: SDA must connect to an I2C SDA pin (GP0/4/8/12/16/20/28 for I2C0, GP2/6/10/14/18/22/26 for I2C1)'],
    ['SCL sata na drugom I2C-u', rewire('pico:GP9', 'pico:GP11'), 'rtc1: SCL must connect to an I2C SCL pin (GP1/5/9/13/17/21 for I2C0, like SDA)'],
    ['DS18B20 bez pull-up otpornika', withoutPullUp(), 'temp1: DQ needs a pull-up resistor (4.7 kΩ) to 3V3'],
    ['DS18B20 s parazitskim napajanjem', { ...withoutPart('r2'), connections: [...withoutPart('r2').connections, ['temp1:DQ', 'pico:GP15', '', []], ['temp1:VCC', 'pico:GND.6', '', []]] }, 'temp1: parasite power (VCC on GND) is not supported'],
    // Jedan GPIO, dvije uloge: kasniji dio (redoslijed u dijagramu sd1, rtc1, temp1) se ne priključuje.
    ['SD CS na pinu DQ senzora DS18B20', rewire('pico:GP5', 'pico:GP15'), 'temp1: DQ (GP15) is already used by sd1 CS'],
    ['SD CS na pinu SD DI', rewire('pico:GP5', 'pico:GP3'), 'sd1: CS (GP3) is already used by sd1 DI'],
    ['DS18B20 DQ na pinu SD DO', rewire('pico:GP15', 'pico:GP4'), 'temp1: DQ (GP4) is already used by sd1 DO'],
    ['SD CS na pinu tipkala', rewire('pico:GP5', 'pico:GP14'), 'btn1: GP14 belongs to sd1 CS, so btn1 on it is ignored'],
    ['tipfeler u žici tipkala', rewire('btn1:2.r', 'btn1:2.x'), 'connection 19 (btn1:2.x - pico:GP14): btn1 has no pin "2.x"'],
    ['DS18B20 DQ na dva GPIO-a', { ...projectDiagram(), connections: [...projectDiagram().connections, ['temp1:DQ', 'pico:GP13', 'orange', []]] }, 'temp1: DQ is connected to several GPIOs (GP13, GP15)'],
  ];
  for (const [name, diagram, warning] of cases) {
    test(name, () => {
      const system = new CircuitSystem(diagram, null);
      assert.deepEqual(system.warnings, [warning]);
    });
  }

  test('kraj žice s nepoznatim pinom ili dijelom navodi se u upozorenju', () => {
    assert.deepEqual(new CircuitSystem(rewire('pico:GP5', 'pico:GP99'), null).warnings, [
      'connection 5 (sd1:CS - pico:GP99): pico has no pin "GP99"',
      'sd1: CS is not connected to a GPIO',
    ]);
    assert.deepEqual(new CircuitSystem(rewire('sd1:CS', 'sdX:CS'), null).warnings, [
      'connection 5 (sdX:CS - pico:GP5): there is no part "sdX"',
      'sd1: CS is not connected to a GPIO',
    ]);
  });

  test("Wokwijeve virtualne žice $serialMonitor nisu tipfeleri", () => {
    const d = projectDiagram();
    d.connections.push(['pico:GP0', '$serialMonitor:RX', '', []], ['pico:GP1', '$serialMonitor:TX', '', []]);
    assert.deepEqual(new CircuitSystem(d, null).warnings, []);
  });

  test('dio na već zauzetom GPIO-u se ne priključuje', () => {
    const system = new CircuitSystem(rewire('pico:GP5', 'pico:GP15'), null);
    assert.deepEqual(system.pinsOf('sd1'), { SCK: 2, DI: 3, DO: 4, CS: 15, spi: 0 });
    assert.equal(system.pinsOf('temp1'), undefined);
  });

  test('pull-up otpornik nije žica napajanja', () => {
    // VCC senzora DS18B20 napaja se samo preko otpornika (r9); pull-up r2 na DQ i dalje ide na 3V3.
    const d = rewire('temp1:VCC', '');
    d.parts.push({ type: 'wokwi-resistor', id: 'r9', top: 0, left: 0 });
    d.connections.push(['r2:2', 'pico:3V3', 'red', []], ['temp1:VCC', 'r9:1', 'red', []], ['r9:2', 'pico:3V3', 'red', []]);
    const system = new CircuitSystem(d, null);
    assert.deepEqual(system.warnings, ['temp1: VCC must connect to 3V3 or VSYS or VBUS']);
  });
});

describe('spojevi na pravom MicroPythonu', () => {
  // GP10: pull-down otpornik na GND, interni pull-up -> otpornik pobjeđuje (čita se 0).
  // GP11: pull-up otpornik na 3V3, interni pull-down -> čita se 1.
  // GP12: spojen samo na otpornik koji vodi na nespojen pin -> odlučuje interni pull.
  // GP17 pogoni LED2 preko r2; GP18 daje nisku razinu, uz pull-up na svom spoju: LED3 (anoda na
  // 3V3 preko r4, katoda na GP18 preko r5) svijetli samo dok je GP18 nisko.
  const DIAGRAM: Diagram = {
    parts: [
      { type: 'board-pi-pico-w', id: 'pico', top: 0, left: 0 },
      { type: 'wokwi-resistor', id: 'r1', top: 0, left: 0 },
      { type: 'wokwi-resistor', id: 'r2', top: 0, left: 0 },
      { type: 'wokwi-resistor', id: 'r3', top: 0, left: 0 },
      { type: 'wokwi-resistor', id: 'r4', top: 0, left: 0 },
      { type: 'wokwi-resistor', id: 'r5', top: 0, left: 0 },
      { type: 'wokwi-resistor', id: 'r6', top: 0, left: 0 },
      { type: 'wokwi-led', id: 'led2', top: 0, left: 0 },
      { type: 'wokwi-led', id: 'led3', top: 0, left: 0 },
      { type: 'wokwi-pushbutton', id: 'btn', top: 0, left: 0 },
    ],
    connections: [
      ['pico:GP10', 'r1:1', '', []],
      ['r1:2', 'pico:GND.3', '', []],
      ['pico:GP11', 'r3:1', '', []],
      ['r3:2', 'pico:3V3', '', []],
      ['pico:GP12', 'r6:1', '', []],
      ['pico:GP17', 'r2:1', '', []],
      ['r2:2', 'led2:A', '', []],
      ['led2:C', 'pico:GND.5', '', []],
      ['pico:3V3', 'r4:1', '', []],
      ['r4:2', 'led3:A', '', []],
      ['led3:C', 'r5:1', '', []],
      ['r5:2', 'pico:GP18', '', []],
      // tipkalo između GP11 i GND: kad je pritisnuto, žica nadjača pull-up otpornik
      ['btn:1.l', 'pico:GP11', '', []],
      ['btn:2.l', 'pico:GND.6', '', []],
    ],
  };
  const MAIN = `
from machine import Pin
a = Pin(10, Pin.IN, Pin.PULL_UP)
b = Pin(11, Pin.IN, Pin.PULL_DOWN)
c = Pin(12, Pin.IN, Pin.PULL_DOWN)
d = Pin(12, Pin.IN, Pin.PULL_UP)
led2 = Pin(17, Pin.OUT, value=0)
gp18 = Pin(18, Pin.OUT, value=1)
def show():
    print('=>', a.value(), b.value(), Pin(12, Pin.IN, Pin.PULL_DOWN).value(), Pin(12, Pin.IN, Pin.PULL_UP).value())
show()
`;

  test('pull otpornici, tipkala i strujni putovi LED-ica', async () => {
    const board = await bootBoard([{ name: 'main.py', content: MAIN }]);
    const system = new CircuitSystem(DIAGRAM, board);
    board.runUntilOutput('=> ', 3000);
    board.runFor(100);
    assert.match(board.output, /=> 0 1 0 1/);
    assert.equal(system.leds.get('led2'), false);
    assert.equal(system.leds.get('led3'), false, 'GP18 high: no current through LED3');

    const ask = (cmd: string) => {
      const from = board.output.length;
      board.send(`${cmd}\r`);
      board.runFor(200);
      return board.output.slice(from);
    };
    board.send('\x03');
    board.runUntilOutput('>>> ', 2000);
    ask('led2.value(1); gp18.value(0)');
    assert.equal(system.leds.get('led2'), true, 'GP17 high -> r2 -> LED2 -> GND');
    assert.equal(system.leds.get('led3'), true, '3V3 -> r4 -> LED3 -> r5 -> GP18 low');

    system.press('btn');
    assert.match(ask('show()'), /=> 0 0 0 1/, 'pressed button pulls GP11 to GND despite the pull-up');
    system.release('btn');
    assert.match(ask('show()'), /=> 0 1 0 1/);

    system.detach();
    assert.equal(system.leds.get('led2'), false, 'no board, no power');
  });
});

describe('projekt hladnog lanca sa svim dijelovima', () => {
  test('alarm, LED, potvrda tipkalom, dnevni sažetak u ponoć, CSV datoteke na kartici', async () => {
    const { board, system } = await bootSystem({ temperatures: { temp1: 5 }, rtcTime: utc(2026, 11, 17, 23, 58, 0) });
    assert.deepEqual(system.warnings, []);
    board.runUntilOutput('[START] tipkalo', 5000);
    board.runUntilOutput('[MJERENJE]', 3000);
    assert.match(board.output, /\[SD\] kartica montirana na \/sd/);
    assert.match(board.output, /\[RTC\] sat: 17\.11\.2026 23:58:00/);
    assert.match(board.output, /\[SENZOR\] pronaden DS18B20 \(2801005e1d0000be\)/);
    assert.match(board.output, /\[MJERENJE\] 17\.11\.2026 23:58:0\d \| 5\.00 C \| U_RASPONU/);

    system.setTemperature('temp1', 10);
    board.runUntilOutput('[ALARM] ', 150_000);
    board.runFor(100);
    assert.equal(system.leds.get('led1'), true, 'LED lit during the alarm');
    assert.match(board.output, /\[DNEVNI SAZETAK\] 17\.11\.2026: mjerenja \d+, min 5\.00 C, max 10\.00 C/);
    assert.match(board.output, /\[MJERENJE\] 18\.11\.2026 00:00:0\d \| 10\.00 C \| ODBROJAVANJE/);

    // Tipkalo potvrđuje alarm; očitanja na GP15 i dalje rade dok se GP14 mijenja
    // (GP15 pripada modelu DS18B20, opća logika ulaza ne smije ga dirati).
    let from = board.output.length;
    press(board, system);
    board.runFor(500);
    assert.match(board.output.slice(from), /\[POTVRDA\] alarm potvrden/);
    assert.equal(system.leds.get('led1'), false, 'LED off after acknowledge');
    from = board.output.length;
    for (let i = 0; i < 3; i++) {
      press(board, system, 'btn1', 250);
      board.runFor(4000);
    }
    const during = board.output.slice(from);
    assert.equal((during.match(/\[MJERENJE\] \S+ \S+ \| 10\.00 C \| ALARM/g) ?? []).length >= 1, true, during);
    assert.ok(!during.includes('greska'), during);

    system.setTemperature('temp1', 5);
    board.runUntilOutput('[ALARM KRAJ]', 30_000);
    assert.ok(!board.output.includes('Traceback'), board.output);

    const card = system.sdCards.get('sd1')!;
    const csv = card.readText('hladnjaca.csv')!;
    assert.match(csv, /^datum_vrijeme,temperatura_c,stanje\n17\.11\.2026 23:58:0\d,5\.00,U_RASPONU\n/);
    assert.match(csv, /\n18\.11\.2026 00:0\d:\d\d,10\.00,ALARM\n/);
    assert.match(card.readText('sazetak.csv')!, /^datum,broj_mjerenja,.*\n17\.11\.2026,\d+,5\.00,10\.00,/);
    assert.deepEqual(system.cardFiles('sd1').map((f) => f.name).sort(), ['hladnjaca.csv', 'sazetak.csv']);
  });

  test('opća logika pinova nikad ne prepisuje liniju DS18B20 (DQ pripada modelu)', async () => {
    const { board, system } = await bootSystem();
    board.runUntilOutput('[RTC] sat', 5000);
    const sensor = system.sensors.get('temp1')!;
    const dq = board.pin(15);
    // Stani dok senzor drži liniju nisko (impuls prisutnosti ili bit 0), a master ju je otpustio.
    const sensorOnly = () => sensor.pulling && dq.value !== GPIOPinState.Low;
    assert.ok(board.runUntil(sensorOnly, 2000, 0.005), 'sensor never held DQ low on its own');
    assert.equal(dq.inputValue, false);
    system.press('btn1'); // ponovno računa sve opće ulaze; spoj GP15 ima pull-up na 3V3
    assert.equal(dq.inputValue, false, 'button press must not release the DS18B20 line');
    system.release('btn1');
    assert.equal(dq.inputValue, false);
  });

  test('kartica čuva datoteke između pokretanja; vađenje kartice se prijavljuje', async () => {
    const { board, system } = await bootSystem();
    board.runUntilOutput('[START] tipkalo', 5000);
    board.runFor(12_000); // dva mjerenja
    system.detach();
    assert.equal(system.sdCards.size, 0);
    assert.match(system.cardFiles('sd1').find((f) => f.name === 'hladnjaca.csv') ? 'ok' : '', /ok/, 'files readable after Stop');

    const board2 = await bootBoard(projectFiles());
    system.attach(board2);
    board2.runUntilOutput('[START] tipkalo', 5000);
    assert.match(board2.output, /\[SD\] \/sd\/hladnjaca\.csv postoji, 2 redaka mjerenja/);

    system.setCardInserted('sd1', false);
    board2.runUntilOutput('[SD] greska pri zapisu', 15_000);
    system.setCardInserted('sd1', true);
    assert.ok(!board2.output.includes('Traceback'), board2.output);
  });

  test('postavke zadane prije priključivanja početni su uvjeti', async () => {
    const system = new CircuitSystem(projectDiagram(), null);
    system.setTemperature('temp1', -18.5);
    system.setRtcTime('rtc1', utc(2030, 1, 2, 3, 4, 5));
    assert.equal(system.temperature('temp1'), -18.5);
    const board = await bootBoard(projectFiles());
    system.attach(board);
    board.runUntilOutput('[MJERENJE]', 8000);
    board.runFor(50);
    assert.match(board.output, /\[RTC\] sat: 02\.01\.2030 03:04:0\d/);
    assert.match(board.output, /\[MJERENJE\] 02\.01\.2030 03:04:\d\d \| -18\.50 C \| ODBROJAVANJE/);
  });

  test('iskopčan senzor se prijavljuje, a nakon spajanja opet radi', async () => {
    const { board, system } = await bootSystem();
    system.setSensorConnected('temp1', false);
    board.runUntilOutput('[START] tipkalo', 5000);
    assert.match(board.output, /\[SENZOR\] DS18B20 nije pronaden na GP15/);
    system.setSensorConnected('temp1', true);
    board.runUntilOutput('[SENZOR] pronaden DS18B20', 15_000);
    board.runUntilOutput('| 4.50 C |', 15_000);
  });

  test('krivo spojeni dijelovi se ne priključuju i program to javlja', async () => {
    const diagram = rewire('pico:GP4', 'pico:GP6', withoutPullUp());
    const { board, system } = await bootSystem({ diagram });
    assert.deepEqual([...system.warnings].sort(), [
      'sd1: DO must connect to an SPI RX pin (GP0/4/16/20 for SPI0)',
      'temp1: DQ needs a pull-up resistor (4.7 kΩ) to 3V3',
    ]);
    assert.equal(system.sensors.size, 0);
    assert.equal(system.sdCards.size, 0);
    assert.equal(system.rtcs.size, 1);
    board.runUntilOutput('[START] tipkalo', 5000);
    assert.match(board.output, /\[SD\] kartica nije dostupna/);
    assert.match(board.output, /\[SENZOR\] DS18B20 nije pronaden na GP15/);
    assert.match(board.output, /\[RTC\] sat: 17\.11\.2026 10:00:00/);
  });
});
