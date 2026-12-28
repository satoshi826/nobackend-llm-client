// A mesh as Blender keeps one: vertices, edges, and faces (polygons) as runs of corners (loops), with the face
// attributes the survey's scripts touch (sharp_face, material_index) and UV maps on the corners
import { domainSize, fitted, isOwn, kept, SIZES, type Attribute } from './attributes';
import type { ColorAttribute } from './colors';
import { Column, FLAGS, FLOATS, INTS, UvLayer } from './columns';
import { add, angle32, at, cornerWeight, cross32, det3, dot32, f32, f32v, normalize, normalMatrix, newell, over32, polygonCenter, polygonNormal, scale, sub, sub32, transformDir, transformPoint, unit32, type Mat4, type Vec3 } from './math';
import { customNormals, shadedNormals } from './normals';
import { EdgeMap, Edges } from './rows';
import type { Material } from './scene';
import type { ShapeKey } from './shapes';

const together = (a: Float32Array, b: Float32Array): Float32Array => {
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};
const ofEdges = (me: MeshData): Attribute[] => me.attributes.filter((a) => a.domain === 'EDGE' && isOwn(a));
/** Of rows of numbers one after the other, those with these numbers */
const picked = (row: ArrayLike<number>, size: number, kept: number[]): number[] => kept.flatMap((i) => Array.from({ length: size }, (_, k) => at(row, i * size + k)));
/** 1 for each that is so */
function flagged(v: ArrayLike<number | boolean>): ArrayLike<number> {
  if (v instanceof Uint8Array) return v;
  const flags = new Uint8Array(v.length);
  for (let i = 0; i < flags.length; i++) flags[i] = Number(v[i]);
  return flags;
}
/** The normal of a face that shading goes by: Newell's sum for every face, up for one without area */
function shadedNormal(points: Vec3[]): Vec3 {
  const n = unit32(newell(points));
  return n.some(Boolean) ? n : [0, 0, 1];
}
/** How much a corner of a face weighs in its vertex's normal, by the angle between its two edges */
function weightAt(points: Vec3[], i: number): number {
  const v = points[i] ?? [0, 0, 0];
  return cornerWeight(sub(points[i ? i - 1 : points.length - 1] ?? v, v), sub(points[i + 1 === points.length ? 0 : i + 1] ?? v, v));
}

/** How much each vertex belongs to a group: the bone of its name moves it, and a modifier that names it acts on it, as much */
export interface VertexGroup {
  /** Its own in the mesh for good: what refers to it goes on doing so when it is renamed or another is removed */
  id: number;
  /** None while there are only weights for it: a script may give them by index before it makes the group. Those come last */
  name?: string;
  /** From 0 to 1 per vertex, or -1 for one that is not in it */
  w: number[];
  locked?: boolean;
}

export interface SkinVertex {
  radius: [number, number];
  root: boolean;
}
export const copySkin = (v: SkinVertex): SkinVertex => ({ radius: [...v.radius], root: v.root });

/** What an edge has beside its ends */
export interface EdgeMark {
  sharp: number;
  seam: number;
  crease: number;
  /** The edges whose mean it has in a script's attributes; without them they are 0 */
  like?: { me: MeshData; of: number[] } | undefined;
}
export const UNMARKED: EdgeMark = { sharp: 0, seam: 0, crease: 0 };

/** Where the vertices of a mesh stand and what is selected of it, at one time */
export type Standing = { co: Float32Array } & Pick<MeshData, 'select'>;

