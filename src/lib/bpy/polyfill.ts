// Faces cut into triangles as Blender cuts them (the exporter, the Triangulate modifier, the Boolean's input)
import { Heap } from './heap';
import { at, cross, cross32, dot, dot32, f32, f32v, polygonNormal, sub, sub32, unit32, type Vec3 } from './math';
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
/**
 * Corners in the plane of a normal, where the face runs counter-clockwise. Here and in turnGain each step is rounded to
 * 32 bits in Blender's order: the triangles of a regular polygon are all as even, so the rounding decides between them
 */
export function flatten(vs: Vec3[], [x, y, z]: Vec3): Flat[] {
  const across = f32(f32(x * x) + f32(y * y));
  const by = f32(1 / f32(Math.sqrt(across)));
  const [ux, uy] = across > 1.2e-7 ? [f32(y * by), -f32(x * by)] : [z < 0 ? -1 : 1, 0];
  const u: Vec3 = [ux, uy, 0];
  const w: Vec3 = across > 1.2e-7 ? [f32(-z * uy), f32(z * ux), f32(f32(x * uy) - f32(y * ux))] : [0, 1, 0];
  return vs.map((v) => [dot32(v, u), dot32(v, w)]);
}
const area2 = (A: Flat, B: Flat, C: Flat) => (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
const area32 = (A: Flat, B: Flat, C: Flat) => f32(f32(f32(B[0] - A[0]) * f32(C[1] - A[1])) - f32(f32(C[0] - A[0]) * f32(B[1] - A[1])));
function distance(A: Flat, B: Flat): number {
  const [x, y] = [f32(A[0] - B[0]), f32(A[1] - B[1])];
  return f32(Math.sqrt(f32(f32(x * x) + f32(y * y))));
}

/**
 * What the triangles (a, b, d) and (b, c, d) gain when the edge b-d between them becomes a-c: how even a triangle is, is
 * its area by its perimeter. Two that turn opposite ways overlap: never turned into, always turned away from
 */
function turnGain(a: Flat, b: Flat, c: Flat, d: Flat): number {
  const then = [area32(a, b, c), area32(d, a, c)] as const;
  if (then[0] * then[1] < 0) return -Infinity;
  const now = [area32(a, b, d), area32(b, c, d)] as const;
  if (now[0] * now[1] < 0) return Infinity;
  const [ab, bc, cd, da, ac, bd] = [distance(a, b), distance(b, c), distance(c, d), distance(d, a), distance(a, c), distance(b, d)];
  const even = (area: number, one: number, two: number, turned: number) => f32(Math.abs(area) / f32(f32(one + two) + turned));
  return f32(f32(even(then[0], ab, bc, ac) + even(then[1], cd, da, ac)) - f32(even(now[0], da, ab, bd) + even(now[1], bc, cd, bd)));
}
/** The same of four points in space, in the plane between the two triangles there are */
export function edgeGain(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  const [n, m] = [cross32(sub32(d, a), sub32(a, b)), cross32(sub32(d, b), sub32(b, c))];
  const [p, q, r, s] = flatten([a, b, c, d], unit32([f32(n[0] + m[0]), f32(n[1] + m[1]), f32(n[2] + m[2])]));
  return p && q && r && s ? turnGain(p, q, r, s) : 0;
}

/**
 * The ngon method BEAUTY: the edges that make the triangles most uneven are turned, the worst first, until none is
 * left. The sides of the triangles stay where the ears had them, and a triangle is listed at its first side
 */
export function beautify(p: Flat[], ears: number[]): number[] {
  // Side i runs from corner from[i] to that of the side after it, next[i]
  const from = [...ears];
  const next = ears.map((_, i) => (i % 3 === 2 ? i - 2 : i + 1));
  const triangle = (i: number): [number, number, number] => [i, at(next, i), at(next, at(next, i))];
  const side = new Map(from.map((v, i) => [v * p.length + at(from, at(next, i)), i]));
  /** The side along the same edge in the other triangle; the outer sides have none */
  const other = from.map((v, i) => side.get(at(from, at(next, i)) * p.length + v));
  /** After a turn beside it an edge has to gain more than the rounding may give, which grows with the mean area of its triangles */
  const gain = (i: number, j: number, again: boolean): number => {
    const [a, b, c, d] = [p[at(from, triangle(i)[2])], p[at(from, i)], p[at(from, triangle(j)[2])], p[at(from, j)]];
    if (!a || !b || !c || !d) return 0;
    const g = turnGain(a, b, c, d);
    return again && g <= 1e-6 * Math.max(1, (Math.abs(area2(a, b, d)) + Math.abs(area2(b, c, d))) / 4) ? 0 : g;
  };
  // By an edge's first side; the order they are added in decides between edges that gain the same
  const waiting = new Heap<number>();
  other.forEach((i, j) => {
    if (i === undefined || i > j) return;
    const g = gain(i, j, false);
    if (g > 0) waiting.add(i, -g);
  });
  // Every turn makes the triangles more even, so this ends; the bound is for rounding
  for (let turn = 0; turn < ears.length * ears.length; turn++) {
    const i = waiting.first?.of;
    const j = i === undefined ? undefined : other[i];
    if (i === undefined || j === undefined) break;
    waiting.delete(i);
    const [, da, ab] = triangle(i);
    const [, bc, cd] = triangle(j);
    // Side i becomes c-a of (a, b, c), side j becomes a-c of (a, c, d)
    [from[i], from[j]] = [at(from, cd), at(from, ab)];
    [next[ab], next[bc], next[i]] = [bc, i, ab];
    [next[j], next[cd], next[da]] = [cd, da, j];
    for (const k of [cd, da, ab, bc]) {
      const l = other[k];
      if (l === undefined) continue;
      const e = Math.min(k, l);
      const g = gain(e, Math.max(k, l), true);
      if (g <= 0) waiting.delete(e);
      else if (!waiting.update(e, () => -g)) waiting.add(e, -g);
    }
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
 * corner that is not convex was passed. The last three corners make the last triangle, in their order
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
      const hit = look.find((k) => isEar(k, alive) || (sign(k) !== 1 && !(passed = true)));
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
