// The noises of Blender's textures, of our own making: the values at a place are not Blender's, but their range, their
// spread and the size of their features are, measured of each noise_basis
import { dot, length, scale, sub, type Vec3 } from './math';

/** A noise at a place, 0 to 1 but for the Voronoi ones, which pass 1 where the points lie far */
export type Noise = (p: Vec3) => number;

/** The noise of a texture's noise_basis */
export const noiseOf = (basis: string): Noise => BASES[basis] ?? slopes(1.9);

/** The noise summed over octaves, each twice as fine and half as strong; hard folds it at the middle, which gives creases */
export function octaves(noise: Noise, size: number, depth: number, hard: boolean): Noise {
  return (p) => {
    let [sum, weight] = [0, 0];
    for (let i = 0; i <= depth; i++) {
      const v = noise(scale(p, 2 ** i / size));
      sum += (hard ? Math.abs(2 * v - 1) : v) / 2 ** i;
      weight += 1 / 2 ** i;
    }
    return sum / weight;
  };
}

type Distance = (d: Vec3) => number;
const power = (e: number): Distance => ([x, y, z]) => (Math.abs(x) ** e + Math.abs(y) ** e + Math.abs(z) ** e) ** (1 / e);
/** How far a point is, by a Voronoi texture's distance_metric */
export function distanceOf(metric: string, exponent: number): Distance {
  if (metric === 'DISTANCE_SQUARED') return (d) => dot(d, d);
  if (metric === 'MANHATTAN') return ([x, y, z]) => Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (metric === 'CHEBYCHEV') return ([x, y, z]) => Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (metric === 'MINKOVSKY_HALF') return power(0.5);
  if (metric === 'MINKOVSKY_FOUR') return power(4);
  return metric === 'MINKOVSKY' ? power(exponent) : length;
}

/** The four nearest of the points strewn over a grid, one in each cell, with a color each */
export function nearest(p: Vec3, far: Distance = length): { far: number; color: Vec3 }[] {
  const cell: Vec3 = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
  const near: { far: number; h: number }[] = [];
  for (let c = 0; c < 27; c++) {
    const [i, j, k] = [cell[0] + (c % 3) - 1, cell[1] + (Math.floor(c / 3) % 3) - 1, cell[2] + Math.floor(c / 9) - 1];
    const h = hash(i, j, k);
    const [x, y, z] = parts(h);
    const d = far(sub(p, [i + x, j + y, k + z]));
    let at = near.length;
    while (at && d < (near[at - 1]?.far ?? 0)) at--;
    if (at < 4) near.splice(at, 0, { far: d, h });
    if (near.length > 4) near.pop();
  }
  return near.map((n) => ({ far: n.far, color: parts(mixed(n.h)) }));
}
/** Three numbers from 0 to 1 of a hash: ten bits for each */
const parts = (h: number): Vec3 => [(h & 1023) / 1024, ((h >>> 10) & 1023) / 1024, ((h >>> 20) & 1023) / 1024];

/** Smooth noise: between the corners of the cell the place is in, each with its own slope. gain brings it to the spread Blender's has */
function slopes(gain: number): Noise {
  return (p) => {
    const [x, y, z] = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
    const [fx, fy, fz] = [p[0] - x, p[1] - y, p[2] - z];
    const [u, v, w] = [eased(fx), eased(fy), eased(fz)];
    let sum = 0;
    for (let c = 0; c < 8; c++) {
      const [i, j, k] = [c & 1, (c >> 1) & 1, c >> 2];
      const share = (i ? u : 1 - u) * (j ? v : 1 - v) * (k ? w : 1 - w);
      sum += share * along(hash(x + i, y + j, z + k), fx - i, fy - j, fz - k);
    }
    return (Math.max(-1, Math.min(1, sum * gain)) + 1) / 2;
  };
}
const eased = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const ranked = (n: number): Noise => (p) => nearest(p)[n]?.far ?? 0;
const between: Noise = (p) => {
  const [first, second] = nearest(p);
  return (second?.far ?? 0) - (first?.far ?? 0);
};
/** Any number for each cell of the grid */
export const cells: Noise = (p) => (hash(Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])) >>> 0) / 2 ** 32;
/** How fast crackle rises to 1 from the border between two cells */
const STEEP = 10;
const BASES: Record<string, Noise | undefined> = {
  ORIGINAL_PERLIN: slopes(1.46),
  IMPROVED_PERLIN: slopes(1.39),
  VORONOI_F1: ranked(0),
  VORONOI_F2: ranked(1),
  VORONOI_F3: ranked(2),
  VORONOI_F4: ranked(3),
  VORONOI_F2_F1: between,
  VORONOI_CRACKLE: (p) => Math.min(1, STEEP * between(p)),
  CELL_NOISE: cells
};

/** 32 bits for a corner of the grid, always the same ones */
const hash = (i: number, j: number, k: number): number => mixed(Math.imul(i, 0x27d4eb2f) ^ Math.imul(j, 0x165667b1) ^ Math.imul(k, 0x5bd1e995));
function mixed(from: number): number {
  let h = Math.imul(from ^ (from >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return h ^ (h >>> 15);
}

/** How far a way goes along the direction of a corner of the grid, by its hash: half its bits turn it, half raise it */
function along(h: number, x: number, y: number, z: number): number {
  const { cos, sin, out } = (directions ??= workedOut());
  const [turn, up] = [h >>> 16, h & 0xffff];
  const r = out[up] ?? 0;
  return r * (cos[turn] ?? 0) * x + r * (sin[turn] ?? 0) * y + (up / 0x8000 - 1) * z;
}
/** Each direction's parts, worked out once: a noise takes eight, and their sines would be most of its time */
let directions: ReturnType<typeof workedOut> | undefined;
function workedOut() {
  const [cos, sin, out] = [new Float64Array(0x10000), new Float64Array(0x10000), new Float64Array(0x10000)];
  for (let n = 0; n < 0x10000; n++) {
    const [a, z] = [(n / 0x8000) * Math.PI, n / 0x8000 - 1];
    cos[n] = Math.cos(a);
    sin[n] = Math.sin(a);
    out[n] = Math.sqrt(Math.max(0, 1 - z * z));
  }
  return { cos, sin, out };
}
