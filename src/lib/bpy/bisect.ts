// bmesh.ops.bisect_plane: the given geometry cut along a plane, new vertices where edges cross it and each face split
// in two between its cut points; clear_inner / clear_outer remove what lies behind / in front of the plane
import { BMEdge, BMFace, BMVert, deleteGeom, type BMElem, type BMesh } from './bmesh';
import { dot, sub, type Vec3 } from './math';

export interface Bisect {
  /** The new vertices and edges on the plane */
  cut: BMElem[];
  geom: BMElem[];
}

export function bisectPlane(bm: BMesh, geom: BMElem[], co: Vec3, no: Vec3, dist: number, clearInner: boolean, clearOuter: boolean): Bisect {
  const side = (v: BMVert): number => {
    const d = dot(sub(v.co, co), no);
    return Math.abs(d) <= dist ? 0 : d;
  };
  const faces = geom.filter((e): e is BMFace => e instanceof BMFace);
  const edges = new Set(geom.filter((e): e is BMEdge => e instanceof BMEdge));
  for (const f of faces) for (const e of bm.faceEdges(f)) edges.add(e);
  const mids = new Map<BMEdge, BMVert>();
  const onPlane = new Set<BMVert>();
  for (const e of edges) {
    const a = side(e.v1);
    const b = side(e.v2);
    if (a === 0) onPlane.add(e.v1);
    if (b === 0) onPlane.add(e.v2);
    if (a * b >= 0) continue;
    const t = a / (a - b);
    const m = bm.newVert([e.v1.co[0] + (e.v2.co[0] - e.v1.co[0]) * t, e.v1.co[1] + (e.v2.co[1] - e.v1.co[1]) * t, e.v1.co[2] + (e.v2.co[2] - e.v1.co[2]) * t]);
    onPlane.add(m);
    mids.set(e, m);
  }
  const cutEdges: BMEdge[] = [];
  const made: BMFace[] = [];
  for (const f of faces) {
    if (!f.alive) continue;
    // The face's corners with the cut points put in, each with its UVs (interpolated on a cut edge)
    const n = f.verts.length;
    const loop: { v: BMVert; uv: Map<string, [number, number]> }[] = [];
    for (let i = 0; i < n; i++) {
      const a = f.verts[i];
      const b = f.verts[(i + 1) % n];
      if (!a || !b) continue;
      const uvAt = (k: number): Map<string, [number, number]> => new Map([...f.uv].map(([name, uv]) => [name, [uv[k * 2] ?? 0, uv[k * 2 + 1] ?? 0]]));
      loop.push({ v: a, uv: uvAt(i) });
      const e = bm.edgeBetween(a, b);
      const m = e && mids.get(e);
      if (!m) continue;
      const t = Math.hypot(...sub(m.co, a.co)) / Math.max(1e-12, Math.hypot(...sub(b.co, a.co)));
      const ua = uvAt(i);
      const ub = uvAt((i + 1) % n);
      loop.push({ v: m, uv: new Map([...ua].map(([name, p]) => { const q = ub.get(name) ?? p; return [name, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]]; })) });
    }
    const cuts = loop.map((c, i) => (onPlane.has(c.v) ? i : -1)).filter((i) => i >= 0);
    const [i, j] = cuts;
    const split = cuts.length === 2 && i !== undefined && j !== undefined && j - i > 1 && j - i < loop.length - 1;
    if (loop.length === n && !split) continue;
    const parts = split ? [loop.slice(i, j + 1), [...loop.slice(j), ...loop.slice(0, i + 1)]] : [loop];
    const { smooth, materialIndex, select } = f;
    bm.killFace(f);
    for (const p of parts) {
      const g = bm.newFace(p.map((c) => c.v), false);
      g.smooth = smooth;
      g.materialIndex = materialIndex;
      g.select = select;
      for (const name of g.uv.keys()) g.uv.set(name, p.flatMap((c) => c.uv.get(name) ?? [0, 0]));
      made.push(g);
    }
    if (split && i !== undefined && j !== undefined) {
      const a = loop[i]?.v;
      const b = loop[j]?.v;
      const e = a && b ? bm.edgeBetween(a, b) : undefined;
      if (e) cutEdges.push(e);
    }
  }
  // A cut edge, now in no face, becomes its two halves
  for (const [e, m] of mids) {
    const { v1, v2 } = e;
    if (bm.facesOfEdge(e).length === 0) bm.killEdge(e);
    bm.newEdge(v1, m, false);
    bm.newEdge(m, v2, false);
  }
  bm.normalUpdate();
  const out: BMElem[] = [...geom.filter((e) => e.alive), ...made, ...mids.values()];
  if (clearInner || clearOuter) {
    const gone = [...new Set(out.filter((e): e is BMVert => e instanceof BMVert).concat(faces.flatMap((f) => f.verts), made.flatMap((f) => f.verts)))].filter((v) => {
      const d = onPlane.has(v) ? 0 : side(v);
      return (clearInner && d < 0) || (clearOuter && d > 0);
    });
    deleteGeom(bm, gone, 'VERTS');
  }
  const cut: BMElem[] = [...mids.values(), ...onPlane, ...cutEdges];
  return { cut: [...new Set(cut)].filter((e) => e.alive), geom: [...new Set(out)].filter((e) => e.alive) };
}
