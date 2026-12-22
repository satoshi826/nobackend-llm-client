// BMesh: the editable mesh of Blender's bmesh module. Elements live in slots that are reused last-freed-first, as
// Blender's memory pools reuse them, so the order to_mesh writes follows the same rule as Blender's. Each vertex knows
// the edges and faces that use it, so what meets at an element is found without going through the whole mesh, and is
// given in the order of the slots
import { add, at, cross, dot, f32, length, normalize, scale, sub, transformPoint, type Mat4, type Vec3 } from './math';
import { colorLayers, layersOf, restoreColors, type ColorAttribute } from './colors';
import { MeshData } from './mesh';
import { BpyError } from './scene';

export class BMVert {
  readonly bm: BMesh;
  co: Vec3;
  select = false;
  hide = false;
  index = -1;
  alive = true;
  slot = -1;
  /** The edges and faces that use it, in no order */
  readonly edges: BMEdge[] = [];
  readonly faces: BMFace[] = [];
  constructor(bm: BMesh, co: Vec3) {
    this.bm = bm;
    this.co = [f32(co[0]), f32(co[1]), f32(co[2])];
  }
}
export class BMEdge {
  readonly bm: BMesh;
  select = false;
  hide = false;
  smooth = true;
  seam = false;
  index = -1;
  alive = true;
  slot = -1;
  v1: BMVert;
  v2: BMVert;
  constructor(bm: BMesh, v1: BMVert, v2: BMVert) {
    this.bm = bm;
    this.v1 = v1;
    this.v2 = v2;
  }
  other(v: BMVert): BMVert {
    return v === this.v1 ? this.v2 : this.v1;
  }
}
export class BMFace {
  readonly bm: BMesh;
  select = false;
  hide = false;
  smooth = false;
  materialIndex = 0;
  index = -1;
  alive = true;
  slot = -1;
  /** Per UV layer, two numbers per corner */
  uv = new Map<string, number[]>();
  normal: Vec3 = [0, 0, 0];
  verts: BMVert[];
  constructor(bm: BMesh, verts: BMVert[]) {
    this.bm = bm;
    this.verts = verts;
  }
}
export type BMElem = BMVert | BMEdge | BMFace;

/** Slots reused last-freed-first; iteration goes by slot */
class Pool<T extends { alive: boolean; slot: number }> {
  private slots: (T | null)[] = [];
  private free: number[] = [];
  private listed: readonly T[] | undefined;
  add(e: T): T {
    e.slot = this.free.pop() ?? this.slots.length;
    this.slots[e.slot] = e;
    this.listed = undefined;
    return e;
  }
  kill(e: T): void {
    if (!e.alive) return;
    this.slots[e.slot] = null;
    e.alive = false;
    this.free.push(e.slot);
    this.listed = undefined;
  }
  /** The elements there are now: a list that elements made or killed later do not change */
  get all(): readonly T[] {
    return (this.listed ??= this.slots.filter((e): e is T => e !== null));
  }
  get size(): number {
    return this.slots.length - this.free.length;
  }
  clear(): void {
    for (const e of this.all) e.alive = false;
    this.slots = [];
    this.free = [];
    this.listed = undefined;
  }
}

const bySlot = (a: { slot: number }, b: { slot: number }) => a.slot - b.slot;
const drop = <T>(list: T[], x: T) => {
  const i = list.indexOf(x);
  if (i >= 0) list.splice(i, 1);
};

export class BMesh {
  readonly verts = new Pool<BMVert>();
  readonly edges = new Pool<BMEdge>();
  readonly faces = new Pool<BMFace>();
  uvLayers: string[] = [];
  /** The color attributes; their values go with the corners, beside the UVs */
  colors: Omit<ColorAttribute, 'v'>[] = [];
  freed = false;
  /** The sequences whose index table is current (ensure_lookup_table) */
  lookup = new Set<string>();

  /** What each corner holds two numbers of: the UV maps, and the halves of the colors */
  get cornerLayers(): string[] {
    return [...this.uvLayers, ...this.colors.flatMap(layersOf)];
  }

