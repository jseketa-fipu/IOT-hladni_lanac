// Električna strana datoteke project/diagram.json, bez ikakvog crtanja: koji su pinovi
// spojeni, što pogoni svaki spoj, koje LED svijetle, što čita GPIO ulaz i koji su
// modeli dijelova (DS18B20, microSD, DS1307) priključeni na koje pinove Pica.
// Bez DOM-a: radi u Nodeu (testovi) i u pregledniku (src/circuit.ts crta povrh ovoga).
//
// Spojevi
//   Jake veze (žice, dvije nožice na svakoj strani tipkala, pritisnuto tipkalo, svi
//   GND pinovi Pica) stapaju se union-find postupkom u spojeve. Otpornici se NE stapaju:
//   oni su "slabi" bridovi između spojeva. Otpornik vodi struju za LED i djeluje kao
//   pull-up/pull-down za GPIO ulaz, ali spoj koji do 3V3 dolazi samo preko otpornika
//   nije "3V3" (pa pull-up nikad ne napaja dio niti nadjačava pin koji netko pogoni).
//   Izvori: GND Pica = nisko; 3V3, VSYS, VBUS = visoko (samo dok je pločica priključena,
//   tj. pod naponom); GPIO u izlaznom načinu = njegova razina.
//   LED: svijetli kad joj anoda dopire do visokog izvora, a katoda do niskog
//   (izravno ili preko otpornika). Ograničenja struje i padovi napona se ne modeliraju.
//   GPIO ulaz: pobjeđuje jak izvor na njegovu spoju (npr. pritisnuto tipkalo prema GND),
//   inače izvor do kojeg se dolazi preko otpornika (pull-up/down), inače vlastiti pull
//   pina (visoko kad pin visi u zraku, kao i dosad). Tipkala mijenjaju topologiju; spojevi
//   se ponovno računaju samo pri pritisku/otpuštanju, a ne pri svakoj promjeni razine pina.
//
// Modeli dijelova, priključuju se u attach(board) kad im je ožičenje ispravno:
//   wokwi-ds18b20      pinovi GND, DQ, VCC; attrs.temperature (deg C)
//                      DQ: bilo koji GPIO, s pull-up otpornikom na 3V3/VSYS/VBUS
//   wokwi-microsd-card pinovi CD, DO, GND, SCK, VCC, DI, CS
//                      DO/SCK/DI na istom SPI kontroleru, prema multipleksiranju pinova RP2040:
//                      GPn -> SPI (n>>3)&1, uloga n%4: 0 RX (DO), 2 SCK, 3 TX (DI); CS bilo koji GPIO
//   wokwi-ds1307       pinovi GND, 5V, SDA, SCL, SQW
//                      5V na VBUS/VSYS (DS1307 na 3,3 V ostaje u načinu rada na bateriju
//                      i ne odgovara); GPn -> I2C (n>>1)&1, parni = SDA, neparni = SCL
//   Pinovi napajanja moraju biti (jako) spojeni na napajanje i GND. Pogrešno ožičen dio
//   ili dio bez napajanja se ne priključuje; `warnings` kaže zašto, npr.
//   "sd1: DO must connect to an SPI RX pin (GP0/4/16/20 for SPI0)".
//   GPIO-i spojeni na priključeni dio (DQ, SDA, SCL, SPI pinovi, CS) pripadaju njegovu
//   modelu: opća ulazna logika nikad ne piše u njih (te ulaze pogone modeli DS18B20 i I2C).
//   Jedna SD kartica po SPI kontroleru i jedan DS1307 po I2C kontroleru (modeli drže
//   callbackove periferije); drugi takav dio dobiva upozorenje.
//   GPIO pripada samo jednom pinu dijela: dio čiji pin završi na GPIO-u koji već koristi
//   drugi dio (ili drugi njegov pin) se ne priključuje ("sd1: CS (GP15) is already
//   used by temp1 DQ"). Tipkalo ili LED na GPIO-u nekog dijela ne radi ništa; ako je
//   spojeno izravno na njega (bez otpornika između), dobiva upozorenje.
//   Prijavljuju se i krajevi žica koji navode nepoznat dio ili pin Pica (tipfeleri).
//
// Javni API
//   new CircuitSystem(diagram, board | null, options?)  board: priključi odmah
//   attach(board) / detach()      stvara / uklanja modele dijelova (attach prije board.start())
//   board                         priključena pločica ili null
//   leds: Map<id, boolean>        id LED dijela -> svijetli
//   press(id) / release(id) / isPressed(id)   tipkala
//   sensors: Map<id, DS18B20>     živi modeli dok je pločica priključena (prazno prije attach)
//   sdCards: Map<id, SDCard>      "
//   rtcs: Map<id, DS1307>         "
//   sensorIds / cardIds / rtcIds  svi dijelovi te vrste u dijagramu, priključeni ili ne
//   warnings: string[]            problemi s ožičenjem nađeni u dijagramu (računa se jednom)
//   pinsOf(id)                    razriješeni GPIO-i dijela, npr. { DQ: 15 } (samo ispravni dijelovi)
//   onChange(listener) -> unsubscribe   listener(change) za događaje 'leds' | 'buttons' |
//                                 'devices' | 'settings' | 'card' (s id-jem kartice)
//   Postavke koje rade prije attach (početni uvjeti) i tijekom rada:
//     temperature(id) / setTemperature(id, c)       DS18B20, ograničeno na -55..125
//     sensorConnected(id) / setSensorConnected(id, on)
//     cardInserted(id) / setCardInserted(id, on)
//     cardFiles(id)        datoteke na kartici (trenutne, ili kakve je ostavilo zadnje pokretanje)
//     eraseCard(id)        ponovno formatira karticu
//     rtcTime(id) / setRtcTime(id, date)   sat DS1307 (UTC polja = polja sata)
//   Sadržaj kartice i vrijeme sata ostaju sačuvani između detach/attach (novi Run): kartica
//   čuva svoje datoteke kao prava kartica, a sat s baterijom nastavlja brojiti u stvarnom
//   vremenu dok je pločica isključena. Opcije daju fiksne početne vrijednosti za testove.

