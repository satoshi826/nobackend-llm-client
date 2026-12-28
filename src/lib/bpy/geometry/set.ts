// What geometry nodes pass along: a mesh, points, curves and instances together, each with attributes on its elements.
// A geometry is never changed once a node gave it: a node that changes a part copies that part first
import { UvLayer } from '../columns';
import { MeshData } from '../mesh';
import type { Collection, Material, Obj } from '../scene';

export type Domain = 'POINT' | 'EDGE' | 'FACE' | 'CORNER' | 'CURVE' | 'INSTANCE';
/** The kinds of values a field or an attribute has, by Blender's names for sockets. A menu is the number of a choice, which no
 * attribute holds and nothing else turns into */
export type Kind = 'VALUE' | 'INT' | 'BOOLEAN' | 'VECTOR' | 'RGBA' | 'ROTATION' | 'MATRIX' | 'MENU';
/** How many numbers one value takes: a rotation is a quaternion (w, x, y, z), a matrix its rows */
export const WIDTH: Record<Kind, number> = { VALUE: 1, INT: 1, BOOLEAN: 1, VECTOR: 3, RGBA: 4, ROTATION: 4, MATRIX: 16, MENU: 1 };
export type Row = Float32Array | Int32Array | Uint8Array;
export const rowOf = (t: Kind, n: number): Row => (t === 'INT' || t === 'MENU' ? new Int32Array(n * WIDTH[t]) : t === 'BOOLEAN' ? new Uint8Array(n) : new Float32Array(n * WIDTH[t]));

/** The values of an attribute on the elements of a domain */
export interface Attr {
  t: Kind;
  domain: Domain;
  a: Row;
  /** Blender's type of it where the kind does not say: FLOAT2 (a vector's first two), a vertex group */
  as?: 'FLOAT2' | 'GROUP' | 'INT8' | 'BYTE_COLOR';
  /** Each element has a value of its own, though all may be the same: what a node stored from a field that could differ, or
   * joined from parts that did. Without it, values that are all the same are one for the whole part */
  each?: true;
}
/** Whether Blender keeps an attribute as one value for the whole part: new elements have it too, just as it is */
export const isOne = ({ t, a, each }: Attr): boolean => !each && a.length > 0 && a.every((x, i) => x === a[i % WIDTH[t]]);
/** That one value on n elements */
export const oneFor = ({ t, a }: Attr, n: number): Row => rowOf(t, n).map((_, i) => a[i % WIDTH[t]] ?? 0);
export type Attrs = Map<string, Attr>;
const copyAttrs = (attrs: Attrs): Attrs => new Map([...attrs].map(([k, v]) => [k, { ...v, a: v.a.slice() }]));

/** A mesh: its vertices, edges, faces, flags and material slots in the MeshData, everything else as attributes */
export class GeoMesh {
  me: MeshData;
  attrs: Attrs;
  /** Which of the flags in the MeshData have a value for each face or edge (Attr.each), by their names as attributes */
  each: Set<string>;
  /** The object whose mesh it is as it stands; none for what a node has changed */
  of?: Obj;
  constructor(me = new MeshData(), attrs: Attrs = new Map(), each: Iterable<string> = []) {
    this.me = me;
    this.attrs = attrs;
    this.each = new Set(each);
  }
  copy(): GeoMesh {
    const me = bare(this.me);
    return new GeoMesh(me, copyAttrs(this.attrs), this.each);
  }
}
/** A mesh's vertices, edges, faces, flags and slots alone */
function bare(from: MeshData): MeshData {
  const me = new MeshData();
  me.co = from.co;
  me.edges = from.edges;
  me.loopStart = from.loopStart;
  me.loopTotal = from.loopTotal;
  me.loopVert = from.loopVert;
  me.sharpFace = from.sharpFace;
  me.sharpEdge = from.sharpEdge;
  me.materialIndex = from.materialIndex;
  me.slots = from.slots;
  return me;
}

