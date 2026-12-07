// DS1307, sat stvarnog vremena na I2C (adresa 0x68), koji teče po SIMULIRANOM vremenu.
//
// Registri (raspored iz datasheeta, BCD):
//   0x00 sekunde (bit 7 = CH, clock halt)   0x04 dan u mjesecu 1-31
//   0x01 minute                             0x05 mjesec 1-12
//   0x02 sati (bit 6 = 12h način, bit 5 PM) 0x06 godina 00-99 (= 2000-2099)
//   0x03 dan u tjednu 1-7                   0x07 kontrolni (sprema se, bez pravokutnog signala)
//   0x08-0x3F 56 bajtova RAM-a s baterijskim napajanjem
// Upis prvim bajtom postavlja pokazivač registra, a ostale bajtove upisuje od tog mjesta;
// čitanje vraća bajtove od pokazivača. Pokazivač se sam povećava i prelazi 0x3F -> 0x00.
// Registri vremena upisani u transakciji počinju vrijediti kad ona završi (STOP ili
// ponovljeni START) i od tog trenutka iznova broje sekunde. Čitanja vide snimku uzetu na
// početku čitanja, pa čitanje više bajtova nikad nije razlomljeno preko granice sekunde.
//
// Sat je JS Date čija UTC polja JESU polja sata (bez vremenskih zona), a broji se iz
// board.sim.clock.nanos, pa u testovima s premotavanjem vrijeme teče simuliranom brzinom.
//
// Do istog koda uređaja vode dva puta:
//  * I2C periferija RP2040 (RPI2C callbackovi): readfrom/writeto/readfrom_mem/...
//  * uređaj na razini pinova (bit-bang) na SDA/SCL GPIO-ima. MicroPythonov rp2 port
//    upise duljine nula - a upravo to radi i2c.scan() - šalje bit-bang tehnikom preko
//    pinova kao običnih GPIO-a, pa bez ovoga scan() nikad ne bi vidio uređaj.
//
// Dijeljenje sabirnice s drugim uređajima: implementiraj `I2CTarget` i registriraj ga s
// `i2cBus(board, n, pins).add(target)`. Sabirnica drži RPI2C callbackove i dekoder
// pinova te svaku transakciju usmjerava po adresi (nepoznate adrese dobivaju NACK).
// Uređaj se uklanja s `bus.remove(target)`; kad ode zadnji, sabirnica vraća prethodne
// callbackove periferije i prestaje pratiti pinove.

import { type GPIOPin, GPIOPinState, I2CMode, type RPI2C } from 'rp2040js';
import type { Board } from '../board.js';

// ---------------------------------------------------------------- opća I2C sabirnica

/** Jedan uređaj na I2C sabirnici. Svaka metoda poziva se jednom po događaju na sabirnici. */
export interface I2CTarget {
  /** 7-bitna adresa. */
  readonly address: number;
  /** Adresa se poklopila (START + adresni bajt). Vrati true za ACK. */
  connect(mode: I2CMode): boolean;
  /** Master je upisao bajt. Vrati true za ACK. */
  write(value: number): boolean;
  /** Master čita bajt. */
  read(): number;
  /** Transakcija je završila: STOP ili ponovljeni START (slijedi novi connect()). */
  end(): void;
}

const FUNCTION_SIO = 5;
const R_TX_EMPTY = 1 << 4;

/**
 * Zaobilazi nedostatak u rp2040js: NACK izaziva abort i prazni TX FIFO, ali nikad ne
 * podiže prekid TX_EMPTY (koji na pravom hardveru ovisi o razini). pico-sdk čeka TX_EMPTY
 * prije nego pogleda abort, pa je svaki NACK postajao ETIMEDOUT i ostavljao zaostalu
 * abort zastavicu zbog koje je SLJEDEĆI prijenos padao s EIO. Kad se TX_EMPTY podigne,
 * NACK daje EIO kao na pravom Picu, a sljedeći prijenos je čist.
 */
