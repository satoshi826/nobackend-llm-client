// bmesh.ops.convex_hull: the triangles of the hull are Blender's where no four corners lie in one plane; a flat part
// is the same surface split into triangles of its own, and the order of the faces, by which new ones take the UVs of
// those beside them, is our own
import type { BMEdge, BMElem, BMesh, BMFace } from './bmesh';
import { copyUvs } from './edit';
import { cross, dot, length, sub, type Vec3 } from './math';
import { unsupported } from './scene';

type Tri = [number, number, number];

/** The hull's triangles facing out, without the corners that lie on an edge or in a flat part; undefined of points in one plane, which have none to face out of */
export function hullTriangles(p: Vec3[]): Tri[] | undefined {
  const size = Math.max(0, ...p.map((v) => length(sub(v, p[0] ?? v))));
  const eps = 1e-7 * size;
  const far = (d: (v: Vec3) => number): number => {
    let best = -1;
    let most = eps;
    p.forEach((v, i) => {
      if (d(v) <= most) return;
      most = d(v);
      best = i;
    });
    return best;
  };
  const o = p[0];
  const i1 = o ? far((v) => length(sub(v, o))) : -1;
  const x = p[i1];
  if (!o || !x) return [];
  const along = sub(x, o);
  const i2 = far((v) => length(cross(along, sub(v, o))) / length(along));
  const y = p[i2];
  if (!y) return [];
  const n = cross(along, sub(y, o));
  const i3 = far((v) => Math.abs(dot(n, sub(v, o))) / length(n));
  if (p.length === 3) return [[0, 1, 2]];
  if (i3 < 0) return undefined;

  const height = ([a, b, c]: Tri, v: Vec3): number => {
    const [A, B, C] = [p[a], p[b], p[c]];
    if (!A || !B || !C) return 0;
    const m = cross(sub(B, A), sub(C, A));
    return dot(m, sub(v, A)) / (length(m) || 1);
  };
  const first: Tri = [0, i1, i2];
  const top = p[i3];
  const base: Tri = top && height(first, top) > 0 ? [0, i2, i1] : first;
  const [a, b, c] = base;
  let tris: Tri[] = [base, [b, a, i3], [c, b, i3], [a, c, i3]];
  p.forEach((v, i) => {
    const seen = new Set(tris.filter((t) => height(t, v) > eps));
    if (!seen.size) return;
    const edges = new Set([...seen].flatMap((t) => t.map((q, k) => `${q},${t[(k + 1) % 3]}`)));
    const rim = [...seen].flatMap((t): Tri[] =>
      t.flatMap((q, k): Tri[] => {
        const r = t[(k + 1) % 3] ?? q;
        return edges.has(`${r},${q}`) ? [] : [[q, r, i]];
      })
    );
    tris = [...tris.filter((t) => !seen.has(t)), ...rim];
  });
  return withoutFlatCorners(p, tris, eps);
}

/** Joins the triangles in one plane and splits each such part again from the corners where three of them meet */
function withoutFlatCorners(p: Vec3[], tris: Tri[], eps: number): Tri[] {
  const beside = new Map(tris.flatMap((t, i) => t.map((q, k): [string, number] => [`${q},${t[(k + 1) % 3]}`, i])));
  const part = tris.map(() => -1);
  const parts: Tri[][] = [];
  tris.forEach((seed, i) => {
    if (part[i] !== -1) return;
    const [A, B, C] = seed.map((q) => p[q]);
    if (!A || !B || !C) return;
    const n = cross(sub(B, A), sub(C, A));
    const flat = (t: Tri) => t.every((q) => Math.abs(dot(n, sub(p[q] ?? A, A))) <= eps * length(n) * 2);
    const own: Tri[] = [];
    const todo = [i];
    for (let j = todo.pop(); j !== undefined; j = todo.pop()) {
      const t = tris[j];
      if (!t || part[j] !== -1 || !flat(t)) continue;
      part[j] = parts.length;
      own.push(t);
      t.forEach((q, k) => todo.push(beside.get(`${t[(k + 1) % 3]},${q}`) ?? -1));
    }
    parts.push(own);
  });
  const meets = new Map<number, Set<number>>();
  parts.forEach((own, i) => own.flat().forEach((q) => meets.set(q, (meets.get(q) ?? new Set()).add(i))));
  return parts.flatMap((own) => {
    const inner = new Set(own.flatMap((t) => t.map((q, k) => `${q},${t[(k + 1) % 3]}`)));
    const next = new Map(own.flatMap((t) => t.map((q, k): [number, number] => [q, t[(k + 1) % 3] ?? q]).filter(([q, r]) => !inner.has(`${r},${q}`))));
    const [start = 0] = next.keys();
    const loop: number[] = [];
    let at = start;
    do {
      loop.push(at);
      at = next.get(at) ?? start;
    } while (at !== start && loop.length <= next.size);
    return fan(loop.filter((q) => (meets.get(q)?.size ?? 0) > 2));
  });
}

const fan = (loop: number[]): Tri[] => loop.slice(2).map((q, k): Tri => [loop[0] ?? q, loop[k + 1] ?? q, q]);

export interface Hull {
  geom: BMElem[];
  /** The elements given that are not on the hull, and those of them that nothing else uses */
  interior: BMElem[];
  unused: BMElem[];
  /** The faces given that lie on the hull, which `existing` keeps in place of new triangles */
  kept: BMFace[];
}

export function convexHull(bm: BMesh, input: BMElem[], existing = false): Hull {
  const given = new Set(input);
  const verts = bm.verts.all.filter((v) => given.has(v));
  if (verts.length < 3) return { geom: [], interior: [], unused: [], kept: [] };
  const on = new Set<BMElem>();
  const kept = new Set<BMFace>();
  const made = new Set<BMFace>();
  const flat = (f: BMFace) => f.verts.every(({ co }) => Math.abs(dot(f.normal, sub(co, f.verts[0]?.co ?? co))) < 1e-5);
  const tris = hullTriangles(verts.map((v) => v.co));
  // Blender's turns to one side or the other by no rule to be seen from outside
  if (!tris) throw unsupported('bmesh.ops.convex_hull of vertices in one plane', 'Make the face with bm.faces.new.');
  for (const t of tris) {
    const corners = t.flatMap((i) => verts[i] ?? []);
    const there = existing ? corners[0]?.faces.find((g) => given.has(g) && flat(g) && corners.every((v) => g.verts.includes(v))) : undefined;
    if (there) kept.add(there);
    const f = there ?? bm.newFace(corners, false, true);
    if (!there) {
      copyUvs(bm, f);
      // It looks as the first face there was across its edges
      bm.copyTo(f, bm.faceEdges(f).flatMap((e) => bm.facesOfEdge(e)).find((g) => g !== f && !made.has(g)));
      made.add(f);
    }
    f.select = true;
    for (const x of [...f.verts, ...bm.faceEdges(f), f]) on.add(x);
  }
  const all: BMElem[] = [...bm.verts.all, ...bm.edges.all, ...bm.faces.all];
  const interior = all.filter((x) => given.has(x) && !on.has(x));
  const inside = new Set(interior);
  const users = (x: BMElem): (BMEdge | BMFace)[] => ('co' in x ? [...x.edges, ...x.faces] : 'v1' in x ? bm.facesOfEdge(x) : []);
  return { geom: all.filter((x) => on.has(x)), interior, unused: interior.filter((x) => users(x).every((u) => inside.has(u))), kept: [...kept] };
}
