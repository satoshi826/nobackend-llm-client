// What is drawn along the splines of a curve: its cross section, how thick it is by a taper curve, and between which
// places (bevel_factor_start and bevel_factor_end)
import { fill, type Vec2 } from './fill';
import { sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { Curve, type FactorMapping } from './scene';
import { distinct, len, samples, type Sample } from './spline';

/** Points to the left of the way a spline runs and up from it, and how an end is closed */
export interface Profile {
  points: Vec2[];
  closed: boolean;
  caps: () => [number, number, number][];
}

export function profilesOf(c: Curve): Profile[] {
  if (c.bevelMode === 'OBJECT') {
    const splines = c.bevelObject?.data instanceof Curve ? c.bevelObject.data.splines : [];
    return splines.flatMap((s) => {
      const { pts } = samples(s);
      // From its first point: a closed Bézier spline's samples start on the way to it
      const start = pts.findIndex((p) => p.segment >= 0);
      const around = [...pts.slice(start), ...pts.slice(0, start)];
      const flat = (ps: Sample[]): Vec2[] => ps.map(({ co }) => [-co[0], co[1]]);
      // Points in one place all have their side of the tube, as in Blender; an end is filled between those apart
      const apart = distinct(around, s);
      const nth = (i: number): number => around.findIndex((p) => p === apart[i]);
      return around.length > 1 ? [{ points: flat(around), closed: s.useCyclicU, caps: () => fill([flat(apart)], []).tris.map(([a, b, c]) => [nth(a), nth(b), nth(c)]) }] : [];
    });
  }
  const section = crossSection(c);
  if (!section) return [];
  const round = section.closed && c.extrude === 0;
  const { points } = section;
  return [{ points, closed: section.closed, caps: () => (round ? capTriangles(points.length) : fill([points], []).tris) }];
}

/** Extruded, with its edges rounded (bevel_depth), or round where it is not extruded; or of that the front or the back alone, or both without what is to the right */
function crossSection(c: Curve): Pick<Profile, 'points' | 'closed'> | undefined {
  const [d, e, r] = [c.bevelDepth, c.extrude, c.bevelResolution];
  if (d === 0) return e > 0 ? { points: [[0, -e], [0, e]], closed: false } : undefined;
  const arc = Array.from({ length: r + 2 }, (_, i) => (i * Math.PI) / 2 / (r + 1)).map((a): Vec2 => [d * Math.sin(a), e + d * Math.cos(a)]);
  const front = [...arc].reverse();
  const back = arc.map(([out, z]): Vec2 => [out, -z]);
  if (c.fillFront && !c.fillBack) return { points: [...back.slice(-1), ...(e > 0 ? front : front.slice(1))], closed: false };
  if (c.fillBack && !c.fillFront) return { points: e > 0 ? [...back, ...front.slice(0, 1)] : back, closed: false };
  const outer = [...back, ...(e > 0 ? front : front.slice(1))];
  if (c.fillFront) return { points: outer, closed: false };
  if (e === 0) {
    const n = 4 + 2 * r;
    return { points: Array.from({ length: n }, (_, k) => ((k + 1) * 2 * Math.PI) / n).map((th): Vec2 => [d * Math.cos(th), d * Math.sin(th)]), closed: true };
  }
  return { points: [...outer, ...outer.slice(1, -1).reverse().map(([out, z]): Vec2 => [-out, z])], closed: true };
}

/** Adds a face by its vertices and their UVs */
export type AddFace = (vs: number[], uvs: number[]) => void;

/** Joins what is drawn at each place along a spline to the next by quads, and closes the ends of an open one */
export function drawAlong(me: MeshData, face: AddFace, rings: Vec3[][], { points, closed, caps }: Profile, cyclic: boolean, capped: boolean): void {
  const m = points.length;
  const tris = capped && !cyclic ? caps() : [];
  if (tris.length) {
    const cap = (first: number, tri: number[]) => face(tri.map((k) => first + k), tri.flatMap((k) => [k / (m - 1), 0]));
    const end = me.vertCount;
    for (const p of [...(rings.at(-1) ?? []), ...(rings[0] ?? [])]) me.addVert(...p);
    for (const t of tris) cap(end, t);
    for (const [a, b, c] of tris) cap(end + m, [b, a, c]);
  }
  const base = me.vertCount;
  for (const ring of rings) for (const p of ring) me.addVert(...p);
  const steps = cyclic ? rings.length : rings.length - 1;
  const across = closed ? m : m - 1;
  for (let i = 0; i < steps; i++) {
    const [a, b] = [base + i * m, base + ((i + 1) % rings.length) * m];
    const [u0, u1] = [i / steps, (i + 1) / steps];
    for (let k = closed ? 0 : 1; k < m; k++) {
      const j = (k + m - 1) % m;
      const [v1, v0] = [(k || m) / across, j / across];
      face([a + k, b + k, b + j, a + j], [u0, v1, u1, v1, u1, v0, u0, v0]);
    }
  }
}

/** The radii at places along a line's points: where the bevel ends within a step, it is as thick as at the point beyond */
export const radiiAt = (places: number[], radii: number[]): number[] => places.map((x, k) => radii[k > 0 ? Math.ceil(x) : Math.floor(x)] ?? 1);

/** How thick a curve is at each of its places, by its points' radii and its taper curve: from the first of the places to the last, or from 0 to `end` */
export function thickness(c: Curve): (places: number[], radii: number[], end: number) => number[] {
  const taper = c.taperObject?.data instanceof Curve ? taperOf(c.taperObject.data) : undefined;
  return (places, radii, end) => {
    if (!taper) return radii;
    const [from, to] = [places[0] ?? 0, places.at(-1) ?? 0];
    return places.map((x, k) => {
      const [thick, radius] = [taper(c.useMapTaper ? (x - from) / (to - from) : x / end), radii[k] ?? 1];
      return c.taperRadiusMode === 'MULTIPLY' ? thick * radius : c.taperRadiusMode === 'ADD' ? thick + radius : thick;
    });
  };
}

/** How thick a taper curve says a spline is so far along it: the curve's height there, from its first point to its last */
function taperOf(c: Curve): ((along: number) => number) | undefined {
  const pts = c.splines[0] ? samples(c.splines[0]).pts.map((p) => p.co) : [];
  const [first, last] = [pts[0], pts.at(-1)];
  if (!first || !last) return undefined;
  return (along) => {
    const x = lerp(first[0], last[0], along);
    const i = pts.findIndex((p, k) => k > 0 && (x - p[0]) * (last[0] - first[0]) <= 0);
    const [a, b] = [pts[i - 1], pts[i]];
    return a && b ? lerp(a[1], b[1], b[0] === a[0] ? 0 : (x - a[0]) / (b[0] - a[0])) : last[1];
  };
}

/** The places of an open spline's samples from the start factor to the end one, both of them included */
export function beveled(c: Curve, pts: Sample[]): number[] {
  const n = pts.length;
  const steps = pts.slice(1).map((p, i) => len(sub(p.co, at2(pts, i).co)));
  const place = (mapping: FactorMapping, f: number): number => {
    if (mapping === 'RESOLUTION') return f * (n - 1);
    // By length: to a sample's step, or to a segment and then by its samples
    let left = f * steps.reduce((a, b) => a + b, 0);
    for (let i = 0; i < n - 1; ) {
      const next = mapping === 'SPLINE' ? i + 1 : pts.findIndex((p, k) => k > i && (p.segment !== pts[i]?.segment || k === n - 1));
      const size = steps.slice(i, next).reduce((a, b) => a + b, 0);
      if (left < size) return i + ((next - i) * left) / size;
      left -= size;
      i = next;
    }
    return n - 1;
  };
  const [a, b] = c.bevelFactorStart > c.bevelFactorEnd ? [c.bevelFactorEnd, c.bevelFactorStart] : [c.bevelFactorStart, c.bevelFactorEnd];
  if (a === b) return [];
  const [from, to] = [place(c.bevelFactorMappingStart, a), place(c.bevelFactorMappingEnd, b)];
  return [from, ...pts.map((_, i) => i).filter((i) => i > from && (to < n - 1 ? i <= to : i < to)), to];
}

/**
 * How Blender cuts a round cap: in a zigzag from its lowest point up. The points are on one circle, where only rounding
 * decides between two cuts; these are the ones it makes in most directions
 */
function capTriangles(n: number): [number, number, number][] {
  const lowest = Math.ceil((n * 3) / 4) - 1;
  let [a, b] = [(lowest + 1) % n, lowest - 1];
  const tris: [number, number, number][] = [[a, b, lowest]];
  for (let next = n === 8 || n === 12; tris.length < n - 2; next = !next) {
    if (next) {
      const on = (a + 1) % n;
      tris.push([on, b, a]);
      a = on;
    } else {
      tris.push([a, b - 1, b]);
      b--;
    }
  }
  return tris;
}

// Vectors -----------------------------------------------------------------------------------------------------

const at2 = <T>(a: readonly T[], i: number): T => {
  const x = a[i];
  if (x === undefined) throw new RangeError(`index ${i} of ${a.length}`);
  return x;
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
