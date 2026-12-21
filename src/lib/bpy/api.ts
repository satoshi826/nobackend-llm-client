// The boundary the Python facade calls: one call per operation, its arguments and result as JSON. Python holds
// references ({ h, t, i?, j? }) to what lives here; reading or writing a property, calling a method or an operator is
// one call. Everything not in these tables fails with the error Blender would give for a name it lacks, or with
// "not supported" for a name Blender has and this does not
import { BMEdge, BMesh, BMFace, BMVert, deleteGeom, faceArea, faceCenter, recalcFaceNormals, removeDoubles, type BMElem, type DeleteContext } from './bmesh';
import { add, at, eulerToMat, f32, f32v, identity, invert, length, mul, normalize, quatToMat, scaling, sub, transformPoint, translation, type Mat4, type Vec3 } from './math';
import { MeshData } from './mesh';
import { applyModifier, evalContext, evaluatedMesh, MODIFIER_NAMES, MODIFIER_RNA, MODIFIERS, newModifier, type PropRna } from './modifiers';
import { createCircle, createCone, createCube, createGrid, createIcosphere, createUvSphere, torusMesh, type Fill } from './primitives';
import { factorySettings } from './startup';
import { BpyError, NODE_TYPES, linkedInput, type NodeLink, type NodeTree, type SocketType, Blend, Camera, Collection, Curve, ID, Light, Material, Mesh, Obj, Scene, ShaderNode, unsupported, World, newBezierPoint, newSplinePoint, type BezierPoint, type HandleType, type Spline, type SplinePoint, type IdKind, type LightType, type Modifier, type ObjectData } from './scene';
import { spin } from './spin';
import { duplicate, extrudeFaceRegion } from './extrude';
import { bevel } from './bevel';
import { editOps, fillLoops, flushSelect } from './edit';
import { smartProject } from './uv-smart';
import { bisectPlane } from './bisect';
import { calcHandles, curveToMesh } from './curve-mesh';
import OP_ARGS from './op-args.json';
import { RNA } from './rna';

export interface Ref {
  h: number;
  t: string;
  i?: number;
  j?: number;
}
type Json = unknown;

/** A value that lives here, as Python sees it */
interface Wrapped {
  $r: Ref;
}
/** A vector, matrix or array property: Python writes it back through its owner when it changes */
interface MathValue {
  $m: 'Vector' | 'Euler' | 'Color' | 'Quaternion' | 'Matrix' | 'Array';
  /** An Array may hold booleans, as a bool array setting does */
  v: number[] | number[][] | boolean[];
  o?: [Ref, string];
  order?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Floats as Blender reads them back */
const num = (v: unknown, what: string): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new BpyError('TypeError', `${what} expected a float type, not ${pyType(v)}`);
};
const int = (v: unknown, what: string): number => {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new BpyError('TypeError', `${what} expected an int type, not ${pyType(v)}`);
};
const bool = (v: unknown, what: string): boolean => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  throw new BpyError('TypeError', `${what} expected True/False or 0/1, not ${pyType(v)}`);
};
const str = (v: unknown, what: string): string => {
  if (typeof v === 'string') return v;
  throw new BpyError('TypeError', `${what} expected a string type, not ${pyType(v)}`);
};
const pyType = (v: unknown) => (v === null ? 'NoneType' : Array.isArray(v) ? 'list' : typeof v === 'number' ? (Number.isInteger(v) ? 'int' : 'float') : typeof v === 'string' ? 'str' : typeof v === 'boolean' ? 'bool' : 'object');
const floats = (v: unknown, n: number, what: string): number[] => {
  if (!Array.isArray(v) || v.length !== n) throw new BpyError('ValueError', `${what} sequences of size ${n} expected`);
  return v.map((x) => f32(num(x, what)));
};
const enumOf = <T extends string>(v: unknown, items: readonly T[], what: string): T => {
  const s = str(v, what);
  const hit = items.find((x) => x === s);
  if (hit === undefined) throw new BpyError('TypeError', `${what} enum "${s}" not found in (${items.map((x) => `'${x}'`).join(', ')})`);
  return hit;
};
const vec3 = (v: unknown, what: string): Vec3 => {
  const a = floats(v, 3, what);
  return [at(a, 0), at(a, 1), at(a, 2)];
};
const matrix = (v: unknown, what: string): Mat4 => {
  if (!Array.isArray(v)) throw new BpyError('TypeError', `${what} expected a Matrix`);
  const rows = v.map((r) => (Array.isArray(r) ? r.map((x) => num(x, what)) : []));
  if (rows.length === 3 && rows.every((r) => r.length === 3)) return [...(rows[0] ?? []), 0, ...(rows[1] ?? []), 0, ...(rows[2] ?? []), 0, 0, 0, 0, 1];
  if (rows.length !== 4 || !rows.every((r) => r.length === 4)) throw new BpyError('ValueError', `${what} expected a 4x4 matrix`);
  return rows.flat();
};
const rows = (m: Mat4): number[][] => [m.slice(0, 4), m.slice(4, 8), m.slice(8, 12), m.slice(12, 16)].map((r) => r.map(f32));

const isIdKind = (k: string): k is IdKind => Object.hasOwn(ID_TYPES, k);
const ID_TYPES: Record<IdKind, string> = { objects: 'Object', meshes: 'Mesh', curves: 'Curve', materials: 'Material', cameras: 'Camera', lights: 'Light', worlds: 'World', collections: 'Collection', scenes: 'Scene' };

interface Prop {
  get(target: unknown, ref: Ref): Json;
  set?(target: unknown, v: unknown, ref: Ref): void;
}
type Method = (target: unknown, args: unknown[], kw: Record<string, unknown>, ref: Ref) => Json;

export class Session {
  blend: Blend;
  private handles = new Map<number, object>();
  private handleOf = new WeakMap<object, number>();
  private last = 0;
  /** Files written by export_scene.gltf and save_mainfile, for the host to put where they go */
  written: { path: string; bytes: Uint8Array }[] = [];
  /** The paths of every file written in this session */
  wrote: string[] = [];
  /** The file the session was opened from (save_mainfile writes it) */
  mainfile = '';
  dirty = false;
  /** Lines for the script's output: what an operator could not do in full (Blender prints these as warnings) */
  messages: string[] = [];

  constructor() {
    this.blend = factorySettings(false);
  }

  // References -------------------------------------------------------------------------------------------------
  ref(o: object, t: string, i?: number, j?: number): Wrapped {
    let h = this.handleOf.get(o);
    if (h === undefined) {
      h = ++this.last;
      this.handles.set(h, o);
      this.handleOf.set(o, h);
    }
    const r: Ref = { h, t };
    if (i !== undefined) r.i = i;
    if (j !== undefined) r.j = j;
    return { $r: r };
  }
  wrap(v: ID | null): Wrapped | null {
    return v ? this.ref(v, ID_TYPES[v.kind]) : null;
  }
  resolve(r: Ref): unknown {
    const o = this.handles.get(r.h);
    if (!o) throw new BpyError('ReferenceError', `StructRNA of type ${r.t} has been removed`);
    if (o instanceof ID && o.removed) throw new BpyError('ReferenceError', `StructRNA of type ${r.t} has been removed`);
    if ((o instanceof BMVert || o instanceof BMEdge || o instanceof BMFace) && !o.alive) throw new BpyError('ReferenceError', `BMesh data of type ${r.t} has been removed`);
    if (o instanceof BMesh && o.freed) throw new BpyError('ReferenceError', 'BMesh data of type BMesh has been removed');
    return o;
  }
  /** A value from Python: a reference becomes what it names */
  arg(v: unknown): unknown {
    if (isRecord(v) && isRecord(v.$r)) {
      const r = v.$r;
      if (typeof r.h === 'number' && typeof r.t === 'string') return this.resolve({ h: r.h, t: r.t });
    }
    if (Array.isArray(v)) return v.map((x) => this.arg(x));
    return v;
  }
  /** A NodeSocket a script passed: its node, its index and whether it is an output */
  private socketRef(v: unknown): { node: ShaderNode; i: number; j: number } | undefined {
    const r = isRecord(v) && isRecord(v.$r) ? v.$r : undefined;
    if (!r || r.t !== 'NodeSocket') return undefined;
    const node = this.arg(v);
    return node instanceof ShaderNode && typeof r.i === 'number' ? { node, i: r.i, j: r.j === 1 ? 1 : 0 } : undefined;
  }
  private obj(v: unknown, what: string): Obj {
    const o = this.arg(v);
    if (o instanceof Obj) return o;
    throw new BpyError('TypeError', `${what} expected a Object type, not ${pyType(o)}`);
  }
  math(kind: MathValue['$m'], v: MathValue['v'], owner?: [Ref, string], order?: string): MathValue {
    const m: MathValue = { $m: kind, v };
    if (owner) m.o = owner;
    if (order) m.order = order;
    return m;
  }

  // The entry -------------------------------------------------------------------------------------------------
  call(name: string, payload: string): string {
    try {
      const p: unknown = JSON.parse(payload);
      const args = Array.isArray(p) ? p : [];
      return JSON.stringify({ ok: this.dispatch(name, args) ?? null });
    } catch (e) {
      if (e instanceof BpyError) return JSON.stringify({ err: [e.pyType, e.message] });
      return JSON.stringify({ err: ['RuntimeError', `bpy internal error in ${name}: ${e instanceof Error ? e.message : String(e)}`] });
    }
  }

  private dispatch(name: string, args: unknown[]): Json {
    const [a0, a1, a2, a3] = args;
    switch (name) {
      case 'get':
        return this.get(refArg(a0), str(a1, 'name'));
      case 'set':
        this.set(refArg(a0), str(a1, 'name'), a2);
        return null;
      case 'call':
        return this.method(refArg(a0), str(a1, 'name'), Array.isArray(a2) ? a2 : [], isRecord(a3) ? a3 : {});
      case 'coll':
        return this.collection(refArg(a0), str(a1, 'name'), str(a2, 'op'), Array.isArray(a3) ? a3 : []);
      case 'op':
        return this.operator(str(a0, 'op'), isRecord(a1) ? a1 : {});
      case 'bmesh_new':
        return this.ref(new BMesh(), 'BMesh');
      case 'bmesh_op':
        return this.bmeshOp(str(a0, 'op'), isRecord(a1) ? a1 : {});
      case 'context':
        return this.context(str(a0, 'name'));
      case 'context_set':
        return this.contextSet(str(a0, 'name'), a1);
      case 'data':
        return this.data(str(a0, 'kind'));
      case 'scene_summary':
        return sceneSummary(this, this.wrote);
      case 'take_written': {
        this.wrote.push(...this.written.map((f) => f.path));
        const files = this.written.map((f) => ({ path: f.path, b64: toBase64(f.bytes) }));
        const messages = this.messages;
        this.written = [];
        this.messages = [];
        return { files, messages };
      }
      default:
        throw new BpyError('RuntimeError', `bpy internal error: unknown call ${name}`);
    }
  }

  // Properties ------------------------------------------------------------------------------------------------
  private get(ref: Ref, name: string): Json {
    const target = this.resolve(ref);
    const prop = this.props(ref.t)[name];
    if (!prop) throw missing(ref.t, name);
    return prop.get(target, ref);
  }
  private set(ref: Ref, name: string, v: unknown): void {
    const target = this.resolve(ref);
    const prop = this.props(ref.t)[name];
    if (!prop) throw missing(ref.t, name);
    if (!prop.set) throw new BpyError('AttributeError', `bpy_struct: attribute "${name}" from "${ref.t}" is read-only`);
    prop.set(target, this.arg(v), ref);
    this.dirty = true;
  }
  private method(ref: Ref, name: string, args: unknown[], kw: Record<string, unknown>): Json {
    const target = this.resolve(ref);
    const m = this.methods(ref.t)[name];
    if (!m) throw missing(ref.t, name);
    const out = m(target, args.map((a) => this.arg(a)), Object.fromEntries(Object.entries(kw).map(([k, v]) => [k, this.arg(v)])), ref);
    this.dirty = true;
    return out;
  }

  private propCache = new Map<string, Record<string, Prop>>();
  private props(t: string): Record<string, Prop> {
    let p = this.propCache.get(t);
    if (!p) {
      p = this.buildProps(t);
      this.propCache.set(t, p);
    }
    return p;
  }

