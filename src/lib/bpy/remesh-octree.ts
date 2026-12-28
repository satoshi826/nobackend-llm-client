// The Remesh modifier's modes other than Voxel: the shape as cells of a grid, each cell the surface runs through giving
// one vertex, and each edge of the grid that goes through the surface a quad between the four cells around it
import { add, at, cross, dot, normalize, scale, sub, type Vec3 } from './math';
import { lidsOf } from './boolean-open';
import { evalNotes } from './eval-notes';
import { principal } from './ik';
import { MeshData } from './mesh';
import { triangulate } from './polyfill';
import { EdgeMap } from './rows';
import { BpyError } from './scene';

/** Where the edges of a cell meet the surface */
interface Cell {
  /** Its place in the grid */
  i: [number, number, number];
  points: Vec3[];
  normals: Vec3[];
  vertex: number;
}
/** The cells around an edge of the grid, and which of its two points is in the shape */
interface Quad {
  around: Cell[];
  inner: number;
}
/** More cells than a page can hold */
const MOST = 2e6;

/** Triangles by the places of their corners */
interface Shape {
  co: number[];
  tris: number[];
}
/** A mesh with its openings closed, as Blender closes them */
function closed(me: MeshData): Shape {
  const tris = Array.from({ length: me.faceCount }, (_, f) => triangulate(me, f).map((l) => at(me.loopVert, l))).flat();
  const lids = lidsOf(me, tris, (v) => v, 0);
  return { co: [...me.co, ...lids.flatMap((l) => l.top)], tris: [...tris, ...lids.flatMap((l) => l.tris)] };
}

/** share: how much of the grid the mesh fills. least: how large a part must be to stay, against the largest */
export function octreeRemesh(me: MeshData, { mode, depth, share, least }: { mode: string; depth: number; share: number; least: number }): MeshData {
  const out = new MeshData();
  if (!me.faceCount || !(share > 0)) return out;
  const [low, high]: [Vec3, Vec3] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let i = 0; i < me.co.length; i++) {
    const k = i % 3;
    low[k] = Math.min(at(low, k), at(me.co, i));
    high[k] = Math.max(at(high, k), at(me.co, i));
  }
  const n = 2 ** depth;
  const step = Math.max(...sub(high, low)) / share / n;
  if (!(step > 0)) return out;
  const origin = low.map((x, k) => (x + at(high, k)) / 2 - (step * n) / 2);
  const size = n + 1;
  const cells = new Map<number, Cell>();
  const keyOf = (i: number[]) => (at(i, 0) * size + at(i, 1)) * size + at(i, 2);
  const cellAt = (i: [number, number, number]): Cell => {
    const key = keyOf(i);
    let c = cells.get(key);
    if (!c) {
      if (cells.size >= MOST) throw new BpyError('RuntimeError', `Remesh: octree_depth ${depth} gives more than ${MOST} faces. Use a smaller one.`);
      cells.set(key, (c = { i, points: [], normals: [], vertex: -1 }));
    }
    return c;
  };
  const quads: Quad[] = [];
  const shape = closed(me);
  const all = [0, 1, 2].flatMap((axis) => crossings(shape, axis, origin, step, size));
  // Those that lead nowhere only draw the vertices beside them
  for (const { axis, line, along, normal, ends, enters } of [...all.filter((x) => x.ends), ...all.filter((x) => !x.ends)]) {
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    const around = [[-1, -1], [-1, 0], [0, 0], [0, -1]].flatMap(([a = 0, b = 0]) => {
      const i: [number, number, number] = [0, 0, 0];
      i[axis] = Math.ceil(along) - 1;
      i[u] = line[0] + a;
      i[v] = line[1] + b;
      const c = ends ? cellAt(i) : cells.get(keyOf(i));
      return c ? [c] : [];
    });
    const p: Vec3 = [0, 0, 0];
    p[axis] = at(origin, axis) + along * step;
    p[u] = at(origin, u) + line[0] * step;
    p[v] = at(origin, v) + line[1] * step;
    for (const c of around) {
      c.points.push(p);
      c.normals.push(normal);
    }
    if (ends) {
      const inner = [0, 0, 0];
      inner[axis] = Math.ceil(along) - (enters ? 0 : 1);
      inner[u] = line[0];
      inner[v] = line[1];
      quads.push({ around: enters ? around : around.reverse(), inner: keyOf(inner) });
    }
  }
  if (!quads.length) evalNotes.add('Warning: a Remesh leaves nothing of a mesh without thickness. Put a Solidify modifier before it.');
  const order = (c: Cell): number => c.i.reduce((sum, x, k) => sum + spread(x) * 2 ** (2 - k), 0);
  const kept = large(quads, least);
  for (const c of [...new Set(kept.flatMap((q) => q.around))].map((c) => ({ c, at: order(c) })).sort((a, b) => a.at - b.at).map((x) => x.c)) {
    c.vertex = out.vertCount;
    out.addVert(...placed(c, mode, origin, step));
  }
  for (const quad of kept) out.addFace(quad.around.map((c) => c.vertex));
  return out;
}
/** A number with two places left free after each of its bits: Blender goes through a cube's eight parts one by one, and through theirs */
function spread(x: number): number {
  let out = 0;
  for (let bit = 1; x; x >>= 1, bit *= 8) if (x & 1) out += bit;
  return out;
}
/** The quads of the parts that are large enough. Where four meet at an edge, those around the same point of the shape go on in one part */
function large(quads: Quad[], least: number): Quad[] {
  const part = quads.map((_, i) => i);
  const partOf = (i: number): number => {
    let p = i;
    while (at(part, p) !== p) p = part[p] = at(part, at(part, p));
    return p;
  };
  const number = new Map([...new Set(quads.flatMap((q) => q.around))].map((c, i) => [c, i]));
  const beside = new EdgeMap<number[]>();
  quads.forEach(({ around }, i) => around.forEach((c, k) => {
    const [a, b] = [number.get(c) ?? 0, number.get(around[(k + 1) % 4] ?? c) ?? 0];
    const all = beside.get(a, b);
    if (all) all.push(i);
    else beside.set(a, b, [i]);
  }));
  for (const all of beside.values) for (const i of all) for (const j of all) {
    if (j < i && (all.length < 3 || quads[i]?.inner === quads[j]?.inner)) part[partOf(i)] = partOf(j);
  }
  const sizes = new Map<number, number>();
  for (const i of part.keys()) sizes.set(partOf(i), (sizes.get(partOf(i)) ?? 0) + 1);
  const most = Math.max(0, ...sizes.values());
  return quads.filter((_, i) => (sizes.get(partOf(i)) ?? 0) >= least * most);
}

