// BMesh: the editable mesh of Blender's bmesh module. Elements live in slots that are reused last-freed-first, as
// Blender's memory pools reuse them, so the order to_mesh writes follows the same rule as Blender's. Each vertex knows
// the edges and faces that use it, so what meets at an element is found without going through the whole mesh, and is
// given in the order of the slots
import { addAttribute, attributesOf, CREASE_EDGE, isOwn, SIZES, type Attribute } from './attributes';
import { attributeLayers, carriedAttributes, carriedLayers, carriedValues, groupLayer, isOfFaces, layersOf, restoreCarried, type Carried, type CarriedLayer } from './carry';
import { meanValue } from './bevel-uv';
import { UvLayer } from './columns';
import { doubleTargets } from './doubles';
import { add, angle, at, cornerWeight, cross, dot, f32, length, length32, newell, normalize, polygonNormal, scale, sub, transformPoint, zeros, type Mat4, type Vec3 } from './math';
import { copySkin, MeshData, type SkinVertex, type Standing } from './mesh';
import { shadedNormals } from './normals';
import { BpyError, unsupported } from './scene';

export class BMVert {
  readonly bm: BMesh;
  co: Vec3;
  /** As it was last worked out: the faces' normals weighted by their angles here, and nothing for a new vertex */
  normal: Vec3 = [0, 0, 0];
  select = false;
  hide = false;
  index = -1;
  alive = true;
  slot = -1;
  /** Where it was in a mesh with custom normals, which turn from there */
  from: Vec3 | undefined;
  /** What a Skin modifier on the mesh it came from says of it */
  skin: SkinVertex | undefined;
  /** What it has in the layers of the vertices while no face is there whose corners hold it */
  held: Map<string, number[]> | undefined;
  /** The edges that use it, in the order they came to it, and the faces, in no order */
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
  crease = 0;
  /** What it has in a script's attributes of the edges */
  held: Map<string, number[]> | undefined;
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
  /** How many faces were made before it */
  age = 0;
  /** The number of its first corner in the mesh it was last read from or written to; -1 for none */
  loopStart = -1;
  /** Per UV layer, two numbers per corner */
  uv = new Map<string, number[]>();
  normal: Vec3 = [0, 0, 0];
  /** The custom normals of its corners, where the mesh it came from has them */
  custom: Vec3[] | undefined;
  verts: BMVert[];
  constructor(bm: BMesh, verts: BMVert[]) {
    this.bm = bm;
    this.verts = verts;
  }
}
export type BMElem = BMVert | BMEdge | BMFace;
/** The kinds of elements by the names scripts know, which a build takes from the classes */
export const KINDS = [{ name: 'BMVert', cls: BMVert }, { name: 'BMEdge', cls: BMEdge }, { name: 'BMFace', cls: BMFace }];
export const SELECT_MODES = ['VERT', 'EDGE', 'FACE'] as const;
export type SelectMode = (typeof SELECT_MODES)[number];
/** A corner of a face, and the edge from it to the next */
export interface BMLoop {
  face: BMFace;
  i: number;
}

/** The ways from one of a face's corners to the corners before and after it */
export function cornerSides({ verts }: BMFace, i: number): [Vec3, Vec3] {
  const v = verts[i];
  const before = verts[(i + verts.length - 1) % verts.length];
  const after = verts[(i + 1) % verts.length];
  return v && before && after ? [sub(before.co, v.co), sub(after.co, v.co)] : [[0, 0, 0], [0, 0, 0]];
}

/** The angle of a face at a corner, and the face's normal */
export const cornerTurn = ({ face, i }: BMLoop): [number, Vec3] => [angle(...cornerSides(face, i)), face.normal];

/** The least cosine between the normals of a vertex and a face with which shellFactor reckons: at a face more on edge the vertex goes no further than asked */
const LEAST_COS = f32(1e-8);
/**
 * How far a vertex moves along a normal for the faces at its corners to move by 1: their mean by the angles there. With
 * no corner it is 1
 */
export function shellFactor(turns: [number, Vec3][], normal: Vec3): number {
  const parts = turns.map(([by, face]) => {
    const cos = Math.abs(dot(normal, face));
    return [by, cos < LEAST_COS ? 1 : 1 / cos];
  });
  const total = parts.reduce((sum, [a = 0]) => sum + a, 0);
  return total ? f32(parts.reduce((sum, [a = 0, d = 1]) => sum + a * d, 0) / total) : 1;
}

