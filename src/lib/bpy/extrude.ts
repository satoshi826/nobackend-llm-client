// bmesh.ops.duplicate, mirror, extrude_face_region, extrude_discrete_faces, extrude_edge_only and solidify, in Blender's
// order of making elements. Where Blender's own order hangs on memory addresses (the side faces of an extrusion come
// out in a different order from run to run), the order of the input is kept
import { BMEdge, BMFace, BMVert, cornerTurn, deleteGeom, shellFactor, weld, type BMElem, type BMesh } from './bmesh';
import { add, angle, invert, length, mul, normalize, scale, scaling, sub, type Mat4, type Vec3 } from './math';

export interface Dupe {
  verts: Map<BMVert, BMVert>;
  edges: Map<BMEdge, BMEdge>;
  faces: Map<BMFace, BMFace>;
  /** Edges with fewer than two of the duplicated faces, and their copies */
  boundary: [BMEdge, BMEdge][];
  /** Verts given alone, with no given edge or face using them, and their copies */
  isolated: [BMVert, BMVert][];
}

/**
 * bmesh.ops.duplicate: copies of the elements and of what they need. The vertices given come first, then the edges, then
 * the faces, each with what it lacks; each kind in the mesh's order, or with asGiven in that of the list
 */
export function duplicate(bm: BMesh, geom: BMElem[], asGiven = false): Dupe {
  const given = new Set(geom);
  const of = <T extends BMElem>(all: readonly T[], kind: new (...args: never) => T): T[] => (asGiven ? geom.filter((x): x is T => x instanceof kind) : all.filter((x) => given.has(x)));
  const dupe: Dupe = { verts: new Map(), edges: new Map(), faces: new Map(), boundary: [], isolated: [] };
  const vert = (v: BMVert): BMVert => {
    let copy = dupe.verts.get(v);
    if (!copy) {
      copy = bm.newVert(v.co);
      bm.copyTo(copy, v);
      dupe.verts.set(v, copy);
    }
    return copy;
  };
  const edge = (e: BMEdge): void => {
    if (dupe.edges.has(e)) return;
    const copy = bm.newEdge(vert(e.v1), vert(e.v2));
    bm.copyTo(copy, e);
    dupe.edges.set(e, copy);
  };
  for (const v of of(bm.verts.all, BMVert)) {
    const copy = vert(v);
    if (![...v.edges, ...v.faces].some((x) => given.has(x))) dupe.isolated.push([v, copy]);
  }
  for (const e of of(bm.edges.all, BMEdge)) edge(e);
  for (const f of of(bm.faces.all, BMFace)) {
    const verts = f.verts.map(vert);
    for (const e of bm.faceEdges(f)) edge(e);
    const copy = bm.newFace(verts, false);
    bm.copyTo(copy, f);
    for (const [name, uv] of f.uv) copy.uv.set(name, [...uv]);
    copy.normal = [...f.normal];
    copy.custom = f.custom && [...f.custom];
    dupe.faces.set(f, copy);
  }
  for (const [e, copy] of dupe.edges) if (bm.facesOfEdge(copy).length < 2) dupe.boundary.push([e, copy]);
  return dupe;
}

/** All copies, the vertices first and then the edges */
export const copiesOf = ({ verts, edges, faces }: Dupe): BMElem[] => [...verts.values(), ...edges.values(), ...faces.values()];

/**
 * bmesh.ops.split: copies in place of the elements, which go with the edges and vertices no face is left on; onlyFaces: those
 * given that were on none stay
 */
export function split(bm: BMesh, geom: BMElem[], onlyFaces: boolean): Dupe {
  const given = new Set(geom);
  const loose = onlyFaces ? [] : geom.filter((x) => (x instanceof BMVert ? !x.edges.length : x instanceof BMEdge && !bm.facesOfEdge(x).length));
  const dupe = duplicate(bm, geom);
  deleteGeom(bm, [...given].filter((x) => x instanceof BMFace), 'FACES');
  deleteGeom(bm, loose.filter((x) => x instanceof BMEdge), 'EDGES');
  deleteGeom(bm, loose.filter((x) => x instanceof BMVert), 'VERTS');
  return dupe;
}

export interface Extruded {
  dupe: Dupe;
  /** geom.out: the copies, verts then edges then faces */
  geom: BMElem[];
}

/** Whether a face's corners go from one vertex on to another */
const runs = ({ verts }: BMFace, from: BMVert, to: BMVert): boolean => verts[(verts.indexOf(from) + 1) % verts.length] === to;

