// A mesh as Blender keeps one: vertices, edges, and faces (polygons) as runs of corners (loops), with the face
// attributes the survey's scripts touch (sharp_face, material_index) and UV maps on the corners
import { domainSize, fitted, isOwn, SIZES, type Attribute } from './attributes';
import type { ColorAttribute } from './colors';
import { add, at, cornerWeight, det3, f32, f32v, normalize, normalMatrix, newell, polygonCenter, polygonNormal, scale, sub, transformDir, transformPoint, unit32, type Mat4, type Vec3 } from './math';
import { customNormals, shadedNormals } from './normals';
import type { Material } from './scene';
import type { ShapeKey } from './shapes';

const dot32 = (a: Vec3, b: Vec3): number => f32(f32(f32(a[0] * b[0]) + f32(a[1] * b[1])) + f32(a[2] * b[2]));
/** The angle between two unit vectors, by the length of what is between them */
const angle32 = (a: Vec3, b: Vec3): number => {
  const apart = (d: Vec3): number => f32(2 * f32(Math.asin(Math.min(1, f32(f32(Math.sqrt(dot32(d, d))) / 2)))));
  return dot32(a, b) >= 0 ? apart(f32v(sub(a, b))) : f32(f32(Math.PI) - apart(f32v([a[0] + b[0], a[1] + b[1], a[2] + b[2]])));
};
/** One number for the edge between two vertices, whichever comes first */
export const edgeKey = (a: number, b: number): number => (a < b ? a * 0x4000000 + b : b * 0x4000000 + a);
/** The two vertices of an edge key, the lower first */
export const edgeEnds = (k: number): [number, number] => [Math.floor(k / 0x4000000), k % 0x4000000];

export interface UvLayer {
  name: string;
  /** Two numbers per corner */
  uv: number[];
}

/** How much each vertex belongs to a group, which moves it with the bone of its name */
export interface VertexGroup {
  /** Its own in the mesh for good: what refers to it goes on doing so when it is renamed or another is removed */
  id: number;
  /** None while there are only weights for it: a script may give them by index before it makes the group. Those come last */
  name?: string;
  /** From 0 to 1 per vertex, or -1 for one that is not in it */
  w: number[];
}

export interface SkinVertex {
  radius: [number, number];
  root: boolean;
}
export const copySkin = (v: SkinVertex): SkinVertex => ({ radius: [...v.radius], root: v.root });

