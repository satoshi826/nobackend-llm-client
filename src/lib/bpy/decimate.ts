// The Decimate modifier: fewer triangles for the same shape. Edges are collapsed one after another, the one that moves
// the surface least first (the squared distance to the planes of the faces that were there: Garland and Heckbert, 1997).
// With a vertex group, an edge goes later the less its ends belong to it, and one with an end outside it never
import { BMesh } from './bmesh';
import { UvLayer } from './columns';
import { dissolveLimited, type Delimit } from './dissolve-limit';
import { groupNamed, influence } from './influence';
import { add, at, cross, dot, length, scale, sub, type Vec3 } from './math';
import { MeshData, UNMARKED, type EdgeMark } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { triangulate } from './polyfill';
import { EdgeMap } from './rows';
import type { Obj } from './scene';
import { unsubdivide } from './unsubdivide';

interface Triangle {
  verts: [number, number, number];
  /** Per UV layer, two numbers a corner */
  uv: number[][];
  /** The face it is a part of */
  face: number;
}
/** The squared distance to a set of planes, as the ten numbers of a symmetric matrix */
type Quadric = Float64Array;

/** An edge to collapse: what it costs, and where its vertex goes. It is out of date once either end has changed */
interface Collapse {
  cost: number;
  a: number;
  b: number;
  to: Vec3;
  age: number;
}

/** How much each vertex is in the group whose vertices go first, and how much that counts */
interface Wanted {
  w: number[];
  factor: number;
}

/** UNSUBDIV: every other vertex taken out, as bmesh.ops.unsubdivide does */
function coarser(me: MeshData, s: Settings): MeshData {
  const steps = s.num('iterations');
  if (steps < 1) return me;
  const bm = new BMesh();
  bm.fromMesh(me);
  unsubdivide(bm, [...bm.verts.all], steps);
  return result(bm, me);
}

/** DISSOLVE: the faces and edges of nearly flat places joined, as bmesh.ops.dissolve_limit does */
function planar(me: MeshData, s: Settings): MeshData {
  const bm = new BMesh();
  bm.fromMesh(me);
  const delimit = s.get('delimit');
  dissolveLimited(bm, [...bm.verts.all], [...bm.edges.all], s.num('angle_limit'), s.bool('use_dissolve_boundaries'), new Set(['NORMAL', 'MATERIAL', 'SEAM', 'SHARP', 'UV'].filter((x): x is Delimit => Array.isArray(delimit) && delimit.includes(x))));
  return result(bm, me);
}

const result = (bm: BMesh, me: MeshData): MeshData => Object.assign(bm.toMesh(), { activeUv: me.activeUv, renderUv: Math.max(0, me.renderUv), select: undefined });

export function decimate(me: MeshData, s: Settings, _ctx: EvalContext, _o: Obj, { groups }: MeshData): MeshData {
  const type = s.str('decimate_type');
  // Blender leaves so few faces alone
  if (me.faceCount <= 3) return me;
  if (type === 'DISSOLVE') return planar(me, s);
  if (type === 'UNSUBDIV') return coarser(me, s);
  const triangles: Triangle[] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const corners = triangulate(me, f);
    for (let i = 0; i < corners.length; i += 3) {
      const [a, b, c] = [at(corners, i), at(corners, i + 1), at(corners, i + 2)];
      triangles.push({ verts: [at(me.loopVert, a), at(me.loopVert, b), at(me.loopVert, c)], uv: me.uvLayers.map((l) => [a, b, c].flatMap((x) => [at(l.uv, x * 2), at(l.uv, x * 2 + 1)])), face: f });
    }
  }
  const ratio = s.num('ratio');
  if (ratio >= 1) return me;
  const co = Array.from({ length: me.vertCount }, (_, v) => me.vert(v));
  const factor = s.num('vertex_group_factor');
  const share = influence(groups, s);
  const marks = me.marked ? me.edgeMarks() : undefined;
  const left = collapsed(co, triangles, Math.floor(triangles.length * ratio), me, marks, factor && groupNamed(groups, s) ? { w: co.map((_, v) => share(v)), factor } : undefined);
  const faces = s.bool('use_collapse_triangulate') ? left.map((t) => ({ verts: [...t.verts], uv: t.uv, face: t.face })) : joined(left);

  const out = new MeshData();
  const used = [...new Set(faces.flatMap((f) => f.verts))].sort((a, b) => a - b);
  const index = new Map(used.map((v, i) => [v, i]));
  out.co = used.flatMap((v) => co[v] ?? [0, 0, 0]);
  out.addFaces(faces.map((f) => f.verts.map((v) => index.get(v) ?? 0)));
  out.uvLayers = me.uvLayers.map((l, k) => new UvLayer(l.name, faces.flatMap((f) => f.uv[k] ?? [])));
  out.activeUv = me.activeUv;
  out.renderUv = Math.max(0, me.renderUv);
  out.sharpFace = faces.map((f) => at(me.sharpFace, f.face));
  out.materialIndex = faces.map((f) => at(me.materialIndex, f.face));
  out.calcEdges();
  out.markEdges((a, b) => marks?.get(at(used, a), at(used, b)));
  return out;
}