/** What is so of the vertices, edges and faces of a mesh, one by one */
export interface Flags {
  vert: boolean[];
  edge: boolean[];
  face: boolean[];
}
const copyFlags = ({ vert, edge, face }: Flags): Flags => ({ vert: [...vert], edge: [...edge], face: [...face] });
export class MeshData {
  readonly columns = {
    co: new Column(FLOATS),
    edges: new Column(INTS),
    loopStart: new Column(INTS),
    loopTotal: new Column(INTS),
    loopVert: new Column(INTS),
    materialIndex: new Column(INTS),
    sharpFace: new Column(FLAGS),
    sharpEdge: new Column(FLAGS),
    seam: new Column(FLAGS),
    crease: new Column(FLOATS)
  };
  uvLayers: UvLayer[] = [];
  activeUv = 0;
  /** The one renders, bakes and textures take when none is named; -1 for none */
  renderUv = 0;
  colors: ColorAttribute[] = [];
  activeColor = 0;
  renderColor = 0;
  /** What a script keeps on the elements under a name */
  attributes: Attribute[] = [];
  /** The name of the one a script made active */
  activeAttribute = '';
  groups: VertexGroup[] = [];
  /** The id of the active group */
  activeGroup = 0;
  /** Its shape keys; the vertices stand at the first */
  shapes: ShapeKey[] = [];
  /** How thick the Skin modifier makes the mesh at each vertex, and whether it starts there; none: no such modifier */
  skin: SkinVertex[] | undefined;
  /** Custom normals, three numbers per corner (an imported mesh has them), and where the vertices were when they were given; empty when there are none */
  customNormals: number[] = [];
  customCo: number[] = [];
  /** The material slots a modifier gave the evaluated mesh, in place of the object's */
  slots: (Material | null)[] | undefined;
  /** What is selected, per vertex, edge and face; none: all of it, as a new primitive has it */
  select: Flags | undefined;
  /** What is hidden in edit mode, in the same way; none: nothing */
  hide: Flags | undefined;
  /** The index of the active face, -1 for none */
  activeFace = -1;

  /** x, y, z per vertex */
  get co(): Float32Array {
    return this.columns.co.data;
  }
  set co(v: ArrayLike<number>) {
    this.columns.co.set(v);
  }
  /** Two vertex indices per edge */
  get edges(): Int32Array {
    return this.columns.edges.data;
  }
  set edges(v: ArrayLike<number>) {
    this.columns.edges.set(v);
    this.fitEdges();
  }
  /** Every edge has a number in the columns of the edges */
  private fitEdges(): void {
    this.columns.sharpEdge.fit(this.edges.length / 2);
    this.columns.seam.fit(this.edges.length / 2);
    this.columns.crease.fit(this.edges.length / 2);
  }
  /** The first corner of each face, and how many it has */
  get loopStart(): Int32Array {
    return this.columns.loopStart.data;
  }
  set loopStart(v: ArrayLike<number>) {
    this.columns.loopStart.set(v);
  }
  get loopTotal(): Int32Array {
    return this.columns.loopTotal.data;
  }
  set loopTotal(v: ArrayLike<number>) {
    this.columns.loopTotal.set(v);
  }
  /** The vertex of each corner */
  get loopVert(): Int32Array {
    return this.columns.loopVert.data;
  }
  set loopVert(v: ArrayLike<number>) {
    this.columns.loopVert.set(v);
  }
  /** Per face */
  get materialIndex(): Int32Array {
    return this.columns.materialIndex.data;
  }
  set materialIndex(v: ArrayLike<number>) {
    this.columns.materialIndex.set(v);
  }
  /** Per face, 1 for flat shading (Blender's sharp_face): a face without it is smooth */
  get sharpFace(): Uint8Array {
    return this.columns.sharpFace.data;
  }
  set sharpFace(v: ArrayLike<number | boolean>) {
    this.columns.sharpFace.set(flagged(v));
  }
  /** Per edge, 1 for one marked sharp */
  get sharpEdge(): Uint8Array {
    return this.columns.sharpEdge.data;
  }
  set sharpEdge(v: ArrayLike<number | boolean>) {
    this.columns.sharpEdge.set(flagged(v));
  }
  /** Per edge, 1 for one along which a UV map may part */
  get seam(): Uint8Array {
    return this.columns.seam.data;
  }
  set seam(v: ArrayLike<number | boolean>) {
    this.columns.seam.set(flagged(v));
  }
  /** Per edge, how far Subdivision Surface leaves it sharp, from 0 to 1 */
  get crease(): Float32Array {
    return this.columns.crease.data;
  }
  set crease(v: ArrayLike<number>) {
    this.columns.crease.set(v);
  }