  // Each type's properties
  private buildProps(t: string): Record<string, Prop> {
    if (t.endsWith('Modifier')) return this.modifierProps(t);
    const id = (): Record<string, Prop> => ({
      name: { get: (o) => (o instanceof ID ? o.name : ''), set: (o, v) => o instanceof ID && this.blend.rename(o, str(v, 'name')) },
      users: { get: (o) => (o instanceof ID ? this.blend.users(o) : 0) },
      use_fake_user: { get: (o) => o instanceof ID && o.useFakeUser, set: (o, v) => o instanceof ID && (o.useFakeUser = bool(v, 'use_fake_user')) },
      name_full: { get: (o) => (o instanceof ID ? o.name : '') }
    });
    /** A float, boolean or enum property on a field of a class */
    const field = (cls: abstract new (...a: never[]) => object, key: string, write: (v: unknown) => unknown): Prop => ({
      get: (o) => {
        const v: unknown = o instanceof cls ? Reflect.get(o, key) : null;
        return v;
      },
      set: (o, v) => {
        if (o instanceof cls) Reflect.set(o, key, write(v));
      }
    });
    const f = (cls: abstract new (...a: never[]) => object, key: string, min = -Infinity, max = Infinity): Prop => field(cls, key, (v) => f32(Math.min(max, Math.max(min, num(v, key)))));
    const b = (cls: abstract new (...a: never[]) => object, key: string): Prop => field(cls, key, (v) => bool(v, key));
    const e = (cls: abstract new (...a: never[]) => object, key: string, items: readonly string[]): Prop => field(cls, key, (v) => enumOf(v, items, key));
    switch (t) {
      case 'Object':
        return {
          ...id(),
          type: { get: (o) => (o instanceof Obj ? o.type : null) },
          is_evaluated: { get: (o) => o instanceof Obj && this.originals.has(o) },
          original: { get: (o) => (o instanceof Obj ? this.wrap(this.originals.get(o) ?? o) : null) },
          data: {
            get: (o) => (o instanceof Obj ? this.wrap(o.data) : null),
            set: (o, v) => {
              if (!(o instanceof Obj)) return;
              if (o.type === 'MESH' && v instanceof Mesh) o.data = v;
              else if (o.type === 'CAMERA' && v instanceof Camera) o.data = v;
              else if (o.type === 'LIGHT' && v instanceof Light) o.data = v;
              else throw new BpyError('TypeError', `bpy_struct: item.attr = val: Object.data: can't assign data of this type to a ${o.type} object`);
            }
          },
          location: this.vecProp('location', 'Vector'),
          scale: this.vecProp('scale', 'Vector'),
          delta_location: this.vecProp('deltaLocation', 'Vector'),
          rotation_euler: {
            get: (o, r) => (o instanceof Obj ? this.math('Euler', [...o.rotationEuler], [r, 'rotation_euler'], o.rotationMode.length === 3 ? o.rotationMode : 'XYZ') : null),
            set: (o, v) => o instanceof Obj && (o.rotationEuler = f32v(vec3(v, 'rotation_euler')))
          },
          rotation_quaternion: {
            get: (o, r) => (o instanceof Obj ? this.math('Quaternion', [...o.rotationQuaternion], [r, 'rotation_quaternion']) : null),
            set: (o, v) => {
              if (!(o instanceof Obj)) return;
              const q = floats(v, 4, 'rotation_quaternion');
              o.rotationQuaternion = [at(q, 0), at(q, 1), at(q, 2), at(q, 3)];
            }
          },
          rotation_axis_angle: {
            get: (o, r) => (o instanceof Obj ? this.math('Array', [...o.rotationAxisAngle], [r, 'rotation_axis_angle']) : null),
            set: (o, v) => {
              if (!(o instanceof Obj)) return;
              const q = floats(v, 4, 'rotation_axis_angle');
              o.rotationAxisAngle = [at(q, 0), at(q, 1), at(q, 2), at(q, 3)];
            }
          },
          rotation_mode: e(Obj, 'rotationMode', ['QUATERNION', 'XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX', 'AXIS_ANGLE']),
          dimensions: {
            get: (o, r) => (o instanceof Obj ? this.math('Vector', this.dimensions(o), [r, 'dimensions']) : null),
            set: (o, v) => {
              if (!(o instanceof Obj)) return;
              const want = vec3(v, 'dimensions');
              const bb = this.boundsSize(o);
              { const k = (i: number) => (at(bb, i) > 0 ? at(want, i) / at(bb, i) : at(o.scale, i)); o.scale = f32v([k(0), k(1), k(2)]); }
            }
          },
          parent: {
            get: (o) => (o instanceof Obj ? this.wrap(o.parent) : null),
            set: (o, v) => {
              if (!(o instanceof Obj)) return;
              if (v !== null && !(v instanceof Obj)) throw new BpyError('TypeError', 'bpy_struct: item.attr = val: Object.parent expected a Object type');
              for (let p: Obj | null = v; p; p = p.parent) if (p === o) throw new BpyError('RuntimeError', `Loop in parents`);
              o.parent = v;
            }
          },
          matrix_world: this.matProp((o) => o.matrixWorld, (o, m) => (o.matrixWorld = m), 'matrix_world'),
          matrix_basis: this.matProp((o) => o.matrixBasis, (o, m) => (o.matrixBasis = m), 'matrix_basis'),
          matrix_local: this.matProp(
            (o) => (o.parent ? mul(o.matrixParentInverse, o.matrixBasis) : o.matrixBasis),
            (o, m) => (o.matrixBasis = o.parent ? mul(invert(o.matrixParentInverse), m) : m),
            'matrix_local'
          ),
          matrix_parent_inverse: this.matProp((o) => o.matrixParentInverse, (o, m) => (o.matrixParentInverse = m.map(f32)), 'matrix_parent_inverse'),
          hide_viewport: b(Obj, 'hideViewport'),
          hide_render: b(Obj, 'hideRender'),
          display_type: e(Obj, 'displayType', ['BOUNDS', 'WIRE', 'SOLID', 'TEXTURED']),
          active_material_index: {
            get: (o) => (o instanceof Obj ? o.activeMaterialIndex : 0),
            set: (o, v) => o instanceof Obj && (o.activeMaterialIndex = Math.max(0, Math.min(int(v, 'active_material_index'), Math.max(o.slotCount - 1, 0))))
          },
          active_material: {
            get: (o) => (o instanceof Obj ? this.wrap(o.slotMaterialAt(o.activeMaterialIndex)) : null),
            set: (o, v) => {
              if (!(o instanceof Obj)) return;
              if (v !== null && !(v instanceof Material)) throw new BpyError('TypeError', 'Object.active_material expected a Material type');
              if (!(o.data instanceof Mesh)) throw unsupported(`active_material on a ${o.type} object`, 'Give materials to mesh objects.');
              if (!o.slotCount) o.data.materials.push(v);
              else if (o.slotLink[o.activeMaterialIndex] === 'OBJECT') o.slotMaterial[o.activeMaterialIndex] = v;
              else o.data.materials[o.activeMaterialIndex] = v;
            }
          },
          children: { get: (o) => (o instanceof Obj ? this.blend.objects.filter((c) => c.parent === o).map((c) => this.wrap(c)) : []) },
          users_collection: { get: (o) => (o instanceof Obj ? this.blend.usersCollection(o).map((c) => (c === this.blend.scene.collection ? this.ref(c, 'Collection') : this.wrap(c))) : []) },
          mode: { get: (o) => (o instanceof Obj && o === this.blend.viewLayer.active ? this.blend.mode : 'OBJECT') }
        };
      case 'Mesh':
        return {
          ...id(),
          ...this.countProps(),
          is_editmode: { get: () => false }
        };
      case 'MeshVertex':
        return {
          co: {
            get: (o, r) => (o instanceof Mesh ? this.math('Vector', o.data.vert(r.i ?? 0), [r, 'co']) : null),
            set: (o, v, r) => o instanceof Mesh && o.data.setVert(r.i ?? 0, vec3(v, 'co'))
          },
          index: { get: (_o, r) => r.i ?? 0 },
          normal: { get: (o, r) => (o instanceof Mesh ? this.math('Vector', o.data.vertexNormals()[r.i ?? 0] ?? [0, 0, 0]) : null) },
          select: selectProp('vert'),
          hide: { get: () => false }
        };
      case 'MeshPolygon':
        return {
          index: { get: (_o, r) => r.i ?? 0 },
          vertices: {
            get: (o, r) => (o instanceof Mesh ? this.math('Array', o.data.faceVerts(r.i ?? 0)) : null),
            set: (o, v, r) => {
              if (!(o instanceof Mesh) || !Array.isArray(v)) return;
              const st = at(o.data.loopStart, r.i ?? 0);
              v.forEach((x, k) => (o.data.loopVert[st + k] = int(x, 'vertices')));
            }
          },
          loop_start: { get: (o, r) => (o instanceof Mesh ? at(o.data.loopStart, r.i ?? 0) : 0) },
          loop_total: { get: (o, r) => (o instanceof Mesh ? at(o.data.loopTotal, r.i ?? 0) : 0) },
          loop_indices: { get: (o, r) => (o instanceof Mesh ? Array.from({ length: at(o.data.loopTotal, r.i ?? 0) }, (_, k) => at(o.data.loopStart, r.i ?? 0) + k) : []) },
          use_smooth: {
            get: (o, r) => (o instanceof Mesh ? !o.data.sharpFace[r.i ?? 0] : false),
            set: (o, v, r) => o instanceof Mesh && (o.data.sharpFace[r.i ?? 0] = !bool(v, 'use_smooth'))
          },
          material_index: {
            get: (o, r) => (o instanceof Mesh ? at(o.data.materialIndex, r.i ?? 0) : 0),
            set: (o, v, r) => o instanceof Mesh && (o.data.materialIndex[r.i ?? 0] = Math.max(0, Math.min(32766, int(v, 'material_index'))))
          },
          normal: { get: (o, r) => (o instanceof Mesh ? this.math('Vector', o.data.faceNormal(r.i ?? 0).map(f32)) : null) },
          center: { get: (o, r) => (o instanceof Mesh ? this.math('Vector', o.data.faceCenter(r.i ?? 0).map(f32)) : null) },
          area: { get: (o, r) => (o instanceof Mesh ? f32(meshFaceArea(o.data, r.i ?? 0)) : 0) },
          select: selectProp('face'),
          hide: { get: () => false }
        };
      case 'MeshEdge':
        return {
          index: { get: (_o, r) => r.i ?? 0 },
          vertices: { get: (o, r) => (o instanceof Mesh ? this.math('Array', [at(o.data.edges, (r.i ?? 0) * 2), at(o.data.edges, (r.i ?? 0) * 2 + 1)]) : null) },
          key: { get: (o, r) => (o instanceof Mesh ? [Math.min(at(o.data.edges, (r.i ?? 0) * 2), at(o.data.edges, (r.i ?? 0) * 2 + 1)), Math.max(at(o.data.edges, (r.i ?? 0) * 2), at(o.data.edges, (r.i ?? 0) * 2 + 1))] : null) },
          use_edge_sharp: {
            get: (o, r) => (o instanceof Mesh ? !!o.data.sharpEdge[r.i ?? 0] : false),
            set: (o, v, r) => o instanceof Mesh && (o.data.sharpEdge[r.i ?? 0] = bool(v, 'use_edge_sharp'))
          },
          select: selectProp('edge')
        };
      case 'MeshLoop':
        return {
          index: { get: (_o, r) => r.i ?? 0 },
          vertex_index: {
            get: (o, r) => (o instanceof Mesh ? at(o.data.loopVert, r.i ?? 0) : 0),
            set: (o, v, r) => o instanceof Mesh && (o.data.loopVert[r.i ?? 0] = int(v, 'vertex_index'))
          },
          normal: { get: (o, r) => (o instanceof Mesh ? this.math('Vector', (o.data.cornerNormals()[r.i ?? 0] ?? [0, 0, 0]).map(f32)) : null) }
        };
      case 'MeshUVLoopLayer':
        return {
          name: {
            get: (o, r) => (o instanceof Mesh ? (o.data.uvLayers[r.i ?? 0]?.name ?? '') : ''),
            set: (o, v, r) => {
              const l = o instanceof Mesh ? o.data.uvLayers[r.i ?? 0] : undefined;
              if (l) l.name = str(v, 'name');
            }
          },
          active: { get: (o, r) => o instanceof Mesh && o.data.activeUv === (r.i ?? 0), set: (o, v, r) => o instanceof Mesh && bool(v, 'active') && (o.data.activeUv = r.i ?? 0) },
          active_render: { get: (_o, r) => (r.i ?? 0) === 0 }
        };
      case 'MeshUVLoop':
        return {
          uv: {
            get: (o, r) => {
              const l = o instanceof Mesh ? o.data.uvLayers[r.j ?? 0] : undefined;
              return l ? this.math('Vector', [at(l.uv, (r.i ?? 0) * 2), at(l.uv, (r.i ?? 0) * 2 + 1)], [r, 'uv']) : null;
            },
            set: (o, v, r) => {
              const l = o instanceof Mesh ? o.data.uvLayers[r.j ?? 0] : undefined;
              const uv = floats(v, 2, 'uv');
              if (l) {
                l.uv[(r.i ?? 0) * 2] = at(uv, 0);
                l.uv[(r.i ?? 0) * 2 + 1] = at(uv, 1);
              }
            }
          }
        };
      case 'Material':
        return {
          ...id(),
          use_nodes: { get: () => true, set: (_o, v) => void bool(v, 'use_nodes') },
          node_tree: { get: (o) => (o instanceof Material ? this.ref(o, 'NodeTree') : null) },
          diffuse_color: this.colorProp('diffuseColor', 4),
          metallic: f(Material, 'metallic', 0, 1),
          roughness: f(Material, 'roughness', 0, 1),
          use_backface_culling: b(Material, 'useBackfaceCulling'),
          blend_method: e(Material, 'blendMethod', ['OPAQUE', 'CLIP', 'HASHED', 'BLEND']),
          surface_render_method: e(Material, 'surfaceRenderMethod', ['DITHERED', 'BLENDED'])
        };
      case 'NodeTree':
        return { name: { get: (o) => (o instanceof Material ? 'Shader Nodetree' : o instanceof World ? 'World Nodetree' : '') }, type: { get: () => 'SHADER' } };
      case 'ShaderNode':
        return {
          name: { get: (o) => (o instanceof ShaderNode ? o.name : ''), set: (o, v) => o instanceof ShaderNode && (o.name = str(v, 'name')) },
          label: { get: () => '' },
          bl_idname: { get: (o) => (o instanceof ShaderNode ? o.idname : '') },
          type: { get: (o) => (o instanceof ShaderNode ? o.kind.type : '') },
          location: {
            get: (o, r) => (o instanceof ShaderNode ? this.math('Vector', [...o.location], [r, 'location']) : null),
            set: (o, v) => {
              if (!(o instanceof ShaderNode)) return;
              const a = floats(v, 2, 'location');
              o.location = [at(a, 0), at(a, 1)];
            }
          },
          color_ramp: {
            get: (o, r) => {
              if (!(o instanceof ShaderNode) || !o.ramp) throw missing(o instanceof ShaderNode ? o.idname : 'ShaderNode', 'color_ramp');
              return this.ref(o, 'ColorRamp', r.i);
            }
          },
          ...nodeSettingProps()
        };
      case 'ColorRamp':
        return {
          interpolation: {
            get: (o) => (o instanceof ShaderNode ? (o.ramp?.interpolation ?? '') : ''),
            set: (o, v) => o instanceof ShaderNode && o.ramp && (o.ramp.interpolation = enumOf(v, ['EASE', 'CARDINAL', 'LINEAR', 'B_SPLINE', 'CONSTANT'], 'interpolation'))
          },
          color_mode: {
            get: (o) => (o instanceof ShaderNode ? (o.ramp?.colorMode ?? '') : ''),
            set: (o, v) => o instanceof ShaderNode && o.ramp && (o.ramp.colorMode = enumOf(v, ['RGB', 'HSV', 'HSL'], 'color_mode'))
          }
        };
      case 'ColorRampElement': {
        const stop = (o: unknown, r: Ref) => (o instanceof ShaderNode ? o.ramp?.stops[r.i ?? 0] : undefined);
        return {
          position: {
            get: (o, r) => stop(o, r)?.position ?? 0,
            set: (o, v, r) => {
              const s = stop(o, r);
              if (!s || !(o instanceof ShaderNode) || !o.ramp) return;
              s.position = f32(Math.min(1, Math.max(0, num(v, 'position'))));
              // Blender keeps the stops in order of position
              o.ramp.stops.sort((a, b) => a.position - b.position);
            }
          },
          color: {
            get: (o, r) => this.math('Array', [...(stop(o, r)?.color ?? [0, 0, 0, 1])], [r, 'color']),
            set: (o, v, r) => {
              const s = stop(o, r);
              if (s) s.color = floats(v, 4, 'color').map(f32);
            }
          },
          alpha: {
            get: (o, r) => stop(o, r)?.color[3] ?? 1,
            set: (o, v, r) => {
              const s = stop(o, r);
              if (s) s.color[3] = f32(num(v, 'alpha'));
            }
          }
        };
      }
      case 'NodeSocket': {
        const sock = (o: unknown, r: Ref) => socketOf(o, r);
        return {
          name: { get: (o, r) => sock(o, r)?.n ?? '' },
          identifier: { get: (o, r) => sock(o, r)?.id ?? '' },
          enabled: { get: (o, r) => !sock(o, r)?.off },
          is_output: { get: (_o, r) => r.j === 1 },
          is_linked: { get: (o, r) => (o instanceof ShaderNode ? this.isLinked(o, sock(o, r)?.id ?? '', r.j === 1) : false) },
          type: { get: (o, r) => sock(o, r)?.t ?? '' },
          node: { get: (o) => (o instanceof ShaderNode ? this.ref(o, 'ShaderNode') : null) },
          default_value: {
            get: (o, r) => {
              const s = sock(o, r);
              if (!(o instanceof ShaderNode) || !s || s.d === undefined) throw missing(`NodeSocket${s?.t === 'SHADER' ? 'Shader' : ''}`, 'default_value');
              const v = r.j === 1 ? s.d : o.inputs.get(s.id);
              if (v === undefined) throw missing('NodeSocket', 'default_value');
              return Array.isArray(v) ? this.math(v.length === 3 && s.t !== 'RGBA' ? 'Vector' : 'Array', [...v], [r, 'default_value']) : v;
            },
            set: (o, v, r) => {
              const s = sock(o, r);
              if (!(o instanceof ShaderNode) || !s || r.j === 1) return;
              const old = o.inputs.get(s.id);
              if (old === undefined) throw missing('NodeSocketShader', 'default_value');
              if (Array.isArray(old)) o.inputs.set(s.id, floats(v, old.length, `${s.n} default_value`).map(f32));
              else if (typeof old === 'boolean') o.inputs.set(s.id, bool(v, 'default_value'));
              else if (typeof old === 'string') o.inputs.set(s.id, str(v, 'default_value'));
              else o.inputs.set(s.id, s.t === 'INT' ? int(v, 'default_value') : f32(num(v, 'default_value')));
            }
          }
        };
      }
      case 'NodeLink':
        return {
          from_node: { get: (o) => (isLink(o) ? this.ref(o.from, 'ShaderNode') : null) },
          to_node: { get: (o) => (isLink(o) ? this.ref(o.to, 'ShaderNode') : null) },
          from_socket: { get: (o) => (isLink(o) ? this.ref(o.from, 'NodeSocket', o.from.kind.outputs.findIndex((x) => x.id === o.fromSocket), 1) : null) },
          to_socket: { get: (o) => (isLink(o) ? this.ref(o.to, 'NodeSocket', o.to.kind.inputs.findIndex((x) => x.id === o.toSocket), 0) : null) },
          is_valid: { get: () => true }
        };
      case 'Curve': {
        const onlyAs = (key: string, value: string | number | null, hint: string): Prop => ({
          get: () => value,
          set: (_o, v) => {
            if (v !== value) throw unsupported(`curve.${key} = ${JSON.stringify(v)}`, hint);
          }
        });
        return {
          ...id(),
          dimensions: e(Curve, 'dimensions', ['2D', '3D']),
          bevel_depth: f(Curve, 'bevelDepth'),
          bevel_resolution: field(Curve, 'bevelResolution', (v) => Math.min(32, Math.max(0, int(v, 'bevel_resolution')))),
          resolution_u: field(Curve, 'resolutionU', (v) => Math.min(1024, Math.max(1, int(v, 'resolution_u')))),
          render_resolution_u: { get: () => 0, set: (_o, v) => void int(v, 'render_resolution_u') },
          use_fill_caps: b(Curve, 'useFillCaps'),
          extrude: f(Curve, 'extrude', 0),
          fill_mode: {
            get: (o) => (o instanceof Curve && o.dimensions === '3D' ? 'FULL' : 'NONE'),
            set: (o, v) => {
              const m = enumOf(v, ['FULL', 'BACK', 'FRONT', 'HALF', 'NONE', 'BOTH'], 'fill_mode');
              if (!(o instanceof Curve) || m !== (o.dimensions === '3D' ? 'FULL' : 'NONE')) throw unsupported(`curve.fill_mode = '${m}'`, "Leave fill_mode as it is ('FULL' for a 3D curve).");
            }
          },
          twist_mode: onlyAs('twist_mode', 'MINIMUM', "Leave twist_mode at 'MINIMUM'."),
          bevel_mode: onlyAs('bevel_mode', 'ROUND', "Leave bevel_mode at 'ROUND'."),
          offset: onlyAs('offset', 0, 'Leave offset at 0.'),
          twist_smooth: onlyAs('twist_smooth', 0, 'Leave twist_smooth at 0.'),
          use_radius: { get: () => true, set: (_o, v) => void bool(v, 'use_radius') },
          bevel_object: onlyAs('bevel_object', null, 'Use bevel_depth for a round tube.'),
          taper_object: onlyAs('taper_object', null, 'Use the points\' radius to vary the thickness.')
        };
      }
      case 'Spline': {
        const sp = (o: unknown, r: Ref): Spline | undefined => (o instanceof Curve ? o.splines[r.i ?? 0] : undefined);
        const sfield = <K extends keyof Spline>(key: K, write: (v: unknown) => Spline[K]): Prop => ({
          get: (o, r) => {
            const v = sp(o, r)?.[key];
            return typeof v === 'object' ? null : (v ?? null);
          },
          set: (o, v, r) => {
            const x = sp(o, r);
            if (x) x[key] = write(v);
          }
        });
        return {
          type: { get: (o, r) => sp(o, r)?.type ?? '' },
          resolution_u: sfield('resolutionU', (v) => Math.min(1024, Math.max(1, int(v, 'resolution_u')))),
          use_cyclic_u: sfield('useCyclicU', (v) => bool(v, 'use_cyclic_u')),
          use_smooth: sfield('useSmooth', (v) => bool(v, 'use_smooth')),
          material_index: sfield('materialIndex', (v) => Math.max(0, int(v, 'material_index'))),
          use_endpoint_u: { get: () => false, set: (_o, v) => void bool(v, 'use_endpoint_u') },
          order_u: { get: () => 4, set: (_o, v) => void int(v, 'order_u') }
        };
      }
      case 'BezierSplinePoint': {
        const pt = (o: unknown, r: Ref): BezierPoint | undefined => (o instanceof Curve ? o.splines[r.i ?? 0]?.bezierPoints[r.j ?? 0] : undefined);
        const handles = (o: unknown, r: Ref) => {
          if (o instanceof Curve) {
            const s = o.splines[r.i ?? 0];
            if (s) calcHandles(s);
          }
        };
        const vec = (key: 'co' | 'handleLeft' | 'handleRight', py: string): Prop => ({
          get: (o, r) => {
            if (key !== 'co') handles(o, r);
            const p = pt(o, r);
            return p ? this.math('Vector', [...p[key]], [r, py]) : null;
          },
          set: (o, v, r) => {
            const p = pt(o, r);
            if (!p) return;
            p[key] = f32v(vec3(v, py));
            // A handle moved by hand is no longer automatic, as in Blender
            if (key === 'handleLeft' && (p.handleLeftType === 'AUTO' || p.handleLeftType === 'VECTOR')) p.handleLeftType = 'FREE';
            if (key === 'handleRight' && (p.handleRightType === 'AUTO' || p.handleRightType === 'VECTOR')) p.handleRightType = 'FREE';
          }
        });
        const kinds: HandleType[] = ['FREE', 'AUTO', 'VECTOR', 'ALIGNED'];
        const htype = (key: 'handleLeftType' | 'handleRightType', py: string): Prop => ({
          get: (o, r) => pt(o, r)?.[key] ?? '',
          set: (o, v, r) => {
            const p = pt(o, r);
            if (p) p[key] = enumOf(v, kinds, py);
          }
        });
        const num1 = (key: 'radius' | 'tilt', py: string): Prop => ({
          get: (o, r) => pt(o, r)?.[key] ?? 0,
          set: (o, v, r) => {
            const p = pt(o, r);
            if (p) p[key] = f32(num(v, py));
          }
        });
        return {
          co: vec('co', 'co'),
          handle_left: vec('handleLeft', 'handle_left'),
          handle_right: vec('handleRight', 'handle_right'),
          handle_left_type: htype('handleLeftType', 'handle_left_type'),
          handle_right_type: htype('handleRightType', 'handle_right_type'),
          radius: num1('radius', 'radius'),
          tilt: num1('tilt', 'tilt'),
          select_control_point: { get: () => false, set: (_o, v) => void bool(v, 'select_control_point') }
        };
      }
      case 'SplinePoint': {
        const pt = (o: unknown, r: Ref): SplinePoint | undefined => (o instanceof Curve ? o.splines[r.i ?? 0]?.points[r.j ?? 0] : undefined);
        const num1 = (key: 'radius' | 'tilt' | 'weight', py: string): Prop => ({
          get: (o, r) => pt(o, r)?.[key] ?? 0,
          set: (o, v, r) => {
            const p = pt(o, r);
            if (p) p[key] = f32(num(v, py));
          }
        });
        return {
          co: {
            get: (o, r) => {
              const p = pt(o, r);
              return p ? this.math('Vector', [...p.co], [r, 'co']) : null;
            },
            set: (o, v, r) => {
              const p = pt(o, r);
              if (!p) return;
              const a = floats(v, Array.isArray(v) && v.length === 3 ? 3 : 4, 'co').map(f32);
              p.co = [at(a, 0), at(a, 1), at(a, 2), a.length > 3 ? at(a, 3) : p.co[3]];
            }
          },
          radius: num1('radius', 'radius'),
          tilt: num1('tilt', 'tilt'),
          weight: num1('weight', 'weight')
        };
      }
      case 'Camera':
        return {
          ...id(),
          type: e(Camera, 'type', ['PERSP', 'ORTHO']),
          lens: f(Camera, 'lens', 1),
          sensor_width: f(Camera, 'sensorWidth', 1),
          sensor_height: f(Camera, 'sensorHeight', 1),
          sensor_fit: e(Camera, 'sensorFit', ['AUTO', 'HORIZONTAL', 'VERTICAL']),
          clip_start: f(Camera, 'clipStart', 1e-6),
          clip_end: f(Camera, 'clipEnd', 1e-6),
          ortho_scale: f(Camera, 'orthoScale', 0),
          shift_x: f(Camera, 'shiftX'),
          shift_y: f(Camera, 'shiftY'),
          lens_unit: { get: () => 'MILLIMETERS' },
          angle: {
            get: (o) => (o instanceof Camera ? f32(o.angle) : 0),
            set: (o, v) => o instanceof Camera && (o.lens = f32(o.sensorWidth / 2 / Math.tan(num(v, 'angle') / 2)))
          }
        };
      case 'Light':
        return {
          ...id(),
          type: e(Light, 'type', ['POINT', 'SUN', 'SPOT', 'AREA']),
          energy: f(Light, 'energy'),
          color: this.colorProp('color', 3),
          shadow_soft_size: f(Light, 'shadowSoftSize', 0),
          spot_size: f(Light, 'spotSize', (1 * Math.PI) / 180, Math.PI),
          spot_blend: f(Light, 'spotBlend', 0, 1),
          angle: f(Light, 'angle', 0, Math.PI),
          shape: e(Light, 'shape', ['SQUARE', 'RECTANGLE', 'DISK', 'ELLIPSE']),
          size: f(Light, 'size', 0),
          size_y: f(Light, 'sizeY', 0),
          use_custom_distance: b(Light, 'useCustomDistance'),
          cutoff_distance: f(Light, 'cutoffDistance', 0),
          exposure: f(Light, 'exposure'),
          normalize: b(Light, 'normalize'),
          use_shadow: { get: () => true, set: (_o, v) => void bool(v, 'use_shadow') }
        };
      case 'World':
        return {
          ...id(),
          color: this.colorProp('color', 3),
          use_nodes: { get: () => true, set: (_o, v) => void bool(v, 'use_nodes') },
          node_tree: { get: (o) => (o instanceof World ? this.ref(o, 'NodeTree') : null) }
        };
      case 'Collection':
        return {
          ...id(),
          hide_viewport: b(Collection, 'hideViewport'),
          hide_render: b(Collection, 'hideRender'),
          all_objects: { get: (o) => (o instanceof Collection ? allObjects(o).map((x) => this.wrap(x)) : []) }
        };
      case 'Scene':
        return {
          ...id(),
          collection: { get: (o) => (o instanceof Scene ? this.ref(o.collection, 'Collection') : null) },
          camera: {
            get: (o) => (o instanceof Scene ? this.wrap(o.camera) : null),
            set: (o, v) => {
              if (!(o instanceof Scene)) return;
              if (v !== null && !(v instanceof Obj)) throw new BpyError('TypeError', 'Scene.camera expected a Object type');
              o.camera = v;
            }
          },
          world: {
            get: (o) => (o instanceof Scene ? this.wrap(o.world) : null),
            set: (o, v) => {
              if (!(o instanceof Scene)) return;
              if (v !== null && !(v instanceof World)) throw new BpyError('TypeError', 'Scene.world expected a World type');
              o.world = v;
            }
          },
          render: { get: (o) => (o instanceof Scene ? this.ref(o, 'RenderSettings') : null) },
          cursor: { get: (o) => (o instanceof Scene ? this.ref(o, 'View3DCursor') : null) },
          unit_settings: { get: (o) => (o instanceof Scene ? this.ref(o, 'UnitSettings') : null) },
          frame_current: { get: (o) => (o instanceof Scene ? o.frameCurrent : 1), set: (o, v) => o instanceof Scene && (o.frameCurrent = int(v, 'frame_current')) },
          frame_start: { get: (o) => (o instanceof Scene ? o.frameStart : 1), set: (o, v) => o instanceof Scene && (o.frameStart = int(v, 'frame_start')) },
          frame_end: { get: (o) => (o instanceof Scene ? o.frameEnd : 250), set: (o, v) => o instanceof Scene && (o.frameEnd = int(v, 'frame_end')) }
        };
      case 'RenderSettings':
        return {
          resolution_x: { get: (o) => (o instanceof Scene ? o.resolutionX : 0), set: (o, v) => o instanceof Scene && (o.resolutionX = Math.max(4, int(v, 'resolution_x'))) },
          resolution_y: { get: (o) => (o instanceof Scene ? o.resolutionY : 0), set: (o, v) => o instanceof Scene && (o.resolutionY = Math.max(4, int(v, 'resolution_y'))) },
          resolution_percentage: { get: (o) => (o instanceof Scene ? o.resolutionPercentage : 0), set: (o, v) => o instanceof Scene && (o.resolutionPercentage = int(v, 'resolution_percentage')) },
          pixel_aspect_x: f(Scene, 'pixelAspectX', 1),
          pixel_aspect_y: f(Scene, 'pixelAspectY', 1),
          engine: e(Scene, 'engine', ['BLENDER_EEVEE', 'BLENDER_WORKBENCH', 'CYCLES'])
        };
      case 'UnitSettings':
        // Kept for scripts that set them; Blender's glTF export does not read them
        return {
          system: e(Scene, 'unitSystem', ['NONE', 'METRIC', 'IMPERIAL']),
          system_rotation: e(Scene, 'unitRotation', ['DEGREES', 'RADIANS']),
          scale_length: f(Scene, 'unitScale', 1e-5, 1e5),
          length_unit: e(Scene, 'lengthUnit', ['ADAPTIVE', 'KILOMETERS', 'METERS', 'CENTIMETERS', 'MILLIMETERS', 'MICROMETERS', 'MILES', 'FEET', 'INCHES', 'THOU']),
          mass_unit: e(Scene, 'massUnit', ['ADAPTIVE', 'TONNES', 'KILOGRAMS', 'GRAMS', 'MILLIGRAMS', 'POUNDS', 'OUNCES']),
          use_separate: b(Scene, 'unitSeparate')
        };
      case 'View3DCursor':
        return {
          location: {
            get: (_o, r) => this.math('Vector', [...this.blend.cursor], [r, 'location']),
            set: (_o, v) => (this.blend.cursor = f32v(vec3(v, 'location')))
          }
        };
      case 'ViewLayer':
        return { name: { get: () => this.blend.viewLayer.name }, depsgraph: { get: () => this.ref(this.depsgraph, 'Depsgraph') } };
      case 'Depsgraph':
        return { scene: { get: () => this.wrap(this.blend.scene) }, view_layer: { get: () => this.ref(this.blend.viewLayer, 'ViewLayer') } };
      case 'MaterialSlot':
        return {
          material: {
            get: (o, r) => (o instanceof Obj ? this.wrap(o.slotMaterialAt(r.i ?? 0)) : null),
            set: (o, v, r) => {
              if (!(o instanceof Obj) || !(o.data instanceof Mesh)) return;
              if (v !== null && !(v instanceof Material)) throw new BpyError('TypeError', 'MaterialSlot.material expected a Material type');
              if (o.slotLink[r.i ?? 0] === 'OBJECT') o.slotMaterial[r.i ?? 0] = v;
              else o.data.materials[r.i ?? 0] = v;
            }
          },
          link: {
            get: (o, r) => (o instanceof Obj ? (o.slotLink[r.i ?? 0] ?? 'DATA') : 'DATA'),
            set: (o, v, r) => o instanceof Obj && (o.slotLink[r.i ?? 0] = enumOf(v, ['DATA', 'OBJECT'] as const, 'link'))
          },
          name: { get: (o, r) => (o instanceof Obj ? (o.slotMaterialAt(r.i ?? 0)?.name ?? '') : '') }
        };
      case 'BMesh':
        return { is_wrapped: { get: () => false }, select_mode: { get: () => ['VERT'] } };
      case 'BMVert':
        return {
          co: {
            get: (o, r) => (o instanceof BMVert ? this.math('Vector', [...o.co], [r, 'co']) : null),
            set: (o, v) => o instanceof BMVert && (o.co = f32v(vec3(v, 'co')))
          },
          index: { get: (o) => (o instanceof BMVert ? o.index : -1), set: (o, v) => o instanceof BMVert && (o.index = int(v, 'index')) },
          select: b(BMVert, 'select'),
          hide: b(BMVert, 'hide'),
          is_valid: { get: (o) => o instanceof BMVert && o.alive },
          normal: { get: (o, r) => (o instanceof BMVert ? this.math('Vector', this.bmVertNormal(r, o)) : null) }
        };
      case 'BMEdge':
        return {
          index: { get: (o) => (o instanceof BMEdge ? o.index : -1), set: (o, v) => o instanceof BMEdge && (o.index = int(v, 'index')) },
          verts: { get: (o) => (o instanceof BMEdge ? [this.ref(o.v1, 'BMVert'), this.ref(o.v2, 'BMVert')] : []) },
          select: b(BMEdge, 'select'),
          hide: b(BMEdge, 'hide'),
          smooth: b(BMEdge, 'smooth'),
          seam: b(BMEdge, 'seam'),
          is_valid: { get: (o) => o instanceof BMEdge && o.alive },
          is_boundary: { get: (o) => o instanceof BMEdge && this.edgeFaces(o) === 1 },
          is_manifold: { get: (o) => o instanceof BMEdge && this.edgeFaces(o) === 2 },
          is_wire: { get: (o) => o instanceof BMEdge && this.edgeFaces(o) === 0 }
        };
      case 'BMFace':
        return {
          index: { get: (o) => (o instanceof BMFace ? o.index : -1), set: (o, v) => o instanceof BMFace && (o.index = int(v, 'index')) },
          verts: { get: (o) => (o instanceof BMFace ? o.verts.map((v) => this.ref(v, 'BMVert')) : []) },
          normal: {
            get: (o, r) => (o instanceof BMFace ? this.math('Vector', o.normal.map(f32), [r, 'normal']) : null),
            set: (o, v) => o instanceof BMFace && (o.normal = f32v(vec3(v, 'normal')))
          },
          smooth: b(BMFace, 'smooth'),
          select: b(BMFace, 'select'),
          hide: b(BMFace, 'hide'),
          material_index: { get: (o) => (o instanceof BMFace ? o.materialIndex : 0), set: (o, v) => o instanceof BMFace && (o.materialIndex = int(v, 'material_index')) },
          is_valid: { get: (o) => o instanceof BMFace && o.alive }
        };
      case 'BMLoop':
        return {
          vert: { get: (o, r) => (o instanceof BMFace ? this.ref(o.verts[r.i ?? 0] ?? o.verts[0] ?? new BMVert([0, 0, 0]), 'BMVert') : null) },
          face: { get: (o) => (o instanceof BMFace ? this.ref(o, 'BMFace') : null) },
          index: { get: (_o, r) => r.i ?? 0 }
        };
      case 'BMLoopUV':
        return {
          uv: {
            get: (o, r) => {
              if (!(o instanceof BMFace)) return null;
              const uv = this.bmUv(o, r.j ?? 0);
              return this.math('Vector', [at(uv, (r.i ?? 0) * 2), at(uv, (r.i ?? 0) * 2 + 1)], [r, 'uv']);
            },
            set: (o, v, r) => {
              if (!(o instanceof BMFace)) return;
              const uv = this.bmUv(o, r.j ?? 0);
              const a = floats(v, 2, 'uv');
              uv[(r.i ?? 0) * 2] = at(a, 0);
              uv[(r.i ?? 0) * 2 + 1] = at(a, 1);
            }
          }
        };
      default:
        return {};
    }
  }

