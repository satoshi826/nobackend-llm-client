// bmesh.ops.duplicate, extrude_face_region, solidify, extrude_edge_only and spin, in Blender's order of making elements. Where Blender's own order
// hangs on memory addresses (the side faces of an extrusion come out in a different order from run to run), the
// order of the input is kept
import { BMEdge, BMFace, BMVert, deleteGeom, shellFactor, type BMElem, type BMesh } from './bmesh';
import { add, angle, at, f32, length, normalize, scale, type Vec3 } from './math';

export interface Dupe {
  verts: Map<BMVert, BMVert>;
  edges: Map<BMEdge, BMEdge>;
  faces: Map<BMFace, BMFace>;
  /** Edges with fewer than two of the duplicated faces, and their copies */
  boundary: [BMEdge, BMEdge][];
  /** Verts given alone, with no given edge or face using them, and their copies */
  isolated: [BMVert, BMVert][];
}

/** bmesh.ops.duplicate: given verts in mesh order, then edges, then faces (making what they lack corner by corner) */
export function duplicate(bm: BMesh, geom: BMElem[]): Dupe {
  const inV = new Set(geom.filter((g): g is BMVert => g instanceof BMVert));
  const inE = new Set(geom.filter((g): g is BMEdge => g instanceof BMEdge));
  const inF = new Set(geom.filter((g): g is BMFace => g instanceof BMFace));
  const d: Dupe = { verts: new Map(), edges: new Map(), faces: new Map(), boundary: [], isolated: [] };
  const vert = (v: BMVert) => {
    let n = d.verts.get(v);
    if (!n) {
      n = bm.newVert(v.co);
      d.verts.set(v, n);
    }
    return n;
  };
  const edge = (e: BMEdge) => {
    let n = d.edges.get(e);
    if (!n) {
      n = bm.newEdge(vert(e.v1), vert(e.v2));
      n.smooth = e.smooth;
      n.seam = e.seam;
      d.edges.set(e, n);
      if (bm.facesOfEdge(e).filter((f) => inF.has(f)).length < 2) d.boundary.push([e, n]);
    }
    return n;
  };
  for (const v of bm.verts.all) if (inV.has(v)) vert(v);
  for (const e of bm.edges.all) if (inE.has(e)) edge(e);
  for (const f of bm.faces.all) {
    if (!inF.has(f)) continue;
    for (const v of f.verts) vert(v);
    for (const e of bm.faceEdges(f)) edge(e);
    const n = bm.newFace(f.verts.map(vert), false, true);
    n.smooth = f.smooth;
    n.materialIndex = f.materialIndex;
    for (const [k, uv] of f.uv) n.uv.set(k, [...uv]);
    n.normal = [...f.normal];
    d.faces.set(f, n);
  }
  const used = new Set<BMVert>();
  for (const e of inE) used.add(e.v1).add(e.v2);
  for (const f of inF) for (const v of f.verts) used.add(v);
  for (const [v, n] of d.verts) if (inV.has(v) && !used.has(v)) d.isolated.push([v, n]);
  return d;
}

export interface Extruded {
  dupe: Dupe;
  /** geom.out: the copies, verts then edges then faces */
  geom: BMElem[];
}

/** bmesh.ops.extrude_face_region. keepSide: faces that stay keep the side they face, where they otherwise turn to be the far side of the solid */
export function extrudeFaceRegion(bm: BMesh, geom: BMElem[], { keepOrig = false, normalFlip = false, normalFromAdjacent = false, keepSide = false }): Extruded {
  const inE = new Set(geom.filter((g): g is BMEdge => g instanceof BMEdge));
  const inF = new Set(geom.filter((g): g is BMFace => g instanceof BMFace));
  // A given face that borders a face not given means the originals go, unless asked to keep them
  let delOrig = false;
  const del: BMElem[] = [];
  if (!keepOrig) {
    const delE = new Set<BMEdge>();
    for (const e of bm.edges.all) {
      if (!inE.has(e)) continue;
      const fs = bm.facesOfEdge(e);
      if (fs.some((f) => !inF.has(f))) delOrig = true;
      else if (fs.length > 1) delE.add(e);
    }
    for (const v of bm.verts.all) {
      const es = bm.edgesOfVert(v);
      if (es.length === 0) continue;
      if (es.some((e) => !inE.has(e) || !delE.has(e))) continue;
      if (bm.facesOfVert(v).some((f) => !inF.has(f))) continue;
      del.push(v);
    }
    del.push(...delE, ...bm.faces.all.filter((f) => inF.has(f)));
  }
  const d = duplicate(bm, geom);
  if (delOrig) deleteGeom(bm, del, 'TAGGED_ONLY');
  else if (!keepSide) for (const f of bm.faces.all) if (inF.has(f)) bm.reverseFace(f);
  for (const [e, n] of d.boundary) {
    if (!e.alive) continue;
    let flip = false;
    if (normalFromAdjacent) {
      const l = cornerOn(bm, e);
      flip = !l || l.v === e.v1;
    } else {
      const l = cornerOn(bm, n) ?? cornerOn(bm, e);
      // Against the face that shares the edge: the copy's, or the one the edge was given without
      if (l) flip = l.e === n ? l.v !== n.v1 : l.v === e.v1;
    }
    if (normalFlip) flip = !flip;
    wall(bm, e, n, flip);
  }
  for (const [v, n] of d.isolated) bm.newEdge(v, n, false);
  return { dupe: d, geom: [...d.verts.values(), ...d.edges.values(), ...d.faces.values()] };
}

