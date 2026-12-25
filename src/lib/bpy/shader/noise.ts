// The noise textures: smooth noise (Perlin, "Improving Noise", 2002) summed over octaves, cells round scattered points
// (Worley, 1996) and white noise. The random numbers are our own, so the values differ from Blender's; the size of the
// features, the range and the spread do not
import type { NodeCall, NodeFn } from './node';
import { filled, type Column, type Columns } from './points';

/** Where a texture is read, a column for each of its dimensions */
export type Place = readonly Column[];

// One for each dimension: a cell's number is the sum of its places times these
const PX = 0x9e3779b1 | 0;
const PY = 0x85ebca77 | 0;
const PZ = 0xc2b2ae3d | 0;
const PW = 0x27d4eb2f;
/** Mixes the bits of a whole number (the constants are from Wellons' search for good ones) */
function mixed(h: number): number {
  const a = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  const b = Math.imul(a ^ (a >>> 12), 0x297a2d39);
  return b ^ (b >>> 15);
}
/** Always the same number, 0 to 1, for a whole number, and for two of them */
const unit = (h: number): number => (mixed(h) >>> 0) / 2 ** 32;
export const chance = (x: number, y: number): number => unit(Math.imul(x, PX) + Math.imul(y, PY));

/** The slopes smooth noise picks from at the corners of its cells: a column for each dimension, times what brings the noise to the spread Blender's has */
const slopes = (all: number[][], factor: number): Float64Array[] => (all[0] ?? []).map((_, k) => Float64Array.from(all, (v) => (v[k] ?? 0) * factor));
const signs = [1, -1];
const [LINE = new Float64Array()] = slopes(signs.flatMap((s) => [1, 2, 3, 4, 5, 6, 7, 8].map((v) => [s * v])), 0.25);
const [FLAT_X = LINE, FLAT_Y = LINE] = slopes(signs.flatMap((s) => signs.flatMap((t) => [[s, 2 * t], [2 * s, t]])), 0.6616);
// The edges of a cube, four of them twice, as Perlin has them
const [CUBE_X = LINE, CUBE_Y = LINE, CUBE_Z = LINE] = slopes([...signs.flatMap((s) => signs.flatMap((t) => [[s, t, 0], [s, 0, t], [0, s, t]])), [1, 1, 0], [-1, 1, 0], [0, -1, 1], [0, -1, -1]], 0.982);
const [HYPER_X = LINE, HYPER_Y = LINE, HYPER_Z = LINE, HYPER_W = LINE] = slopes(signs.flatMap((s) => signs.flatMap((t) => signs.flatMap((u) => [[0, s, t, u], [s, 0, t, u], [s, t, 0, u], [s, t, u, 0]]))), 0.8344);

// The slope at a corner of a cell, by the cell's number, times the way from there to the point. Speed asks for this
// form: without a branch, as which slope comes next cannot be foreseen, and short enough for the engine to put all eight
// into the loop (V8 stops at 920 bytes of its code, which is why smooth3 writes out its fades)
const slope1 = (h: number, x: number): number => (LINE[Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 28] ?? 0) * x;
function slope2(h: number, x: number, y: number): number {
  const g = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 29;
  return (FLAT_X[g] ?? 0) * x + (FLAT_Y[g] ?? 0) * y;
}
function slope3(h: number, x: number, y: number, z: number): number {
  const g = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 28;
  return (CUBE_X[g] ?? 0) * x + (CUBE_Y[g] ?? 0) * y + (CUBE_Z[g] ?? 0) * z;
}
function slope4(h: number, x: number, y: number, z: number, w: number): number {
  const g = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 27;
  return (HYPER_X[g] ?? 0) * x + (HYPER_Y[g] ?? 0) * y + (HYPER_Z[g] ?? 0) * z + (HYPER_W[g] ?? 0) * w;
}
const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