  /** A modifier's properties: its name and switches, and the settings of its type (modifier-rna.json) */
  private modifierProps(t: string): Record<string, Prop> {
    const type = Object.keys(MOD_CLASS).find((k) => MOD_CLASS[k] === t) ?? '';
    const props: Record<string, Prop> = {
      name: { get: (o) => (isModifier(o) ? o.name : ''), set: (o, v) => isModifier(o) && (o.name = str(v, 'name')) },
      type: { get: (o) => (isModifier(o) ? o.type : '') },
      show_viewport: { get: (o) => isModifier(o) && o.showViewport, set: (o, v) => isModifier(o) && (o.showViewport = bool(v, 'show_viewport')) },
      show_render: { get: (o) => isModifier(o) && o.showRender, set: (o, v) => isModifier(o) && (o.showRender = bool(v, 'show_render')) },
      show_in_editmode: { get: () => true, set: () => undefined },
      show_on_cage: { get: () => false, set: () => undefined },
      show_expanded: { get: () => true, set: () => undefined }
    };
    const fixed = MODIFIERS.get(type)?.fixed ?? {};
    for (const [k, p] of Object.entries(MODIFIER_RNA[type] ?? {})) {
      props[k] = {
        get: (o, r) => {
          if (!isModifier(o)) return null;
          const v = o.settings.get(k);
          if (p.t === 'ptr') return v instanceof ID ? this.wrap(v) : null;
          if (Array.isArray(v)) return p.flag ? v.filter((x): x is string => typeof x === 'string') : this.math(p.t === 'float' && v.length === 3 ? 'Vector' : 'Array', p.t === 'bool' ? v.map((x) => x === true) : v.map(Number), [r, k]);
          return typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : null;
        },
        set: (o, raw) => {
          if (!isModifier(o)) return;
          const v = modifierValue(p, raw, `${t}.${k}`);
          if (v instanceof Obj && v.modifiers.includes(o)) throw new BpyError('TypeError', `bpy_struct: item.attr = val: ${t}.${k} ID type does not support assignment to itself`);
          const same = JSON.stringify(v === null || v instanceof ID ? null : v) === JSON.stringify(p.d) && !(v instanceof ID);
          const hint = fixed[k];
          if (hint !== undefined && !same) throw unsupported(`${t}.${k} other than ${JSON.stringify(p.d)}`, hint);
          o.settings.set(k, v);
          // Simple Deform keeps one value for its angle (twist, bend) and its factor (taper, stretch)
          if (type === 'SIMPLE_DEFORM' && (k === 'angle' || k === 'factor')) o.settings.set(k === 'angle' ? 'factor' : 'angle', v);
        }
      };
    }
    return props;
  }

  /** Evaluated objects (evaluated_get), each with the object it came from */
  private originals = new WeakMap<Obj, Obj>();
  private readonly depsgraph = { depsgraph: true };
  private depsgraphArg(v: unknown): void {
    if (v !== this.depsgraph) throw new BpyError('TypeError', `Object.evaluated_get(): expected a Depsgraph, not ${pyType(v)}`);
  }
  /** The object as the depsgraph evaluates it: a copy, outside bpy.data, whose mesh has the modifiers applied */
  evaluatedObject(o: Obj): Obj {
    if (this.originals.has(o)) return o;
    if (!(o.data instanceof Mesh)) return o;
    const me = new Mesh();
    me.name = o.data.name;
    me.data = evaluatedMesh(o, o.data);
    me.materials = [...o.data.materials];
    const e = new Obj(me);
    e.name = o.name;
    Object.assign(e, { location: [...o.location], rotationMode: o.rotationMode, rotationEuler: [...o.rotationEuler], rotationQuaternion: [...o.rotationQuaternion], rotationAxisAngle: [...o.rotationAxisAngle], scale: [...o.scale], deltaLocation: [...o.deltaLocation], parent: o.parent, matrixParentInverse: [...o.matrixParentInverse] });
    e.slotLink = [...o.slotLink];
    e.slotMaterial = [...o.slotMaterial];
    for (const [k, v] of o.props) e.props.set(k, v);
    this.originals.set(e, o);
    return e;
  }

