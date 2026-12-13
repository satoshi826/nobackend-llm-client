// How much of the light the microfacets send back after one reflection. Light that meets a second facet is lost to
// the single-reflection formulas (more the rougher the surface, up to half of it), so a surface darkens where a real
// one does not. With this table the renderers give that light back (cpu/bsdf.ts, gpu/shader.ts).
//
// For a view direction (the cosine of its angle to the normal) and a roughness the table holds two numbers, for
// facets that reflect everything:
//   once  the share of the light that leaves after one reflection
//   edge  that share weighed by (1 − cos θ)⁵ at the facet, the part of Schlick's Fresnel that does not depend on the
//         material, so that facets reflecting f0 + (1 − f0)(1 − cos θ)⁵ send back f0·(once − edge) + edge
// The table is the same for every scene; prepare.ts puts it at the end of the tables, where both renderers read it
// with the same weights.
import { at } from './vec.ts';

/** Entries along each axis; entry i stands at (i + 0.5) / ALBEDO_SIZE of the cosine, and of the roughness */
export const ALBEDO_SIZE = 32;
/** Words of an entry: once, edge, 2 unused */
export const ALBEDO_WORDS = 4;
/** Directions tried for an entry */
const TRIES = 2304;
/** The golden ratio's fraction: try n takes n times this (mod 1) as its second number, which spreads the tries evenly over both */
const GOLDEN = 0.6180339887498949;

const lambda = (alpha: number, z: number): number => (Math.sqrt(1 + (alpha * alpha * (1 - z * z)) / (z * z)) - 1) / 2;

let table: Float32Array | undefined;

/** The table, made on first use: ALBEDO_SIZE rows of roughness, each ALBEDO_SIZE entries of cosine */
export function albedoTable(): Float32Array {
  if (table) return table;
  const made = new Float32Array(ALBEDO_SIZE * ALBEDO_SIZE * ALBEDO_WORDS);
  for (let j = 0; j < ALBEDO_SIZE; j++) {
    const roughness = (j + 0.5) / ALBEDO_SIZE;
    const alpha = Math.max(roughness * roughness, 1e-3);
    for (let i = 0; i < ALBEDO_SIZE; i++) {
      const z = (i + 0.5) / ALBEDO_SIZE;
      const x = Math.sqrt(1 - z * z);
      // The facets seen from the direction, as sampleBsdf draws them, evenly over their two numbers
      const length = Math.hypot(x * alpha, z);
      const sx = (x * alpha) / length;
      const sz = z / length;
      const lo = lambda(alpha, z);
      let once = 0;
      let edge = 0;
      for (let n = 0; n < TRIES; n++) {
        const phi = 2 * Math.PI * ((n * GOLDEN) % 1);
        const cz = (1 - (n + 0.5) / TRIES) * (1 + sz) - sz;
        const r = Math.sqrt(Math.max(0, 1 - cz * cz));
        const mx = (r * Math.cos(phi) + sx) * alpha;
        const my = r * Math.sin(phi) * alpha;
        const mz = cz + sz;
        const ml = Math.hypot(mx, my, mz);
        const cos = (x * mx + z * mz) / ml;
        const wz = (2 * cos * mz) / ml - z;
        if (!(wz > 0)) continue;
        // What the height-correlated masking lets through of what the facets seen from the direction reflect
        const share = (1 + lo) / (1 + lo + lambda(alpha, wz));
        once += share;
        edge += share * Math.pow(Math.max(1 - cos, 0), 5);
      }
      made.set([once / TRIES, edge / TRIES], (j * ALBEDO_SIZE + i) * ALBEDO_WORDS);
    }
  }
  table = made;
  return made;
}

/** once and edge for a cosine and a roughness, weighed from the four entries around (floats: the tables, start: where the table is in them, in words) */
export function albedoAt(floats: Float32Array, start: number, cos: number, roughness: number): [number, number] {
  const last = ALBEDO_SIZE - 1;
  // Past the last entry (a cosine or a roughness of nearly 1) the line through the last two goes on
  const x = Math.max(cos * ALBEDO_SIZE - 0.5, 0);
  const y = Math.max(roughness * ALBEDO_SIZE - 0.5, 0);
  const x0 = Math.min(Math.floor(x), last - 1);
  const y0 = Math.min(Math.floor(y), last - 1);
  const fx = x - x0;
  const fy = y - y0;
  const entry = (i: number, j: number, k: number): number => at(floats, start + (j * ALBEDO_SIZE + i) * ALBEDO_WORDS + k);
  const weigh = (k: number): number =>
    (entry(x0, y0, k) * (1 - fx) + entry(x0 + 1, y0, k) * fx) * (1 - fy) + (entry(x0, y0 + 1, k) * (1 - fx) + entry(x0 + 1, y0 + 1, k) * fx) * fy;
  return [weigh(0), weigh(1)];
}

