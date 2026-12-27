// bmesh.ops.dissolve_verts, dissolve_edges, dissolve_faces and split_edges: faces joined across what they share, and
// taken apart along it
import { type BMEdge, type BMesh, type BMFace, type BMVert } from './bmesh';
import { joinFaces } from './edit';
import { BpyError } from './scene';

/** One face for the two at an edge; the one made last comes first */
function joinAcross(bm: BMesh, e: BMEdge, last: BMFace | undefined): BMFace | undefined {
  const faces = bm.loopsOfEdge(e).map((l) => l.face);
  if (faces.length !== 2) return undefined;
  return joinFaces(bm, last && faces.includes(last) ? [last, ...faces.filter((f) => f !== last)] : faces);
}

/** The one face there is with a new face's corners: where there was one, that stays and the new one goes */
export function sole(bm: BMesh, f: BMFace): BMFace {
  const other = f.verts[0]?.faces.find((g) => g !== f && g.verts.length === f.verts.length && f.verts.every((v) => v.faces.includes(g)));
  if (other) bm.killFace(f);
  return other ?? f;
}

/** Takes a vertex out of its faces and its two edges, of which the later stays, also in place of another between their ends */
export function takeOut(bm: BMesh, v: BMVert): void {
  const [gone, stays] = v.edges;
  if (!gone || !stays) return;
  const [a, b] = [gone.other(v), stays.other(v)];
  const faces = bm.facesOfVert(v);
  for (const f of faces) {
    const i = f.verts.indexOf(v);
    if (f.verts.length < 4) {
      bm.killFace(f);
      continue;
    }
    // Without its first corner a face starts from the end of the edge that goes
    const toLast = i === 0 && f.verts[1] !== a;
    const cut = <T>(list: T[], width: number): T[] => {
      list.splice(i * width, width);
      return toLast ? [...list.splice(-width), ...list] : list;
    };
    f.verts = cut(f.verts, 1);
    for (const [l, uv] of f.uv) f.uv.set(l, cut(uv, 2));
    f.loopStart = -1;
    f.custom = undefined;
  }
  const between = bm.edgeBetween(a, b);
  for (const e of between ? [between, gone] : [gone]) bm.killLooseEdge(e);
  bm.setEdgeVerts(stays, stays.v1 === v ? a : stays.v1, stays.v2 === v ? a : stays.v2);
  v.faces.length = 0;
  bm.killVert(v);
  for (const f of faces)
    if (f.alive) {
      f.normal = bm.calcNormal(f);
      sole(bm, f);
    }
}

/** The same, where the edge that stays is a seam or smooth if either was */
function straighten(bm: BMesh, v: BMVert): void {
  const [gone, stays] = v.edges;
  if (gone && stays) [stays.seam, stays.smooth] = [stays.seam || gone.seam, stays.smooth || gone.smooth];
  takeOut(bm, v);
}

/** The vertices left on two edges of the more they had */
const straightened = (bm: BMesh, before: Map<BMVert, number>): void => {
  for (const [v, n] of before) if (v.alive && v.edges.length === 2 && n > 2) straighten(bm, v);
};
const edgeCounts = (verts: Iterable<BMVert>): Map<BMVert, number> => new Map([...new Set(verts)].sort((a, b) => a.slot - b.slot).map((v) => [v, v.edges.length]));

/** bmesh.ops.dissolve_edges: the faces on both sides of each become one; withVerts takes out the vertices left on a line */
export function dissolveEdges(bm: BMesh, edges: BMEdge[], withVerts: boolean): void {
  const before = edgeCounts(edges.flatMap((e) => [e.v1, e.v2]));
  const cut = new Set(edges);
  // More than one edge gone from around it, and the two left are the sides of one face there: a corner of that face, which stays
  for (const v of before.keys()) {
    const [a, b, ...more] = v.edges.filter((e) => !cut.has(e));
    if (a && b && !more.length && v.edges.length > 3 && bm.facesOfEdge(a).some((f) => bm.facesOfEdge(b).includes(f))) before.delete(v);
  }
  let last: BMFace | undefined;
  for (const e of [...edges].sort((a, b) => a.slot - b.slot)) if (e.alive) last = joinAcross(bm, e, last) ?? last;
  if (withVerts) straightened(bm, before);
}