  private bmeshOf = new WeakMap<object, BMesh>();
  private bmUv(f: BMFace, layer: number): number[] {
    const bm = this.bmeshOf.get(f);
    const name = bm?.uvLayers[layer] ?? 'UVMap';
    let uv = f.uv.get(name);
    if (!uv) {
      uv = Array.from({ length: f.verts.length * 2 }, () => 0);
      f.uv.set(name, uv);
    }
    return uv;
  }
  private bmVertNormal(_r: Ref, v: BMVert): number[] {
    const bm = this.bmeshOf.get(v);
    if (!bm) return [0, 0, 0];
    let n: Vec3 = [0, 0, 0];
    for (const f of bm.facesOfVert(v)) n = add(n, f.normal);
    return normalize(n).map(f32);
  }

  private vecProp(key: 'location' | 'scale' | 'deltaLocation', kind: 'Vector'): Prop {
    const pyName = key === 'deltaLocation' ? 'delta_location' : key;
    return {
      get: (o, r) => (o instanceof Obj ? this.math(kind, [...o[key]], [r, pyName]) : null),
      set: (o, v) => o instanceof Obj && (o[key] = f32v(vec3(v, pyName)))
    };
  }
  private colorProp(key: 'diffuseColor' | 'color', n: number): Prop {
    return {
      get: (o, r) => {
        const c = o instanceof Material && key === 'diffuseColor' ? o.diffuseColor : o instanceof Light || o instanceof World ? o.color : null;
        return c ? this.math(n === 3 ? 'Color' : 'Array', [...c], [r, key === 'diffuseColor' ? 'diffuse_color' : 'color']) : null;
      },
      set: (o, v) => {
        const c = floats(v, n, key === 'diffuseColor' ? 'diffuse_color' : 'color');
        if (o instanceof Material && key === 'diffuseColor') o.diffuseColor = c;
        else if (o instanceof Light || o instanceof World) o.color = c;
      }
    };
  }
  private matProp(get: (o: Obj) => Mat4, set: (o: Obj, m: Mat4) => void, name: string): Prop {
    return {
      get: (o, r) => (o instanceof Obj ? this.math('Matrix', rows(get(o)), [r, name]) : null),
      set: (o, v) => o instanceof Obj && set(o, matrix(v, name))
    };
  }
  private countProps(): Record<string, Prop> {
    return {};
  }
  private isLinked(n: ShaderNode, socket: string, output: boolean): boolean {
    const t = this.treeOf(n);
    return !!t && (output ? t.links.some((l) => l.from === n && l.fromSocket === socket) : linkedInput(t, n, socket));
  }
  /** The material or world whose tree holds the node */
  private treeOf(n: ShaderNode): Material | World | undefined {
    return [...this.blend.materials, ...this.blend.worlds].find((m) => m.nodes.includes(n));
  }