import { GPIOPinState } from 'rp2040js';
import type { Board } from './board.js';
import { DS1307 } from './devices/ds1307.js';
import { DS18B20 } from './devices/ds18b20.js';
import { type BlockStore, type FatFile, SECTOR, listFiles } from './devices/fat.js';
import { SDCard } from './devices/sdcard.js';
import { PICO_PINS } from './pico-svg.js';

export interface DiagramPart {
  type: string;
  id: string;
  top: number;
  left: number;
  /** Wokwi: rotacija u stupnjevima (0, 90, 180, 270). Koristi je samo crtež. */
  rotate?: number;
  attrs?: Record<string, string>;
}
/** [od "dio:pin", do "dio:pin", boja, međutočke poput "h-19.2" / "v48"] */
export type DiagramConnection = [string, string, string, string[]?];
export interface Diagram {
  parts: DiagramPart[];
  connections: DiagramConnection[];
}

export interface SystemOptions {
  /** Početna temperatura po id-ju DS18B20 dijela, deg C (zadano: attrs.temperature, inače 20). */
  temperatures?: Record<string, number>;
  /**
   * Početno vrijeme DS1307 (UTC polja = polja sata) za svaki sat, ili po id-ju dijela.
   * Fiksno je: sat kreće od njega pri attach. Zadano: lokalno vrijeme računala.
   */
  rtcTime?: Date | Record<string, Date>;
  /** Veličina SD kartice u MB (zadano 64). */
  sdSizeMB?: number;
}

export type SystemChange =
  | { kind: 'leds' | 'buttons' | 'devices' | 'settings' }
  | { kind: 'card'; id: string };

export const BOARD_TYPES = new Set(['board-pi-pico', 'board-pi-pico-w']);
const SUPPLY_PINS = new Set(['3V3', 'VSYS', 'VBUS']);
/** GPIO-i koji su izvedeni na pinove Pica (23-25 i 29 su interni). */
const HEADER_GPIOS = PICO_PINS.map((p) => gpioIndex(p.name)).filter((n): n is number => n !== null).sort((a, b) => a - b);

type Level = 'high' | 'low';

interface NetInfo {
  gnd: boolean;
  /** Pinovi napajanja na ovom spoju (3V3, VSYS, VBUS). */
  supply: string[];
  gpios: number[];
}

interface SensorSettings {
  temperature: number;
  connected: boolean;
  serial: number[];
}
/** Vrijeme sata `ms` (UTC polja = polja sata) kad je na računalu `hostAt` (Date.now()); null = fiksno. */
interface RtcSettings {
  ms: number;
  hostAt: number | null;
}