function raiseTxEmpty(p: RPI2C) {
  (p as unknown as { setInterrupts(mask: number): void }).setInterrupts(R_TX_EMPTY);
}

/** Usmjerava jednu I2C sabirnicu RP2040 (hardverska periferija + bit-bang pinovi) uređajima. */
export class I2CBus {
  private readonly targets = new Set<I2CTarget>();
  private current: I2CTarget | null = null;
  private saved: Pick<RPI2C, 'onStart' | 'onConnect' | 'onWriteByte' | 'onReadByte' | 'onStop'> | null = null;
  private unlisten: (() => void)[] = [];
  private readonly sda: GPIOPin;
  private readonly scl: GPIOPin;

  // Stanje uređaja na razini pinova
  private sdaLevel = true;
  private sclLevel = true;
  private drivingLow = false;
  private phase: 'idle' | 'addr' | 'addrAck' | 'rx' | 'rxAck' | 'tx' | 'txAck' = 'idle';
  private bits = 0;
  private shift = 0;
  private reading = false;
  private acked = false;
  private masterAck = false;

  constructor(
    private readonly board: Board,
    readonly peripheral: RPI2C,
    pins: { sda: number; scl: number },
  ) {
    this.sda = board.pin(pins.sda);
    this.scl = board.pin(pins.scl);
  }

  add(target: I2CTarget) {
    if (this.targets.size === 0) this.install();
    this.targets.add(target);
  }

  remove(target: I2CTarget) {
    if (!this.targets.delete(target)) return;
    if (this.current === target) this.current = null;
    if (this.targets.size === 0) this.uninstall();
  }

  private find(address: number) {
    for (const t of this.targets) if (t.address === address) return t;
    return null;
  }

  private endCurrent() {
    const t = this.current;
    this.current = null;
    t?.end();
  }

  private install() {
    const p = this.peripheral;
    this.saved = { onStart: p.onStart, onConnect: p.onConnect, onWriteByte: p.onWriteByte, onReadByte: p.onReadByte, onStop: p.onStop };
    p.onStart = () => {
      this.endCurrent(); // ponovljeni START završava prethodni prijenos
      p.completeStart();
    };
    p.onConnect = (address, mode) => {
      const t = this.find(address);
      const ack = !!t && t.connect(mode);
      this.current = ack ? t : null;
      p.completeConnect(ack);
      if (!ack) raiseTxEmpty(p);
    };
    p.onWriteByte = (value) => {
      const ack = this.current ? this.current.write(value) : false;
      p.completeWrite(ack);
      if (!ack) raiseTxEmpty(p);
    };
    p.onReadByte = () => p.completeRead(this.current ? this.current.read() & 0xff : 0xff);
    p.onStop = () => {
      this.endCurrent();
      p.completeStop();
    };

    this.sdaLevel = this.lineLevel(this.sda);
    this.sclLevel = this.lineLevel(this.scl);
    this.unlisten = [this.sda.addListener(this.onPins), this.scl.addListener(this.onPins)];
  }

  private uninstall() {
    if (this.saved) Object.assign(this.peripheral, this.saved);
    this.saved = null;
    for (const u of this.unlisten) u();
    this.unlisten = [];
    this.resetPins();
  }

  // ---------- uređaj na razini pinova (bit-bang) ----------

  /** Open-drain linija s pull-upom: nisko samo kad je mikrokontroler pogoni nisko (ili mi, za SDA). */
  private lineLevel(pin: GPIOPin) {
    return pin.value !== GPIOPinState.Low && !(pin === this.sda && this.drivingLow);
  }

  private driveSda(low: boolean) {
    if (this.drivingLow === low) return;
    this.drivingLow = low;
    this.sdaLevel = this.lineLevel(this.sda);
    this.sda.setInputValue(this.sdaLevel);
  }