  /** The object's bounding box size in its own axes, before scale */
  boundsSize(o: Obj): Vec3 {
    if (!(o.data instanceof Mesh) || !o.data.data.vertCount) return [0, 0, 0];
    const me = evaluatedMesh(o, o.data);
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < me.vertCount; v++) {
      const p = me.vert(v);
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(at(min, i), at(p, i));
        max[i] = Math.max(at(max, i), at(p, i));
      }
    }
    return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  }
  dimensions(o: Obj): number[] {
    const bb = this.boundsSize(o);
    return bb.map((x, i) => f32(x * Math.abs(at(o.scale, i))));
  }

  // Methods ---------------------------------------------------------------------------------------------------
  private methods(t: string): Record<string, Method> {
    switch (t) {
      case 'Object':
        return {
          select_set: (o, a, kw) => {
            if (o instanceof Obj) this.blend.select(o, bool(a[0] ?? kw.state, 'state'));
            return null;
          },
          select_get: (o) => o instanceof Obj && this.blend.viewLayer.selected.has(o),
          hide_set: (o, a, kw) => {
            if (o instanceof Obj) o.hidden = bool(a[0] ?? kw.state, 'state');
            return null;
          },
          hide_get: (o) => o instanceof Obj && o.hidden,
          visible_get: (o) => o instanceof Obj && this.blend.inViewLayer(o) && !o.hidden && !o.hideViewport,
          copy: (o) => {
            if (!(o instanceof Obj)) return null;
            const c = this.blend.newObject(o.name, o.data);
            Object.assign(c, { location: [...o.location], rotationEuler: [...o.rotationEuler], rotationQuaternion: [...o.rotationQuaternion], scale: [...o.scale], rotationMode: o.rotationMode, parent: o.parent, matrixParentInverse: [...o.matrixParentInverse] });
            c.slotLink = [...o.slotLink];
            c.slotMaterial = [...o.slotMaterial];
            c.modifiers = o.modifiers.map((m) => ({ ...m, settings: new Map(m.settings) }));
            for (const [k, v] of o.props) c.props.set(k, v);
            return this.wrap(c);
          },
          evaluated_get: (o, a, kw) => {
            this.depsgraphArg(a[0] ?? kw.depsgraph);
            return o instanceof Obj ? this.wrap(this.evaluatedObject(o)) : null;
          },
          to_mesh: (o, a, kw) => {
            if (!(o instanceof Obj)) return null;
            if (a[1] ?? kw.depsgraph) this.depsgraphArg(a[1] ?? kw.depsgraph);
            const me = new Mesh();
            me.name = o.data instanceof Mesh ? o.data.name : o.name;
            if (o.data instanceof Mesh) {
              me.data = o.data.data.copy();
              me.materials = [...o.data.materials];
            } else throw unsupported(`Object.to_mesh() on a ${o.type} object`, 'Call it on mesh objects.');
            return this.ref(me, 'Mesh');
          },
          to_mesh_clear: () => null,
          ...this.customPropMethods()
        };
      case 'Mesh':
        return {
          from_pydata: (o, a, kw) => {
            if (!(o instanceof Mesh)) return null;
            const [verts = kw.vertices, edges = kw.edges, faces = kw.faces] = a;
            const shadeFlat = a[3] ?? kw.shade_flat ?? true;
            fromPydata(o.data, verts, edges, faces, bool(shadeFlat, 'shade_flat'));
            return null;
          },
          update: (o, a, kw) => {
            if (o instanceof Mesh && bool(a[0] ?? kw.calc_edges ?? false, 'calc_edges')) o.data.calcEdges();
            return null;
          },
          validate: (o) => (o instanceof Mesh ? validate(o.data) : false),
          transform: (o, a, kw) => {
            if (o instanceof Mesh) o.data.transform(matrix(a[0] ?? kw.matrix, 'matrix'));
            return null;
          },
          shade_smooth: (o) => {
            if (o instanceof Mesh) o.data.sharpFace = o.data.sharpFace.map(() => false);
            if (o instanceof Mesh) o.data.sharpEdge = o.data.sharpEdge.map(() => false);
            return null;
          },
          shade_flat: (o) => {
            if (o instanceof Mesh) o.data.sharpFace = o.data.sharpFace.map(() => true);
            return null;
          },
          clear_geometry: (o) => {
            if (o instanceof Mesh) {
              o.data = new MeshData();
              o.data.uvLayers = [];
            }
            return null;
          },
          copy: (o) => {
            if (!(o instanceof Mesh)) return null;
            const c = this.blend.newMesh(o.name);
            c.data = o.data.copy();
            c.materials = [...o.materials];
            return this.wrap(c);
          },
          calc_loop_triangles: () => null,
          ...this.customPropMethods()
        };
      case 'Material':
      case 'Camera':
      case 'Light':
      case 'World':
      case 'Collection':
      case 'Scene':
        return {
          copy: (o) => {
            if (o instanceof Material) {
              const c = this.blend.newMaterial(o.name);
              Object.assign(c, { diffuseColor: [...o.diffuseColor], metallic: o.metallic, roughness: o.roughness, useBackfaceCulling: o.useBackfaceCulling, blendMethod: o.blendMethod });
              Object.assign(c, copyTree(o));
              return this.wrap(c);
            }
            throw unsupported(`${t}.copy()`, 'Make a new one with bpy.data.*.new instead.');
          },
          ...this.customPropMethods()
        };
      case 'ViewLayer':
        return { update: () => null };
      case 'Depsgraph':
        return { update: () => null };
      case 'BMesh':
        return {
          free: (o) => {
            if (o instanceof BMesh) {
              o.clear();
              o.freed = true;
            }
            return null;
          },
          to_mesh: (o, a, kw) => {
            const me = a[0] ?? kw.mesh;
            if (!(o instanceof BMesh) || !(me instanceof Mesh)) throw new BpyError('TypeError', 'to_mesh(mesh): expected a Mesh');
            o.check();
            const data = o.toMesh();
            me.data = data;
            return null;
          },
          from_object: (o, a) => {
            const obj = a[0];
            this.depsgraphArg(a[1]);
            if (!(o instanceof BMesh) || !(obj instanceof Obj) || !(obj.data instanceof Mesh)) throw new BpyError('TypeError', 'from_object(object, depsgraph): expected a mesh Object');
            o.fromMesh(this.originals.has(obj) ? obj.data.data : evaluatedMesh(obj, obj.data));
            this.adopt(o);
            return null;
          },
          from_mesh: (o, a, kw) => {
            const me = a[0] ?? kw.mesh;
            if (!(o instanceof BMesh) || !(me instanceof Mesh)) throw new BpyError('TypeError', 'from_mesh(mesh): expected a Mesh');
            o.fromMesh(me.data);
            this.adopt(o);
            return null;
          },
          normal_update: (o) => {
            if (o instanceof BMesh) o.normalUpdate();
            return null;
          },
          clear: (o) => {
            if (o instanceof BMesh) o.clear();
            return null;
          },
          copy: (o) => {
            if (!(o instanceof BMesh)) return null;
            const c = new BMesh();
            c.fromMesh(o.toMesh());
            this.adopt(c);
            return this.ref(c, 'BMesh');
          },
          calc_volume: (o, a, kw) => (o instanceof BMesh ? bmVolume(o, bool(a[0] ?? kw.signed ?? false, 'signed')) : 0),
          seq_new: (o, a) => this.bmSeqNew(o, a),
          seq_len: (o, a) => (o instanceof BMesh ? this.bmSeq(o, str(a[0], 'seq')).length : 0),
          seq_item: (o, a) => {
            if (!(o instanceof BMesh)) return null;
            const seq = str(a[0], 'seq');
            const all = this.bmSeq(o, seq);
            if (!o.lookup.has(seq)) throw new BpyError('IndexError', `BMElemSeq[index]: outdated internal index table, run ensure_lookup_table() first`);
            const i = int(a[1], 'index');
            const e = all[i < 0 ? all.length + i : i];
            if (!e) throw new BpyError('IndexError', `BMElemSeq[index]: index ${i} out of range`);
            return this.bmRef(e);
          },
          seq_all: (o, a) => (o instanceof BMesh ? this.bmSeq(o, str(a[0], 'seq')).map((e) => this.bmRef(e)) : []),
          seq_lookup: (o, a) => {
            if (o instanceof BMesh) o.lookup.add(str(a[0], 'seq'));
            return null;
          },
          seq_index_update: (o, a) => {
            if (o instanceof BMesh) this.bmSeq(o, str(a[0], 'seq')).forEach((e, i) => (e.index = i));
            return null;
          },
          seq_remove: (o, a) => {
            if (!(o instanceof BMesh)) return null;
            const e = a[1];
            if (e instanceof BMFace) o.killFace(e);
            else if (e instanceof BMEdge) o.killEdge(e);
            else if (e instanceof BMVert) o.killVert(e);
            o.lookup.clear();
            return null;
          },
          seq_get: (o, a) => {
            if (!(o instanceof BMesh)) return null;
            const vs = Array.isArray(a[1]) ? a[1].filter((x): x is BMVert => x instanceof BMVert) : [];
            const seq = str(a[0], 'seq');
            const hit = seq === 'faces' ? o.faceWithVerts(vs) : vs.length === 2 && vs[0] && vs[1] ? o.edgeBetween(vs[0], vs[1]) : undefined;
            return hit ? this.bmRef(hit) : (a[2] ?? null);
          },
          uv_layers: (o) => (o instanceof BMesh ? [...o.uvLayers] : []),
          uv_layer_new: (o, a) => {
            if (!(o instanceof BMesh)) return null;
            let name = typeof a[0] === 'string' ? a[0] : 'UVMap';
            for (let i = 1; o.uvLayers.includes(name); i++) name = `UVMap.${String(i).padStart(3, '0')}`;
            o.uvLayers.push(name);
            for (const f of o.faces.all) f.uv.set(name, Array.from({ length: f.verts.length * 2 }, () => 0));
            return o.uvLayers.length - 1;
          }
        };
      case 'BMVert':
        return {
          link_faces: (o) => (o instanceof BMVert ? (this.bmeshOf.get(o)?.facesOfVert(o) ?? []).map((f) => this.bmRef(f)) : []),
          link_edges: (o) => (o instanceof BMVert ? (this.bmeshOf.get(o)?.edgesOfVert(o) ?? []).map((e) => this.bmRef(e)) : []),
          copy_from: () => null
        };
      case 'BMEdge':
        return {
          link_faces: (o) => (o instanceof BMEdge ? (this.bmeshOf.get(o)?.facesOfEdge(o) ?? []).map((f) => this.bmRef(f)) : []),
          other_vert: (o, a) => (o instanceof BMEdge && a[0] instanceof BMVert ? (a[0] === o.v1 ? this.bmRef(o.v2) : a[0] === o.v2 ? this.bmRef(o.v1) : null) : null),
          calc_length: (o) => (o instanceof BMEdge ? length(sub(o.v1.co, o.v2.co)) : 0)
        };
      case 'BMFace':
        return {
          edges: (o) => (o instanceof BMFace ? (this.bmeshOf.get(o)?.faceEdges(o) ?? []).map((e) => this.bmRef(e)) : []),
          calc_center_median: (o) => (o instanceof BMFace ? this.math('Vector', faceCenter(o).map(f32)) : null),
          calc_center_bounds: (o) => {
            if (!(o instanceof BMFace)) return null;
            const lo = [0, 1, 2].map((i) => Math.min(...o.verts.map((v) => at(v.co, i))));
            const hi = [0, 1, 2].map((i) => Math.max(...o.verts.map((v) => at(v.co, i))));
            return this.math('Vector', lo.map((x, i) => f32((x + at(hi, i)) / 2)));
          },
          calc_area: (o) => (o instanceof BMFace ? faceArea(o) : 0),
          normal_update: (o) => {
            const bm = o instanceof BMFace ? this.bmeshOf.get(o) : undefined;
            if (o instanceof BMFace && bm) o.normal = bm.calcNormal(o);
            return null;
          },
          normal_flip: (o) => {
            const bm = o instanceof BMFace ? this.bmeshOf.get(o) : undefined;
            if (o instanceof BMFace && bm) bm.reverseFace(o);
            return null;
          },
          copy_from: () => null
        };
      default:
        return {};
    }
  }

  private customPropMethods(): Record<string, Method> {
    return {
      prop_get: (o, a) => {
        if (!(o instanceof ID)) return null;
        const k = str(a[0], 'key');
        if (!o.props.has(k)) throw new BpyError('KeyError', `'bpy_struct[key]: key "${k}" not found'`);
        return o.props.get(k) ?? null;
      },
      prop_set: (o, a) => {
        if (!(o instanceof ID)) return null;
        const v = a[1];
        const ok = (x: unknown): boolean => typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean' || (Array.isArray(x) && x.every(ok)) || (isRecord(x) && Object.values(x).every(ok));
        if (!ok(v)) throw unsupported('A custom property of this type (an ID or other object)', 'Store numbers, strings, lists or dicts of them.');
        o.props.set(str(a[0], 'key'), v);
        return null;
      },
      prop_del: (o, a) => {
        if (o instanceof ID && !o.props.delete(str(a[0], 'key'))) throw new BpyError('KeyError', `'del bpy_struct[key]: key "${String(a[0])}" not found'`);
        return null;
      },
      prop_keys: (o) => (o instanceof ID ? [...o.props.keys()] : [])
    };
  }

  // BMesh helpers ---------------------------------------------------------------------------------------------
  adopt(bm: BMesh): void {
    for (const e of [...bm.verts.all, ...bm.edges.all, ...bm.faces.all]) this.bmeshOf.set(e, bm);
  }
  private edgeFaces(e: BMEdge): number {
    return this.bmeshOf.get(e)?.facesOfEdge(e).length ?? 0;
  }

  bmRef(e: BMElem): Wrapped {
    return this.ref(e, e instanceof BMVert ? 'BMVert' : e instanceof BMEdge ? 'BMEdge' : 'BMFace');
  }
  bmSeq(bm: BMesh, seq: string): BMElem[] {
    bm.check();
    return seq === 'verts' ? bm.verts.all : seq === 'edges' ? bm.edges.all : bm.faces.all;
  }
  private bmSeqNew(o: unknown, a: unknown[]): Json {
    if (!(o instanceof BMesh)) return null;
    o.check();
    const seq = str(a[0], 'seq');
    o.lookup.delete(seq);
    if (seq === 'verts') {
      const v = o.newVert(a[1] === undefined || a[1] === null ? [0, 0, 0] : vec3(a[1], 'verts.new(co)'));
      this.bmeshOf.set(v, o);
      return this.bmRef(v);
    }
    const vs = Array.isArray(a[1]) ? a[1] : [];
    if (!vs.every((v): v is BMVert => v instanceof BMVert)) throw new BpyError('TypeError', `${seq}.new(verts): expected a sequence of BMVert`);
    if (seq === 'edges') {
      if (vs.length !== 2) throw new BpyError('ValueError', 'edges.new(): sequence must have 2 vertices');
      const [p, q] = vs;
      if (!p || !q) return null;
      const e = o.newEdge(p, q);
      this.bmeshOf.set(e, o);
      return this.bmRef(e);
    }
    const f = o.newFace(vs);
    this.adopt(o);
    return this.bmRef(f);
  }

  // Collections -----------------------------------------------------------------------------------------------
  private collection(ref: Ref, name: string, op: string, args: unknown[]): Json {
    const items = this.collItems(ref, name);
    const a = args.map((x) => this.arg(x));
    // By name, else by identifier (a node socket's)
    const find = (list: unknown[], key: string) => {
      const i = list.findIndex((x) => items.key(x) === key);
      return i >= 0 || !items.alias ? i : list.findIndex((x) => items.alias?.(x) === key);
    };
    switch (op) {
      case 'len':
        return items.list().length;
      case 'all':
        return items.list().map((x) => items.wrap(x));
      case 'item': {
        const list = items.list();
        const k = a[0];
        if (typeof k === 'number') {
          const i = k < 0 ? list.length + k : k;
          const x = list[i];
          if (x === undefined) throw new BpyError('IndexError', `bpy_prop_collection[index]: index ${k} out of range, size ${list.length}`);
          return items.wrap(x);
        }
        const key = str(k, 'key');
        const i = find(list, key);
        if (i < 0) throw new BpyError('KeyError', `'bpy_prop_collection[key]: key "${key}" not found'`);
        return items.wrap(list[i]);
      }
      case 'get': {
        const key = str(a[0], 'key');
        const hit = items.list()[find(items.list(), key)];
        return hit === undefined ? (args[1] ?? null) : items.wrap(hit);
      }
      case 'find': {
        return find(items.list(), str(a[0], 'key'));
      }
      case 'keys':
        return items.list().map((x) => items.key(x));
      case 'contains': {
        const k = a[0];
        return typeof k === 'string' ? find(items.list(), k) >= 0 : items.list().includes(k);
      }
      default: {
        const fn = items.ops?.[op];
        if (!fn) throw missing(`bpy_prop_collection (${name})`, op);
        this.dirty = true;
        return fn(a, {}, args);
      }
    }
  }

  private collItems(ref: Ref, name: string): { list(): unknown[]; wrap(x: unknown): Json; key(x: unknown): string; alias?(x: unknown): string | undefined; ops?: Record<string, (a: unknown[], kw: Record<string, unknown>, raw: unknown[]) => Json> } {
    const target = ref.h === 0 ? null : this.resolve(ref);
    const idList = (kind: IdKind) => ({
      list: () => this.blend.list(kind),
      wrap: (x: unknown) => (x instanceof ID ? this.wrap(x) : null),
      key: (x: unknown) => (x instanceof ID ? x.name : '')
    });
    const keyOf = (x: unknown) => (x instanceof ID ? x.name : '');
    const wrapId = (x: unknown) => (x instanceof ID ? (x instanceof Collection && x === this.blend.scene.collection ? this.ref(x, 'Collection') : this.wrap(x)) : null);
    if (ref.t === 'BlendData') {
      const kind = name;
      if (!isIdKind(kind)) throw missing('BlendData', name);
      const base = idList(kind);
      return {
        ...base,
        ops: {
          new: (a) => this.dataNew(kind, a),
          new_from_object: (a) => {
            const obj = a[0];
            if (kind !== 'meshes') throw missing(`bpy_prop_collection (${kind})`, 'new_from_object');
            if (!(obj instanceof Obj)) throw new BpyError('TypeError', 'BlendDataMeshes.new_from_object(): error with argument 1, "object" - expected a Object type');
            if (!(obj.data instanceof Mesh)) throw unsupported(`new_from_object() on a ${obj.type} object`, 'Use mesh objects.');
            const me = this.blend.newMesh(obj.data.name);
            me.data = obj.data.data.copy();
            me.materials = [...obj.data.materials];
            return this.wrap(me);
          },
          remove: (a) => {
            const x = a[0];
            if (!(x instanceof ID) || x.kind !== kind) throw new BpyError('TypeError', `BlendData${ID_TYPES[kind]}this.remove(): expected a ${ID_TYPES[kind]}`);
            this.blend.remove(x);
            return null;
          }
        }
      };
    }
    if (target instanceof Collection && name === 'objects') {
      return {
        list: () => target.objects,
        wrap: wrapId,
        key: keyOf,
        ops: {
          link: (a) => {
            this.blend.link(target, this.obj(a[0], 'link'));
            return null;
          },
          unlink: (a) => {
            this.blend.unlink(target, this.obj(a[0], 'unlink'));
            return null;
          }
        }
      };
    }
    if (target instanceof Collection && name === 'children') {
      return {
        list: () => target.children,
        wrap: wrapId,
        key: keyOf,
        ops: {
          link: (a) => {
            const c = a[0];
            if (!(c instanceof Collection)) throw new BpyError('TypeError', 'children.link(): expected a Collection');
            if (target.children.includes(c)) throw new BpyError('RuntimeError', `Collection '${c.name}' already in collection '${target.name}'`);
            target.children.push(c);
            return null;
          },
          unlink: (a) => {
            target.children = target.children.filter((c) => c !== a[0]);
            return null;
          }
        }
      };
    }
    if (target instanceof Scene && name === 'objects') return { list: () => this.blend.sceneObjects(), wrap: wrapId, key: keyOf };
    if (ref.t === 'ViewLayer' && name === 'objects') return { list: () => this.blend.sceneObjects(), wrap: wrapId, key: keyOf };
    if (target instanceof Curve) {
      const cu = target;
      if (name === 'materials')
        return {
          list: () => cu.materials,
          wrap: wrapId,
          key: keyOf,
          ops: {
            append: (a) => {
              const m = a[0];
              if (m !== null && !(m instanceof Material)) throw new BpyError('TypeError', 'IDMaterials.append(): expected a Material');
              cu.materials.push(m);
              return null;
            },
            clear: () => {
              cu.materials = [];
              return null;
            }
          }
        };
      if (name === 'splines')
        return {
          list: () => cu.splines.map((_, i) => i),
          wrap: (i) => this.ref(cu, 'Spline', typeof i === 'number' ? i : 0),
          key: () => '',
          ops: {
            new: (a) => {
              const type = enumOf(a[0], ['POLY', 'BEZIER', 'NURBS'], 'type');
              if (type === 'NURBS') throw unsupported("splines.new('NURBS')", "Use 'BEZIER' or 'POLY'.");
              const sp: Spline = { type, bezierPoints: type === 'BEZIER' ? [newBezierPoint()] : [], points: type === 'POLY' ? [newSplinePoint()] : [], resolutionU: cu.resolutionU, useCyclicU: false, useSmooth: true, materialIndex: 0 };
              cu.splines.push(sp);
              return this.ref(cu, 'Spline', cu.splines.length - 1);
            },
            remove: (_a, _kw, raw) => {
              const r = isRecord(raw[0]) ? raw[0].$r : undefined;
              const i = isRecord(r) && r.t === 'Spline' && typeof r.i === 'number' ? r.i : -1;
              if (i < 0 || i >= cu.splines.length) throw new BpyError('ValueError', 'Curve.splines.remove: spline not found');
              cu.splines.splice(i, 1);
              return null;
            },
            clear: () => {
              cu.splines = [];
              return null;
            }
          }
        };
    }
    if (ref.t === 'Spline' && (name === 'bezier_points' || name === 'points') && target instanceof Curve) {
      const si = ref.i ?? 0;
      const sp = target.splines[si];
      if (!sp) throw new BpyError('ReferenceError', 'StructRNA of type Spline has been removed');
      const bez = name === 'bezier_points';
      const list = () => (bez ? sp.bezierPoints : sp.points);
      return {
        list: () => list().map((_, j) => j),
        wrap: (j) => this.ref(target, bez ? 'BezierSplinePoint' : 'SplinePoint', si, typeof j === 'number' ? j : 0),
        key: () => '',
        ops: {
          add: (a) => {
            const n = a[0] === undefined ? 1 : int(a[0], 'count');
            if (bez !== (sp.type === 'BEZIER')) throw new BpyError('TypeError', `${name}.add(): this spline has no ${name}`);
            for (let k = 0; k < n; k++) {
              if (bez) sp.bezierPoints.push(newBezierPoint());
              else sp.points.push(newSplinePoint());
            }
            return null;
          }
        }
      };
    }
    if (target instanceof Mesh) {
      const me = target;
      const sub = (t: string, n: () => number) => ({
        list: () => Array.from({ length: n() }, (_, i) => i),
        wrap: (i: unknown) => this.ref(me, t, typeof i === 'number' ? i : 0),
        key: () => ''
      });
      switch (name) {
        case 'vertices':
          return {
            ...sub('MeshVertex', () => me.data.vertCount),
            ops: {
              add: (a) => {
                const n = int(a[0], 'count');
                for (let i = 0; i < n; i++) me.data.co.push(0, 0, 0);
                return null;
              },
              foreach_get: (a) => foreachGet(me.data, 'vertices', str(a[0], 'attr')),
              foreach_set: (a) => {
                foreachSet(me.data, 'vertices', str(a[0], 'attr'), a[1]);
                return null;
              }
            }
          };
        case 'edges':
          return {
            ...sub('MeshEdge', () => me.data.edges.length / 2),
            ops: {
              add: (a) => {
                const n = int(a[0], 'count');
                for (let i = 0; i < n; i++) {
                  me.data.edges.push(0, 0);
                  me.data.sharpEdge.push(false);
                }
                return null;
              },
              foreach_get: (a) => foreachGet(me.data, 'edges', str(a[0], 'attr')),
              foreach_set: (a) => {
                foreachSet(me.data, 'edges', str(a[0], 'attr'), a[1]);
                return null;
              }
            }
          };
        case 'polygons':
          return {
            ...sub('MeshPolygon', () => me.data.faceCount),
            ops: {
              foreach_get: (a) => foreachGet(me.data, 'polygons', str(a[0], 'attr')),
              foreach_set: (a) => {
                foreachSet(me.data, 'polygons', str(a[0], 'attr'), a[1]);
                return null;
              }
            }
          };
        case 'loops':
          return {
            ...sub('MeshLoop', () => me.data.loopCount),
            ops: {
              foreach_get: (a) => foreachGet(me.data, 'loops', str(a[0], 'attr')),
              foreach_set: (a) => {
                foreachSet(me.data, 'loops', str(a[0], 'attr'), a[1]);
                return null;
              }
            }
          };
        case 'uv_layers':
          return {
            list: () => me.data.uvLayers.map((_, i) => i),
            wrap: (i) => this.ref(me, 'MeshUVLoopLayer', typeof i === 'number' ? i : 0),
            key: (i) => (typeof i === 'number' ? (me.data.uvLayers[i]?.name ?? '') : ''),
            ops: {
              new: (a) => {
                let nm = typeof a[0] === 'string' ? a[0] : 'UVMap';
                for (let i = 1; me.data.uvLayers.some((l) => l.name === nm); i++) nm = `UVMap.${String(i).padStart(3, '0')}`;
                const src = me.data.uvLayers[me.data.activeUv];
                me.data.uvLayers.push({ name: nm, uv: src ? [...src.uv] : Array.from({ length: me.data.loopCount * 2 }, () => 0) });
                if (me.data.uvLayers.length === 1) me.data.activeUv = 0;
                return this.ref(me, 'MeshUVLoopLayer', me.data.uvLayers.length - 1);
              },
              active: () => (me.data.uvLayers.length ? this.ref(me, 'MeshUVLoopLayer', me.data.activeUv) : null),
              remove: (_a, _kw, raw) => {
                const r = isRecord(raw[0]) ? raw[0].$r : undefined;
                const i = isRecord(r) && r.t === 'MeshUVLoopLayer' && typeof r.i === 'number' ? r.i : -1;
                if (i < 0 || i >= me.data.uvLayers.length) throw new BpyError('ValueError', 'Unable to remove UV layer');
                me.data.uvLayers.splice(i, 1);
                if (me.data.activeUv >= i && me.data.activeUv > 0) me.data.activeUv--;
                return null;
              }
            }
          };
        case 'uv_data': {
          const layer = ref.i ?? 0;
          return { list: () => Array.from({ length: me.data.loopCount }, (_, i) => i), wrap: (i) => this.ref(me, 'MeshUVLoop', typeof i === 'number' ? i : 0, layer), key: () => '' };
        }
        case 'materials':
          return {
            list: () => me.materials,
            wrap: wrapId,
            key: keyOf,
            ops: {
              append: (a) => {
                const m = a[0];
                if (m !== null && !(m instanceof Material)) throw new BpyError('TypeError', 'IDMaterials.append(): expected a Material');
                me.materials.push(m);
                return null;
              },
              pop: (a) => {
                const i = a[0] === undefined ? me.materials.length - 1 : int(a[0], 'index');
                const [m] = me.materials.splice(i, 1);
                return wrapId(m ?? null);
              },
              clear: () => {
                me.materials = [];
                return null;
              },
              setitem: (a) => {
                const i = int(a[0], 'index');
                const m = a[1];
                if (i < 0 || i >= me.materials.length) throw new BpyError('IndexError', `bpy_prop_collection[index] = value: index ${i} out of range`);
                if (m !== null && !(m instanceof Material)) throw new BpyError('TypeError', 'expected a Material');
                me.materials[i] = m;
                return null;
              }
            }
          };
      }
    }
    if (target instanceof Obj && name === 'material_slots') {
      return { list: () => Array.from({ length: target.slotCount }, (_, i) => i), wrap: (i) => this.ref(target, 'MaterialSlot', typeof i === 'number' ? i : 0), key: (i) => (typeof i === 'number' ? (target.slotMaterialAt(i)?.name ?? '') : '') };
    }
    if (target instanceof Obj && name === 'modifiers') {
      return {
        list: () => target.modifiers,
        wrap: (m) => (isModifier(m) ? this.ref(m, MOD_CLASS[m.type] ?? 'Modifier') : null),
        key: (m) => (isModifier(m) ? m.name : ''),
        ops: {
          new: (a) => {
            if (!(target.data instanceof Mesh)) throw unsupported(`Modifiers on a ${target.type} object`, 'Add modifiers to mesh objects.');
            const m = newModifier(target, str(a[0], 'name'), str(a[1], 'type'));
            return this.ref(m, MOD_CLASS[m.type] ?? 'Modifier');
          },
          remove: (a) => {
            target.modifiers = target.modifiers.filter((m) => m !== a[0]);
            return null;
          },
          clear: () => {
            target.modifiers = [];
            return null;
          },
          move: (a) => {
            const from = int(a[0], 'from_index');
            const to = int(a[1], 'to_index');
            const n = target.modifiers.length;
            if (from < 0 || from >= n || to < 0 || to >= n) throw new BpyError('RuntimeError', 'Error: Cannot move modifier beyond the end of the stack');
            const [m] = target.modifiers.splice(from, 1);
            if (m) target.modifiers.splice(to, 0, m);
            return null;
          }
        }
      };
    }
    if ((target instanceof Material || target instanceof World) && (name === 'nodes' || name === 'links')) {
      if (name === 'links') {
        return {
          list: () => target.links,
          wrap: (l) => (isLink(l) ? this.ref(l, 'NodeLink') : null),
          key: () => '',
          ops: {
            new: (_a, _kw, raw) => {
              const [from, to] = [this.socketRef(raw[0]), this.socketRef(raw[1])];
              if (!from || !to) throw new BpyError('TypeError', 'NodeLinks.new(): error with argument 1, "input" - Function.input expected a NodeSocket type');
              // Either order works, as in Blender: the output feeds the input
              const [out, inp] = from.j === 1 ? [from, to] : [to, from];
              if (out.j !== 1 || inp.j === 1 || !target.nodes.includes(out.node) || !target.nodes.includes(inp.node)) throw new BpyError('RuntimeError', 'Error: Same input/output direction of sockets');
              const fromSocket = out.node.kind.outputs[out.i]?.id ?? '';
              const toSocket = inp.node.kind.inputs[inp.i]?.id ?? '';
              // An input takes one link: a new one replaces it
              target.links = target.links.filter((l) => !(l.to === inp.node && l.toSocket === toSocket));
              const link: NodeLink = { from: out.node, fromSocket, to: inp.node, toSocket };
              target.links.push(link);
              return this.ref(link, 'NodeLink');
            },
            remove: (a) => {
              const l = this.arg(a[0]);
              target.links = target.links.filter((x) => x !== l);
              return null;
            },
            clear: () => {
              target.links = [];
              return null;
            }
          }
        };
      }
      return {
        list: () => target.nodes,
        wrap: (n) => (n instanceof ShaderNode ? this.ref(n, 'ShaderNode') : null),
        key: (n) => (n instanceof ShaderNode ? n.name : ''),
        ops: {
          new: (a) => {
            const type = str(a[0], 'type');
            const kind = NODE_TYPES[type];
            if (!kind) throw new BpyError('RuntimeError', `Error: Node type ${type} undefined`);
            const taken = new Set(target.nodes.map((n) => n.name));
            let name = kind.name;
            for (let k = 1; taken.has(name); k++) name = `${kind.name}.${String(k).padStart(3, '0')}`;
            const n = new ShaderNode(name, type);
            target.nodes.push(n);
            return this.ref(n, 'ShaderNode');
          },
          remove: (a) => {
            const n = this.arg(a[0]);
            if (!(n instanceof ShaderNode) || !target.nodes.includes(n)) throw new BpyError('RuntimeError', 'Error: Unable to locate node in node tree');
            target.nodes = target.nodes.filter((x) => x !== n);
            target.links = target.links.filter((l) => l.from !== n && l.to !== n);
            return null;
          },
          clear: () => {
            target.nodes = [];
            target.links = [];
            return null;
          }
        }
      };
    }
    if (target instanceof ShaderNode && (name === 'inputs' || name === 'outputs')) {
      const outputs = name === 'outputs';
      const sockets = outputs ? target.kind.outputs : target.kind.inputs;
      return {
        list: () => sockets.map((_, i) => i),
        wrap: (i) => this.ref(target, 'NodeSocket', typeof i === 'number' ? i : 0, outputs ? 1 : 0),
        key: (i) => (typeof i === 'number' ? (sockets[i]?.n ?? '') : ''),
        alias: (i) => (typeof i === 'number' ? sockets[i]?.id : undefined)
      };
    }
    if (target instanceof ShaderNode && name === 'elements' && target.ramp) {
      const ramp = target.ramp;
      return {
        list: () => ramp.stops.map((_, i) => i),
        wrap: (i) => this.ref(target, 'ColorRampElement', typeof i === 'number' ? i : 0),
        key: () => '',
        ops: {
          new: (a) => {
            if (ramp.stops.length >= 32) throw new BpyError('RuntimeError', 'Error: Unable to add element to colorband (limit 32)');
            const position = f32(num(a[0], 'position'));
            const color = rampColor(ramp.stops, position);
            ramp.stops.push({ position, color });
            ramp.stops.sort((x, y) => x.position - y.position);
            return this.ref(target, 'ColorRampElement', ramp.stops.findIndex((x) => x.position === position && x.color === color));
          },
          remove: (_a, _kw, raw) => {
            const e = isRecord(raw[0]) ? raw[0].$r : undefined;
            const i = isRecord(e) && typeof e.i === 'number' ? e.i : -1;
            if (ramp.stops.length <= 1) throw new BpyError('RuntimeError', 'Error: Unable to remove last element from colorband');
            if (i < 0 || i >= ramp.stops.length) throw new BpyError('ValueError', 'Element not found in element collection or last element');
            ramp.stops.splice(i, 1);
            return null;
          }
        }
      };
    }
    throw missing(ref.t, name);
  }

  private dataNew(kind: IdKind, a: unknown[]): Json {
    const name = str(a[0], 'name');
    switch (kind) {
      case 'objects': {
        const d = a[1] ?? null;
        if (d !== null && !(d instanceof Mesh || d instanceof Curve || d instanceof Camera || d instanceof Light)) {
          throw d instanceof ID ? unsupported(`An object with data of type ${ID_TYPES[d.kind]}`, 'Use a mesh, curve, camera or light, or None for an empty.') : new BpyError('TypeError', 'BlendDataObjects.new(): expected an ID type or None');
        }
        return this.wrap(this.blend.newObject(name, d));
      }
      case 'meshes':
        return this.wrap(this.blend.newMesh(name));
      case 'curves': {
        const type = enumOf(a[1], ['CURVE', 'SURFACE', 'FONT'], 'type');
        if (type !== 'CURVE') throw unsupported(`bpy.data.curves.new(type='${type}')`, "Use type='CURVE'.");
        return this.wrap(this.blend.newCurve(name));
      }
      case 'materials':
        return this.wrap(this.blend.newMaterial(name));
      case 'cameras':
        return this.wrap(this.blend.newCamera(name));
      case 'lights':
        return this.wrap(this.blend.newLight(name, enumOf<LightType>(a[1], ['POINT', 'SUN', 'SPOT', 'AREA'], 'type')));
      case 'worlds':
        return this.wrap(this.blend.newWorld(name));
      case 'collections':
        return this.wrap(this.blend.newCollection(name));
      case 'scenes':
        throw unsupported('bpy.data.scenes.new()', 'Work in the one scene, bpy.context.scene.');
    }
  }

  private data(kind: string): Json {
    if (kind in ID_TYPES) return { $r: { h: 0, t: 'BlendData' }, kind };
    throw missing('BlendData', kind);
  }

  // Context ---------------------------------------------------------------------------------------------------
  private context(name: string): Json {
    const b = this.blend;
    switch (name) {
      case 'filepath':
        return this.mainfile;
      case 'is_dirty':
        return this.dirty;
      case 'is_saved':
        return this.mainfile !== '';
      case 'active_object':
      case 'object':
        return this.wrap(b.viewLayer.active);
      case 'selected_objects':
        return b.selectedObjects().map((o) => this.wrap(o));
      case 'scene':
        return this.wrap(b.scene);
      case 'collection':
        return b.activeCollection === b.scene.collection ? this.ref(b.activeCollection, 'Collection') : this.wrap(b.activeCollection);
      case 'view_layer':
        return this.ref(b.viewLayer, 'ViewLayer');
      case 'mode':
        return b.mode === 'EDIT' ? 'EDIT_MESH' : 'OBJECT';
      case 'active':
        return this.wrap(b.viewLayer.active);
      case 'visible_objects':
        return b.sceneObjects().filter((o) => !o.hidden && !o.hideViewport).map((o) => this.wrap(o));
      case 'depsgraph':
        return this.ref(this.depsgraph, 'Depsgraph');
      default:
        throw missing('Context', name);
    }
  }
  private contextSet(name: string, v: unknown): Json {
    if (name === 'active') {
      const o = this.arg(v);
      if (o !== null && !(o instanceof Obj)) throw new BpyError('TypeError', 'LayerObjects.active expected a Object type');
      if (o && !this.blend.inViewLayer(o)) throw new BpyError('ValueError', `ViewLayer: object "${o.name}" not found in view layer`);
      this.blend.viewLayer.active = o;
      return null;
    }
    throw new BpyError('AttributeError', `bpy_struct: attribute "${name}" from "Context" is read-only`);
  }

  // Operators -------------------------------------------------------------------------------------------------
  private operator(op: string, kw: Record<string, unknown>): Json {
    const fn = OPERATORS[op];
    if (!fn) {
      const [mod] = op.split('.');
      throw mod && KNOWN_OP_MODULES.has(mod) ? unsupported(`bpy.ops.${op}`, opHint(op)) : new BpyError('AttributeError', `Calling operator "bpy.ops.${op}" error, could not be found`);
    }
    checkArgs(op, kw, OP_ARGS.ops);
    const args = new OpArgs(op, kw, this);
    const said = this.messages.length;
    let result: Json;
    try {
      result = fn(this, args);
      args.done();
    } catch (e) {
      // A failed operator reports only its error
      this.messages.length = said;
      throw e;
    }
    if (op === 'wm.read_factory_settings' || op === 'wm.read_homefile') this.dirty = false;
    else if (!LEAVES_CLEAN.has(op)) this.dirty = true;
    return result;
  }

  private bmeshOp(op: string, kw: Record<string, unknown>): Json {
    const fn = BMESH_OPS[op];
    if (!fn) throw unsupported(`bmesh.ops.${op}`, 'The supported bmesh.ops are create_cube, create_cone, create_circle, create_grid, create_uvsphere, create_icosphere, recalc_face_normals, remove_doubles, translate, scale, rotate, transform, spin, extrude_face_region, duplicate, bevel, edgeloop_fill, bisect_plane, delete and reverse_faces.');
    const bm = this.arg(kw.bm);
    if (!(bm instanceof BMesh)) throw new BpyError('TypeError', `bmesh.ops.${op}: keyword "bm" expected a BMesh`);
    bm.check();
    checkArgs(`bmesh.ops.${op}`, kw, OP_ARGS.bmesh, op, ['bm']);
    const args = new OpArgs(`bmesh.ops.${op}`, kw, this, ['bm']);
    const out = fn(this, bm, args);
    args.done();
    this.adopt(bm);
    bm.lookup.clear();
    return out;
  }

  /** The objects an object operator acts on: the selected ones in the view layer */
  selectedEditable(): Obj[] {
    return this.blend.selectedObjects();
  }

  /** Adds an object as the primitive operators do: deselects all, links it to the active collection, makes it active and selected */
  addObject(name: string, data: ObjectData, args: OpArgs): Obj {
    const b = this.blend;
    if (b.mode === 'EDIT') throw unsupported('Adding primitives in edit mode', 'Switch to object mode first: bpy.ops.object.mode_set(mode="OBJECT").');
    const o = b.newObject(name, data);
    b.link(b.activeCollection, o);
    for (const x of b.sceneObjects()) b.viewLayer.selected.delete(x);
    b.viewLayer.selected.add(o);
    b.viewLayer.active = o;
    o.location = f32v(args.vec('location', b.cursor));
    o.rotationEuler = f32v(args.vec('rotation', [0, 0, 0]));
    const sc = args.vec('scale', [0, 0, 0]);
    if (sc[0] || sc[1] || sc[2]) o.scale = f32v(sc);
    args.enum('align', ['WORLD', 'VIEW', 'CURSOR'], 'WORLD', ['WORLD']);
    if (args.bool('enter_editmode', false)) throw unsupported('enter_editmode=True', 'Edit the mesh with bmesh instead (bmesh.new(), bm.from_mesh(obj.data)).');
    return o;
  }
}

