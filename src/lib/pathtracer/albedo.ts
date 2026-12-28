// How much of the light the microfacets send back after one reflection. Light that meets a second facet is lost to
// the single-reflection formulas (more the rougher the surface, up to half of it), so a surface darkens where a real
// one does not. With this table the renderers give that light back (cpu/bsdf.ts, gpu/wgsl/bsdf.ts).
//
// For a view direction (the cosine of its angle to the normal) and a roughness the table holds two numbers, for
// facets that reflect everything:
//   once  the share of the light that leaves after one reflection
//   edge  that share weighed by (1 − cos θ)⁵ at the facet, the part of Schlick's Fresnel that does not depend on the
//         material, so that facets reflecting f0 + (1 − f0)(1 − cos θ)⁵ send back f0·(once − edge) + edge
// a third for the sheen (below):
//   sheen the share of the light from the direction that the sheen's lobe reflects, for a sheen colour of 1
// and a fourth that is the same along a row:
//   mean  'once' over all directions the light may come from, each weighed by its cosine: of the light that has met
//         one facet and not left, the share that leaves after the next (Kulla & Conty 2017)
// The table is the same for every scene; prepare.ts puts it at the end of the tables, where both renderers read it
// with the same weights.
import { put } from './layout.ts';
import { at } from './vec.ts';

/** Entries along each axis; entry i stands at (i + 0.5) / ALBEDO_SIZE of the cosine, and of the roughness */
export const ALBEDO_SIZE = 32;
/** Words of an entry, and where each of its numbers is */
export const ALBEDO_WORDS = 4;
export const ALBEDO = { once: 0, edge: 1, sheen: 2, mean: 3 } as const;
/** Directions tried for an entry */
const TRIES = 2304;
/** The golden ratio's fraction: try n takes n times this (mod 1) as its second number, which spreads the tries evenly over both */
const GOLDEN = 0.6180339887498949;

const lambda = (alpha: number, z: number): number => (Math.sqrt(1 + (alpha * alpha * (1 - z * z)) / (z * z)) - 1) / 2;

/** The cosine and the sine of the angle each try turns around the normal: the same for every entry of a table */
function turns(tries: number): { cos: Float64Array; sin: Float64Array } {
  const cos = new Float64Array(tries);
  const sin = new Float64Array(tries);
  for (let n = 0; n < tries; n++) {
    const phi = 2 * Math.PI * ((n * GOLDEN) % 1);
    cos[n] = Math.cos(phi);
    sin[n] = Math.sin(phi);
  }
  return { cos, sin };
}

let table: Float32Array | undefined;

/**
 * The table, made on first use: ALBEDO_SIZE rows of roughness, each ALBEDO_SIZE entries of cosine. What a try's
 * numbers have in common along a row or over the whole table is worked out once (a scene waits for the table before
 * its first sample)
 */