/** Smooth noise about -1 to 1 at a place made so much larger */
type Smooth = (out: Column, freq: Column, place: Place) => void;
const smooth1: Smooth = (out, freq, [px = out]) => {
  for (let i = 0; i < out.length; i++) {
    const x = (px[i] ?? 0) * (freq[i] ?? 0);
    const cx = Math.floor(x);
    const x0 = x - cx;
    const a = Math.imul(cx, PX);
    const a0 = slope1(a, x0);
    out[i] = a0 + fade(x0) * (slope1((a + PX) | 0, x0 - 1) - a0);
  }
};
const smooth2: Smooth = (out, freq, [px = out, py = out]) => {
  for (let i = 0; i < out.length; i++) {
    const f = freq[i] ?? 0;
    const x = (px[i] ?? 0) * f;
    const y = (py[i] ?? 0) * f;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const x0 = x - cx;
    const y0 = y - cy;
    const u = fade(x0);
    const a = (Math.imul(cx, PX) + Math.imul(cy, PY)) | 0;
    const b = (a + PY) | 0;
    const a0 = slope2(a, x0, y0);
    const b0 = slope2(b, x0, y0 - 1);
    const a1 = a0 + u * (slope2((a + PX) | 0, x0 - 1, y0) - a0);
    const b1 = b0 + u * (slope2((b + PX) | 0, x0 - 1, y0 - 1) - b0);
    out[i] = a1 + fade(y0) * (b1 - a1);
  }
};
const smooth3: Smooth = (out, freq, [px = out, py = out, pz = out]) => {
  for (let i = 0; i < out.length; i++) {
    const f = freq[i] ?? 0;
    const x = (px[i] ?? 0) * f;
    const y = (py[i] ?? 0) * f;
    const z = (pz[i] ?? 0) * f;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const cz = Math.floor(z);
    const x0 = x - cx;
    const y0 = y - cy;
    const z0 = z - cz;
    const x1 = x0 - 1;
    const y1 = y0 - 1;
    const z1 = z0 - 1;
    const u = x0 * x0 * x0 * (x0 * (x0 * 6 - 15) + 10);
    const v = y0 * y0 * y0 * (y0 * (y0 * 6 - 15) + 10);
    const w = z0 * z0 * z0 * (z0 * (z0 * 6 - 15) + 10);
    const a = (Math.imul(cx, PX) + Math.imul(cy, PY) + Math.imul(cz, PZ)) | 0;
    const b = (a + PY) | 0;
    const c = (a + PZ) | 0;
    const d = (b + PZ) | 0;
    const a0 = slope3(a, x0, y0, z0);
    const b0 = slope3(b, x0, y1, z0);
    const c0 = slope3(c, x0, y0, z1);
    const d0 = slope3(d, x0, y1, z1);
    const a1 = a0 + u * (slope3((a + PX) | 0, x1, y0, z0) - a0);
    const b1 = b0 + u * (slope3((b + PX) | 0, x1, y1, z0) - b0);
    const c1 = c0 + u * (slope3((c + PX) | 0, x1, y0, z1) - c0);
    const d1 = d0 + u * (slope3((d + PX) | 0, x1, y1, z1) - d0);
    const near = a1 + v * (b1 - a1);
    out[i] = near + w * (c1 + v * (d1 - c1) - near);
  }
};
const smooth4: Smooth = (out, freq, [px = out, py = out, pz = out, pw = out]) => {
  for (let i = 0; i < out.length; i++) {
    const f = freq[i] ?? 0;
    const x = (px[i] ?? 0) * f;
    const y = (py[i] ?? 0) * f;
    const z = (pz[i] ?? 0) * f;
    const w = (pw[i] ?? 0) * f;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const cz = Math.floor(z);
    const cw = Math.floor(w);
    const x0 = x - cx;
    const y0 = y - cy;
    const z0 = z - cz;
    const w0 = w - cw;
    const u = fade(x0);
    const v = fade(y0);
    const t = fade(z0);
    const s = fade(w0);
    const cell = (Math.imul(cx, PX) + Math.imul(cy, PY) + Math.imul(cz, PZ) + Math.imul(cw, PW)) | 0;
    let sum = 0;
    // A square of corners in the first two dimensions, for each of the four corners in the others
    for (let k = 0; k < 4; k++) {
      const oz = k & 1;
      const ow = k >> 1;
      const z1 = z0 - oz;
      const w1 = w0 - ow;
      const a = (cell + oz * PZ + ow * PW) | 0;
      const b = (a + PY) | 0;
      const a0 = slope4(a, x0, y0, z1, w1);
      const b0 = slope4(b, x0, y0 - 1, z1, w1);
      const a1 = a0 + u * (slope4((a + PX) | 0, x0 - 1, y0, z1, w1) - a0);
      const b1 = b0 + u * (slope4((b + PX) | 0, x0 - 1, y0 - 1, z1, w1) - b0);
      sum += (a1 + v * (b1 - a1)) * (oz ? t : 1 - t) * (ow ? s : 1 - s);
    }
    out[i] = sum;
  }
};
const smooth: Smooth = (out, freq, place) => ([smooth1, smooth2, smooth3, smooth4][place.length - 1] ?? smooth3)(out, freq, place);

/** How the octaves are put together, a column each. Detail's fraction is how much the last octave counts */
export interface Octaves {
  detail: Column;
  roughness: Column;
  lacunarity: Column;
}
/** Adds one octave to what there is: the noise, how much its octave counts and how strong it is at each point */
type AddOctave = (noise: Column, share: Column, strength: Column, first: boolean) => void;

