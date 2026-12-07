// DS18B20, digitalni termometar na 1-Wire sabirnici, modeliran sa stajališta linije sabirnice.
//
// Firmware s njim razgovara preko MicroPythonovih modula `onewire` / `ds18x20`, koji
// bit-bang tehnikom upravljaju pinom DQ u open-drain načinu: "nisko" = pin pogonjen nisko
// (izlaz uključen), "visoko" = pin otpušten (ulaz; uz pull-up od 4,7k linija se čita
// visoko). Ovaj model prati promjene masterova pina s njihovim simuliranim vremenskim
// oznakama i odgovara povlačenjem linije nisko, točno kao pravi čip:
//
//   reset     master nisko >= 300 us  -> presence impuls: nisko od 30 us do 150 us nakon otpuštanja
//   write     master nisko < 30 us = 1, inače 0 (čip uzorkuje ~15-30 us nakon početka slota)
//   read      silazni brid mastera -> ako je bit za slanje 0, drži liniju nisko 30 us
//
// ROM naredbe: F0 SEARCH ROM, 33 READ ROM, 55 MATCH ROM, CC SKIP ROM, EC ALARM SEARCH.
// Funkcijske naredbe: 44 CONVERT T, BE READ SCRATCHPAD, 4E WRITE SCRATCHPAD,
// 48 COPY SCRATCHPAD, B8 RECALL E2, B4 READ POWER SUPPLY (vanjsko napajanje -> 1).
//
// Vlasništvo nad linijom: model DS18B20 jedini određuje ulaznu vrijednost svog pina DQ.
// Kad god master ili bilo koji priključeni senzor promijeni liniju, model je ponovno
// izračuna kao "nisko ako master pogoni nisko ili neki senzor vuče nisko, inače visoko"
// i upiše je s pin.setInputValue(). Drugi kod (npr. simulacija kruga/spojeva) ne smije
// postavljati ulaznu vrijednost tog pina dok je senzor priključen; sve što upiše bit će
// prepisano pri sljedećoj promjeni linije. Više DS18B20 na istom pinu dijeli jedan
// objekt sabirnice (wired-AND), pa search ROM pronalazi sve njih.

import { type GPIOPin, GPIOPinState } from 'rp2040js';
import type { Board } from '../board.js';
import { crc8 } from './onewire-crc.js';

const US = 1000; // ns u mikrosekundi

const RESET_MIN_NS = 300 * US;
const WRITE_ONE_MAX_NS = 30 * US;
const PRESENCE_DELAY_NS = 30 * US;
const PRESENCE_LENGTH_NS = 120 * US;
const READ_ZERO_HOLD_NS = 30 * US;
const COPY_TIME_NS = 10e6; // upis u EEPROM, najviše 10 ms

/**
 * Vrijednost koju DS18B20 pri zadanoj 12-bitnoj razlučivosti javlja za neku temperaturu:
 * najbliži korak od 1/16 C, ograničen na -55..125. Npr. 8.04 -> 8.0625 (izvan 2-8 C!).
 * MicroPython te korake ispisuje s "{:.2f}" točno kao JS toFixed(2) (provjereno na
 * firmwareu), pa je reportedTemperature(t).toFixed(2) ono što prikazuje serijski monitor.
 */
export function reportedTemperature(celsius: number): number {
  return Math.round(clampTemp(celsius) * 16) / 16;
}

/** Trajanje pretvorbe u ns za kodove razlučivosti 0..3 (9..12 bita). */
const CONVERSION_NS = [93.75e6, 187.5e6, 375e6, 750e6];

export interface DS18B20Options {
  /** Početna temperatura u deg C (zadano 20). */
  temperature?: number;
  /** 6-bajtni serijski broj (ROM bajtovi 1..6). Zadano: novi za svaku instancu. */
  serial?: number[];
}

type Phase =
  | { kind: 'idle' } // nije odabran ili još nema reseta: ignoriraj sve do sljedećeg reseta
  | { kind: 'rx'; count: number; value: number; got: number; done: (value: number) => void }
  | { kind: 'tx'; bits: number[]; index: number; done: () => void }
  | { kind: 'status'; bit: () => number }; // svaki read slot vraća bit()

