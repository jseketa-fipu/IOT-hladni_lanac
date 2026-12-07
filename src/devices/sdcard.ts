// microSD kartica u SPI načinu (SDHC, CSD v2, blokovsko adresiranje) spojena na jedan od
// SPI kontrolera RP2040, s CS-om na običnom GPIO-u. Pisana prema sdcard.py iz micropython-liba
// (project/sdcard.py), pa je MicroPython može montirati s os.mount() kao FAT volumen.
// Kartica dolazi formatirana kao FAT16; računalo datoteke čita natrag s files()/readText().
//
// SPI je full duplex: bajt koji kartica vraća dok Pico šalje bajt N određen je prije
// nego što je bajt N stigao. Model drži izlazni red: svaki poslani bajt prvo uzme
// sljedeći MISO bajt iz reda (0xFF kad je prazan), a zatim se obradi, što može u red
// staviti odgovor (pa svaki odgovor počinje na bajtu nakon naredbe).
// Svaki bajt traje 8 perioda SPI takta simuliranog vremena, kao na pravoj sabirnici, pa
// DMA prijenosi drže TX i RX usklađenima.

import { GPIOPinState } from 'rp2040js';
import type { Board } from '../board.js';
import { type BlockStore, type FatFile, SECTOR, formatFat16, listFiles } from './fat.js';

export interface SDCardOptions {
  /** SPI kontroler: 0 (SCK GP2, MOSI GP3, MISO GP4 u ožičenju grupe) ili 1. */
  spi: 0 | 1;
  /** GPIO koji služi kao chip select (pogoni ga sdcard.py; kartica je odabrana dok je nisko). */
  csGpio: number;
  /** Veličina kartice u MB, od 3 do 4000 (raspon FAT16). Zadano 64. */
  sizeMB?: number;
}

const TOKEN_DATA = 0xfe;
const TOKEN_MULTI_WRITE = 0xfc;
const TOKEN_STOP_TRAN = 0xfd;
const DATA_ACCEPTED = 0xe5;

const R1_IDLE = 0x01;
const R1_ILLEGAL = 0x04;
const R1_ADDRESS_ERROR = 0x20;
const R1_PARAMETER_ERROR = 0x40;

type Mode =
  | { kind: 'command' } // čeka naredbe
  | { kind: 'readMulti'; lba: number } // CMD18: šalje blokove do CMD12
  | { kind: 'writeWait'; lba: number; multi: boolean } // CMD24/25: čeka data token
  | { kind: 'writeData'; lba: number; multi: boolean; buf: Uint8Array; pos: number }; // prima podatke + 2 CRC bajta

function crc7(bytes: ArrayLike<number>, n: number): number {
  let crc = 0;
  for (let i = 0; i < n; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) crc = ((crc << 1) ^ (0x12 * (crc >> 7))) & 0xff;
  }
  return crc;
}

/** Rijetka pohrana blokova od 512 bajtova: memoriju troše samo blokovi koji nisu sve nule. */
class SparseStore implements BlockStore {
  readonly blocks = new Map<number, Uint8Array>();
  read(lba: number): Uint8Array {
    const b = this.blocks.get(lba);
    return b ? b.slice() : new Uint8Array(SECTOR);
  }
  write(lba: number, data: Uint8Array) {
    if (data.every((x) => x === 0)) this.blocks.delete(lba);
    else this.blocks.set(lba, data.slice(0, SECTOR));
  }
}

export class SDCard {
  /** Broj sektora od 512 bajtova. */
  readonly sectors: number;
  /** Sadržaj kartice, blok po blok (neupisani blokovi čitaju se kao nule). */
  readonly store = new SparseStore();
  /** Broj posluženih podatkovnih naredbi, da se vidi kojim je putovima driver išao. */
  readonly stats = { cmd17: 0, cmd18: 0, cmd24: 0, cmd25: 0, blocksRead: 0, blocksWritten: 0 };
  /** Poziva se nakon svakog bloka koji Pico upiše (npr. za osvježavanje prikaza datoteka). */
  onWrite: (lba: number) => void = () => {};