  private resetPins() {
    if (this.phase !== 'idle') this.endCurrent(); // prekinut bit-bang prijenos
    this.phase = 'idle';
    this.driveSda(false);
    this.sda.setInputValue(true);
  }

  private onPins = () => {
    if (this.sda.functionSelect !== FUNCTION_SIO || this.scl.functionSelect !== FUNCTION_SIO) {
      // Pinovi su vraćeni I2C periferiji (ili nekom drugom): zaboravi bit-bang stanje.
      if (this.phase !== 'idle' || this.drivingLow) this.resetPins();
      this.sdaLevel = this.sclLevel = true;
      return;
    }
    const sda = this.lineLevel(this.sda);
    const scl = this.lineLevel(this.scl);
    const sdaChanged = sda !== this.sdaLevel;
    const sclChanged = scl !== this.sclLevel;
    this.sdaLevel = sda;
    this.sclLevel = scl;
    // Ono što mikrokontroler čita natrag na SDA (SCL se nikad ne rasteže: ulaz mu ostaje visoko).
    this.sda.setInputValue(sda);

    if (sdaChanged && scl && !sclChanged) {
      if (!sda) this.startCondition();
      else this.stopCondition();
      return;
    }
    if (sclChanged) {
      if (scl) this.sclRise(sda);
      else this.sclFall();
    }
  };

  private startCondition() {
    if (this.phase !== 'idle') this.endCurrent(); // ponovljeni START
    this.driveSda(false);
    this.phase = 'addr';
    this.bits = 0;
    this.shift = 0;
  }

  private stopCondition() {
    this.driveSda(false);
    this.endCurrent();
    this.phase = 'idle';
  }

  private sclRise(sda: boolean) {
    switch (this.phase) {
      case 'addr':
      case 'rx':
        if (this.bits < 8) {
          this.shift = ((this.shift << 1) | (sda ? 1 : 0)) & 0xff;
          this.bits++;
        }
        break;
      case 'txAck':
        this.masterAck = !sda;
        break;
    }
  }

  private sclFall() {
    switch (this.phase) {
      case 'addr':
        if (this.bits < 8) return;
        {
          const address = this.shift >> 1;
          this.reading = !!(this.shift & 1);
          const t = this.find(address);
          this.acked = !!t && t.connect(this.reading ? I2CMode.Read : I2CMode.Write);
          this.current = this.acked ? t : null;
          this.phase = 'addrAck';
          this.driveSda(this.acked);
        }
        return;
      case 'rx':
        if (this.bits < 8) return;
        this.acked = this.current ? this.current.write(this.shift) : false;
        this.phase = 'rxAck';
        this.driveSda(this.acked);
        return;
      case 'addrAck':
      case 'rxAck':
        // Kraj ACK takta: otpusti SDA, zatim šalji ili primaj sljedeći bajt.
        this.driveSda(false);
        if (!this.acked) {
          this.phase = 'idle';
          this.endCurrent();
        } else if (this.reading) {
          this.loadTx();
        } else {
          this.phase = 'rx';
          this.bits = 0;
          this.shift = 0;
        }
        return;
      case 'tx':
        this.bits++;
        if (this.bits < 8) {
          this.driveSda(!((this.shift << this.bits) & 0x80));
        } else {
          this.driveSda(false);
          this.phase = 'txAck';
          this.masterAck = false;
        }
        return;
      case 'txAck':
        if (this.masterAck) {
          this.loadTx();
        } else {
          this.phase = 'idle'; // master je poslao NACK: slijedi STOP
        }
        return;
    }
  }

  private loadTx() {
    this.shift = this.current ? this.current.read() & 0xff : 0xff;
    this.bits = 0;
    this.phase = 'tx';
    this.driveSda(!(this.shift & 0x80));
  }
}

const buses = new WeakMap<RPI2C, I2CBus>();