/** Svi senzori na istom pinu i razina linije koju zajedno daju. */
class OneWireBus {
  readonly devices = new Set<DS18B20>();
  masterLow: boolean;
  private readonly unsubscribe: () => void;

  constructor(readonly pin: GPIOPin) {
    this.masterLow = pin.value === GPIOPinState.Low;
    this.unsubscribe = pin.addListener((state) => {
      const low = state === GPIOPinState.Low;
      if (low === this.masterLow) return;
      this.masterLow = low;
      for (const d of this.devices) {
        if (low) d.masterFell();
        else d.masterRose();
      }
      this.update();
    });
  }

  update() {
    let low = this.masterLow;
    for (const d of this.devices) if (d.pulling) low = true;
    this.pin.setInputValue(!low);
  }

  dispose() {
    this.unsubscribe();
    buses.delete(this.pin);
  }
}

const buses = new Map<GPIOPin, OneWireBus>();
let nextSerial = 1;

export class DS18B20 {
  /** 64-bitni ROM kod: porodica 0x28, 6-bajtni serijski broj, CRC8. Bajt 0 ide prvi, LSB prvi. */
  readonly rom: Uint8Array;

  /** True dok ovaj senzor vuče DQ nisko. Čita ga sabirnica. */
  pulling = false;

  private temp: number;
  private present = true;
  private readonly bus: OneWireBus;
  private readonly clock: Board['sim']['clock'];
  private phase: Phase = { kind: 'idle' };
  private fallNs = 0;

  // Registri scratchpada i EEPROM.
  private tempRaw = 0x0550; // 85.0 C, vrijednost pri uključenju
  private th = 0x4b;
  private tl = 0x46;
  private config = 0x7f; // 12 bita
  private eeprom = { th: 0x4b, tl: 0x46, config: 0x7f };
  private alarmFlag = false;
  private converting = false;
  private copyDoneNs = 0;

  private lineStep: 'none' | 'presence-wait' | 'presence-low' | 'read-low' = 'none';
  private readonly lineAlarm;
  private readonly convAlarm;
  private detached = false;

  constructor(board: Board, gpio: number, options: DS18B20Options = {}) {
    const serial = options.serial ?? defaultSerial();
    if (serial.length !== 6) throw new Error('DS18B20 serial must be 6 bytes');
    const rom = new Uint8Array(8);
    rom[0] = 0x28;
    for (let i = 0; i < 6; i++) rom[1 + i] = serial[i] & 0xff;
    rom[7] = crc8(rom, 7);
    this.rom = rom;
    this.temp = clampTemp(options.temperature ?? 20);

    this.clock = board.sim.clock;
    this.lineAlarm = this.clock.createAlarm(() => this.onLineAlarm());
    this.convAlarm = this.clock.createAlarm(() => this.finishConversion());

    const pin = board.pin(gpio);
    let bus = buses.get(pin);
    if (!bus) {
      bus = new OneWireBus(pin);
      buses.set(pin, bus);
    }
    this.bus = bus;
    bus.devices.add(this);
    bus.update();
  }

  /** Temperatura u deg C koju senzor mjeri pri sljedećoj pretvorbi (ograničena na -55..125). */
  get temperature() {
    return this.temp;
  }
  set temperature(value: number) {
    this.temp = clampTemp(value);
  }

  /**
   * false: ponaša se kao da senzora nema (nema presence impulsa, nikad ne vuče liniju).
   * Iskapčanjem senzor ostaje bez napajanja, pa je ponovno ukapčanje uključenje: scratchpad
   * se vraća na 85.0 C, a TH/TL/config se ponovno učitavaju iz EEPROM-a, kao kod pravog čipa.
   */
  get connected() {
    return this.present;
  }
  set connected(value: boolean) {
    if (value === this.present || this.detached) return;
    this.present = value;
    this.lineAlarm.cancel();
    this.convAlarm.cancel();
    this.converting = false;
    this.lineStep = 'none';
    this.phase = { kind: 'idle' };
    this.pulling = false;
    if (value) this.powerOn();
    this.bus.update();
  }