/** Points: their places are the attribute position, their sizes radius */
export class Cloud {
  n: number;
  attrs: Attrs;
  constructor(n = 0, attrs: Attrs = new Map()) {
    this.n = n;
    this.attrs = attrs;
  }
  copy(): Cloud {
    return new Cloud(this.n, copyAttrs(this.attrs));
  }
}

export const CURVE_TYPES = ['CATMULL_ROM', 'POLY', 'BEZIER', 'NURBS'] as const;
/** Curves: the points of curve i are those from offsets[i] to offsets[i + 1]. Per point: position, radius, tilt and a
 * Bézier's handles (handle_left, handle_right); per curve: curve_type (the place in CURVE_TYPES), cyclic, resolution */
export class Curves {
  offsets: Int32Array;
  attrs: Attrs;
  constructor(offsets = new Int32Array([0]), attrs: Attrs = new Map()) {
    this.offsets = offsets;
    this.attrs = attrs;
  }
  get curveCount(): number {
    return this.offsets.length - 1;
  }
  get pointCount(): number {
    return this.offsets[this.offsets.length - 1] ?? 0;
  }
  copy(): Curves {
    return new Curves(this.offsets.slice(), copyAttrs(this.attrs));
  }
}

/** What an instance shows: a geometry, or an object or a collection of the scene */
export type InstanceRef = { geometry: Geo } | { object: Obj } | { collection: Collection };
/** Instances: each shows one of the references, moved by its matrix (instance_transform, 16 numbers in rows; which
 * reference: .reference_index) */
export class Instances {
  refs: InstanceRef[];
  n: number;
  attrs: Attrs;
  constructor(refs: InstanceRef[] = [], n = 0, attrs: Attrs = new Map()) {
    this.refs = refs;
    this.n = n;
    this.attrs = attrs;
  }
  get index(): Row {
    return this.attrs.get('.reference_index')?.a ?? new Int32Array(this.n);
  }
  get transforms(): Row {
    return this.attrs.get('instance_transform')?.a ?? new Float32Array(this.n * 16);
  }
  copy(): Instances {
    return new Instances([...this.refs], this.n, copyAttrs(this.attrs));
  }
}

/** Values under names, carried as one: a geometry, a field, a text, another bundle (node.ts says which a value is) */
export class Bundle {
  readonly items: ReadonlyMap<string, unknown>;
  constructor(items: ReadonlyMap<string, unknown> = new Map()) {
    this.items = items;
  }
}

type Parts = Partial<Pick<Geo, 'mesh' | 'points' | 'curves' | 'instances' | 'bundle'>>;
export class Geo {
  mesh?: GeoMesh;
  points?: Cloud;
  curves?: Curves;
  instances?: Instances;
  /** What Set Geometry Bundle put on it, which goes along where a node changes the geometry */
  bundle?: Bundle;
  constructor(parts: Parts = {}) {
    Object.assign(this, parts);
  }
  /** The same with some parts replaced; a part given as undefined is left out */
  with(parts: Parts): Geo {
    return new Geo({ mesh: this.mesh, points: this.points, curves: this.curves, instances: this.instances, bundle: this.bundle, ...parts });
  }
  get comps(): Comp[] {
    return [...(this.mesh ? [{ k: 'MESH', mesh: this.mesh } as const] : []), ...(this.points ? [{ k: 'POINTCLOUD', points: this.points } as const] : []), ...(this.curves ? [{ k: 'CURVE', curves: this.curves } as const] : []), ...(this.instances ? [{ k: 'INSTANCES', instances: this.instances } as const] : [])];
  }
}

/** One part of a geometry, as a field is worked out on it */
export type Comp = { k: 'MESH'; mesh: GeoMesh } | { k: 'POINTCLOUD'; points: Cloud } | { k: 'CURVE'; curves: Curves } | { k: 'INSTANCES'; instances: Instances };

