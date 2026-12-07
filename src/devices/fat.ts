// FAT16 "superfloppy" volumeni (bez particijske tablice) nad pohranom blokova od 512 bajtova:
// formater čiji rezultat MicroPythonov VfsFat (FatFs) montira bez izmjena te čitač kojim
// računalo (stranica ili testovi) može izlistati i pročitati datoteke koje je MicroPython
// zapisao. Čiste funkcije, bez Node API-ja: ovo radi i u pregledniku.

export const SECTOR = 512;

/** Bilo što što sprema blokove od 512 bajtova po LBA. Neupisani blokovi čitaju se kao nule. */
export interface BlockStore {
  read(lba: number): Uint8Array;
  write(lba: number, data: Uint8Array): void;
}

export interface FatFile {
  /** Putanja u odnosu na korijen, npr. "mjerenja.csv" ili "logs/day1.txt". */
  name: string;
  size: number;
  data: Uint8Array;
}

const ROOT_ENTRIES = 512;
const RESERVED = 1;
const NUM_FATS = 2;
const MIN_FAT16_CLUSTERS = 4086; // FatFs: više od 4085 klastera, inače je FAT12
const MAX_FAT16_CLUSTERS = 65524; // FatFs: najviše 65525 - 1 iskoristivih klastera
const MAX_SECTORS_PER_CLUSTER = 128;

interface Layout {
  sectorsPerCluster: number;
  fatSectors: number;
  clusters: number;
}

function layoutFor(sectors: number): Layout | null {
  const rootSectors = (ROOT_ENTRIES * 32) / SECTOR;
  const candidates: Layout[] = [];
  for (let spc = 1; spc <= MAX_SECTORS_PER_CLUSTER; spc *= 2) {
    // FAT dovoljno velik za svaki klaster koji bi mogao postojati (mala precjena ne smeta).
    const maxClusters = Math.floor((sectors - RESERVED - rootSectors) / spc);
    const fatSectors = Math.ceil(((maxClusters + 2) * 2) / SECTOR);
    const clusters = Math.floor((sectors - RESERVED - NUM_FATS * fatSectors - rootSectors) / spc);
    if (clusters >= MIN_FAT16_CLUSTERS && clusters <= MAX_FAT16_CLUSTERS) {
      candidates.push({ sectorsPerCluster: spc, fatSectors, clusters });
    }
  }
  // Prednost ima broj klastera podalje od gornje granice FAT16 (kao što radi Windows),
  // a ako takvog nema, najmanja ispravna veličina klastera.
  return candidates.find((c) => c.clusters < 0x8000) ?? candidates[0] ?? null;
}

/** Može li u `sectors` blokova stati FAT16 volumen (otprilike od 2,1 MB do 4 GB). */
export function fat16Supported(sectors: number): boolean {
  return layoutFor(sectors) !== null;
}

function ascii(buf: Uint8Array, offset: number, text: string, length: number) {
  for (let i = 0; i < length; i++) buf[offset + i] = i < text.length ? text.charCodeAt(i) : 0x20;
}

/**
 * Zapiši prazan FAT16 volumen preko `sectors` blokova: boot sektor na LBA 0 (bez particijske
 * tablice), 2 FAT-a, 512 stavki korijena, oznaka volumena `label`. Zapisuju se samo blokovi
 * u kojima nečega ima, pa rijetka pohrana ostaje mala. Blokovi koje pohrana nikad nije
 * vidjela moraju se čitati kao nule (prazan FAT, prazan direktorij). Baca iznimku ako se
 * `sectors` ne može formatirati kao FAT16 (manje od ~4,1 MB ili više od ~4 GB).
 */