export function albedoTable(): Float32Array {
  if (table) return table;
  const made = new Float32Array(ALBEDO_SIZE * ALBEDO_SIZE * ALBEDO_WORDS);
  const turn = turns(TRIES);
  // The sheen's directions, spread evenly over the hemisphere: each one's height and x
  const sheenZ = Float64Array.from({ length: TRIES }, (_, n) => (n + 0.5) / TRIES);
  const sheenX = sheenZ.map((wz, n) => Math.sqrt(1 - wz * wz) * at(turn.cos, n));
  const sheenIn = new Float64Array(TRIES);
  for (let j = 0; j < ALBEDO_SIZE; j++) {
    const roughness = (j + 0.5) / ALBEDO_SIZE;
    const alpha = Math.max(roughness * roughness, 1e-3);
    const fibres = sheenAlpha(roughness);
    for (let n = 0; n < TRIES; n++) sheenIn[n] = sheenLambda(at(sheenZ, n), fibres);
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
        const cz = (1 - (n + 0.5) / TRIES) * (1 + sz) - sz;
        const r = Math.sqrt(Math.max(0, 1 - cz * cz));
        const mx = (r * (turn.cos[n] ?? 0) + sx) * alpha;
        const my = r * (turn.sin[n] ?? 0) * alpha;
        const mz = cz + sz;
        const ml = Math.sqrt(mx * mx + my * my + mz * mz);
        const cos = (x * mx + z * mz) / ml;
        const wz = (2 * cos * mz) / ml - z;
        if (!(wz > 0)) continue;
        // What the height-correlated masking lets through of what the facets seen from the direction reflect
        const share = (1 + lo) / (1 + lo + lambda(alpha, wz));
        once += share;
        const e = Math.max(1 - cos, 0);
        edge += share * e * e * e * e * e;
      }
      // The sheen's lobe over its directions
      const sheenOut = sheenLambda(z, fibres);
      let sheen = 0;
      for (let n = 0; n < TRIES; n++) {
        const wz = sheenZ[n] ?? 0;
        sheen += sheenFibres(fibres, (z + wz) / Math.sqrt(2 + 2 * (x * (sheenX[n] ?? 0) + z * wz))) / ((1 + sheenOut + (sheenIn[n] ?? 0)) * 4 * z);
      }
      put(made, (j * ALBEDO_SIZE + i) * ALBEDO_WORDS, ALBEDO, { once: once / TRIES, edge: edge / TRIES, sheen: (sheen / TRIES) * 2 * Math.PI });
    }
    let mean = 0;
    for (let i = 0; i < ALBEDO_SIZE; i++) mean += (at(made, (j * ALBEDO_SIZE + i) * ALBEDO_WORDS + ALBEDO.once) * 2 * (i + 0.5)) / (ALBEDO_SIZE * ALBEDO_SIZE);
    for (let i = 0; i < ALBEDO_SIZE; i++) made[(j * ALBEDO_SIZE + i) * ALBEDO_WORDS + ALBEDO.mean] = mean;
  }
  table = made;
  return made;
}

// Sheen (glTF's): the lobe of a cloth's fibres, brightest where the light skims the surface. "Charlie", Estevez &
// Kulla 2017, with the numbers three-gpu-pathtracer gives it (its sheen.wgsl.js; MIT, NOTICE.txt): the paper's fit
// of the shadowing, a roughness of 0.07 at least, and the roughness squared where the fit takes the roughness.
const SHEEN_FIT_ROUGH = [21.5473, 3.82987, 0.19823, -1.9776, -4.32054];
const SHEEN_FIT_SMOOTH = [25.3245, 3.32435, 0.16801, -1.27393, -4.85967];

function sheenLambda(cos: number, alpha: number): number {
  const t = (1 - alpha) * (1 - alpha);
  const p = (i: number): number => at(SHEEN_FIT_ROUGH, i) * (1 - t) + at(SHEEN_FIT_SMOOTH, i) * t;
  const l = (x: number): number => p(0) / (1 + p(1) * Math.pow(x, p(2))) + p(3) * x + p(4);
  return cos < 0.5 ? Math.exp(l(cos)) : Math.exp(2 * l(0.5) - l(Math.max(1 - cos, 0)));
}

const sheenAlpha = (roughness: number): number => Math.max(roughness, 0.07) ** 2;

/** How many of the fibres face the direction halfway between wo and wi (its cosine) */
const sheenFibres = (alpha: number, cosH: number): number => ((2 + 1 / alpha) * Math.pow(Math.max(1 - cosH * cosH, 0.001), 0.5 / alpha)) / (2 * Math.PI);

/** The sheen's f·cos(wi) for a sheen colour of 1, from the cosines of wo, wi and the direction halfway between them */
export function sheenLobe(roughness: number, cosO: number, cosI: number, cosH: number): number {
  const alpha = sheenAlpha(roughness);
  return sheenFibres(alpha, cosH) / ((1 + sheenLambda(cosO, alpha) + sheenLambda(cosI, alpha)) * 4 * cosO);
}

/** The table's sheen for a cosine and the sheen's roughness, weighed as albedoAt weighs */
export const sheenAlbedoAt = (floats: Float32Array, start: number, cos: number, roughness: number): number => entriesAt(floats, start, cos, roughness)[ALBEDO.sheen];