/** Blokovi kartice dok nije priključena nijedna pločica (isti raspored kao SDCard.store.blocks). */
class SavedStore implements BlockStore {
  constructor(readonly blocks: Map<number, Uint8Array>) {}
  read(lba: number) {
    return this.blocks.get(lba)?.slice() ?? new Uint8Array(SECTOR);
  }
  write() {
    throw new Error('read only');
  }
}

export class CircuitSystem {
  readonly leds = new Map<string, boolean>();
  readonly sensors = new Map<string, DS18B20>();
  readonly sdCards = new Map<string, SDCard>();
  readonly rtcs = new Map<string, DS1307>();
  readonly sensorIds: string[] = [];
  readonly cardIds: string[] = [];
  readonly rtcIds: string[] = [];
  readonly warnings: string[] = [];

  private boardRef: Board | null = null;
  private boardId = '';
  private readonly partTypes = new Map<string, string>();
  private readonly pressed = new Set<string>();
  private readonly listeners = new Set<(change: SystemChange) => void>();
  private unlisten: (() => void)[] = [];

  // Topologija (ponovno se računa pri pritisku/otpuštanju)
  private find: (ref: string) => string = (r) => r;
  private netInfo = new Map<string, NetInfo>();
  /** Bridovi otpornika između jakih spojeva: spoj -> susjedni spojevi. */
  private weak = new Map<string, string[]>();

  // Uređaji: razriješeni pinovi svakog ispravnog dijela i GPIO-i koji im pripadaju.
  private readonly pins = new Map<string, Record<string, number>>();
  private readonly owned = new Set<number>();
  /** GPIO s vlasnikom -> "dio pin" koji ga drži, za upozorenja o dijeljenim pinovima. */
  private readonly owners = new Map<number, string>();
  /** GPIO-i koje opća logika prati i pogoni (spojeni na nešto, bez vlasnika). */
  private generic: number[] = [];

  // Postavke koje nadžive jedno pokretanje.
  private readonly sensorSettings = new Map<string, SensorSettings>();
  private readonly inserted = new Map<string, boolean>();
  private readonly savedCards = new Map<string, Map<number, Uint8Array>>();
  private readonly rtcSettings = new Map<string, RtcSettings | null>();

  constructor(
    private readonly diagram: Diagram,
    board: Board | null = null,
    private readonly options: SystemOptions = {},
  ) {
    for (const part of diagram.parts) {
      this.partTypes.set(part.id, part.type);
      if (BOARD_TYPES.has(part.type)) this.boardId = part.id;
      if (part.type === 'wokwi-led') this.leds.set(part.id, false);
    }
    if (!this.boardId) this.warnings.push('diagram.json has no Pico (board-pi-pico-w or board-pi-pico)');
    this.checkConnections();
    this.rebuildNets();
    this.resolveDevices();
    this.checkOwnedNets();
    const used = new Set<number>();
    for (const [, info] of this.netInfo) for (const gp of info.gpios) used.add(gp);
    this.generic = [...used].filter((gp) => !this.owned.has(gp)).sort((a, b) => a - b);
    if (board) this.attach(board);
  }

  get board() {
    return this.boardRef;
  }

