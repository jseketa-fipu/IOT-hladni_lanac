// Izrađuje LittleFS sliku koju MicroPython montira na "/" i kopira je u flash memoriju.
// rp2040js ne emulira pisanje u flash memoriju dovoljno dobro da MicroPython sam formatira
// svoj prostor, pa se datoteke projekta upisuju u nju prije pokretanja (tako radi i Wokwi).

import createLittleFS from 'littlefs';
import type { ProjectFile } from './board.js';

const BLOCK_SIZE = 4096;
const FLASH_SIZE = 2 * 1024 * 1024;

/** Veličina datotečnog sustava na kraju flash memorije, iz MicroPythonova mpconfigboard.h. */
export const FS_BYTES = {
  RPI_PICO: 1408 * 1024,
  RPI_PICO_W: 848 * 1024,
} as const;
export type BoardKind = keyof typeof FS_BYTES;

export function boardKindFromFirmware(name: string): BoardKind {
  return name.startsWith('RPI_PICO_W') ? 'RPI_PICO_W' : 'RPI_PICO';
}

export async function writeFilesystem(
  flash: Uint8Array,
  kind: BoardKind,
  files: ProjectFile[],
  wasmBinary: ArrayBuffer | Uint8Array,
) {
  const fsBytes = FS_BYTES[kind];
  const blockCount = fsBytes / BLOCK_SIZE;
  const image = new Uint8Array(fsBytes).fill(0xff);

  const lfs = await createLittleFS({ wasmBinary });
  const heap = () => lfs.HEAPU8 as Uint8Array;

  const read = lfs.addFunction((_cfg: number, block: number, off: number, buf: number, size: number) => {
    const start = block * BLOCK_SIZE + off;
    heap().set(image.subarray(start, start + size), buf);
    return 0;
  }, 'iiiiii');
  const prog = lfs.addFunction((_cfg: number, block: number, off: number, buf: number, size: number) => {
    image.set(heap().subarray(buf, buf + size), block * BLOCK_SIZE + off);
    return 0;
  }, 'iiiiii');
  const erase = lfs.addFunction((_cfg: number, block: number) => {
    image.fill(0xff, block * BLOCK_SIZE, (block + 1) * BLOCK_SIZE);
    return 0;
  }, 'iii');
  const sync = lfs.addFunction(() => 0, 'ii');

  // Izrada za wasm ne izvozi malloc, pa sadržaj datoteke ulazi kao string (kopira se na stog).
  const writeFile = lfs.cwrap('lfs_write_file', null, ['number', 'string', 'string', 'number']);
  const config = lfs._new_lfs_config(read, prog, erase, sync, blockCount, BLOCK_SIZE);
  const fs = lfs._new_lfs();
  check(lfs._lfs_format(fs, config), 'format');
  check(lfs._lfs_mount(fs, config), 'mount');

  const encoder = new TextEncoder();
  for (const file of files) {
    writeFile(fs, file.name, file.content, encoder.encode(file.content).length);
  }

  check(lfs._lfs_unmount(fs), 'unmount');
  lfs._free(fs);
  lfs._free(config);

  flash.set(image, FLASH_SIZE - fsBytes);
}

function check(result: number, op: string) {
  if (result < 0) throw new Error(`littlefs ${op} failed: ${result}`);
}