/** bmesh.ops.dissolve_faces: one face for all that hang together, given back; withVerts takes out the vertices left on a line */
export function dissolveFaces(bm: BMesh, faces: BMFace[], withVerts: boolean): BMFace[] {
  const before = edgeCounts(faces.flatMap((f) => f.verts));
  const left = new Set([...faces].sort((a, b) => a.slot - b.slot));
  const regions = [...left].flatMap((start) => {
    if (!left.delete(start)) return [];
    const region = [start];
    for (const f of region) for (const e of bm.faceEdges(f)) for (const g of bm.facesOfEdge(e)) if (left.delete(g)) region.push(g);
    return region.length > 1 ? [region] : [];
  });
  const joined = regions.map((region) => {
    const f = joinFaces(bm, region);
    if (!f) throw new BpyError('RuntimeError', 'Could not create merged face');
    return f;
  });
  if (withVerts) straightened(bm, before);
  return joined;
}

/** bmesh.ops.dissolve_verts: the faces around each become one, or its two edges, without it */
export function dissolveVerts(bm: BMesh, verts: BMVert[]): void {
  for (const [v, edges] of edgeCounts(verts)) {
    if (!v.alive) continue;
    let last: BMFace | undefined;
    if (edges !== 2) for (const e of v.edges.slice()) if (e.alive) last = joinAcross(bm, e, last) ?? last;
    if (!v.alive) continue;
    if (v.edges.length === 2) straighten(bm, v);
    else if (!v.faces.length) bm.killVert(v);
    else throw new BpyError('RuntimeError', 'Could not create merged face');
  }
}

/**
 * bmesh.ops.split_edges: the faces on the two sides of each get edges and vertices of their own where nothing else
 * holds them together. Gives the edges and their copies
 */
export function splitEdges(bm: BMesh, edges: BMEdge[]): BMEdge[] {
  // An edge stays with its first face
  const cut = new Map([...edges].sort((a, b) => a.slot - b.slot).flatMap((e) => (bm.facesOfEdge(e).length > 1 ? [[e, bm.facesOfEdge(e)] as const] : [])));
  const own = new Map<BMFace, Map<BMVert, BMVert>>();
  const of = (f: BMFace | undefined, v: BMVert) => (f && own.get(f)?.get(v)) ?? v;
  for (const v of new Set([...cut.keys()].flatMap((e) => [e.v1, e.v2]))) {
    const left = new Set(v.edges.flatMap((e) => bm.facesOfEdge(e).slice(0, cut.has(e) ? 1 : undefined)));
    for (const f of v.faces) left.add(f);
    const parts = [...left].flatMap((start) => {
      if (!left.delete(start)) return [];
      const part = [start];
      for (const f of part) for (const e of v.edges) if (!cut.has(e) && bm.facesOfEdge(e).includes(f)) for (const g of bm.facesOfEdge(e)) if (left.delete(g)) part.push(g);
      return [part];
    });
    // The last part keeps the vertex
    for (const part of parts.slice(0, -1)) {
      const copy = bm.newVert(v.co);
      bm.copyTo(copy, v);
      copy.select = v.select;
      for (const f of part) own.set(f, (own.get(f) ?? new Map<BMVert, BMVert>()).set(v, copy));
    }
  }
  const at = [...new Set([...cut.keys()].flatMap((e) => [...e.v1.edges, ...e.v2.edges]))].map((e): [BMEdge, BMVert, BMVert] => {
    const [f] = bm.facesOfEdge(e);
    return [e, of(f, e.v1), of(f, e.v2)];
  });
  // They are copied vertex by vertex
  const order = new Set([...cut.keys()].flatMap((e) => [...e.v1.edges, ...e.v2.edges]));
  const copies = [...order].flatMap((e) => {
    const faces = cut.get(e) ?? [];
    return faces.slice(1).flatMap((f) => {
      const [a, b] = [of(f, e.v1), of(f, e.v2)];
      return faces.some((g) => g !== f && of(g, e.v1) === a && of(g, e.v2) === b) ? [] : [{ e, a, b }];
    });
  });
  for (const [e, a, b] of at) bm.setEdgeVerts(e, a, b);
  const made = copies.map(({ e, a, b }) => {
    const copy = bm.newEdge(a, b, false);
    bm.copyTo(copy, e);
    copy.select = e.select;
    return copy;
  });
  for (const [f, to] of own) bm.setFaceVerts(f, f.verts.map((v) => to.get(v) ?? v));
  return [...cut.keys(), ...made];
}