export class MeshData {
  /** x, y, z per vertex, each a 32-bit float */
  co: number[] = [];
  /** Two vertex indices per edge */
  edges: number[] = [];
  loopStart: number[] = [];
  loopTotal: number[] = [];
  /** The vertex of each corner */
  loopVert: number[] = [];
  /** Per face: flat shading (Blender's sharp_face); a face without it is smooth */
  sharpFace: boolean[] = [];
  materialIndex: number[] = [];
  /** Per edge: marked sharp */
  sharpEdge: boolean[] = [];
  uvLayers: UvLayer[] = [];
  activeUv = 0;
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
  select: { vert: boolean[]; edge: boolean[]; face: boolean[] } | undefined;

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
    return [at(this.co, i * 3), at(this.co, i * 3 + 1), at(this.co, i * 3 + 2)];
  }
  setVert(i: number, v: Vec3): void {
    this.co[i * 3] = f32(v[0]);
    this.co[i * 3 + 1] = f32(v[1]);
    this.co[i * 3 + 2] = f32(v[2]);
  }
  faceVerts(f: number): number[] {
    const s = at(this.loopStart, f);
    return this.loopVert.slice(s, s + at(this.loopTotal, f));
  }

  copy(): MeshData {
    const m = new MeshData();
    m.co = [...this.co];
    m.edges = [...this.edges];
    m.loopStart = [...this.loopStart];
    m.loopTotal = [...this.loopTotal];
    m.loopVert = [...this.loopVert];
    m.sharpFace = [...this.sharpFace];
    m.materialIndex = [...this.materialIndex];
    m.sharpEdge = [...this.sharpEdge];
    m.uvLayers = this.uvLayers.map((l) => ({ name: l.name, uv: [...l.uv] }));
    m.activeUv = this.activeUv;
    m.colors = this.colors.map((c) => ({ ...c, v: [...c.v] }));
    m.attributes = this.attributes.map((a) => ({ ...a, v: [...a.v] }));
    m.activeAttribute = this.activeAttribute;
    m.activeColor = this.activeColor;
    m.renderColor = this.renderColor;
    m.groups = this.groups.map((g) => ({ ...g, w: [...g.w] }));
    m.activeGroup = this.activeGroup;
    m.shapes = this.shapes.map((k) => ({ ...k, co: [...k.co] }));
    m.skin = this.skin?.map(copySkin);
    m.customNormals = [...this.customNormals];
    m.customCo = [...this.customCo];
    if (this.select) m.select = { vert: [...this.select.vert], edge: [...this.select.edge], face: [...this.select.face] };
    return m;
  }

  /** Adds faces, each a list of vertex indices; their attributes start as Blender's (smooth, material 0) */
  addFaces(faces: number[][]): void {
    for (const f of faces) {
      this.loopStart.push(this.loopVert.length);
      this.loopTotal.push(f.length);
      this.loopVert.push(...f);
      this.sharpFace.push(false);
      this.materialIndex.push(0);
    }
    for (const l of this.uvLayers) while (l.uv.length < this.loopVert.length * 2) l.uv.push(0);
    this.fitAttributes();
  }

  /** Gives the vertices and corners added to the mesh zeros in every attribute and one place in every shape key, and puts them in no group, as Blender does */
  fitAttributes(): void {
    for (const g of this.groups) while (g.w.length < this.vertCount) g.w.push(-1);
    for (const { co } of this.shapes) co.push(...this.co.slice(co.length));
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

  /** The edges the faces need that are not there yet, added after the existing ones (Mesh.update(calc_edges=True)) */
  calcEdges(): void {
    const have = new Set<number>();
    for (let e = 0; e < this.edges.length; e += 2) have.add(edgeKey(at(this.edges, e), at(this.edges, e + 1)));
    for (let f = 0; f < this.faceCount; f++) {
      const vs = this.faceVerts(f);
      for (let i = 0; i < vs.length; i++) {
        const a = at(vs, (i + vs.length - 1) % vs.length);
        const b = at(vs, i);
        const k = edgeKey(a, b);
        if (have.has(k)) continue;
        have.add(k);
        // Blender's mesh edges run from the lower vertex index to the higher
        this.edges.push(Math.min(a, b), Math.max(a, b));
        this.sharpEdge.push(false);
      }
    }
    while (this.sharpEdge.length < this.edges.length / 2) this.sharpEdge.push(false);
  }

  /** The vertex pairs of the edges marked sharp */
  sharpPairs(): [number, number][] {
    return this.sharpEdge.flatMap((sharp, e): [number, number][] => (sharp ? [[at(this.edges, e * 2), at(this.edges, e * 2 + 1)]] : []));
  }
  /** Marks the edges between these pairs of vertices sharp */
  sharpen(pairs: [number, number][]): void {
    const keys = new Set(pairs.map(([a, b]) => edgeKey(a, b)));
    if (keys.size) this.sharpEdge = this.sharpEdge.map((s, e) => s || keys.has(edgeKey(at(this.edges, e * 2), at(this.edges, e * 2 + 1))));
  }

  /** Where a face's corners are */
  facePoints(f: number): Vec3[] {
    return this.faceVerts(f).map((v) => this.vert(v));
  }
  faceNormal(f: number): Vec3 {
    return polygonNormal(this.facePoints(f));
  }
  /** The normal of a face that shading goes by: Newell's sum for every face, up for one without area */
  private shadedNormal(f: number): Vec3 {
    const n = unit32(newell(this.facePoints(f)));
    return n.some(Boolean) ? n : [0, 0, 1];
  }
  faceNormals(): Vec3[] {
    return Array.from({ length: this.faceCount }, (_, f) => this.shadedNormal(f));
  }
  faceCenter(f: number): Vec3 {
    return polygonCenter(this.facePoints(f));
  }

  /** The angle of each corner between its two edges */
  private cornerWeight(f: number, i: number): number {
    const vs = this.faceVerts(f);
    const n = vs.length;
    const p = this.vert(at(vs, (i + n - 1) % n));
    const v = this.vert(at(vs, i));
    const q = this.vert(at(vs, (i + 1) % n));
    return cornerWeight(sub(p, v), sub(q, v));
  }

  /** Each vertex's normal: its faces' normals, or the custom ones of its corners, weighted by the angles there */
  vertexNormals(): Vec3[] {
    const sum: (Vec3 | undefined)[] = Array.from({ length: this.vertCount }, () => undefined);
    const own = this.hasCustomNormals ? customNormals(this) : undefined;
    for (const [f, faceNormal] of this.faceNormals().entries()) {
      const vs = this.faceVerts(f);
      vs.forEach((v, i) => {
        const w = this.cornerWeight(f, i);
        const n = own?.[at(this.loopStart, f) + i] ?? faceNormal;
        sum[v] = add(sum[v] ?? [0, 0, 0], [n[0] * w, n[1] * w, n[2] * w]);
      });
    }
    // A vertex with no face takes its position's direction, as Blender does
    return sum.map((s, v) => normalize(s ?? this.vert(v)));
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
    for (let k = 0; k < corners.length; k += 2) sum = add(sum, scale(this.shadedNormal(at(corners, k)), this.cornerWeight(at(corners, k), at(corners, k + 1))));
    return normalize(corners.length ? sum : this.vert(v));
  }

  /** The normal of each corner: the custom ones, or those of the shading */
  cornerNormals(): Vec3[] {
    if (this.hasCustomNormals) return customNormals(this);
    if (this.sharpFace.some(Boolean) || this.sharpEdge.some(Boolean)) return shadedNormals(this);
    const vn = this.vertexNormals();
    return this.loopVert.map((v) => vn[v] ?? [0, 0, 1]);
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
    this.sharpFace = this.sharpFace.map(() => angle <= 0);
    const before = this.sharpEdge;
    this.sharpEdge = before.map((x) => keep && x);
    if (angle <= 0 || angle >= f32(Math.PI)) return;
    const limit = f32(Math.cos(angle));
    const normals = this.faceNormals();
    this.facesByEdge().forEach(([f, g], e) => {
      if (f !== undefined && g !== undefined && dot32(normals[f] ?? [0, 0, 0], normals[g] ?? [0, 0, 0]) < limit) this.sharpEdge[e] = true;
    });
  }

  /** What Blender's Smooth by Angle modifier makes of the shading: sharp are the edges past the angle, those marked sharp and those of flat faces */
  smoothByAngle(angle: number): void {
    const normals = this.faceNormals();
    this.facesByEdge().forEach((faces, e) => {
      const [f, g] = faces;
      if (faces.some((x) => this.sharpFace[x] === true) || (faces.length === 2 && angle32(normals[f ?? 0] ?? [0, 0, 0], normals[g ?? 0] ?? [0, 0, 0]) > angle)) this.sharpEdge[e] = true;
    });
    this.sharpFace.fill(false);
  }

  /** The faces at each edge */
  facesByEdge(): number[][] {
    const found = new Map<number, number[]>();
    for (let e = 0; e < this.edges.length; e += 2) found.set(edgeKey(at(this.edges, e), at(this.edges, e + 1)), []);
    for (let f = 0; f < this.faceCount; f++) {
      const vs = this.faceVerts(f);
      vs.forEach((a, i) => found.get(edgeKey(a, at(vs, (i + 1) % vs.length)))?.push(f));
    }
    return Array.from({ length: this.edges.length / 2 }, (_, e) => found.get(edgeKey(at(this.edges, e * 2), at(this.edges, e * 2 + 1))) ?? []);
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
  flipFaces(): void {
    for (let f = 0; f < this.faceCount; f++) {
      const s = at(this.loopStart, f);
      const n = at(this.loopTotal, f);
      // Blender keeps the first corner and reverses the rest
      const vs = this.loopVert.slice(s + 1, s + n).reverse();
      for (let i = 0; i < vs.length; i++) this.loopVert[s + 1 + i] = at(vs, i);
      for (const l of this.uvLayers) {
        const uv: number[] = [];
        for (let i = n - 1; i >= 1; i--) uv.push(at(l.uv, (s + i) * 2), at(l.uv, (s + i) * 2 + 1));
        for (let i = 0; i < uv.length; i++) l.uv[(s + 1) * 2 + i] = at(uv, i);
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

  /** Appends another mesh's geometry moved by a matrix, its material indices shifted through a map (join) */
  append(other: MeshData, m: Mat4, materialMap: number[]): void {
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
        k.co = k.co.concat(src?.co ?? moved.shapes[0]?.co ?? moved.co);
      }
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
      this.co.push(f32(p[0]), f32(p[1]), f32(p[2]));
    }
    for (let e = 0; e < other.edges.length; e++) this.edges.push(at(other.edges, e) + base);
    for (const x of other.sharpEdge) this.sharpEdge.push(x);
    for (let f = 0; f < other.faceCount; f++) {
      this.loopStart.push(at(other.loopStart, f) + loopBase);
      this.loopTotal.push(at(other.loopTotal, f));
      this.sharpFace.push(other.sharpFace[f] ?? false);
      this.materialIndex.push(materialMap[at(other.materialIndex, f)] ?? 0);
    }
    for (const lv of other.loopVert) this.loopVert.push(lv + base);
    // UV maps join by name; a map the other mesh lacks gets zeros, as Blender fills it
    for (const l of other.uvLayers) if (!this.uvLayers.some((x) => x.name === l.name)) this.uvLayers.push({ name: l.name, uv: Array.from({ length: loopBase * 2 }, () => 0) });
    for (const l of this.uvLayers) {
      const src = other.uvLayers.find((x) => x.name === l.name);
      for (let i = 0; i < other.loopCount * 2; i++) l.uv.push(src ? at(src.uv, i) : 0);
    }
    if (joined) this.setNormals(joined);
  }
}