function placed({ i, points, normals }: Cell, mode: string, origin: number[], step: number): Vec3 {
  const middle = i.map((x, k) => at(origin, k) + (x + 0.5) * step);
  if (mode === 'BLOCKS') return [at(middle, 0), at(middle, 1), at(middle, 2)];
  const mean = scale(points.reduce(add), 1 / points.length);
  return mode === 'SHARP' ? add(mean, corner(points.map((p) => sub(p, mean)), normals)) : mean;
}

/** What a flat of the surface must pull a vertex in its direction to count: less of it leaves the vertex in the middle */
const PULL = 0.1;
/** The place nearest to the middle that is on all planes through the points, as far as they agree on one */
function corner(points: Vec3[], normals: Vec3[]): Vec3 {
  const ways = normals.map(normalize);
  const pull = [0, 1, 2].map((r) => [0, 1, 2].map((c) => ways.reduce((sum, n) => sum + at(n, r) * at(n, c), 0)));
  const to = ways.map((n, i) => scale(n, dot(n, points[i] ?? n))).reduce(add);
  return principal(pull).reduce<Vec3>((p, { value, vector: [x = 0, y = 0, z = 0] }) => (value < PULL ? p : add(p, scale([x, y, z], dot([x, y, z], to) / value))), [0, 0, 0]);
}

interface Crossing {
  axis: number;
  /** The grid's line along the axis, by its place on the two others */
  line: [number, number];
  /** Where on it, in steps */
  along: number;
  normal: Vec3;
  /** Whether only one of the two points of the grid is in the shape, and whether that is the second */
  ends: boolean;
  enters: boolean;
}
/** Where the grid's lines along an axis go through the surface: once between two of its points, by the mesh's first face there */
function crossings({ co, tris }: Shape, axis: number, origin: number[], step: number, size: number): Crossing[] {
  const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
  const found = new Map<number, Crossing>();
  const grid = (x: number, k: number) => (at(co, x * 3 + k) - at(origin, k)) / step;
  const vert = (v: number): Vec3 => [at(co, v * 3), at(co, v * 3 + 1), at(co, v * 3 + 2)];
  for (let t = 0; t < tris.length; t += 3) {
    const vs = tris.slice(t, t + 3);
    const [us, vv, ws] = [vs.map((x) => grid(x, u)), vs.map((x) => grid(x, v)), vs.map((x) => grid(x, axis))];
    const [a = 0, b = 0, c = 0] = vs;
    const normal = cross(sub(vert(b), vert(a)), sub(vert(c), vert(a)));
    if (!normal[axis]) continue;
    for (let i = Math.max(0, Math.ceil(Math.min(...us))); i <= Math.min(size - 1, Math.floor(Math.max(...us))); i++) {
      for (let j = Math.max(0, Math.ceil(Math.min(...vv))); j <= Math.min(size - 1, Math.floor(Math.max(...vv))); j++) {
        // On which side of each edge the line is, worked out the same way for both triangles that have the edge
        const sides = [0, 1, 2].map((e) => {
          const [p, q] = [e, (e + 1) % 3];
          const turned = at(vs, p) > at(vs, q);
          const [s, r] = turned ? [q, p] : [p, q];
          const side = (at(us, r) - at(us, s)) * (j - at(vv, s)) - (at(vv, r) - at(vv, s)) * (i - at(us, s));
          return turned ? -side : side;
        });
        // One right on an edge counts as a little beside it
        const ways = sides.map((side, e) => {
          const q = (e + 1) % 3;
          return Math.sign(side || at(vv, e) - at(vv, q) || at(us, q) - at(us, e));
        });
        if (ways[0] !== ways[1] || ways[1] !== ways[2]) continue;
        const whole = sides.reduce((x, y) => x + y);
        const along = (at(ws, 2) * at(sides, 0) + at(ws, 0) * at(sides, 1) + at(ws, 1) * at(sides, 2)) / whole;
        const key = (i * size + j) * size + Math.ceil(along);
        const before = found.get(key);
        if (before) before.ends = !before.ends;
        else found.set(key, { axis, line: [i, j], along, normal, ends: true, enters: false });
      }
    }
  }
  // Every second one along a line comes out of the shape again
  const lines = new Map<number, Crossing[]>();
  for (const c of found.values()) if (c.ends) {
    const key = c.line[0] * size + c.line[1];
    const all = lines.get(key);
    if (all) all.push(c);
    else lines.set(key, [c]);
  }
  for (const all of lines.values()) all.sort((a, b) => a.along - b.along).forEach((c, i) => (c.enters = i % 2 === 0));
  return [...found.values()];
}
