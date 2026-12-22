// Faces cut into triangles as Blender cuts them (the exporter, the Triangulate modifier, the Boolean's input)
import { at, type Vec3 } from './math';
import type { MeshData } from './mesh';

/**
 * The triangles of a face: a quad split from its first corner, or from its second when that split would fold it (its
 * two triangles facing apart, as Blender's is_quad_flip_v3_first_third_fast finds); other n-gons by ear clipping
 */
export function triangulate(me: MeshData, f: number): number[] {
  const n = at(me.loopTotal, f);
  const s = at(me.loopStart, f);
  if (n === 3) return [s, s + 1, s + 2];
  if (n === 4) {
    const [a, b, c, d] = me.faceVerts(f).map((v) => me.vert(v));
    if (a && b && c && d) {
      const d13 = sub3(c, a);
      if (dot3(crossV(sub3(b, a), d13), crossV(sub3(d, a), d13)) > 0) return [s, s + 1, s + 3, s + 1, s + 2, s + 3];
    }
    return [s, s + 1, s + 2, s, s + 2, s + 3];
  }
  return earClip(flatten(me.faceVerts(f).map((v) => me.vert(v)), me.faceNormal(f))).map((i) => s + i);
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => [Math.fround(a[0] - b[0]), Math.fround(a[1] - b[1]), Math.fround(a[2] - b[2])];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

type Flat = readonly [number, number];
/** Corners in the plane of a normal, where the face runs counter-clockwise */
export function flatten(vs: Vec3[], nrm: Vec3): Flat[] {
  const helper: Vec3 = Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(crossV(helper, nrm));
  const w = crossV(nrm, u);
  return vs.map((v) => [v[0] * u[0] + v[1] * u[1] + v[2] * u[2], v[0] * w[0] + v[1] * w[1] + v[2] * w[2]]);
}
const area2 = (A: Flat, B: Flat, C: Flat) => (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
/** How even a triangle is: its area by its perimeter */
const evenness = (A: Flat, B: Flat, C: Flat) => area2(A, B, C) / (Math.hypot(B[0] - A[0], B[1] - A[1]) + Math.hypot(C[0] - B[0], C[1] - B[1]) + Math.hypot(A[0] - C[0], A[1] - C[1]));

/**
 * What an edge b-d of two triangles (a, b, d) and (b, c, d) loses to a-c in their evenness: above zero when a-c makes
 * them more even. An edge that folds one of them loses infinitely, and a-c wins when both do
 */
function gain(a: Flat, b: Flat, c: Flat, d: Flat): number {
  if (area2(a, b, d) <= 0 || area2(b, c, d) <= 0) return Infinity;
  if (area2(a, b, c) <= 0 || area2(a, c, d) <= 0) return -Infinity;
  return evenness(a, b, c) + evenness(a, c, d) - evenness(a, b, d) - evenness(b, c, d);
}

/** Whether BEAUTY splits a quad from its first corner */
export const firstCornerSplits = ([a, b, c, d]: Flat[]): boolean => a !== undefined && b !== undefined && c !== undefined && d !== undefined && gain(a, b, c, d) > 1e-7;

/**
 * The ngon method BEAUTY: the edges that make the triangles most uneven are turned, the worst first, until none is
 * left. The sides of the triangles stay where the ears had them, and a triangle is listed at its first side
 */
export function beautify(p: Flat[], ears: number[]): number[] {
  // Side i runs from corner from[i] to that of the side after it, next[i]
  const from = [...ears];
  const next = ears.map((_, i) => (i % 3 === 2 ? i - 2 : i + 1));
  const triangle = (i: number): [number, number, number] => [i, at(next, i), at(next, at(next, i))];
  // Every turn makes the sum of the evenness larger, so this ends; the bound is for rounding
  for (let turn = 0; turn < ears.length * ears.length; turn++) {
    const side = new Map(from.map((v, i) => [v * p.length + at(from, at(next, i)), i]));
    let best = 1e-7;
    let worst: [number, number] | undefined;
    from.forEach((b, i) => {
      const j = side.get(at(from, at(next, i)) * p.length + b);
      if (j === undefined || j < i) return;
      const [A, B, C, D] = [p[at(from, triangle(i)[2])], p[b], p[at(from, triangle(j)[2])], p[at(from, j)]];
      const g = A && B && C && D ? gain(A, B, C, D) : 0;
      if (g <= best || g === Infinity) return;
      best = g;
      worst = [i, j];
    });
    if (!worst) break;
    const [i, j] = worst;
    const [, da, ab] = triangle(i);
    const [, bc, cd] = triangle(j);
    // Side i becomes c-a of (a, b, c), side j becomes a-c of (a, c, d)
    [from[i], from[j]] = [at(from, cd), at(from, ab)];
    [next[ab], next[bc], next[i]] = [bc, i, ab];
    [next[j], next[cd], next[da]] = [cd, da, j];
  }
  const listed = new Set<number>();
  return from.flatMap((_, i) => {
    if (listed.has(i)) return [];
    const sides = triangle(i);
    for (const k of sides) listed.add(k);
    return sides.map((k) => at(from, k));
  });
}

/**
 * Ear clipping as Blender does it, giving the corners of the triangles in the order they are cut. An ear is a convex
 * corner whose triangle holds no reflex corner, not even on its edges. The first is looked for from the first corner on;
 * each next one from the corner after the next, on both sides by turns, and the side to look at first changes when a
 * reflex corner was passed. The last three corners make the last triangle, in their order
 */
export function earClip(p: Flat[]): number[] {
  const n = p.length;
  const prev = Array.from({ length: n }, (_, i) => (i + n - 1) % n);
  const next = Array.from({ length: n }, (_, i) => (i + 1) % n);
  const area = (a: number, b: number, c: number) => area2(p[a] ?? [0, 0], p[b] ?? [0, 0], p[c] ?? [0, 0]);
  const sign = (i: number) => {
    const a = area(at(prev, i), i, at(next, i));
    return a > 1e-12 ? 1 : a < -1e-12 ? -1 : 0;
  };
  const isEar = (i: number, alive: Set<number>) => {
    if (sign(i) !== 1) return false;
    const a = at(prev, i), c = at(next, i);
    for (const q of alive) {
      if (q === a || q === i || q === c || sign(q) !== -1) continue;
      if (area(a, i, q) >= 0 && area(i, c, q) >= 0 && area(c, a, q) >= 0) return false;
    }
    return true;
  };
  const alive = new Set(Array.from({ length: n }, (_, i) => i));
  const out: number[] = [];
  let head = 0;
  let init = 0;
  let [ahead, behind] = [next, prev];
  while (alive.size > 3) {
    const first = alive.size === n;
    let ear = init;
    let passed = false;
    for (let t = 0, x = init, y = init; t < n; t++) {
      const look = t === 0 ? [init] : first ? [(x = at(next, x))] : [(x = at(ahead, x)), (y = at(behind, y))];
      const hit = look.find((k) => isEar(k, alive) || (sign(k) === -1 && !(passed = true)));
      if (hit !== undefined) {
        ear = hit;
        break;
      }
    }
    const a = at(prev, ear), c = at(next, ear);
    out.push(a, ear, c);
    if (passed && !first) [ahead, behind] = [behind, ahead];
    next[a] = c;
    prev[c] = a;
    alive.delete(ear);
    if (head === ear) head = c;
    init = ahead === next ? at(next, c) : at(prev, a);
  }
  const a = head, b = at(next, a), c = at(next, b);
  out.push(a, b, c);
  return out;
}

const crossV = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

