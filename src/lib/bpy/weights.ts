// Automatic weights: how much each vertex belongs to each bone, as if the bones warmed the surface (Baran and Popović,
// "Automatic Rigging and Animation of 3D Characters", 2007). A vertex takes the heat of the nearest bone it sees, and
// heat spreads over the surface
import { add, at, cross, dot, f32, length, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { triangulate } from './polyfill';

/** How strongly a bone warms a vertex, by the part of the surface that is the vertex's and the square of the distance */
const WARMTH = 4;
/** Bones as near as the nearest but for this share of the way warm a vertex alike */
const AS_NEAR = 1e-4;
/** Weights below the first are left out; up to the second they grow in from 0 */
const [NOTHING, WHOLE] = [0.025, 0.05];

/** A list this short is not cut in halves any more */
const SMALL = 8;

type Tri = [number, number, number];
/** The cotangents of the angles across an edge, summed, and how many triangles it has */
interface Edge {
  cots: number;
  tris: number;
}
/** A bone's ends, in the mesh's space */
type Segment = [Vec3, Vec3];

/** The weights of each bone, from 0 to 1 per vertex, or -1 where it has none: a part no bone reaches has none at all */
export function boneWeights(me: MeshData, bones: Segment[]): number[][] {
  const n = me.vertCount;
  const co = Array.from({ length: n }, (_, v) => me.vert(v));
  const p = (v: number): Vec3 => co[v] ?? [0, 0, 0];
  const tris: Tri[] = [];
  const corner = (ls: number[], i: number): number => at(me.loopVert, at(ls, i));
  for (let f = 0; f < me.faceCount; f++) {
    const ls = triangulate(me, f);
    for (let i = 0; i < ls.length; i += 3) tris.push([corner(ls, i), corner(ls, i + 1), corner(ls, i + 2)]);
  }

  // The cotangents across each edge, the part of the surface that is each vertex's, and which way each faces
  const near = new Map<number, Edge>();
  const area = new Float64Array(n);
  const facing: Vec3[] = co.map(() => [0, 0, 0]);
  const spread = (a: number, b: number, cot: number) => {
    const key = a < b ? a * n + b : b * n + a;
    const edge = near.get(key);
    if (edge) [edge.cots, edge.tris] = [edge.cots + cot, edge.tris + 1];
    else near.set(key, { cots: cot, tris: 1 });
  };
  for (const t of tris) {
    const normal = cross(sub(p(t[1]), p(t[0])), sub(p(t[2]), p(t[0])));
    const twice = length(normal);
    if (twice < 1e-20) continue;
    const sides = [0, 1, 2].map((i) => sub(p(at(t, (i + 1) % 3)), p(at(t, (i + 2) % 3))));
    const cots = [0, 1, 2].map((i) => -dot(sides[(i + 1) % 3] ?? [0, 0, 0], sides[(i + 2) % 3] ?? [0, 0, 0]) / twice);
    const blunt = cots.findIndex((c) => c < 0);
    t.forEach((v, i) => {
      spread(at(t, (i + 1) % 3), at(t, (i + 2) % 3), at(cots, i));
      facing[v] = add(facing[v] ?? [0, 0, 0], scale(normal, 1 / twice));
      // The Voronoi part of an acute triangle; of a blunt one, half for its blunt corner and a quarter for the others
      const part = blunt >= 0 ? twice / (i === blunt ? 4 : 8) : [1, 2].reduce((sum, k) => sum + (at(cots, (i + k) % 3) * dot(sides[(i + k) % 3] ?? [0, 0, 0], sides[(i + k) % 3] ?? [0, 0, 0])) / 8, 0);
      area[v] = at(area, v) + part;
    });
  }

  const sees = visibility(co, tris);
  // The heat each bone gives each vertex, and what a vertex takes in all: as much from each of several as near as from one
  const heats = bones.map(() => new Float64Array(n));
  const taken = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    const out = facing[v] ?? [0, 0, 0];
    const spots = bones.map(([a, b]) => {
      const spot = nearest(p(v), a, b);
      const way = sub(p(v), spot);
      const d = length(way);
      // One the surface turns its back to is farther, up to 2000 times
      return { spot, far: d / (0.5 * (1.001 + dot(way, out) / (d * length(out) || 1))) };
    });
    const least = Math.min(...spots.map((s) => s.far));
    // One that touches the vertex holds it whole
    const heat = (WARMTH * at(area, v)) / Math.max(least * least, 1e-20);
    heats.forEach((given, i) => {
      const { spot, far } = spots[i] ?? { spot: p(v), far: Infinity };
      // A hidden bone warms nothing, and still keeps the ones behind it from doing so, as in Blender
      if (far > least * (1 + AS_NEAR) || !sees(v, spot)) return;
      given[v] = heat;
      taken[v] = at(taken, v) + heat;
    });
  }

  const solve = solver(Float64Array.from(co.flat()), near, taken);
  return heats.map((given) => Array.from(solve(given), (w) => (w < NOTHING ? -1 : f32(w < WHOLE ? ((w - NOTHING) * WHOLE) / (WHOLE - NOTHING) : Math.min(w, 1)))));
}

