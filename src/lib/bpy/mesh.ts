// A mesh as Blender keeps one: vertices, edges, and faces (polygons) as runs of corners (loops), with the face
// attributes the survey's scripts touch (sharp_face, material_index) and UV maps on the corners
import type { ColorAttribute } from './colors';
import { add, at, cornerWeight, f32, f32v, normalize, normalMatrix, newell, polygonCenter, polygonNormal, sub, transformDir, transformPoint, unit32, type Mat4, type Vec3 } from './math';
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
  name: string;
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
  groups: VertexGroup[] = [];
  /** The id of the active group */
  activeGroup = 0;
  /** Its shape keys; the vertices stand at the first */
  shapes: ShapeKey[] = [];
  /** How thick the Skin modifier makes the mesh at each vertex, and whether it starts there; none: no such modifier */
  skin: SkinVertex[] | undefined;
  /** Custom normals, three numbers per corner (an imported mesh has them); empty when there are none */
  customNormals: number[] = [];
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
    m.activeColor = this.activeColor;
    m.renderColor = this.renderColor;
    m.groups = this.groups.map((g) => ({ ...g, w: [...g.w] }));
    m.activeGroup = this.activeGroup;
    m.shapes = this.shapes.map((k) => ({ ...k, co: [...k.co] }));
    m.skin = this.skin?.map(copySkin);
    m.customNormals = [...this.customNormals];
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

  /** Gives the vertices and corners added to the mesh a color of zeros in every attribute and one place in every shape key, and puts them in no group, as Blender does */
  fitAttributes(): void {
    for (const g of this.groups) while (g.w.length < this.vertCount) g.w.push(-1);
    for (const { co } of this.shapes) co.push(...this.co.slice(co.length));
    while (this.skin && this.skin.length < this.vertCount) this.skin.push({ radius: [0, 0], root: false });
    for (const c of this.colors) while (c.v.length < (c.domain === 'POINT' ? this.vertCount : this.loopCount) * 4) c.v.push(0);
  }

  /** A new vertex group, with no vertex in it */
  addGroup(name: string): VertexGroup {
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

  /** Where a face's corners are */
  facePoints(f: number): Vec3[] {
    return this.faceVerts(f).map((v) => this.vert(v));
  }
  faceNormal(f: number): Vec3 {
    return polygonNormal(this.facePoints(f));
  }
  /** The faces' normals that shading goes by: Newell's sum for every face, up for one without area */
  faceNormals(): Vec3[] {
    return Array.from({ length: this.faceCount }, (_, f): Vec3 => {
      const n = unit32(newell(this.facePoints(f)));
      return n.some(Boolean) ? n : [0, 0, 1];
    });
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

  /** Each vertex's normal: its faces' normals weighted by their corners' angles */
  vertexNormals(): Vec3[] {
    const sum: (Vec3 | undefined)[] = Array.from({ length: this.vertCount }, () => undefined);
    for (const [f, n] of this.faceNormals().entries()) {
      const vs = this.faceVerts(f);
      vs.forEach((v, i) => {
        const w = this.cornerWeight(f, i);
        sum[v] = add(sum[v] ?? [0, 0, 0], [n[0] * w, n[1] * w, n[2] * w]);
      });
    }
    // A vertex with no face takes its position's direction, as Blender does
    return sum.map((s, v) => normalize(s ?? this.vert(v)));
  }

  /**
   * The normal of each corner, as Blender 4.1 and later give them: a flat face's normal on its corners; on a smooth
   * face, the angle-weighted normals of the faces around the vertex up to sharp edges, where an edge is sharp when it
   * is marked so, borders a flat face, has other than two faces, or its faces disagree on its direction
   */
  cornerNormals(): Vec3[] {
    if (this.customNormals.length === this.loopCount * 3 && this.loopCount) return Array.from({ length: this.loopCount }, (_, l): Vec3 => [at(this.customNormals, l * 3), at(this.customNormals, l * 3 + 1), at(this.customNormals, l * 3 + 2)]);
    const faceN = this.faceNormals();
    const out: Vec3[] = Array.from({ length: this.loopCount }, (): Vec3 => [0, 0, 1]);
    const anySharp = this.sharpFace.some(Boolean) || this.sharpEdge.some(Boolean);
    if (!anySharp) {
      const vn = this.vertexNormals();
      for (let l = 0; l < this.loopCount; l++) out[l] = vn[at(this.loopVert, l)] ?? [0, 0, 1];
      return out;
    }
    // The faces of each edge, with the direction each runs it
    const sharpKeys = new Set<number>();
    for (let e = 0; e < this.edges.length / 2; e++) if (this.sharpEdge[e]) sharpKeys.add(edgeKey(at(this.edges, e * 2), at(this.edges, e * 2 + 1)));
    const edgeFaces = new Map<number, { f: number; fwd: boolean }[]>();
    for (let f = 0; f < this.faceCount; f++) {
      const vs = this.faceVerts(f);
      vs.forEach((a, i) => {
        const b = at(vs, (i + 1) % vs.length);
        const k = edgeKey(a, b);
        const list = edgeFaces.get(k);
        if (list) list.push({ f, fwd: a < b });
        else edgeFaces.set(k, [{ f, fwd: a < b }]);
      });
    }
    const smoothJoin = (k: number): [number, number] | undefined => {
      const list = edgeFaces.get(k);
      if (!list || list.length !== 2 || sharpKeys.has(k)) return undefined;
      const [p, q] = list;
      if (!p || !q || p.fwd === q.fwd || this.sharpFace[p.f] || this.sharpFace[q.f]) return undefined;
      return [p.f, q.f];
    };
    // Union the corners of each vertex across smooth edges, then sum each group
    const parent = Array.from({ length: this.loopCount }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = at(parent, at(parent, i));
      return i;
    };
    const cornerOf = (f: number, v: number) => {
      const s = at(this.loopStart, f);
      for (let l = s; l < s + at(this.loopTotal, f); l++) if (this.loopVert[l] === v) return l;
      return -1;
    };
    for (const [k] of edgeFaces) {
      const join = smoothJoin(k);
      if (!join) continue;
      for (const v of edgeEnds(k)) {
        const la = cornerOf(join[0], v);
        const lb = cornerOf(join[1], v);
        if (la >= 0 && lb >= 0) parent[find(la)] = find(lb);
      }
    }
    const sums = new Map<number, Vec3>();
    for (let f = 0; f < this.faceCount; f++) {
      const s = at(this.loopStart, f);
      for (let i = 0; i < at(this.loopTotal, f); i++) {
        const root = find(s + i);
        const w = this.cornerWeight(f, i);
        const n = faceN[f] ?? [0, 0, 1];
        sums.set(root, add(sums.get(root) ?? [0, 0, 0], [n[0] * w, n[1] * w, n[2] * w]));
      }
    }
    for (let f = 0; f < this.faceCount; f++) {
      const s = at(this.loopStart, f);
      for (let l = s; l < s + at(this.loopTotal, f); l++) out[l] = this.sharpFace[f] ? (faceN[f] ?? [0, 0, 1]) : normalize(sums.get(find(l)) ?? [0, 0, 1]);
    }
    return out;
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
    for (const co of [this.co, ...(shapes ? this.shapes.map((k) => k.co) : [])]) for (let i = 0; i < co.length; i += 3) transformPoint(m, [at(co, i), at(co, i + 1), at(co, i + 2)]).forEach((x, k) => (co[i + k] = f32(x)));
    const turn = normalMatrix(m);
    for (let l = 0; l * 3 < this.customNormals.length; l++) {
      const n = normalize(transformDir(turn, [at(this.customNormals, l * 3), at(this.customNormals, l * 3 + 1), at(this.customNormals, l * 3 + 2)]));
      for (let i = 0; i < 3; i++) this.customNormals[l * 3 + i] = f32(at(n, i));
    }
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
    // Vertex groups too: a vertex is in none that its mesh lacks
    for (const { name } of other.groups) if (!this.groups.some((g) => g.name === name)) this.addGroup(name);
    for (const g of this.groups) {
      const src = other.groups.find((x) => x.name === g.name);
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
    if (this.customNormals.length || other.customNormals.length) {
      if (!this.customNormals.length) this.customNormals = this.cornerNormals().flat();
      const moved = other.copy();
      moved.transform(m);
      this.customNormals = this.customNormals.concat(moved.cornerNormals().flat());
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
  }
}