  private readonly spi;
  private readonly unlisten: () => void;
  private readonly alarm;
  private pendingRx = 0xff;
  private inFlight = false;
  private present = true;
  private selected: boolean;
  private out: number[] = [];
  private outPos = 0;
  private cmd: number[] = [];
  private mode: Mode = { kind: 'command' };
  private idle = true; // SPI idle stanje dok ACMD41 ne završi inicijalizaciju
  private appCmd = false;

  constructor(
    private readonly board: Board,
    options: SDCardOptions,
  ) {
    const sizeMB = options.sizeMB ?? 64;
    if (!Number.isInteger(sizeMB) || sizeMB < 3 || sizeMB > 4000) {
      throw new Error(`SD card size must be a whole number of MB from 3 to 4000, not ${sizeMB}`);
    }
    this.sectors = sizeMB * 2048; // višekratnik od 1024 sektora, kako traži C_SIZE u CSD v2
    formatFat16(this.store, this.sectors);

    const cs = board.pin(options.csGpio);
    this.selected = cs.value === GPIOPinState.Low;
    this.unlisten = cs.addListener((state) => {
      const selected = state === GPIOPinState.Low;
      if (selected === this.selected) return;
      this.selected = selected;
      if (!selected) this.deselect();
    });

    this.spi = board.mcu.spi[options.spi];
    this.alarm = board.sim.clock.createAlarm(() => {
      this.inFlight = false;
      this.spi.completeTransmit(this.pendingRx);
    });
    this.spi.onTransmit = (value) => {
      this.pendingRx = this.transfer(value & 0xff);
      this.inFlight = true;
      const hz = this.spi.clockFrequency;
      this.alarm.schedule(hz > 0 ? (8 * 1e9) / hz : 1000);
    };
  }

  /** false = utor prazan: kartica nikad ne odgovara (MISO ostaje visoko), a sdcard.SDCard() baca OSError. */
  get inserted() {
    return this.present;
  }
  set inserted(value: boolean) {
    if (value === this.present) return;
    this.present = value;
    this.powerOn(); // izvađena ili umetnuta: u oba slučaja kartica kreće od uključenja
  }

  /** Sve datoteke na kartici, sa sadržajem ("dir/name" za datoteke u poddirektorijima). */
  files(): FatFile[] {
    return listFiles(this.store);
  }

  /**
   * Sadržaj datoteke kao UTF-8 tekst, ili null ako takve datoteke nema. Ako nema točnog
   * imena, traži se bez razlikovanja velikih i malih slova.
   */
  readText(name: string): string | null {
    const files = this.files();
    const file =
      files.find((f) => f.name === name) ?? files.find((f) => f.name.toLowerCase() === name.toLowerCase());
    return file ? new TextDecoder().decode(file.data) : null;
  }

  /** Obriši karticu i ponovno je formatiraj (prazan FAT16 volumen); stanje kao nakon uključenja. */
  reset() {
    this.store.blocks.clear();
    formatFat16(this.store, this.sectors);
    this.powerOn();
  }

  /** Odspoji se od pločice: prestani pratiti CS i odgovarati na SPI. */
  detach() {
    this.unlisten();
    this.alarm.cancel();
    const spi = this.spi;
    spi.onTransmit = () => spi.completeTransmit(0);
    if (this.inFlight) {
      // dovrši bajt koji je u prijenosu, inače bi SPI kontroler zauvijek ostao zauzet
      this.inFlight = false;
      spi.completeTransmit(0xff);
    }
  }

  // ---------- SPI protokol ----------

  private powerOn() {
    this.idle = true;
    this.appCmd = false;
    this.mode = { kind: 'command' };
    this.cmd = [];
    this.clearOut();
  }

