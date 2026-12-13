// Renders the test scenes with the CPU reference (src/lib/pathtracer/cpu) on every core, with the settings of the
// Mitsuba references, once for each seed. It writes out/cpu/<scene>_s<seed>.f32 (r, g, b, a as float32);
// measure.ts compares them with the GPU's renders and with Mitsuba's.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/cpu.ts [--samples 64] [--seeds 4] [scene ...]
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { CpuResult } from '../../src/lib/pathtracer/cpu/render.ts';
import type { RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { REFERENCE_OPTIONS, SCENE_NAMES, surfaceOf, testScene } from './scenes.ts';

const OUT = join(import.meta.dirname, 'out/cpu');

/** The whole image, shared out over the cores in small pieces so that all end at about the same time */
async function renderOnAllCores(name: string, options: RenderOptions): Promise<CpuResult> {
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

const args = process.argv.slice(2);
const option = (name: string, fallback: number): number => {
  const at = args.indexOf(name);
  return at >= 0 ? Number(args.splice(at, 2)[1]) : fallback;
};
const samples = option('--samples', 64);
const seeds = option('--seeds', 4);
mkdirSync(OUT, { recursive: true });
// Without the scenes that have glass, an environment map or lights without a size, which the CPU reference does not
// draw
const drawn = SCENE_NAMES.filter((name) => {
  const { scene } = testScene(name);
  return !scene.environmentMap && !scene.lights && !scene.materials.some((material) => material.transmission);
});
for (const name of args.length ? args : drawn) {
  for (let seed = 1; seed <= seeds; seed++) {
    const start = performance.now();
    const { pixels, dropped } = await renderOnAllCores(name, { ...REFERENCE_OPTIONS, surface: surfaceOf(name), samples, seed });
    writeFileSync(join(OUT, `${name}_s${seed}.f32`), new Uint8Array(pixels.buffer));
    console.log(`${name} seed ${seed}: ${samples} samples in ${((performance.now() - start) / 1000).toFixed(1)} s, ${dropped} dropped`);
  }
}
