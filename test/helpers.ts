// Zajedničke pomoćne funkcije za automatske testove: pokretanje pravog MicroPythona sa zadanim
// datotekama, u ubrzanom načinu (simulirano vrijeme teče onoliko brzo koliko računalo dopušta).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Board, type ProjectFile } from '../src/board.js';
import { boardKindFromFirmware } from '../src/fs.js';
import { CircuitSystem, type Diagram, type SystemOptions } from '../src/system.js';

export const ROOT = join(import.meta.dirname, '..');
export const FIRMWARE = 'RPI_PICO_W-20231227-v1.22.0.uf2';

/** Sve MicroPython datoteke stvarnog projekta (project/*.py). */
export function projectFiles(): ProjectFile[] {
  return readdirSync(join(ROOT, 'project'))
    .filter((name) => name.endsWith('.py'))
    .map((name) => ({ name, content: readFileSync(join(ROOT, 'project', name), 'utf8') }));
}

/** Pločica s MicroPythonom i datotekama `files`, još nepokrenuta (koristi board.runFor / runUntil). */
export async function bootBoard(files: ProjectFile[], firmware = FIRMWARE): Promise<Board> {
  const image = join(ROOT, 'public', 'firmware', firmware);
  // Firmware se preuzima, nije u repozitoriju (dohvaćaju ga npm run test:sim / sim / dev / build).
  if (!existsSync(image)) throw new Error(`firmware missing: ${image} (run npm run fetch-firmware)`);
  return Board.create(
    readFileSync(image),
    boardKindFromFirmware(firmware),
    files,
    readFileSync(join(ROOT, 'node_modules', 'littlefs', 'dist', 'littlefs.wasm')),
  );
}

/** Parsirani project/diagram.json. */
export function projectDiagram(): Diagram {
  return JSON.parse(readFileSync(join(ROOT, 'project', 'diagram.json'), 'utf8'));
}

/** Stalan početak sata za testove scenarija, da su izvođenja ponovljiva (UTC polja = polja sata). */
export const DEFAULT_RTC_START = new Date(Date.UTC(2026, 10, 17, 10, 0, 0));

export interface BootSystemOptions extends SystemOptions {
  /** Zamjenjuje project/diagram.json (npr. namjerno krivo spojenom inačicom). */
  diagram?: Diagram;
  /** Zamjenjuje project/*.py. */
  files?: ProjectFile[];
  firmware?: string;
}

/**
 * Stvarni projekt: MicroPython s project/*.py i dijelovima iz project/diagram.json
 * priključenima preko CircuitSystema. Nije pokrenut: upravlja se s board.runFor / runUntil.
 * Sat kreće od DEFAULT_RTC_START ako options.rtcTime ne kaže drukčije.
 */
export async function bootSystem(options: BootSystemOptions = {}): Promise<{ board: Board; system: CircuitSystem }> {
  const { diagram = projectDiagram(), files = projectFiles(), firmware = FIRMWARE, ...systemOptions } = options;
  const board = await bootBoard(files, firmware);
  const system = new CircuitSystem(diagram, board, { rtcTime: DEFAULT_RTC_START, ...systemOptions });
  return { board, system };
}
