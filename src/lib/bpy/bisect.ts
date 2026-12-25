// bmesh.ops.bisect_plane: a mesh cut along a plane, and what is on one side or the other removed
import { BMEdge, BMFace, BMVert, type BMElem, type BMesh } from './bmesh';
import { edgeSplit, faceSplit } from './bmesh-utils';
import { add, cross, dot, f32, normalize, scale, sub, type Vec3 } from './math';

/**
 * The given edges get a vertex where they cross a plane, and the given faces at those are split
 * between them. Only given vertices are cleared. A vertex nearer to the plane than dist is on it; with no dist, one that
 * lies in it is behind it
 */
export function bisectPlane(bm: BMesh, input: BMElem[], co: Vec3, no: Vec3, dist: number, clearInner: boolean, clearOuter: boolean, snap: boolean): { cut: BMElem[]; geom: BMElem[] } {
  const near = f32(dist);
  const heights = new Map(input.flatMap((x) => (x instanceof BMVert ? [x] : x instanceof BMEdge ? [x.v1, x.v2] : x.verts)).map((v) => [v, f32(dot(sub(v.co, co), no))]));
  const height = (v: BMVert): number => heights.get(v) ?? 0;
  const cut = new Set<BMElem>();
  const side = (v: BMVert): number => (cut.has(v) ? 0 : height(v) <= -near ? -1 : height(v) >= near ? 1 : 0);
  const given = new Set(input);
  const geom = [...input];
  const faces = new Set<BMFace>();
  const meet = (v: BMVert): void => {
    if (cut.has(v) || side(v)) return;
    cut.add(v);
    if (snap) v.co = add(v.co, scale(no, -height(v)));
  };
  for (const x of input) if (x instanceof BMVert) meet(x);
  for (const e of bm.edges.all) {
    if (!given.has(e)) continue;
    meet(e.v1);
    meet(e.v2);
    const [a, b] = [side(e.v1), side(e.v2)];
    if (a * b > 0) continue;
    for (const { face } of bm.loopsOfEdge(e)) if (given.has(face)) faces.add(face);
    if (!a && !b) cut.add(e);
    if (!a || !b) continue;
    const { vert, edge } = edgeSplit(e, e.v1, height(e.v1) / (height(e.v1) - height(e.v2)));
    cut.add(vert);
    geom.push(vert, edge);
  }
  for (const f of [...faces].reverse()) {
    const parts = [f];
    for (const [a, b] of chords(f.verts, normalize(cross(bm.calcNormal(f), no)), (v) => (side(v) ? height(v) || -1e-30 : 0))) {
      const part = parts.find((p) => p.verts.includes(a) && p.verts.includes(b));
      if (!part) continue;
      const { face } = faceSplit(part, a, b, [], true, undefined);
      face.select = f.select;
      face.hide = f.hide;
      parts.push(face);
      geom.push(face);
      const e = bm.edgeBetween(a, b);
      if (!e || cut.has(e)) continue;
      cut.add(e);
      geom.push(e);
    }
  }
  const gone = geom.filter((v): v is BMVert => v instanceof BMVert && !cut.has(v) && ((clearInner && height(v) < -near) || (clearOuter && height(v) > near)));
  // From the last to the first, as Blender does, so that what is made next fills their places from the first on
  for (const v of [...new Set(gone)].sort((a, b) => b.slot - a.slot)) {
    for (const e of bm.edgesOfVert(v)) {
      for (const { face } of bm.loopsOfEdge(e)) bm.killFace(face);
      bm.killLooseEdge(e);
    }
    bm.killVert(v);
  }
  return { cut: inOrder(bm, cut), geom: inOrder(bm, geom) };
}

/** Those still in the mesh, as they stand in it */
export function inOrder(bm: BMesh, elems: Iterable<BMElem>): BMElem[] {
  const all = new Set(elems);
  return [...bm.verts.all, ...bm.edges.all, ...bm.faces.all].filter((x) => all.has(x));
}

/** Where a plane runs through the inside of a face, from corner to corner on it: `along` is the plane's way in the face */
function chords(face: BMVert[], along: Vec3, side: (v: BMVert) => number): [BMVert, BMVert][] {
  const corners = face.map((v) => ({ v, x: dot(v.co, along), y: side(v) }));
  const on = corners.filter((c) => c.y === 0);
  const [first, second] = on;
  // Of just two, either may stand on the other
  if (first && second && on.length === 2) return corners.some((c) => c.y > 0) && corners.some((c) => c.y < 0) ? [[first.v, second.v]] : [];
  on.sort((a, b) => a.x - b.x);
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