/** The arguments of one operator call: each is read once by name with its Blender default; done() fails on any left over */
export class OpArgs {
  private left: Set<string>;
  readonly op: string;
  readonly kw: Record<string, unknown>;
  readonly s: Session;
  constructor(op: string, kw: Record<string, unknown>, s: Session, skip: string[] = []) {
    this.op = op;
    this.kw = kw;
    this.s = s;
    this.left = new Set(Object.keys(kw).filter((k) => !skip.includes(k)));
  }
  /** Every argument name the operator looked for: the names it knows */
  private asked = new Set<string>();
  take(name: string): unknown {
    this.left.delete(name);
    this.asked.add(name);
    const v = this.kw[name];
    return v === undefined ? undefined : this.s.arg(v);
  }
  /** An argument that changes nothing this bpy makes (animation, skins): taken whatever it is */
  any(name: string): void {
    this.take(name);
  }
  /** The keyword arguments not taken yet */
  remaining(): string[] {
    return [...this.left];
  }
  has(name: string): boolean {
    return this.kw[name] !== undefined;
  }
  num(name: string, d: number, min = -Infinity, max = Infinity): number {
    const v = this.take(name);
    return v === undefined ? d : Math.min(max, Math.max(min, num(v, `${this.op}: ${name}`)));
  }
  int(name: string, d: number, min = -Infinity, max = Infinity): number {
    const v = this.take(name);
    return v === undefined ? d : Math.min(max, Math.max(min, int(v, `${this.op}: ${name}`)));
  }
  bool(name: string, d: boolean): boolean {
    const v = this.take(name);
    return v === undefined ? d : bool(v, `${this.op}: ${name}`);
  }
  str(name: string, d: string): string {
    const v = this.take(name);
    return v === undefined ? d : str(v, `${this.op}: ${name}`);
  }
  vec(name: string, d: Vec3): Vec3 {
    const v = this.take(name);
    return v === undefined ? [...d] : vec3(v, `${this.op}: ${name}`);
  }
  matrix(name: string): Mat4 {
    const v = this.take(name);
    return v === undefined ? identity() : matrix(v, `${this.op}: ${name}`);
  }
  /** An enum, with the values this supports: another of Blender's values fails as not supported */
  enum<T extends string>(name: string, items: readonly T[], d: T, supported: readonly T[] = items): T {
    const v = this.take(name);
    if (v === undefined) return d;
    const e = enumOf(v, items, `${this.op}: ${name}`);
    if (!supported.includes(e)) throw unsupported(`${this.op}(${name}='${e}')`, `Supported: ${supported.map((x) => `'${x}'`).join(', ')}.`);
    return e;
  }
  /** An argument Blender has that this takes only at its default */
  onlyDefault(name: string, d: unknown, hint: string): void {
    const v = this.take(name);
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(d)) throw unsupported(`${this.op}(${name}=${JSON.stringify(v)})`, hint);
  }
  elems<T>(name: string, cls: new (...a: never[]) => T): T[] {
    const v = this.take(name);
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new BpyError('TypeError', `${this.op}: keyword "${name}" expected a list of elements`);
    return v.filter((x): x is T => x instanceof cls);
  }
  geom(name: string): BMElem[] {
    const v = this.take(name);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is BMElem => x instanceof BMVert || x instanceof BMEdge || x instanceof BMFace);
  }
  done(): void {
    const [k] = this.left;
    if (k !== undefined) {
      // Not Blender's: the nearest name it knows, so the next try is right
      const near = nearestName(k, [...this.asked]);
      const hint = near ? ` Did you mean "${near}"?` : '';
      if (this.op.startsWith('bmesh.ops.')) throw new BpyError('TypeError', `${this.op}: keyword "${k}" is invalid for this operator.${hint}`);
      throw new BpyError('TypeError', `Converting py args to operator properties:: keyword "${k}" unrecognized.${hint}`);
    }
  }
}

/**
 * Fails on an argument the operator does not have before it acts, as Blender does, naming the one most likely meant
 * (op-args.json holds Blender's names, written by scripts/bpy-diff/op-args.py)
 */
function checkArgs(what: string, kw: Record<string, unknown>, table: Record<string, string[]>, key = what, skip: string[] = []): void {
  const known = table[key];
  if (!known) return;
  for (const k of Object.keys(kw)) {
    if (k.startsWith('_') || skip.includes(k) || known.includes(k)) continue;
    const near = nearestName(k, known);
    const hint = near ? ` Did you mean "${near}"?` : '';
    if (what.startsWith('bmesh.ops.')) throw new BpyError('TypeError', `${what}: keyword "${k}" is invalid for this operator.${hint}`);
    throw new BpyError('TypeError', `Converting py args to operator properties:: keyword "${k}" unrecognized.${hint}`);
  }
}

/** The known name closest to a wrong one: one holds the other, they share a word, or few letters differ */
export function nearestName(wrong: string, known: string[]): string | undefined {
  const words = (x: string): string[] => x.toLowerCase().split('_').filter(Boolean);
  const same = (a: string, b: string): boolean => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)));
  let best: { name: string; score: number } | undefined;
  for (const name of known) {
    const ws = words(name);
    const shared = words(wrong).filter((w) => ws.some((v) => same(w, v))).length;
    const d = editDistance(wrong, name);
    const score = (wrong.includes(name) || name.includes(wrong) ? 3 : 0) + shared * 2 + (d <= Math.max(2, wrong.length / 4) ? 3 - d / 2 : 0);
    if (score > 0 && (!best || score > best.score)) best = { name, score };
  }
  return best?.name;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(at(row, j) + 1, at(next, j - 1) + 1, at(row, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return at(row, b.length);
}

const refArg = (v: unknown): Ref => {
  if (isRecord(v) && isRecord(v.$r)) v = v.$r;
  if (isRecord(v) && typeof v.h === 'number' && typeof v.t === 'string') {
    const r: Ref = { h: v.h, t: v.t };
    if (typeof v.i === 'number') r.i = v.i;
    if (typeof v.j === 'number') r.j = v.j;
    return r;
  }
  throw new BpyError('TypeError', 'expected a bpy struct');
};

const isModifier = (v: unknown): v is Modifier => isRecord(v) && typeof v.type === 'string' && v.settings instanceof Map;

/** The socket a NodeSocket ref names: an input, or an output when j is 1 */
function socketOf(o: unknown, r: Ref): SocketType | undefined {
  if (!(o instanceof ShaderNode)) return undefined;
  return (r.j === 1 ? o.kind.outputs : o.kind.inputs)[r.i ?? 0];
}

/** A copy of a tree's nodes and links */
function copyTree(t: NodeTree): NodeTree {
  const map = new Map<ShaderNode, ShaderNode>();
  const nodes = t.nodes.map((n) => {
    const c = new ShaderNode(n.name, n.idname);
    for (const [k, v] of n.inputs) c.inputs.set(k, Array.isArray(v) ? [...v] : v);
    for (const [k, v] of n.props) c.props.set(k, v);
    if (n.ramp) c.ramp = { ...n.ramp, stops: n.ramp.stops.map((s) => ({ position: s.position, color: [...s.color] })) };
    c.location = [...n.location];
    map.set(n, c);
    return c;
  });
  const links = t.links.flatMap((l) => {
    const from = map.get(l.from);
    const to = map.get(l.to);
    return from && to ? [{ ...l, from, to }] : [];
  });
  return { nodes, links };
}

/** The color a ramp gives at a position, as a new stop there takes it */
function rampColor(stops: { position: number; color: number[] }[], p: number): number[] {
  const after = stops.findIndex((s) => s.position >= p);
  const b = stops[after];
  const a = stops[after - 1];
  if (!b) return [...(stops[stops.length - 1]?.color ?? [0, 0, 0, 1])];
  if (!a || b.position === a.position) return [...b.color];
  const t = (p - a.position) / (b.position - a.position);
  return a.color.map((c, k) => f32(c + ((b.color[k] ?? 0) - c) * t));
}

const isLink = (v: unknown): v is NodeLink => isRecord(v) && v.from instanceof ShaderNode && v.to instanceof ShaderNode;

/** The settings of every node type (shader-nodes.json): each node answers those of its own type */
function nodeSettingProps(): Record<string, Prop> {
  const names = new Set(Object.values(NODE_TYPES).flatMap((k) => Object.keys(k?.props ?? {})));
  return Object.fromEntries(
    [...names].map((k): [string, Prop] => [
      k,
      {
        get: (o) => {
          if (!(o instanceof ShaderNode) || !o.props.has(k)) throw missing(o instanceof ShaderNode ? o.idname : 'ShaderNode', k);
          const v = o.props.get(k);
          return typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : null;
        },
        set: (o, v) => {
          const p = o instanceof ShaderNode ? o.kind.props[k] : undefined;
          if (!(o instanceof ShaderNode) || !p) throw missing(o instanceof ShaderNode ? o.idname : 'ShaderNode', k);
          o.props.set(k, p.t === 'enum' ? enumOf(v, p.items ?? [], k) : p.t === 'bool' ? bool(v, k) : p.t === 'int' ? int(v, k) : f32(num(v, k)));
        }
      }
    ])
  );
}

function allObjects(c: Collection): Obj[] {
  const out = new Set<Obj>(c.objects);
  for (const k of c.children) for (const o of allObjects(k)) out.add(o);
  return [...out];
}

/** The error for a name: not supported when Blender 5.3 has it, Blender's own AttributeError when it does not */
/** select of a mesh's vertex, edge or face */
function selectProp(kind: 'vert' | 'edge' | 'face'): Prop {
  return {
    get: (o, r) => (o instanceof Mesh ? (o.data.select?.[kind][r.i ?? 0] ?? true) : false),
    set: (o, v, r) => {
      if (!(o instanceof Mesh)) return;
      const d = o.data;
      d.select ??= { vert: Array.from({ length: d.vertCount }, () => true), edge: Array.from({ length: d.edges.length / 2 }, () => true), face: Array.from({ length: d.faceCount }, () => true) };
      d.select[kind][r.i ?? 0] = bool(v, 'select');
    }
  };
}

/** Blender's class of each modifier type */
const MOD_CLASS: Record<string, string> = {
  MIRROR: 'MirrorModifier', SUBSURF: 'SubsurfModifier', ARRAY: 'ArrayModifier', SOLIDIFY: 'SolidifyModifier', BEVEL: 'BevelModifier', BOOLEAN: 'BooleanModifier', TRIANGULATE: 'TriangulateModifier',
  WELD: 'WeldModifier', DISPLACE: 'DisplaceModifier', SIMPLE_DEFORM: 'SimpleDeformModifier', SMOOTH: 'SmoothModifier', EDGE_SPLIT: 'EdgeSplitModifier', SCREW: 'ScrewModifier', WIREFRAME: 'WireframeModifier'
};

/** A value for a modifier setting, checked and stored as Blender stores it */
function modifierValue(p: PropRna, v: unknown, k: string): unknown {
  const clamp = (x: number) => Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, x));
  if (Array.isArray(p.d) && !p.flag) {
    const n = p.d.length;
    if (p.t === 'bool') {
      if (!Array.isArray(v) || v.length !== n) throw new BpyError('ValueError', `bpy_struct: item.attr = val: sequence expected at dimension 1, not '${pyType(v)}'`);
      return v.map((x) => bool(x, k));
    }
    return floats(v, n, k).map((x) => (p.t === 'int' ? Math.trunc(clamp(x)) : f32(clamp(x))));
  }
  switch (p.t) {
    case 'bool':
      return bool(v, k);
    case 'int':
      return clamp(int(v, k));
    case 'float':
      return f32(clamp(num(v, k)));
    case 'str':
      return str(v, k);
    case 'enum': {
      const items = p.items ?? [];
      if (p.flag) {
        const list = Array.isArray(v) ? v : [];
        return [...new Set(list.map((x) => enumOf(x, items, k)))].sort();
      }
      return enumOf(v, items, k);
    }
    case 'ptr':
      if (v === null) return null;
      if (p.fixed === 'Object' && v instanceof Obj) return v;
      if (p.fixed === 'Collection' && v instanceof Collection) return v;
      throw new BpyError('TypeError', `bpy_struct: item.attr = val: ${k} expected a ${p.fixed ?? 'ID'} type, not ${v instanceof ID ? ID_TYPES[v.kind] : pyType(v)}`);
  }
}

