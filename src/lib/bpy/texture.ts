// The textures the Displace modifier moves vertices by: clouds, which is gradient noise of our own summed over octaves,
// and Voronoi, the distances to points of our own strewn over a grid. Their range, spread and size of features are
// those measured of Blender's; the values at a place are not Blender's
import { dot, length, scale, sub, type Vec3 } from './math';
import type { Texture } from './scene';

/** The texture at a place, about 0.5 */
export function textureAt(t: Texture, p: Vec3): number {
  return ((t.type === 'VORONOI' ? voronoi(t, p) : clouds(t, p)) - 0.5) * t.contrast + t.intensity - 0.5;
}

function clouds(t: Texture, p: Vec3): number {
  let [sum, weight] = [0, 0];
  for (let i = 0; i <= t.noiseDepth; i++) {
    const k = 2 ** i / t.noiseScale;
    const v = noise([p[0] * k, p[1] * k, p[2] * k]);
    sum += (t.noiseType === 'HARD_NOISE' ? Math.abs(v) : (v + 1) / 2) / 2 ** i;
    weight += 1 / 2 ** i;
  }
  return sum / weight;
}

/** The distances to the four nearest points, one point in each cell of the grid, summed by their weights */
function voronoi(t: Texture, p: Vec3): number {
  const at = scale(p, 1 / t.noiseScale);
  const cell = at.map(Math.floor);
  const near: number[] = [];
  for (let c = 0; c < 27; c++) {
    const [i, j, k] = [(cell[0] ?? 0) + (c % 3) - 1, (cell[1] ?? 0) + (Math.floor(c / 3) % 3) - 1, (cell[2] ?? 0) + Math.floor(c / 9) - 1];
    const h = hash(i, j, k);
    // Ten bits of the hash for each axis
    near.push(length(sub(at, [i + (h & 1023) / 1024, j + ((h >>> 10) & 1023) / 1024, k + ((h >>> 20) & 1023) / 1024])));
  }
  near.sort((a, b) => a - b);
  const all = t.weights.reduce((sum, w) => sum + Math.abs(w), 0);
  return all ? (Math.abs(t.weights.reduce((sum, w, n) => sum + w * (near[n] ?? 0), 0)) / all) * t.noiseIntensity : 0;
}

/** Brings the noise to the spread Blender's has */
const GAIN = 1.9;

/** Smooth noise, -1 to 1: between the corners of the cell the place is in, each with its own slope */
function noise(p: Vec3): number {
  const [x, y, z] = p.map(Math.floor);
  const f = p.map((c) => c - Math.floor(c));
  const [u = 0, v = 0, w = 0] = f.map((t) => t * t * t * (t * (t * 6 - 15) + 10));
  let sum = 0;
  for (let c = 0; c < 8; c++) {
    const [i, j, k] = [c & 1, (c >> 1) & 1, c >> 2];
    const share = (i ? u : 1 - u) * (j ? v : 1 - v) * (k ? w : 1 - w);
    sum += share * dot(slope((x ?? 0) + i, (y ?? 0) + j, (z ?? 0) + k), [(f[0] ?? 0) - i, (f[1] ?? 0) - j, (f[2] ?? 0) - k]);
  }
  return Math.max(-1, Math.min(1, sum * GAIN));
}

/** 32 bits for a corner of the grid, always the same ones */
function hash(i: number, j: number, k: number): number {
  let h = Math.imul(i, 0x27d4eb2f) ^ Math.imul(j, 0x165667b1) ^ Math.imul(k, 0x5bd1e995);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return h ^ (h >>> 15);
}

/** A direction for a corner of the grid */
function slope(i: number, j: number, k: number): Vec3 {
  const h = hash(i, j, k);
  const z = ((h & 0xffff) / 0x8000) - 1;
  const [a, r] = [((h >>> 16) / 0x8000) * Math.PI, Math.sqrt(Math.max(0, 1 - z * z))];
  return [r * Math.cos(a), r * Math.sin(a), z];
}
