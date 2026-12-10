// Zajedničke pomoćne funkcije za cjelovite scenarije (test/scenario-*.test.ts): pravi
// program na cijelom simuliranom sklopu, ubrzano, pri čemu se svaki redak serijskog ispisa
// i svaka promjena stanja LED bilježe zajedno sa simuliranim vremenom.
//
// Uskladi se s ispisom, nikad s fiksnim vremenskim pomacima: npr. `run.waitMeasurements(6)`
// pa tek onda `system.setTemperature(...)`. Model DS18B20 preuzima temperaturu na početku
// odnosno kraju pretvorbe, a to je ~9 s nakon ispisa retka [MJERENJE], pa promjena
// napravljena odmah nakon N-tog retka dolazi u očitanje N+1.
import assert from 'node:assert/strict';
import type { Board } from '../src/board.js';
import type { CircuitSystem, Diagram } from '../src/system.js';
import { type BootSystemOptions, bootSystem, projectDiagram } from './helpers.js';

export const utc = (y: number, mo: number, d: number, h: number, mi: number, s: number) =>
  new Date(Date.UTC(y, mo - 1, d, h, mi, s));

/** Kopija dijagrama projekta bez dijela `id` i njegovih žica (preslika funkcije iz system.test.ts). */
export function withoutPart(id: string, diagram = projectDiagram()): Diagram {
  return {
    parts: diagram.parts.filter((p) => p.id !== id),
    connections: diagram.connections.filter(([a, b]) => !a.startsWith(`${id}:`) && !b.startsWith(`${id}:`)),
  };
}

export interface Line {
  /** Simulirano vrijeme u ms kad je redak stigao preko USB serijske veze. */
  ms: number;
  text: string;
}

/** Jedan raščlanjeni redak "[MJERENJE] <time> | <t> C | <state>". */
export interface Measurement {
  ms: number;
  time: string;
  /** null za "greska" */
  temp: string | null;
  state: string;
}

const MEASUREMENT = /^\[MJERENJE\] (.+?) \| (?:(-?\d+\.\d\d) C|greska) \| (U_RASPONU|ODBROJAVANJE|ALARM)$/;

export class Run {
  readonly lines: Line[] = [];
  /** Svaka promjena stanja LED led1 sa simuliranim vremenom (počinje stanjem pri pokretanju). */
  readonly ledLog: { ms: number; on: boolean }[] = [];
  private partial = '';

  constructor(
    readonly board: Board,
    readonly system: CircuitSystem,
  ) {
    board.onSerial = (text) => {
      this.partial += text.replace(/\r/g, '');
      let nl: number;
      while ((nl = this.partial.indexOf('\n')) >= 0) {
        this.lines.push({ ms: board.simMs, text: this.partial.slice(0, nl) });
        this.partial = this.partial.slice(nl + 1);
      }
    };
    this.ledLog.push({ ms: board.simMs, on: system.leds.get('led1') ?? false });
    system.onChange((c) => {
      if (c.kind !== 'leds') return;
      const on = system.leds.get('led1') ?? false;
      if (on !== this.ledLog[this.ledLog.length - 1].on) this.ledLog.push({ ms: board.simMs, on });
    });
  }

  static async boot(options: BootSystemOptions = {}): Promise<Run> {
    const { board, system } = await bootSystem(options);
    return new Run(board, system);
  }

  get led(): boolean {
    return this.system.leds.get('led1') ?? false;
  }

  /** Retci teksta koji počinju s `prefix` (npr. "[ALARM] "), redom. */
  find(prefix: string, fromLine = 0): Line[] {
    return this.lines.slice(fromLine).filter((l) => l.text.startsWith(prefix));
  }

  measurements(fromLine = 0): Measurement[] {
    return this.find('[MJERENJE]', fromLine).map((l) => {
      const m = MEASUREMENT.exec(l.text);
      assert.ok(m, `unexpected measurement line: ${JSON.stringify(l.text)}`);
      return { ms: l.ms, time: m[1], temp: m[2] ?? null, state: m[3] };
    });
  }

  /** Izvodi dok program ne ispiše ukupno `n` redaka mjerenja. */
  waitMeasurements(n: number, maxMs = n * 10_000 + 10_000) {
    const ok = this.board.runUntil(() => this.find('[MJERENJE]').length >= n, maxMs, 5);
    assert.ok(ok, `only ${this.find('[MJERENJE]').length} of ${n} measurements within ${maxMs} ms\n${this.text()}`);
    this.board.runFor(20); // da se dovrši ostatak tog prolaza petlje
  }

  /** Izvodi dok se ne ispišu sve početne poruke (cijela inicijalizacija). */
  waitStarted() {
    this.board.runUntilOutput('[START] tipkalo', 10_000);
  }

  /** Datoteka s kartice kao tekst, ili null ako ne postoji. */
  card(name: string): string | null {
    const f = this.system.cardFiles('sd1').find((x) => x.name === name);
    return f ? new TextDecoder().decode(f.data) : null;
  }

  /** Cijeli ispis kao tekst (za poruke provjera). */
  text() {
    return this.board.output;
  }

  noTraceback() {
    assert.ok(!this.board.output.includes('Traceback'), this.board.output);
  }
}

/** '17.11.2026 10:00:01' + sekunde, u istom formatu (UTC polja = polja sata). */
export function addSeconds(time: string, s: number): string {
  const m = /^(\d\d)\.(\d\d)\.(\d{4}) (\d\d):(\d\d):(\d\d)$/.exec(time);
  assert.ok(m, `vrijeme nije u obliku DD.MM.GGGG HH:MM:SS: ${time}`);
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +m[6] + s));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** Redak CSV-a koji program zapisuje za redak mjerenja. */
export function csvRow(m: Measurement): string {
  return `${m.time},${m.temp ?? 'greska'},${m.state}`;
}