const MOST_DETAIL = 15;
const between = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Goes through the octaves, each finer than the one before: gives a function how much each counts, how strong it is and how fine */
function eachOctave(n: number, { detail: given, roughness, lacunarity }: Octaves, f: (share: Column, strength: Column, freq: Column, first: boolean) => void): void {
  const [share, strength, freq] = [filled(n, 1), filled(n, 1), filled(n, 1)];
  const detail = given.map((d) => between(d, 0, MOST_DETAIL));
  const most = detail.reduce((m, d) => Math.max(m, d), 0);
  for (let k = 0; k <= Math.ceil(most); k++) {
    if (k) {
      for (let i = 0; i < n; i++) {
        share[i] = between((detail[i] ?? 0) - k + 1, 0, 1);
        strength[i] = (strength[i] ?? 0) * (roughness[i] ?? 0);
        freq[i] = (freq[i] ?? 0) * (lacunarity[i] ?? 0);
      }
    }
    f(share, strength, freq, k === 0);
  }
}

function summed(place: Place, octaves: Octaves, add: AddOctave): void {
  const n = octaves.detail.length;
  const noise = new Float32Array(n);
  eachOctave(n, octaves, (share, strength, freq, first) => {
    smooth(noise, freq, place);
    add(noise, share, strength, first);
  });
}
/** The octaves' mean, by their strength: 0 to 1 */
export function meanNoise(place: Place, octaves: Octaves): Column {
  const n = octaves.detail.length;
  const [out, sum, all] = [filled(n, 0.5), new Float32Array(n), new Float32Array(n)];
  summed(place, octaves, (noise, share, strength) => {
    for (let i = 0; i < n; i++) {
      const s = strength[i] ?? 0;
      const total = (sum[i] ?? 0) + s * (noise[i] ?? 0);
      const weight = (all[i] ?? 0) + s;
      const v = out[i] ?? 0;
      out[i] = v + (share[i] ?? 0) * (0.5 + (0.5 * total) / weight - v);
      sum[i] = total;
      all[i] = weight;
    }
  });
  return out;
}

/** Ways to put octaves together, after Musgrave ("Texturing and Modeling: A Procedural Approach") */
const KINDS: Record<string, ((n: number, offset: Column, gain: Column) => { out: Column; add: AddOctave }) | undefined> = {
  FBM(n) {
    const out = new Float32Array(n);
    return {
      out,
      add(noise, share, strength) {
        for (let i = 0; i < n; i++) out[i] = (out[i] ?? 0) + (share[i] ?? 0) * (strength[i] ?? 0) * (noise[i] ?? 0);
      }
    };
  },
  MULTIFRACTAL(n) {
    const out = filled(n, 1);
    return {
      out,
      add(noise, share, strength) {
        for (let i = 0; i < n; i++) out[i] = (out[i] ?? 0) * (1 + (share[i] ?? 0) * (strength[i] ?? 0) * (noise[i] ?? 0));
      }
    };
  },
  HETERO_TERRAIN(n, offset) {
    const out = new Float32Array(n);
    return {
      out,
      add(noise, share, strength, first) {
        for (let i = 0; i < n; i++) {
          const v = out[i] ?? 0;
          out[i] = v + (share[i] ?? 0) * (strength[i] ?? 0) * ((noise[i] ?? 0) + (offset[i] ?? 0)) * (first ? 1 : v);
        }
      }
    };
  },
  HYBRID_MULTIFRACTAL(n, offset, gain) {
    const [out, weight] = [new Float32Array(n), filled(n, 1)];
    return {
      out,
      add(noise, share, strength) {
        for (let i = 0; i < n; i++) {
          const w = Math.min(1, weight[i] ?? 0);
          if (w <= 0.001) continue;
          const v = w * (strength[i] ?? 0) * ((noise[i] ?? 0) + (offset[i] ?? 0));
          out[i] = (out[i] ?? 0) + (share[i] ?? 0) * v;
          weight[i] = v * (gain[i] ?? 0);
        }
      }
    };
  },
  RIDGED_MULTIFRACTAL(n, offset, gain) {
    const [out, last] = [new Float32Array(n), new Float32Array(n)];
    return {
      out,
      add(noise, share, strength, first) {
        for (let i = 0; i < n; i++) {
          // Only whole octaves count here
          if ((share[i] ?? 0) < 1) continue;
          const ridge = (offset[i] ?? 0) - Math.abs(noise[i] ?? 0);
          const v = ridge * ridge * (first ? 1 : between((last[i] ?? 0) * (gain[i] ?? 0), 0, 1));
          out[i] = (out[i] ?? 0) + v * (strength[i] ?? 0);
          last[i] = v;
        }
      }
    };
  }
};