  get vertCount(): number {
    return this.co.length / 3;
  }
  get faceCount(): number {
    return this.loopStart.length;
  }
  get loopCount(): number {
    return this.loopVert.length;
  }
  vert(i: number): Vec3 {
    const { co } = this;
    return [co[i * 3] ?? 0, co[i * 3 + 1] ?? 0, co[i * 3 + 2] ?? 0];
  }
  setVert(i: number, v: Vec3): void {
    this.co.set(v, i * 3);
  }
  faceVerts(f: number): number[] {
    const s = at(this.loopStart, f);
    const n = at(this.loopTotal, f);
    const from = this.loopVert;
    // Written out: Array.from is several times slower on a typed array
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(from[s + i] ?? 0);
    return out;
  }
  /** The corner a face has at one of its vertices */
  cornerAt(f: number, v: number): number {
    return this.loopVert.indexOf(v, at(this.loopStart, f));
  }
  addVert(x: number, y: number, z: number): void {
    this.columns.co.add([x, y, z]);
  }
  /** A vertex as it is in another mesh, with its attributes */
  keepVert(me: MeshData, v: number): void {
    this.addVert(...me.vert(v));
    for (const a of me.attributes) if (a.domain === 'POINT' && isOwn(a)) this.take(a, this.vertCount - 1, (k) => at(a.v, v * SIZES[a.type] + k));
  }
  /** Gives an element a value of an attribute, which is made where it is missing, with zeros on the elements before */
  private take({ name, type, domain }: Omit<Attribute, 'v'>, i: number, value: (k: number) => number): void {
    let own = this.attributes.find((a) => a.name === name && a.type === type && a.domain === domain);
    if (!own) this.attributes.push((own = { name, type, domain, v: [] }));
    const size = SIZES[type];
    while (own.v.length < i * size) own.v.push(0);
    for (let k = 0; k < size; k++) own.v[i * size + k] = value(k);
  }
  addEdge(a: number, b: number, { sharp, seam, crease, like }: EdgeMark = UNMARKED): void {
    this.columns.edges.add([a, b]);
    this.columns.sharpEdge.add([sharp]);
    this.columns.seam.add([seam]);
    this.columns.crease.add([crease]);
    if (like) this.liken(this.sharpEdge.length - 1, like);
  }
  /** Gives an edge the mean of others in a script's attributes */
  private liken(e: number, like: NonNullable<EdgeMark['like']>): void {
    for (const a of ofEdges(like.me)) this.take(a, e, (k) => kept(a.type, like.of.reduce((sum, x) => sum + at(a.v, x * SIZES[a.type] + k), 0) / like.of.length));
  }
  /** A face on vertices that are there; the caller gives its corners their UVs */
  addFace(verts: ArrayLike<number>, sharp: number | boolean = false, material = 0): void {
    this.columns.loopStart.add([this.loopCount]);
    this.columns.loopTotal.add([verts.length]);
    this.columns.loopVert.add(verts);
    this.columns.materialIndex.add([material]);
    this.columns.sharpFace.add([Number(sharp)]);
  }

  copy(): MeshData {
    const m = new MeshData();
    m.co = this.co;
    m.edges = this.edges;
    m.loopStart = this.loopStart;
    m.loopTotal = this.loopTotal;
    m.loopVert = this.loopVert;
    m.sharpFace = this.sharpFace;
    m.materialIndex = this.materialIndex;
    m.sharpEdge = this.sharpEdge;
    m.seam = this.seam;
    m.crease = this.crease;
    m.uvLayers = this.uvLayers.map((l) => new UvLayer(l.name, l.uv));
    m.activeUv = this.activeUv;
    m.renderUv = this.renderUv;
    m.colors = this.colors.map((c) => ({ ...c, v: [...c.v] }));
    m.attributes = this.attributes.map((a) => ({ ...a, v: [...a.v] }));
    m.activeAttribute = this.activeAttribute;
    m.activeColor = this.activeColor;
    m.renderColor = this.renderColor;
    m.groups = this.groups.map((g) => ({ ...g, w: [...g.w] }));
    m.activeGroup = this.activeGroup;
    m.shapes = this.shapes.map((k) => ({ ...k, co: k.co.slice() }));
    m.skin = this.skin?.map(copySkin);
    m.customNormals = [...this.customNormals];
    m.customCo = [...this.customCo];
    m.activeFace = this.activeFace;
    m.select = this.select && copyFlags(this.select);
    m.hide = this.hide && copyFlags(this.hide);
    return m;
  }

  /** The same said of every vertex, edge and face */
  flags(on: boolean): Flags {
    const all = (length: number) => Array.from({ length }, () => on);
    return { vert: all(this.vertCount), edge: all(this.edges.length / 2), face: all(this.faceCount) };
  }

  deselect(): void {
    this.select = this.flags(false);
  }

  /** Adds faces, each a list of vertex indices; their attributes start as Blender's (smooth, material 0) */
  addFaces(faces: ArrayLike<number>[]): void {
    for (const f of faces) this.addFace(f);
    for (const l of this.uvLayers) l.column.fit(this.loopCount * 2);
    this.fitAttributes();
  }

