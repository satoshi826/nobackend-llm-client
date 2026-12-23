// Automatic weights: how much each vertex belongs to each bone, as if the bones warmed the surface (Baran and Popović,
// "Automatic Rigging and Animation of 3D Characters", 2007). A vertex takes the heat of the nearest bone it sees, and
// heat spreads over the surface
import { add, at, cross, dot, f32, length, normalize, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { triangulate } from './polyfill';

type Tri = [number, number, number];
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

  // How heat spreads along each edge, the part of the surface that is each vertex's, and which way each faces
  const near = new Map<number, { sum: number; tris: number }>();
  const area = new Float64Array(n);
  const facing: Vec3[] = co.map(() => [0, 0, 0]);
  const spread = (a: number, b: number, w: number) => {
    const key = a < b ? a * n + b : b * n + a;
    const was = near.get(key) ?? { sum: 0, tris: 0 };
    near.set(key, { sum: was.sum + w, tris: was.tris + 1 });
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

  // The bones each vertex takes heat from: the nearest, those behind the surface counting as farther, if it is seen
  const sees = visibility(co, tris);
  const heat = bones.map(() => new Float64Array(n));
  const taken = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    const normal = normalize(facing[v] ?? [0, 0, 0]);
    const away = bones.map(([a, b]) => {
      const to = nearest(p(v), a, b);
      const d = length(sub(p(v), to));
      const cos = d > 0 ? dot(sub(p(v), to), normal) / d : 1;
      return { to, far: Math.max(d / (cos + 1.001), 1e-5) };
    });
    const least = Math.min(...away.map((x) => x.far));
    away.forEach(({ to, far }, b) => {
      const by = heat[b];
      if (!by || far > least * (1 + 1e-4) || !sees(v, to)) return;
      by[v] = at(area, v) / (far * far);
      taken[v] = at(taken, v) + at(by, v);
    });
  }

  const solve = solver(n, near, taken);
  return heat.map((h) => Array.from(solve(h), (w) => (w < 0.025 ? -1 : f32(Math.min(1, w < 0.05 ? (w - 0.025) * 2 : w)))));
}

/** The point of a segment nearest to another */
function nearest(p: Vec3, a: Vec3, b: Vec3): Vec3 {
  const d = sub(b, a);
  const l = dot(d, d);
  return l ? add(a, scale(d, Math.max(0, Math.min(1, dot(sub(p, a), d) / l)))) : a;
}

/** Solves (spread + taken) x = heat, by conjugate gradients */
function solver(n: number, near: Map<number, { sum: number; tris: number }>, taken: Float64Array): (heat: Float64Array) => Float64Array {
  const [a, b, w] = [new Int32Array(near.size), new Int32Array(near.size), new Float64Array(near.size)];
  const diagonal = taken.slice();
  let e = 0;
  for (const [key, { sum, tris }] of near) {
    // The mean of its triangles, so that heat runs along an open border as it does inside
    const weight = sum / tris;
    const [i, j] = [Math.floor(key / n), key % n];
    a[e] = i;
    b[e] = j;
    w[e++] = weight;
    diagonal[i] = at(diagonal, i) + weight;
    diagonal[j] = at(diagonal, j) + weight;
  }
  const ease = diagonal.map((d) => (d > 0 ? 1 / d : 0));
  // `?? 0` and not at(), which reads every kind of array and so is slow here
  return (heat) => {
    const x = new Float64Array(n);
    const left = heat.slice();
    const way = left.map((v, i) => v * (ease[i] ?? 0));
    const moved = new Float64Array(n);
    let rest = 0;
    for (let i = 0; i < n; i++) rest += (left[i] ?? 0) * (way[i] ?? 0);
    for (let round = 0, end = rest * 1e-16; round < 10 * n && rest > end; round++) {
      for (let i = 0; i < n; i++) moved[i] = (way[i] ?? 0) * (diagonal[i] ?? 0);
      for (let k = 0; k < w.length; k++) {
        const i = a[k] ?? 0;
        const j = b[k] ?? 0;
        const weight = w[k] ?? 0;
        moved[i] = (moved[i] ?? 0) - weight * (way[j] ?? 0);
        moved[j] = (moved[j] ?? 0) - weight * (way[i] ?? 0);
      }
      let along = 0;
      for (let i = 0; i < n; i++) along += (way[i] ?? 0) * (moved[i] ?? 0);
      const step = rest / along;
      let next = 0;
      for (let i = 0; i < n; i++) {
        x[i] = (x[i] ?? 0) + step * (way[i] ?? 0);
        const l = (left[i] = (left[i] ?? 0) - step * (moved[i] ?? 0));
        next += l * l * (ease[i] ?? 0);
      }
      const turn = next / rest;
      for (let i = 0; i < n; i++) way[i] = (left[i] ?? 0) * (ease[i] ?? 0) + turn * (way[i] ?? 0);
      rest = next;
    }
    return x;
  };
}

/** Whether a vertex sees a point: no triangle in between turns its front to the vertex's side */
function visibility(co: Vec3[], tris: Tri[]): (v: number, to: Vec3) => boolean {
  const corners = tris.map((t): Vec3[] => t.map((v) => co[v] ?? [0, 0, 0]));
  const middle = corners.map((c) => [0, 1, 2].map((k) => c.reduce((sum, p) => sum + at(p, k), 0) / 3));
  interface Box {
    lo: number[];
    hi: number[];
    parts?: [Box, Box];
    tris: number[];
  }
  const box = (list: number[]): Box => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const t of list) for (const p of corners[t] ?? []) for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(at(lo, k), at(p, k));
      hi[k] = Math.max(at(hi, k), at(p, k));
    }
    if (list.length <= 8) return { lo, hi, tris: list };
    const size = hi.map((x, k) => x - at(lo, k));
    const axis = size.indexOf(Math.max(...size));
    const sorted = list.toSorted((s, t) => at(middle[s] ?? [], axis) - at(middle[t] ?? [], axis));
    const half = sorted.length >> 1;
    return { lo, hi, parts: [box(sorted.slice(0, half)), box(sorted.slice(half))], tris: [] };
  };
  const all = box(tris.map((_, i) => i));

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
        const [o, d] = [at(from, k), at(way, k)];
        if (Math.abs(d) < 1e-20) {
          if (o < at(lo, k) - 1e-6 || o > at(hi, k) + 1e-6) return false;
          continue;
        }
        const [p, q] = [(at(lo, k) - 1e-6 - o) / d, (at(hi, k) + 1e-6 - o) / d];
        first = Math.max(first, Math.min(p, q));
        last = Math.min(last, Math.max(p, q));
      }
      return first <= last;
    };
    const blocked = (b: Box): boolean => meets(b) && (b.tris.some(crossed) || !!b.parts?.some(blocked));
    return !blocked(all);
  };
}
