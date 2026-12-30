// The noise of mathutils.noise (python/mathutils/noise.py), here for speed: a terrain's script asks for it a million
// times. Smooth noise is Perlin's ("Improving Noise", 2002), on tables that are our own, so the values are not Blender's
import type { Shared } from './columns';
import { at, type Vec3 } from './math';

/** Where the smooth noise of the corners of a cell slopes to: sixteen, in threes */
const SLOPES = Float64Array.of(1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 1, 1, 0, -1, 1, 0, 0, -1, 1, 0, -1, -1);
const slope = (h: number, x: number, y: number, z: number): number => {
  const g = (h & 15) * 3;
  return (SLOPES[g] ?? 0) * x + (SLOPES[g + 1] ?? 0) * y + (SLOPES[g + 2] ?? 0) * z;
};
const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const between = (t: number, a: number, b: number): number => a + t * (b - a);

/** A noise at a place, about -1 to 1; not a number where the place is not finite */
type Noise = (x: number, y: number, z: number) => number;
const finite: Noise = (x, y, z) => x - x + (y - y) + (z - z);

/** Where the three numbers of a vector of noise are read, beside the position: far apart, so that they have nothing to do with each other */
const ASIDE: Record<number, Vec3 | undefined> = [
  [19.1, 73.7, 41.3],
  [-57.9, 11.3, -83.6],
  [37.7, -95.2, 61.9]
];

/** How much steeper than the distances themselves the noise VORONOI_CRACKLE rises beside a crack */
const STEEP = 10;

