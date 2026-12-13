// What the measuring scripts share: the scenes by the names the Mitsuba references carry, and the comparisons.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { conductorLit, cornell, furnace, type TestScene } from '../../src/lib/pathtracer/test-scenes.ts';

export const SCENES: Record<string, () => TestScene> = {
  cornell,
  furnace_diffuse: () => furnace('diffuse'),
  furnace_metal: () => furnace('metal'),
  conductor_lit: () => conductorLit()
};
export const SCENE_NAMES = Object.keys(SCENES);

export function testScene(name: string): TestScene {
  const make = SCENES[name];
  if (!make) throw new Error(`No scene "${name}" (${SCENE_NAMES.join(', ')})`);
  return make();
}

/** The settings the Mitsuba references were rendered with (gen.py): paths end by roulette only, Mitsuba's masking */
export const REFERENCE_OPTIONS: RenderOptions = { width: 256, height: 256, samples: 64, maxBounces: 64, rrStart: 8, seed: 1, frame: 0, masking: 'separable' };

const TRIAL = join(import.meta.dirname, 'trial');

/** The Mitsuba reference of a scene (r, g, b for each pixel), or null where the references are not on this machine */
export function reference(name: string): Float32Array | null {
  for (const dir of ['out/mitsuba', 'local/mitsuba']) {
    const path = join(TRIAL, dir, `${name}_256x256_16384_s3.f32`);
    if (existsSync(path)) return new Float32Array(new Uint8Array(readFileSync(path)).buffer);
  }
  return null;
}

export interface Comparison {
  mean: number;
  referenceMean: number;
  /** (mean - reference mean) / reference mean, in percent */
  meanDiffPercent: number;
  /** Mean of (x - ref)² / (ref² + 0.01) */
  relMse: number;
}

/** image: r, g, b, a for each pixel; ref: r, g, b */
export function compare(image: Float32Array, ref: Float32Array): Comparison {
  let sum = 0;
  let refSum = 0;
  let error = 0;
  const pixels = ref.length / 3;
  for (let p = 0; p < pixels; p++) {
    for (let c = 0; c < 3; c++) {
      const x = image[p * 4 + c] ?? 0;
      const r = ref[p * 3 + c] ?? 0;
      sum += x;
      refSum += r;
      error += ((x - r) * (x - r)) / (r * r + 0.01);
    }
  }
  return { mean: sum / (pixels * 3), referenceMean: refSum / (pixels * 3), meanDiffPercent: (100 * (sum - refSum)) / refSum, relMse: error / (pixels * 3) };
}

/** The mean of the middle quarter of a 256×256 image: the sphere's face in the furnace scenes */
export function centreMean(image: Float32Array, channels: number): number {
  let sum = 0;
  for (let y = 96; y < 160; y++) for (let x = 96; x < 160; x++) for (let c = 0; c < 3; c++) sum += image[(y * 256 + x) * channels + c] ?? 0;
  return sum / (64 * 64 * 3);
}