export function formatFat16(store: BlockStore, sectors: number, label = 'PICO-SIM', volumeId = 0x50494353) {
  const layout = layoutFor(sectors);
  if (!layout) throw new Error(`FAT16 cannot format ${sectors} sectors (${(sectors * SECTOR) / 2 ** 20} MB)`);
  const { sectorsPerCluster, fatSectors } = layout;
  const rootSectors = (ROOT_ENTRIES * 32) / SECTOR;

  const boot = new Uint8Array(SECTOR);
  const v = new DataView(boot.buffer);
  boot.set([0xeb, 0x3c, 0x90], 0); // skok
  ascii(boot, 3, 'MSDOS5.0', 8);
  v.setUint16(11, SECTOR, true); // bajtova po sektoru
  boot[13] = sectorsPerCluster;
  v.setUint16(14, RESERVED, true);
  boot[16] = NUM_FATS;
  v.setUint16(17, ROOT_ENTRIES, true);
  v.setUint16(19, sectors < 0x10000 ? sectors : 0, true); // ukupno sektora (16 bita)
  boot[21] = 0xf8; // medij: fiksni disk
  v.setUint16(22, fatSectors, true);
  v.setUint16(24, 63, true); // sektora po stazi
  v.setUint16(26, 255, true); // glave
  v.setUint32(28, 0, true); // skriveni sektori: nema ih, nema particijske tablice
  v.setUint32(32, sectors < 0x10000 ? 0 : sectors, true); // ukupno sektora (32 bita)
  boot[36] = 0x80; // broj pogona
  boot[38] = 0x29; // prošireni boot potpis
  v.setUint32(39, volumeId, true);
  ascii(boot, 43, label.toUpperCase().slice(0, 11), 11);
  ascii(boot, 54, 'FAT16', 8);
  boot[510] = 0x55;
  boot[511] = 0xaa;

  const zero = new Uint8Array(SECTOR);
  store.write(0, boot);
  // Očisti sve što koriste metapodaci volumena (za slučaj da je u pohrani bilo nešto drugo).
  for (let s = RESERVED; s < RESERVED + NUM_FATS * fatSectors + rootSectors; s++) store.write(s, zero);

  const fat0 = new Uint8Array(SECTOR);
  fat0.set([0xf8, 0xff, 0xff, 0xff]); // FAT[0] = medij, FAT[1] = uredno gašenje / bez grešaka
  for (let f = 0; f < NUM_FATS; f++) store.write(RESERVED + f * fatSectors, fat0);

  const root = new Uint8Array(SECTOR);
  ascii(root, 0, label.toUpperCase().slice(0, 11), 11);
  root[11] = 0x08; // stavka s oznakom volumena
  store.write(RESERVED + NUM_FATS * fatSectors, root);
}

interface Volume {
  store: BlockStore;
  spc: number;
  fatStart: number;
  rootStart: number;
  rootSectors: number;
  dataStart: number;
  clusters: number;
}

function openVolume(store: BlockStore): Volume | null {
  const boot = store.read(0);
  if (boot[510] !== 0x55 || boot[511] !== 0xaa) return null;
  const v = new DataView(boot.buffer, boot.byteOffset, SECTOR);
  const bps = v.getUint16(11, true);
  const spc = boot[13];
  const rsvd = v.getUint16(14, true);
  const nfats = boot[16];
  const rootEntries = v.getUint16(17, true);
  const total = v.getUint16(19, true) || v.getUint32(32, true);
  const fatSectors = v.getUint16(22, true);
  if (bps !== SECTOR || !spc || !rsvd || !nfats || !rootEntries || !fatSectors) return null; // nije FAT12/16
  const fatStart = rsvd;
  const rootStart = fatStart + nfats * fatSectors;
  const rootSectors = Math.ceil((rootEntries * 32) / SECTOR);
  const dataStart = rootStart + rootSectors;
  const clusters = Math.floor((total - dataStart) / spc);
  if (clusters < MIN_FAT16_CLUSTERS || clusters > MAX_FAT16_CLUSTERS) return null; // FAT12 ili FAT32
  return { store, spc, fatStart, rootStart, rootSectors, dataStart, clusters };
}

function fatEntry(vol: Volume, cluster: number): number {
  const offset = cluster * 2;
  const sector = vol.store.read(vol.fatStart + Math.floor(offset / SECTOR));
  const i = offset % SECTOR;
  return sector[i] | (sector[i + 1] << 8);
}

/** Sektori lanca klastera, redom (staje na lošoj vezi, petlji ili kraju lanca). */
function chainSectors(vol: Volume, first: number, maxBytes = Infinity): number[] {
  const sectors: number[] = [];
  const seen = new Set<number>();
  let cluster = first;
  while (cluster >= 2 && cluster < vol.clusters + 2 && !seen.has(cluster) && sectors.length * SECTOR < maxBytes) {
    seen.add(cluster);
    const lba = vol.dataStart + (cluster - 2) * vol.spc;
    for (let i = 0; i < vol.spc; i++) sectors.push(lba + i);
    cluster = fatEntry(vol, cluster);
  }
  return sectors;
}

