// The mesh of a flat curve (text, or a curve with dimensions = '2D'), as Blender makes it: its closed outlines filled
// on the front and the back, and between them a wall that follows each outline, straight (extrude) with rounded edges
// (bevel_depth)
import { UvLayer } from './columns';
import { fill, type Vec2 } from './fill';
import { at } from './math';
import { MeshData } from './mesh';
import { TextCurve, unsupported, type Curve, type Spline } from './scene';
import { distinct, samples } from './spline';

/** A spline as drawn */
interface Line {
  s: Spline;
  points: Vec2[];
  /** How far each is above the plane, where a modifier or a script moved it off */
  heights: number[];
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
    me.addFace(vs, sharp, material);
    uv.push(...uvs);
  };
  const plain = !profile && !c.offset;
  const sweeps = c.fillSolver === 'SWEEP_LINE';
  const filled = c.dimensions === '2D' && (c.fillFront || c.fillBack);
  const drawn = shapes.map((splines) => {
    const lines = splines.map((s): Line => {
      const { pts: all, first, last } = samples(s);
      const pts = profile ? distinct(all, s.useCyclicU) : all;
      return { s, points: pts.map((p) => [p.co[0], p.co[1]]), heights: pts.map((p) => p.co[2]), radii: pts.map((p) => (profile ? p.radius : 1)), ends: [first && [first[0], first[1]], last && [last[0], last[1]]] };
    }).filter((l) => l.points.length > 1);
    const closed = lines.filter((l) => l.s.useCyclicU);
    // Sweep Line numbers the outlines from the one that reaches furthest right, and so the fill's UVs
    if (sweeps && !(c instanceof TextCurve)) closed.sort((a, b) => right(b.points) - right(a.points));
    // The outer outlines run clockwise and the holes in them the other way, so left of an outline is out of the shape
    const turned = closed.map((l) => clockwise(l.points) !== (closed.filter((o) => o !== l && l.points.every((p) => inside(p, o.points))).length % 2 === 0));
    // A fill alone keeps the points in the order they were given
    closed.forEach((l, i) => {
      if (!plain && turned[i]) {
        l.points.reverse();
        l.heights.reverse();
        l.radii.reverse();
      }
      const start = l.s.bezierPoints[0]?.co;
      const from = plain && start ? l.points.findIndex((p) => p[0] === start[0] && p[1] === start[1]) : -1;
      if (from > 0) {
        turn(l.points, from);
        turn(l.heights, from);
      }
    });
    if (!filled) return { lines };
    // By the rule an outline runs the way it was given; without one, the way it was turned to
    const { points, tris } = fill(closed.map((l) => (c.offset ? moved(l, c.offset) : l.points)), sweeps === plain ? turned : [], !sweeps && c.fillRule === 'EVEN_ODD');
    return { lines, cover: { points, tris, radii: closed.flatMap((l) => l.radii), heights: closed.flatMap((l) => l.heights), material: closed[0]?.s.materialIndex ?? 0 } };
  });
  // The fronts of all shapes from the last to the first, their backs likewise, and then the walls from the first on
  const height = profile ? c.extrude + c.bevelDepth : 0;
  for (const side of profile ? [...(c.fillFront ? [1] : []), ...(c.fillBack ? [-1] : [])] : [1]) {
    for (const { cover } of [...drawn].reverse()) {
      if (!cover?.tris.length) continue;
      const { points, tris, radii, heights, material } = cover;
      const base = me.vertCount;
      points.forEach(([x, y], i) => me.addVert(x, y, (heights[i] ?? 0) + side * height * (radii[i] ?? 1)));
      for (const t of tris) {
        const vs = side > 0 ? t : [t[2], t[1], t[0]];
        face(vs.map((v) => base + v), vs.flatMap((v) => [v / (points.length - 1), 0]), !!profile || plain, material);
      }
    }
  }
  for (const { lines } of drawn) {
    for (const l of lines) {
      const { s, points } = l;
      if (profile) {
        sweep(me, face, l, c, profile);
        continue;
      }
      // Without a wall, what is not filled is a line
      if (filled && s.useCyclicU) continue;
      const base = me.vertCount;
      moved(l, c.offset).forEach(([x, y], i) => me.addVert(x, y, at(l.heights, i)));
      for (let i = 0; i < points.length - (s.useCyclicU ? 0 : 1); i++) me.addEdge(base + i, base + ((i + 1) % points.length));
    }
  }
  me.calcEdges();
  if (me.faceCount) me.uvLayers = [new UvLayer('UVMap', uv)];
  return me;
}

/** Starts a list from another of its places */
const turn = (list: unknown[], from: number): void => void list.push(...list.splice(0, from));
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
  const { s, points, heights, radii } = l;
  const ways = outward(l, c.dimensions === '2D');
  const base = me.vertCount;
  const [n, m] = [points.length, across.length];
  points.forEach((p, i) => {
    const way = at2(ways, i);
    const radius = at(radii, i);
    for (const q of across) me.addVert(p[0] + way[0] * (c.offset + q.out) * radius, p[1] + way[1] * (c.offset + q.out) * radius, at(heights, i) + q.z * radius);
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
