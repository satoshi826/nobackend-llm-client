// bmesh.ops.subdivide_edges: the edges are cut into equal parts, then each face whose edges make a known pattern is
// split between the cuts. Every split leaves the face the part that runs from the first vertex to the second and makes
// a new face of the rest, so the elements come in Blender's order
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { add, at, scale } from './math';

export interface Subdivided {
  /** Elements made, or left smaller, by the cuts: on the edges given, inside the faces, and all of them */
  split: (BMVert | BMEdge)[];
  inner: (BMVert | BMEdge | BMFace)[];
  geom: (BMVert | BMEdge | BMFace)[];
}

export function subdivideEdges(bm: BMesh, edges: BMEdge[], cuts: number, gridFill: boolean): Subdivided {
  if (cuts < 1) return { split: [], inner: [], geom: [] };
  const given = new Set(edges);
  const wasVert = new Set(bm.verts.all);
  const wasFace = new Set(bm.faces.all);
  // Each face's cut edges, by the corner they start at, before the corners between them exist
  const plans = bm.faces.all.map((f) => ({ f, corners: [...f.verts], cut: f.verts.map((v, i) => bm.edgeBetween(v, f.verts[(i + 1) % f.verts.length] ?? v)).map((e) => e && given.has(e)) }));
  const onEdge = new Map<BMEdge, { from: BMVert; mid: BMVert[] }>();
  const split: Subdivided['split'] = [];
  for (const e of bm.edges.all) {
    if (!given.has(e)) continue;
    const from = e.v1;
    const { verts, parts } = cutEdge(bm, e, cuts);
    onEdge.set(e, { from, mid: verts });
    split.push(...verts, ...parts);
  }
  const midOf = (a: BMVert, b: BMVert): BMVert[] => {
    // The cut edge kept its end, so it is found by the first vertex made on it
    for (const [, { from, mid }] of onEdge) if (from === a || from === b) {
      const ends = endsOf.get(mid);
      if (ends && ends.has(a) && ends.has(b)) return from === a ? mid : [...mid].reverse();
    }
    return [];
  };
  const endsOf = new Map<BMVert[], Set<BMVert>>();
  for (const [e, { from, mid }] of onEdge) endsOf.set(mid, new Set([from, e.v2]));
  // Of what the patterns make, Blender gives back the edges of two cut edges and what a grid fill makes
  const made = new Set<BMEdge | BMFace>();
  // From the last face to the first, as Blender takes them
  for (const { corners, cut } of plans.reverse()) {
    const n = corners.length;
    const count = cut.filter(Boolean).length;
    const ring = corners.map((v, i) => (cut[i] ? midOf(v, corners[(i + 1) % n] ?? v) : []));
    if (count === 2) {
      const [a = [], b = []] = ring.filter((m) => m.length);
      a.forEach((v, i) => {
        const e = joinTo(bm, v, b[cuts - 1 - i]);
        if (e) made.add(e);
      });
    } else if (count === 3 && n === 4) {
      const open = cut.indexOf(false);
      const [a = [], b = [], c = []] = [1, 2, 3].map((k) => ring[(open + k) % 4]);
      const half = Math.ceil(cuts / 2);
      for (let i = 0; i < half; i++) joinTo(bm, a[cuts - 1 - i], b[i]);
      for (let i = half - 1; i >= 0; i--) joinTo(bm, c[i], b[cuts - 1 - i]);
      for (let i = 0; i <= Math.floor(cuts / 2) && i < cuts; i++) joinTo(bm, a[i], c[cuts - 1 - i]);
    } else if (gridFill && count === n && n < 5) {
      const before = new Set<BMEdge | BMFace>([...bm.edges.all, ...bm.faces.all]);
      if (n === 4) fillQuad(bm, ring, cuts);
      else fillTriangle(bm, corners, ring, cuts);
      for (const x of [...bm.edges.all, ...bm.faces.all]) if (!before.has(x)) made.add(x);
    }
  }
  bm.normalUpdate();
  const verts = bm.verts.all.filter((v) => !wasVert.has(v));
  const newVerts = new Set(verts);
  const splitSet = new Set(split);
  return {
    split: [...bm.verts.all, ...bm.edges.all].filter((x) => splitSet.has(x)),
    inner: [...verts, ...bm.edges.all.filter((e) => made.has(e)), ...bm.faces.all.filter((f) => made.has(f))],
    geom: [...verts, ...bm.edges.all.filter((e) => splitSet.has(e) || made.has(e)), ...bm.faces.all.filter((f) => made.has(f) || (wasFace.has(f) && f.verts.some((v) => newVerts.has(v))))]
  };
}

/** The grid of a quad with all its edges cut: lines from the first edge to the third, then what joins them */
function fillQuad(bm: BMesh, [bottom = [], right = [], top = [], left = []]: BMVert[][], cuts: number): void {
  const lines = bottom.map((v, i) => cutBetween(bm, v, top[cuts - 1 - i], cuts));
  let before = [...left].reverse();
  for (const line of [...lines, right]) {
    line.forEach((v, j) => joinTo(bm, v, before[j]));
    before = line;
  }
}