/** A vertex's normal by its edges: the mean of the two faces at each, as much as they turn there, and a border's face as for a right angle. A flat surface has none */
function sharpNormal(v: BMVert, faces: Set<BMFace>): Vec3 | undefined {
  const sum = v.edges.reduce<Vec3>((all, e) => {
    const [a, b] = v.bm.facesOfEdge(e).filter((f) => faces.has(f));
    return a ? add(all, b ? scale(normalize(add(a.normal, b.normal)), angle(a.normal, b.normal)) : scale(a.normal, Math.PI / 2)) : all;
  }, [0, 0, 0]);
  return length(sum) > 1e-6 ? sum : undefined;
}

/**
 * bmesh.ops.solidify: the faces get copies that face the other way, so much further that way, and sides between where
 * they end. How far each goes hangs on the faces' normals as they were last worked out
 */
export function solidify(bm: BMesh, geom: BMElem[], thickness: number): BMElem[] {
  for (const g of geom) if (g instanceof BMFace) bm.reverseFace(g);
  const { dupe, geom: made } = extrudeFaceRegion(bm, geom, { keepOrig: true });
  const copies = new Set(dupe.faces.values());
  const moved = [...dupe.verts.values()].map((v): [BMVert, Vec3] => {
    const corners = v.faces.filter((f) => copies.has(f)).map((face) => ({ face, i: face.verts.indexOf(v) }));
    const normal = normalize(sharpNormal(v, copies) ?? corners.reduce<Vec3>((sum, { face }) => add(sum, face.normal), [0, 0, 0]));
    return [v, add(v.co, scale(normal, thickness * shellFactor(corners, normal)))];
  });
  for (const [v, co] of moved) v.co = [f32(co[0]), f32(co[1]), f32(co[2])];
  bm.normalUpdate();
  return made;
}

/** The face between an edge and its copy. It looks as the face beside the edge does, or beside the copy, and its texture is drawn out from there */
function wall(bm: BMesh, e: BMEdge, n: BMEdge, flip: boolean): BMFace {
  const f = bm.newFace(flip ? [e.v2, e.v1, n.v1, n.v2] : [e.v1, e.v2, n.v2, n.v1], false, true);
  const from = [...bm.loopsOfEdge(e), ...bm.loopsOfEdge(n)].find((l) => l.face !== f);
  if (!from) return f;
  f.smooth = from.face.smooth;
  f.materialIndex = from.face.materialIndex;
  // Its corner at the first end of the edge or of the copy, then the one at the other end
  const next = (from.i + 1) % from.face.verts.length;
  const first = from.face.verts[from.i];
  const ends = first === e.v1 || first === n.v1 ? [from.i, next] : [next, from.i];
  for (const [layer, uv] of from.face.uv) f.uv.set(layer, f.verts.flatMap((v) => [0, 1].map((k) => at(uv, at(ends, v === e.v1 || v === n.v1 ? 0 : 1) * 2 + k))));
  return f;
}

/** bmesh.ops.extrude_edge_only: gives the copies, verts then edges, and the faces between */
export function extrudeEdges(bm: BMesh, edges: BMEdge[]): BMElem[] {
  const d = duplicate(bm, [...edges.flatMap((e) => [e.v1, e.v2]), ...edges]);
  // Against the face beside the edge; along a wire, against the edge
  const walls = [...d.edges].map(([e, n]) => {
    const beside = cornerOn(bm, e);
    return wall(bm, e, n, !beside || beside.v === e.v1);
  });
  return [...d.verts.values(), ...d.edges.values(), ...walls];
}

/** The first face corner running along an edge: its face, the edge, and the vert the corner starts at */
function cornerOn(bm: BMesh, e: BMEdge): { f: BMFace; e: BMEdge; v: BMVert | undefined } | undefined {
  const [l] = bm.loopsOfEdge(e);
  return l && { f: l.face, e, v: l.face.verts[l.i] };
}
