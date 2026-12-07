// Simulirani Raspberry Pi Pico na kojem radi pravi MicroPython firmware.
// Radi u pregledniku i u Nodeu (koristi ga test bez preglednika).

import { ConsoleLogger, GPIOPin, LogLevel, Simulator, USBCDC } from 'rp2040js';
import { bootromB1 } from './bootrom.js';
import { type BoardKind, writeFilesystem } from './fs.js';

const FLASH_START = 0x10000000;
const UF2_MAGIC0 = 0x0a324655;
const UF2_MAGIC1 = 0x9e5d5157;
const UF2_FLAG_NOT_MAIN_FLASH = 0x1;
const CYCLE_NS = 1e9 / 125e6; // 125 MHz, kao na pravom Picu

const BOOT_PY = ['# added by pico-sim: wait for the serial monitor', 'import time', 'time.sleep_ms(50)', ''].join('\n');

export interface ProjectFile {
  name: string;
  content: string;
}

/** Kopira svaki UF2 blok u emuliranu flash memoriju. */
export function loadUF2(image: Uint8Array, flash: Uint8Array) {
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  for (let off = 0; off + 512 <= image.length; off += 512) {
    if (view.getUint32(off, true) !== UF2_MAGIC0 || view.getUint32(off + 4, true) !== UF2_MAGIC1) {
      throw new Error(`Not a UF2 block at offset ${off}`);
    }
    const flags = view.getUint32(off + 8, true);
    if (flags & UF2_FLAG_NOT_MAIN_FLASH) continue;
    const address = view.getUint32(off + 12, true);
    const size = view.getUint32(off + 16, true);
    flash.set(image.subarray(off + 32, off + 32 + size), address - FLASH_START);
  }
}

/** Učitava firmware u emuliranu flash memoriju: UF2 datoteku ili sam sadržaj flash memorije. */
export function loadFirmware(image: Uint8Array, flash: Uint8Array) {
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  if (image.length >= 8 && view.getUint32(0, true) === UF2_MAGIC0 && view.getUint32(4, true) === UF2_MAGIC1) {
    loadUF2(image, flash);
  } else {
    flash.set(image);
  }
}

export class Board {
  readonly sim = new Simulator();
  readonly mcu = this.sim.rp2040;
  readonly cdc: USBCDC;

  /** Poziva se za svaki dio teksta koji MicroPython ispiše preko USB serijske veze. */
  onSerial: (text: string) => void = () => {};
  /** Postignut broj simuliranih sekundi u stvarnoj sekundi (izglađeno). 1 = stvarno vrijeme. */
  speed = 0;
  private scale = 1;

  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private realStartMs = 0;
  private simStartNs = 0;
  private lastTickMs = 0;
  private txQueue: number[] = [];
  private decoder = new TextDecoder();
  private received = '';
  private waiters: { text: string; from: number; resolve: () => void }[] = [];
  private connectedResolve!: () => void;
  readonly connected = new Promise<void>((r) => (this.connectedResolve = r));

  constructor(firmware: Uint8Array) {
    this.mcu.loadBootrom(bootromB1);
    this.mcu.logger = new ConsoleLogger(LogLevel.Error);
    loadFirmware(firmware, this.mcu.flash);

    this.cdc = new USBCDC(this.mcu.usbCtrl);
    this.cdc.onDeviceConnected = () => this.connectedResolve();
    this.cdc.onSerialData = (bytes) => {
      const text = this.decoder.decode(bytes, { stream: true });
      this.received += text;
      this.onSerial(text);
      this.waiters = this.waiters.filter((w) => {
        if (this.received.indexOf(w.text, w.from) < 0) return true;
        w.resolve();
        return false;
      });
    };

    // Na ulaze još ništa nije spojeno: neka čitaju visoku razinu, kao da imaju pull-up.
    for (const pin of this.mcu.gpio) pin.setInputValue(true);
    this.mcu.core.PC = FLASH_START;
  }

  /**
   * Upisuje MicroPython i datoteke projekta u flash memoriju, spremno za pokretanje.
   * Pri pokretanju MicroPython montira datotečni sustav i izvršava main.py, kao tipka za
   * pokretanje u Wokwiju.
   */
  static async create(firmware: Uint8Array, kind: BoardKind, files: ProjectFile[], littlefsWasm: ArrayBuffer | Uint8Array) {
    const board = new Board(firmware);
    // MicroPython odbacuje ispise nastale prije uspostave USB serijske veze (~18 ms nakon
    // pokretanja), kao pravi Pico bez spojenog terminala. Wokwi ih prikazuje sve, pa emulirano
    // računalo dobiva vremena za spajanje prije nego što krene main.py, osim ako projekt ima
    // boot.py.
    const withBoot = files.some((f) => f.name === 'boot.py')
      ? files
      : [{ name: 'boot.py', content: BOOT_PY }, ...files];
    await writeFilesystem(board.mcu.flash, kind, withBoot, littlefsWasm);
    return board;
  }

  pin(n: number): GPIOPin {
    return this.mcu.gpio[n];
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.realStartMs = performance.now();
    this.simStartNs = this.sim.clock.nanos;
    this.speed = this.scale; // pretpostavka: tražena brzina, dok se ne izmjeri drukčije
    this.lastTickMs = 0;
    this.tick();
  }

