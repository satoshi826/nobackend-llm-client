// Renders the test scenes with the CPU reference (src/lib/pathtracer/cpu), on every core, and compares them with the
// Mitsuba references. It writes out/cpu/<scene>.f32 (r, g, b, a as float32) and out/cpu/results.json.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/cpu.ts [--samples 256] [scene ...]
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { CpuResult } from '../../src/lib/pathtracer/cpu/render.ts';
import type { RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { centreMean, compare, reference, REFERENCE_OPTIONS, SCENE_NAMES } from './common.ts';

const OUT = join(import.meta.dirname, 'out/cpu');

/** The whole image, the rows shared out over the cores in small pieces so that all end at about the same time */
export async function renderOnAllCores(name: string, options: RenderOptions): Promise<CpuResult> {
  const total = options.width * options.height;
  const pixels = new Float32Array(total * 4);
  let dropped = 0;
  const piece = Math.ceil(total / 64);
  let next = 0;
  const thread = async (): Promise<void> => {
    while (next < total) {
      const first = next;
      const end = Math.min(total, first + piece);
      next = end;
      const result = await new Promise<CpuResult>((resolve, reject) => {
        const worker = new Worker(join(import.meta.dirname, 'cpu-worker.ts'), { workerData: { name, options, first, end } });
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      pixels.set(result.pixels, first * 4);
      dropped += result.dropped;
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, thread));
  return { pixels, dropped };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--samples');
  const samples = at >= 0 ? Number(args.splice(at, 2)[1]) : 256;
  const names = args.length ? args : SCENE_NAMES;
  mkdirSync(OUT, { recursive: true });
  const results: Record<string, unknown> = {};
  for (const name of names) {
    const start = performance.now();
    const { pixels, dropped } = await renderOnAllCores(name, { ...REFERENCE_OPTIONS, samples });
    const seconds = (performance.now() - start) / 1000;
    writeFileSync(join(OUT, `${name}.f32`), new Uint8Array(pixels.buffer));
    const ref = reference(name);
    results[name] = { samples, seconds, dropped, centre: centreMean(pixels, 4), ...(ref ? { ...compare(pixels, ref), referenceCentre: centreMean(ref, 3) } : {}) };
    console.log(name, JSON.stringify(results[name]));
  }
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
}

if (process.argv[1] === import.meta.filename) await main();