/** The grid of a triangle with all its edges cut: rows from the third corner down to the first edge, then what joins them */
function fillTriangle(bm: BMesh, [a, b]: BMVert[], [base = [], right = [], left = []]: BMVert[][], cuts: number): void {
  const rows = left.map((v, i) => {
    const end = right[cuts - 1 - i];
    return end ? [v, ...cutBetween(bm, v, end, i), end] : [];
  });
  if (a && b) rows.push([a, ...base, b]);
  rows.forEach((row, r) => {
    const next = rows[r + 1];
    for (let k = 0; next && k <= r; k++) {
      joinTo(bm, row[k], next[k + 1]);
      joinTo(bm, row[k + 1], next[k + 1]);
    }
  });
}

/** Cuts an edge into equal parts, and with it the corners of the faces on it; the edge keeps its last part */
function cutEdge(bm: BMesh, e: BMEdge, cuts: number): { verts: BMVert[]; parts: BMEdge[] } {
  const { v1: a, v2: b } = e;
  const faces = bm.facesOfEdge(e);
  const verts = Array.from({ length: cuts }, (_, i) => bm.newVert(add(scale(a.co, 1 - (i + 1) / (cuts + 1)), scale(b.co, (i + 1) / (cuts + 1)))));
  for (const v of verts) v.select = e.select;
  const last = verts[cuts - 1];
  if (!last) return { verts, parts: [e] };
  bm.setEdgeVerts(e, last, b);
  const parts = verts.map((v, i) => {
    const part = bm.newEdge(verts[i - 1] ?? a, v);
    part.smooth = e.smooth;
    part.seam = e.seam;
    part.select = e.select;
    return part;
  });
  for (const f of faces) {
    const n = f.verts.length;
    const i = f.verts.findIndex((v, k) => {
      const w = f.verts[(k + 1) % n];
      return (v === a && w === b) || (v === b && w === a);
    });
    const between = f.verts[i] === a ? verts : [...verts].reverse();
    bm.setFaceVerts(f, [...f.verts.slice(0, i + 1), ...between, ...f.verts.slice(i + 1)]);
    for (const [name, uv] of f.uv) {
      const mix = between.flatMap((_, k) => [0, 1].map((c) => at(uv, i * 2 + c) + ((at(uv, ((i + 1) % n) * 2 + c) - at(uv, i * 2 + c)) * (k + 1)) / (cuts + 1)));
      f.uv.set(name, [...uv.slice(0, (i + 1) * 2), ...mix, ...uv.slice((i + 1) * 2)]);
    }
  }
  return { verts, parts: [e, ...parts] };
}

/** Joins two vertices of a face with an edge: the face keeps what runs from the first to the second */
function joinTo(bm: BMesh, a: BMVert | undefined, b: BMVert | undefined): BMEdge | undefined {
  const f = a && b && a.faces.find((x) => x.verts.includes(b));
  if (!f) return undefined;
  const { verts, uv } = f;
  // Blender's choice of the first corner. Either part has the face's corners up to its last, which is new: it starts at
  // the face's first corner, else at the one before that, at the one after, or at the new one
  const run = (from: BMVert, to: BMVert): number[] => {
    const i = verts.indexOf(from);
    const ks = Array.from({ length: ((verts.indexOf(to) - i + verts.length) % verts.length) + 1 }, (_, k) => (i + k) % verts.length);
    const own = ks.slice(0, -1);
    const at0 = ks.indexOf([0, verts.length - 1, 1].find((k) => own.includes(k)) ?? verts.indexOf(to));
    return [...ks.slice(at0), ...ks.slice(0, at0)];
  };
  const corners = (g: BMFace, ks: number[]) => {
    for (const [name, all] of uvs) g.uv.set(name, ks.flatMap((k) => [at(all, k * 2), at(all, k * 2 + 1)]));
  };
  const uvs = [...uv];
  const keep = run(a, b);
  const rest = run(b, a);
  if (keep.length < 3 || rest.length < 3) return undefined;
  const e = bm.newEdge(a, b, false);
  const g = bm.newFace(rest.flatMap((k) => verts[k] ?? []), false, true);
  g.smooth = f.smooth;
  g.materialIndex = f.materialIndex;
  g.select = f.select;
  corners(g, rest);
  bm.setFaceVerts(f, keep.flatMap((k) => verts[k] ?? []));
  corners(f, keep);
  return e;
}

/** Joins two vertices and cuts the edge between them: the vertices made, from the first to the second */
function cutBetween(bm: BMesh, a: BMVert, b: BMVert | undefined, cuts: number): BMVert[] {
  const e = joinTo(bm, a, b);
  return e && cuts > 0 ? cutEdge(bm, e, cuts).verts : [];
}