  private powerOn() {
    this.tempRaw = 0x0550; // 85.0 C
    this.th = this.eeprom.th;
    this.tl = this.eeprom.tl;
    this.config = this.eeprom.config;
    this.alarmFlag = false;
  }

  /** Ukloni senzor s pina. Ako je bio zadnji, linija ostaje u mirovanju (visoko). */
  detach() {
    if (this.detached) return;
    this.detached = true;
    this.lineAlarm.cancel();
    this.convAlarm.cancel();
    this.pulling = false;
    this.bus.devices.delete(this);
    this.bus.update();
    if (this.bus.devices.size === 0) this.bus.dispose();
  }

  // ---------- događaji na liniji (poziva ih sabirnica) ----------

  /** @internal */
  masterFell() {
    if (!this.present) return;
    this.fallNs = this.clock.nanos;
    if (this.lineStep === 'read-low') {
      this.lineAlarm.cancel();
      this.lineStep = 'none';
      this.pulling = false;
    }
    if (this.lineStep !== 'none') return; // presence impuls u tijeku
    const phase = this.phase;
    let bit = 1;
    if (phase.kind === 'tx') {
      // Faza se mijenja na kraju slota (masterRose), a ne ovdje: uzlazni brid ovog
      // read slota ne smije se protumačiti kao write slot sljedeće faze.
      bit = phase.bits[phase.index++];
    } else if (phase.kind === 'status') {
      bit = phase.bit();
    } else {
      return;
    }
    if (bit === 0) {
      this.pulling = true;
      this.lineStep = 'read-low';
      this.lineAlarm.schedule(READ_ZERO_HOLD_NS);
    }
  }

  /** @internal */
  masterRose() {
    if (!this.present) return;
    const lowNs = this.clock.nanos - this.fallNs;
    if (lowNs >= RESET_MIN_NS) {
      this.reset();
      return;
    }
    if (this.lineStep === 'presence-wait' || this.lineStep === 'presence-low') return;
    const phase = this.phase;
    if (phase.kind === 'tx' && phase.index >= phase.bits.length) {
      phase.done();
      return;
    }
    if (phase.kind !== 'rx') return;
    const bit = lowNs < WRITE_ONE_MAX_NS ? 1 : 0;
    phase.value |= bit << phase.got;
    phase.got++;
    if (phase.got >= phase.count) phase.done(phase.value);
  }

  private onLineAlarm() {
    switch (this.lineStep) {
      case 'presence-wait':
        this.pulling = true;
        this.lineStep = 'presence-low';
        this.lineAlarm.schedule(PRESENCE_LENGTH_NS);
        break;
      case 'presence-low':
      case 'read-low':
        this.pulling = false;
        this.lineStep = 'none';
        break;
    }
    this.bus.update();
  }

  // ---------- protokol ----------

  private reset() {
    this.lineAlarm.cancel();
    this.pulling = false;
    this.lineStep = 'presence-wait';
    this.lineAlarm.schedule(PRESENCE_DELAY_NS);
    this.receive(8, (cmd) => this.romCommand(cmd));
  }

  private receive(count: number, done: (value: number) => void) {
    this.phase = { kind: 'rx', count, value: 0, got: 0, done };
  }

  private send(bytesOrBits: { bytes?: ArrayLike<number>; bits?: number[] }, done: () => void) {
    let bits = bytesOrBits.bits ?? [];
    if (bytesOrBits.bytes) {
      bits = [];
      for (let i = 0; i < bytesOrBits.bytes.length; i++) {
        for (let b = 0; b < 8; b++) bits.push((bytesOrBits.bytes[i] >> b) & 1);
      }
    }
    this.phase = { kind: 'tx', bits, index: 0, done };
  }

  private idle() {
    this.phase = { kind: 'idle' };
  }

  private romCommand(cmd: number) {
    switch (cmd) {
      case 0xf0: // SEARCH ROM
        this.searchBit(0);
        break;
      case 0xec: // ALARM SEARCH: sudjeluju samo senzori s postavljenom alarm zastavicom
        if (this.alarmFlag) this.searchBit(0);
        else this.idle();
        break;
      case 0x33: // READ ROM
        this.send({ bytes: this.rom }, () => this.receive(8, (c) => this.functionCommand(c)));
        break;
      case 0x55: // MATCH ROM
        this.matchByte(0);
        break;
      case 0xcc: // SKIP ROM
        this.receive(8, (c) => this.functionCommand(c));
        break;
      default:
        this.idle();
    }
  }