/** The triangles left when there are no more than wanted; moves the vertices that stay, and the marks of the edges */
function collapsed(co: Vec3[], triangles: Triangle[], want: number, me: MeshData, marks?: EdgeMap<EdgeMark>, wanted?: Wanted): Triangle[] {
  const around = co.map((): Set<Triangle> => new Set());
  for (const t of triangles) for (const v of t.verts) around[v]?.add(t);
  const of = (v: number): Set<Triangle> => around[v] ?? new Set();
  const p = (v: number): Vec3 => co[v] ?? [0, 0, 0];
  const normal = ([a, b, c]: readonly number[], moved?: { from: number; to: Vec3 }): Vec3 => {
    const q = (v = 0): Vec3 => (v === moved?.from ? moved.to : p(v));
    return cross(sub(q(b), q(a)), sub(q(c), q(a)));
  };

  const quadrics = co.map((): Quadric => new Float64Array(10));
  const addPlane = (v: number, n: Vec3, d: number, weight: number): void => {
    const q = quadrics[v];
    const r = [...n, d];
    let k = 0;
    if (q) for (let i = 0; i < 4; i++) for (let j = i; j < 4; j++) q[k] = (q[k++] ?? 0) + weight * at(r, i) * at(r, j);
  };
  // The triangles on each edge
  const sides = new EdgeMap<Triangle[]>(triangles.length * 1.5);
  for (const t of triangles) {
    const n = normal(t.verts);
    const size = length(n);
    if (size > 0) for (const v of t.verts) addPlane(v, scale(n, 1 / size), -dot(n, p(t.verts[0])) / size, size);
    t.verts.forEach((v, i) => {
      const w = at(t.verts, (i + 1) % 3);
      const on = sides.get(v, w);
      if (on) on.push(t);
      else sides.set(v, w, [t]);
    });
  }
  // The border of the surface and of each material holds its line: planes along it, upright on the faces
  const { ends } = sides.edges;
  for (const [e, [a, b]] of ends.entries()) {
    const ts = sides.values[e] ?? [];
    const [first, second] = ts;
    if (!first || (ts.length === 2 && second && me.materialIndex[first.face] === me.materialIndex[second.face])) continue;
    for (const t of ts) {
      const along = sub(p(b), p(a));
      const n = cross(along, normal(t.verts));
      const size = length(n);
      if (size > 0) for (const v of [a, b]) addPlane(v, scale(n, 1 / size), -dot(n, p(a)) / size, BORDER * dot(along, along));
    }
  }

  const ages = co.map(() => 0);
  const heap = new Heap();
  const offer = (a: number, b: number): void => {
    const [wa, wb] = wanted ? [at(wanted.w, a), at(wanted.w, b)] : [1, 1];
    if (wa <= 0 || wb <= 0) return;
    const q = new Float64Array(10);
    for (const v of [a, b]) for (let i = 0; i < 10; i++) q[i] = (q[i] ?? 0) + (quadrics[v]?.[i] ?? 0);
    const [from, to] = [p(a), p(b)];
    const best = lowest(q);
    // Where the planes say too little, a place far off the edge can be as good: it stays near
    const near = best && length(sub(best, scale(add(from, to), 0.5))) <= length(sub(to, from)) * 2 ? best : undefined;
    const places = near ? [near] : [scale(add(from, to), 0.5), from, to];
    const found = places.map((x) => ({ x, cost: costAt(q, x) })).reduce((x, y) => (y.cost < x.cost - 1e-15 ? y : x));
    // Of edges that cost nothing (on a plane), the short ones go first
    let [cost, long] = [Math.max(0, found.cost), dot(sub(to, from), sub(to, from))];
    if (wanted) [cost, long] = weighted(cost, long, (wa + wb) / 2, wanted.factor);
    heap.push({ cost: cost + 1e-9 * long ** 2, a, b, to: found.x, age: at(ages, a) + at(ages, b) });
  };
  for (const [a, b] of ends) offer(a, b);

  let count = triangles.length;
  for (let next = heap.pop(); next && count > want; next = heap.pop()) {
    const { a, b, to, age } = next;
    if (!of(a).size || !of(b).size || at(ages, a) + at(ages, b) !== age) continue;
    const gone = [...of(a)].filter((t) => t.verts.includes(b));
    const next2 = (v: number): Set<number> => new Set([...of(v)].flatMap((t) => t.verts));
    // The two ends share only the corners across the edge, or the surface would close on itself
    const shared = [...next2(a)].filter((v) => v !== a && v !== b && next2(b).has(v));
    if (!gone.length || shared.length !== gone.length) continue;
    const turned = [a, b].some((v) => [...of(v)].some((t) => {
      if (gone.includes(t)) return false;
      const [was, is] = [normal(t.verts), normal(t.verts, { from: v, to })];
      return dot(was, is) <= 0.2 * length(was) * length(is);
    }));
    if (turned) continue;

    const along = share(p(a), p(b), to);
    slideCorners(gone, of(a), of(b), a, b, along);
    if (wanted) wanted.w[a] = at(wanted.w, a) * (1 - along) + at(wanted.w, b) * along;
    // Of two edges that become one, the marks of either stay
    if (marks) for (const v of next2(b)) {
      const [was, is = UNMARKED] = [marks.get(b, v), marks.get(a, v)];
      if (was && v !== a) marks.set(a, v, { sharp: Math.max(is.sharp, was.sharp), seam: Math.max(is.seam, was.seam), crease: Math.max(is.crease, was.crease), like: is.like ?? was.like });
    }
    for (const t of gone) for (const v of t.verts) around[v]?.delete(t);
    for (const t of of(b)) {
      t.verts = [t.verts[0] === b ? a : t.verts[0], t.verts[1] === b ? a : t.verts[1], t.verts[2] === b ? a : t.verts[2]];
      of(a).add(t);
    }
    of(b).clear();
    co[a] = to;
    quadrics[a]?.forEach((x, i, q) => (q[i] = x + (quadrics[b]?.[i] ?? 0)));
    count -= gone.length;
    // The ages of both ends count, so that no edge still waiting looks up to date again
    ages[a] = at(ages, a) + at(ages, b) + 1;
    for (const v of next2(a)) if (v !== a) offer(a, v);
  }
  const alive = new Set(around.flatMap((ts) => [...ts]));
  return triangles.filter((t) => alive.has(t));
}
/**
 * What an edge costs, and its length squared, when its ends are in the group by a share: the less, the later it goes, and
 * the later the longer it is, so that the faces left are the larger the more they are in the group
 */