  check(): void {
    if (this.freed) throw new BpyError('ReferenceError', 'BMesh data of type BMesh has been removed');
  }

  newVert(co: Vec3): BMVert {
    return this.verts.add(new BMVert(this, co));
  }

  edgeBetween(a: BMVert, b: BMVert): BMEdge | undefined {
    let hit: BMEdge | undefined;
    for (const e of a.edges) if (e.other(a) === b && (!hit || e.slot < hit.slot)) hit = e;
    return hit;
  }

  newEdge(a: BMVert, b: BMVert, mustBeNew = true): BMEdge {
    const have = this.edgeBetween(a, b);
    if (have) {
      if (mustBeNew) throw new BpyError('ValueError', 'edges.new(): this edge exists');
      return have;
    }
    if (a === b) throw new BpyError('ValueError', 'edges.new(): found the same (BMVert) used multiple times');
    const e = this.edges.add(new BMEdge(this, a, b));
    a.edges.push(e);
    b.edges.push(e);
    return e;
  }

  /**
   * faces.new(): the edges it lacks are made from the last corner to the first, then around. Operators
   * (BM_face_create_verts) start from the first corner instead: fromFirst
   */
  newFace(verts: BMVert[], mustBeNew = true, fromFirst = false): BMFace {
    if (verts.length < 3) throw new BpyError('ValueError', 'faces.new(verts): sequence too short (0)'.replace('0', String(verts.length)));
    if (new Set(verts).size !== verts.length) throw new BpyError('ValueError', 'faces.new(verts): found the same (BMVert) used multiple times');
    if (mustBeNew && this.faceWithVerts(verts)) throw new BpyError('ValueError', 'faces.new(verts): face already exists');
    for (let i = 0; i < verts.length; i++) {
      const k = fromFirst ? i + 1 : i;
      const a = verts[(k + verts.length - 1) % verts.length];
      const b = verts[k % verts.length];
      if (a && b) this.newEdge(a, b, false);
    }
    const f = this.faces.add(new BMFace(this, [...verts]));
    for (const v of verts) v.faces.push(f);
    for (const l of this.cornerLayers) f.uv.set(l, Array.from({ length: verts.length * 2 }, () => 0));
    f.normal = this.calcNormal(f);
    return f;
  }

  faceWithVerts(verts: BMVert[]): BMFace | undefined {
    const set = new Set(verts);
    const [first] = verts;
    return first && this.facesOfVert(first).find((f) => f.verts.length === verts.length && f.verts.every((v) => set.has(v)));
  }

  calcNormal(f: BMFace): Vec3 {
    const vs = f.verts.map((v) => v.co);
    const [a, b, c, d] = vs;
    if (vs.length === 3 && a && b && c) return normalize(cross(sub(a, b), sub(b, c)));
    if (vs.length === 4 && a && b && c && d) return normalize(cross(sub(a, c), sub(b, d)));
    let n: Vec3 = [0, 0, 0];
    for (let i = 0; i < vs.length; i++) {
      const p = vs[i];
      const q = vs[(i + 1) % vs.length];
      if (p && q) n = add(n, [(p[1] - q[1]) * (p[2] + q[2]), (p[2] - q[2]) * (p[0] + q[0]), (p[0] - q[0]) * (p[1] + q[1])]);
    }
    return normalize(n);
  }

  /** Numbers the elements in order, as every bmesh.ops call leaves them */
  index(): void {
    for (const { all } of [this.verts, this.edges, this.faces]) all.forEach((x, i) => (x.index = i));
  }

  normalUpdate(): void {
    this.faces.all.forEach((f, i) => {
      f.normal = this.calcNormal(f);
      f.index = i;
    });
  }

  /** The faces that run between the edge's vertices */
  facesOfEdge(e: BMEdge): BMFace[] {
    return e.v1.faces
      .filter(({ verts }) => {
        const i = verts.indexOf(e.v1);
        return verts[(i + 1) % verts.length] === e.v2 || verts[(i + verts.length - 1) % verts.length] === e.v2;
      })
      .sort(bySlot);
  }
  facesOfVert(v: BMVert): BMFace[] {
    return [...v.faces].sort(bySlot);
  }
  edgesOfVert(v: BMVert): BMEdge[] {
    return [...v.edges].sort(bySlot);
  }
  /** The edges of a face, in corner order: corner i to corner i + 1 */
  faceEdges(f: BMFace): BMEdge[] {
    return f.verts.flatMap((v, i) => {
      const e = this.edgeBetween(v, f.verts[(i + 1) % f.verts.length] ?? v);
      return e ? [e] : [];
    });
  }