/** The point of a segment nearest to another */
function nearest(p: Vec3, a: Vec3, b: Vec3): Vec3 {
  const d = sub(b, a);
  const l = dot(d, d);
  return l ? add(a, scale(d, Math.max(0, Math.min(1, dot(sub(p, a), d) / l)))) : a;
}

/** How far a list of points reaches along an axis. co holds three numbers a point */
function reach(list: Int32Array, co: Float64Array, axis: number): [number, number] {
  let [lo, hi] = [Infinity, -Infinity];
  for (const i of list) {
    const x = co[i * 3 + axis] ?? 0;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
}
/** The points before and after the middle one along an axis; none where all are level */
function halves(list: Int32Array, co: Float64Array, axis: number): [Int32Array, Int32Array] | undefined {
  const [lo, hi] = reach(list, co, axis);
  if (!(lo < hi)) return undefined;
  const middle = at(Float64Array.from(list, (i) => co[i * 3 + axis] ?? 0).sort(), list.length >> 1);
  const before = (i: number): boolean => (middle > lo ? (co[i * 3 + axis] ?? 0) < middle : (co[i * 3 + axis] ?? 0) <= middle);
  return [list.filter(before), list.filter((i) => !before(i))];
}

/** A part of the surface whose vertices are taken out of the equations together */
interface Block {
  /** Its own vertices, and after them those of later blocks that they touch, straight or by way of blocks taken out before */
  verts: number[];
  own: number;
  /** A column for each of its own: what is divided by, on the diagonal, and below it how much of the vertex goes into each after it */
  columns: Float64Array;
}
/** What a block leaves to the ones after it: a dense matrix over some vertices, of which the part from the diagonal down counts. skip: how many rows and columns before them are of no more use */
interface Rest {
  verts: number[];
  skip: number;
  matrix: Float64Array;
}

/**
 * Solves (spread + taken) x = heat. What is solved is the same for every bone, so it is taken apart once. The surface is
 * cut in halves again and again, the vertices along each cut kept for after both halves (George, "Nested Dissection of a
 * Regular Finite Element Mesh", 1973). Each piece then is a small dense matrix of its vertices and those they touch, and
 * hands on what is left of it once its own are taken out (Duff and Reid, "The Multifrontal Solution of Indefinite Sparse
 * Symmetric Linear Equations", 1983). `?? 0` and not at(), which reads every kind of array and so is slow here
 */
function solver(co: Float64Array, near: Map<number, Edge>, taken: Float64Array): (heat: Float64Array) => Float64Array {
  const n = taken.length;
  // The neighbors of each vertex: those of v from start[v] on
  const start = new Int32Array(n + 1);
  for (const key of near.keys()) for (const v of [Math.floor(key / n), key % n]) start[v + 1] = at(start, v + 1) + 1;
  for (let v = 0; v < n; v++) start[v + 1] = at(start, v + 1) + at(start, v);
  const next = start.slice();
  const to = new Int32Array(near.size * 2);
  const free = new Float64Array(near.size * 2);
  const diagonal = taken.slice();
  for (const [key, { cots, tris }] of near) {
    const [a, b] = [Math.floor(key / n), key % n];
    for (const [v, w] of [[a, b], [b, a]] as const) {
      const k = at(next, v);
      next[v] = k + 1;
      to[k] = w;
      // The mean of both sides; at an open border the one side counts alone
      free[k] = cots / tris;
      diagonal[v] = at(diagonal, v) + cots / tris;
    }
  }

  const blocks: Block[] = [];
  /** Where a vertex is in the block at hand, and which vertices are out */
  const place = new Int32Array(n).fill(-1);
  const out = new Uint8Array(n);
  /** Makes a block of some vertices, with what the ones before it left there, and gives what it leaves */
  const takeOut = (own: Int32Array, before: Rest[]): Rest[] => {
    if (!own.length) return before;
    const verts: number[] = [];
    const include = (v: number): void => {
      if (place[v] === -1) place[v] = verts.push(v) - 1;
    };
    own.forEach(include);
    for (const v of own) for (let k = start[v] ?? 0; k < (start[v + 1] ?? 0); k++) if (!out[to[k] ?? 0]) include(to[k] ?? 0);
    for (const rest of before) rest.verts.forEach(include);

    const size = verts.length;
    const matrix = new Float64Array(size * size);
    own.forEach((v, c) => {
      matrix[c * size + c] = diagonal[v] ?? 0;
      for (let k = start[v] ?? 0; k < (start[v + 1] ?? 0); k++) {
        const r = place[to[k] ?? 0] ?? 0;
        if (r > c) matrix[c * size + r] = -(free[k] ?? 0);
      }
    });
    for (const rest of before) {
      const whole = rest.skip + rest.verts.length;
      const places = Int32Array.from(rest.verts, (v) => place[v] ?? 0);
      for (let c = 0; c < places.length; c++) for (let r = c, from = (rest.skip + c) * whole + rest.skip; r < places.length; r++) {
        const [p, q] = [places[c] ?? 0, places[r] ?? 0];
        const cell = p < q ? p * size + q : q * size + p;
        matrix[cell] = (matrix[cell] ?? 0) + (rest.matrix[from + r] ?? 0);
      }
    }
    for (const v of verts) place[v] = -1;
    for (const v of own) out[v] = 1;
    eliminate(matrix, size, own.length);
    blocks.push({ verts, own: own.length, columns: matrix.slice(0, own.length * size) });
    return size > own.length ? [{ verts: verts.slice(own.length), skip: own.length, matrix }] : [];
  };

  // The part a vertex was put in last, each with a number of its own
  const part = new Int32Array(n);
  let parts = 0;
  const dissect = (list: Int32Array): Rest[] => {
    let best: { cut: Int32Array[]; along: Int32Array; cost: number } | undefined;
    for (let axis = 0; axis < 3 && list.length > SMALL; axis++) {
      const cut = halves(list, co, axis);
      if (!cut) continue;
      const [one, other] = cut.map((half) => {
        parts++;
        for (const v of half) part[v] = parts;
        return parts;
      });
      const beside = (half: Int32Array, across = 0): Int32Array => half.filter((v) => {
        for (let k = start[v] ?? 0; k < (start[v + 1] ?? 0); k++) if (part[to[k] ?? 0] === across) return true;
        return false;
      });
      // The side with fewer of them: around a vertex with many neighbors that is one against half of those
      const along = [beside(cut[0], other), beside(cut[1], one)].reduce((a, b) => (b.length < a.length ? b : a));
      const cost = along.length / Math.min(cut[0].length, cut[1].length);
      if (!best || cost < best.cost) best = { cut, along, cost };
    }
    if (!best) return takeOut(list, []);
    const { cut, along } = best;
    for (const v of along) part[v] = 0;
    return takeOut(along, cut.flatMap((half) => dissect(half.filter((v) => part[v]))));
  };
  dissect(new Int32Array(n).map((_, v) => v));

  return (heat) => {
    const x = heat.slice();
    for (const { verts, own, columns } of blocks) for (let c = 0; c < own; c++) {
      const xc = x[verts[c] ?? 0] ?? 0;
      if (xc) for (let r = c + 1; r < verts.length; r++) x[verts[r] ?? 0] = (x[verts[r] ?? 0] ?? 0) - (columns[c * verts.length + r] ?? 0) * xc;
    }
    for (const { verts, own, columns } of blocks.toReversed()) for (let c = own - 1; c >= 0; c--) {
      const v = verts[c] ?? 0;
      // A part of the surface that nothing warms divides by about 0, and has no heat
      let xc = x[v] ? (x[v] ?? 0) / (columns[c * verts.length + c] ?? 1) : 0;
      for (let r = c + 1; r < verts.length; r++) xc -= (columns[c * verts.length + r] ?? 0) * (x[verts[r] ?? 0] ?? 0);
      x[v] = xc;
    }
    return x;
  };
}

/**
 * Takes the first vertices out of a dense symmetric matrix of that size, given by columns from the diagonal down: their
 * columns become shares of what is on their diagonal, and the others lose what goes by way of them. A column at a time,
 * and four of those before it at once, so that what is worked on stays at hand
 */
function eliminate(matrix: Float64Array, size: number, count: number): void {
  for (let c = 0; c < size; c++) {
    const col = c * size;
    const before = Math.min(c, count);
    /** What the column loses of an earlier one */
    const loss = (b: number): number => (matrix[b * size + c] ?? 0) * (matrix[b * size + b] ?? 0);
    let b = 0;
    for (; b + 4 <= before; b += 4) {
      const [k0, k1, k2, k3] = [b * size, (b + 1) * size, (b + 2) * size, (b + 3) * size];
      const [f0, f1, f2, f3] = [loss(b), loss(b + 1), loss(b + 2), loss(b + 3)];
      for (let r = c; r < size; r++) matrix[col + r] = (matrix[col + r] ?? 0) - f0 * (matrix[k0 + r] ?? 0) - f1 * (matrix[k1 + r] ?? 0) - f2 * (matrix[k2 + r] ?? 0) - f3 * (matrix[k3 + r] ?? 0);
    }
    for (; b < before; b++) {
      const [k, f] = [b * size, loss(b)];
      for (let r = c; r < size; r++) matrix[col + r] = (matrix[col + r] ?? 0) - f * (matrix[k + r] ?? 0);
    }
    const whole = matrix[col + c] ?? 0;
    if (c < count) for (let r = c + 1; r < size; r++) matrix[col + r] = whole ? (matrix[col + r] ?? 0) / whole : 0;
  }
}

/** Whether a vertex sees a point: no triangle in between turns its front to the vertex's side */
function visibility(co: Vec3[], tris: Tri[]): (v: number, to: Vec3) => boolean {
  const corners = tris.map((t): Vec3[] => t.map((v) => co[v] ?? [0, 0, 0]));
  const middle = new Float64Array(tris.length * 3);
  corners.forEach((c, t) => c.forEach((p) => p.forEach((x, k) => (middle[t * 3 + k] = at(middle, t * 3 + k) + x / 3))));
  interface Box {
    lo: Vec3;
    hi: Vec3;
    parts?: [Box, Box];
    tris: Int32Array;
  }
  const box = (tris: Int32Array): Box => {
    const wide = [0, 1, 2].map((k) => reach(tris, middle, k)).map(([lo, hi]) => hi - lo);
    const halved = tris.length > SMALL ? halves(tris, middle, wide.indexOf(Math.max(...wide))) : undefined;
    if (halved) {
      const parts: [Box, Box] = [box(halved[0]), box(halved[1])];
      const [a, b] = parts;
      const both = (of: (x: number, y: number) => number, p: Vec3, q: Vec3): Vec3 => [of(p[0], q[0]), of(p[1], q[1]), of(p[2], q[2])];
      return { lo: both(Math.min, a.lo, b.lo), hi: both(Math.max, a.hi, b.hi), parts, tris: tris.subarray(0, 0) };
    }
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) for (const p of corners[t] ?? []) for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k] ?? 0, p[k] ?? 0);
      hi[k] = Math.max(hi[k] ?? 0, p[k] ?? 0);
    }
    return { lo, hi, tris };
  };
  const all = box(new Int32Array(tris.length).map((_, t) => t));

  return (v, to) => {
    const from = co[v] ?? [0, 0, 0];
    const way = sub(to, from);
    const crossed = (t: number): boolean => {
      if (tris[t]?.includes(v)) return false;
      const [a = from, b = from, c = from] = corners[t] ?? [];
      const [e1, e2, s] = [sub(b, a), sub(c, a), sub(from, a)];
      const h = cross(way, e2);
      const det = dot(e1, h);
      // Its front faces the vertex when the way goes against its normal; one seen from its edge hides nothing
      if (det <= 1e-5 * length(way) * length(e1) * length(e2)) return false;
      const u = dot(s, h) / det;
      const q = cross(s, e1);
      const w = dot(way, q) / det;
      const far = dot(e2, q) / det;
      return u >= -1e-7 && w >= -1e-7 && u + w <= 1 + 1e-7 && far > 1e-5 && far < 1 - 1e-4;
    };
    const meets = ({ lo, hi }: Box): boolean => {
      let [first, last] = [0, 1];
      for (let k = 0; k < 3; k++) {
        const [o, d] = [from[k] ?? 0, way[k] ?? 0];
        if (Math.abs(d) < 1e-20) {
          if (o < (lo[k] ?? 0) - 1e-6 || o > (hi[k] ?? 0) + 1e-6) return false;
          continue;
        }
        const [p, q] = [((lo[k] ?? 0) - 1e-6 - o) / d, ((hi[k] ?? 0) + 1e-6 - o) / d];
        first = Math.max(first, Math.min(p, q));
        last = Math.min(last, Math.max(p, q));
      }
      return first <= last;
    };
    const blocked = (b: Box): boolean => meets(b) && (b.tris.some(crossed) || !!b.parts?.some(blocked));
    return !blocked(all);
  };
}
