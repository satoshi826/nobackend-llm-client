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

/** Takes a vertex out of the line or the faces that pass through it on two edges, of which the later stays */
function straighten(bm: BMesh, v: BMVert): void {
  const [gone, stays] = v.edges;
  if (!gone || !stays) return;
  const [a, b] = [gone.other(v), stays.other(v)];
  const between = bm.edgeBetween(a, b);
  for (const f of bm.facesOfVert(v)) {
    const i = f.verts.indexOf(v);
    if (f.verts.length < 4) {
      bm.killFace(f);
      continue;
    }
    // Without its first corner a face starts from the last
    const turn = i ? 0 : 1;
    const verts = f.verts.filter((x) => x !== v);
    bm.setFaceVerts(f, [...verts.splice(verts.length - turn), ...verts]);
    for (const uv of f.uv.values()) {
      uv.splice(i * 2, 2);
      uv.unshift(...uv.splice(uv.length - turn * 2));
    }
  }
  bm.killLooseEdge(gone);
  if (between) bm.killLooseEdge(stays);
  else bm.setEdgeVerts(stays, stays.v1 === v ? a : stays.v1, stays.v2 === v ? a : stays.v2);
  bm.killVert(v);
}

/** The vertices left on two edges of the more they had */
const straightened = (bm: BMesh, before: Map<BMVert, number>): void => {
  for (const [v, n] of before) if (v.alive && v.edges.length === 2 && n > 2) straighten(bm, v);
};
const edgeCounts = (verts: Iterable<BMVert>): Map<BMVert, number> => new Map([...new Set(verts)].sort((a, b) => a.slot - b.slot).map((v) => [v, v.edges.length]));

/** bmesh.ops.dissolve_edges: the faces on both sides of each become one; withVerts takes out the vertices left on a line */
export function dissolveEdges(bm: BMesh, edges: BMEdge[], withVerts: boolean): void {
  const before = edgeCounts(edges.flatMap((e) => [e.v1, e.v2]));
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
  for (const v of [...verts].sort((a, b) => a.slot - b.slot)) {
    let last: BMFace | undefined;
    for (const e of v.edges.slice()) if (e.alive) last = joinAcross(bm, e, last) ?? last;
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
      for (const f of part) own.set(f, (own.get(f) ?? new Map<BMVert, BMVert>()).set(v, copy));
    }
  }
  const at = [...new Set([...cut.keys()].flatMap((e) => [...e.v1.edges, ...e.v2.edges]))].map((e): [BMEdge, BMVert, BMVert] => {
    const [f] = bm.facesOfEdge(e);
    return [e, of(f, e.v1), of(f, e.v2)];
  });
  const copies = [...cut].flatMap(([e, faces]) =>
    faces.slice(1).flatMap((f) => {
      const [a, b] = [of(f, e.v1), of(f, e.v2)];
      return faces.some((g) => g !== f && of(g, e.v1) === a && of(g, e.v2) === b) ? [] : [{ e, a, b }];
    })
  );
  for (const [e, a, b] of at) bm.setEdgeVerts(e, a, b);
  const made = copies.map(({ e, a, b }) => {
    const copy = bm.newEdge(a, b, false);
    bm.copyTo(copy, e);
    return copy;
  });
  for (const [f, to] of own) bm.setFaceVerts(f, f.verts.map((v) => to.get(v) ?? v));
  return [...cut.keys(), ...made];
}