  /** Gives the vertices and corners added to the mesh zeros in every attribute and one place in every shape key, and puts them in no group, as Blender does */
  fitAttributes(): void {
    for (const g of this.groups) while (g.w.length < this.vertCount) g.w.push(-1);
    for (const k of this.shapes) if (k.co.length < this.co.length) k.co = together(k.co, this.co.subarray(k.co.length));
    while (this.skin && this.skin.length < this.vertCount) this.skin.push({ radius: [0, 0], root: false });
    for (const c of this.colors) while (c.v.length < (c.domain === 'POINT' ? this.vertCount : this.loopCount) * 4) c.v.push(0);
    fitted(this);
  }

  /** A new vertex group: with the weights given for it before it was there, or no vertex in it */
  addGroup(name: string): VertexGroup {
    const given = this.groups.find((x) => x.name === undefined);
    if (given) return Object.assign(given, { name });
    const g = { id: Math.max(0, ...this.groups.map((x) => x.id)) + 1, name, w: Array.from({ length: this.vertCount }, () => -1) };
    this.groups.push(g);
    return g;
  }

  /** Leaves these of its edges, with what they have */
  leaveEdges(kept: number[]): void {
    const of = (row: ArrayLike<number>, size: number) => picked(row, size, kept);
    const [sharp, seam, crease] = [of(this.sharpEdge, 1), of(this.seam, 1), of(this.crease, 1)];
    for (const a of ofEdges(this)) a.v = of(a.v, SIZES[a.type]);
    for (const flags of [this.select, this.hide]) if (flags) flags.edge = kept.map((e) => !!flags.edge[e]);
    this.edges = of(this.edges, 2);
    [this.sharpEdge, this.seam, this.crease] = [sharp, seam, crease];
  }

  /** Leaves these of its faces, with what they and their corners have; its edges and vertices stay */
  leaveFaces(kept: number[]): void {
    const corners = kept.flatMap((f) => Array.from({ length: at(this.loopTotal, f) }, (_, k) => at(this.loopStart, f) + k));
    for (const a of this.attributes) if (isOwn(a) && (a.domain === 'FACE' || a.domain === 'CORNER')) a.v = picked(a.v, SIZES[a.type], a.domain === 'FACE' ? kept : corners);
    for (const c of this.colors) if (c.domain === 'CORNER') c.v = picked(c.v, 4, corners);
    for (const l of this.uvLayers) l.uv = Float32Array.from(picked(l.uv, 2, corners));
    if (this.customNormals.length) this.customNormals = picked(this.customNormals, 3, corners);
    for (const flags of [this.select, this.hide]) if (flags) flags.face = kept.map((f) => !!flags.face[f]);
    this.activeFace = Math.max(0, kept.indexOf(this.activeFace));
    const [verts, totals] = [picked(this.loopVert, 1, corners), picked(this.loopTotal, 1, kept)];
    [this.materialIndex, this.sharpFace] = [picked(this.materialIndex, 1, kept), picked(this.sharpFace, 1, kept)];
    let start = 0;
    this.loopStart = totals.map((n) => (start += n) - n);
    [this.loopTotal, this.loopVert] = [totals, verts];
  }

  /** Leaves each edge there once, the first of those between the same two vertices */
  private dropDoubleEdges(): void {
    const { edges } = this;
    const seen = new Edges(edges.length / 2);
    const kept = Array.from({ length: edges.length / 2 }, (_, e) => e).filter((e) => {
      const { count } = seen;
      return seen.of(at(edges, e * 2), at(edges, e * 2 + 1)) === count;
    });
    this.leaveEdges(kept);
  }

  /** The edges the faces need that are not there yet, added after the existing ones, and gives how many; of those there twice one stays (Mesh.update(calc_edges=True)) */
  calcEdges(): number {
    const { edges, loopVert, loopStart, loopTotal } = this;
    const have = new Edges(edges.length / 2 + loopVert.length / 2);
    for (let e = 0; e < edges.length; e += 2) have.of(edges[e] ?? 0, edges[e + 1] ?? 0);
    if (have.count < edges.length / 2) {
      this.dropDoubleEdges();
      return this.calcEdges();
    }
    const added: number[] = [];
    for (let f = 0; f < loopStart.length; f++) {
      const s = loopStart[f] ?? 0;
      const end = s + (loopTotal[f] ?? 0);
      for (let l = s; l < end; l++) {
        const a = loopVert[l === s ? end - 1 : l - 1] ?? 0;
        const b = loopVert[l] ?? 0;
        const { count } = have;
        // Blender's mesh edges run from the lower vertex index to the higher
        if (have.of(a, b) === count) added.push(Math.min(a, b), Math.max(a, b));
      }
    }
    this.columns.edges.add(added);
    this.fitEdges();
    return added.length / 2;
  }