/** Slots reused last-freed-first; iteration goes by slot */
class Pool<T extends { alive: boolean; slot: number }> {
  private slots: (T | null)[] = [];
  private free: number[] = [];
  private listed: readonly T[] | undefined;
  /** Whether scripts can take elements by their index: since ensure_lookup_table none was made or killed */
  looked = false;
  add(e: T): T {
    e.slot = this.free.pop() ?? this.slots.length;
    this.slots[e.slot] = e;
    this.listed = undefined;
    this.looked = false;
    return e;
  }
  kill(e: T): void {
    if (!e.alive) return;
    this.slots[e.slot] = null;
    e.alive = false;
    this.free.push(e.slot);
    this.listed = undefined;
    this.looked = false;
  }
  /** The elements there are now: a list that elements made or killed later do not change */
  get all(): readonly T[] {
    return (this.listed ??= this.slots.filter((e): e is T => e !== null));
  }
  get size(): number {
    return this.slots.length - this.free.length;
  }
  /** Puts the elements it has in another order */
  arrange(order: T[]): void {
    this.slots = order;
    this.free = [];
    order.forEach((e, i) => (e.slot = i));
    this.listed = undefined;
    this.looked = false;
  }
  clear(): void {
    for (const e of this.all) e.alive = false;
    this.slots = [];
    this.free = [];
    this.listed = undefined;
    this.looked = false;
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
  private facesMade = 0;
  uvLayers: string[] = [];
  /** The color attributes, vertex groups, shape keys and a script's attributes; their values go with the corners, beside the UVs */
  carried: Carried = { colors: [], groups: [], shapes: [], attributes: [] };
  /** A script's attributes of the edges */
  edgeAttributes: Omit<Attribute, 'v'>[] = [];
  /** Whether its vertices have a layer of weights, and one of what a Skin modifier reads */
  weighted = false;
  skinned = false;
  /** Whether its edges have a layer of creases */
  creased = false;
  /** The shape key its vertices are at, when that is not the first */
  openedAt: string | undefined;
  /** What the mesh it edits had when it took from it, or last gave to it */
  opened: Standing | undefined;
  freed = false;
  /** Whether it is what edit mode edits */
  wrapped = false;
  /** The active face; one that is gone is no longer */
  active: BMFace | undefined;
  /** What is selected on its own: vertices, edges or faces */
  selectMode: SelectMode[] = ['VERT'];

  /** What each corner holds two numbers of: the UV maps, and what is carried beside them */
  get cornerLayers(): string[] {
    return [...this.uvLayers, ...layersOf(this.carried).map((l) => l.name)];
  }
  /** What a vertex has in a layer of the vertices: the mean of its corners */
  ofVert(v: BMVert, { name, start }: CarriedLayer): number[] {
    const n = v.faces.length;
    if (!n) return v.held?.get(name) ?? start(v.co);
    const corners = v.faces.map((f) => f.uv.get(name)?.slice(f.verts.indexOf(v) * 2) ?? []);
    return [0, 1].map((k) => corners.reduce((sum, c) => sum + at(c, k), 0) / n);
  }
  /** Gives a vertex the mean of what several have beside their places, each by its share */
  meanOfVerts(to: BMVert, of: BMVert[], shares: number[] = of.map(() => 1 / of.length)): void {
    for (const l of layersOf(this.carried)) if (l.domain === 'POINT') {
      const all = of.map((v) => this.ofVert(v, l));
      this.setOfVert(to, l.name, [0, 1].map((k) => all.reduce((sum, x, i) => sum + at(x, k) * at(shares, i), 0)));
    }
  }
  /** Gives an element what another of its kind has beside its place and corners */
  copyTo(to: BMElem, from: unknown): void {
    if (from instanceof BMVert || from instanceof BMEdge || from instanceof BMFace) to.hide = from.hide;
    if (to instanceof BMVert && from instanceof BMVert) {
      to.normal = [...from.normal];
      to.skin = from.skin && copySkin(from.skin);
      for (const l of layersOf(this.carried)) if (l.domain === 'POINT') this.setOfVert(to, l.name, this.ofVert(from, l));
    } else if (to instanceof BMEdge && from instanceof BMEdge) {
      to.smooth = from.smooth;
      to.seam = from.seam;
      to.crease = from.crease;
      to.held = from.held && new Map(from.held);
    } else if (to instanceof BMFace && from instanceof BMFace) {
      to.smooth = from.smooth;
      to.materialIndex = from.materialIndex;
      for (const l of this.cornerLayers) if (isOfFaces(l)) to.uv.set(l, to.verts.flatMap(() => from.uv.get(l)?.slice(0, 2) ?? [0, 0]));
    }
  }
  /** What a face has in each layer at a point of its plane, by its corners */
  within(f: BMFace, point: Vec3): Map<string, number[]> {
    const normal = this.calcNormal(f);
    const flat = (co: Vec3) => sub(co, scale(normal, dot(co, normal)));
    const shares = meanValue(Float64Array.from(f.verts.flatMap((v) => flat(v.co))), flat(point), normal);
    return new Map([...f.uv].map(([name, uv]) => [name, [0, 1].map((k) => shares.reduce((sum, w, i) => sum + w * at(uv, i * 2 + k), 0))]));
  }
  /** Adds an attribute of a script's, of zeros */
  addAttribute(a: Omit<Attribute, 'v'>): void {
    this.carried.attributes.push(a);
    this.begin(attributeLayers(a));
  }
  /** Gives every face the corners' numbers of layers just added */
  begin(names: string[]): void {
    const added = layersOf(this.carried).filter((l) => names.includes(l.name));
    for (const f of this.faces.all) for (const l of added) f.uv.set(l.name, f.verts.flatMap((v) => l.start(v.co)));
  }
  setOfVert(v: BMVert, name: string, two: number[]): void {
    if (!v.faces.length) (v.held ??= new Map()).set(name, two);
    for (const f of v.faces) f.uv.get(name)?.splice(f.verts.indexOf(v) * 2, 2, ...two);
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
   * start from the first corner instead: fromFirst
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
    f.age = this.facesMade++;
    for (const l of this.uvLayers) f.uv.set(l, zeros(verts.length * 2));
    for (const l of layersOf(this.carried)) f.uv.set(l.name, verts.flatMap((v) => (l.domain === 'POINT' ? this.ofVert(v, l) : l.start(v.co))));
    for (const v of verts) v.faces.push(f);
    f.normal = this.calcNormal(f);
    return f;
  }

  faceWithVerts(verts: BMVert[]): BMFace | undefined {
    const set = new Set(verts);
    const [first] = verts;
    return first && this.facesOfVert(first).find((f) => f.verts.length === verts.length && f.verts.every((v) => set.has(v)));
  }

  calcNormal(f: BMFace): Vec3 {
    return polygonNormal(f.verts.map((v) => v.co));
  }

  /** Numbers the elements in order, as every bmesh.ops call and every operator of edit mode leaves them */
  index(): void {
    for (const { all } of [this.verts, this.edges, this.faces]) all.forEach((x, i) => (x.index = i));
  }

  normalUpdate(): void {
    this.faces.all.forEach((f, i) => {
      f.normal = this.calcNormal(f);
      f.index = i;
    });
    for (const v of this.verts.all) this.vertNormalUpdate(v);
  }
  /** Works out a vertex's normal from its faces' normals as they are; without a face it is the direction of its place */
  vertNormalUpdate(v: BMVert): void {
    let [x, y, z] = [0, 0, 0];
    for (const { normal, verts } of v.faces) {
      const i = verts.indexOf(v);
      const [before, after] = [verts[i ? i - 1 : verts.length - 1] ?? v, verts[i + 1 === verts.length ? 0 : i + 1] ?? v];
      const w = cornerWeight(sub(before.co, v.co), sub(after.co, v.co));
      x += normal[0] * w;
      y += normal[1] * w;
      z += normal[2] * w;
    }
    const n = normalize([x, y, z]);
    v.normal = n.some(Boolean) ? [f32(n[0]), f32(n[1]), f32(n[2])] : normalize(v.co);
  }

  /** The faces that run between the edge's vertices, the oldest first */
  facesOfEdge(e: BMEdge): BMFace[] {
    return e.v1.faces
      .filter(({ verts }) => {
        const i = verts.indexOf(e.v1);
        return verts[(i + 1) % verts.length] === e.v2 || verts[(i + verts.length - 1) % verts.length] === e.v2;
      })
      .sort((a, b) => a.age - b.age);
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

  /** The loops along an edge: the newest face's first, then the others' from the oldest on, as in Blender */
  loopsOfEdge(e: BMEdge): BMLoop[] {
    const faces = this.facesOfEdge(e);
    return [...faces.slice(-1), ...faces.slice(0, -1)].map((face) => {
      const i = face.verts.indexOf(e.v1);
      return { face, i: face.verts[(i + 1) % face.verts.length] === e.v2 ? i : (i + face.verts.length - 1) % face.verts.length };
    });
  }
  /**
   * The loops at a vertex: of each of its edges, those that start there. The first is of the first face along its
   * first edge, as in Blender, and the edges follow from there on, round to the ones before
   */
  loopsOfVert(v: BMVert): BMLoop[] {
    const along = this.edgesOfVert(v).map((e) => this.loopsOfEdge(e));
    const all = along.flatMap((loops) => loops.filter(({ face, i }) => face.verts[i] === v));
    const first = all.findIndex((l) => l.face === along.find((loops) => loops.length)?.[0]?.face);
    return [...all.slice(first), ...all.slice(0, first)];
  }

  /** Takes a face from its vertices, of which one on no other keeps what its corner had */
  private leaveVerts(f: BMFace, staying?: BMVert[]): void {
    const layers = layersOf(this.carried).filter((l) => l.domain === 'POINT');
    if (layers.length) for (const v of f.verts) if (v.faces.length === 1 && !staying?.includes(v)) v.held = new Map(layers.map((l) => [l.name, this.ofVert(v, l)]));
    for (const v of f.verts) drop(v.faces, f);
  }
  killFace(f: BMFace): void {
    this.leaveVerts(f);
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
    this.leaveVerts(f, verts);
    f.verts = verts;
    f.loopStart = -1;
    f.custom = undefined;
    for (const v of verts) v.faces.push(f);
  }
  /** Gives an edge other ends */
  setEdgeVerts(e: BMEdge, v1: BMVert, v2: BMVert): void {
    const was = [e.v1, e.v2];
    for (const v of was) if (v !== v1 && v !== v2) drop(v.edges, e);
    e.v1 = v1;
    e.v2 = v2;
    for (const v of [v1, v2]) if (!was.includes(v)) v.edges.push(e);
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
    const [first, ...rest] = f.custom?.map((x) => scale(x, -1)) ?? [];
    f.custom = first && [first, ...rest.reverse()];
  }

  /** bm.to_mesh(me): indices follow the slots */
  toMesh(): MeshData {
    const m = new MeshData();
    this.index();
    const vs = this.verts.all;
    for (const v of vs) m.addVert(...v.co);
    if (this.skinned) m.skin = vs.map((v) => (v.skin ? copySkin(v.skin) : { radius: [0, 0], root: false }));
    m.select = { vert: vs.map((v) => v.select), edge: this.edges.all.map((e) => e.select), face: this.faces.all.map((f) => f.select) };
    const hidden = (all: readonly BMElem[]) => all.map((x) => x.hide);
    if ([vs, this.edges.all, this.faces.all].some((all) => hidden(all).includes(true))) m.hide = { vert: hidden(vs), edge: hidden(this.edges.all), face: hidden(this.faces.all) };
    m.activeFace = this.active?.alive ? this.active.index : -1;
    for (const e of this.edges.all) m.addEdge(e.v1.index, e.v2.index, { sharp: Number(!e.smooth), seam: Number(e.seam), crease: e.crease });
    m.uvLayers = this.cornerLayers.map((name) => new UvLayer(name));
    for (const f of this.faces.all) {
      f.loopStart = m.loopCount;
      m.addFace(f.verts.map((v) => v.index), !f.smooth, f.materialIndex);
      for (const l of m.uvLayers) l.add(...(f.uv.get(l.name) ?? zeros(f.verts.length * 2)));
    }
    if (this.faces.all.some((f) => f.custom)) {
      m.customCo = vs.flatMap((v) => v.from ?? v.co);
      const shaded = shadedNormals(Object.assign(m.copy(), { co: m.customCo }));
      m.customNormals = this.faces.all.flatMap((f) => f.custom ?? shaded.slice(f.loopStart, f.loopStart + f.verts.length)).flat();
    }
    const points = new Map(layersOf(this.carried).map((l) => [l.name, l]));
    if (points.size) restoreCarried(m, this.carried, (i, name) => {
      const [v, l] = [vs[i], points.get(name)];
      return v && l ? this.ofVert(v, l) : [0, 0];
    });
    if (this.creased) addAttribute(m, CREASE_EDGE, 'FLOAT', 'EDGE');
    for (const a of this.edgeAttributes) m.attributes.push({ ...a, v: this.edges.all.flatMap((e) => e.held?.get(a.name) ?? Array.from({ length: SIZES[a.type] }, () => 0)) });
    return m;
  }

  /** bm.from_mesh(me): appends the mesh's elements; its vertices and edges have their index in the mesh */
  fromMesh(m: MeshData): void {
    const vs: BMVert[] = [];
    this.skinned ||= m.skin !== undefined;
    this.creased ||= attributesOf(m).some((a) => a.name === CREASE_EDGE);
    this.weighted ||= m.groups.some((g) => g.w.some((w) => w >= 0));
    const custom = m.hasCustomNormals ? m.cornerNormals() : undefined;
    for (let i = 0; i < m.vertCount; i++) vs.push(this.newVert(m.vert(i)));
    vs.forEach((v, i) => {
      v.index = i;
      v.hide = m.hide?.vert[i] ?? false;
      v.select = !v.hide && (m.select?.vert[i] ?? true);
      v.skin = m.skin?.[i] && copySkin(m.skin[i]);
      if (custom) v.from = v.co;
    });
    for (const l of m.uvLayers) if (!this.uvLayers.includes(l.name)) this.uvLayers.push(l.name);
    const { colors, groups, shapes, attributes } = this.carried;
    const ofEdges = m.attributes.filter((a) => isOwn(a) && a.domain === 'EDGE');
    for (const { name, type, domain } of ofEdges) if (!this.edgeAttributes.some((a) => a.name === name)) this.edgeAttributes.push({ name, type, domain });
    for (const { name, type, domain } of carriedAttributes(m)) if (!attributes.some((a) => a.name === name)) attributes.push({ name, type, domain });
    for (const { name, type, domain } of m.colors) if (!colors.some((c) => c.name === name)) colors.push({ name, type, domain });
    // Vertex groups are told apart by their order alone
    const own = new Map(m.groups.map(({ id, name }, i) => {
      const g = (groups[i] ??= { id: groups.some((x) => x.id === id) ? Math.max(...groups.map((x) => x.id)) + 1 : id, name: groups.some((x) => x.name === name) ? undefined : name });
      return [groupLayer({ id, name }), groupLayer(g)];
    }));
    for (const { co: _co, ...k } of m.shapes) if (!shapes.some((x) => x.name === k.name)) shapes.push(k);
    const layers = [...m.uvLayers, ...carriedLayers(m).map(({ name, uv }) => ({ name: own.get(name) ?? name, uv }))];
    for (let e = 0; e < m.edges.length / 2; e++) {
      const a = vs[at(m.edges, e * 2)];
      const b = vs[at(m.edges, e * 2 + 1)];
      if (!a || !b) continue;
      const edge = this.newEdge(a, b, false);
      edge.index = e;
      edge.smooth = !m.sharpEdge[e];
      edge.seam = m.seam[e] === 1;
      edge.crease = at(m.crease, e);
      edge.hide = m.hide?.edge[e] ?? false;
      edge.select = !edge.hide && (m.select?.edge[e] ?? true);
      if (ofEdges.length) edge.held = new Map(ofEdges.map(({ name, type, v }) => [name, v.slice(e * SIZES[type], (e + 1) * SIZES[type])]));
    }
    for (let f = 0; f < m.faceCount; f++) {
      const face = this.newFace(m.faceVerts(f).map((i) => vs[i]).filter((v): v is BMVert => v !== undefined), false);
      face.index = this.faces.size - 1;
      face.smooth = !m.sharpFace[f];
      face.hide = m.hide?.face[f] ?? false;
      face.select = !face.hide && (m.select?.face[f] ?? true);
      face.materialIndex = at(m.materialIndex, f);
      if (f === m.activeFace) this.active = face;
      const s = at(m.loopStart, f);
      face.loopStart = s;
      face.custom = custom?.slice(s, s + face.verts.length);
      for (const l of layers) face.uv.set(l.name, [...l.uv.subarray(s * 2, (s + at(m.loopTotal, f)) * 2)]);
    }
    // A selected face or edge selects what it is made of
    if (m.select) {
      for (const f of this.faces.all) if (f.select) for (const e of this.faceEdges(f)) e.select = true;
      for (const e of this.edges.all) if (e.select) for (const v of [e.v1, e.v2]) v.select = !v.hide;
    }
    const loose = vs.filter((v) => !v.faces.length);
    if (loose.length) for (const { name, domain, v: values } of carriedValues(m)) if (domain === 'POINT') for (const v of loose) this.setOfVert(v, own.get(name) ?? name, values.slice(v.index * 2, v.index * 2 + 2));
    for (const v of vs) this.vertNormalUpdate(v);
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
  }
}

/** The faces linked across edges, each with whether it is wound against the first of its island. An edge of three faces or more links none */
function islands(bm: BMesh): Map<BMFace, boolean>[] {
  const left = new Set(bm.faces.all);
  const out: Map<BMFace, boolean>[] = [];
  for (const start of left) {
    left.delete(start);
    const island = new Map([[start, false]]);
    // A map gives what is added while it is gone through too
    for (const [f, against] of island) {
      f.verts.forEach((v, i) => {
        const w = f.verts[(i + 1) % f.verts.length];
        const e = w && bm.edgeBetween(v, w);
        const beside = e ? bm.facesOfEdge(e) : [];
        for (const g of beside) if (beside.length === 2 && left.delete(g)) island.set(g, (g.verts[(g.verts.indexOf(v) + 1) % g.verts.length] === w) !== against);
      });
    }
    out.push(island);
  }
  return out;
}

/**
 * recalc_face_normals: the faces of each island turned to agree with their neighbours, and the island to face the way it
 * does in Blender. Faces that are not given count for that too, but stay as they are
 */
export function recalcFaceNormals(bm: BMesh, faces: BMFace[]): void {
  const given = new Set(faces);
  for (const island of islands(bm)) {
    const turning = [...island].filter(([f]) => given.has(f));
    if (!turning.length) continue;
    const outward = facesOut(bm, island);
    for (const [f, against] of turning) if (against === outward) bm.reverseFace(f);
  }
}

/** The least slope that says which way a surface faces, the rest is rounding */
const LEVEL = 1e-6;

/**
 * Whether an island whose faces are turned to agree with its first one faces outward: at the vertex farthest out, where the
 * surface can only bend back, by the edge most level there and the steeper corner beside it
 */
function facesOut(bm: BMesh, island: Map<BMFace, boolean>): boolean {
  const faces = [...island.keys()].map((f) => ({ f, area: faceArea(f), center: edgeWeightedCenter(f) }));
  const total = faces.reduce((sum, { area }) => sum + area, 0);
  // The middle of the island, over the number of its faces: large open meshes face away from the origin, as they do in Blender
  const middle = scale(faces.map(({ area, center }) => scale(center, area)).reduce(add), 1 / (total * faces.length || 1));
  const outmost = highest([...island.keys()].flatMap((f) => f.verts), (v) => length(sub(v.co, middle)));
  if (!outmost) return true;
  const { co } = outmost;
  const out = normalize(sub(co, middle));
  const beside = (e: BMEdge): BMFace[] => bm.facesOfEdge(e).filter((f) => island.has(f));
  const level = highest(outmost.edges.filter((e) => beside(e).length), (e) => -Math.abs(dot(normalize(sub(e.other(outmost).co, co)), out)));
  const slopes = (level ? beside(level) : []).map((f) => {
    const i = f.verts.indexOf(outmost);
    const [before, after] = [f.verts.at(i - 1), f.verts[(i + 1) % f.verts.length]];
    const turn = before && after ? normalize(cross(sub(co, before.co), sub(after.co, co))) : f.normal;
    // A corner with an edge of no length has no turn; a hollow one turns against the normal its face holds, also an old one
    const corner = turn.some(Boolean) ? turn : bm.calcNormal(f);
    return dot(corner, out) * (dot(corner, f.normal) < 0 ? -1 : 1) * (island.get(f) ? -1 : 1);
  });
  const slope = highest(slopes, Math.abs) ?? 0;
  // A flat island goes by its face farthest out, so a flat face alone stays
  const farthest = highest(faces, ({ center }) => length(sub(center, middle)))?.f;
  return Math.abs(slope) < LEVEL ? !(farthest && island.get(farthest)) : slope > 0;
}

/** The first of the items with the most of something */
function highest<T>(items: T[], of: (x: T) => number): T | undefined {
  let [most, found]: [number, T | undefined] = [-Infinity, undefined];
  for (const x of items) {
    const much = of(x);
    if (much > most) [most, found] = [much, x];
  }
  return found;
}

/** The mean of a face's corners, each weighted by the length of its two edges */
export function edgeWeightedCenter(f: BMFace): Vec3 {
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

export function faceCenter({ verts }: BMFace): Vec3 {
  const [x, y, z] = verts.reduce<Vec3>((c, { co }) => [f32(c[0] + co[0]), f32(c[1] + co[1]), f32(c[2] + co[2])], [0, 0, 0]);
  const part = f32(1 / verts.length);
  return [f32(x * part), f32(y * part), f32(z * part)];
}
/** Newell's sum from the second corner on, as Blender takes a BMesh's */
export const faceArea = ({ verts: [first, ...rest] }: BMFace): number => (first ? length32(newell([...rest, first].map((v) => v.co))) / 2 : 0);

/** remove_doubles: faces left with fewer than three corners go, and edges that collapse. centered as weldVerts has it */
export function removeDoubles(bm: BMesh, verts: BMVert[], dist: number, centered = false): void {
  const target = new Map<BMVert, BMVert>();
  for (const [i, j] of doubleTargets(verts.map((v) => v.co), dist)) {
    const v = verts[i];
    const into = verts[j];
    if (v && into) target.set(v, into);
  }
  if (target.size) weldVerts(bm, target, centered);
}

/** bmesh.ops.weld_verts: each vertex into its target; centered, what stays moves to the middle of what it took in */
export function weldVerts(bm: BMesh, target: Map<BMVert, BMVert>, centered: boolean): void {
  if ([...target.values()].some((v) => target.has(v))) throw unsupported('bmesh.ops.weld_verts into a vertex that is welded itself', 'Give each vertex that goes the one that stays.');
  if (centered) {
    for (const into of new Set(target.values())) {
      const all = [into, ...[...target].flatMap(([v, t]) => (t === into ? [v] : []))];
      const middle = scale(all.map((v) => v.co).reduce(add), 1 / all.length);
      into.co = [f32(middle[0]), f32(middle[1]), f32(middle[2])];
    }
  }
  weld(bm, target);
}

/** Welds each vertex of the map into its target. Edges at a welded vertex are made anew, after all others */
export function weld(bm: BMesh, target: Map<BMVert, BMVert>): void {
  const map = (v: BMVert) => target.get(v) ?? v;
  // One that others are welded into keeps what it has, whatever corners it takes over
  const points = layersOf(bm.carried).filter((l) => l.domain === 'POINT');
  const kept = points.length ? new Map([...new Set(target.values())].map((v) => [v, points.map((l) => bm.ofVert(v, l))])) : undefined;
  for (const e of bm.edges.all) {
    if (!target.has(e.v1) && !target.has(e.v2)) continue;
    const a = map(e.v1);
    const b = map(e.v2);
    if (a === b) continue;
    const have = bm.edgeBetween(a, b);
    if (have) {
      // Sharp where both are, and a seam where either is
      have.smooth ||= e.smooth;
      have.seam ||= e.seam;
      continue;
    }
    const made = bm.newEdge(a, b);
    bm.copyTo(made, e);
    made.select = e.select;
  }
  for (const f of bm.faces.all) {
    if (!f.verts.some((v) => target.has(v))) continue;
    // Of corners that become one, the last around the face gives its UVs
    const uvKeep = f.verts.flatMap((v, i) => (map(v) === map(f.verts[(i + 1) % f.verts.length] ?? v) ? [] : [i]));
    const vs = uvKeep.flatMap((i) => f.verts[i] ?? []).map(map);
    const same = vs.length > 2 ? bm.faceWithVerts(vs) : undefined;
    if (same) same.smooth ||= f.smooth;
    if (same || vs.length < 3 || new Set(vs).size !== vs.length) {
      bm.killFace(f);
      continue;
    }
    const { custom } = f;
    bm.setFaceVerts(f, vs);
    f.custom = custom && uvKeep.flatMap((i) => custom.slice(i, i + 1));
    for (const [k, uv] of f.uv) f.uv.set(k, uvKeep.flatMap((i) => [at(uv, i * 2), at(uv, i * 2 + 1)]));
  }
  for (const [v, into] of target) into.select ||= v.select;
  for (const v of [...target.keys()].sort(bySlot)) bm.killVert(v);
  if (kept) for (const [v, values] of kept) points.forEach((l, i) => bm.setOfVert(v, l.name, values[i] ?? [0, 0]));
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