/**
 * Zajednički usmjerivač za I2C sabirnicu `n` pločice `board`. Pinovi su SDA/SCL GPIO-i
 * za bit-bang put (zadano GP8/GP9 za sabirnicu 0, po planu grupe; GP6/GP7 za sabirnicu 1).
 * Vrijede pinovi prvog pozivatelja.
 */
export function i2cBus(board: Board, n: 0 | 1, pins?: { sda: number; scl: number }): I2CBus {
  const peripheral = board.mcu.i2c[n];
  let bus = buses.get(peripheral);
  if (!bus) {
    bus = new I2CBus(board, peripheral, pins ?? (n === 0 ? { sda: 8, scl: 9 } : { sda: 6, scl: 7 }));
    buses.set(peripheral, bus);
  }
  return bus;
}

// ---------------------------------------------------------------- DS1307

const DAY_MS = 86400000;
const bcd = (n: number) => ((Math.floor(n / 10) << 4) | n % 10) & 0xff;
const unbcd = (b: number) => (b >> 4) * 10 + (b & 0x0f);

export interface DS1307Options {
  /** Na koju je I2C periferiju RP2040 čip spojen. */
  i2c: 0 | 1;
  /**
   * Početno vrijeme sata: Date čija su UTC polja polja sata.
   * Zadano: trenutno lokalno vrijeme računala, s lokalnim poljima prepisanim u UTC polja.
   */
  start?: Date;
  /** GPIO-i za bit-bang put (i2c.scan()). Zadano GP8/GP9 na sabirnici 0, GP6/GP7 na sabirnici 1. */
  pins?: { sda: number; scl: number };
}

/**
 * DS1307 sat na adresi 0x68.
 * Dan u tjednu: setTime() i zadani početak postavljaju ga po ISO-u (ponedjeljak = 1 ...
 * nedjelja = 7); program može upisati bilo koju vrijednost 1-7, koja se zatim u svaku
 * ponoć poveća za jedan.
 * Stanje nakon uključenja: sat radi (CH = 0), kontrolni registar 0x03, RAM sav na nuli.
 */
export class DS1307 implements I2CTarget {
  readonly address = 0x68;

  private readonly bus: I2CBus;
  private epochMs: number; // vrijeme sata (UTC polja) u trenutku `baseNs`
  private baseNs: number;
  private halted = false;
  private mode12 = false;
  private dowOffset = 0; // dan u tjednu = ((redni broj dana + dowOffset) mod 7) + 1
  private control = 0x03;
  private readonly ram = new Uint8Array(56);

  // Stanje transakcije
  private pointer = 0;
  private firstWrite = false;
  private snapshot: Uint8Array = new Uint8Array(7);
  private timeDirty = false;