  private matchByte(i: number) {
    this.receive(8, (v) => {
      if (v !== this.rom[i]) return this.idle();
      if (i === 7) this.receive(8, (c) => this.functionCommand(c));
      else this.matchByte(i + 1);
    });
  }

  private searchBit(i: number) {
    const bit = (this.rom[i >> 3] >> (i & 7)) & 1;
    this.send({ bits: [bit, bit ^ 1] }, () =>
      this.receive(1, (dir) => {
        if (dir !== bit) return this.idle();
        if (i === 63) this.receive(8, (c) => this.functionCommand(c));
        else this.searchBit(i + 1);
      }),
    );
  }

  private functionCommand(cmd: number) {
    switch (cmd) {
      case 0x44: // CONVERT T
        this.startConversion();
        this.phase = { kind: 'status', bit: () => (this.converting ? 0 : 1) };
        break;
      case 0xbe: // READ SCRATCHPAD (master može ranije prekinuti resetom)
        this.send({ bytes: this.scratchpad() }, () => (this.phase = { kind: 'status', bit: () => 1 }));
        break;
      case 0x4e: // WRITE SCRATCHPAD: TH, TL, config
        this.receive(8, (th) => {
          this.th = th;
          this.receive(8, (tl) => {
            this.tl = tl;
            this.receive(8, (cfg) => {
              this.config = (cfg & 0x60) | 0x1f;
              this.idle();
            });
          });
        });
        break;
      case 0x48: // COPY SCRATCHPAD u EEPROM
        this.eeprom = { th: this.th, tl: this.tl, config: this.config };
        this.copyDoneNs = this.clock.nanos + COPY_TIME_NS;
        this.phase = { kind: 'status', bit: () => (this.clock.nanos >= this.copyDoneNs ? 1 : 0) };
        break;
      case 0xb8: // RECALL E2
        this.th = this.eeprom.th;
        this.tl = this.eeprom.tl;
        this.config = this.eeprom.config;
        this.phase = { kind: 'status', bit: () => 1 };
        break;
      case 0xb4: // READ POWER SUPPLY: vanjsko napajanje
        this.phase = { kind: 'status', bit: () => 1 };
        break;
      default:
        this.idle();
    }
  }

  private get resolutionCode() {
    return (this.config >> 5) & 3;
  }

  private startConversion() {
    this.converting = true;
    this.convAlarm.schedule(CONVERSION_NS[this.resolutionCode]);
  }

  private finishConversion() {
    this.converting = false;
    // Kvantiziraj na podešenu razlučivost (12 bita = 1/16 C, 9 bita = 1/2 C);
    // nedefinirani niži bitovi pri manjim razlučivostima čitaju se kao 0.
    const step = 1 << (3 - this.resolutionCode);
    const sixteenths = Math.round((this.temp * 16) / step) * step;
    this.tempRaw = sixteenths & 0xffff;
    const whole = sixteenths >> 4; // bitovi 11..4, za negativne zaokružuje nadolje kao čip
    this.alarmFlag = whole >= toInt8(this.th) || whole <= toInt8(this.tl);
  }

  private scratchpad() {
    const s = new Uint8Array(9);
    s[0] = this.tempRaw & 0xff;
    s[1] = (this.tempRaw >> 8) & 0xff;
    s[2] = this.th;
    s[3] = this.tl;
    s[4] = this.config;
    s[5] = 0xff;
    s[6] = 0x0c;
    s[7] = 0x10;
    s[8] = crc8(s, 8);
    return s;
  }
}

function clampTemp(t: number) {
  if (!Number.isFinite(t)) throw new Error(`Invalid DS18B20 temperature: ${t}`);
  return Math.min(125, Math.max(-55, t));
}

function toInt8(v: number) {
  return v & 0x80 ? v - 0x100 : v;
}

function defaultSerial() {
  const n = nextSerial++;
  return [n & 0xff, (n >> 8) & 0xff, 0x5e, 0x1d, 0x00, 0x00];
}
