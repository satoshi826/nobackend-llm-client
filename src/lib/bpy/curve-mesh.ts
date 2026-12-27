// A curve object's mesh, as Blender makes it. Text and 2D curves are outlines (outline.ts). A 3D curve has a bevel, a
// circle or another curve's splines: its points around each sample of a spline, turned with the least twist along the
// curve, joined by quads from sample to sample, the ends closed when use_fill_caps is on
import { UvLayer } from './columns';
import { fill, type Vec2 } from './fill';
import { add, scale, slerp, sub } from './math';
import { MeshData } from './mesh';
import { outlineMesh } from './outline';
import { Curve, TextCurve, unsupported, type FactorMapping, type Spline } from './scene';
import { distinct, frames, len, rotate, samples, tangents, type Sample } from './spline';
import { letters } from './text';

export { frames, rotate, tangents };

/** What is drawn along the splines: points to the side and up from the curve, and how an end is closed */
interface Profile {
  points: Vec2[];
  closed: boolean;
  caps: () => [number, number, number][];
}

export const shapesOf = (c: Curve): Spline[][] => (c instanceof TextCurve ? letters(c) : [c.splines]);

/** shapes: the splines filled together where it is flat, of a text each letter on its own */
export function curveToMesh(c: Curve, shapes = shapesOf(c)): MeshData {
  if (c instanceof TextCurve || c.dimensions === '2D') {
    if (c.taperObject) throw unsupported('taper_object on a flat curve', "Use dimensions = '3D', or the points' radius.");
    if (c.bevelMode === 'OBJECT' && c.bevelObject) throw unsupported('bevel_object on a flat curve', "Use dimensions = '3D', or extrude and bevel_depth.");
    if (c.bevelFactorStart !== 0 || c.bevelFactorEnd !== 1) throw unsupported('bevel_factor_start and bevel_factor_end on a flat curve', "Use dimensions = '3D'.");
  }
  if (c instanceof TextCurve || c.dimensions === '2D') return outlineMesh(c, shapes);
  const me = new MeshData();
  const uv: number[] = [];
  if (c.fillFront || c.fillBack) throw unsupported(`fill_mode = '${c.fillMode}' on a 3D curve`, "Use fill_mode = 'FULL', or dimensions = '2D' for a filled shape.");
  if (c.offset !== 0) throw unsupported('offset on a 3D curve', "Use dimensions = '2D', or move the points.");
  if (c.extrude !== 0) throw unsupported('curve.extrude', 'Use bevel_depth for a round tube, or build the shape as a mesh.');
  const profiles = profilesOf(c);
  const taper = c.taperObject?.data instanceof Curve ? taperOf(c.taperObject.data) : undefined;
  for (const s of shapes.flat()) {
    const cyclic = s.useCyclicU;
    const { pts: all, first, last } = samples(s);
    const pts = profiles.length ? distinct(all, cyclic) : all;
    if (pts.length < 2) continue;
    const base = me.vertCount;
    if (!profiles.length) {
      for (const p of pts) me.addVert(...p.co);
      for (let i = 0; i + 1 < pts.length; i++) me.addEdge(base + i, base + i + 1);
      if (cyclic) me.addEdge(base + pts.length - 1, base);
      continue;
    }
    const n = pts.length;
    const qs = frames(tangents(pts, cyclic, first, last), pts, cyclic, c);
    // The samples between the factors, and the places of the factors themselves, as far along the samples
    const places = cyclic ? pts.map((_, i) => i) : beveled(c, pts);
    const [from0, to0] = [places[0] ?? 0, places.at(-1) ?? 0];
    const spots = places.map((x, k) => {
      const i = Math.min(Math.floor(x), n - 2);
      const share = x - i;
      const [a, b] = [at2(pts, i), at2(pts, i + 1)];
      // Where the bevel ends within a step, it is as thick as at the sample beyond
      const radius = k > 0 && share > 0 ? b.radius : a.radius;
      const thick = taper?.(c.useMapTaper ? (x - from0) / (to0 - from0) : x / (n - 1));
      const q = slerp(at2(qs, i), at2(qs, i + 1), share);
      return {
        co: add(scale(a.co, 1 - share), scale(b.co, share)),
        radius: thick === undefined ? radius : c.taperRadiusMode === 'MULTIPLY' ? thick * radius : c.taperRadiusMode === 'ADD' ? thick + radius : thick,
        side: rotate(q, [0, 0, 1]),
        up: rotate(q, [1, 0, 0])
      };
    });
    const mat = s.materialIndex;
    const smooth = s.useSmooth;
    const face = (vs: number[], uvs: number[]) => {
      me.addFace(vs, !smooth, mat);
      uv.push(...uvs);
    };
    for (const { points, closed, caps } of spots.length ? profiles : []) {
      const nr = points.length;
      const rings = spots.map(({ co, radius, side, up }) => points.map(([x, y]) => add(co, add(scale(side, x * radius), scale(up, y * radius)))));
      let v = me.vertCount;
      if (c.useFillCaps && !cyclic) {
        const cap = (first: number, tri: number[]) => face(tri.map((k) => first + k), tri.flatMap((k) => [k / (nr - 1), 0]));
        const end = v;
        for (const p of rings.at(-1) ?? []) me.addVert(...p);
        const start = end + nr;
        for (const p of at2(rings, 0)) me.addVert(...p);
        const tris = caps();
        for (const t of tris) cap(end, t);
        for (const [a, b, c] of tris) cap(start, [b, a, c]);
        v = start + nr;
      }
      for (const r of rings) for (const p of r) me.addVert(...p);
      const steps = cyclic ? rings.length : rings.length - 1;
      const across = closed ? nr : nr - 1;
      for (let i = 0; i < steps; i++) {
        const a = v + i * nr;
        const b = v + ((i + 1) % rings.length) * nr;
        const u0 = i / steps;
        const u1 = (i + 1) / steps;
        for (let k = closed ? 0 : 1; k < nr; k++) {
          const j = (k + nr - 1) % nr;
          const vk = (k === 0 ? nr : k) / across;
          const vj = j / across;
          face([a + k, b + k, b + j, a + j], [u0, vk, u1, vk, u1, vj, u0, vj]);
        }
      }
    }
  }
  me.calcEdges();
  if (me.faceCount) me.uvLayers = [new UvLayer('UVMap', uv)];
  return me;
}

function profilesOf(c: Curve): Profile[] {
  if (c.bevelMode === 'OBJECT') {
    const splines = c.bevelObject?.data instanceof Curve ? c.bevelObject.data.splines : [];
    return splines.flatMap((s) => {
      const pts = distinct(samples(s).pts, s.useCyclicU);
      // From its first point: a closed Bézier spline's samples start on the way to it
      const start = pts.findIndex((p) => p.segment >= 0);
      const points = [...pts.slice(start), ...pts.slice(0, start)].map(({ co }): Vec2 => [-co[0], co[1]]);
      return points.length > 1 ? [{ points, closed: s.useCyclicU, caps: () => fill([points], []).tris }] : [];
    });
  }
  if (c.bevelDepth <= 0) return [];
  const n = 4 + 2 * c.bevelResolution;
  const points = Array.from({ length: n }, (_, k): Vec2 => {
    const th = ((k + 1) * 2 * Math.PI) / n;
    return [c.bevelDepth * Math.cos(th), c.bevelDepth * Math.sin(th)];
  });
  return [{ points, closed: true, caps: () => capTriangles(n) }];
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
function beveled(c: Curve, pts: Sample[]): number[] {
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