  constructor(
    private readonly board: Board,
    options: DS1307Options,
  ) {
    let start = options.start;
    if (!start) {
      const d = new Date();
      start = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()));
    }
    this.epochMs = 0;
    this.baseNs = 0;
    this.setTime(start);
    this.bus = i2cBus(board, options.i2c, options.pins);
    this.bus.add(this);
  }

  /** Trenutno vrijeme sata (UTC polja = polja sata), uključujući milisekunde. */
  now(): Date {
    return new Date(this.nowMs());
  }

  /** Postavi sat s računala; od tog trenutka nastavlja raditi (ili ostaje zaustavljen). */
  setTime(date: Date): void {
    const ms = date.getTime();
    if (Number.isNaN(ms)) throw new RangeError('DS1307.setTime: invalid Date');
    const year = date.getUTCFullYear();
    if (year < 2000 || year > 2099) throw new RangeError(`DS1307 holds years 2000-2099, got ${year}`);
    this.epochMs = ms;
    this.baseNs = this.board.sim.clock.nanos;
    const isoDow = ((date.getUTCDay() + 6) % 7) + 1;
    this.setWeekday(ms, isoDow);
  }

  /** Odspoji se sa sabirnice. */
  detach(): void {
    this.bus.remove(this);
  }

  // ---------- mjerenje vremena ----------

  private nowMs() {
    if (this.halted) return this.epochMs;
    const ms = this.epochMs + Math.floor((this.board.sim.clock.nanos - this.baseNs) / 1e6);
    const d = new Date(ms);
    if (d.getUTCFullYear() <= 2099) return ms;
    // Dvoznamenkasta godina čipa prelazi 99 -> 00: nastavi od 2000. uz isti dan u tjednu.
    const dow = this.weekday(ms);
    d.setUTCFullYear(d.getUTCFullYear() - 100);
    this.epochMs -= ms - d.getTime();
    this.setWeekday(d.getTime(), dow);
    return d.getTime();
  }

  private setWeekday(ms: number, dow: number) {
    const day = Math.floor(ms / DAY_MS);
    this.dowOffset = (((dow - 1 - day) % 7) + 7) % 7;
  }

  private weekday(ms: number) {
    return ((((Math.floor(ms / DAY_MS) + this.dowOffset) % 7) + 7) % 7) + 1;
  }

  private timeRegisters(): Uint8Array {
    const ms = this.nowMs();
    const d = new Date(ms);
    const h = d.getUTCHours();
    const hours = this.mode12 ? 0x40 | (h >= 12 ? 0x20 : 0) | bcd(h % 12 || 12) : bcd(h);
    return Uint8Array.of(
      (this.halted ? 0x80 : 0) | bcd(d.getUTCSeconds()),
      bcd(d.getUTCMinutes()),
      hours,
      this.weekday(ms),
      bcd(d.getUTCDate()),
      bcd(d.getUTCMonth() + 1),
      bcd(d.getUTCFullYear() - 2000),
    );
  }

  /** Primijeni registre vremena koje je upisao program: brojenje kreće iznova od sada. */
  private commitTime() {
    const r = this.snapshot;
    const hr = r[2];
    let hour: number;
    if (hr & 0x40) {
      this.mode12 = true;
      hour = (unbcd(hr & 0x1f) % 12) + (hr & 0x20 ? 12 : 0);
    } else {
      this.mode12 = false;
      hour = unbcd(hr & 0x3f);
    }
    // Vrijednosti izvan raspona (npr. 31. veljače) prelijevaju se, kao kod Date.UTC.
    const ms = Date.UTC(2000 + unbcd(r[6]), unbcd(r[5] & 0x1f) - 1, unbcd(r[4] & 0x3f), hour, unbcd(r[1] & 0x7f), unbcd(r[0] & 0x7f));
    this.epochMs = ms;
    this.baseNs = this.board.sim.clock.nanos;
    this.halted = !!(r[0] & 0x80);
    this.setWeekday(ms, (r[3] & 0x07) || 1);
  }

  // ---------- I2CTarget ----------

  connect(mode: I2CMode): boolean {
    this.snapshot = this.timeRegisters();
    this.timeDirty = false;
    this.firstWrite = mode === I2CMode.Write;
    return true;
  }

  write(value: number): boolean {
    if (this.firstWrite) {
      this.firstWrite = false;
      this.pointer = value & 0x3f;
      return true;
    }
    const p = this.pointer;
    if (p < 7) {
      this.snapshot[p] = value;
      this.timeDirty = true;
    } else if (p === 7) {
      this.control = value & 0x93;
    } else {
      this.ram[p - 8] = value;
    }
    this.pointer = (p + 1) & 0x3f;
    return true;
  }

  read(): number {
    const p = this.pointer;
    this.pointer = (p + 1) & 0x3f;
    if (p < 7) return this.snapshot[p];
    if (p === 7) return this.control;
    return this.ram[p - 8];
  }

  end(): void {
    if (this.timeDirty) this.commitTime();
    this.timeDirty = false;
    this.firstWrite = false;
  }
}