// Glass (a rough boundary between two indices of refraction) loses light the same way: what meets a second facet.
// Its table holds, for a view direction, a roughness and an index of refraction, the share of the light that the
// first facet reflects or lets through, seen from outside the glass and from inside it.

/** Entries along the cosine and along the roughness, placed as the first table's are */
export const GLASS_SIZE = 32;
/** Entries along the index of refraction: entry k stands at 1 + k × GLASS_IOR_STEP */
export const GLASS_IORS = 8;
export const GLASS_IOR_STEP = 0.25;
/** Words of an entry: the share from outside, the share from inside, 2 unused */
export const GLASS_WORDS = 4;
const GLASS_TRIES = 1024;

/** What a smooth boundary reflects of unpolarized light that meets it at `cos` (Fresnel); eta: the far side's index over the near side's */
export function dielectric(cos: number, eta: number): number {
  const k = 1 - (1 - cos * cos) / (eta * eta);
  if (!(k > 0)) return 1;
  const far = Math.sqrt(k);
  const s = (cos - eta * far) / (cos + eta * far);
  const p = (eta * cos - far) / (eta * cos + far);
  return (s * s + p * p) / 2;
}

let glass: Float32Array | undefined;

/** The glass's table, made on first use: for each index of refraction GLASS_SIZE rows of roughness, each GLASS_SIZE entries of cosine */
export function glassTable(): Float32Array {
  if (glass) return glass;
  const made = new Float32Array(GLASS_IORS * GLASS_SIZE * GLASS_SIZE * GLASS_WORDS);
  for (let n = 0; n < GLASS_IORS; n++) {
    for (let j = 0; j < GLASS_SIZE; j++) {
      const roughness = (j + 0.5) / GLASS_SIZE;
      const alpha = Math.max(roughness * roughness, 1e-3);
      for (let i = 0; i < GLASS_SIZE; i++) {
        const z = (i + 0.5) / GLASS_SIZE;
        const x = Math.sqrt(1 - z * z);
        const length = Math.hypot(x * alpha, z);
        const sx = (x * alpha) / length;
        const sz = z / length;
        const lo = lambda(alpha, z);
        for (let side = 0; side < 2; side++) {
          const ior = 1 + n * GLASS_IOR_STEP;
          const eta = side === 0 ? ior : 1 / ior;
          let sum = 0;
          for (let t = 0; t < GLASS_TRIES; t++) {
            const phi = 2 * Math.PI * ((t * GOLDEN) % 1);
            const cz = (1 - (t + 0.5) / GLASS_TRIES) * (1 + sz) - sz;
            const r = Math.sqrt(Math.max(0, 1 - cz * cz));
            const mx = (r * Math.cos(phi) + sx) * alpha;
            const my = r * Math.sin(phi) * alpha;
            const mz = cz + sz;
            const ml = Math.hypot(mx, my, mz);
            const cos = (x * mx + z * mz) / ml;
            const reflected = dielectric(cos, eta);
            const up = (2 * cos * mz) / ml - z;
            if (up > 0) sum += (reflected * (1 + lo)) / (1 + lo + lambda(alpha, up));
            if (reflected < 1) {
              const down = -z / eta + (mz / ml) * (cos / eta - Math.sqrt(Math.max(0, 1 - (1 - cos * cos) / (eta * eta))));
              if (down < 0) sum += ((1 - reflected) * (1 + lo)) / (1 + lo + lambda(alpha, down));
            }
          }
          made[((n * GLASS_SIZE + j) * GLASS_SIZE + i) * GLASS_WORDS + side] = sum / GLASS_TRIES;
        }
      }
    }
  }
  glass = made;
  return made;
}

/** The glass's share for a cosine, a roughness and an index of refraction, seen from inside it or from outside, weighed from the eight entries around */
export function glassAt(floats: Float32Array, start: number, cos: number, roughness: number, ior: number, inside: boolean): number {
  const x = Math.max(cos * GLASS_SIZE - 0.5, 0);
  const y = Math.max(roughness * GLASS_SIZE - 0.5, 0);
  const z = Math.min(Math.max((ior - 1) / GLASS_IOR_STEP, 0), GLASS_IORS - 1);
  const x0 = Math.min(Math.floor(x), GLASS_SIZE - 2);
  const y0 = Math.min(Math.floor(y), GLASS_SIZE - 2);
  const z0 = Math.min(Math.floor(z), GLASS_IORS - 2);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const entry = (i: number, j: number, n: number): number => at(floats, start + ((n * GLASS_SIZE + j) * GLASS_SIZE + i) * GLASS_WORDS + (inside ? 1 : 0));
  const layer = (n: number): number => (entry(x0, y0, n) * (1 - fx) + entry(x0 + 1, y0, n) * fx) * (1 - fy) + (entry(x0, y0 + 1, n) * (1 - fx) + entry(x0 + 1, y0 + 1, n) * fx) * fy;
  return layer(z0) * (1 - fz) + layer(z0 + 1) * fz;
}