  private deselect() {
    // Napola poslana naredba se gubi; upis koji čeka (CMD24 -> podaci) preživljava promjene CS-a.
    this.cmd = [];
    this.clearOut();
    if (this.mode.kind === 'readMulti') this.mode = { kind: 'command' };
  }

  private clearOut() {
    this.out = [];
    this.outPos = 0;
  }

  private queue(...bytes: number[]) {
    for (const b of bytes) this.out.push(b);
  }

  private queueBlock(lba: number) {
    this.queue(TOKEN_DATA, ...this.store.read(lba), 0xff, 0xff); // driver ne provjerava CRC16
    this.stats.blocksRead++;
  }

  private nextOut(): number {
    if (this.outPos >= this.out.length) {
      this.clearOut();
      const m = this.mode;
      if (m.kind === 'readMulti' && m.lba < this.sectors) {
        this.queueBlock(m.lba++);
      } else {
        return 0xff;
      }
    }
    return this.out[this.outPos++];
  }

  /** Jedan full-duplex bajt: vraća MISO za ovaj MOSI bajt. */
  private transfer(mosi: number): number {
    if (!this.present || !this.selected) return 0xff;
    const miso = this.nextOut();
    this.receive(mosi);
    return miso;
  }

  private receive(b: number) {
    const m = this.mode;
    if (m.kind === 'writeData') {
      if (m.pos < SECTOR) m.buf[m.pos] = b;
      m.pos++;
      if (m.pos === SECTOR + 2) {
        // stigli su podaci i oba CRC bajta: spremi, odgovori "data accepted" već na sljedećem bajtu
        this.store.write(m.lba, m.buf);
        this.stats.blocksWritten++;
        this.onWrite(m.lba);
        this.queue(DATA_ACCEPTED);
        this.mode = m.multi ? { kind: 'writeWait', lba: m.lba + 1, multi: true } : { kind: 'command' };
      }
      return;
    }
    if (m.kind === 'writeWait' && this.cmd.length === 0) {
      if (b === (m.multi ? TOKEN_MULTI_WRITE : TOKEN_DATA)) {
        if (m.lba >= this.sectors) {
          this.queue(0x0d); // data response "write error"; i dalje čekaj
          return;
        }
        this.mode = { kind: 'writeData', lba: m.lba, multi: m.multi, buf: new Uint8Array(SECTOR), pos: 0 };
        return;
      }
      if (m.multi && b === TOKEN_STOP_TRAN) {
        this.queue(0xff, 0x00); // jedan bajt, zatim busy jedan bajt dok traje "programiranje"
        this.mode = { kind: 'command' };
        return;
      }
      if ((b & 0xc0) !== 0x40) return; // 0xFF popuna dok se čeka token
      // naredba umjesto podataka: odustani od upisa i obradi je
      this.mode = { kind: 'command' };
    }

    if (this.cmd.length === 0 && (b & 0xc0) !== 0x40) return; // nije početni uzorak bitova naredbe
    this.cmd.push(b);
    if (this.cmd.length < 6) return;
    const [c0, a3, a2, a1, a0] = this.cmd;
    this.cmd = [];
    this.command(c0 & 0x3f, ((a3 << 24) | (a2 << 16) | (a1 << 8) | a0) >>> 0);
  }

