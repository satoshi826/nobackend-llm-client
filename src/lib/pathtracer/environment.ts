// The sky as a picture: radiance for every direction, and a way to pick directions where it is bright, so that a
// small sun is found as often as its light deserves. prepare.ts puts the table at the end of the tables; the
// functions below read it there, and gpu/wgsl/sky.ts holds the same in WGSL.
//
// The picture is equirectangular, as three.js has it: column s·width for the angle around +y
// (s = atan2(z, x) / 2π + 0.5), row t·height for the angle from +y (t = acos(y) / π), so the first row is straight up.
// Between texels the radiance is weighed from the four around.
//
// The table, in words: width, height, 2 unused | for each row the chance of a direction falling in it or in a row
// before it (float) | for each row, for each column the chance, within the row, of that column or one before it
// (float) | the texels (r, g, b as 9 bits each with a shared exponent of 5 bits: 4 bytes a texel, values up to 65,408)
import type { EnvironmentMap } from './scene.ts';
import { at, type Vec3 } from './vec.ts';

/** Words before the rows' chances, and where among them the picture's size is */
export const ENVIRONMENT_HEADER = 4;
export const ENVIRONMENT = { width: 0, height: 1 } as const;

const LARGEST = (511 / 512) * 65536;

/** A colour as one word: three mantissas of 9 bits and a shared exponent of 5 (the GPU texture format rgb9e5) */
export function packColor(r: number, g: number, b: number): number {
  const clamp = (x: number): number => (x > 0 ? Math.min(x, LARGEST) : 0);
  const [cr, cg, cb] = [clamp(r), clamp(g), clamp(b)];
  const largest = Math.max(cr, cg, cb);
  let exponent = Math.max(-16, Math.floor(Math.log2(Math.max(largest, 1e-30)))) + 16;
  // The largest mantissa may round up to 512: one exponent more then
  if (Math.round(largest / 2 ** (exponent - 24)) === 512) exponent++;
  const scale = 2 ** (exponent - 24);
  return ((exponent << 27) | (Math.round(cb / scale) << 18) | (Math.round(cg / scale) << 9) | Math.round(cr / scale)) >>> 0;
}

export function unpackColor(word: number): Vec3 {
  const scale = 2 ** ((word >>> 27) - 24);
  return [(word & 0x1ff) * scale, ((word >>> 9) & 0x1ff) * scale, ((word >>> 18) & 0x1ff) * scale];
}

const luminance = (c: Vec3): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * The table for a picture, and the mean over the sphere of what directions are picked by. A direction's chance
 * follows what the radiance as it is read (weighed from four texels), summed over each texel's area, has above the
 * picture's mean: the directions a surface scatters into find the even part of a sky well, so the picked ones go
 * where the sky is brighter than that (Karlík et al. 2019, "MIS compensation"). An even sky has nothing to pick:
 * picked is 0 then, and the table's chances are not to be used. Also how many times the mean the brightest radiance
 * as it is read is (peak; 0 for a black picture).
 */
export function environmentTable(map: EnvironmentMap): { table: ArrayBuffer; picked: number; peak: number } {
  const { width, height, data } = map;
  if (!(width >= 2 && height >= 2) || data.length < width * height * 3) throw new Error('The environment map needs at least 2×2 texels of r, g, b');
  const table = new ArrayBuffer((ENVIRONMENT_HEADER + height + 2 * width * height) * 4);
  const floats = new Float32Array(table);
  const words = new Uint32Array(table);
  words[ENVIRONMENT.width] = width;
  words[ENVIRONMENT.height] = height;
  const rowsAt = ENVIRONMENT_HEADER;
  const columnsAt = rowsAt + height;
  const texelsAt = columnsAt + width * height;
  const bright = new Float64Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const word = packColor(at(data, i * 3), at(data, i * 3 + 1), at(data, i * 3 + 2));
    words[texelsAt + i] = word;
    bright[i] = luminance(unpackColor(word));
  }
  // What the weighing from four texels gives over a texel's square: an eighth of each neighbour along an axis
  const spread = (x: number, y: number): number => {
    let sum = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const row = Math.min(Math.max(y + dy, 0), height - 1);
      for (let dx = -1; dx <= 1; dx++) sum += (dx === 0 ? 0.75 : 0.125) * (dy === 0 ? 0.75 : 0.125) * at(bright, row * width + ((x + dx + width) % width));
    }
    return sum;
  };
  // A row's share of the sphere
  const band = (y: number): number => Math.sin((Math.PI * (y + 0.5)) / height);
  const read = new Float64Array(width * height);
  let light = 0;
  let solid = 0;
  let brightest = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      read[y * width + x] = spread(x, y);
      light += at(read, y * width + x) * band(y);
      brightest = Math.max(brightest, at(read, y * width + x));
    }
    solid += width * band(y);
  }
  const mean = light / solid;
  const rows = new Float64Array(height);
  let total = 0;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      // Above the mean by more than the numbers' own error, or not at all
      const above = at(read, y * width + x) - mean;
      sum += above > mean * 1e-6 ? above : 0;
      floats[columnsAt + y * width + x] = sum;
    }
    // The running sums become chances; the last is exactly 1, so a random number below 1 always finds a column
    for (let x = 0; x < width; x++) floats[columnsAt + y * width + x] = x === width - 1 || !(sum > 0) ? 1 : at(floats, columnsAt + y * width + x) / sum;
    total += sum * band(y);
    rows[y] = total;
  }
  for (let y = 0; y < height; y++) floats[rowsAt + y] = y === height - 1 || !(total > 0) ? 1 : at(rows, y) / total;
  return { table, picked: total / solid, peak: mean > 0 ? brightest / mean : 0 };
}