  killFace(f: BMFace): void {
    for (const v of f.verts) drop(v.faces, f);
    this.faces.kill(f);
  }
  /** Kills an edge and the faces on it */
  killEdge(e: BMEdge): void {
    for (const f of this.facesOfEdge(e)) this.killFace(f);
    this.killLooseEdge(e);
  }
  /** Kills an edge no face is on */
  killLooseEdge(e: BMEdge): void {
    drop(e.v1.edges, e);
    drop(e.v2.edges, e);
    this.edges.kill(e);
  }
  /** Gives a face other corners (its attributes stay) */
  setFaceVerts(f: BMFace, verts: BMVert[]): void {
    for (const v of f.verts) drop(v.faces, f);
    f.verts = verts;
    for (const v of verts) v.faces.push(f);
  }
  /** Gives an edge other ends */
  setEdgeVerts(e: BMEdge, v1: BMVert, v2: BMVert): void {
    drop(e.v1.edges, e);
    drop(e.v2.edges, e);
    e.v1 = v1;
    e.v2 = v2;
    v1.edges.push(e);
    v2.edges.push(e);
  }
  killVert(v: BMVert): void {
    for (const e of this.edgesOfVert(v)) this.killEdge(e);
    for (const f of this.facesOfVert(v)) this.killFace(f);
    this.verts.kill(v);
  }

  reverseFace(f: BMFace): void {
    // Blender keeps the first corner and reverses the rest, and the corners' UVs with them
    const n = f.verts.length;
    f.verts = [f.verts[0], ...f.verts.slice(1).reverse()].filter((v): v is BMVert => v !== undefined);
    for (const [k, uv] of f.uv) {
      const r: number[] = [at(uv, 0), at(uv, 1)];
      for (let i = n - 1; i >= 1; i--) r.push(at(uv, i * 2), at(uv, i * 2 + 1));
      f.uv.set(k, r);
    }
    f.normal = [-f.normal[0], -f.normal[1], -f.normal[2]];
  }

  /** bm.to_mesh(me): indices follow the slots */
  toMesh(): MeshData {
    const m = new MeshData();
    this.index();
    const vs = this.verts.all;
    for (const v of vs) m.co.push(v.co[0], v.co[1], v.co[2]);
    m.select = { vert: vs.map((v) => v.select), edge: this.edges.all.map((e) => e.select), face: this.faces.all.map((f) => f.select) };
    for (const e of this.edges.all) {
      m.edges.push(e.v1.index, e.v2.index);
      m.sharpEdge.push(!e.smooth);
    }
    m.uvLayers = this.cornerLayers.map((name) => ({ name, uv: [] }));
    for (const f of this.faces.all) {
      m.loopStart.push(m.loopVert.length);
      m.loopTotal.push(f.verts.length);
      for (const v of f.verts) m.loopVert.push(v.index);
      m.sharpFace.push(!f.smooth);
      m.materialIndex.push(f.materialIndex);
      for (const l of m.uvLayers) l.uv.push(...(f.uv.get(l.name) ?? Array.from({ length: f.verts.length * 2 }, () => 0)));
    }
    if (this.colors.length) restoreColors(m, this.colors);
    return m;
  }

