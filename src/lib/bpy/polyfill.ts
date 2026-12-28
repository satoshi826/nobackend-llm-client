// Faces cut into triangles as Blender cuts them (the exporter, the Triangulate modifier, the Boolean's input)
import { add, at, cross, cross32, dot, dot32, f32, f32v, polygonNormal, sub, sub32, unit32, type Vec3 } from './math';
import { Heap } from './heap';
import type { MeshData } from './mesh';

/**
 * The triangles of a face, as three corners each: a quad split from its first corner, or from its second when that split would fold it (its
 * two triangles facing apart); other n-gons by ear clipping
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
/** Up to here, the last bit of 1 in 32 bits, x² + y² of a normal counts as none and the plane as level: measured to the last bit on tilted polygons */
const LEVEL = 2 ** -23;
/** Corners in the plane of a normal, where the face runs counter-clockwise. One without a normal is seen from below, as Blender has it */
export function flatten(vs: Vec3[], normal: Vec3): Flat[] {
  const [x, y, z] = normal;
  const slope = f32(f32(x * x) + f32(y * y));
  const level = f32(1 / f32(Math.sqrt(slope)));
  // One axis level, the other square to it; the last bit decides between triangles that are as even
  const across: Vec3 = slope > LEVEL ? [f32(y * level), f32(-x * level), 0] : [1, 0, 0];
  const along: Vec3 = slope > LEVEL ? cross32(normal, across) : [0, z > 0 ? 1 : -1, 0];
  return vs.map((v) => [dot32(v, across), dot32(v, along)]);
}

/**
 * The least gain of an edge beside one that was turned, times the mean area of its two triangles where that is over 1: less could
 * turn the two back and forth by rounding. Measured on 8,000 polygons of 1e-6 to 1e6: 4.9e-7 and 5.1e-7 fit less of them
 */
const LEAST_GAIN = 5e-7;
/** Triangles up to this area, times two, count as without one (measured the same way, between 9e-13 and 1.1e-12) */
const NO_AREA = 1e-12;
/** Twice the area of a triangle, over 0 where it runs counter-clockwise */
const doubleArea = (a: Flat, b: Flat, c: Flat): number => f32(f32(f32(b[0] - a[0]) * f32(c[1] - a[1])) - f32(f32(b[1] - a[1]) * f32(c[0] - a[0])));
const apart = (a: Flat, b: Flat): number => {
  const [x, y] = [f32(a[0] - b[0]), f32(a[1] - b[1])];
  return f32(Math.sqrt(f32(f32(x * x) + f32(y * y))));
};
/**
 * How much more even the triangles (a, b, d) and (b, c, d) get when the edge b-d between them becomes a-c: over 0 where they
 * do; -Infinity where the new ones overlap or one has no area, and Infinity where that is so of the old ones.
 * `again`, for an edge beside one that was turned, takes less than the least gain as none
 */
function flatGain(a: Flat, b: Flat, c: Flat, d: Flat, again: boolean): number {
  const [abc, acd, abd, bcd] = [doubleArea(a, b, c), doubleArea(a, c, d), doubleArea(a, b, d), doubleArea(b, c, d)];
  const none = (area: number): boolean => Math.abs(area) <= NO_AREA;
  if (none(abc) || none(acd) || abc > 0 !== acd > 0) return -Infinity;
  if (none(abd) || none(bcd) || abd > 0 !== bcd > 0) return Infinity;
  // The area to the outline of each. The last bit decides where both ways are as even, so each keeps the corner it starts from, and the edge they share comes last
  const [ab, bc, cd, da, bd, ac] = [apart(a, b), apart(b, c), apart(c, d), apart(d, a), apart(b, d), apart(a, c)];
  const even = (p: Flat, q: Flat, r: Flat, sides: number, shared: number): number => f32(f32(Math.abs(doubleArea(p, q, r)) / 2) / f32(f32(sides) + shared));
  const now = f32(even(a, b, d, da + ab, bd) + even(b, c, d, bc + cd, bd));
  const gain = f32(f32(even(a, b, c, ab + bc, ac) + even(d, a, c, cd + da, ac)) - now);
  return again && gain <= LEAST_GAIN * Math.max(1, Math.abs(abd + bcd) / 4) ? Math.min(gain, 0) : gain;
}
/** The same of corners in space, as seen along the normal the two triangles have together; a turned edge that folds them back over each other makes them overlap too. `keepOver`: two that lie over each other stay as they are */
export function edgeGain(a: Vec3, b: Vec3, c: Vec3, d: Vec3, keepOver = false): number {
  const normalOf = (p: Vec3, q: Vec3, r: Vec3): Vec3 => cross32(sub32(q, p), sub32(r, p));
  const [p, q, r, s] = flatten([a, b, c, d], unit32(f32v(add(normalOf(a, b, d), normalOf(b, c, d)))));
  if (!p || !q || !r || !s || dot(normalOf(a, b, c), normalOf(a, c, d)) < 0) return -Infinity;
  return keepOver && doubleArea(p, q, s) * doubleArea(q, r, s) < 0 ? -Infinity : flatGain(p, q, r, s, false);
}