  onChange(listener: (change: SystemChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: SystemChange) {
    for (const l of this.listeners) l(change);
  }

  /** Razriješeni GPIO-i ispravno ožičenog dijela, npr. { DQ: 15 } ili { SCK: 2, DI: 3, DO: 4, CS: 5, spi: 0 }. */
  pinsOf(id: string): Readonly<Record<string, number>> | undefined {
    return this.pins.get(id);
  }

  // ---------------------------------------------------------------- pločica

  attach(board: Board) {
    this.detach();
    this.boardRef = board;
    for (const gp of this.generic) this.unlisten.push(board.pin(gp).addListener(() => this.update()));

    for (const id of this.sensorIds) {
      const pins = this.pins.get(id);
      if (!pins) continue;
      const s = this.sensorSettings.get(id)!;
      const sensor = new DS18B20(board, pins.DQ, { temperature: s.temperature, serial: s.serial });
      sensor.connected = s.connected;
      this.sensors.set(id, sensor);
    }
    for (const id of this.cardIds) {
      const pins = this.pins.get(id);
      if (!pins) continue;
      const card = new SDCard(board, { spi: pins.spi as 0 | 1, csGpio: pins.CS, sizeMB: this.options.sdSizeMB });
      const saved = this.savedCards.get(id);
      if (saved) {
        card.store.blocks.clear();
        for (const [lba, data] of saved) card.store.blocks.set(lba, data);
      }
      card.inserted = this.inserted.get(id) ?? true;
      card.onWrite = () => this.emit({ kind: 'card', id });
      this.sdCards.set(id, card);
    }
    for (const id of this.rtcIds) {
      const pins = this.pins.get(id);
      if (!pins) continue;
      const rtc = new DS1307(board, { i2c: pins.i2c as 0 | 1, pins: { sda: pins.SDA, scl: pins.SCL } });
      const start = this.storedRtcTime(id);
      if (start) rtc.setTime(start);
      this.rtcs.set(id, rtc);
    }
    this.update();
    this.emit({ kind: 'devices' });
  }

  detach() {
    this.unlisten.forEach((u) => u());
    this.unlisten = [];
    for (const [id, sensor] of this.sensors) {
      sensor.detach();
      this.sensorSettings.get(id)!.temperature = sensor.temperature;
    }
    for (const [id, card] of this.sdCards) {
      card.detach();
      this.savedCards.set(id, new Map(card.store.blocks));
    }
    for (const [id, rtc] of this.rtcs) {
      // Ima bateriju: nastavlja brojiti u stvarnom vremenu dok je pločica isključena.
      this.rtcSettings.set(id, { ms: rtc.now().getTime(), hostAt: Date.now() });
      rtc.detach();
    }
    const had = this.boardRef !== null;
    this.sensors.clear();
    this.sdCards.clear();
    this.rtcs.clear();
    this.boardRef = null;
    this.update();
    if (had) this.emit({ kind: 'devices' });
  }

  // ---------------------------------------------------------------- tipkala

  press(id: string) {
    this.setPressed(id, true);
  }

  release(id: string) {
    this.setPressed(id, false);
  }

  isPressed(id: string) {
    return this.pressed.has(id);
  }

  private setPressed(id: string, down: boolean) {
    if (this.partTypes.get(id) !== 'wokwi-pushbutton') throw new Error(`${id} is not a pushbutton in diagram.json`);
    if (down === this.pressed.has(id)) return;
    if (down) this.pressed.add(id);
    else this.pressed.delete(id);
    this.rebuildNets();
    this.update();
    this.emit({ kind: 'buttons' });
  }

  // ---------------------------------------------------------------- postavke

  temperature(id: string): number {
    return this.sensors.get(id)?.temperature ?? this.sensorSetting(id).temperature;
  }

  setTemperature(id: string, celsius: number) {
    const s = this.sensorSetting(id);
    s.temperature = Math.min(125, Math.max(-55, celsius));
    const sensor = this.sensors.get(id);
    if (sensor) sensor.temperature = s.temperature;
    this.emit({ kind: 'settings' });
  }

  sensorConnected(id: string): boolean {
    return this.sensorSetting(id).connected;
  }

  setSensorConnected(id: string, on: boolean) {
    this.sensorSetting(id).connected = on;
    const sensor = this.sensors.get(id);
    if (sensor) sensor.connected = on;
    this.emit({ kind: 'settings' });
  }

  cardInserted(id: string): boolean {
    this.checkType(id, 'wokwi-microsd-card');
    return this.inserted.get(id) ?? true;
  }

  setCardInserted(id: string, on: boolean) {
    this.checkType(id, 'wokwi-microsd-card');
    this.inserted.set(id, on);
    const card = this.sdCards.get(id);
    if (card) card.inserted = on;
    this.emit({ kind: 'settings' });
  }

  /**
   * Datoteke na kartici: trenutne dok je priključena, inače kakve je ostavilo zadnje
   * pokretanje (prazno ako nikad nije korištena).
   */
  cardFiles(id: string): FatFile[] {
    this.checkType(id, 'wokwi-microsd-card');
    const card = this.sdCards.get(id);
    if (card) return card.files();
    const saved = this.savedCards.get(id);
    return saved ? listFiles(new SavedStore(saved)) : [];
  }

  /** Ponovno formatira karticu (sve datoteke nestaju). */
  eraseCard(id: string) {
    this.checkType(id, 'wokwi-microsd-card');
    this.savedCards.delete(id);
    this.sdCards.get(id)?.reset();
    this.emit({ kind: 'card', id });
  }

  /** Trenutno vrijeme sata (UTC polja = polja sata). Prije attach: vrijeme od kojeg će krenuti. */
  rtcTime(id: string): Date {
    const live = this.rtcs.get(id);
    if (live) return live.now();
    return this.storedRtcTime(id) ?? hostLocalAsUtc();
  }

  setRtcTime(id: string, date: Date) {
    this.checkType(id, 'wokwi-ds1307');
    const rtc = this.rtcs.get(id);
    if (rtc) rtc.setTime(date); // baca RangeError izvan 2000-2099
    else if (date.getUTCFullYear() < 2000 || date.getUTCFullYear() > 2099) {
      throw new RangeError(`DS1307 holds years 2000-2099, got ${date.getUTCFullYear()}`);
    }
    this.rtcSettings.set(id, { ms: date.getTime(), hostAt: Date.now() });
    this.emit({ kind: 'settings' });
  }

  private storedRtcTime(id: string): Date | null {
    const s = this.rtcSettings.get(id);
    if (!s) return null;
    return new Date(s.hostAt === null ? s.ms : s.ms + (Date.now() - s.hostAt));
  }

  private sensorSetting(id: string): SensorSettings {
    this.checkType(id, 'wokwi-ds18b20');
    return this.sensorSettings.get(id)!;
  }

  private checkType(id: string, type: string) {
    if (this.partTypes.get(id) !== type) throw new Error(`${id} is not a ${type} in diagram.json`);
  }

  // ---------------------------------------------------------------- spojevi

  private rebuildNets() {
    const parent = new Map<string, string>();
    const nodes = new Set<string>(); // svaki pin na koji je nešto spojeno
    const find = (x: string): string => {
      let root = x;
      while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!;
      // kompresija puta
      while (x !== root) {
        const next = parent.get(x) ?? root;
        parent.set(x, root);
        x = next;
      }
      return root;
    };
    const join = (a: string, b: string) => {
      nodes.add(a);
      nodes.add(b);
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };

    for (const [a, b] of this.diagram.connections) join(a, b);
    const resistors: [string, string][] = [];
    for (const part of this.diagram.parts) {
      const id = part.id;
      if (part.type === 'wokwi-resistor') resistors.push([`${id}:1`, `${id}:2`]);
      if (part.type === 'wokwi-pushbutton') {
        join(`${id}:1.l`, `${id}:1.r`);
        join(`${id}:2.l`, `${id}:2.r`);
        if (this.pressed.has(id)) join(`${id}:1.l`, `${id}:2.l`);
      }
    }
    const b = this.boardId;
    for (const p of PICO_PINS) if (p.name.startsWith('GND')) join(`${b}:${p.name}`, `${b}:GND`);
    this.find = find;

    this.netInfo = new Map();
    const info = (net: string) => {
      let i = this.netInfo.get(net);
      if (!i) this.netInfo.set(net, (i = { gnd: false, supply: [], gpios: [] }));
      return i;
    };
    if (b) {
      for (const p of PICO_PINS) {
        const ref = `${b}:${p.name}`;
        // Samo pinovi na koje je nešto spojeno (ili GND, koji je uvijek jedan spoj).
        if (!nodes.has(ref)) continue;
        const i = info(find(ref));
        const gp = gpioIndex(p.name);
        if (p.name.startsWith('GND')) i.gnd = true;
        else if (SUPPLY_PINS.has(p.name)) i.supply.push(p.name);
        else if (gp !== null) i.gpios.push(gp);
      }
    }

    this.weak = new Map();
    for (const [x, y] of resistors) {
      const nx = find(x);
      const ny = find(y);
      if (nx === ny) continue;
      this.weak.set(nx, [...(this.weak.get(nx) ?? []), ny]);
      this.weak.set(ny, [...(this.weak.get(ny) ?? []), nx]);
    }
  }

  /** Što izravno pogoni spoj (bez otpornika): razina, 'short' za visoko + nisko, ili null. */
  private strongLevel(net: string, exceptGpio = -1): Level | 'short' | null {
    const board = this.boardRef;
    const i = this.netInfo.get(net);
    if (!i || !board) return null;
    let high = i.supply.length > 0;
    let low = i.gnd;
    for (const gp of i.gpios) {
      if (gp === exceptGpio) continue;
      const v = board.pin(gp).value;
      if (v === GPIOPinState.High) high = true;
      else if (v === GPIOPinState.Low) low = true;
    }
    if (high && low) return 'short';
    return high ? 'high' : low ? 'low' : null;
  }

  /** Razina na koju je spoj povučen preko otpornika (može i lanac), ili null ako je nema / ako su u sukobu. */
  private weakLevel(net: string): Level | null {
    const seen = new Set([net]);
    let frontier = [net];
    const found = new Set<Level>();
    while (frontier.length) {
      const next: string[] = [];
      for (const n of frontier) {
        for (const nb of this.weak.get(n) ?? []) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          const level = this.strongLevel(nb);
          if (level === 'short') return null;
          if (level) found.add(level);
          else next.push(nb); // nitko ga ne pogoni: nastavi po lancu otpornika
        }
      }
      frontier = next;
    }
    return found.size === 1 ? [...found][0] : null;
  }