  private command(index: number, arg: number) {
    // Svaka naredba prekida ono što je kartica slala (CMD12 zaustavlja CMD18 niz).
    this.clearOut();
    this.mode = { kind: 'command' };
    const r1 = this.idle ? R1_IDLE : 0;
    const respond = (...bytes: number[]) => this.queue(0xff, ...bytes); // jedan bajt Ncr, zatim odgovor

    if (this.appCmd) {
      this.appCmd = false;
      if (index === 41) {
        // ACMD41: inicijalizacija. Ova SDHC kartica traži da host podržava HCS (high capacity).
        if (arg & 0x40000000) this.idle = false;
        respond(this.idle ? R1_IDLE : 0);
      } else {
        respond(r1 | R1_ILLEGAL);
      }
      return;
    }

    const ready = !this.idle;
    switch (index) {
      case 0: // GO_IDLE_STATE
        this.powerOn();
        respond(R1_IDLE);
        return;
      case 8: // SEND_IF_COND: vrati raspon napona i check pattern
        respond(r1, 0x00, 0x00, (arg >> 8) & 0x0f, arg & 0xff);
        return;
      case 55: // APP_CMD
        this.appCmd = true;
        respond(r1);
        return;
      case 58: // READ_OCR: 3,2-3,4 V; bit 31 uključenje gotovo, bit 30 CCS (blokovsko adresiranje)
        respond(r1, ready ? 0xc0 : 0x40, 0xff, 0x80, 0x00);
        return;
      case 59: // CRC_ON_OFF
        respond(r1);
        return;
    }
    if (!ready) {
      respond(r1 | R1_ILLEGAL);
      return;
    }
    switch (index) {
      case 9: // SEND_CSD
        respond(0, TOKEN_DATA, ...this.csd(), 0xff, 0xff);
        return;
      case 10: // SEND_CID
        respond(0, TOKEN_DATA, ...this.cid(), 0xff, 0xff);
        return;
      case 12: // STOP_TRANSMISSION
        respond(0);
        return;
      case 13: // SEND_STATUS (R2)
        respond(0, 0);
        return;
      case 16: // SET_BLOCKLEN: SDHC blokovi uvijek imaju 512 bajtova
        respond(arg === SECTOR ? 0 : R1_PARAMETER_ERROR);
        return;
      case 17: // READ_SINGLE_BLOCK (arg = LBA, blokovsko adresiranje)
        if (arg >= this.sectors) return respond(R1_ADDRESS_ERROR);
        this.stats.cmd17++;
        respond(0);
        this.queueBlock(arg); // data token odmah nakon R1: driver ne čeka
        return;
      case 18: // READ_MULTIPLE_BLOCK: blokovi se stavljaju u red kako ih host čita
        if (arg >= this.sectors) return respond(R1_ADDRESS_ERROR);
        this.stats.cmd18++;
        respond(0);
        this.mode = { kind: 'readMulti', lba: arg };
        return;
      case 24: // WRITE_BLOCK
      case 25: // WRITE_MULTIPLE_BLOCK
        if (arg >= this.sectors) return respond(R1_ADDRESS_ERROR);
        this.stats[index === 24 ? 'cmd24' : 'cmd25']++;
        respond(0);
        this.mode = { kind: 'writeWait', lba: arg, multi: index === 25 };
        return;
      default:
        respond(R1_ILLEGAL);
    }
  }

  private csd(): number[] {
    const cSize = this.sectors / 1024 - 1; // kapacitet = (C_SIZE + 1) * 512 KB
    const csd = [
      0x40, // CSD struktura 2.0
      0x0e, // TAAC
      0x00, // NSAC
      0x32, // TRAN_SPEED: 25 MHz
      0x5b, // CCC
      0x59, // CCC, READ_BL_LEN = 9 (512 bajtova)
      0x00, // zastavice
      (cSize >> 16) & 0x3f,
      (cSize >> 8) & 0xff,
      cSize & 0xff,
      0x7f, // ERASE_BLK_EN, SECTOR_SIZE
      0x80, // SECTOR_SIZE, WP_GRP_SIZE
      0x0a, // R2W_FACTOR, WRITE_BL_LEN = 9
      0x40, // WRITE_BL_LEN, WRITE_BL_PARTIAL = 0
      0x00, // format datoteka, zaštita od pisanja isključena
      0,
    ];
    csd[15] = (crc7(csd, 15) << 1) | 1;
    return csd;
  }

  private cid(): number[] {
    const cid = [0x00, 0x50, 0x53, 0x50, 0x49, 0x43, 0x4f, 0x53, 0x10, 0x00, 0x00, 0x00, 0x01, 0x01, 0x8a, 0];
    cid[15] = (crc7(cid, 15) << 1) | 1;
    return cid;
  }
}
