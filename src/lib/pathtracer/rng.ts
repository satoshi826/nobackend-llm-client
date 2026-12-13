// Random numbers as pure functions of (seed, frame, pixel, sample, dimension): whatever order the work is done in,
// a sample gets the same numbers. Integers only, so the WGSL copy (gpu/shader.ts) gives the same bits.

/** A 32-bit mix (lowbias32) */
export function hash32(value: number): number {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x21f0aaad);
  x ^= x >>> 15;
  x = Math.imul(x, 0x735a2d97);
  x ^= x >>> 15;
  return x >>> 0;
}

/** The key of one pixel of one frame: what a sampler scrambles its sequence with */
export function pixelKey(seed: number, frame: number, pixel: number): number {
  let h = hash32((seed + 0x9e3779b9) | 0);
  h = hash32(h ^ frame);
  return hash32(h ^ pixel);
}

/**
 * The random number of a pixel's sample for a dimension, in [0, 1): a multiple of 2⁻²⁴, exact as a 32-bit float.
 * Independent numbers for now; a low-discrepancy sequence takes the same three arguments (the sample is its index).
 */
export function random(key: number, sample: number, dimension: number): number {
  const h = hash32(key ^ Math.imul(sample + 1, 0x9e3779b9));
  return (hash32(h ^ Math.imul(dimension + 1, 0x85ebca6b)) >>> 8) / 0x1000000;
}

// Dimensions. The camera takes the first five (the lens and the time are not used yet); each bounce takes
// DIMS_PER_BOUNCE from DIM_BOUNCE on.
export const DIM_PIXEL_X = 0;
export const DIM_PIXEL_Y = 1;
export const DIM_LENS_U = 2;
export const DIM_LENS_V = 3;
export const DIM_TIME = 4;
export const DIM_BOUNCE = 5;
export const DIMS_PER_BOUNCE = 7;
export const DIM_LIGHT = 0;
export const DIM_LIGHT_U = 1;
export const DIM_LIGHT_V = 2;
export const DIM_LOBE = 3;
export const DIM_BSDF_U = 4;
export const DIM_BSDF_V = 5;
export const DIM_ROULETTE = 6;