  private level(ref: string): Level | null {
    const net = this.find(ref);
    const strong = this.strongLevel(net);
    if (strong === 'short') return null;
    return strong ?? this.weakLevel(net);
  }

  /** Ponovno izračunaj LED i opće GPIO ulaze iz trenutnih stanja pinova. */
  private update() {
    const board = this.boardRef;
    let ledsChanged = false;
    for (const [id, was] of this.leds) {
      const lit = !!board && this.level(`${id}:A`) === 'high' && this.level(`${id}:C`) === 'low';
      if (lit !== was) {
        this.leds.set(id, lit);
        ledsChanged = true;
      }
    }

    if (board) {
      for (const gp of this.generic) {
        const pin = board.pin(gp);
        const state = pin.value;
        if (state === GPIOPinState.High || state === GPIOPinState.Low) continue; // izlaz
        const net = this.find(`${this.boardId}:GP${gp}`);
        const strong = this.strongLevel(net, gp);
        const level = strong === 'short' ? 'low' : (strong ?? this.weakLevel(net));
        const value = level ? level === 'high' : state !== GPIOPinState.InputPullDown;
        if (pin.inputValue !== value) pin.setInputValue(value);
      }
    }
    if (ledsChanged) this.emit({ kind: 'leds' });
  }

  // ---------------------------------------------------------------- uređaji