/** tables: three, one after the other, each the numbers 0 to 255 shuffled and then again the same */
function noises(tables: Uint8Array) {
  const [first, second, third] = [0, 512, 1024].map((i) => tables.slice(i, i + 512));

  const smooth = (p = new Uint8Array(512)): Noise => (x, y, z) => {
    const [cx, cy, cz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    const [x0, y0, z0] = [x - cx, y - cy, z - cz];
    const [x1, y1, z1] = [x0 - 1, y0 - 1, z0 - 1];
    const [i, j, k] = [cx & 255, cy & 255, cz & 255];
    // The cell after the last is the first
    const [i1, j1, k1] = [(i + 1) & 255, (j + 1) & 255, (k + 1) & 255];
    const [a, b] = [p[i] ?? 0, p[i1] ?? 0];
    const [aa, ab, ba, bb] = [p[a + j] ?? 0, p[a + j1] ?? 0, p[b + j] ?? 0, p[b + j1] ?? 0];
    const [u, v, w] = [fade(x0), fade(y0), fade(z0)];
    const low = between(v, between(u, slope(p[aa + k] ?? 0, x0, y0, z0), slope(p[ba + k] ?? 0, x1, y0, z0)), between(u, slope(p[ab + k] ?? 0, x0, y1, z0), slope(p[bb + k] ?? 0, x1, y1, z0)));
    const high = between(v, between(u, slope(p[aa + k1] ?? 0, x0, y0, z1), slope(p[ba + k1] ?? 0, x1, y0, z1)), between(u, slope(p[ab + k1] ?? 0, x0, y1, z1), slope(p[bb + k1] ?? 0, x1, y1, z1)));
    return Math.max(-1, Math.min(1, between(w, low, high)));
  };

  /** One of three numbers of a cell, 0 to 1 */
  const cell = (cx: number, cy: number, cz: number, n: number): number => {
    const p = [first, second, third][n] ?? tables;
    const i = p[((cx & 255) + 17 * n) & 255] ?? 0;
    return (p[(p[i + (cy & 255)] ?? 0) + (cz & 255)] ?? 0) / 255;
  };
  const inCell = (x: number, y: number, z: number, n: number): number => cell(Math.floor(x), Math.floor(y), Math.floor(z), n) + finite(x, y, z);

  /** The four nearest of the points strewn over space, one in each cell: how far, then where, one after the other */
  const nearest = (x: number, y: number, z: number, metric = 'DISTANCE', exponent = 2.5): number[] => {
    const far = distance(metric, exponent);
    const [cx, cy, cz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    const near = Array.from({ length: 4 }, () => [Infinity + finite(x, y, z), 0, 0, 0]);
    for (let c = 0; c < 27; c++) {
      const [i, j, k] = [cx + Math.floor(c / 9) - 1, cy + (Math.floor(c / 3) % 3) - 1, cz + (c % 3) - 1];
      const place = [i + cell(i, j, k, 0), j + cell(i, j, k, 1), k + cell(i, j, k, 2)];
      const d = far(x - at(place, 0), y - at(place, 1), z - at(place, 2));
      const rank = near.findIndex(([other = 0]) => d < other);
      if (rank >= 0) near.splice(rank, 4 - rank, [d, ...place], ...near.slice(rank, 3));
    }
    return near.flat();
  };
  const scattered = (of: (d: number[]) => number): Noise => (x, y, z) => {
    const found = nearest(x, y, z);
    return 2 * of([0, 4, 8, 12].map((i) => at(found, i))) - 1;
  };
  const [blender, original] = [smooth(first), smooth(second)];
  // In the order of _BASES in noise.py
  const bases: Noise[] = [
    // Its hills are higher than the two others', up to the limits
    (x, y, z) => Math.max(-1, Math.min(1, 1.35 * blender(x, y, z))),
    original,
    smooth(third),
    ...[0, 1, 2, 3].map((n) => scattered((d) => at(d, n))),
    scattered((d) => at(d, 1) - at(d, 0)),
    scattered((d) => Math.min(1, STEEP * (at(d, 1) - at(d, 0)))),
    (x, y, z) => 2 * inCell(x, y, z, 0) - 1
  ];
  const noise = (basis: number, x: number, y: number, z: number): number => (bases[basis] ?? original)(x, y, z);
  /** Noise; with n, the first, second or third number of a vector of noise, which holds 32 bits of it */
  const part = (basis: number, x: number, y: number, z: number, n?: number): number => {
    const aside = ASIDE[n ?? -1];
    return aside ? Math.fround(noise(basis, x + aside[0], y + aside[1], z + aside[2])) : noise(basis, x, y, z);
  };

  return {
    noise: part,
    cell: inCell,
    nearest,
    /** Octaves of noise summed, of a vector's number with n; hard: without their signs */
    turbulence(basis: number, x: number, y: number, z: number, n: number | undefined, octaves: number, hard: boolean, amplitude: number, frequency: number): number {
      let [sum, amp, f] = [0, 1, 1];
      for (let i = 0; i < Math.max(1, octaves); i++) {
        const v = part(basis, x * f, y * f, z * f, n);
        sum += amp * (hard ? Math.abs(v) : v);
        amp *= amplitude;
        f *= frequency;
      }
      return sum;
    },
    /**
     * Musgrave's fractals ("Texturing and Modeling"): octaves of noise, each `weaker` times as strong as the one before
     * and `lacunarity` times as fine; a fraction of an octave at the end is as much weaker. In all but the first two how
     * strong an octave is depends also on what is there already, so that low ground is smooth and high ground rough
     */
    fractal(kind: string, basis: number, x: number, y: number, z: number, weaker: number, lacunarity: number, octaves: number, offset: number, gain: number): number {
      let value = kind === 'multi' ? 1 : 0;
      let [strength, fine, rough] = [1, 1, 1];
      for (let left = octaves; left > 0; left--) {
        const v = noise(basis, x * fine, y * fine, z * fine);
        const share = strength * Math.min(1, left);
        if (kind === 'fractal') value += share * v;
        else if (kind === 'multi') value *= 1 + share * v;
        else if (kind === 'hetero') value += share * (v + offset) * (left === octaves ? 1 : value);
        else if (kind === 'hybrid') {
          value += rough * share * (v + offset);
          rough = Math.min(1, rough * gain * strength * (v + offset));
        } else {
          // The noise folded at zero, its ridges sharpened
          const ridge = rough * (offset - Math.abs(v)) ** 2;
          value += share * ridge;
          rough = Math.max(0, Math.min(1, ridge * gain));
        }
        strength *= weaker;
        fine *= lacunarity;
      }
      return value;
    }
  };
}

/**
 * The noise as Python asks for it. Each number a call takes costs Python more than the noise itself, so it asks once for
 * the way to a noise, a function that takes none, and lays the numbers in two arrays both sides hold: `place`, where a
 * Vector's three go, and `given`, for any three with what else the noise takes after them
 */
export function noiseWays(tables: Uint8Array, place: Shared<Float32Array>, given: Shared<Float64Array>) {
  const of = noises(tables);
  type Way = () => number;
  return {
    here: (basis: number): Way => () => {
      const p = place.data;
      return of.noise(basis, at(p, 0), at(p, 1), at(p, 2));
    },
    noise: (basis: number, n?: number): Way => () => {
      const g = given.data;
      return of.noise(basis, at(g, 0), at(g, 1), at(g, 2), n);
    },
    cell: (n: number): Way => () => {
      const g = given.data;
      return of.cell(at(g, 0), at(g, 1), at(g, 2), n);
    },
    /** After the place: octaves, amplitude_scale and frequency_scale */
    turbulence: (basis: number, n: number | undefined, hard: boolean): Way => () => {
      const g = given.data;
      return of.turbulence(basis, at(g, 0), at(g, 1), at(g, 2), n, at(g, 3), hard, at(g, 4), at(g, 5));
    },
    /** After the place: how strong an octave is beside the one before, lacunarity, octaves, offset and gain */
    fractal: (kind: string, basis: number): Way => () => {
      const g = given.data;
      return of.fractal(kind, basis, at(g, 0), at(g, 1), at(g, 2), at(g, 3), at(g, 4), at(g, 5), at(g, 6), at(g, 7));
    },
    nearest: of.nearest
  };
}

type Distance = (x: number, y: number, z: number) => number;
/** How long a way is by a distance_metric */
function distance(metric: string, exponent: number): Distance {
  if (metric === 'DISTANCE_SQUARED') return (x, y, z) => x * x + y * y + z * z;
  if (metric === 'MANHATTAN') return (x, y, z) => Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (metric === 'CHEBYCHEV') return (x, y, z) => Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (metric === 'DISTANCE') return (x, y, z) => Math.sqrt(x * x + y * y + z * z);
  const e = metric === 'MINKOVSKY_HALF' ? 0.5 : metric === 'MINKOVSKY_FOUR' ? 4 : exponent;
  return (x, y, z) => (Math.abs(x) ** e + Math.abs(y) ** e + Math.abs(z) ** e) ** (1 / e);
}
