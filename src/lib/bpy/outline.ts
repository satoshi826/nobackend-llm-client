// The mesh of a flat curve (text, or a curve with dimensions = '2D'), as Blender makes it: its closed outlines filled
// on the front and the back, and between them a wall that follows each outline, straight (extrude) with rounded edges
// (bevel_depth)
import { fill, type Vec2 } from './fill';
import { at, f32 } from './math';
import { MeshData } from './mesh';
import { TextCurve, unsupported, type Curve, type Spline } from './scene';
import { distinct, samples } from './spline';

/** A spline as drawn */
interface Line {
  s: Spline;
  points: Vec2[];
  /** How many times larger the wall is at each point */
  radii: number[];
  /** The way it leaves its first point and arrives at its last, when its handles say so */
  ends: (Vec2 | undefined)[];
}

/** Across the wall, a point's distance out from the outline and its height */
interface Profile {
  points: { out: number; z: number }[];
  /** Whether the last point joins the first */
  closed: boolean;
}

/** shapes: the splines filled together, each letter on its own */
export function outlineMesh(c: Curve, shapes: Spline[][]): MeshData {
  const me = new MeshData();
  const uv: number[] = [];
  const profile = wall(c);
  const face = (vs: number[], uvs: number[], sharp: boolean, material: number) => {
    me.addFaces([vs]);
    me.sharpFace[me.faceCount - 1] = sharp;
    me.materialIndex[me.faceCount - 1] = material;
    uv.push(...uvs);
  };
  for (const splines of shapes) {
    const lines = splines.map((s): Line => {
      const { pts: all, first, last } = samples(s, true);
      const pts = profile ? distinct(all, s.useCyclicU) : all;
      return { s, points: pts.map((p) => [p.co[0], p.co[1]]), radii: pts.map((p) => (profile ? p.radius : 1)), ends: [first && [first[0], first[1]], last && [last[0], last[1]]] };
    }).filter((l) => l.points.length > 1);
    // Blender numbers a curve's outlines from the one that reaches furthest right, and so its fill's UVs
    if (!(c instanceof TextCurve)) lines.sort((a, b) => right(b.points) - right(a.points));
    const closed = lines.filter((l) => l.s.useCyclicU);
    // The outer outlines run clockwise and the holes in them the other way, so left of an outline is out of the shape
    const turned = closed.map((l) => clockwise(l.points) !== (closed.filter((o) => o !== l && inside(at2(l.points, 0), o.points)).length % 2 === 0));
    // A fill alone keeps the points in the order they were given
    const plain = !profile && !c.offset;
    closed.forEach((l, i) => {
      if (!plain && turned[i]) {
        l.points.reverse();
        l.radii.reverse();
      }
      const start = l.s.bezierPoints[0]?.co;
      if (plain && start) l.points.push(...l.points.splice(0, l.points.findIndex((p) => p[0] === start[0] && p[1] === start[1])));
    });
    if (c.dimensions === '2D' && (c.fillFront || c.fillBack)) {
      const { points, tris } = fill(closed.map((l) => (c.offset ? moved(l, c.offset) : l.points)), plain ? turned : []);
      const radii = closed.flatMap((l) => l.radii);
      const material = closed[0]?.s.materialIndex ?? 0;
      const height = profile ? c.extrude + c.bevelDepth : 0;
      const sides = profile ? [...(c.fillFront ? [1] : []), ...(c.fillBack ? [-1] : [])] : [1];
      for (const side of tris.length ? sides : []) {
        const base = me.vertCount;
        points.forEach(([x, y], i) => me.co.push(f32(x), f32(y), f32(side * height * (radii[i] ?? 1))));
        for (const t of tris) {
          const vs = side > 0 ? t : [t[2], t[1], t[0]];
          face(vs.map((v) => base + v), vs.flatMap((v) => [v / (points.length - 1), 0]), !!profile || plain, material);
        }
      }
    }
    for (const l of lines) {
      const { s, points } = l;
      if (profile) {
        sweep(me, face, l, c, profile);
        continue;
      }
      // Without a wall, what is not filled is a line
      if (c.dimensions === '2D' && (c.fillFront || c.fillBack) && s.useCyclicU) continue;
      const base = me.vertCount;
      for (const p of moved(l, c.offset)) me.co.push(f32(p[0]), f32(p[1]), 0);
      for (let i = 0; i < points.length - (s.useCyclicU ? 0 : 1); i++) {
        me.edges.push(base + i, base + ((i + 1) % points.length));
        me.sharpEdge.push(false);
      }
    }
  }
  me.calcEdges();
  if (me.faceCount) me.uvLayers = [{ name: 'UVMap', uv }];
  return me;
}