function readSectors(vol: Volume, sectors: number[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i * SECTOR < size && i < sectors.length; i++) {
    const block = vol.store.read(sectors[i]);
    out.set(block.subarray(0, Math.min(SECTOR, size - i * SECTOR)), i * SECTOR);
  }
  return out;
}

interface DirEntry {
  name: string;
  isDir: boolean;
  cluster: number;
  size: number;
}

function sfnChecksum(entry: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < 11; i++) sum = (((sum & 1) << 7) + (sum >> 1) + entry[i]) & 0xff;
  return sum;
}

function shortName(e: Uint8Array): string {
  const text = (from: number, to: number) =>
    String.fromCharCode(...e.subarray(from, to))
      .replace(/ +$/, '');
  let base = text(0, 8);
  if (e[0] === 0x05) base = 'å' + base.slice(1); // 0x05 stoji umjesto početnog 0xE5
  let ext = text(8, 11);
  // Zastavice za mala slova (FatFs / Windows NT): 0x08 = osnovno ime, 0x10 = ekstenzija.
  if (e[12] & 0x08) base = base.toLowerCase();
  if (e[12] & 0x10) ext = ext.toLowerCase();
  return ext ? `${base}.${ext}` : base;
}

function readDir(vol: Volume, sectors: number[]): DirEntry[] {
  const entries: DirEntry[] = [];
  let lfnParts: string[] = [];
  let lfnChecksum = -1;
  for (const lba of sectors) {
    const block = vol.store.read(lba);
    for (let off = 0; off < SECTOR; off += 32) {
      const e = block.subarray(off, off + 32);
      if (e[0] === 0x00) return entries; // kraj direktorija
      if (e[0] === 0xe5) {
        lfnParts = [];
        continue; // obrisano
      }
      const attr = e[11];
      if ((attr & 0x3f) === 0x0f) {
        // Komad dugog imena datoteke: 13 UTF-16 znakova, komadi su spremljeni od zadnjeg prema prvom.
        const seq = e[0] & 0x1f;
        if (e[0] & 0x40) {
          lfnParts = [];
          lfnChecksum = e[13];
        }
        let piece = '';
        for (const [from, count] of [
          [1, 5],
          [14, 6],
          [28, 2],
        ]) {
          for (let k = 0; k < count; k++) {
            const c = e[from + 2 * k] | (e[from + 2 * k + 1] << 8);
            if (c === 0x0000 || c === 0xffff) break;
            piece += String.fromCharCode(c);
          }
        }
        lfnParts[seq - 1] = piece;
        continue;
      }
      const lfn = lfnParts.length && lfnChecksum === sfnChecksum(e) ? lfnParts.join('') : '';
      lfnParts = [];
      if (attr & 0x08) continue; // oznaka volumena
      const name = lfn || shortName(e);
      if (name === '.' || name === '..') continue;
      const v = new DataView(e.buffer, e.byteOffset, 32);
      entries.push({ name, isDir: !!(attr & 0x10), cluster: v.getUint16(26, true), size: v.getUint32(28, true) });
    }
  }
  return entries;
}

/**
 * Sve datoteke na FAT16 volumenu, sa sadržajem. Datoteke u poddirektorijima vraćaju se
 * kao "dir/name" (do 4 razine duboko). Vraća [] ako u pohrani nema FAT16 volumena.
 */
export function listFiles(store: BlockStore): FatFile[] {
  const vol = openVolume(store);
  if (!vol) return [];
  const files: FatFile[] = [];
  const walk = (sectors: number[], prefix: string, depth: number) => {
    for (const entry of readDir(vol, sectors)) {
      if (entry.isDir) {
        if (depth < 4 && entry.cluster >= 2) walk(chainSectors(vol, entry.cluster), `${prefix}${entry.name}/`, depth + 1);
      } else {
        const data = readSectors(vol, chainSectors(vol, entry.cluster, entry.size), entry.size);
        files.push({ name: prefix + entry.name, size: entry.size, data });
      }
    }
  };
  const root = Array.from({ length: vol.rootSectors }, (_, i) => vol.rootStart + i);
  walk(root, '', 0);
  return files;
}
