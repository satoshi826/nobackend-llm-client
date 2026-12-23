// Edit mode: the active mesh object's mesh edited by the mesh operators, as Blender 5.3's do it with the vertex select
// mode. Each operator works on a BMesh made from the mesh and writes it back, so the mesh is current in edit mode too
import { BMEdge, BMesh, deleteGeom, removeDoubles, type BMFace, type BMVert, type DeleteContext } from './bmesh';
import type { MeshData } from './mesh';
import { subdivideEdges } from './subdivide';

/**
 * The faces filling the closed loops these edges make, each run the way the faces already on its edges let it; none
 * when an edge is not on a closed loop
 */
export function fillLoops(bm: BMesh, edges: BMEdge[], mat: number, smooth: boolean): BMFace[] | undefined {
  const marked = new Set(edges);
  const used = new Set<BMVert>();
  const faces: BMFace[] = [];
  for (const start of edges.flatMap((e) => [e.v1, e.v2])) {
    if (used.has(start)) continue;
    const vs: BMVert[] = [];
    let v = start;
    let prev: BMEdge | undefined;
    for (let guard = 0; guard <= marked.size; guard++) {
      vs.push(v);
      used.add(v);
      const next = bm.edgesOfVert(v).find((e) => marked.has(e) && e !== prev);
      if (!next) break;
      prev = next;
      v = next.other(v);
      if (v === start) break;
    }
    if (vs.length < 3 || v !== start) return undefined;
    let votes = 0;
    vs.forEach((x, i) => {
      const y = vs[(i + 1) % vs.length];
      for (const f of x.faces) {
        const k = f.verts.indexOf(x);
        if (f.verts[(k + 1) % f.verts.length] === y) votes++;
        else if (f.verts[(k + f.verts.length - 1) % f.verts.length] === y) votes--;
      }
    });
    const run = votes > 0 ? [...vs].reverse() : vs;
    const last = run[run.length - 1];
    if (!last) continue;
    const f = bm.newFace([last, ...run.slice(0, -1)], false, true);
    f.materialIndex = mat;
    f.smooth = smooth;
    faces.push(f);
  }
  return faces;
}

/** Entering edit mode: a selected edge or face selects its vertices, then an edge is selected when both its vertices are, a face when all of its are */
export function flushSelect(me: MeshData): void {
  const bm = load(me);
  for (const e of bm.edges.all) if (e.select) e.v1.select = e.v2.select = true;
  for (const f of bm.faces.all) if (f.select) for (const v of f.verts) v.select = true;
  flush(bm);
  write(me, bm);
}

function flush(bm: BMesh): void {
  for (const e of bm.edges.all) e.select = e.v1.select && e.v2.select;
  for (const f of bm.faces.all) f.select = f.verts.every((v) => v.select);
}

function write(me: MeshData, bm: BMesh): void {
  const m = bm.toMesh();
  m.activeUv = me.activeUv;
  m.activeColor = me.activeColor;
  m.renderColor = me.renderColor;
  Object.assign(me, m);
}

/** What an edit-mode operator gives back: Blender's result and any report it prints */
export interface EditResult {
  result: 'FINISHED' | 'CANCELLED';
  info?: string;
}

type Args = Record<string, string | number | boolean>;

/** The mesh operators of edit mode, by name: each edits the mesh in place */
export const editOps: Record<string, (me: MeshData, a: Args) => EditResult> = {
  select_all(me, a) {
    const bm = load(me);
    const all = [...bm.verts.all, ...bm.edges.all, ...bm.faces.all];
    const action = a.action === 'TOGGLE' ? (bm.verts.all.some((v) => v.select) ? 'DESELECT' : 'SELECT') : a.action;
    for (const x of all) x.select = action === 'SELECT' ? true : action === 'DESELECT' ? false : !x.select;
    if (action === 'INVERT') flush(bm);
    write(me, bm);
    return { result: 'FINISHED' };
  },
  delete(me, a) {
    const bm = load(me);
    const type = String(a.type);
    const ctx: Record<string, DeleteContext> = { VERT: 'VERTS', EDGE: 'EDGES', FACE: 'FACES', EDGE_FACE: 'EDGES_FACES', ONLY_FACE: 'FACES_ONLY' };
    const geom = type === 'VERT' ? bm.verts.all.filter((v) => v.select) : type === 'EDGE' || type === 'EDGE_FACE' ? bm.edges.all.filter((e) => e.select) : bm.faces.all.filter((f) => f.select);
    deleteGeom(bm, geom, ctx[type] ?? 'VERTS');
    bm.normalUpdate();
    write(me, bm);
    return { result: 'FINISHED' };
  },
  edge_face_add(me) {
    const bm = load(me);
    const verts = bm.verts.all.filter((v) => v.select);
    const open = bm.edges.all.filter((e) => e.select && bm.facesOfEdge(e).length < 2);
    let made: BMFace[] | undefined;
    if (open.length) made = fillLoops(bm, open, 0, false);
    else if (verts.length === 2 && verts[0] && verts[1]) {
      const e = bm.newEdge(verts[0], verts[1], false);
      e.select = true;
      write(me, bm);
      return { result: 'FINISHED' };
    } else if (verts.length >= 3) made = [bm.newFace(verts, false)];
    if (!made) return { result: 'CANCELLED' };
    for (const f of made) {
      f.select = true;
      // The new face smooth or flat as the faces next to it
      const next = bm.faceEdges(f).flatMap((e) => bm.facesOfEdge(e)).find((g) => g !== f);
      if (next) f.smooth = next.smooth;
      copyUvs(bm, f);
    }
    bm.normalUpdate();
    write(me, bm);
    return { result: 'FINISHED' };
  },
  subdivide(me, a) {
    const bm = load(me);
    const { inner } = subdivideEdges(bm, bm.edges.all.filter((e) => e.select), Number(a.number_cuts), true);
    for (const x of inner) x.select = true;
    flush(bm);
    write(me, bm);
    return { result: 'FINISHED' };
  },
  remove_doubles(me, a) {
    const bm = load(me);
    const before = bm.verts.size;
    removeDoubles(bm, bm.verts.all.filter((v) => v.select), Number(a.threshold));
    write(me, bm);
    const n = before - bm.verts.size;
    return { result: 'FINISHED', info: `Info: Removed ${n} vertice(s)` };
  }
};

/** Each corner of a new face takes the UVs of the corner at its vertex in the face across the edge it ends */
export function copyUvs(bm: BMesh, f: BMFace): void {
  const n = f.verts.length;
  for (const name of bm.cornerLayers) {
    const uv: number[] = [];
    f.verts.forEach((v, i) => {
      const w = f.verts[(i + n - 1) % n];
      const across = bm.facesOfVert(v).find((g) => g !== f && w !== undefined && g.verts.includes(w));
      const k = across ? across.verts.indexOf(v) : -1;
      const src = across?.uv.get(name);
      uv.push(src ? (src[k * 2] ?? 0) : 0, src ? (src[k * 2 + 1] ?? 0) : 0);
    });
    f.uv.set(name, uv);
  }
}

function load(me: MeshData): BMesh {
  const bm = new BMesh();
  bm.fromMesh(me);
  return bm;
}