  /** Whether its edges have values in a script's attributes */
  get held(): boolean {
    return ofEdges(this).length > 0;
  }
  markOf(e: number): EdgeMark {
    return { sharp: at(this.sharpEdge, e), seam: at(this.seam, e), crease: at(this.crease, e), like: this.held ? { me: this, of: [e] } : undefined };
  }
  /** What one edge has that several become: their mean, and a flag if any has it */
  markOfAll(of: number[]): EdgeMark {
    const [first = 0, ...more] = of;
    if (!more.length) return this.markOf(first);
    const any = (flags: Uint8Array): number => Number(of.some((e) => flags[e]));
    return { sharp: any(this.sharpEdge), seam: any(this.seam), crease: f32(of.reduce((sum, e) => sum + at(this.crease, e), 0) / of.length), like: this.held ? { me: this, of } : undefined };
  }
  /** Whether any edge has more than its ends */
  get marked(): boolean {
    return this.held || this.sharpEdge.some(Boolean) || this.seam.some(Boolean) || this.crease.some(Boolean);
  }
  /** The edges that have more than their ends */
  edgeMarks(): EdgeMap<EdgeMark> {
    const marks = new EdgeMap<EdgeMark>();
    const { edges, sharpEdge, seam, crease, held } = this;
    for (let e = 0; e < sharpEdge.length; e++) if (held || sharpEdge[e] || seam[e] || crease[e]) marks.set(edges[e * 2] ?? 0, edges[e * 2 + 1] ?? 0, this.markOf(e));
    return marks;
  }
  /** Marks each edge as it says of its two vertices, if it does */
  markEdges(of: (a: number, b: number) => EdgeMark | undefined): void {
    const { edges } = this;
    for (let e = 0; e < edges.length / 2; e++) {
      const mark = of(edges[e * 2] ?? 0, edges[e * 2 + 1] ?? 0);
      if (mark) this.markEdge(e, mark);
    }
  }
  markEdge(e: number, { sharp, seam, crease, like }: EdgeMark): void {
    [this.sharpEdge[e], this.seam[e], this.crease[e]] = [sharp, seam, crease];
    if (like) this.liken(e, like);
  }
  /** Takes over all edges of a mesh whose vertices it has, with what they have */
  keepEdges(me: MeshData): void {
    const { edges, sharpEdge, seam, crease } = me;
    Object.assign(this, { edges, sharpEdge, seam, crease });
    for (const a of ofEdges(me)) this.attributes.push({ ...a, v: [...a.v] });
  }
  /** Takes its edges away, with all they have */
  dropEdges(): void {
    this.edges = this.sharpEdge = this.seam = this.crease = [];
    for (const a of ofEdges(this)) a.v = [];
  }
  /** The numbers of the edges */
  edgeNumbers(): EdgeMap<number> {
    const { edges } = this;
    const numbers = new EdgeMap<number>(edges.length / 2);
    for (let e = 0; e < edges.length / 2; e++) numbers.set(edges[e * 2] ?? 0, edges[e * 2 + 1] ?? 0, e);
    return numbers;
  }
  /** The edge from each corner to the next of its face; -1 where the mesh does not have it yet */
  cornerEdges(): Int32Array {
    const { loopVert, loopStart, loopTotal } = this;
    const numbers = this.edgeNumbers();
    const out = new Int32Array(loopVert.length);
    for (let f = 0; f < loopStart.length; f++) {
      const s = loopStart[f] ?? 0;
      const end = s + (loopTotal[f] ?? 0);
      for (let l = s; l < end; l++) out[l] = numbers.get(loopVert[l] ?? 0, loopVert[l + 1 === end ? s : l + 1] ?? 0) ?? -1;
    }
    return out;
  }