export const attrsOf = (c: Comp): Attrs => (c.k === 'MESH' ? c.mesh.attrs : c.k === 'POINTCLOUD' ? c.points.attrs : c.k === 'CURVE' ? c.curves.attrs : c.instances.attrs);
/** The domains a part has, the one its points are on first */
export const domainsOf = (c: Comp): Domain[] => (c.k === 'MESH' ? ['POINT', 'EDGE', 'FACE', 'CORNER'] : c.k === 'CURVE' ? ['POINT', 'CURVE'] : c.k === 'INSTANCES' ? ['INSTANCE'] : ['POINT']);
export function sizeOf(c: Comp, d: Domain): number {
  switch (c.k) {
    case 'MESH':
      return d === 'POINT' ? c.mesh.me.vertCount : d === 'EDGE' ? c.mesh.me.edges.length / 2 : d === 'FACE' ? c.mesh.me.faceCount : d === 'CORNER' ? c.mesh.me.loopCount : 0;
    case 'POINTCLOUD':
      return d === 'POINT' ? c.points.n : 0;
    case 'CURVE':
      return d === 'POINT' ? c.curves.pointCount : d === 'CURVE' ? c.curves.curveCount : 0;
    case 'INSTANCES':
      return d === 'INSTANCE' ? c.instances.n : 0;
  }
}

/** The attributes that are the mesh itself */
const OWN: Record<string, { t: Kind; domain: Domain; of: (me: MeshData) => Row } | undefined> = {
  position: { t: 'VECTOR', domain: 'POINT', of: (me) => me.co },
  sharp_face: { t: 'BOOLEAN', domain: 'FACE', of: (me) => me.sharpFace },
  sharp_edge: { t: 'BOOLEAN', domain: 'EDGE', of: (me) => me.sharpEdge },
  material_index: { t: 'INT', domain: 'FACE', of: (me) => me.materialIndex }
};
/** An attribute of a part by name, on the domain it is kept on */
export function readAttr(c: Comp, name: string): Attr | undefined {
  const own = c.k === 'MESH' ? OWN[name] : undefined;
  if (own && c.k === 'MESH') return { t: own.t, domain: own.domain, a: own.of(c.mesh.me), ...(c.mesh.each.has(name) && { each: true }) };
  return attrsOf(c).get(name);
}
/** Puts an attribute on a part, which is the caller's own copy */
export function writeAttr(c: Comp, name: string, attr: Attr): void {
  const own = c.k === 'MESH' ? OWN[name] : undefined;
  if (own && c.k === 'MESH') {
    if (attr.domain !== own.domain) return;
    const { me, each } = c.mesh;
    if (attr.each) each.add(name);
    else each.delete(name);
    if (name === 'position') me.co = attr.a;
    else if (name === 'sharp_face') me.sharpFace = attr.a;
    else if (name === 'sharp_edge') me.sharpEdge = attr.a;
    else me.materialIndex = attr.a;
    return;
  }
  attrsOf(c).set(name, attr);
}

/** A mesh as it comes from an object: its UV maps, colors, vertex groups and own attributes become attributes, which a script
 * gave a value for each element */
