// Random numbers as pure functions of (seed, frame, pixel, sample, dimension): whatever order the work is done in,
// a sample gets the same numbers. Integers only, so the WGSL copy (gpu/wgsl/random.ts) gives the same bits.

/**
 * A 32-bit mix: lowbias32 with the constants found by TheIronBorn (Chris Wellons's hash-prospector, issue 19; in
 * the public domain by the Unlicense)
 */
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

/** Independent numbers: a multiple of 2⁻²⁴ in [0, 1), exact as a 32-bit float */
export function independent(key: number, sample: number, dimension: number): number {
  const h = hash32(key ^ Math.imul(sample + 1, 0x9e3779b9));
  return (hash32(h ^ Math.imul(dimension + 1, 0x85ebca6b)) >>> 8) / 0x1000000;
}

/**
 * Direction numbers of the first four dimensions of the Sobol sequence, 32 for each, from Joe and Kuo's parameters
 * (degree, coefficients, first values; their notice: NOTICE.txt)
 */
export const SOBOL_DIRECTIONS = ((): Uint32Array => {
  const out = new Uint32Array(128);
  for (let bit = 0; bit < 32; bit++) out[bit] = 0x80000000 >>> bit;
  const dimensions: [number, number, number[]][] = [
    [1, 0, [1]],
    [2, 1, [1, 3]],
    [3, 1, [1, 3, 1]]
  ];
  dimensions.forEach(([degree, coefficients, first], d) => {
    const v = out.subarray((d + 1) * 32, (d + 2) * 32);
    for (let i = 0; i < 32; i++) {
      if (i < degree) {
        v[i] = (first[i] ?? 0) << (31 - i);
        continue;
      }
      let value = (v[i - degree] ?? 0) ^ ((v[i - degree] ?? 0) >>> degree);
      for (let k = 1; k < degree; k++) if ((coefficients >>> (degree - 1 - k)) & 1) value ^= v[i - k] ?? 0;
      v[i] = value;
    }
  });
  return out;
})();

function reverseBits(value: number): number {
  let x = value >>> 0;
  x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1);
  x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2);
  x = ((x >>> 4) & 0x0f0f0f0f) | ((x & 0x0f0f0f0f) << 4);
  x = ((x >>> 8) & 0x00ff00ff) | ((x & 0x00ff00ff) << 8);
  return ((x >>> 16) | (x << 16)) >>> 0;
}

/** Owen scrambling by hashing (Burley 2020, with Laine and Karras's permutation): shuffles x's binary digits as a tree */
function scramble(value: number, seed: number): number {
  let x = (reverseBits(value) + seed) | 0;
  x ^= Math.imul(x, 0x6c50b47c);
  x ^= Math.imul(x, 0xb82f1e52);
  x ^= Math.imul(x, 0xc7afe638);
  x ^= Math.imul(x, 0x8d22f6e6);
  return reverseBits(x);
}

/**
 * The Sobol sequence, Owen-scrambled for each pixel: a pixel's samples spread evenly over each dimension and over
 * the pairs of dimensions (0, 1) of every group of four. The groups are shuffled apart, so they do not line up.
 * A multiple of 2⁻²⁴ in [0, 1).
 */
export function sobol(key: number, sample: number, dimension: number): number {
  const index = scramble(sample, hash32(key ^ Math.imul((dimension >>> 2) + 1, 0x9e3779b9)));
  const directions = (dimension & 3) * 32;
  let x = 0;
  for (let bit = 0; bit < 32; bit++) if ((index >>> bit) & 1) x ^= SOBOL_DIRECTIONS[directions + bit] ?? 0;
  return (scramble(x, hash32(key ^ Math.imul(dimension + 1, 0x85ebca6b))) >>> 8) / 0x1000000;
}

export type Sampler = 'sobol' | 'independent';

/** The number of a pixel's sample for a dimension, by the sampler */
export const random = (sampler: Sampler, key: number, sample: number, dimension: number): number =>
  sampler === 'sobol' ? sobol(key, sample, dimension) : independent(key, sample, dimension);

// Dimensions, in groups of four (the Sobol sequence spreads the first two of a group best over a square). The camera
// takes the first two groups (the time is not used yet); each bounce takes two more from DIM_BOUNCE on.
export const DIM_PIXEL_X = 0;
export const DIM_PIXEL_Y = 1;
export const DIM_LENS_U = 2;
export const DIM_LENS_V = 3;
export const DIM_TIME = 4;
export const DIM_BOUNCE = 8;
export const DIMS_PER_BOUNCE = 8;
export const DIM_LIGHT_U = 0;
export const DIM_LIGHT_V = 1;
export const DIM_LIGHT = 2;
export const DIM_ROULETTE = 3;
export const DIM_BSDF_U = 4;
export const DIM_BSDF_V = 5;
export const DIM_LOBE = 6;
/** Which wavelength (spectrum.ts) a path carries from the first glass that bends colours apart (FEATURE_DISPERSION) */
export const DIM_CHANNEL = 7;