/**
 * A picture alone, for what is only looked at (Scene.backgroundMap): width, height, 2 unused, then the texels as in
 * the environment map's table
 */
export function pictureTable(map: EnvironmentMap): ArrayBuffer {
  const { width, height, data } = map;
  if (!(width >= 2 && height >= 2) || data.length < width * height * 3) throw new Error('The background map needs at least 2×2 texels of r, g, b');
  const words = new Uint32Array(ENVIRONMENT_HEADER + width * height);
  words[ENVIRONMENT.width] = width;
  words[ENVIRONMENT.height] = height;
  for (let i = 0; i < width * height; i++) words[ENVIRONMENT_HEADER + i] = packColor(at(data, i * 3), at(data, i * 3 + 1), at(data, i * 3 + 2));
  return words.buffer;
}

/** The table where the tables have it */
export interface EnvironmentAt {
  floats: Float32Array;
  words: Uint32Array;
  /** Where the table starts, in words */
  start: number;
}

const size = (e: EnvironmentAt): [number, number] => [at(e.words, e.start + ENVIRONMENT.width), at(e.words, e.start + ENVIRONMENT.height)];

/** Where a direction falls in the picture: s and t, both 0 to 1 */
function place(d: Vec3): [number, number] {
  return [Math.atan2(d[2], d[0]) / (2 * Math.PI) + 0.5, Math.acos(Math.min(Math.max(d[1], -1), 1)) / Math.PI];
}

/** The picture's radiance from a direction */
export function environmentRadiance(e: EnvironmentAt, d: Vec3): Vec3 {
  const [width, height] = size(e);
  const texelsAt = e.start + ENVIRONMENT_HEADER + height + width * height;
  const [s, t] = place(d);
  const x = s * width - 0.5;
  const y = Math.min(Math.max(t * height - 0.5, 0), height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.min(Math.floor(y), height - 2);
  const fx = x - x0;
  const fy = y - y0;
  const texel = (column: number, row: number): Vec3 => unpackColor(at(e.words, texelsAt + row * width + ((column + width) % width)));
  const [a, b, c, f] = [texel(x0, y0), texel(x0 + 1, y0), texel(x0, y0 + 1), texel(x0 + 1, y0 + 1)];
  const weigh = (k: 0 | 1 | 2): number => (a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + f[k] * fx) * fy;
  return [weigh(0), weigh(1), weigh(2)];
}

/** The chance of row `y`, or within row `y` of column `x` */
function chance(e: EnvironmentAt, first: number, index: number): number {
  return at(e.floats, first + index) - (index > 0 ? at(e.floats, first + index - 1) : 0);
}

/** The density (per solid angle) with which sampleEnvironment picks a direction */
export function environmentPdf(e: EnvironmentAt, d: Vec3): number {
  const [width, height] = size(e);
  const rowsAt = e.start + ENVIRONMENT_HEADER;
  const [s, t] = place(d);
  const x = Math.min(Math.floor(s * width), width - 1);
  const y = Math.min(Math.floor(t * height), height - 1);
  const sine = Math.sqrt(Math.max(0, 1 - d[1] * d[1]));
  if (!(sine > 0)) return 0;
  return (chance(e, rowsAt, y) * chance(e, rowsAt + height + y * width, x) * width * height) / (2 * Math.PI * Math.PI * sine);
}

/** A direction picked by two random numbers, and its density; density 0 when there is none */
export function sampleEnvironment(e: EnvironmentAt, u1: number, u2: number): { direction: Vec3; pdf: number } {
  const [width, height] = size(e);
  const rowsAt = e.start + ENVIRONMENT_HEADER;
  /** The first entry of `count` from `first` on that is above u, and how far u is into its share (0 to 1) */
  const find = (first: number, count: number, u: number): [number, number, number] => {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (u < at(e.floats, first + mid)) hi = mid;
      else lo = mid + 1;
    }
    const before = lo > 0 ? at(e.floats, first + lo - 1) : 0;
    const share = at(e.floats, first + lo) - before;
    return [lo, share, share > 0 ? Math.min((u - before) / share, 0.999999) : 0];
  };
  const [y, rowChance, fy] = find(rowsAt, height, u1);
  const [x, columnChance, fx] = find(rowsAt + height + y * width, width, u2);
  const theta = (Math.PI * (y + fy)) / height;
  const phi = 2 * Math.PI * ((x + fx) / width - 0.5);
  const sine = Math.sin(theta);
  if (!(sine > 0 && rowChance > 0 && columnChance > 0)) return { direction: [0, 1, 0], pdf: 0 };
  return { direction: [sine * Math.cos(phi), Math.cos(theta), sine * Math.sin(phi)], pdf: (rowChance * columnChance * width * height) / (2 * Math.PI * Math.PI * sine) };
}