/** The place a node reads its texture at, made larger by its Scale: W alone in one dimension, and after the others in four */
function scaledPlace(c: NodeCall, dimensions: string): Place {
  const own = dimensions === '1D' ? [c.number('W')] : dimensions === '4D' ? [...c.place(), c.number('W')] : c.place().slice(0, dimensions === '2D' ? 2 : 3);
  const scale = c.number('Scale');
  return own.map((col) => {
    const out = new Float32Array(c.n);
    for (let i = 0; i < c.n; i++) {
      const v = (col[i] ?? 0) * (scale[i] ?? 0);
      out[i] = Number.isFinite(v) ? v : 0;
    }
    return out;
  });
}
/** Another part of the noise, far enough to look unlike this one, and near enough to zero for a small feature to keep its digits */
const elsewhere = (place: Place, by: number): Place => place.map((col, axis) => col.map((v) => v + by + 2.47 * axis));
// Noise is zero at every whole number. So the parts the other two colors and the distortion are read from lie between
// those, and the distortion's about a quarter from each color's: right on it, it would make the noise it moves weaker,
// and half way stronger
const GREEN = 7.55;
const BLUE = 14.9;
const distortion = (axis: number): number => 23.25 + 5 * axis;
/** Moves the place by noise */
function distorted(place: Place, by: Column): Place {
  if (!by.some((d) => d !== 0)) return place;
  const once = filled(by.length, 1);
  return place.map((col, axis) => {
    const way = new Float32Array(by.length);
    smooth(way, once, elsewhere(place, distortion(axis)));
    for (let i = 0; i < way.length; i++) way[i] = (col[i] ?? 0) + (by[i] ?? 0) * (way[i] ?? 0);
    return way;
  });
}
/** Works a thing out when it is first asked for, and once */
function later<T>(make: () => T): () => T {
  let made: { v: T } | undefined;
  return () => (made ??= { v: make() }).v;
}
const atLeast0 = (v: Column): Column => v.map((x) => Math.max(0, x));

function noiseTexture(c: NodeCall): ReturnType<NodeFn> {
  const { props } = c.node;
  const place = later(() => distorted(scaledPlace(c, String(props.get('noise_dimensions'))), c.number('Distortion')));
  const octaves = later((): Octaves => ({ detail: c.number('Detail'), roughness: atLeast0(c.number('Roughness')), lacunarity: c.number('Lacunarity') }));
  const kind = KINDS[String(props.get('noise_type'))] ?? KINDS.FBM;
  const mean = props.get('noise_type') === 'FBM' && props.get('normalize') === true;
  const read = (at: Place): Column => {
    const made = mean ? undefined : kind?.(c.n, c.number('Offset'), c.number('Gain'));
    if (!made) return meanNoise(at, octaves());
    summed(at, octaves(), made.add);
    return made.out;
  };
  const fac = later(() => read(place()));
  return { Fac: fac, Color: (): Columns => [fac(), read(elsewhere(place(), GREEN)), read(elsewhere(place(), BLUE))] };
}

/** Random numbers for the exact bits of a place */
function whiteNoise(c: NodeCall): ReturnType<NodeFn> {
  const size = String(c.node.props.get('noise_dimensions'));
  const at = size === '1D' ? [] : c.vector('Vector').slice(0, size === '2D' ? 2 : 3);
  if (size === '1D' || size === '4D') at.push(c.number('W'));
  const state = new Int32Array(c.n);
  for (const col of at) {
    const bits = new Int32Array(col.buffer, col.byteOffset, c.n);
    // -0 is the same place as 0
    for (let i = 0; i < c.n; i++) state[i] = mixed(Math.imul(state[i] ?? 0, PX) + (col[i] ? (bits[i] ?? 0) : 0) + PY);
  }
  const channel = (k: number): Column => {
    const out = new Float32Array(c.n);
    for (let i = 0; i < c.n; i++) out[i] = unit((state[i] ?? 0) + Math.imul(k, PZ));
    return out;
  };
  const value = later(() => channel(0));
  return { Value: value, Color: (): Columns => [value(), channel(1), channel(2)] };
}
const PRIMES = [PX, PY, PZ, PW] as const;
/** The cells round the points of a batch, each with a point of its own scattered in it */
class Cells {
  readonly n: number;
  readonly dimensions: number;
  /** The cell each point is in, and where in it: a column for each of four dimensions */
  readonly own: Int32Array;
  readonly within: Four<Column>;
  /** What makes a random number of 32 bits how far a cell's point is scattered in the first dimension, and which of the others there are */
  readonly loose: Float64Array;
  readonly has: Four<number>;
  /** The cells round one: how far away each is, and how its number differs. The first dimension goes fastest: a smooth distance depends on the order */
  readonly count: number;
  readonly steps: Four<Float64Array>;
  readonly numbers: Int32Array;