  /** Provjeri ožičenje svakog modela dijela i zabilježi njegove GPIO-e (pločica nije potrebna). */
  private resolveDevices() {
    const spiTaken = new Map<number, string>();
    const i2cTaken = new Map<number, string>();
    let sensorIndex = 0;
    for (const part of this.diagram.parts) {
      const { id, type } = part;
      if (type === 'wokwi-ds18b20') {
        this.sensorIds.push(id);
        const attr = Number(part.attrs?.temperature);
        const initial = this.options.temperatures?.[id] ?? (Number.isFinite(attr) && part.attrs?.temperature ? attr : 20);
        sensorIndex++;
        this.sensorSettings.set(id, {
          temperature: Math.min(125, Math.max(-55, initial)),
          connected: true,
          // Fiksno po dijelu, pa je ROM kod isti pri svakom pokretanju (Run).
          serial: [sensorIndex & 0xff, 0x00, 0x5e, 0x1d, 0x00, 0x00],
        });
        this.resolve(id, () => {
          this.needGnd(id);
          this.needSupply(id, 'VCC', ['3V3', 'VSYS', 'VBUS'], 'parasite power (VCC on GND) is not supported');
          const dq = this.oneGpio(id, 'DQ');
          const net = this.find(`${id}:DQ`);
          const pulledUp = (this.weak.get(net) ?? []).some((nb) => (this.netInfo.get(nb)?.supply.length ?? 0) > 0);
          if (!pulledUp) throw new WiringError(`${id}: DQ needs a pull-up resistor (4.7 kΩ) to 3V3`);
          return { DQ: dq };
        });
      } else if (type === 'wokwi-microsd-card') {
        this.cardIds.push(id);
        this.resolve(id, () => {
          this.needGnd(id);
          this.needSupply(id, 'VCC', ['3V3', 'VSYS', 'VBUS']);
          const sck = this.oneGpio(id, 'SCK');
          const di = this.oneGpio(id, 'DI');
          const dout = this.oneGpio(id, 'DO');
          const cs = this.oneGpio(id, 'CS');
          // Kontroler je onaj na kojem je SCK, ako je SCK uopće na SCK pinu.
          const spi = sck % 4 === 2 ? spiOf(sck) : spiOf(dout);
          const role = (name: string, gp: number, want: number, what: string) => {
            if (gp % 4 !== want || spiOf(gp) !== spi) {
              const list = HEADER_GPIOS.filter((n) => n % 4 === want && spiOf(n) === spi).join('/');
              throw new WiringError(`${id}: ${name} must connect to an SPI ${what} pin (GP${list} for SPI${spi})`);
            }
          };
          role('SCK', sck, 2, 'SCK');
          role('DI', di, 3, 'TX');
          role('DO', dout, 0, 'RX');
          if (spiTaken.has(spi)) throw new WiringError(`${id}: SPI${spi} already has an SD card (${spiTaken.get(spi)})`);
          const pins = { SCK: sck, DI: di, DO: dout, CS: cs, spi };
          this.checkFree(id, pins);
          spiTaken.set(spi, id);
          return pins;
        });
      } else if (type === 'wokwi-ds1307') {
        this.rtcIds.push(id);
        const opt = this.options.rtcTime;
        const start = opt instanceof Date ? opt : opt?.[id];
        this.rtcSettings.set(id, start ? { ms: start.getTime(), hostAt: null } : null);
        this.resolve(id, () => {
          this.needGnd(id);
          this.needSupply(
            id,
            '5V',
            ['VBUS', 'VSYS'],
            undefined,
            'the DS1307 needs 5 V; on 3V3 it stays in battery backup mode and does not answer',
          );
          const sda = this.oneGpio(id, 'SDA');
          const scl = this.oneGpio(id, 'SCL');
          const i2c = i2cOf(sda);
          const pinsFor = (odd: number, bus: number) =>
            HEADER_GPIOS.filter((n) => n % 2 === odd && i2cOf(n) === bus).join('/');
          if (sda % 2 !== 0) {
            throw new WiringError(`${id}: SDA must connect to an I2C SDA pin (GP${pinsFor(0, 0)} for I2C0, GP${pinsFor(0, 1)} for I2C1)`);
          }
          if (scl % 2 !== 1 || i2cOf(scl) !== i2c) {
            throw new WiringError(`${id}: SCL must connect to an I2C SCL pin (GP${pinsFor(1, i2c)} for I2C${i2c}, like SDA)`);
          }
          if (i2cTaken.has(i2c)) throw new WiringError(`${id}: I2C${i2c} already has a DS1307 (${i2cTaken.get(i2c)})`);
          const pins = { SDA: sda, SCL: scl, i2c };
          this.checkFree(id, pins);
          i2cTaken.set(i2c, id);
          return pins;
        });
      }
    }
  }