  /**
   * Tražena brzina pri radu u stvarnom vremenu: 1 = stvarno vrijeme, 10 = deset simuliranih
   * sekundi u jednoj stvarnoj. Na program i simulirano vrijeme to ne utječe; mijenja se samo
   * brzina kojom simulirano vrijeme prolazi na zaslonu. Ako računalo ne stiže, `speed`
   * pokazuje stvarno postignutu brzinu.
   */
  get timeScale() {
    return this.scale;
  }
  set timeScale(value: number) {
    if (!(value > 0)) throw new Error('timeScale must be > 0');
    // Ponovno usidri mjerenje, da promjena vrijedi odsad, bez skoka u simuliranom vremenu.
    this.realStartMs = performance.now();
    this.simStartNs = this.sim.clock.nanos;
    this.scale = value;
    this.speed = value;
  }

  stop() {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Stavlja bajtove u red za USB serijski ulaz pločice. */
  send(data: string | Uint8Array) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    for (const b of bytes) this.txQueue.push(b);
  }

  /** Ispunjava se kad se `text` pojavi u serijskom ispisu nakon trenutne točke. */
  waitFor(text: string, timeoutMs = 20000): Promise<void> {
    const from = this.received.length;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Timed out waiting for ${JSON.stringify(text)}`)), timeoutMs);
      this.waiters.push({ text, from, resolve: () => (clearTimeout(t), resolve()) });
    });
  }

  private flushTx() {
    const fifo = this.cdc.txFIFO;
    // rp2040js >= 1.4.3 zadržava zahtjev pločice za čitanje dok ne stigne bajt, kao pravo računalo.
    while (this.txQueue.length && !fifo.full) this.cdc.sendSerialByte(this.txQueue.shift()!);
  }

  /**
   * Izvršava CPU dok simulirano vrijeme ne sustigne stvarno.
   * rp2040js sam po sebi radi najbrže što može i preskače spavanja,
   * pa bi bez ovoga sleep_ms(500) prošao u trenu.
   * Emulator u V8 postiže ~20 MIPS; dok program spava, jezgra čeka
   * (WFE), a sat skače ravno na sljedeći alarm timera.
   */
  private tick = () => {
    if (!this.running) return;
    const clock = this.sim.clock;
    const now = performance.now();
    const budgetEnd = now + 15; // da stranica ostane odzivna
    const targetNs = this.simStartNs + (now - this.realStartMs) * 1e6 * this.scale;
    const sliceStartNs = clock.nanos;

    while (this.running && clock.nanos < targetNs) {
      this.advance(targetNs, 20000);
      if (performance.now() > budgetEnd) break;
    }

    // Ako je emulacija sporija od tražene, ne pokušavaj je vječno sustizati:
    // pusti simulirano vrijeme da zaostane i umjesto toga prijavi postignutu brzinu.
    if (targetNs - clock.nanos > 100e6 * this.scale) {
      this.realStartMs = now;
      this.simStartNs = clock.nanos;
    }
    if (this.lastTickMs) {
      const wallMs = now - this.lastTickMs;
      const simMs = (clock.nanos - sliceStartNs) / 1e6;
      // Izglađuje kroz otprilike pola sekunde stvarnog vremena, ma koliko često se tick izvodio.
      const alpha = 1 - Math.exp(-wallMs / 500);
      if (wallMs > 0) this.speed += alpha * (simMs / wallMs - this.speed);
    }
    this.lastTickMs = now;

    this.timer = setTimeout(this.tick, 4);
  };

  /** Izvršava najviše `maxSteps` instrukcija/skokova u mirovanju, ne prelazeći `targetNs`. */
  private advance(targetNs: number, maxSteps: number) {
    const { core } = this.mcu;
    const clock = this.sim.clock;
    this.flushTx();
    for (let i = 0; i < maxSteps && clock.nanos < targetNs; i++) {
      if (core.waiting) {
        const next = clock.nanosToNextAlarm;
        const remaining = targetNs - clock.nanos;
        clock.tick(next > 0 ? Math.min(next, remaining) : remaining);
      } else {
        clock.tick(core.executeInstruction() * CYCLE_NS);
      }
    }
  }

  // ---------- ubrzani API za automatske testove (bez praćenja stvarnog vremena) ----------

  /** Simulirano vrijeme u milisekundama od uključenja. */
  get simMs() {
    return this.sim.clock.nanos / 1e6;
  }

  /** Sve što je MicroPython dosad ispisao. */
  get output() {
    return this.received;
  }

  /** Izvršava `ms` simuliranog vremena najbrže što računalo može. Ne miješati sa start(). */
  runFor(ms: number) {
    const target = this.sim.clock.nanos + ms * 1e6;
    while (this.sim.clock.nanos < target) this.advance(target, 50000);
  }

  /**
   * Izvršava dok `done()` ne vrati true (provjerava se svakih `stepMs` simuliranog vremena)
   * ili dok ne prođe `maxMs`. Vraća je li uvjet ispunjen.
   */
  runUntil(done: () => boolean, maxMs: number, stepMs = 1): boolean {
    const end = this.sim.clock.nanos + maxMs * 1e6;
    while (!done()) {
      if (this.sim.clock.nanos >= end) return false;
      this.runFor(stepMs);
    }
    return true;
  }

  /** Izvršava dok se `text` ne pojavi u novom ispisu; baca iznimku ako istekne vrijeme. */
  runUntilOutput(text: string, maxMs: number): void {
    const from = this.received.length;
    if (!this.runUntil(() => this.received.indexOf(text, from) >= 0, maxMs, 5)) {
      throw new Error(`"${text}" not printed within ${maxMs} ms of simulated time`);
    }
  }
}