  constructor(place: Place, freq: Column, randomness: Column, reach: number) {
    const n = (this.n = freq.length);
    const wide = 2 * reach + 1;
    const count = (this.count = wide ** place.length);
    this.dimensions = place.length;
    const step = (axis: number): Float64Array => Float64Array.from({ length: count }, (_, k) => (axis < place.length ? (Math.floor(k / wide ** axis) % wide) - reach : 0));
    this.steps = [step(0), step(1), step(2), step(3)];
    this.numbers = Int32Array.from({ length: count }, (_, k) => this.steps.reduce((sum, of, axis) => sum + Math.imul(of[k] ?? 0, PRIMES[axis] ?? 0), 0));
    this.has = [1, Number(place.length > 1), Number(place.length > 2), Number(place.length > 3)];
    this.loose = new Float64Array(n);
    for (let i = 0; i < n; i++) this.loose[i] = between(randomness[i] ?? 0, 0, 1) / 2 ** 32;
    this.own = new Int32Array(n);
    const within = (axis: number): Column => {
      const out = new Float32Array(n);
      const col = place[axis];
      if (!col) return out;
      const prime = PRIMES[axis] ?? 0;
      for (let i = 0; i < n; i++) {
        const x = (col[i] ?? 0) * (freq[i] ?? 0);
        const cell = Math.floor(x);
        out[i] = x - cell;
        this.own[i] = (this.own[i] ?? 0) + Math.imul(cell, prime);
      }
      return out;
    };
    this.within = [within(0), within(1), within(2), within(3)];
  }

  /** What is random about a cell round each point, and the way from the point to the cell's, a column for each dimension there is */
  pick(which: Int32Array): { id: Int32Array; way: Column[] } {
    const { n, own, loose, numbers } = this;
    const id = new Int32Array(n);
    for (let i = 0; i < n; i++) id[i] = mixed((own[i] ?? 0) + (numbers[which[i] ?? 0] ?? 0));
    const way = this.within.slice(0, this.dimensions).map((within, axis) => {
      const out = new Float32Array(n);
      const steps = this.steps[axis] ?? loose;
      const prime = PRIMES[axis] ?? 0;
      for (let i = 0; i < n; i++) out[i] = (steps[which[i] ?? 0] ?? 0) - (within[i] ?? 0) + scattered(id[i] ?? 0, prime, loose[i] ?? 0);
      return out;
    });
    return { id, way };
  }
  /** Takes the cells round the one picked for each point, no more round the point's own */
  stepInto(which: Int32Array): void {
    const { n, own, numbers } = this;
    for (let i = 0; i < n; i++) own[i] = (own[i] ?? 0) + (numbers[which[i] ?? 0] ?? 0);
    for (const [axis, within] of this.within.entries()) {
      const steps = this.steps[axis] ?? this.loose;
      for (let i = 0; i < n; i++) within[i] = (within[i] ?? 0) - (steps[which[i] ?? 0] ?? 0);
    }
  }
}
type Four<T> = readonly [T, T, T, T];
const scattered = (id: number, prime: number, loose: number): number => (Math.imul(id, prime) >>> 0) * loose;
const hue = (id: number, k: number): number => unit(id + Math.imul(k + 1, PW));

// The ways to measure a distance, by number: a table of functions would keep the engine from putting them into the loops
const METRICS = ['EUCLIDEAN', 'MANHATTAN', 'CHEBYCHEV', 'MINKOWSKI'];
const EUCLIDEAN = 0;
const power = (v: number, exponent: number): number => (v ? Math.abs(v) ** exponent : 0);
/** What can be compared in the place of a distance */
function gap(metric: number, x: number, y: number, z: number, w: number, exponent: number): number {
  if (metric === EUCLIDEAN) return x * x + y * y + z * z + w * w;
  if (metric === 1) return Math.abs(x) + Math.abs(y) + Math.abs(z) + Math.abs(w);
  if (metric === 2) return Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w));
  return power(x, exponent) + power(y, exponent) + power(z, exponent) + power(w, exponent);
}
/** The distance a gap stands for */
const distanceOf = (metric: number, v: number, exponent: number): number => (metric === EUCLIDEAN ? Math.sqrt(v) : metric < 3 ? v : exponent ? v ** (1 / exponent) : 0);

