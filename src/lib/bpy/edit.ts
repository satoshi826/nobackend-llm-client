// Edit mode, with the vertex select mode: the mesh as a BMesh while an operator works on it, and what is selected
import { BMesh, type BMEdge, type BMFace, type BMVert } from './bmesh';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';

/** Entering edit mode: a selected edge or face selects its vertices, then an edge is selected when both its vertices are, a face when all of its are */
export function flushSelect(me: MeshData): void {
  const bm = loaded(me);
  for (const e of bm.edges.all) if (e.select) e.v1.select = e.v2.select = true;
  for (const f of bm.faces.all) if (f.select) for (const v of f.verts) v.select = true;
  flushVerts(bm);
  write(me, bm);
}

/** Selects the edges and faces whose vertices all are, and no others */
export function flushVerts(bm: BMesh): void {
  for (const e of bm.edges.all) e.select = e.v1.select && e.v2.select;
  for (const f of bm.faces.all) f.select = f.verts.every((v) => v.select);
}

/** Gives the mesh what the BMesh holds */
export function write(me: MeshData, bm: BMesh): void {
  const m = bm.toMesh();
  m.activeUv = me.activeUv;
  m.activeColor = me.activeColor;
  m.renderColor = me.renderColor;
  Object.assign(me, m);
}

export function loaded(me: MeshData): BMesh {
  const bm = new BMesh();
  bm.fromMesh(me);
  return bm;
}

/**
 * The faces filling the closed loops these edges make that have none, each run the way the faces already on its edges
 * let it; undefined when an edge is not on a closed loop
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
    if (bm.faceWithVerts(vs)) continue;
    const run = votes(vs) > 0 ? [...vs].reverse() : vs;
    const last = run[run.length - 1];
    if (!last) continue;
    const f = bm.newFace([last, ...run.slice(0, -1)], false, true);
    f.materialIndex = mat;
    f.smooth = smooth;
    faces.push(f);
  }
  return faces;
}

/** How many more of the faces along a loop run its way than against it */
function votes(loop: BMVert[]): number {
  let n = 0;
  loop.forEach((x, i) => {
    const y = loop[(i + 1) % loop.length];
    for (const f of x.faces) {
      const k = f.verts.indexOf(x);
      if (f.verts[(k + 1) % f.verts.length] === y) n++;
      else if (f.verts[(k + f.verts.length - 1) % f.verts.length] === y) n--;
    }
  });
  return n;
}

/** The face over some vertices, taken around their middle; undefined when they have one or lie on a line */
export function fillVerts(bm: BMesh, verts: BMVert[]): BMFace | undefined {
  const middle = scale(verts.reduce<Vec3>((s, v) => add(s, v.co), [0, 0, 0]), 1 / verts.length);
  const from = verts.map((v) => sub(v.co, middle));
  const [first = [0, 0, 0]] = from;
  const normal = from.map((d) => cross(first, d)).reduce<Vec3>((a, b) => (length(b) > length(a) ? b : a), [0, 0, 0]);
  if (length(normal) < 1e-12 || bm.faceWithVerts(verts)) return undefined;
  const side = cross(normalize(normal), first);
  const angle = (v: BMVert) => Math.atan2(dot(sub(v.co, middle), side), dot(sub(v.co, middle), first));
  const loop = [...verts].sort((a, b) => angle(a) - angle(b));
  // Against the order of the first two where no face says which way
  const along = votes(loop) || (verts[1] && angle(verts[1]) > 0 ? 1 : -1);
  return bm.newFace(along > 0 ? loop.reverse() : loop, false);
}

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