  private resolve(id: string, check: () => Record<string, number>) {
    if (!this.boardId) return;
    try {
      const pins = check();
      this.checkFree(id, pins);
      this.pins.set(id, pins);
      for (const [name, gp] of gpioPins(pins)) {
        this.owned.add(gp);
        this.owners.set(gp, `${id} ${name}`);
      }
    } catch (e) {
      if (!(e instanceof WiringError)) throw e;
      this.warnings.push(e.message);
    }
  }

  /** Baca iznimku ako dio isti GPIO koristi dvaput ili ga već drži drugi dio. */
  private checkFree(id: string, pins: Record<string, number>) {
    const mine = new Map<number, string>();
    for (const [name, gp] of gpioPins(pins)) {
      const other = this.owners.get(gp) ?? (mine.has(gp) ? `${id} ${mine.get(gp)}` : undefined);
      if (other) throw new WiringError(`${id}: ${name} (GP${gp}) is already used by ${other}`);
      mine.set(gp, name);
    }
  }

  /** Krajevi žica moraju navoditi dio iz dijagrama te stvaran pin za Pico i poznate dijelove. */
  private checkConnections() {
    const types = this.partTypes;
    this.diagram.connections.forEach(([a, b], index) => {
      for (const ref of [a, b]) {
        const colon = ref.indexOf(':');
        const id = colon < 0 ? ref : ref.slice(0, colon);
        const pin = colon < 0 ? '' : ref.slice(colon + 1);
        if (id.startsWith('$')) continue; // virtualni dijelovi Wokwija, npr. $serialMonitor:RX
        const type = types.get(id);
        const known = type && BOARD_TYPES.has(type) ? BOARD_PIN_NAMES : type ? PART_PINS[type] : undefined;
        if (!type) this.warnings.push(`connection ${index + 1} (${a} - ${b}): there is no part "${id}"`);
        else if (known && !known.has(pin)) this.warnings.push(`connection ${index + 1} (${a} - ${b}): ${id} has no pin "${pin}"`);
      }
    });
  }