interface Voronoi {
  metric: number;
  exponent: Column;
  smoothness: Column;
  /** Whether more than the distance is asked for */
  whole: boolean;
}
/** What one octave of cells gives at each point: a distance and, if they are asked for, the color of the cell's point and the way to it, a column for each dimension */
interface Layer {
  distance: Column;
  color: readonly Column[];
  way: readonly Column[];
}
type Feature = (cells: Cells, v: Voronoi) => Layer;

/** The cells with the nearest point and the second nearest one, and the gaps to these */
function ranked(cells: Cells, metric: number, exponent: Column): { near: Column; next: Column; a: Int32Array; b: Int32Array } {
  const { n, own, loose, count, numbers } = cells;
  const [fx, fy, fz, fw] = cells.within;
  const [sx, sy, sz, sw] = cells.steps;
  const [, hasY, hasZ, hasW] = cells.has;
  const [nears, nexts, as, bs] = [new Float32Array(n), new Float32Array(n), new Int32Array(n), new Int32Array(n)];
  for (let i = 0; i < n; i++) {
    const cell = own[i] ?? 0;
    const x = fx[i] ?? 0;
    const y = fy[i] ?? 0;
    const z = fz[i] ?? 0;
    const w = fw[i] ?? 0;
    const r = loose[i] ?? 0;
    const ry = r * hasY;
    const rz = r * hasZ;
    const rw = r * hasW;
    const e = exponent[i] ?? 0;
    let near = Infinity;
    let next = Infinity;
    let a = 0;
    let b = 0;
    for (let k = 0; k < count; k++) {
      const h = mixed(cell + (numbers[k] ?? 0));
      const d = gap(metric, (sx[k] ?? 0) - x + scattered(h, PX, r), (sy[k] ?? 0) - y + scattered(h, PY, ry), (sz[k] ?? 0) - z + scattered(h, PZ, rz), (sw[k] ?? 0) - w + scattered(h, PW, rw), e);
      if (d < near) {
        next = near;
        b = a;
        near = d;
        a = k;
      } else if (d < next) {
        next = d;
        b = k;
      }
    }
    nears[i] = near;
    nexts[i] = next;
    as[i] = a;
    bs[i] = b;
  }
  return { near: nears, next: nexts, a: as, b: bs };
}
const colors = (n: number): Columns => [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
/** The nearest point, or the second nearest */
const nearest =
  (second: boolean): Feature =>
  (cells, { metric, exponent, whole }) => {
    const { near, next, a, b } = ranked(cells, metric, exponent);
    const distance = (second ? next : near).map((v, i) => distanceOf(metric, v, exponent[i] ?? 0));
    if (!whole) return { distance, color: [], way: [] };
    const { id, way } = cells.pick(second ? b : a);
    return { distance, color: [0, 1, 2].map((k) => Float32Array.from(distance, (_, i) => hue(id[i] ?? 0, k))), way };
  };
/** The nearest point, one cell flowing into the next (Quilez, "Smooth Voronoi") */
const smoothed: Feature = (cells, { metric, exponent, smoothness, whole }) => {
  const { n, own, loose, count, numbers } = cells;
  const [fx, fy, fz, fw] = cells.within;
  const [sx, sy, sz, sw] = cells.steps;
  const [, hasY, hasZ, hasW] = cells.has;
  const distance = new Float32Array(n);
  const color = whole ? colors(n) : [];
  const ways = whole ? cells.within.slice(0, cells.dimensions).map(() => new Float32Array(n)) : [];
  const [red, green, blue, wx, wy, wz, ww] = [0, 1, 2, 3, 4, 5, 6] as const;
  const now = new Float64Array(7);
  const flow = (k: number, v: number, much: number, less: number): void => {
    now[k] = (now[k] ?? 0) + (v - (now[k] ?? 0)) * much - less;
  };
  for (let i = 0; i < n; i++) {
    const cell = own[i] ?? 0;
    const x = fx[i] ?? 0;
    const y = fy[i] ?? 0;
    const z = fz[i] ?? 0;
    const w = fw[i] ?? 0;
    const r = loose[i] ?? 0;
    const ry = r * hasY;
    const rz = r * hasZ;
    const rw = r * hasW;
    const e = exponent[i] ?? 0;
    const s = Math.max(1e-9, between(smoothness[i] ?? 0, 0, 1) / 2);
    let near = 1e9;
    for (let k = 0; k < count; k++) {
      const h = mixed(cell + (numbers[k] ?? 0));
      const vx = (sx[k] ?? 0) - x + scattered(h, PX, r);
      const vy = (sy[k] ?? 0) - y + scattered(h, PY, ry);
      const vz = (sz[k] ?? 0) - z + scattered(h, PZ, rz);
      const vw = (sw[k] ?? 0) - w + scattered(h, PW, rw);
      const d = distanceOf(metric, gap(metric, vx, vy, vz, vw, e), e);
      const t = 0.5 + (0.5 * (near - d)) / s;
      if (t <= 0) continue;
      const much = t < 1 ? t * t * (3 - 2 * t) : 1;
      const less = s * much * (1 - much);
      near += (d - near) * much - less;
      if (!whole) continue;
      const little = less / (1 + 3 * s);
      flow(red, hue(h, red), much, little);
      flow(green, hue(h, green), much, little);
      flow(blue, hue(h, blue), much, little);
      flow(wx, vx, much, little);
      flow(wy, vy, much, little);
      flow(wz, vz, much, little);
      flow(ww, vw, much, little);
    }
    distance[i] = near;
    for (let k = 0; k < color.length; k++) (color[k] ?? distance)[i] = now[k] ?? 0;
    for (let k = 0; k < ways.length; k++) (ways[k] ?? distance)[i] = now[wx + k] ?? 0;
  }
  return { distance, color, way: ways };
};
/** Goes through the cells round each point that are not the one picked. Gives how far the border half way between the two cells' points is (Quilez, "Voronoi Borders"), or the square of how far these are apart */
function others(cells: Cells, way: readonly Column[], toBorder: boolean): Column {
  const { n, own, loose, count, numbers } = cells;
  const [fx, fy, fz, fw] = cells.within;
  const [sx, sy, sz, sw] = cells.steps;
  const [, hasY, hasZ, hasW] = cells.has;
  const out = new Float32Array(n);
  const [ax = out, ay = out, az = out, aw = out] = way;
  for (let i = 0; i < n; i++) {
    const cell = own[i] ?? 0;
    const x = fx[i] ?? 0;
    const y = fy[i] ?? 0;
    const z = fz[i] ?? 0;
    const w = fw[i] ?? 0;
    const r = loose[i] ?? 0;
    const ry = r * hasY;
    const rz = r * hasZ;
    const rw = r * hasW;
    const px = ax[i] ?? 0;
    const py = (ay[i] ?? 0) * hasY;
    const pz = (az[i] ?? 0) * hasZ;
    const pw = (aw[i] ?? 0) * hasW;
    const square = px * px + py * py + pz * pz + pw * pw;
    let least = Infinity;
    for (let k = 0; k < count; k++) {
      const h = mixed(cell + (numbers[k] ?? 0));
      const vx = (sx[k] ?? 0) - x + scattered(h, PX, r);
      const vy = (sy[k] ?? 0) - y + scattered(h, PY, ry);
      const vz = (sz[k] ?? 0) - z + scattered(h, PZ, rz);
      const vw = (sw[k] ?? 0) - w + scattered(h, PW, rw);
      const apart = (vx - px) * (vx - px) + (vy - py) * (vy - py) + (vz - pz) * (vz - pz) + (vw - pw) * (vw - pw);
      // The cell itself is nothing apart
      if (apart < 1e-6) continue;
      const v = toBorder ? (vx * vx + vy * vy + vz * vz + vw * vw - square) / (2 * Math.sqrt(apart)) : apart;
      if (v < least) least = v;
    }
    out[i] = least;
  }
  return out;
}
const toEdge: Feature = (cells, { exponent }) => ({ distance: others(cells, cells.pick(ranked(cells, EUCLIDEAN, exponent).a).way, true), color: [], way: [] });
/** The largest ball round the cell's point that touches no other such ball */
const radius: Feature = (cells, { exponent }) => {
  const { a } = ranked(cells, EUCLIDEAN, exponent);
  const { way } = cells.pick(a);
  cells.stepInto(a);
  return { distance: others(cells, way, false).map((v) => Math.sqrt(v) / 2), color: [], way: [] };
};
const FEATURES: Record<string, Feature | undefined> = { F1: nearest(false), F2: nearest(true), SMOOTH_F1: smoothed, DISTANCE_TO_EDGE: toEdge, N_SPHERE_RADIUS: radius };

function voronoi(c: NodeCall): ReturnType<NodeFn> {
  const { n, node } = c;
  const kind = String(node.props.get('feature'));
  const feature = FEATURES[kind] ?? nearest(false);
  const dimensions = String(node.props.get('voronoi_dimensions'));
  const metric = Math.max(0, METRICS.indexOf(String(node.props.get('distance'))));
  const reach = kind === 'SMOOTH_F1' ? 2 : 1;
  const place = later(() => scaledPlace(c, dimensions));
  const randomness = later(() => c.number('Randomness'));
  const given = later(() => ({ metric, exponent: c.number('Exponent'), smoothness: c.number('Smoothness') }));
  const octaves = later((): Octaves => ({ detail: c.number('Detail'), roughness: c.number('Roughness').map((r) => between(r, 0, 1)), lacunarity: c.number('Lacunarity') }));
  const normalized = node.props.get('normalize') === true;
  /** The largest distance there can be in one octave */
  const largest = (): Column => {
    const { exponent } = given();
    const has = (k: number): number => Number(k < place().length);
    return exponent.map((e, i) => distanceOf(metric, gap(metric, has(0), has(1), has(2), has(3), e), e) * (0.5 + 0.5 * between(randomness()[i] ?? 0, 0, 1)) * (kind === 'F2' ? 2 : 1));
  };

  /** The octaves' distances and colors are summed; their places go from one to the next */
  const run = (whole: boolean): Layer => {
    const [distance, all, much] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    const color = whole ? colors(n) : [];
    const way = whole ? place().map(() => new Float32Array(n)) : [];
    const scale = c.number('Scale');
    const plus = (into: Column, from: Column): void => {
      for (let i = 0; i < n; i++) into[i] = (into[i] ?? 0) + (much[i] ?? 0) * (from[i] ?? 0);
    };
    eachOctave(n, octaves(), (share, strength, freq) => {
      const layer = feature(new Cells(place(), freq, randomness(), reach), { ...given(), whole });
      for (let i = 0; i < n; i++) {
        much[i] = (share[i] ?? 0) * (strength[i] ?? 0);
        all[i] = (all[i] ?? 0) + (much[i] ?? 0);
      }
      plus(distance, layer.distance);
      color.forEach((col, k) => plus(col, layer.color[k] ?? distance));
      way.forEach((col, axis) => {
        const [at, to] = [place()[axis] ?? col, layer.way[axis] ?? col];
        for (let i = 0; i < n; i++) {
          const f = freq[i] ?? 0;
          const there = ((at[i] ?? 0) * f + (to[i] ?? 0)) / (f * (scale[i] ?? 0));
          col[i] = (col[i] ?? 0) + (much[i] ?? 0) * ((Number.isFinite(there) ? there : 0) - (col[i] ?? 0));
        }
      });
    });
    if (normalized) {
      const most = largest();
      for (let i = 0; i < n; i++) distance[i] = (distance[i] ?? 0) / ((all[i] ?? 1) * (most[i] ?? 1));
      for (const col of color) for (let i = 0; i < n; i++) col[i] = (col[i] ?? 0) / (all[i] ?? 1);
    }
    return { distance, color, way };
  };
  /** The borders of a finer octave cut into the cells of the one before */
  const edges = (): Column => {
    const [out, most] = [filled(n, Infinity), new Float32Array(n)];
    eachOctave(n, octaves(), (share, strength, freq, first) => {
      const { distance } = feature(new Cells(place(), freq, randomness(), reach), { ...given(), whole: false });
      for (let i = 0; i < n; i++) {
        const much = (share[i] ?? 0) * (strength[i] ?? 0);
        const [d, m, f] = [out[i] ?? 0, most[i] ?? 0, freq[i] ?? 0];
        out[i] = first ? (distance[i] ?? 0) : d + much * (Math.min(d, (distance[i] ?? 0) / f) - d);
        most[i] = m + much * ((0.5 + 0.5 * between(randomness()[i] ?? 0, 0, 1)) / f - m);
      }
    });
    return normalized ? out.map((v, i) => v / (most[i] ?? 1)) : out;
  };
  const whole = later(() => run(true));
  const axis = (k: number): Column => whole().way[k] ?? filled(n, 0);
  return {
    Distance: () => (kind === 'DISTANCE_TO_EDGE' ? edges() : run(false).distance),
    Radius: () => feature(new Cells(place(), filled(n, 1), randomness(), reach), { ...given(), whole: false }).distance,
    Color: (): Columns => [whole().color[0] ?? axis(4), whole().color[1] ?? axis(4), whole().color[2] ?? axis(4)],
    Position: (): Columns => (dimensions === '1D' ? [axis(4), axis(4), axis(4)] : [axis(0), axis(1), axis(2)]),
    W: () => axis(dimensions === '1D' ? 0 : 3)
  };
}

export const NOISE_NODES: Record<string, NodeFn> = { ShaderNodeTexNoise: noiseTexture, ShaderNodeTexVoronoi: voronoi, ShaderNodeTexWhiteNoise: whiteNoise };