function weighted(cost: number, long: number, share: number, factor: number): [number, number] {
  return [cost + WANTED * factor * (1 / share - 1) * long ** 1.5, long / share];
}
/** How much a group counts beside the shape: it leaves the faces spread over a sphere and a plane about as Blender does, at any factor */
const WANTED = 0.3;
/** How much more than a face of its size a border counts */
const BORDER = 10;

/** How far along the edge a place is, from 0 to 1 */
const share = (a: Vec3, b: Vec3, p: Vec3): number => Math.min(1, Math.max(0, dot(sub(p, a), sub(b, a)) / (dot(sub(b, a), sub(b, a)) || 1)));

/** The UVs at both ends move along the edge as their vertex does; those of another island, which the edge is not in, stay */
function slideCorners(gone: Triangle[], atA: Set<Triangle>, atB: Set<Triangle>, a: number, b: number, t: number): void {
  const moves = gone.map((g) => g.uv.map((l) => ({ a: l.slice(g.verts.indexOf(a) * 2, g.verts.indexOf(a) * 2 + 2), b: l.slice(g.verts.indexOf(b) * 2, g.verts.indexOf(b) * 2 + 2) })));
  for (const [ts, v, end] of [[atA, a, 'a'], [atB, b, 'b']] as const) for (const x of ts) x.uv.forEach((l, k) => {
    const i = x.verts.indexOf(v) * 2;
    const m = moves.map((g) => g[k]).find((g) => g && Math.abs(at(g[end], 0) - at(l, i)) < 1e-6 && Math.abs(at(g[end], 1) - at(l, i + 1)) < 1e-6);
    if (m) for (const c of [0, 1]) l[i + c] = at(m.a, c) + (at(m.b, c) - at(m.a, c)) * t;
  });
}

