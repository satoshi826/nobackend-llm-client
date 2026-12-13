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
/** Directions tried for an entry, along each of two axes */
const TRIES = 48;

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
      for (let a = 0; a < TRIES; a++) {
        const phi = (2 * Math.PI * (a + 0.5)) / TRIES;
        for (let b = 0; b < TRIES; b++) {
          const cz = (1 - (b + 0.5) / TRIES) * (1 + sz) - sz;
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
      }
      made.set([once / (TRIES * TRIES), edge / (TRIES * TRIES)], (j * ALBEDO_SIZE + i) * ALBEDO_WORDS);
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
