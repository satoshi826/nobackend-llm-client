// Edit mode: the mesh as a BMesh while an operator works on it, and what is selected
import { BMesh, type BMEdge, type BMFace, type BMVert, type SelectMode } from './bmesh';
import { layersOf } from './carry';
import { cross, cross32, dot, f32, normalize, square, sub32, sum32, type Vec3 } from './math';
import type { MeshData, Standing, VertexGroup } from './mesh';
import { unsupported, type Mesh } from './scene';
import { flushMode } from './select';
import { openedAt, settleShapes } from './shapes';

/**
 * Opens a mesh to be edited, at the shape key that is the active one. A selected edge or face selects what it is made of,
 * and then what all of that makes is selected
 */
export function openMesh(me: Mesh, mode: SelectMode[], active: number): void {
  const bm = new BMesh();
  bm.selectMode = mode;
  bm.wrapped = true;
  const key = me.data.shapes[active];
  bm.openedAt = key?.name;
  bm.fromMesh(openedAt(me.data, key));
  flushMode(bm);
  bm.opened = standing(me.data);
  me.edit = bm;
}

const standing = ({ co, select }: MeshData): Standing => ({ co: co.slice(), select: select && structuredClone(select) });
/** What a script set on a mesh's own data since it was opened, by the names it has there */
function setBeside({ data, edit }: Mesh): string[] {
  const { co, select } = edit?.opened ?? {};
  const kinds = ['vert', 'edge', 'face'] as const;
  const chosen = kinds.some((k) => data.select?.[k].some((on, i) => on !== (select?.[k][i] ?? true)));
  return [...(co?.some((x, i) => x !== data.co[i]) ? ['co'] : []), ...(chosen ? ['select'] : [])];
}

/** Gives a mesh what was edited of it so far. What a script had set on it beside is lost: this names it */
export function settleMesh(me: Mesh): string[] {
  const { data, edit } = me;
  if (!edit) return [];
  const lost = setBeside(me);
  const m = edit.toMesh();
  settleShapes(m, data.shapes, edit.openedAt);
  const { activeUv, renderUv, activeColor, renderColor, activeGroup } = data;
  Object.assign(data, m, { activeUv, renderUv: Math.max(0, renderUv), activeColor, renderColor, activeGroup, groups: settledGroups(m, data.groups) });
  edit.opened = standing(data);
  return lost;
}

/** Ends the editing of a mesh, which gets what it made; what is lost, as settleMesh names it */
export function closeMesh(me: Mesh): string[] {
  const lost = settleMesh(me);
  if (me.edit) freeBMesh(me.edit);
  me.edit = null;
  return lost;
}

export function freeBMesh(bm: BMesh): void {
  bm.clear();
  bm.freed = true;
}

/** The vertex groups of a mesh a bmesh is written to: its own, by their order, and none for the weights of others */
export function settledGroups(made: MeshData, own: VertexGroup[]): VertexGroup[] {
  const nobody = Array.from({ length: made.vertCount }, () => -1);
  const known = own.filter((g) => g.name !== undefined).map((g, i) => ({ ...g, w: made.groups[i]?.w ?? nobody.slice() }));
  const next = Math.max(0, ...known.map((g) => g.id)) + 1;
  const more = made.groups.slice(known.length).map(({ w }, i) => ({ id: next + i, w }));
  return [...known, ...more.slice(0, more.findLastIndex(({ w }) => w.some((x) => x >= 0)) + 1)];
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
  let corner = faces.flatMap((f) => f.verts.map((_, i) => at(f, i))).find(({ e }) => e && outline.has(e));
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
  for (const [name, uv] of uvs) joined.uv.set(name, uv);
  bm.copyTo(joined, first);
  for (const f of faces) bm.killFace(f);
  for (const e of inner) bm.killLooseEdge(e);
  for (const v of new Set(faces.flatMap((f) => f.verts))) if (!v.edges.length) bm.killVert(v);
  return joined;
}

/** The face over some vertices, taken around their middle from the one farthest from it; undefined for fewer than three */
export function fillVerts(bm: BMesh, verts: BMVert[]): BMFace | undefined {
  if (verts.length < 3) return undefined;
  const middle = sum32(verts.map((v) => v.co), f32(1 / verts.length));
  const from = new Map(verts.map((v) => [v, sub32(v.co, middle)]));
  const longest = (of: Vec3[]) => of.reduce((a, b) => (square(b) > square(a) ? b : a), [0, 0, 0]);
  const first = longest([...from.values()]);
  const normal = longest([...from.values()].map((d) => cross32(first, d)));
  const side = cross(first, normalize(normal));
  const angle = (v: BMVert) => {
    const d = from.get(v) ?? first;
    const a = d === first ? 0 : Math.atan2(dot(d, side), dot(d, first));
    return a < 0 ? a + 2 * Math.PI : a;
  };
  const loop = [...verts].sort((a, b) => angle(a) - angle(b));
  const run = votes(loop) > 0 ? loop.reverse() : loop;
  return bm.newFace([...run.slice(-1), ...run.slice(0, -1)], false);
}