const costAt = (q: Quadric, [x, y, z]: Vec3): number => {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0, j = 0] = q;
  return a * x * x + 2 * b * x * y + 2 * c * x * z + 2 * d * x + e * y * y + 2 * f * y * z + 2 * g * y + h * z * z + 2 * i * z + j;
};

/** Where the distance to the planes is least; none when they leave a direction open */
function lowest([a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0]: Quadric): Vec3 | undefined {
  const [rows, right]: [Vec3[], Vec3] = [[[a, b, c], [b, e, f], [c, f, h]], [-d, -g, -i]];
  const [r0 = [0, 0, 0], r1 = [0, 0, 0], r2 = [0, 0, 0]] = rows;
  const [m0, m1, m2] = [cross(r1, r2), cross(r2, r0), cross(r0, r1)];
  const det = dot(r0, m0);
  if (Math.abs(det) < 1e-6 * ((a + e + h) / 3) ** 3) return undefined;
  return scale(add(add(scale(m0, right[0]), scale(m1, right[1])), scale(m2, right[2])), 1 / det);
}

/** Triangles of one face put together again, where they still make one outline */
function joined(triangles: Triangle[]): { verts: number[]; uv: number[][]; face: number }[] {
  const byFace = new Map<number, Triangle[]>();
  for (const t of triangles) byFace.set(t.face, [...(byFace.get(t.face) ?? []), t]);
  return [...byFace.values()].flatMap((parts) => {
    const corners = parts.flatMap((t) => t.verts.map((v, i) => ({ v, to: at(t.verts, (i + 1) % 3), t, i })));
    const inner = new Set(corners.map((c) => `${c.to} ${c.v}`));
    const outline = new Map(corners.filter((c) => !inner.has(`${c.v} ${c.to}`)).map((c) => [c.v, c]));
    const [first] = outline.values();
    const loop = first ? [first] : [];
    for (let c = outline.get(first?.to ?? -1); c && c !== first && loop.length < outline.size; c = outline.get(c.to)) loop.push(c);
    const whole = parts.length > 1 && loop.length === outline.size && loop.length === parts.length + 2;
    if (!whole) return parts.map((t) => ({ verts: [...t.verts], uv: t.uv, face: t.face }));
    return [{ verts: loop.map((c) => c.v), uv: (first?.t.uv ?? []).map((_, k) => loop.flatMap((c) => (c.t.uv[k] ?? []).slice(c.i * 2, c.i * 2 + 2))), face: first?.t.face ?? 0 }];
  });
}

/** Collapses, the cheapest first */
class Heap {
  private readonly items: Collapse[] = [];
  push(x: Collapse): void {
    const { items } = this;
    let i = items.length;
    items.push(x);
    for (let up = (i - 1) >> 1; i > 0; up = (i - 1) >> 1) {
      const y = items[up];
      if (!y || y.cost <= x.cost) break;
      items[i] = y;
      i = up;
    }
    items[i] = x;
  }
  pop(): Collapse | undefined {
    const { items } = this;
    const top = items[0];
    const x = items.pop();
    if (!x || !items.length) return top;
    let i = 0;
    for (;;) {
      let down = i * 2 + 1;
      if (down >= items.length) break;
      if ((items[down + 1]?.cost ?? Infinity) < (items[down]?.cost ?? 0)) down++;
      const y = items[down];
      if (!y || y.cost >= x.cost) break;
      items[i] = y;
      i = down;
    }
    items[i] = x;
    return top;
  }
}
