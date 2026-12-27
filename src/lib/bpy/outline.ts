// The mesh of a flat curve (text, or a curve with dimensions = '2D'), as Blender makes it: its closed outlines filled
// on the front and the back, and between them a wall that follows each outline, straight (extrude) with rounded edges
// (bevel_depth)
import { UvLayer } from './columns';
import { beveled, drawAlong, profilesOf, radiiAt, thickness } from './curve-bevel';
import { fill, type Vec2 } from './fill';
import { at, type Vec3 } from './math';
import { MeshData } from './mesh';
import { TextCurve, type Curve, type Spline } from './scene';
import { distinct, samples, type Sample } from './spline';

/** A spline as drawn */
interface Line {
  s: Spline;
  points: Vec2[];
  /** How far each is above the plane, where a modifier or a script moved it off */
  heights: number[];
  samples: Sample[];
  /** The way it leaves its first point and arrives at its last, when its handles say so */
  ends: (Vec2 | undefined)[];
}

/** shapes: the splines filled together, each letter on its own */
export function outlineMesh(c: Curve, shapes: Spline[][]): MeshData {
  const me = new MeshData();
  const uv: number[] = [];
  const profiles = profilesOf(c);
  const [profile] = profiles;
  const spots = spotsOf(c, profiles.length > 0);
  const face = (vs: number[], uvs: number[], sharp: boolean, material: number) => {
    me.addFace(vs, sharp, material);
    uv.push(...uvs);
  };
  const plain = !profile && !c.offset;
  const sweeps = c.fillSolver === 'SWEEP_LINE';
  // Nothing is filled inside a wall that is closed in itself
  const filled = c.dimensions === '2D' && (c.fillFront || c.fillBack) && !profile?.closed;
  const drawn = shapes.map((splines) => {
    const lines = splines.map((s): Line => {
      const { pts: all, first, last } = samples(s);
      const pts = profile ? distinct(all, s.useCyclicU) : all;
      return { s, points: pts.map((p) => [p.co[0], p.co[1]]), heights: pts.map((p) => p.co[2]), samples: pts, ends: [first && [first[0], first[1]], last && [last[0], last[1]]] };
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
        l.samples.reverse();
      }
      const start = l.s.bezierPoints[0]?.co;
      const from = plain && start ? l.points.findIndex((p) => p[0] === start[0] && p[1] === start[1]) : -1;
      if (from > 0) {
        turn(l.points, from);
        turn(l.heights, from);
      }
    });
    return { lines, closed, turned };
  });
  // The fronts of all shapes from the last to the first, their backs likewise, and then the walls from the first on.
  // They are where the wall ends: its last point is the front's edge and its first the back's
  const ends = profile ? [...(c.fillFront ? [{ front: true, q: profile.points.at(-1) ?? FLAT }] : []), ...(c.fillBack ? [{ front: false, q: profile.points[0] ?? FLAT }] : [])] : [{ front: true, q: FLAT }];
  for (const { front, q } of filled ? ends : []) {
    for (const { closed, turned } of drawn.flatMap(byMaterial).reverse()) {
      const edge = closed.map((l) => spots(l).map((spot) => spot(q)));
      // By the rule an outline runs the way it was given; without one, the way it was turned to
      const { points, tris } = fill(edge.map((l) => l.map(([x, y]): Vec2 => [x, y])), sweeps === plain ? turned : [], !sweeps && c.fillRule === 'EVEN_ODD');
      if (!tris.length) continue;
      const base = me.vertCount;
      const heights = edge.flatMap((l) => l.map((v) => v[2]));
      points.forEach(([x, y], i) => me.addVert(x, y, heights[i] ?? q[1]));
      for (const t of tris) {
        const vs = front ? t : [t[2], t[1], t[0]];
        face(vs.map((v) => base + v), vs.flatMap((v) => [v / (points.length - 1), 0]), !!profile || plain, closed[0]?.s.materialIndex ?? 0);
      }
    }
  }
  for (const l of drawn.flatMap((d) => d.lines)) {
    // Delaunay cuts nothing that stands upright, and so leaves the ends open
    for (const across of profiles) drawAlong(me, (vs, uvs) => face(vs, uvs, !l.s.useSmooth, l.s.materialIndex), spots(l).map((spot) => across.points.map(spot)), across, l.s.useCyclicU, c.useFillCaps && sweeps);
    // Without a wall, what is not filled is a line
    if (profile || (filled && l.s.useCyclicU)) continue;
    const base = me.vertCount;
    const line = spots(l).map((spot) => spot(FLAT));
    for (const v of line) me.addVert(...v);
    for (let i = 0; i < line.length - (l.s.useCyclicU ? 0 : 1); i++) me.addEdge(base + i, base + ((i + 1) % line.length));
  }
  me.calcEdges();
  if (me.faceCount) me.uvLayers = [new UvLayer('UVMap', uv)];
  return me;
}

/** The outlines of each material, which are filled apart from the others: one is no hole in another's */
function byMaterial({ closed, turned }: { closed: Line[]; turned: boolean[] }): { closed: Line[]; turned: boolean[] }[] {
  const materials = [...new Set(closed.map((l) => l.s.materialIndex))].sort((a, b) => a - b);
  return materials.map((m) => {
    const own = (l: Line | undefined): boolean => l?.s.materialIndex === m;
    return { closed: closed.filter(own), turned: turned.filter((_, i) => own(closed[i])) };
  });
}

/** Starts a list from another of its places */
const turn = (list: unknown[], from: number): void => void list.push(...list.splice(0, from));
const right = (points: Vec2[]): number => Math.max(...points.map((p) => p[0]));
const at2 = (points: Vec2[], i: number): Vec2 => points[(i + points.length) % points.length] ?? [0, 0];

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

/** Where a point of the profile is, at a place along a line */
type Spot = (q: Vec2) => Vec3;
/** On the line itself */
const FLAT: Vec2 = [0, 0];

/** The places a line is drawn at: its points, or those between the factors where it is open and has a wall */
function spotsOf(c: Curve, walled: boolean): (l: Line) => Spot[] {
  const thick = thickness(c);
  return (l) => {
    const { points, heights } = l;
    const places = walled && !l.s.useCyclicU ? beveled(c, l.samples) : points.map((_, i) => i);
    const radii = walled ? thick(places, radiiAt(places, l.samples.map((p) => p.radius)), points.length - 1) : [];
    const ways = outward(l, c.dimensions === '2D');
    return places.map((x, k) => {
      const [i, j] = [Math.floor(x), Math.ceil(x)];
      const between = (a: number, b: number) => a + (b - a) * (x - i);
      const [p, way] = [points, ways].map((all): Vec2 => [between(at2(all, i)[0], at2(all, j)[0]), between(at2(all, i)[1], at2(all, j)[1])]);
      const [height, radius] = [between(at(heights, i), at(heights, j)), radii[k] ?? 1];
      return ([out, z]) => [(p?.[0] ?? 0) + (way?.[0] ?? 0) * (c.offset + out) * radius, (p?.[1] ?? 0) + (way?.[1] ?? 0) * (c.offset + out) * radius, height + z * radius];
    });
  };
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