/** A face from an edge to its copy, running from v to w; it looks as another face does there, with the UVs that has at the two */
function wall(bm: BMesh, [v, w]: readonly [BMVert, BMVert], copies: Map<BMVert, BMVert>, like: BMFace | undefined): BMFace | undefined {
  const [a, b] = [copies.get(v), copies.get(w)];
  if (!a || !b) return undefined;
  const made = bm.newFace([v, w, b, a], false, true);
  if (like) {
    const [i, j] = [like.verts.indexOf(v), like.verts.indexOf(w)];
    bm.copyTo(made, like);
    // The face it looks as may be a hidden one beside the region
    made.hide = false;
    for (const [name, uv] of like.uv) made.uv.set(name, [i, j, j, i].flatMap((k) => uv.slice(k * 2, k * 2 + 2)));
  }
  return made;
}

/** bmesh.ops.extrude_face_region. keepSide: faces that stay keep the side they face, where they otherwise turn to be the far side of the solid */
export function extrudeFaceRegion(bm: BMesh, geom: BMElem[], { keepOrig = false, normalFlip = false, normalFromAdjacent = false, keepSide = false }): Extruded {
  const given = new Set(geom);
  const faces = geom.filter((x) => x instanceof BMFace);
  // The original goes only where an edge was given that has a face beside the region
  const goes = !keepOrig && geom.some((x) => x instanceof BMEdge && bm.facesOfEdge(x).some((f) => !given.has(f)));
  const dupe = duplicate(bm, geom);
  const border = new Set(dupe.boundary.map(([e]) => e));
  const inner = [...dupe.edges.keys()].filter((e) => !border.has(e));
  const beside = new Map(dupe.boundary.map(([e]) => [e, bm.loopsOfEdge(e).map((l) => l.face)]));
  if (goes) {
    const cut = inner.filter((e) => given.has(e) && bm.facesOfEdge(e).every((f) => given.has(f)));
    const gone = new Set(cut);
    const loose = [...dupe.verts.keys()].filter((v) => v.edges.length && v.edges.every((e) => gone.has(e)));
    for (const f of faces) bm.killFace(f);
    for (const e of cut) bm.killLooseEdge(e);
    for (const v of loose) bm.killVert(v);
  } else if (!keepSide) for (const f of faces) bm.reverseFace(f);
  for (const [e, copy] of dupe.boundary) {
    // The side is the first face's of those round the edge, and the look the next one's
    const [first, second] = beside.get(e)?.filter((f) => f.alive) ?? [];
    const [top] = bm.facesOfEdge(copy);
    const [v, w] = [dupe.verts.get(e.v1) ?? e.v1, dupe.verts.get(e.v2) ?? e.v2];
    const along = first && (normalFromAdjacent || !top) ? !runs(first, e.v1, e.v2) : !normalFromAdjacent && (!top || runs(top, v, w));
    wall(bm, along === normalFlip ? [e.v2, e.v1] : [e.v1, e.v2], dupe.verts, second ?? first);
  }
  for (const [v, copy] of dupe.isolated) bm.newEdge(v, copy);
  // A sharp edge or a seam that ends at the border goes on up the side
  for (const e of inner) for (const v of [e.v1, e.v2]) {
    const copy = dupe.verts.get(v);
    const side = copy && v.alive && bm.edgeBetween(v, copy);
    if (!side) continue;
    side.smooth &&= e.smooth;
    side.seam ||= e.seam;
  }
  return { dupe, geom: copiesOf(dupe) };
}

/** bmesh.ops.extrude_discrete_faces: each face goes to vertices of its own, and walls follow its edges; gives the faces */
export function extrudeDiscrete(bm: BMesh, faces: BMFace[]): BMFace[] {
  const made = faces.map((f) => {
    const n = f.verts.length;
    const verts = f.verts.map((v) => {
      const copy = bm.newVert(v.co);
      bm.copyTo(copy, v);
      return copy;
    });
    verts.forEach((v, i) => {
      const w = verts[(i + 1) % n];
      const from = bm.edgeBetween(f.verts[i] ?? v, f.verts[(i + 1) % n] ?? v);
      if (w) bm.copyTo(bm.newEdge(w, v), from);
    });
    const top = bm.newFace(verts, false);
    bm.copyTo(top, f);
    for (const [name, uv] of f.uv) top.uv.set(name, [...uv]);
    f.verts.forEach((v, i) => {
      const j = (i + 1) % n;
      const [w, b, a] = [f.verts[j], verts[j], verts[i]];
      if (!w || !a || !b) return;
      const wall = bm.newFace([w, b, a, v], false, true);
      bm.copyTo(wall, f);
      for (const [name, uv] of f.uv) wall.uv.set(name, [j, j, i, i].flatMap((k) => uv.slice(k * 2, k * 2 + 2)));
    });
    return top;
  });
  for (const f of faces) bm.killFace(f);
  return made;
}