const right = (points: Vec2[]): number => Math.max(...points.map((p) => p[0]));
const at2 = (points: Vec2[], i: number): Vec2 => points[(i + points.length) % points.length] ?? [0, 0];

function wall(c: Curve): Profile | undefined {
  const [d, e, r] = [c.bevelDepth, c.extrude, c.bevelResolution];
  if (d === 0) return e > 0 ? { points: [{ out: 0, z: -e }, { out: 0, z: e }], closed: false } : undefined;
  const arc = Array.from({ length: r + 2 }, (_, i) => (i * Math.PI) / 2 / (r + 1)).map((a) => ({ out: d * Math.sin(a), z: e + d * Math.cos(a) }));
  const front = [...arc].reverse();
  const back = arc.map((p) => ({ out: p.out, z: -p.z }));
  if (c.fillFront !== c.fillBack) return { points: c.fillFront ? [{ out: d, z: -e }, ...(e > 0 ? front : front.slice(1))] : [...back, ...(e > 0 ? [{ out: d, z: e }] : [])], closed: false };
  const outer = [...back, ...(e > 0 ? front : front.slice(1))];
  if (c.fillFront) return { points: outer, closed: false };
  if (e === 0) throw unsupported(`bevel_depth without extrude on a flat curve with fill_mode = '${c.fillMode}'`, "Set curve.fill_mode = 'BOTH' to fill the shape, or curve.dimensions = '3D' for a round tube.");
  return { points: [...outer, ...outer.slice(1, -1).reverse().map((p) => ({ out: -p.out, z: p.z }))], closed: true };
}

/**
 * What moves each point of a line out by 1: to the left of the way it runs, and at a corner of a flat shape as far as
 * keeps both sides at the distance
 */
function outward({ s, points, ends }: Line, sharp = true): Vec2[] {
  const way = ([x, y]: Vec2): Vec2 => {
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const steps = points.map((p, i) => way([at2(points, i + 1)[0] - p[0], at2(points, i + 1)[1] - p[1]]));
  const last = points.length - 1;
  return points.map((_, i) => {
    let [a, b] = [at2(steps, i - 1), at2(steps, i)];
    if (!s.useCyclicU && i === 0) a = b = ends[0] ? way(ends[0]) : b;
    if (!s.useCyclicU && i === last) a = b = ends[1] ? way(ends[1]) : a;
    const [x, y] = way([a[0] + b[0], a[1] + b[1]]);
    const reach = sharp ? 1 / Math.max(x * a[0] + y * a[1], 1e-6) : 1;
    return [-y * reach, x * reach];
  });
}

function moved(l: Line, by: number): Vec2[] {
  if (!by) return l.points;
  const ways = outward(l);
  return l.points.map((p, i) => [p[0] + at2(ways, i)[0] * by * at(l.radii, i), p[1] + at2(ways, i)[1] * by * at(l.radii, i)]);
}

type AddFace = (vs: number[], uvs: number[], sharp: boolean, material: number) => void;

/** The profile carried along an outline */
function sweep(me: MeshData, face: AddFace, l: Line, c: Curve, { points: across, closed }: Profile): void {
  const { s, points, radii } = l;
  const ways = outward(l, c.dimensions === '2D');
  const base = me.vertCount;
  const [n, m] = [points.length, across.length];
  points.forEach((p, i) => {
    const way = at2(ways, i);
    const radius = at(radii, i);
    for (const q of across) me.co.push(f32(p[0] + way[0] * (c.offset + q.out) * radius), f32(p[1] + way[1] * (c.offset + q.out) * radius), f32(q.z * radius));
  });
  const steps = s.useCyclicU ? n : n - 1;
  for (let i = 0; i < steps; i++) {
    const a = base + i * m;
    const b = base + ((i + 1) % n) * m;
    const [u0, u1] = [i / steps, (i + 1) / steps];
    for (let k = closed ? 0 : 1; k < m; k++) {
      const j = (k + m - 1) % m;
      const [v1, v0] = closed ? [(k || m) / m, j / m] : [k / (m - 1), j / (m - 1)];
      face([a + k, b + k, b + j, a + j], [u0, v1, u1, v1, u1, v0, u0, v0], !s.useSmooth, s.materialIndex);
    }
  }
}

function clockwise(points: Vec2[]): boolean {
  return points.reduce((sum, p, i) => sum + p[0] * at2(points, i + 1)[1] - p[1] * at2(points, i + 1)[0], 0) < 0;
}

function inside(p: Vec2, points: Vec2[]): boolean {
  let odd = false;
  points.forEach((a, i) => {
    const b = at2(points, i + 1);
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) odd = !odd;
  });
  return odd;
}
