// Edit mode, with the vertex select mode: the mesh as a BMesh while an operator works on it, and what is selected
import { BMesh, type BMEdge, type BMFace, type BMVert } from './bmesh';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { flushMode } from './select';
import { openedAt, settleShapes } from './shapes';

/** Entering edit mode: a selected edge or face selects its vertices, then an edge is selected when both its vertices are, a face when all of its are */
export function flushSelect(me: MeshData): void {
  const bm = loaded(me);
  for (const e of bm.edges.all) if (e.select) e.v1.select = e.v2.select = true;
  for (const f of bm.faces.all) if (f.select) for (const v of f.verts) v.select = true;
  flushMode(bm);
  write(me, bm);
}

/** Gives the mesh what the BMesh holds */
export function write(me: MeshData, bm: BMesh): void {
  const m = bm.toMesh();
  settleShapes(m, me.shapes, bm.openedAt);
  m.activeUv = me.activeUv;
  m.activeColor = me.activeColor;
  m.renderColor = me.renderColor;
  Object.assign(me, m);
}

/** The mesh to edit, at the shape key that is the active one */
export function loaded(me: MeshData, active = 0): BMesh {
  const bm = new BMesh();
  const key = me.shapes[active];
  bm.openedAt = key?.name;
  bm.fromMesh(openedAt(me, key));
  return bm;
}

/** The closed loops these edges make; undefined when an edge is not on one */
export function closedLoops(bm: BMesh, edges: BMEdge[]): BMVert[][] | undefined {
  const marked = new Set(edges);
  const used = new Set<BMVert>();
  const loops: BMVert[][] = [];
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
    loops.push(vs);
  }
  return loops;
}

/** The faces filling the loops that have none, each run the way the faces already on its edges let it */
export function fillLoops(bm: BMesh, loops: BMVert[][], mat: number, smooth: boolean): BMFace[] {
  const faces: BMFace[] = [];
  for (const vs of loops) {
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

/** One face in place of several that together have one outline; undefined when they have not. What lies inside goes */
export function joinFaces(bm: BMesh, faces: BMFace[]): BMFace | undefined {
  const [first] = faces;
  if (!first || faces.length < 2) return undefined;
  const own = new Set(faces);
  const inner = new Set(faces.flatMap((f) => bm.faceEdges(f)).filter((e) => bm.facesOfEdge(e).filter((f) => own.has(f)).length > 1));
  const outline = new Set(faces.flatMap((f) => bm.faceEdges(f)).filter((e) => !inner.has(e)));
  const at = (f: BMFace, i: number) => ({ f, i, v: f.verts[i % f.verts.length], e: bm.faceEdges(f)[i % f.verts.length] });
  let corner = first.verts.map((_, i) => at(first, i)).find(({ e }) => e && outline.has(e));
  const loop: { f: BMFace; i: number; v: BMVert }[] = [];
  while (corner?.v && corner.e && outline.delete(corner.e)) {
    const { f, i, v, e } = corner;
    loop.push({ f, i, v });
    // The other end of the edge, where the outline goes on
    const end = e.other(v);
    const next = bm.edgesOfVert(end).find((x) => outline.has(x));
    const beside = next && bm.facesOfEdge(next).find((g) => own.has(g));
    corner = beside && next && { f: beside, i: beside.verts.indexOf(end), v: end, e: next };
  }
  const vs = loop.map((l) => l.v);
  if (outline.size || vs.length < 3 || new Set(vs).size < vs.length) return undefined;
  const uvs = bm.cornerLayers.map((name): [string, number[]] => [name, loop.flatMap(({ f, i }) => (f.uv.get(name) ?? []).slice(i * 2, i * 2 + 2))]);
  const joined = bm.newFace(vs, false);
  joined.materialIndex = first.materialIndex;
  joined.smooth = first.smooth;
  for (const [name, uv] of uvs) joined.uv.set(name, uv);
  for (const f of faces) bm.killFace(f);
  for (const e of inner) bm.killLooseEdge(e);
  for (const v of new Set(faces.flatMap((f) => f.verts))) if (!v.edges.length) bm.killVert(v);
  return joined;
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
