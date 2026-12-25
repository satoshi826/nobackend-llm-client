// Faces cut into triangles as Blender cuts them (the exporter, the Triangulate modifier, the Boolean's input)
import { at, cross, dot, f32v, normalize, polygonNormal, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';

/**
 * The triangles of a face, as three corners each: a quad split from its first corner, or from its second when that split would fold it (its
 * two triangles facing apart, as Blender's is_quad_flip_v3_first_third_fast finds); other n-gons by ear clipping
 */
export function cutFace(vs: Vec3[], normal: () => Vec3): number[] {
  const [a, b, c, d] = vs;
  if (vs.length === 3) return [0, 1, 2];
  if (vs.length > 4 || !a || !b || !c || !d) return earClip(flatten(vs, normal()));
  const from = (x: Vec3) => cross(f32v(sub(x, a)), f32v(sub(c, a)));
  return dot(from(b), from(d)) > 0 ? [0, 1, 3, 1, 2, 3] : [0, 1, 2, 0, 2, 3];
}
/** The same of a face of a mesh, as corners of the mesh */
export function triangulate(me: MeshData, f: number): number[] {
  const s = at(me.loopStart, f);
  if (at(me.loopTotal, f) === 3) return [s, s + 1, s + 2];
  const points = me.facePoints(f);
  return cutFace(points, () => polygonNormal(points)).map((i) => s + i);
}

export type Flat = readonly [number, number];
/** Corners in the plane of a normal, where the face runs counter-clockwise */
export function flatten(vs: Vec3[], nrm: Vec3): Flat[] {
  const helper: Vec3 = Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(helper, nrm));
  const w = cross(nrm, u);
  return vs.map((v) => [v[0] * u[0] + v[1] * u[1] + v[2] * u[2], v[0] * w[0] + v[1] * w[1] + v[2] * w[2]]);
}
const area2 = (A: Flat, B: Flat, C: Flat) => (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
/** How even a triangle is: its area by its perimeter; a folded one is less even than any */
function evenness(A: Flat, B: Flat, C: Flat): number {
  const area = area2(A, B, C);
  return area <= 0 ? -Infinity : area / (Math.hypot(B[0] - A[0], B[1] - A[1]) + Math.hypot(C[0] - B[0], C[1] - B[1]) + Math.hypot(A[0] - C[0], A[1] - C[1]));
}

/**
 * What the triangles (a, b, d) and (b, c, d) gain in evenness when the edge b-d between them becomes a-c; not a number
 * when either way folds one
 */
export const turnGain = (a: Flat, b: Flat, c: Flat, d: Flat): number => evenness(a, b, c) + evenness(a, c, d) - (evenness(a, b, d) + evenness(b, c, d));

/** The corners as seen from the side where they run counter-clockwise: BEAUTY does not ask for the face's own side */
function fromAbove(p: Flat[]): Flat[] {
  const area = p.reduce((sum, b, i) => sum + area2([0, 0], p[(i + p.length - 1) % p.length] ?? b, b), 0);
  return area < 0 ? p.map(([x, y]) => [-x, y]) : p;
}

/** Whether BEAUTY splits a quad from its first corner; it does where either way folds a triangle */
export function firstCornerSplits(quad: Flat[]): boolean {
  const [a, b, c, d] = fromAbove(quad);
  return a !== undefined && b !== undefined && c !== undefined && d !== undefined && !(turnGain(a, b, c, d) <= 1e-7);
}

/**
 * The ngon method BEAUTY: the edges that make the triangles most uneven are turned, the worst first, until none is
 * left. The sides of the triangles stay where the ears had them, and a triangle is listed at its first side
 */
export function beautify(corners: Flat[], ears: number[]): number[] {
  const p = fromAbove(corners);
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
      const g = A && B && C && D ? turnGain(A, B, C, D) : 0;
      if (!(g > best)) return;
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
  const turn = (i: number) => {
    const a = area(at(prev, i), i, at(next, i));
    return a > 1e-12 ? 1 : a < -1e-12 ? -1 : 0;
  };
  const turns = p.map((_, i) => turn(i));
  const sign = (i: number) => at(turns, i);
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
    let ear = first ? init : at(ahead, init);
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
    // A convex corner counts as one to the end, also where a corner cut away beside it left a reflex one
    for (const k of [a, c]) if (sign(k) !== 1) turns[k] = turn(k);
    if (head === ear) head = c;
    init = ahead === next ? at(next, c) : at(prev, a);
  }
  const a = head, b = at(next, a), c = at(next, b);
  out.push(a, b, c);
  return out;
}