/** once, edge and mean for a cosine and a roughness, weighed from the four entries around (floats: the tables, start: where the table is in them, in words) */
export function albedoAt(floats: Float32Array, start: number, cos: number, roughness: number): [number, number, number] {
  const entry = entriesAt(floats, start, cos, roughness);
  return [entry[ALBEDO.once], entry[ALBEDO.edge], entry[ALBEDO.mean]];
}

function entriesAt(floats: Float32Array, start: number, cos: number, roughness: number): [number, number, number, number] {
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
  return [weigh(0), weigh(1), weigh(2), weigh(3)];
}

// Glass (a rough boundary between two indices of refraction) loses light the same way: what meets a second facet.
// Its table holds, for a view direction, a roughness and an index of refraction, the share of the light that the
// first facet reflects or lets through, seen from outside the glass and from inside it.

/** Entries along the cosine and along the roughness, placed as the first table's are */
export const GLASS_SIZE = 32;
/** Entries along the index of refraction: entry k stands at 1 + k × GLASS_IOR_STEP */
export const GLASS_IORS = 8;
export const GLASS_IOR_STEP = 0.25;
/** Words of an entry, and where its two shares are: the one seen from outside the glass and the one from inside */
export const GLASS_WORDS = 4;
export const GLASS = { outside: 0, inside: 1 } as const;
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

/**
 * The glass's table, made on first use: for each index of refraction GLASS_SIZE rows of roughness, each GLASS_SIZE
 * entries of cosine. A try's facet and what it reflects upward do not depend on the index: they are worked out once
 * for a cosine and a roughness, and each index and side takes them from there
 */
export function glassTable(): Float32Array {
  if (glass) return glass;
  const made = new Float32Array(GLASS_IORS * GLASS_SIZE * GLASS_SIZE * GLASS_WORDS);
  const turn = turns(GLASS_TRIES);
  // For each try: the cosine at its facet, the facet's height, and what the masking lets out upward of what it
  // reflects there (0 where the reflection goes down)
  const facetCos = new Float64Array(GLASS_TRIES);
  const facetZ = new Float64Array(GLASS_TRIES);
  const upward = new Float64Array(GLASS_TRIES);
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
      for (let t = 0; t < GLASS_TRIES; t++) {
        const cz = (1 - (t + 0.5) / GLASS_TRIES) * (1 + sz) - sz;
        const r = Math.sqrt(Math.max(0, 1 - cz * cz));
        const mx = (r * (turn.cos[t] ?? 0) + sx) * alpha;
        const my = r * (turn.sin[t] ?? 0) * alpha;
        const mz = cz + sz;
        const ml = Math.sqrt(mx * mx + my * my + mz * mz);
        const cos = (x * mx + z * mz) / ml;
        const up = (2 * cos * mz) / ml - z;
        facetCos[t] = cos;
        facetZ[t] = mz / ml;
        upward[t] = up > 0 ? 1 + lo + lambda(alpha, up) : 0;
      }
      for (let n = 0; n < GLASS_IORS; n++) {
        for (const side of [GLASS.outside, GLASS.inside]) {
          const ior = 1 + n * GLASS_IOR_STEP;
          const eta = side === GLASS.outside ? ior : 1 / ior;
          let sum = 0;
          for (let t = 0; t < GLASS_TRIES; t++) {
            const cos = facetCos[t] ?? 0;
            const reflected = dielectric(cos, eta);
            const masked = upward[t] ?? 0;
            if (masked > 0) sum += (reflected * (1 + lo)) / masked;
            if (reflected < 1) {
              const down = -z / eta + (facetZ[t] ?? 0) * (cos / eta - Math.sqrt(Math.max(0, 1 - (1 - cos * cos) / (eta * eta))));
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
  const entry = (i: number, j: number, n: number): number => at(floats, start + ((n * GLASS_SIZE + j) * GLASS_SIZE + i) * GLASS_WORDS + (inside ? GLASS.inside : GLASS.outside));
  const layer = (n: number): number => (entry(x0, y0, n) * (1 - fx) + entry(x0 + 1, y0, n) * fx) * (1 - fy) + (entry(x0, y0 + 1, n) * (1 - fx) + entry(x0 + 1, y0 + 1, n) * fx) * fy;
  return layer(z0) * (1 - fz) + layer(z0 + 1) * fz;
}