  /** bm.from_mesh(me): appends the mesh's elements; its vertices and edges have their index in the mesh */
  fromMesh(m: MeshData): void {
    const vs: BMVert[] = [];
    for (let i = 0; i < m.vertCount; i++) vs.push(this.newVert(m.vert(i)));
    vs.forEach((v, i) => {
      v.index = i;
      v.select = m.select?.vert[i] ?? true;
    });
    for (const l of m.uvLayers) if (!this.uvLayers.includes(l.name)) this.uvLayers.push(l.name);
    for (const { name, type, domain } of m.colors) if (!this.colors.some((c) => c.name === name)) this.colors.push({ name, type, domain });
    const layers = [...m.uvLayers, ...colorLayers(m)];
    for (let e = 0; e < m.edges.length / 2; e++) {
      const a = vs[at(m.edges, e * 2)];
      const b = vs[at(m.edges, e * 2 + 1)];
      if (!a || !b) continue;
      const edge = this.newEdge(a, b, false);
      edge.index = e;
      edge.smooth = !m.sharpEdge[e];
      edge.select = m.select?.edge[e] ?? true;
    }
    for (let f = 0; f < m.faceCount; f++) {
      const face = this.newFace(m.faceVerts(f).map((i) => vs[i]).filter((v): v is BMVert => v !== undefined), false);
      face.index = this.faces.size - 1;
      face.smooth = !m.sharpFace[f];
      face.select = m.select?.face[f] ?? true;
      face.materialIndex = at(m.materialIndex, f);
      const s = at(m.loopStart, f);
      for (const l of layers) face.uv.set(l.name, l.uv.slice(s * 2, (s + at(m.loopTotal, f)) * 2));
    }
  }

  clear(): void {
    this.verts.clear();
    this.edges.clear();
    this.faces.clear();
  }

  transformVerts(m: Mat4, verts: BMVert[]): void {
    for (const v of verts) {
      const p = transformPoint(m, v.co);
      v.co = [f32(p[0]), f32(p[1]), f32(p[2])];
    }
    this.normalUpdate();
  }
}

/** The faces linked across edges: islands */
function islands(bm: BMesh, faces: BMFace[]): BMFace[][] {
  const left = new Set(faces);
  const out: BMFace[][] = [];
  for (const start of faces) {
    if (!left.has(start)) continue;
    left.delete(start);
    const island = [start];
    for (let i = 0; i < island.length; i++) {
      const f = island[i];
      if (!f) continue;
      for (const e of bm.faceEdges(f)) for (const g of bm.facesOfEdge(e)) if (left.has(g)) {
        left.delete(g);
        island.push(g);
      }
    }
    out.push(island);
  }
  return out;
}

/**
 * recalc_face_normals: each island's faces are made to agree with their neighbours, and the island turned so that the
 * face at its corner furthest out points away from the centre. As in Blender, the centre is the faces' area-weighted
 * mean divided once more by their number, so it lies near the origin and an island beside it may be turned inward.
 */
export function recalcFaceNormals(bm: BMesh, faces: BMFace[]): void {
  bm.normalUpdate();
  for (const island of islands(bm, faces)) {
    let total = 0;
    let sum: Vec3 = [0, 0, 0];
    for (const f of island) {
      const a = faceArea(f);
      total += a;
      sum = add(sum, scale(edgeWeightedCenter(f), a));
    }
    const cent = total > 0 ? scale(sum, 1 / total / island.length) : sum;
    const { face: best, facing } = outermost(bm, island, cent);
    if (!best) continue;
    // A lone flat face faces neither way: it stays
    if (facing < -1e-6) bm.reverseFace(best);
    // Flood from it: a neighbour that runs a shared edge the same way is flipped
    const done = new Set([best]);
    const queue = [best];
    const inIsland = new Set(island);
    while (queue.length) {
      const f = queue.shift();
      if (!f) break;
      const n = f.verts.length;
      for (let i = 0; i < n; i++) {
        const a = f.verts[i];
        const b = f.verts[(i + 1) % n];
        if (!a || !b) continue;
        const e = bm.edgeBetween(a, b);
        if (!e) continue;
        const around = bm.facesOfEdge(e);
        if (around.length !== 2) continue;
        for (const g of around) {
          if (g === f || done.has(g) || !inIsland.has(g)) continue;
          const j = g.verts.indexOf(a);
          if (g.verts[(j + 1) % g.verts.length] === b) bm.reverseFace(g);
          done.add(g);
          queue.push(g);
        }
      }
    }
  }
}