/** The ngon method BEAUTY: from the triangles of earClip, as corners of p, those that are left when no turned edge makes them more even */
export function beautify(p: Flat[], ears: number[]): number[] {
  // The sides of the triangles, each with the corner it starts from, the next one round its triangle, and the one that runs back along it in the triangle beside
  const starts = [...ears];
  const next = ears.map((_, i) => (i % 3 === 2 ? i - 2 : i + 1));
  const byEnds = new Map(ears.map((c, i) => [c * p.length + at(ears, at(next, i)), i] as const));
  const beside = ears.map((c, i) => byEnds.get(at(ears, at(next, i)) * p.length + c));
  const sides = (i: number): readonly [number, number, number] => [i, at(next, i), at(next, at(next, i))];
  const point = (i: number): Flat => p[at(starts, i)] ?? [0, 0];
  const cost = (i: number, j: number, again: boolean): number => {
    const [, back, a] = sides(i);
    return -flatGain(point(a), point(i), point(at(next, at(next, j))), point(back), again);
  };
  /** The edges to turn, each as the first of its two sides. One that gains nothing stays out: among as even ones it would change which comes first */
  const waiting = new Heap<number>();
  const edgeOf = (i: number): readonly [number, number] | undefined => {
    const j = beside[i];
    return j === undefined ? undefined : i < j ? [i, j] : [j, i];
  };
  ears.forEach((_, i) => {
    const [first, second] = edgeOf(i) ?? [];
    if (first === undefined || second !== i) return;
    const now = cost(first, i, false);
    if (now < 0) waiting.add(first, now);
  });
  for (let turns = 0; turns < ears.length * ears.length; turns++) {
    const { first } = waiting;
    const j = first && beside[first.of];
    if (!first || j === undefined) break;
    waiting.delete(first.of);
    const [i, i1, i2] = sides(first.of);
    const [, j1, j2] = sides(j);
    for (const [k, to] of [[i, i2], [i2, j1], [j1, i], [j, j2], [j2, i1], [i1, j]] as const) next[k] = to;
    starts[i] = at(starts, j2);
    starts[j] = at(starts, i2);
    for (const k of [j2, i1, i2, j1]) {
      const edge = edgeOf(k);
      if (!edge) continue;
      const now = cost(...edge, true);
      if (now >= 0) waiting.delete(edge[0]);
      else if (!waiting.update(edge[0], () => now)) waiting.add(edge[0], now);
    }
  }
  const given = new Set<number>();
  return ears.flatMap((_, i) => {
    if (given.has(i)) return [];
    const triangle = sides(i);
    for (const k of triangle) given.add(k);
    return triangle.map((k) => at(starts, k));
  });
}

/** A corner of what is left of an n-gon, between those before and after it; turn is over 0 where it points outwards */
class Corner {
  readonly i: number;
  readonly at: Flat;
  before: Corner = this;
  after: Corner = this;
  turn = 0;
  constructor(i: number, at: Flat) {
    this.i = i;
    this.at = at;
  }
}
/** The triangles of an n-gon that runs counter-clockwise by ear clipping (Meisters 1975), as corners of p, in the order they are cut */
export function earClip(p: Flat[]): number[] {
  const ring = p.map((flat, i) => new Corner(i, flat));
  ring.forEach((c, i) => {
    c.before = ring.at(i - 1) ?? c;
    c.before.after = c;
  });
  /** Over 0 where c lies on the inner side of the line from a to b */
  const side = (a: Corner, b: Corner, c: Corner): number => doubleArea(c.at, a.at, b.at);
  for (const c of ring) c.turn = side(c.before, c, c.after);
  // Only corners that do not turn inwards can lie in an ear
  const hollow = new Set(ring.filter((c) => c.turn <= 0));
  const isEar = (c: Corner): boolean => {
    if (hollow.has(c)) return false;
    const { before: a, after: b } = c;
    for (const x of hollow) if (x !== a && x !== b && side(a, c, x) >= 0 && side(c, b, x) >= 0 && side(b, a, x) >= 0) return false;
    return true;
  };
  const triangles: number[] = [];
  let [from] = ring;
  if (!from) return triangles;
  let onwards = true;
  const on = (c: Corner): Corner => (onwards ? c.after : c.before);
  /** The first of the corners left that is one, on from where the last was cut */
  const find = (left: number, start: Corner, is: (c: Corner) => boolean): Corner | undefined => {
    let c = start;
    for (let k = 0; k < left; k++, c = on(c)) if (is(c)) return c;
    return undefined;
  };
  for (let left = p.length; left > 3; left--) {
    // An n-gon that crosses itself may have no ear: then what takes the least
    const cut = find(left, from, isEar) ?? find(left, from, (c) => c.turn === 0) ?? find(left, from, (c) => c.turn > 0) ?? from;
    const { before: a, after: b } = cut;
    triangles.push(a.i, cut.i, b.i);
    a.after = b;
    b.before = a;
    hollow.delete(cut);
    // An angle only gets smaller, so what turned outwards still does
    for (const c of [a, b]) if (hollow.has(c)) {
      c.turn = side(c.before, c, c.after);
      if (c.turn > 0) hollow.delete(c);
    }
    // The corner next to a cut one is left alone, so that triangles do not fan out from it; a hollow one there turns the walk round
    from = on(on(cut));
    if (hollow.has(from)) {
      from = on(from);
      onwards = !onwards;
    }
  }
  const last = [from.before, from, from.after].map((c) => c.i).sort((a, b) => a - b);
  return [...triangles, ...last];
}