export function meshIn(from: MeshData, slots: (Material | null)[]): GeoMesh {
  const me = bare(from);
  me.slots = slots;
  const attrs: Attrs = new Map();
  for (const g of from.groups) if (g.name !== undefined) attrs.set(g.name, { t: 'VALUE', domain: 'POINT', a: Float32Array.from(g.w, (w) => Math.max(0, w)), as: 'GROUP' });
  for (const l of from.uvLayers) {
    if (l.name.startsWith('\0')) continue;
    const a = new Float32Array(from.loopCount * 3);
    for (let i = 0; i < from.loopCount; i++) {
      a[i * 3] = l.uv[i * 2] ?? 0;
      a[i * 3 + 1] = l.uv[i * 2 + 1] ?? 0;
    }
    attrs.set(l.name, { t: 'VECTOR', domain: 'CORNER', a, as: 'FLOAT2' });
  }
  for (const c of from.colors) attrs.set(c.name, { t: 'RGBA', domain: c.domain, a: Float32Array.from(c.v), ...(c.type === 'BYTE_COLOR' ? { as: 'BYTE_COLOR' } : {}) });
  if (from.seam.includes(1)) attrs.set('uv_seam', { t: 'BOOLEAN', domain: 'EDGE', a: from.seam.slice() });
  for (const a of from.attributes) {
    if (a.name in OWN || attrs.has(a.name)) continue;
    if (a.type === 'FLOAT') attrs.set(a.name, { t: 'VALUE', domain: a.domain, a: Float32Array.from(a.v) });
    else if (a.type === 'INT' || a.type === 'INT8') attrs.set(a.name, { t: 'INT', domain: a.domain, a: Int32Array.from(a.v), ...(a.type === 'INT8' ? { as: 'INT8' } : {}) });
    else if (a.type === 'BOOLEAN') attrs.set(a.name, { t: 'BOOLEAN', domain: a.domain, a: Uint8Array.from(a.v) });
    else if (a.type === 'FLOAT_VECTOR') attrs.set(a.name, { t: 'VECTOR', domain: a.domain, a: Float32Array.from(a.v) });
    else if (a.type === 'FLOAT2') {
      const n = a.v.length / 2;
      const v = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        v[i * 3] = a.v[i * 2] ?? 0;
        v[i * 3 + 1] = a.v[i * 2 + 1] ?? 0;
      }
      attrs.set(a.name, { t: 'VECTOR', domain: a.domain, a: v, as: 'FLOAT2' });
    }
  }
  return new GeoMesh(me, new Map([...attrs].map(([name, a]) => [name, { ...a, each: true }])));
}

/** A node's own attribute, which no script sees: gone when the modifier is done */
export const isAnonymous = (name: string): boolean => name.startsWith('.a_');

/** A mesh as an object has one: the named attributes go back to where MeshData keeps their kind; what it has no place for is left out */
export function meshOut(g: GeoMesh): MeshData {
  const me = bare(g.me);
  for (const [name, at] of g.attrs) {
    if (isAnonymous(name) || name.startsWith('.')) continue;
    const { t, domain, a } = at;
    if (domain === 'CURVE' || domain === 'INSTANCE') continue;
    if (t === 'VECTOR' && at.as === 'FLOAT2' && domain === 'CORNER') {
      const uv = new Float32Array(me.loopCount * 2);
      for (let i = 0; i < me.loopCount; i++) {
        uv[i * 2] = a[i * 3] ?? 0;
        uv[i * 2 + 1] = a[i * 3 + 1] ?? 0;
      }
      me.uvLayers.push(new UvLayer(name, uv));
    } else if (t === 'RGBA' && (domain === 'POINT' || domain === 'CORNER')) me.colors.push({ name, type: at.as === 'BYTE_COLOR' ? 'BYTE_COLOR' : 'FLOAT_COLOR', domain, v: Array.from(a) });
    else if (t === 'VALUE' && at.as === 'GROUP' && domain === 'POINT') me.addGroup(name).w = Array.from(a);
    else if (t === 'VALUE') me.attributes.push({ name, type: 'FLOAT', domain, v: Array.from(a) });
    else if (t === 'INT') me.attributes.push({ name, type: at.as === 'INT8' ? 'INT8' : 'INT', domain, v: Array.from(a) });
    else if (t === 'BOOLEAN' && name === 'uv_seam' && domain === 'EDGE') me.seam = a;
    else if (t === 'BOOLEAN') me.attributes.push({ name, type: 'BOOLEAN', domain, v: Array.from(a) });
    else if (t === 'VECTOR' && at.as === 'FLOAT2') me.attributes.push({ name, type: 'FLOAT2', domain, v: Array.from({ length: (a.length / 3) * 2 }, (_, i) => a[Math.floor(i / 2) * 3 + (i % 2)] ?? 0) });
    else if (t === 'VECTOR') me.attributes.push({ name, type: 'FLOAT_VECTOR', domain, v: Array.from(a) });
  }
  return me;
}