/**
 * The face of an island that says which way is out, and how far it faces out (the cosine): at the vertex furthest from
 * the centre, along the edge most square to that direction, the face whose corner there faces most along it
 */
function outermost(bm: BMesh, island: BMFace[], cent: Vec3): { face?: BMFace; facing: number } {
  let far: BMVert | undefined;
  let dist = -1;
  for (const f of island) for (const v of f.verts) {
    const d = length(sub(v.co, cent));
    if (d > dist) {
      dist = d;
      far = v;
    }
  }
  if (!far) return { facing: 0 };
  const out = normalize(sub(far.co, cent));
  let square = Infinity;
  let faces: BMFace[] = [];
  const inIsland = new Set(island);
  for (const e of far.edges) {
    const own = bm.facesOfEdge(e).filter((f) => inIsland.has(f));
    const along = Math.abs(dot(normalize(sub(e.other(far).co, far.co)), out));
    if (own.length && along < square) {
      square = along;
      faces = own;
    }
  }
  let best: { face?: BMFace; facing: number } = { facing: 0 };
  for (const face of faces) {
    const facing = dot(cornerNormal(face, far), out);
    if (!best.face || Math.abs(facing) > Math.abs(best.facing)) best = { face, facing };
  }
  return best;
}

/** The normal of a face at one of its corners, on the side the face's own normal is; the face's own at a corner with no angle */
function cornerNormal(f: BMFace, v: BMVert): Vec3 {
  const i = f.verts.indexOf(v);
  const n = f.verts.length;
  const co = (k: number): Vec3 => f.verts[k % n]?.co ?? v.co;
  const c = cross(sub(co(i + 1), v.co), sub(co(i + n - 1), v.co));
  if (length(c) < 1e-12) return f.normal;
  return scale(c, (dot(c, f.normal) < 0 ? -1 : 1) / length(c));
}

/** The mean of a face's corners, each weighted by the length of its two edges */
function edgeWeightedCenter(f: BMFace): Vec3 {
  let c: Vec3 = [0, 0, 0];
  let total = 0;
  const n = f.verts.length;
  f.verts.forEach((v, i) => {
    const w = length(sub(v.co, f.verts[(i + 1) % n]?.co ?? v.co)) + length(sub(v.co, f.verts[(i + n - 1) % n]?.co ?? v.co));
    c = add(c, scale(v.co, w));
    total += w;
  });
  return total > 0 ? scale(c, 1 / total) : faceCenter(f);
}

export function faceCenter(f: BMFace): Vec3 {
  let c: Vec3 = [0, 0, 0];
  for (const v of f.verts) c = add(c, v.co);
  return [c[0] / f.verts.length, c[1] / f.verts.length, c[2] / f.verts.length];
}
export function faceArea(f: BMFace): number {
  let n: Vec3 = [0, 0, 0];
  const vs = f.verts;
  for (let i = 0; i < vs.length; i++) {
    const p = vs[i]?.co;
    const q = vs[(i + 1) % vs.length]?.co;
    if (p && q) n = add(n, cross(p, q));
  }
  return length(n) / 2;
}

/**
 * remove_doubles: vertices closer than dist are welded into the first of them in the order of the sum of their
 * coordinates; faces left with fewer than three corners go, and edges that collapse
 */
export function removeDoubles(bm: BMesh, verts: BMVert[], dist: number): void {
  const sorted = [...verts].sort((a, b) => a.co[0] + a.co[1] + a.co[2] - (b.co[0] + b.co[1] + b.co[2]));
  const target = new Map<BMVert, BMVert>();
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i];
    if (!v || target.has(v)) continue;
    const sv = v.co[0] + v.co[1] + v.co[2];
    for (let j = i + 1; j < sorted.length; j++) {
      const w = sorted[j];
      if (!w) continue;
      if (w.co[0] + w.co[1] + w.co[2] - sv > dist * 3) break;
      if (target.has(w)) continue;
      if (Math.abs(w.co[0] - v.co[0]) <= dist && Math.abs(w.co[1] - v.co[1]) <= dist && Math.abs(w.co[2] - v.co[2]) <= dist && length(sub(w.co, v.co)) <= dist) target.set(w, v);
    }
  }
  if (!target.size) return;
  weld(bm, target);
}