  /** Tipkala i LED na GPIO-u koji drži model dijela u simulatoru ne rade ništa: reci to. */
  private checkOwnedNets() {
    if (!this.boardId) return;
    const seen = new Set<string>();
    for (const [gp, owner] of this.owners) {
      const net = this.find(`${this.boardId}:GP${gp}`);
      for (const [a, b] of this.diagram.connections) {
        for (const ref of [a, b]) {
          const id = ref.split(':')[0];
          const type = this.partTypes.get(id);
          if (type !== 'wokwi-pushbutton' && type !== 'wokwi-led') continue;
          if (this.find(ref) !== net || seen.has(id)) continue;
          seen.add(id);
          this.warnings.push(`${id}: GP${gp} belongs to ${owner}, so ${id} on it is ignored`);
        }
      }
    }
  }

  private needGnd(id: string) {
    if (!this.netInfo.get(this.find(`${id}:GND`))?.gnd) throw new WiringError(`${id}: GND must connect to a GND pin of the Pico`);
  }

  private needSupply(id: string, pin: string, allowed: string[], onGnd?: string, otherwise?: string) {
    const i = this.netInfo.get(this.find(`${id}:${pin}`));
    if (i?.gnd) throw new WiringError(`${id}: ${onGnd ?? `${pin} is wired to GND`}`);
    if (i?.supply.some((s) => allowed.includes(s))) return;
    const why = i?.supply.length && otherwise ? ` (${otherwise})` : '';
    throw new WiringError(`${id}: ${pin} must connect to ${allowed.join(' or ')}${why}`);
  }

  /** Jedini GPIO Pica na koji je spojen pin dijela (bez otpornika između). */
  private oneGpio(id: string, pin: string): number {
    const i = this.netInfo.get(this.find(`${id}:${pin}`));
    if (i?.gnd || i?.supply.length) throw new WiringError(`${id}: ${pin} is wired to ${i.gnd ? 'GND' : i.supply[0]}, not to a GPIO`);
    const gpios = i?.gpios ?? [];
    if (gpios.length === 0) throw new WiringError(`${id}: ${pin} is not connected to a GPIO`);
    if (gpios.length > 1) throw new WiringError(`${id}: ${pin} is connected to several GPIOs (${gpios.map((g) => `GP${g}`).join(', ')})`);
    return gpios[0];
  }
}

class WiringError extends Error {}

/** GPIO stavke razriješenog zapisa pinova (bez broja spi / i2c kontrolera). */
const gpioPins = (pins: Record<string, number>) => Object.entries(pins).filter(([name]) => name !== 'spi' && name !== 'i2c');

/** Imena pinova Pica (plus alias "GND") i dijelova koji imaju model, za provjeru tipfelera. */
const BOARD_PIN_NAMES = new Set([...PICO_PINS.map((p) => p.name), 'GND']);
const PART_PINS: Record<string, Set<string>> = {
  'wokwi-led': new Set(['A', 'C']),
  'wokwi-resistor': new Set(['1', '2']),
  'wokwi-pushbutton': new Set(['1.l', '1.r', '2.l', '2.r']),
  'wokwi-ds18b20': new Set(['GND', 'DQ', 'VCC']),
  'wokwi-microsd-card': new Set(['CD', 'DO', 'GND', 'SCK', 'VCC', 'DI', 'CS']),
  'wokwi-ds1307': new Set(['GND', '5V', 'SDA', 'SCL', 'SQW']),
};

export function gpioIndex(name: string): number | null {
  const m = /^GP(\d+)$/.exec(name);
  return m ? Number(m[1]) : null;
}

/** Multipleksiranje pinova RP2040: SPI kontroler kojem GPIO pripada. */
const spiOf = (gp: number) => (gp >> 3) & 1;
/** Multipleksiranje pinova RP2040: I2C kontroler kojem GPIO pripada. */
const i2cOf = (gp: number) => (gp >> 1) & 1;

/** Lokalno vrijeme računala s lokalnim poljima prepisanim u UTC polja (zadano za DS1307). */
function hostLocalAsUtc() {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
}