/**
 * An edge between two vertices; closed loops of edges filled; faces with one outline joined; else one face over all the
 * vertices. Gives what it made. `mat` and `smooth` are for a face with no other beside it
 */
export function contextualCreate(bm: BMesh, of: { verts: BMVert[]; edges: BMEdge[]; faces: BMFace[] }, mat: number, smooth: boolean): (BMEdge | BMFace)[] {
  const verts = [...new Set([...of.verts, ...of.edges.flatMap((e) => [e.v1, e.v2])])].sort((a, b) => a.slot - b.slot);
  const open = of.edges.filter((e) => bm.facesOfEdge(e).length < 2);
  const [a, b] = verts;
  if (!open.length && verts.length === 2 && a && b) return [bm.newEdge(a, b, false)];
  const loops = open.length ? closedLoops(bm, open) : undefined;
  // A loop around faces that have no other vertices is not filled: they become one
  const around = loops?.some((l) => l.some((v) => v.faces.some((f) => f.verts.every((x) => l.includes(x)))));
  const joined = !loops || around ? joinFaces(bm, of.faces) : undefined;
  if (joined) return [joined];
  const filled = loops && !around;
  const have = filled ? undefined : bm.faceWithVerts(verts);
  if (have) return [have];
  if (filled && loops.flat().length < open.length) throw unsupported('Filling edges of which three meet at a vertex', 'Give the edges of one loop at a time, or make each face with bm.faces.new().');
  const made: BMFace[] = [];
  if (filled) {
    for (const loop of loops) {
      if (bm.faceWithVerts(loop)) continue;
      const [first, run] = againstEdges(open, loop);
      const f = bm.newFace(votes(run) > 0 ? [...run.slice(0, 1), ...run.slice(1).reverse()] : run, false, true);
      // It looks as the face across its first edge, or as the last of those beside it
      const next = [...bm.faceEdges(f), first].flatMap((e) => bm.facesOfEdge(e).filter((g) => g !== f)).at(-1);
      [f.materialIndex, f.smooth] = [mat, smooth];
      bm.copyTo(f, next);
      made.push(f);
    }
  } else {
    const f = fillVerts(bm, verts);
    if (!f) return [];
    const next = bm.faceEdges(f).flatMap((e) => bm.facesOfEdge(e)).find((g) => g !== f);
    f.smooth = smooth;
    bm.copyTo(f, next);
    f.materialIndex = mat;
    if (!next && open.length) bm.setFaceVerts(f, [...f.verts.slice(0, 1), ...f.verts.slice(1).reverse()]);
    made.push(f);
  }
  for (const f of made) copyUvs(bm, f);
  return made;
}

/**
 * A loop as Blender starts and turns it while no face says which way, with its first edge: from one end of that round to
 * the other, against the other edge at its first end
 */
function againstEdges(edges: BMEdge[], loop: BMVert[]): [BMEdge, BMVert[]] {
  const on = new Set(loop);
  const own = edges.filter((e) => on.has(e.v1)).sort((x, y) => x.slot - y.slot);
  const [first] = own;
  if (!first) throw new Error('A loop without edges');
  const k = loop.indexOf(first.v1);
  const from = [...loop.slice(k), ...loop.slice(0, k)];
  const run = from[1] === first.v2 ? [...from.slice(0, 1), ...from.slice(1).reverse()] : from;
  return [first, own.some((e) => e !== first && e.v2 === first.v1) ? run : run.reverse()];
}

/**
 * Each corner of a new face takes what the corner at its vertex has in the face across the edge it ends, the first one
 * across the edge it begins. turned: the face was turned since, which has the edges change places
 */
export function copyUvs(bm: BMesh, f: BMFace, turned = false): void {
  const n = f.verts.length;
  const other = new Set(layersOf(bm.carried).filter((l) => l.domain !== 'CORNER').map((l) => l.name));
  for (const name of bm.cornerLayers) if (!other.has(name)) {
    const uv: number[] = [];
    f.verts.forEach((v, i) => {
      const w = f.verts[(turned === !i ? i + n - 1 : i + 1) % n];
      const across = bm.facesOfVert(v).find((g) => g !== f && w !== undefined && g.verts.includes(w));
      const k = across ? across.verts.indexOf(v) : -1;
      const src = across?.uv.get(name);
      uv.push(src ? (src[k * 2] ?? 0) : 0, src ? (src[k * 2 + 1] ?? 0) : 0);
    });
    f.uv.set(name, uv);
  }
}