/** Welds each vertex of the map into its target */
export function weld(bm: BMesh, target: Map<BMVert, BMVert>): void {
  const map = (v: BMVert) => target.get(v) ?? v;
  for (const f of bm.faces.all) {
    if (!f.verts.some((v) => target.has(v))) continue;
    const vs: BMVert[] = [];
    const uvKeep: number[] = [];
    f.verts.forEach((v, i) => {
      const m = map(v);
      if (vs[vs.length - 1] !== m) {
        vs.push(m);
        uvKeep.push(i);
      }
    });
    while (vs.length > 1 && vs[0] === vs[vs.length - 1]) {
      vs.pop();
      uvKeep.pop();
    }
    if (vs.length < 3 || new Set(vs).size !== vs.length) {
      bm.killFace(f);
      continue;
    }
    bm.setFaceVerts(f, vs);
    for (const [k, uv] of f.uv) f.uv.set(k, uvKeep.flatMap((i) => [at(uv, i * 2), at(uv, i * 2 + 1)]));
  }
  for (const e of bm.edges.all) {
    const a = map(e.v1);
    const b = map(e.v2);
    // One that collapsed, or now repeats an edge before it, goes
    const first = a === b ? undefined : bm.edgeBetween(a, b);
    if (a === b || (first && first.slot < e.slot)) bm.killLooseEdge(e);
    else if (a !== e.v1 || b !== e.v2) bm.setEdgeVerts(e, a, b);
  }
  for (const [v] of target) bm.verts.kill(v);
  // Edges the faces need but lost to a weld are made again
  for (const f of bm.faces.all) for (let i = 0; i < f.verts.length; i++) {
    const a = f.verts[i];
    const b = f.verts[(i + 1) % f.verts.length];
    if (a && b) bm.newEdge(a, b, false);
  }
  bm.normalUpdate();
}

export type DeleteContext = 'VERTS' | 'EDGES' | 'FACES_ONLY' | 'EDGES_FACES' | 'FACES' | 'FACES_KEEP_BOUNDARY' | 'TAGGED_ONLY';

/** bmesh.ops.delete with Blender's contexts */
export function deleteGeom(bm: BMesh, geom: BMElem[], context: DeleteContext): void {
  const verts = geom.filter((g): g is BMVert => g instanceof BMVert);
  const edges = geom.filter((g): g is BMEdge => g instanceof BMEdge);
  const faces = geom.filter((g): g is BMFace => g instanceof BMFace);
  const looseAfter = (vs: BMVert[]) => {
    for (const v of vs) if (v.alive && !v.edges.length) bm.verts.kill(v);
  };
  switch (context) {
    case 'VERTS':
      for (const v of verts) if (v.alive) bm.killVert(v);
      break;
    case 'EDGES': {
      const ends = edges.flatMap((e) => [e.v1, e.v2]);
      for (const e of edges) if (e.alive) bm.killEdge(e);
      looseAfter(ends);
      break;
    }
    case 'EDGES_FACES':
      for (const e of edges) if (e.alive) bm.killEdge(e);
      for (const f of faces) if (f.alive) bm.killFace(f);
      break;
    case 'FACES_ONLY':
      for (const f of faces) if (f.alive) bm.killFace(f);
      break;
    case 'FACES':
    case 'FACES_KEEP_BOUNDARY': {
      const fes = faces.flatMap((f) => bm.faceEdges(f));
      const fvs = faces.flatMap((f) => f.verts);
      for (const f of faces) if (f.alive) bm.killFace(f);
      if (context === 'FACES') {
        for (const e of new Set(fes)) if (e.alive && bm.facesOfEdge(e).length === 0) bm.killLooseEdge(e);
        looseAfter([...new Set(fvs)]);
      }
      break;
    }
    case 'TAGGED_ONLY':
      for (const g of geom) {
        if (!g.alive) continue;
        if (g instanceof BMFace) bm.killFace(g);
        else if (g instanceof BMEdge) bm.killEdge(g);
        else bm.killVert(g);
      }
      break;
  }
}