  /** The face of each corner */
  loopFaces(): Int32Array {
    const faces = new Int32Array(this.loopCount);
    this.loopStart.forEach((s, f) => faces.fill(f, s, s + at(this.loopTotal, f)));
    return faces;
  }
  /** Where a face's corners are */
  facePoints(f: number): Vec3[] {
    const { co, loopVert } = this;
    const s = at(this.loopStart, f);
    const n = at(this.loopTotal, f);
    const out: Vec3[] = [];
    for (let l = s; l < s + n; l++) {
      const v = (loopVert[l] ?? 0) * 3;
      out.push([co[v] ?? 0, co[v + 1] ?? 0, co[v + 2] ?? 0]);
    }
    return out;
  }
  /** The normal of one face asked for alone, which rounds otherwise than those of all: a triangle's is over its length, not times one over it as in a bmesh */
  faceNormal(f: number): Vec3 {
    const points = this.facePoints(f);
    const [a, b, c] = points;
    return points.length === 3 && a && b && c ? over32(cross32(sub32(a, b), sub32(b, c))) : polygonNormal(points);
  }
  /** The normals that angles between faces go by: each face's alone, up for one without area */
  faceNormalsAlone(): Vec3[] {
    return Array.from({ length: this.faceCount }, (_, f): Vec3 => {
      const n = this.faceNormal(f);
      return n.some(Boolean) ? n : [0, 0, 1];
    });
  }
  faceNormals(): Vec3[] {
    return Array.from({ length: this.faceCount }, (_, f) => shadedNormal(this.facePoints(f)));
  }
  faceCenter(f: number): Vec3 {
    return polygonCenter(this.facePoints(f));
  }

  /** Each vertex's normal: its faces' normals, or the custom ones of its corners unless the plain ones are asked for, weighted by the angles there */
  vertexNormals(plain = false): Vec3[] {
    const { loopStart, loopVert, vertCount } = this;
    const sum = new Float32Array(vertCount * 3);
    const used = new Uint8Array(vertCount);
    const own = !plain && this.hasCustomNormals ? customNormals(this) : undefined;
    for (let f = 0; f < loopStart.length; f++) {
      const points = this.facePoints(f);
      const faceNormal = shadedNormal(points);
      const s = loopStart[f] ?? 0;
      for (let i = 0; i < points.length; i++) {
        const v = loopVert[s + i] ?? 0;
        const w = weightAt(points, i);
        const n = own?.[s + i] ?? faceNormal;
        for (let k = 0; k < 3; k++) sum[v * 3 + k] = (sum[v * 3 + k] ?? 0) + f32((n[k] ?? 0) * w);
        used[v] = 1;
      }
    }
    // A vertex with no face takes its position's direction, as Blender does
    return Array.from({ length: vertCount }, (_, v) => over32(used[v] ? [sum[v * 3] ?? 0, sum[v * 3 + 1] ?? 0, sum[v * 3 + 2] ?? 0] : this.vert(v)));
  }

  /** The corners at each vertex, two numbers for each: a face and which of its corners */
  vertexCorners(): number[][] {
    const found: number[][] = Array.from({ length: this.vertCount }, () => []);
    for (let f = 0; f < this.faceCount; f++) this.faceVerts(f).forEach((v, i) => found[v]?.push(f, i));
    return found;
  }
  /** One of vertexNormals, by the corners at the vertex, in a mesh without custom normals */
  vertexNormal(v: number, corners: number[] = []): Vec3 {
    let sum: Vec3 = [0, 0, 0];
    for (let k = 0; k < corners.length; k += 2) {
      const points = this.facePoints(at(corners, k));
      sum = f32v(add(sum, f32v(scale(shadedNormal(points), weightAt(points, at(corners, k + 1))))));
    }
    return over32(corners.length ? sum : this.vert(v));
  }

  /** The normal of each corner: the custom ones, or those of the shading */
  cornerNormals(): Vec3[] {
    if (this.hasCustomNormals) return customNormals(this);
    if (this.sharpFace.some(Boolean) || this.sharpEdge.some(Boolean)) return shadedNormals(this);
    const vn = this.vertexNormals();
    return Array.from(this.loopVert, (v) => vn[v] ?? [0, 0, 1]);
  }
  get hasCustomNormals(): boolean {
    return this.loopCount > 0 && this.customNormals.length === this.loopCount * 3;
  }
  /** Gives the corners normals of their own, where the vertices are now */
  setNormals(normals: Vec3[]): void {
    this.customNormals = normals.flatMap((n) => n.map(f32));
    this.customCo = [...this.co];
  }

