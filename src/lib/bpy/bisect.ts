// bmesh.ops.bisect_plane: the given geometry cut along a plane, new vertices where edges cross it and each face split
// wherever the plane runs through it; clear_inner / clear_outer remove what lies behind / in front of the plane
import { BMEdge, BMFace, BMVert, deleteGeom, type BMElem, type BMesh } from './bmesh';
import { add, cross, dot, normalize, scale, sub, type Vec3 } from './math';

export interface Bisect {
  /** The vertices and edges on the plane */
  cut: BMElem[];
  geom: BMElem[];
}

export function bisectPlane(bm: BMesh, geom: BMElem[], co: Vec3, no: Vec3, dist: number, clearInner: boolean, clearOuter: boolean, snap: boolean): Bisect {
  const side = (v: BMVert): number => {
    const d = dot(sub(v.co, co), no);
    return Math.abs(d) <= dist ? 0 : d;
  };
  const faces = geom.filter((e): e is BMFace => e instanceof BMFace);
  const edges = new Set(geom.filter((e): e is BMEdge => e instanceof BMEdge));
  for (const f of faces) for (const e of bm.faceEdges(f)) edges.add(e);
  const mids = new Map<BMEdge, BMVert>();
  const onPlane = new Set<BMVert>();
  // Those that lie on the plane, and those made on it
  const cutEdges: BMEdge[] = [];
  for (const e of edges) {
    const a = side(e.v1);
    const b = side(e.v2);
    if (a === 0) onPlane.add(e.v1);
    if (b === 0) onPlane.add(e.v2);
    if (a === 0 && b === 0) cutEdges.push(e);
    if (a * b >= 0) continue;
    const t = a / (a - b);
    const m = bm.newVert([e.v1.co[0] + (e.v2.co[0] - e.v1.co[0]) * t, e.v1.co[1] + (e.v2.co[1] - e.v1.co[1]) * t, e.v1.co[2] + (e.v2.co[2] - e.v1.co[2]) * t]);
    onPlane.add(m);
    mids.set(e, m);
  }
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
    const splits = chords(loop.map((c) => c.v), normalize(cross(bm.calcNormal(f), no)), (v) => (onPlane.has(v) ? 0 : side(v)));
    if (loop.length === n && !splits.length) continue;
    let parts = [loop];
    for (const ends of splits) parts = parts.flatMap((p) => {
      const [i, j] = p.flatMap((c, k) => (ends.includes(c.v) ? [k] : []));
      return i === undefined || j === undefined ? [p] : [p.slice(i, j + 1), [...p.slice(j), ...p.slice(0, i + 1)]];
    });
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
    for (const [a, b] of splits) {
      const e = bm.edgeBetween(a, b);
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
  if (snap) for (const v of onPlane) v.co = add(v.co, scale(no, dot(sub(co, v.co), no)));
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

/** Where a plane runs through the inside of a face, from corner to corner on it: `along` is the plane's way in the face */
function chords(face: BMVert[], along: Vec3, side: (v: BMVert) => number): [BMVert, BMVert][] {
  const corners = face.map((v) => ({ v, x: dot(v.co, along), y: side(v) }));
  const on = corners.filter((c) => c.y === 0).sort((a, b) => a.x - b.x);
  return on.slice(1).flatMap((b, k): [BMVert, BMVert][] => {
    const a = on[k] ?? b;
    const x = (a.x + b.x) / 2;
    // The face's sides over and under the middle between the two; the one that joins them lies on the plane
    const across = corners.flatMap((p, i) => {
      const q = corners[(i + 1) % corners.length] ?? p;
      return p.x > x === q.x > x ? [] : [p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x)];
    });
    return across.includes(0) || across.filter((y) => y > 0).length % 2 === 0 ? [] : [[a.v, b.v]];
  });
}