/** bmesh.ops.mirror: copies on the other side of a plane of a space, welded to what they come from where the plane is no further than the distance. As in Blender, the copied faces keep the way they run, and so look inward */
export function mirrorGeom(bm: BMesh, geom: BMElem[], space: Mat4, axis: 0 | 1 | 2, dist: number, uv: [boolean, boolean]): BMElem[] {
  const d = duplicate(bm, geom);
  const over: Vec3 = [1, 1, 1];
  over[axis] = -1;
  bm.transformVerts(mul(mul(invert(space), scaling(over)), space), [...d.verts.values()]);
  for (const f of d.faces.values()) for (const name of bm.uvLayers) f.uv.set(name, (f.uv.get(name) ?? []).map((x, i) => (uv[i % 2] ? 1 - x : x)));
  const welded = new Map([...d.verts].flatMap(([v, n]) => (length(sub(v.co, n.co)) <= dist * 2 ? [[n, v] as const] : [])));
  const whole = [...d.faces.values()].filter((f) => !f.verts.some((v) => welded.has(v)));
  weld(bm, welded);
  return [...d.verts.values(), ...d.edges.values(), ...whole].filter((e) => e.alive);
}

/** What is left of the ways of edges between faces in one plane, by rounding */
const FLAT = 1e-6;
/**
 * bmesh.ops.solidify: the faces get copies that face the other way, so much further that way, and sides between where
 * they end. How far each goes hangs on the faces' normals as they were last worked out
 */
export function solidify(bm: BMesh, geom: BMElem[], thickness: number): BMElem[] {
  // The copies are of the faces turned round, and the extrusion turns those back
  for (const f of geom) if (f instanceof BMFace) bm.reverseFace(f);
  // Edges given with their faces would take the faces with them where others lie beside
  const region = geom.filter((x) => x instanceof BMFace || !(x instanceof BMEdge ? bm.facesOfEdge(x) : x.faces).length);
  const { dupe, geom: copies } = extrudeFaceRegion(bm, region, {});
  const made = new Set(dupe.faces.values());
  const ways = new Map<BMVert, Vec3>();
  const lean = (v: BMVert, way: Vec3): unknown => ways.set(v, add(ways.get(v) ?? [0, 0, 0], way));
  for (const e of dupe.edges.values()) {
    const [f, g] = bm.facesOfEdge(e).filter((x) => made.has(x));
    if (!f) continue;
    // A vertex goes the way of its edges, each as sharp as it is: an edge between faces in one plane says nothing, and one where the faces end as much as a right angle
    const way = g ? scale(normalize(add(f.normal, g.normal)), angle(f.normal, g.normal)) : scale(f.normal, Math.PI / 2);
    lean(e.v1, way);
    lean(e.v2, way);
  }
  const moves = [...dupe.verts.values()].map((v) => {
    const turns = v.faces.flatMap((face) => (made.has(face) ? [cornerTurn({ face, i: face.verts.indexOf(v) })] : []));
    const way = ways.get(v) ?? [0, 0, 0];
    const normal = normalize(length(way) > FLAT ? way : turns.reduce((sum, [by, n]) => add(sum, scale(n, by)), [0, 0, 0]));
    return { v, by: scale(normal, thickness * shellFactor(turns, normal)) };
  });
  for (const { v, by } of moves) v.co = add(v.co, by);
  return copies;
}

/** bmesh.ops.extrude_edge_only: gives the copies, verts then edges, and the faces between */
export function extrudeEdges(bm: BMesh, edges: BMEdge[]): BMElem[] {
  const dupe = duplicate(bm, [...new Set(edges.flatMap((e) => [e.v1, e.v2])), ...edges]);
  const walls = [...dupe.edges.keys()].flatMap((e) => {
    const [first, second] = bm.loopsOfEdge(e).map((l) => l.face);
    return wall(bm, first && !runs(first, e.v1, e.v2) ? [e.v1, e.v2] : [e.v2, e.v1], dupe.verts, second ?? first) ?? [];
  });
  return [...dupe.verts.values(), ...dupe.edges.values(), ...walls];
}