  /**
   * Smooths all faces and marks the edges sharp whose first two faces meet at more than an angle; edges marked before
   * keep their mark when asked. No angle at all is flat shading
   */
  sharpenByAngle(angle: number, keep = false): void {
    this.sharpFace.fill(Number(angle <= 0));
    if (!keep) this.sharpEdge.fill(0);
    if (angle <= 0 || angle >= f32(Math.PI)) return;
    const limit = f32(Math.cos(angle));
    const normals = this.faceNormals();
    this.facesByEdge().forEach(([f, g], e) => {
      if (f !== undefined && g !== undefined && dot32(normals[f] ?? [0, 0, 0], normals[g] ?? [0, 0, 0]) < limit) this.sharpEdge[e] = 1;
    });
  }

  /** What Blender's Smooth by Angle modifier makes of the shading: sharp are the edges past the angle, those marked sharp and those of flat faces */
  smoothByAngle(angle: number): void {
    const normals = this.faceNormalsAlone();
    this.facesByEdge().forEach((faces, e) => {
      const [f, g] = faces;
      if (faces.some((x) => this.sharpFace[x]) || (faces.length === 2 && angle32(normals[f ?? 0] ?? [0, 0, 0], normals[g ?? 0] ?? [0, 0, 0]) > angle)) this.sharpEdge[e] = 1;
    });
    this.sharpFace.fill(0);
  }

  /** The faces at each edge */
  facesByEdge(): number[][] {
    const { edges, loopVert, loopStart, loopTotal } = this;
    const numbers = new Edges(edges.length / 2);
    const found: number[][] = [];
    const of = Array.from({ length: edges.length / 2 }, (_, e) => (found[numbers.of(edges[e * 2] ?? 0, edges[e * 2 + 1] ?? 0)] ??= []));
    for (let f = 0; f < loopStart.length; f++) {
      const s = loopStart[f] ?? 0;
      const end = s + (loopTotal[f] ?? 0);
      for (let l = s; l < end; l++) found[numbers.at(loopVert[l] ?? 0, loopVert[l + 1 === end ? s : l + 1] ?? 0)]?.push(f);
    }
    return of;
  }

  /** Every vertex moved by the matrix, and its places in the shape keys unless they are to stay */
  transform(m: Mat4, shapes = true): void {
    // A mirrored surface has its custom normals mirrored; any other takes them along
    const turn = normalMatrix(m);
    const mirrored = this.hasCustomNormals && det3(m) < 0 ? customNormals(this).map((n) => normalize(transformDir(turn, n))) : undefined;
    for (const co of [this.co, ...(shapes ? this.shapes.map((k) => k.co) : [])]) for (let i = 0; i < co.length; i += 3) transformPoint(m, [at(co, i), at(co, i + 1), at(co, i + 2)]).forEach((x, k) => (co[i + k] = f32(x)));
    if (mirrored) this.setNormals(mirrored);
  }

  /** Flips the faces whose winding a transform with a negative determinant turned inside out (as transform_apply does) */
  flipFaces(which: (face: number) => boolean = () => true): void {
    for (let f = 0; f < this.faceCount; f++) {
      if (!which(f)) continue;
      const s = at(this.loopStart, f);
      const n = at(this.loopTotal, f);
      // Blender keeps the first corner and reverses the rest
      this.loopVert.subarray(s + 1, s + n).reverse();
      for (const l of this.uvLayers) {
        const old = l.uv.slice(s * 2, (s + n) * 2);
        for (let i = 2; i < old.length; i++) l.uv[s * 2 + i] = at(old, (n - Math.floor(i / 2)) * 2 + (i % 2));
      }
      for (const c of this.colors) {
        if (c.domain === 'POINT') continue;
        const old = c.v.slice(s * 4, (s + n) * 4);
        for (let i = 4; i < old.length; i++) c.v[s * 4 + i] = at(old, (n - Math.floor(i / 4)) * 4 + (i % 4));
      }
      for (const a of this.attributes) {
        if (a.domain !== 'CORNER') continue;
        const size = SIZES[a.type];
        const old = a.v.slice(s * size, (s + n) * size);
        for (let i = size; i < old.length; i++) a.v[s * size + i] = at(old, (n - Math.floor(i / size)) * size + (i % size));
      }
      if (this.customNormals.length) {
        const cn: number[] = [];
        for (let i = n - 1; i >= 1; i--) cn.push(...this.customNormals.slice((s + i) * 3, (s + i) * 3 + 3));
        const first = this.customNormals.slice(s * 3, s * 3 + 3);
        this.customNormals.splice(s * 3, n * 3, ...first, ...cn);
      }
    }
  }

