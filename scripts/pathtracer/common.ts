// What the measuring scripts share on the Node side: the Mitsuba references and the comparisons with them.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TRIAL = join(import.meta.dirname, 'trial');

export function readFloats(path: string): Float32Array {
  return new Float32Array(new Uint8Array(readFileSync(path)).buffer);
}

/**
 * The Mitsuba reference of a scene at 16,384 samples (r, g, b for each pixel of 256×256), or the one at 4,096 with
 * another seed; null where the references are not on this machine (py/refs.sh makes them)
 */
export function reference(name: string, samples: 16384 | 4096 = 16384): Float32Array | null {
  const path = join(TRIAL, 'out/mitsuba', `${name}_256x256_${samples}_s${samples === 16384 ? 3 : 2}.f32`);
  return existsSync(path) ? readFloats(path) : null;
}

/** The mean of r, g, b over the whole image and over each of its 16×16 blocks of 16×16 pixels (256×256 images) */
export function means(image: Float32Array, channels: number): { whole: number; blocks: Float64Array } {
  const blocks = new Float64Array(256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const b = (y >> 4) * 16 + (x >> 4);
      for (let c = 0; c < 3; c++) blocks[b] = (blocks[b] ?? 0) + (image[(y * 256 + x) * channels + c] ?? 0) / (256 * 3);
    }
  }
  return { whole: blocks.reduce((a, b) => a + b) / 256, blocks };
}

/** Mean of (x - ref)² / (ref² + 0.01) over r, g, b (image: 4 channels; ref: 3, or 4 when it is a renderer's own) */
export function relMse(image: Float32Array, ref: Float32Array, refChannels = 3): number {
  let error = 0;
  const pixels = ref.length / refChannels;
  for (let p = 0; p < pixels; p++) {
    for (let c = 0; c < 3; c++) {
      const r = ref[p * refChannels + c] ?? 0;
      const d = (image[p * 4 + c] ?? 0) - r;
      error += (d * d) / (r * r + 0.01);
    }
  }
  return error / (pixels * 3);
}

/** The mean of several values and the standard error of that mean, from their spread */
export function meanAndError(values: number[]): { mean: number; error: number } {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, values.length - 1);
  return { mean, error: Math.sqrt(variance / values.length) };
}

export const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? NaN;
};