function missing(t: string, name: string): BpyError {
  const known = RNA[t];
  if (known?.includes(name)) return unsupported(`${t}.${name}`, 'See which properties and methods are supported in the bpy help.');
  return new BpyError('AttributeError', `'${t}' object has no attribute '${name}'`);
}

function meshFaceArea(me: MeshData, f: number): number {
  const vs = me.faceVerts(f).map((v) => me.vert(v));
  let n: Vec3 = [0, 0, 0];
  for (let i = 0; i < vs.length; i++) {
    const p = vs[i] ?? [0, 0, 0];
    const q = vs[(i + 1) % vs.length] ?? [0, 0, 0];
    n = add(n, [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]);
  }
  return length(n) / 2;
}

function bmVolume(bm: BMesh, signed: boolean): number {
  let v = 0;
  for (const f of bm.faces.all) {
    const [a, ...rest] = f.verts;
    if (!a) continue;
    for (let i = 0; i + 1 < rest.length; i++) {
      const b = rest[i]?.co ?? a.co;
      const c = rest[i + 1]?.co ?? a.co;
      v += (a.co[0] * (b[1] * c[2] - b[2] * c[1]) - a.co[1] * (b[0] * c[2] - b[2] * c[0]) + a.co[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return signed ? v : Math.abs(v);
}

/** Mesh.from_pydata, as Blender's Python does it: vertices, edges, faces, then the edges the faces need */
function fromPydata(me: MeshData, verts: unknown, edges: unknown, faces: unknown, shadeFlat: boolean): void {
  const list = (v: unknown, what: string): unknown[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new BpyError('TypeError', `from_pydata(): ${what} must be a sequence`);
    return v;
  };
  const vs = list(verts, 'vertices');
  const es = list(edges, 'edges');
  const fs = list(faces, 'faces');
  for (const v of vs) {
    const p = vec3(v, 'vertices');
    me.co.push(p[0], p[1], p[2]);
  }
  for (const e of es) {
    if (!Array.isArray(e) || e.length !== 2) throw new BpyError('ValueError', 'from_pydata(): each edge must be two indices');
    me.edges.push(int(e[0], 'edges'), int(e[1], 'edges'));
    me.sharpEdge.push(false);
  }
  const faceList = fs.map((f) => {
    if (!Array.isArray(f)) throw new BpyError('TypeError', 'from_pydata(): each face must be a sequence of indices');
    return f.map((x) => int(x, 'faces'));
  });
  me.addFaces(faceList);
  if (shadeFlat) me.sharpFace = me.sharpFace.map(() => true);
  if (fs.length) me.calcEdges();
}

function validate(me: MeshData): boolean {
  const n = me.vertCount;
  const bad = me.loopVert.some((v) => v < 0 || v >= n) || me.edges.some((v) => v < 0 || v >= n);
  if (bad) throw unsupported('Mesh.validate() on a mesh with indices out of range', 'Fix the indices given to from_pydata.');
  return false;
}

function foreachGet(me: MeshData, seq: string, attr: string): Json {
  if (seq === 'vertices' && attr === 'co') return [...me.co];
  if (seq === 'polygons' && attr === 'use_smooth') return me.sharpFace.map((x) => !x);
  if (seq === 'polygons' && attr === 'material_index') return [...me.materialIndex];
  if (seq === 'polygons' && attr === 'loop_start') return [...me.loopStart];
  if (seq === 'polygons' && attr === 'loop_total') return [...me.loopTotal];
  if (seq === 'polygons' && attr === 'vertices') return [...me.loopVert];
  if (seq === 'edges' && attr === 'vertices') return [...me.edges];
  if (seq === 'loops' && attr === 'vertex_index') return [...me.loopVert];
  throw unsupported(`${seq}.foreach_get("${attr}")`, 'Supported: vertices co; polygons use_smooth, material_index, loop_start, loop_total, vertices; edges vertices; loops vertex_index.');
}
function foreachSet(me: MeshData, seq: string, attr: string, v: unknown): void {
  if (!Array.isArray(v)) throw new BpyError('TypeError', 'foreach_set(attr, seq): expected a sequence');
  const ns = v.map((x) => num(x, attr));
  if (seq === 'vertices' && attr === 'co') {
    me.co = ns.map(f32);
    return;
  }
  if (seq === 'polygons' && attr === 'use_smooth') {
    me.sharpFace = ns.map((x) => !x);
    return;
  }
  if (seq === 'polygons' && attr === 'material_index') {
    me.materialIndex = ns.map((x) => Math.trunc(x));
    return;
  }
  if (seq === 'edges' && attr === 'vertices') {
    me.edges = ns.map((x) => Math.trunc(x));
    while (me.sharpEdge.length < me.edges.length / 2) me.sharpEdge.push(false);
    return;
  }
  throw unsupported(`${seq}.foreach_set("${attr}")`, 'Supported: vertices co; polygons use_smooth, material_index; edges vertices. Use from_pydata to make faces.');
}

const KNOWN_OP_MODULES = new Set(['object', 'mesh', 'wm', 'export_scene', 'import_scene', 'transform', 'uv', 'curve', 'material', 'scene', 'view3d', 'node', 'render', 'collection', 'outliner', 'world', 'screen', 'ed', 'file', 'sculpt', 'paint', 'anim', 'armature', 'pose', 'image', 'texture', 'geometry', 'cycles']);

function opHint(op: string): string {
  if (op.startsWith('mesh.')) return 'Edit meshes with bmesh instead (bmesh.new(), bm.from_mesh(obj.data), bmesh.ops, bm.to_mesh(obj.data)).';
  if (op.startsWith('uv.')) return "Use bpy.ops.uv.smart_project in edit mode, keep the primitive's own UVs, or set them per corner through bmesh (bm.loops.layers.uv).";
  if (op.startsWith('transform.')) return 'Set obj.location, obj.rotation_euler and obj.scale instead, or move vertices with bmesh.ops.translate.';
  return 'Use bpy.data and bmesh to do the same.';
}

type OpFn = (s: Session, a: OpArgs) => Json;
/** Operators that change nothing of bpy.data, or set whether it is saved themselves */
const LEAVES_CLEAN = new Set(['export_scene.gltf', 'wm.save_mainfile', 'wm.save_as_mainfile', 'wm.open_mainfile']);
const FINISHED = ['FINISHED'];
const CANCELLED = ['CANCELLED'];

const OPERATORS: Record<string, OpFn> = {
  'wm.read_factory_settings': (s, a) => {
    const empty = a.bool('use_empty', false);
    a.onlyDefault('app_template', '', 'Leave app_template out.');
    s.blend = factorySettings(empty);
    s.mainfile = '';
    return FINISHED;
  },
  'wm.read_homefile': (s, a) => {
    const empty = a.bool('use_empty', false);
    a.bool('use_factory_startup', false);
    a.bool('load_ui', true);
    s.blend = factorySettings(empty);
    s.mainfile = '';
    return FINISHED;
  },
  'object.select_all': (s, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    const b = s.blend;
    const objs = b.sceneObjects().filter((o) => !o.hidden && !o.hideViewport);
    const sel = b.viewLayer.selected;
    const mode = action === 'TOGGLE' ? (objs.some((o) => sel.has(o)) ? 'DESELECT' : 'SELECT') : action;
    for (const o of objs) {
      if (mode === 'SELECT') sel.add(o);
      else if (mode === 'DESELECT') sel.delete(o);
      else if (sel.has(o)) sel.delete(o);
      else sel.add(o);
    }
    return FINISHED;
  },
  'object.delete': (s, a) => {
    a.bool('use_global', false);
    a.bool('confirm', true);
    const objs = s.selectedEditable();
    for (const o of objs) s.blend.remove(o);
    return objs.length ? FINISHED : CANCELLED;
  },
  'object.shade_smooth': (s, a) => {
    const keep = a.bool('keep_sharp_edges', true);
    let any = false;
    for (const o of s.selectedEditable()) {
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      o.data.data.sharpFace = o.data.data.sharpFace.map(() => false);
      if (!keep) o.data.data.sharpEdge = o.data.data.sharpEdge.map(() => false);
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.shade_flat': (s, a) => {
    a.bool('keep_sharp_edges', true);
    let any = false;
    for (const o of s.selectedEditable()) {
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      o.data.data.sharpFace = o.data.data.sharpFace.map(() => true);
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.transform_apply': (s, a) => {
    const loc = a.bool('location', true);
    const rot = a.bool('rotation', true);
    const scl = a.bool('scale', true);
    a.bool('properties', true);
    a.onlyDefault('isolate_users', false, 'Leave isolate_users out.');
    const objs = s.selectedEditable();
    // Shared data would be changed for every user: Blender refuses
    for (const o of objs) {
      if (o.data instanceof Mesh && s.blend.users(o.data) > 1) throw new BpyError('RuntimeError', 'Error: Cannot apply to a multi user: Object "' + o.name + '", Mesh "' + o.data.name + '", aborting');
    }
    for (const o of objs) {
      const before = o.matrixBasis;
      const keepLoc: Vec3 = loc ? [0, 0, 0] : [...o.location];
      const R = rot ? identity() : o.rotationMatrix();
      const S = scl ? identity() : scaling(o.scale);
      const after = mul(mul(translation(keepLoc), R), S);
      const delta = mul(invert(after), before);
      if (o.data instanceof Mesh) {
        o.data.data.transform(delta);
        if (det(delta) < 0) o.data.data.flipFaces();
      } else if (o.type === 'CAMERA' || o.type === 'LIGHT' || o.type === 'EMPTY') {
        // Blender applies only what these keep: nothing to the data
      }
      // Children keep their world placement
      for (const c of s.blend.objects) if (c.parent === o) c.matrixParentInverse = mul(delta, c.matrixParentInverse).map(f32);
      if (loc) o.location = [0, 0, 0];
      if (rot) {
        o.rotationEuler = [0, 0, 0];
        o.rotationQuaternion = [1, 0, 0, 0];
        o.rotationAxisAngle = [0, 0, 1, 0];
      }
      if (scl) o.scale = [1, 1, 1];
    }
    return FINISHED;
  },
  'object.join': (s) => {
    const b = s.blend;
    const active = b.viewLayer.active;
    if (!active || !(active.data instanceof Mesh) || !b.viewLayer.selected.has(active)) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.join.poll() failed, context is incorrect');
    const others = b.selectedObjects().filter((o) => o !== active && o.data instanceof Mesh);
    if (!others.length) throw new BpyError('RuntimeError', 'Error: No mesh objects are selected');
    const target = active.data;
    // The active mesh is changed in place: other users of it see the join too
    const inv = invert(active.matrixWorld);
    const mats = target.materials;
    for (const o of others) {
      if (!(o.data instanceof Mesh)) continue;
      const map = Array.from({ length: Math.max(o.slotCount, 1) }, (_, i) => {
        const m = o.slotCount ? o.slotMaterialAt(i) : null;
        if (!o.slotCount) return mats.length ? 0 : 0;
        let k = mats.indexOf(m);
        if (k < 0) {
          mats.push(m);
          k = mats.length - 1;
        }
        return k;
      });
      const m = mul(inv, o.matrixWorld);
      const before = target.data.faceCount;
      target.data.append(o.data.data, m, map);
      if (det(m) < 0) {
        for (let f = before; f < target.data.faceCount; f++) flipFace(target.data, f);
      }
      for (const c of b.objects) if (c.parent === o) {
        const w = c.matrixWorld;
        c.parent = active;
        c.matrixParentInverse = identity();
        c.matrixWorld = w;
      }
      b.remove(o);
    }
    return FINISHED;
  },
  'object.modifier_add': (s, a) => {
    const type = a.enum('type', Object.keys(MODIFIER_NAMES), 'SUBSURF');
    a.bool('use_selected_objects', false);
    const o = s.blend.viewLayer.active;
    if (!o || !(o.data instanceof Mesh)) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.modifier_add.poll() failed, context is incorrect');
    newModifier(o, MODIFIER_NAMES[type] ?? type, type);
    return FINISHED;
  },
  'object.modifier_remove': (s, a) => {
    const name = a.str('modifier', '');
    a.bool('report', false);
    a.bool('use_selected_objects', false);
    const o = s.blend.viewLayer.active;
    const m = o?.modifiers.find((x) => x.name === name);
    if (!o || !m) return CANCELLED;
    o.modifiers = o.modifiers.filter((x) => x !== m);
    return FINISHED;
  },
  'object.modifier_move_up': (s, a) => moveModifier(s, a, (i) => i - 1),
  'object.modifier_move_down': (s, a) => moveModifier(s, a, (i) => i + 1),
  'object.modifier_move_to_index': (s, a) => {
    const to = a.int('index', 0, 0);
    return moveModifier(s, a, () => to);
  },
  'object.modifier_apply': (s, a) => {
    const name = a.str('modifier', '');
    a.bool('report', false);
    a.bool('merge_customdata', true);
    const single = a.bool('single_user', false);
    a.bool('all_keyframes', false);
    a.bool('use_selected_objects', false);
    const o = s.blend.viewLayer.active;
    const m = o?.modifiers.find((x) => x.name === name);
    if (!o || !m || !(o.data instanceof Mesh)) return CANCELLED;
    if (!m.showViewport) return CANCELLED;
    if (s.blend.users(o.data) > 1) {
      if (!single) {
        s.messages.push('Error: Modifiers cannot be applied to multi-user data');
        throw new BpyError('RuntimeError', 'Error: Modifiers cannot be applied to multi-user data');
      }
      const copy = s.blend.newMesh(o.data.name);
      copy.data = o.data.data.copy();
      copy.materials = [...o.data.materials];
      o.data = copy;
    }
    if (o.modifiers[0] !== m) s.messages.push('Info: Applied modifier was not first, result may not be as expected');
    o.data.data = applyModifier(o.data.data.copy(), m, o, evalContext(o));
    o.modifiers = o.modifiers.filter((x) => x !== m);
    return FINISHED;
  },
  'object.convert': (s, a) => {
    a.enum('target', ['CURVE', 'CURVES', 'MESH', 'GPENCIL', 'POINTCLOUD', 'GREASEPENCIL'], 'MESH', ['MESH']);
    a.onlyDefault('keep_original', false, 'Copy the object first (obj.copy()) to keep it.');
    a.any('merge_customdata');
    a.any('thickness');
    a.any('faces');
    a.any('offset');
    let any = false;
    for (const o of s.selectedEditable()) {
      if (o.data instanceof Curve) {
        // The curve's mesh becomes the object's data, under the curve's name; the curve stays in bpy.data
        const me = s.blend.newMesh(o.data.name);
        me.data = curveToMesh(o.data);
        me.materials = [...o.data.materials];
        o.data = me;
        any = true;
        continue;
      }
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      if (!o.modifiers.length) continue;
      if (s.blend.users(o.data) > 1) {
        const copy = s.blend.newMesh(o.data.name);
        copy.materials = [...o.data.materials];
        copy.data = evaluatedMesh(o, o.data);
        o.data = copy;
      } else o.data.data = evaluatedMesh(o, o.data);
      o.modifiers = [];
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.mode_set': (s, a) => {
    const mode = a.enum('mode', ['OBJECT', 'EDIT', 'POSE', 'SCULPT', 'VERTEX_PAINT', 'WEIGHT_PAINT', 'TEXTURE_PAINT', 'PARTICLE_EDIT', 'EDIT_GPENCIL', 'SCULPT_GPENCIL', 'PAINT_GPENCIL', 'WEIGHT_GPENCIL', 'VERTEX_GPENCIL', 'SCULPT_CURVES', 'PAINT_GREASE_PENCIL', 'SCULPT_GREASE_PENCIL', 'WEIGHT_GREASE_PENCIL', 'VERTEX_GREASE_PENCIL'], 'OBJECT', ['OBJECT', 'EDIT']);
    const toggle = a.bool('toggle', false);
    const o = s.blend.viewLayer.active;
    if (!o) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.mode_set.poll() failed, context is incorrect');
    const want = toggle && mode === s.blend.mode ? 'OBJECT' : mode === 'EDIT' ? 'EDIT' : 'OBJECT';
    if (want === 'EDIT') {
      if (!(o.data instanceof Mesh)) throw unsupported(`Edit mode on a ${o.type.toLowerCase()} object`, 'Edit mode works on mesh objects only here.');
      if (s.blend.mode !== 'EDIT') flushSelect(o.data.data);
    }
    s.blend.mode = want;
    return FINISHED;
  },
  ...Object.fromEntries(
    Object.entries(editOps).map(([name, run]): [string, OpFn] => [
      `mesh.${name}`,
      (s, a) => {
        const o = s.blend.viewLayer.active;
        if (s.blend.mode !== 'EDIT' || !(o?.data instanceof Mesh)) throw new BpyError('RuntimeError', `Operator bpy.ops.mesh.${name}.poll() failed, context is incorrect`);
        const args: Record<string, string | number | boolean> = {};
        if (name === 'select_all') args.action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
        if (name === 'delete') args.type = a.enum('type', ['VERT', 'EDGE', 'FACE', 'EDGE_FACE', 'ONLY_FACE'], 'VERT');
        if (name === 'remove_doubles') {
          args.threshold = a.num('threshold', 0.0001);
          a.bool('use_unselected', false);
          a.bool('use_sharp_edge_from_normals', false);
        }
        const r = run(o.data.data, args);
        if (r.info) s.messages.push(r.info);
        return [r.result];
      }
    ])
  ),
  // Our own unwrap, not Blender's: the islands and their layout differ from what Blender gives
  'uv.smart_project': (s, a) => {
    const o = s.blend.viewLayer.active;
    if (s.blend.mode !== 'EDIT' || !(o?.data instanceof Mesh)) throw new BpyError('RuntimeError', 'Operator bpy.ops.uv.smart_project.poll() failed, context is incorrect');
    const angleLimit = a.num('angle_limit', (66 * Math.PI) / 180, 0, Math.PI / 2);
    a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED');
    a.enum('rotate_method', ['AXIS_ALIGNED', 'AXIS_ALIGNED_X', 'AXIS_ALIGNED_Y'], 'AXIS_ALIGNED_Y');
    const margin = a.num('island_margin', 0, 0, 1);
    a.num('area_weight', 0, 0, 1);
    a.bool('correct_aspect', true);
    a.bool('scale_to_bounds', false);
    smartProject(o.data.data, { angleLimit, margin });
    return FINISHED;
  },
  'object.camera_add': (s, a) => {
    a.bool('enter_editmode', false);
    const cam = s.blend.newCamera('Camera');
    s.addObject('Camera', cam, a);
    return FINISHED;
  },
  'object.light_add': (s, a) => {
    const type = a.enum('type', ['POINT', 'SUN', 'SPOT', 'AREA'], 'POINT');
    a.num('radius', 1);
    const l = s.blend.newLight(type.charAt(0) + type.slice(1).toLowerCase(), type);
    s.addObject(type.charAt(0) + type.slice(1).toLowerCase(), l, a);
    return FINISHED;
  },
  'object.empty_add': (s, a) => {
    a.enum('type', ['PLAIN_AXES', 'ARROWS', 'SINGLE_ARROW', 'CIRCLE', 'CUBE', 'SPHERE', 'CONE', 'IMAGE'], 'PLAIN_AXES');
    a.num('radius', 1);
    s.addObject('Empty', null, a);
    return FINISHED;
  },
  'mesh.primitive_cube_add': (s, a) => primitive(s, a, 'Cube', (bm, m) => createCube(bm, m, a.num('size', 2, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_plane_add': (s, a) => primitive(s, a, 'Plane', (bm, m) => createGrid(bm, m, 1, 1, a.num('size', 2, 0) / 2, a.bool('calc_uvs', true))),
  'mesh.primitive_grid_add': (s, a) => primitive(s, a, 'Grid', (bm, m) => createGrid(bm, m, a.int('x_subdivisions', 10, 1) , a.int('y_subdivisions', 10, 1), a.num('size', 2, 0) / 2, a.bool('calc_uvs', true))),
  'mesh.primitive_circle_add': (s, a) => primitive(s, a, 'Circle', (bm, m) => createCircle(bm, m, a.int('vertices', 32, 3), a.num('radius', 1, 0), a.enum('fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NOTHING'), a.bool('calc_uvs', true))),
  'mesh.primitive_cylinder_add': (s, a) =>
    primitive(s, a, 'Cylinder', (bm, m) => {
      const r = a.num('radius', 1, 0);
      return createCone(bm, m, a.int('vertices', 32, 3), r, r, a.num('depth', 2, 0), a.enum<Fill>('end_fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NGON'), a.bool('calc_uvs', true));
    }),
  'mesh.primitive_cone_add': (s, a) =>
    primitive(s, a, 'Cone', (bm, m) => createCone(bm, m, a.int('vertices', 32, 3), a.num('radius1', 1, 0), a.num('radius2', 0, 0), a.num('depth', 2, 0), a.enum<Fill>('end_fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NGON'), a.bool('calc_uvs', true))),
  'mesh.primitive_uv_sphere_add': (s, a) => primitive(s, a, 'Sphere', (bm, m) => createUvSphere(bm, m, a.int('segments', 32, 3), a.int('ring_count', 16, 3), a.num('radius', 1, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_ico_sphere_add': (s, a) =>
    primitive(s, a, 'Icosphere', (bm, m) => {
      if (a.bool('calc_uvs', true)) throw unsupported('primitive_ico_sphere_add with UVs', 'Pass calc_uvs=False.');
      return createIcosphere(bm, m, a.int('subdivisions', 2, 1, 10), a.num('radius', 1, 0));
    }),
  'mesh.primitive_torus_add': (s, a) => {
    const majorSeg = a.int('major_segments', 48, 3);
    const minorSeg = a.int('minor_segments', 12, 3);
    const mode = a.enum('mode', ['MAJOR_MINOR', 'EXT_INT'], 'MAJOR_MINOR');
    let major = a.num('major_radius', 1, 0);
    let minor = a.num('minor_radius', 0.25, 0);
    const absMajor = a.num('abso_major_radius', 1.25, 0);
    const absMinor = a.num('abso_minor_radius', 0.75, 0);
    if (mode === 'EXT_INT') {
      const ext = (absMajor - absMinor) * 0.5;
      minor = ext;
      major = absMajor - ext;
    }
    a.bool('generate_uvs', true);
    const me = s.blend.newMesh('Torus');
    me.data = torusMesh(major, minor, majorSeg, minorSeg);
    s.addObject('Torus', me, a);
    return FINISHED;
  },
  'export_scene.gltf': (s, a) => exportOp(s, a),
  'wm.save_mainfile': (s, a) => {
    const path = a.str('filepath', s.mainfile);
    a.bool('check_existing', true);
    a.bool('compress', false);
    a.bool('relative_remap', true);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot save: no file was opened; give a filepath');
    saveMain(s, path);
    return FINISHED;
  },
  'wm.open_mainfile': (s, a) => {
    const path = a.str('filepath', '');
    a.bool('load_ui', true);
    a.bool('use_scripts', false);
    a.bool('display_file_selector', true);
    a.any('state');
    const files = filesArg(a);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot read file "": No such file or directory');
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: Cannot read file "${path}": No such file or directory`);
    const { blend, notes } = openMain(path, files);
    s.blend = blend;
    s.mainfile = path;
    s.dirty = false;
    s.messages.push(...notes);
    return FINISHED;
  },
  'import_scene.gltf': (s, a) => {
    const path = a.str('filepath', '');
    a.any('files');
    a.any('directory');
    a.any('filter_glob');
    a.onlyDefault('merge_vertices', false, 'Leave merge_vertices out; bmesh.ops.remove_doubles merges vertices afterwards.');
    for (const k of ['loglevel', 'import_pack_images', 'import_shading', 'bone_heuristic', 'guess_original_bind_pose', 'import_webp_texture', 'export_import_convert_lighting_mode', 'import_select_created_objects', 'import_scene_extras', 'import_scene_as_collection', 'import_merge_material_slots', 'disable_bone_shape', 'bone_shape_scale_factor', 'import_unused_materials', 'import_vertex_color', 'import_shading']) a.any(k);
    const files = filesArg(a);
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: ${path} could not be opened: No such file or directory`);
    importGltf(s.blend, readGltf(path, files));
    return FINISHED;
  },
  'wm.save_as_mainfile': (s, a) => {
    const path = a.str('filepath', s.mainfile);
    a.bool('check_existing', true);
    a.bool('copy', false);
    a.bool('compress', false);
    a.bool('relative_remap', true);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot save: give a filepath');
    saveMain(s, path);
    return FINISHED;
  }
};

/** Moves the active object's modifier to the index `to` gives for its own */
function moveModifier(s: Session, a: OpArgs, to: (i: number) => number): Json {
  const name = a.str('modifier', '');
  a.bool('report', false);
  const o = s.blend.viewLayer.active;
  const i = o ? o.modifiers.findIndex((x) => x.name === name) : -1;
  if (!o || i < 0) return CANCELLED;
  const j = Math.max(0, Math.min(o.modifiers.length - 1, to(i)));
  const [m] = o.modifiers.splice(i, 1);
  if (m) o.modifiers.splice(j, 0, m);
  return FINISHED;
}

function det(m: Mat4): number {
  return at(m, 0) * (at(m, 5) * at(m, 10) - at(m, 6) * at(m, 9)) - at(m, 1) * (at(m, 4) * at(m, 10) - at(m, 6) * at(m, 8)) + at(m, 2) * (at(m, 4) * at(m, 9) - at(m, 5) * at(m, 8));
}
function flipFace(me: MeshData, f: number): void {
  const s = at(me.loopStart, f);
  const n = at(me.loopTotal, f);
  const vs = me.loopVert.slice(s + 1, s + n).reverse();
  vs.forEach((v, i) => (me.loopVert[s + 1 + i] = v));
}

/** The primitive operators: the mesh built in a BMesh through the object's own space, then given to a new object */
function primitive(s: Session, a: OpArgs, name: string, build: (bm: BMesh, m: Mat4) => unknown): Json {
  const bm = new BMesh();
  build(bm, identity());
  const me = s.blend.newMesh(name);
  me.data = bm.toMesh();
  me.data.sharpFace = me.data.sharpFace.map(() => true);
  // A new primitive is all selected, as in Blender
  me.data.select = undefined;
  s.addObject(name, me, a);
  return FINISHED;
}

/** The main file is the glTF: a part or scene with what bpy needs to go on (see roundtrip.ts) */
import { saveMain, exportOp, sceneSummary } from './roundtrip';
import { openMain } from './mainfile';
import { importGltf } from './importer';
import { readGltf } from './gltfread';

/** The files the Python side read for an operator that opens one, by path */
function filesArg(a: OpArgs): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const v = a.take('_files');
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out.set(k, Uint8Array.from(atob(x), (c) => c.charCodeAt(0)));
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// bmesh.ops -------------------------------------------------------------------------------------------------------
type BmOpFn = (s: Session, bm: BMesh, a: OpArgs) => Json;
const vertsOut = (s: Session, vs: BMVert[]) => ({ verts: vs.map((v) => s.bmRef(v)) });

const BMESH_OPS: Record<string, BmOpFn> = {
  create_cube: (s, bm, a) => vertsOut(s, createCube(bm, a.matrix('matrix'), a.num('size', 0), a.bool('calc_uvs', false))),
  create_grid: (s, bm, a) => vertsOut(s, createGrid(bm, a.matrix('matrix'), a.int('x_segments', 0), a.int('y_segments', 0), a.num('size', 0), a.bool('calc_uvs', false))),
  create_circle: (s, bm, a) => {
    const capEnds = a.bool('cap_ends', false);
    const capTris = a.bool('cap_tris', false);
    return vertsOut(s, createCircle(bm, a.matrix('matrix'), a.int('segments', 0), a.num('radius', 0), capEnds ? (capTris ? 'TRIFAN' : 'NGON') : 'NOTHING', a.bool('calc_uvs', false)));
  },
  create_cone: (s, bm, a) => {
    const capEnds = a.bool('cap_ends', false);
    const capTris = a.bool('cap_tris', false);
    return vertsOut(s, createCone(bm, a.matrix('matrix'), a.int('segments', 0), a.num('radius1', 0), a.num('radius2', 0), a.num('depth', 0), capEnds ? (capTris ? 'TRIFAN' : 'NGON') : 'NOTHING', a.bool('calc_uvs', false)));
  },
  create_uvsphere: (s, bm, a) => vertsOut(s, createUvSphere(bm, a.matrix('matrix'), a.int('u_segments', 0), a.int('v_segments', 0), a.num('radius', 0), a.bool('calc_uvs', false))),
  create_icosphere: (s, bm, a) => {
    const m = a.matrix('matrix');
    if (a.bool('calc_uvs', false)) throw unsupported('create_icosphere with calc_uvs=True', 'Leave calc_uvs out.');
    return vertsOut(s, createIcosphere(bm, m, a.int('subdivisions', 0), a.num('radius', 0)));
  },
  recalc_face_normals: (_s, bm, a) => {
    recalcFaceNormals(bm, a.elems('faces', BMFace));
    return {};
  },
  reverse_faces: (_s, bm, a) => {
    a.bool('flip_multires', false);
    for (const f of a.elems('faces', BMFace)) bm.reverseFace(f);
    return {};
  },
  remove_doubles: (_s, bm, a) => {
    removeDoubles(bm, a.elems('verts', BMVert), a.num('dist', 0));
    return {};
  },
  translate: (_s, bm, a) => {
    const v = a.vec('vec', [0, 0, 0]);
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, translation(v)), a.elems('verts', BMVert));
    return {};
  },
  scale: (_s, bm, a) => {
    const v = a.vec('vec', [0, 0, 0]);
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, scaling(v)), a.elems('verts', BMVert));
    return {};
  },
  rotate: (_s, bm, a) => {
    const c = a.vec('cent', [0, 0, 0]);
    const m = a.matrix('matrix');
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, mul(mul(translation(c), m), translation([-c[0], -c[1], -c[2]]))), a.elems('verts', BMVert));
    return {};
  },
  transform: (_s, bm, a) => {
    const m = a.matrix('matrix');
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, m), a.elems('verts', BMVert));
    return {};
  },
  bisect_plane: (s, bm, a) => {
    const r = bisectPlane(bm, a.geom('geom'), a.vec('plane_co', [0, 0, 0]), normalize(a.vec('plane_no', [0, 0, 0])), a.num('dist', 0), a.bool('clear_inner', false), a.bool('clear_outer', false));
    a.bool('use_snap_center', false);
    return { geom_cut: r.cut.map((e) => s.bmRef(e)), geom: r.geom.map((e) => s.bmRef(e)) };
  },
  delete: (_s, bm, a) => {
    const geom = a.geom('geom');
    const ctx = a.enum<DeleteContext>('context', ['VERTS', 'EDGES', 'FACES_ONLY', 'EDGES_FACES', 'FACES', 'FACES_KEEP_BOUNDARY', 'TAGGED_ONLY'], 'VERTS');
    deleteGeom(bm, geom, ctx);
    return {};
  },
  spin: (s, bm, a) => spin(s, bm, a),
  extrude_face_region: (s, bm, a) => {
    const x = extrudeFaceRegion(bm, a.geom('geom'), a.bool('use_keep_orig', false), a.bool('use_normal_flip', false), a.bool('use_normal_from_adjacent', false));
    a.any('edges_exclude');
    a.bool('use_select_history', false);
    a.bool('skip_input_flip', false);
    return { geom: x.geom.map((e) => s.bmRef(e)) };
  },
  bevel: (s, bm, a) => {
    const geom = a.geom('geom');
    const offset = a.num('offset', 0);
    a.enum('offset_type', ['OFFSET', 'WIDTH', 'DEPTH', 'PERCENT', 'ABSOLUTE'], 'OFFSET', ['OFFSET']);
    a.enum('profile_type', ['SUPERELLIPSE', 'CUSTOM'], 'SUPERELLIPSE', ['SUPERELLIPSE']);
    const segments = a.int('segments', 1, 1, 1000);
    const profile = a.num('profile', 0, 0, 1);
    a.enum('affect', ['VERTICES', 'EDGES'], 'VERTICES', ['EDGES']);
    a.bool('clamp_overlap', false);
    a.onlyDefault('material', -1, 'Leave material out.');
    a.bool('loop_slide', true);
    a.onlyDefault('mark_seam', false, 'Leave mark_seam out.');
    a.onlyDefault('mark_sharp', false, 'Leave mark_sharp out.');
    a.onlyDefault('harden_normals', false, 'Leave harden_normals out.');
    a.enum('face_strength_mode', ['NONE', 'NEW', 'AFFECTED', 'ALL'], 'NONE', ['NONE']);
    a.enum('miter_outer', ['SHARP', 'PATCH', 'ARC'], 'SHARP', ['SHARP']);
    a.enum('miter_inner', ['SHARP', 'ARC'], 'SHARP', ['SHARP']);
    a.num('spread', 0.1);
    a.enum('vmesh_method', ['ADJ', 'CUTOFF'], 'ADJ', ['ADJ']);
    a.any('custom_profile');
    const before = bm.toMesh();
    const edges = geom.filter((e): e is BMEdge => e instanceof BMEdge).map((e) => e.index);
    if (!edges.length || offset <= 0) return { faces: [], edges: [], verts: [] };
    const untouched = new Set(bm.verts.all.filter((v) => !geom.some((e) => e instanceof BMEdge && (e.v1 === v || e.v2 === v))));
    const r = bevel(before, edges, offset, segments, f32(profile) === f32(0.5) ? 0.5 : profile);
    bm.clear();
    bm.fromMesh(r.mesh);
    const faces = r.newFaces.map((i) => bm.faces.all[i]).filter((f): f is BMFace => f !== undefined);
    const verts = bm.verts.all.slice(untouched.size);
    const edgesOut = [...new Set(faces.flatMap((f) => bm.faceEdges(f)))];
    return { faces: faces.map((f) => s.bmRef(f)), edges: edgesOut.map((e) => s.bmRef(e)), verts: verts.map((v) => s.bmRef(v)) };
  },
  edgeloop_fill: (s, bm, a) => {
    const edges = a.elems('edges', BMEdge);
    const faces = fillLoops(bm, edges, a.int('mat_nr', 0), a.bool('use_smooth', false));
    if (!faces) throw new BpyError('RuntimeError', 'Select two or more edge loops');
    return { faces: faces.map((f) => s.bmRef(f)) };
  },
  duplicate: (s, bm, a) => {
    const d = duplicate(bm, a.geom('geom'));
    a.any('dest');
    a.bool('use_select_history', false);
    a.bool('use_edge_flip_from_face', true);
    return { geom: [...d.verts.values(), ...d.edges.values(), ...d.faces.values()].map((e) => s.bmRef(e)) };
  }
};

/** A transform done in a space: space⁻¹ · m · space, as bmesh.ops apply their space argument */
function spaced(space: Mat4, m: Mat4): Mat4 {
  return mul(mul(invert(space), m), space);
}

export { eulerToMat, quatToMat, transformPoint };