  /** Appends another mesh's geometry moved by a matrix, its material slots by the numbers they have */
  append(other: MeshData, m: Mat4): void {
    // Color attributes join by name, as UV maps do; both meshes have one on the same domain
    for (const c of other.colors) if (!this.colors.some((x) => x.name === c.name)) this.colors.push({ ...c, v: Array.from({ length: (c.domain === 'POINT' ? this.vertCount : this.loopCount) * 4 }, () => 0) });
    for (const c of this.colors) {
      const src = other.colors.find((x) => x.name === c.name && x.domain === c.domain);
      for (const x of src?.v ?? Array.from({ length: (c.domain === 'POINT' ? other.vertCount : other.loopCount) * 4 }, () => 0)) c.v.push(x);
    }
    // Other attributes too, with zeros on the elements of the mesh that lacks one
    fitted(this);
    for (const { name, type, domain } of other.attributes) if (!this.attributes.some((a) => a.name === name)) this.attributes.push({ name, type, domain, v: Array.from({ length: domainSize(this, domain) * SIZES[type] }, () => 0) });
    for (const a of this.attributes) if (isOwn(a)) {
      const src = other.attributes.find((x) => x.name === a.name && x.type === a.type && x.domain === a.domain);
      const n = domainSize(other, a.domain) * SIZES[a.type];
      for (let i = 0; i < n; i++) a.v.push(src?.v[i] ?? 0);
    }
    // Vertex groups too: a vertex is in none that its mesh lacks
    for (const { name } of other.groups) if (name !== undefined && !this.groups.some((g) => g.name === name)) this.addGroup(name);
    for (const g of this.groups) {
      const src = other.groups.find((x) => x.name !== undefined && x.name === g.name);
      for (let v = 0; v < other.vertCount; v++) g.w.push(src?.w[v] ?? -1);
    }
    // Shape keys too: a mesh without one of them does not move with it
    if (this.shapes.length || other.shapes.length) {
      const moved = other.copy();
      moved.transform(m);
      for (const k of other.shapes) if (!this.shapes.some((x) => x.name === k.name)) this.shapes.push({ ...k, id: Math.max(0, ...this.shapes.map((x) => x.id)) + 1, co: (this.shapes[0]?.co ?? this.co).slice(), relative: 0 });
      for (const k of this.shapes) {
        const src = moved.shapes.find((x) => x.name === k.name);
        const from = other.shapes.find((x) => x.id === src?.relative)?.name;
        k.relative ||= this.shapes.find((x) => x.name === from)?.id ?? k.id;
        k.co = together(k.co, src?.co ?? moved.shapes[0]?.co ?? moved.co);
      }
    }
    if (this.hide || other.hide) {
      const [a, b] = [this.hide ?? this.flags(false), other.hide ?? other.flags(false)];
      this.hide = { vert: [...a.vert, ...b.vert], edge: [...a.edge, ...b.edge], face: [...a.face, ...b.face] };
    }
    const base = this.vertCount;
    const loopBase = this.loopCount;
    // Custom normals join too: the mesh without them gives its own
    let joined: Vec3[] | undefined;
    if (this.hasCustomNormals || other.hasCustomNormals) {
      const moved = other.copy();
      moved.transform(m);
      joined = [...this.cornerNormals(), ...moved.cornerNormals()];
    }
    for (let v = 0; v < other.vertCount; v++) {
      const p = transformPoint(m, other.vert(v));
      this.addVert(...p);
    }
    this.columns.edges.add(other.edges.map((v) => v + base));
    this.columns.sharpEdge.add(other.sharpEdge);
    this.columns.seam.add(other.seam);
    this.columns.crease.add(other.crease);
    this.columns.sharpFace.add(other.sharpFace);
    this.columns.loopStart.add(other.loopStart.map((l) => l + loopBase));
    this.columns.loopTotal.add(other.loopTotal);
    this.columns.materialIndex.add(other.materialIndex);
    this.columns.loopVert.add(other.loopVert.map((v) => v + base));
    // UV maps join by name; a map the other mesh lacks gets zeros, as Blender fills it
    for (const l of other.uvLayers) if (!this.uvLayers.some((x) => x.name === l.name)) this.uvLayers.push(new UvLayer(l.name, new Float32Array(loopBase * 2)));
    for (const l of this.uvLayers) {
      const src = other.uvLayers.find((x) => x.name === l.name);
      l.column.add(src?.uv ?? new Float32Array(other.loopCount * 2));
    }
    if (joined) this.setNormals(joined);
  }
}
