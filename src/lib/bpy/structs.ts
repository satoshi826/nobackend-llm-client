// What Python sees of each type: its properties, its methods and its collections. A reference names an object here and,
// for the types that are an item of one (a mesh's vertex, a curve's point), which item
import { renameBone } from './armature';
import { alignRoll, boneLength, childrenOf, layAlong, moveBone, newBone, parentOf, posedMatrix, poseAt, poseMatrix, poseOf, removeBone, restMatrix, setConnect, setHead, setParent, setTail, type Bone, type PoseBone } from './bones';
import { BMEdge, BMesh, BMFace, BMVert, faceArea, faceCenter, type BMElem } from './bmesh';
import type { Session } from './api';
import { keptColor, newColors, toSrgb } from './colors';
import { curveToMesh } from './curve-mesh';
import { pixelsOf, readImage } from './image-file';
import { add, at, cross, f32, f32v, identity, invert, length, mul, normalize, scale, sub, transformPoint, translation, type Mat4, type Vec3 } from './math';
import { MeshData, type VertexGroup } from './mesh';
import { evaluatedMesh, MODIFIER_RNA, MODIFIERS, newModifier, removeModifiers, SMOOTH_BY_ANGLE, type PropRna } from './modifiers';
import { placeAt, type Placed } from './placed';
import { blenderHas, missing } from './rna';
import {
  Action, ALIGN_X, ALIGN_Y, Armature, BpyError, Camera, Collection, copyInto, cut, Curve, CYCLE_MODES, EMPTY_TYPES, ID, ID_TYPES, Image, isIdKind, isObjectData, Light, linkedInput, Material, Mesh, newBezierPoint, newSplinePoint, NODE_TYPES, numbered, Obj, Scene, ShaderNode, TextCurve, Texture, unsupported, World,
  type ActionSlot, type BezierPoint, type Cycles, type FCurve, type HandleType, type IdKind, type Key, type LightType, type Modifier, type NodeLink, type RampStop, type SocketType, type Spline, type SplinePoint, type ViewLayer
} from './scene';
import { assignAction, bagOf, checkPath, curvesOf, ensureCurves, frameRange, insertKey, INTERPOLATIONS, keyedPath, newSlot, sampler, settle, slotOf } from './animation';
import { calcHandles } from './spline';
import { checkText } from './text';
import { textureAt } from './texture';
import { argument, ASSIGN, bool, decimal, enumOf, floats, fromBase64, int, isRecord, matrix, num, pointer, pyType, refOf, sequence, str, toBase64, vec3, vec4, type Ref } from './values';

/** Which item of its object a reference names (0 when it names the object itself), and the reference as it came */
export interface Place {
  i: number;
  j: number;
  ref: Ref;
  /** The property or collection asked for, and how an error of setting it names it (Object.location) */
  name: string;
  what: string;
  /** What it is set to came as a Python float, which a whole number or a boolean does not take */
  float?: boolean;
  /** What it is set to, or a function's first argument, as it came: a reference that is an item of an object keeps which */
  raw?: unknown;
}
interface Prop<T> {
  get(o: T, p: Place): unknown;
  set?(o: T, v: unknown, p: Place): void;
}
type Props<T> = Record<string, Prop<T>>;
/** The functions of a type T are given what its references name, so a table of all types can hold them */
type Method<T> = { run(o: T, a: unknown[], kw: Record<string, unknown>, p: Place): unknown }['run'];
type MakeList<T> = { run(o: T, p: Place): List | undefined }['run'];

/** A collection as it is now */
export interface List {
  size: number;
  item(i: number): unknown;
  /** The names its items are found by, when it is a collection to look names up in */
  key?: (i: number) => string;
  /** Another name an item is found by, after every key */
  alias?: (i: number) => string | undefined;
  /** The arguments with references resolved, and as they came */
  ops?: Record<string, (a: unknown[], raw: unknown[]) => unknown>;
}

export interface Struct<T> {
  /** The type's name in Blender, when it depends on the object */
  type?: { run(o: T, p: Pick<Place, 'i' | 'j'>): string }['run'];
  props?: Props<T>;
  methods?: Record<string, Method<T>>;
  lists?: Record<string, MakeList<T>>;
}

const TEXTURES = ['NONE', 'BLEND', 'CLOUDS', 'DISTORTED_NOISE', 'IMAGE', 'MAGIC', 'MARBLE', 'MUSGRAVE', 'NOISE', 'STUCCI', 'VORONOI', 'WOOD'];

/** A property nothing here reads: a value of its type is taken and dropped */
const fixed = (value: unknown, check: (v: unknown, what: string, float?: boolean) => unknown): Prop<unknown> => ({ get: () => value, set: (_o, v, p) => void check(v, p.what, p.float) });
/** A property that only ever reads the same */
const always = (value: unknown): Prop<unknown> => ({ get: () => value });

// Properties that are a field of the object
const float = <K extends string>(key: K, min = -Infinity, max = Infinity): Prop<Record<K, number>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = f32(Math.min(max, Math.max(min, num(v, p.what)))))
});
const integer = <K extends string>(key: K, min = -Infinity, max = Infinity): Prop<Record<K, number>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = Math.min(max, Math.max(min, int(v, p.what, p.float))))
});
const flag = <K extends string>(key: K): Prop<Record<K, boolean>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = bool(v, p.what, p.float))
});
const choice = <K extends string, E extends string>(key: K, items: readonly E[]): Prop<Record<K, E>> => ({
  get: (o) => o[key],
  set: (o, v) => (o[key] = enumOf(v, items, ASSIGN))
});

/** A property of something the object holds */
const within = <T, U>(part: (o: T) => U, prop: Prop<U>): Prop<T> => ({ get: (o, p) => prop.get(part(o), p), set: (o, v, p) => prop.set?.(part(o), v, p) });

const index: Prop<unknown> = { get: (_o, p) => p.i };
const nothing = (): undefined => undefined;
/** The name, or its first free numbered one */
const free = (name: string, taken: (n: string) => boolean, base = name): string => {
  let n = name;
  for (let i = 1; taken(n); i++) n = `${base}.${String(i).padStart(3, '0')}`;
  return n;
};
/** Any value but the one this supports fails */
const onlyAs = (name: string, value: string | number | boolean | null, hint: string): Prop<unknown> => ({
  get: () => value,
  set: (_o, v) => {
    if (v !== value) throw unsupported(`${name} = ${JSON.stringify(v)}`, hint);
  }
});
const skinRadius = (v: number[]): [number, number] => [f32(Math.max(0, at(v, 0))), f32(Math.max(0, at(v, 1)))];
const titled = (o: { type: string }): string => `${o.type.charAt(0)}${o.type.slice(1).toLowerCase()}`;
const lightClass = (o: Light): string => `${titled(o)}Light`;
const textureType = (v: unknown, what: string): Texture['type'] => {
  const type = enumOf(v, TEXTURES, what);
  if (type === 'CLOUDS' || type === 'VORONOI') return type;
  throw unsupported(`A ${type} texture`, "Use 'CLOUDS' or 'VORONOI', or move the vertices yourself with mathutils.noise.");
};
const weight = (i: number): Prop<Texture> => ({ get: (o) => o.weights[i], set: (o, v, p) => (o.weights[i] = f32(Math.min(2, Math.max(-2, num(v, p.what))))) });
const textureClass = (o: Texture): string => `${titled(o)}Texture`;
/** Makes properties that only some of a type's kinds have */
const ofKind = <T>(classOf: (o: T) => string) => (prop: Prop<T>): Prop<T> => {
  const check = (o: T, name: string): void => {
    if (!blenderHas(classOf(o), name)) throw missing(classOf(o), name);
  };
  return {
    get: (o, p) => {
      check(o, p.name);
      return prop.get(o, p);
    },
    set: (o, v, p) => {
      check(o, p.name);
      prop.set?.(o, v, p);
    }
  };
};
const ofLight = ofKind(lightClass);
const ofTexture = ofKind(textureClass);
/** A property only text has, not other curves */
const ofText = (prop: Prop<TextCurve>): Prop<Curve> => {
  const text = (o: Curve, name: string): TextCurve => {
    if (o instanceof TextCurve) return o;
    throw missing('Curve', name);
  };
  return { get: (o, p) => prop.get(text(o, p.name), p), set: (o, v, p) => prop.set?.(text(o, p.name), v, p) };
};
/** Which item a reference as it came names, when it is of this type */
const itemOf = (v: unknown, t: string): number => {
  const r = refOf(v);
  return r?.t === t ? (r.i ?? -1) : -1;
};

/** The tables, by the type a reference shows as */
export function structs(s: Session): Record<string, Struct<unknown> | undefined> {
  // Evaluated objects (evaluated_get), each with the object it came from
  const originals = new WeakMap<Obj, Obj>();
  const depsgraph = (v: unknown): void => {
    if (v !== s.depsgraph) throw new BpyError('TypeError', `Object.evaluated_get(): expected a Depsgraph, not ${pyType(v)}`);
  };

  const idProps: Props<ID> = {
    name: { get: (o) => o.name, set: (o, v, p) => s.blend.rename(o, str(v, p.what)) },
    users: { get: (o) => s.blend.users(o) },
    use_fake_user: flag('useFakeUser'),
    name_full: { get: (o) => o.name }
  };
  const customProps: Record<string, Method<ID>> = {
    prop_get: (o, a) => {
      const k = str(a[0], 'key');
      if (!o.props.has(k)) throw new BpyError('KeyError', `'bpy_struct[key]: key "${k}" not found'`);
      return o.props.get(k);
    },
    prop_set: (o, a) => {
      const ok = (x: unknown): boolean => typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean' || (Array.isArray(x) ? x.every(ok) : isRecord(x) && Object.values(x).every(ok));
      if (!ok(a[1])) throw unsupported('A custom property of this type (an ID or other object)', 'Store numbers, strings, lists or dicts of them.');
      o.props.set(str(a[0], 'key'), a[1]);
    },
    prop_del: (o, a) => {
      if (!o.props.delete(str(a[0], 'key'))) throw new BpyError('KeyError', `'del bpy_struct[key]: key "${String(a[0])}" not found'`);
    },
    prop_keys: (o) => [...o.props.keys()]
  };

  // Values bound to their property: changing one in Python writes it back
  const color = <K extends string>(key: K, n: number): Prop<Record<K, number[]>> => ({
    get: (o, p) => s.math(n === 3 ? 'Color' : 'Floats', o[key], [p.ref, p.name]),
    set: (o, v) => (o[key] = floats(v, n, ASSIGN))
  });
  const vector = <K extends string>(key: K): Prop<Record<K, Vec3>> => ({
    get: (o, p) => s.math('Vector', o[key], [p.ref, p.name]),
    set: (o, v) => (o[key] = vec3(v, ASSIGN))
  });
  const rows = (m: Mat4, n = 4): number[][] => Array.from({ length: n }, (_, k) => m.slice(k * 4, k * 4 + n).map(f32));
  const matrixProp = <T>(get: (o: T) => Mat4, set: (o: T, m: Mat4) => void): Prop<T> => ({
    get: (o, p) => s.math('Matrix', rows(get(o)), [p.ref, p.name]),
    set: (o, v, p) => set(o, matrix(v, p.what))
  });
  /** A vector worked out from the object, which nothing sets */
  const shown = <T>(get: (o: T) => Vec3): Prop<T> => ({ get: (o) => s.math('Vector', get(o).map(f32)) });
  const placed: Props<Placed> = {
    location: vector('location'),
    scale: vector('scale'),
    rotation_euler: {
      get: (o, p) => s.math('Euler', o.rotationEuler, [p.ref, p.name], o.rotationMode.length === 3 ? o.rotationMode : 'XYZ'),
      set: (o, v) => (o.rotationEuler = vec3(v, ASSIGN))
    },
    rotation_quaternion: {
      get: (o, p) => s.math('Quaternion', o.rotationQuaternion, [p.ref, p.name]),
      set: (o, v) => (o.rotationQuaternion = vec4(v, ASSIGN))
    },
    rotation_axis_angle: {
      get: (o, p) => s.math('Floats', o.rotationAxisAngle, [p.ref, p.name]),
      set: (o, v) => (o.rotationAxisAngle = vec4(v, ASSIGN))
    },
    rotation_mode: choice('rotationMode', ['QUATERNION', 'XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX', 'AXIS_ANGLE'])
  };
  /** The two UVs from a place in a flat list */
  const uv = <T>(of: (o: T, j: number) => number[] | undefined): Prop<T> => ({
    get: (o, p) => {
      const l = of(o, p.j);
      return l && s.math('Vector', [at(l, p.i * 2), at(l, p.i * 2 + 1)], [p.ref, p.name]);
    },
    set: (o, v, p) => {
      const l = of(o, p.j);
      floats(v, 2, ASSIGN).forEach((x, k) => {
        if (l) l[p.i * 2 + k] = x;
      });
    }
  });

  const attributeColor = (srgb: boolean): Prop<Mesh> => ({
    get: (o, p) => s.math('Floats', (o.data.colors[p.j]?.v.slice(p.i * 4, p.i * 4 + 4) ?? []).map((x, i) => (srgb && i < 3 ? f32(toSrgb(x)) : x)), [p.ref, p.name]),
    set: (o, v, p) => {
      const c = o.data.colors[p.j];
      if (c) keptColor(c.type, floats(v, 4, ASSIGN), srgb).forEach((x, i) => (c.v[p.i * 4 + i] = x));
    }
  });

  /** A handle: worked out from the points while it is automatic */
  const handle = (key: 'handleLeft' | 'handleRight'): Prop<Curve> => {
    const prop = ofItem(bezierPoint, vector(key));
    return {
      get: (o, p) => {
        const x = spline(o, p);
        if (x) calcHandles(x);
        return prop.get(o, p);
      },
      set: (o, v, p) => {
        prop.set?.(o, v, p);
        // A handle moved by hand is no longer automatic, as in Blender
        const x = bezierPoint(o, p);
        const type = `${key}Type` as const;
        if (x && (x[type] === 'AUTO' || x[type] === 'VECTOR')) x[type] = 'FREE';
      }
    };
  };

  // Collections by what they hold
  const ids = (list: (ID | null)[], ops?: List['ops']): List => ({
    size: list.length,
    item: (i) => s.id(list[i] ?? null),
    key: (i) => list[i]?.name ?? '',
    ops
  });
  const objects = <X>(list: X[], ref: (x: X) => unknown, key: ((x: X) => string) | undefined, ops: List['ops']): List => {
    const of = <T>(i: number, f: (x: X) => T): T | undefined => list.slice(i, i + 1).map(f)[0];
    return { size: list.length, item: (i) => of(i, ref), key: key && ((i) => of(i, key) ?? ''), ops };
  };
  /** Items that are places of an object: vertices, points, slots */
  const places = (size: number, o: object, t: string, more: Partial<List> = {}): List => ({ size, item: (i) => s.ref(o, t, i), ...more });
  const materials = (o: Mesh | Curve, ops: List['ops'] = {}): List =>
    ids(o.materials, {
      append: (a) => void o.materials.push(a[0] === null ? null : argument(a[0], Material, 'Material', 'IDMaterials.append()', 'material')),
      clear: () => {
        o.materials = [];
      },
      ...ops
    });

  /** Vertices, edges, polygons or loops of a mesh, with foreach_get and foreach_set on their columns */
  const elements = (o: Mesh, name: keyof typeof COLUMNS, size: number, t: string, ops: List['ops'] = {}): List => {
    const columns: Record<string, Column | undefined> = COLUMNS[name];
    return places(size, o, t, {
      ops: {
        foreach_get: (a) => {
          const attr = str(a[0], 'attr');
          const c = columns[attr];
          if (!c) throw unsupported(`${name}.foreach_get("${attr}")`, 'Supported: vertices co; polygons use_smooth, material_index, loop_start, loop_total, vertices; edges vertices; loops vertex_index.');
          return c.get(o.data);
        },
        foreach_set: (a) => {
          const attr = str(a[0], 'attr');
          if (!Array.isArray(a[1])) throw new BpyError('TypeError', 'foreach_set(attr, seq): expected a sequence');
          const values = a[1].map((x) => num(x, attr));
          const c = columns[attr];
          if (!c?.set) throw unsupported(`${name}.foreach_set("${attr}")`, 'Supported: vertices co; polygons use_smooth, material_index; edges vertices. Use from_pydata to make faces.');
          c.set(o.data, values);
        },
        ...ops
      }
    });
  };

  /** The points of a curve's spline */
  const points = (o: Curve, i: number, name: 'bezier_points' | 'points'): List => {
    const sp = o.splines[i];
    if (!sp) throw new BpyError('ReferenceError', 'StructRNA of type Spline has been removed');
    const bezier = name === 'bezier_points';
    return {
      size: (bezier ? sp.bezierPoints : sp.points).length,
      item: (j) => s.ref(o, bezier ? 'BezierSplinePoint' : 'SplinePoint', i, j),
      ops: {
        add: (a) => {
          const n = a[0] === undefined ? 1 : int(a[0], 'count');
          if (bezier !== (sp.type === 'BEZIER')) throw new BpyError('TypeError', `${name}.add(): this spline has no ${name}`);
          for (let k = 0; k < n; k++) {
            if (bezier) sp.bezierPoints.push(newBezierPoint());
            else sp.points.push(newSplinePoint());
          }
        }
      }
    };
  };

  const socketRef = (v: unknown): { node: ShaderNode; i: number; output: boolean } => {
    const r = refOf(v);
    const node = r?.t === 'NodeSocket' ? s.arg(v) : undefined;
    if (!r || !(node instanceof ShaderNode)) throw new BpyError('TypeError', 'NodeLinks.new(): error with argument 1, "input" - Function.input expected a NodeSocket type');
    return { node, i: r.i ?? 0, output: r.j === 1 };
  };
  const socket = (o: ShaderNode, p: Pick<Place, 'i' | 'j'>): SocketType | undefined => (p.j === 1 ? o.kind.outputs : o.kind.inputs)[p.i];
  const sockets = (o: ShaderNode, list: SocketType[], j: number): List => ({ size: list.length, item: (i) => s.ref(o, 'NodeSocket', i, j), key: (i) => list[i]?.n ?? '', alias: (i) => list[i]?.id });
  const isLinked = (n: ShaderNode, id: string, output: boolean): boolean => {
    const t = [...s.blend.materials, ...s.blend.worlds].find((m) => m.nodes.includes(n));
    return !!t && (output ? t.links.some((l) => l.from === n && l.fromSocket === id) : linkedInput(t, n, id));
  };

  const bmSeq = (bm: BMesh, a: unknown[]) => {
    const seq = str(a[0], 'seq');
    return seq === 'verts' ? bm.verts : seq === 'edges' ? bm.edges : bm.faces;
  };
  const elems = (list: readonly BMElem[]) => list.map((e) => s.elem(e));
  /** A setting of an F-curve or a key, whose change shows at the next update */
  const animated = <T>(prop: Prop<T>): Prop<T> => ({
    ...prop,
    set: (o, v, p) => {
      prop.set?.(o, v, p);
      s.blend.stale = true;
    }
  });
  /** What to key: the numbers of the property a data path names on an object, or on a bone it poses */
  const keyArgs = (o: Obj, a: unknown[], kw: Record<string, unknown>, fn: string, bone?: string) => {
    if (a.length > 1) throw new BpyError('TypeError', `${fn}() takes at most 1 positional argument (${a.length} given)`);
    const path = a[0] ?? kw.data_path;
    if (path === undefined) throw new BpyError('TypeError', `${fn}() missing required argument 'data_path' (pos 1)`);
    if (Array.isArray(kw.options) && kw.options.length) throw unsupported(`${fn} options`, 'Leave options out.');
    const keyed = keyedPath(o, str(path, 'data_path'), kw.index === undefined ? -1 : int(kw.index, 'index'), fn, bone);
    const { frameCurrent, subframe } = s.blend.scene;
    const { frame = null } = kw;
    if (frame !== null && typeof frame !== 'number') throw new BpyError('TypeError', `must be real number, not ${pyType(frame)}`);
    return { ...keyed, frame: frame ?? frameCurrent + subframe };
  };
  const insertKeys = (o: Obj, a: unknown[], kw: Record<string, unknown>, bone?: string): boolean => {
    const { path, values, items, frame } = keyArgs(o, a, kw, 'bpy_struct.keyframe_insert()', bone);
    const curves = ensureCurves(s.blend, o);
    for (const index of items) {
      let curve = curves.find((c) => c.path === path && c.index === index);
      if (!curve) curves.push((curve = { path, index, keys: [] }));
      insertKey(curve, frame, at(values, index));
    }
    return true;
  };
  const deleteKeys = (o: Obj, a: unknown[], kw: Record<string, unknown>, bone?: string): boolean => {
    const { path, items, frame } = keyArgs(o, a, kw, 'bpy_struct.keyframe_delete()', bone);
    const slot = slotOf(o);
    let found = false;
    for (const c of curvesOf(o)) if (c.path === path && items.includes(c.index)) {
      const left = c.keys.filter((k) => Math.abs(k.frame - frame) >= 0.01);
      found ||= left.length < c.keys.length;
      c.keys = left;
    }
    if (slot?.curves) slot.curves = slot.curves.filter((c) => c.keys.length || c.path !== path);
    return found;
  };

  // A bone as its reference names it: by its id, in the armature or its edit mode, or posed by an object
  const boneAt = (o: Armature, p: Pick<Place, 'i' | 'ref'>): Bone => {
    const bone = (p.ref.t === 'EditBone' ? (o.editBones ?? []) : o.bones).find((b) => b.id === p.i);
    if (!bone) throw new BpyError('ReferenceError', `StructRNA of type ${p.ref.t} has been removed`);
    return bone;
  };
  const armatureOf = (o: Obj): Armature => {
    if (o.data instanceof Armature) return o.data;
    throw new BpyError('ReferenceError', 'StructRNA of type Pose has been removed');
  };
  const posedAt = (o: Obj, p: Place): Mat4 => posedMatrix(armatureOf(o), o.pose, boneAt(armatureOf(o), p));
  const poseAtRef = (o: Obj, p: Place): PoseBone => poseOf(o.pose, boneAt(armatureOf(o), p).id);
  /** The bone a value from Python is, of this type and armature or object */
  const boneArg = (v: unknown, raw: unknown, bones: Bone[], t: string, what: string): Bone => {
    const bone = refOf(raw)?.t === t ? bones.find((b) => b.id === refOf(raw)?.i) : undefined;
    if (!bone) throw new BpyError('TypeError', `${what} expected a ${t} type, not ${refOf(raw)?.t ?? pyType(v)}`);
    return bone;
  };
  const above = (bones: Bone[], b: Bone): Bone[] => {
    const parent = parentOf(bones, b);
    return parent ? [parent, ...above(bones, parent)] : [];
  };
  const below = (bones: Bone[], b: Bone): Bone[] => childrenOf(bones, b).flatMap((c) => [c, ...below(bones, c)]);
  /** What a bone at rest and one in edit mode both have */
  const boneProps = (t: 'Bone' | 'EditBone'): Props<Armature> => {
    const all = (o: Armature): Bone[] => (t === 'EditBone' ? (o.editBones ?? []) : o.bones);
    const refs = (o: Armature, bones: Bone[]) => bones.map((b) => s.ref(o, t, b.id));
    const axis = (k: number): Prop<Armature> => ({ get: (o, p) => s.math('Vector', column(restMatrix(boneAt(o, p)), k).map(f32)) });
    const field = (prop: Prop<Bone>): Prop<Armature> => ({ get: (o, p) => prop.get(boneAt(o, p), p), set: (o, v, p) => prop.set?.(boneAt(o, p), v, p) });
    return {
      name: { get: (o, p) => boneAt(o, p).name, set: (o, v, p) => renameBone(s.blend, o, boneAt(o, p), str(v, p.what)) },
      basename: { get: (o, p) => boneAt(o, p).name.split('.')[0] },
      children: { get: (o, p) => refs(o, childrenOf(all(o), boneAt(o, p))) },
      children_recursive: { get: (o, p) => refs(o, below(all(o), boneAt(o, p))) },
      parent_recursive: { get: (o, p) => refs(o, above(all(o), boneAt(o, p))) },
      vector: field(shown((b) => sub(b.tail, b.head))),
      x_axis: axis(0),
      y_axis: axis(1),
      z_axis: axis(2),
      use_deform: field(flag('deform')),
      head_radius: field(float('headRadius', 0)),
      tail_radius: field(float('tailRadius', 0)),
      envelope_distance: field(float('envelopeDistance', 0, 1000)),
      envelope_weight: field(float('envelopeWeight', 0, 1000)),
      use_inherit_rotation: onlyAs('use_inherit_rotation', true, 'Leave it on: a bone turns with its parent in glTF.'),
      inherit_scale: onlyAs('inherit_scale', 'FULL', "Leave it 'FULL': a bone is scaled with its parent in glTF."),
      use_local_location: onlyAs('use_local_location', true, 'Leave it on.'),
      bbone_segments: onlyAs('bbone_segments', 1, 'Leave it 1: glTF bones do not bend. Make a chain of bones.'),
      hide: fixed(false, bool)
    };
  };
  const boneList = (o: Armature, t: 'Bone' | 'EditBone', ops: List['ops'] = {}): List => {
    const bones = t === 'EditBone' ? (o.editBones ?? []) : o.bones;
    const active = bones.find((b) => b.id === o.active);
    return objects(bones, (b) => s.ref(o, t, b.id), (b) => b.name, {
      active: () => (active ? s.ref(o, t, active.id) : null),
      set: (a, raw) => {
        o.active = a[1] === null ? 0 : boneArg(a[1], raw[1], bones, t, `${ASSIGN} ${t === 'EditBone' ? 'ArmatureEditBones' : 'ArmatureBones'}.active`).id;
      },
      ...ops
    });
  };
  /** A vertex group as its reference names it: by its id in the mesh */
  const groupAt = (o: Mesh, id: number): VertexGroup => {
    const group = o.data.groups.find((g) => g.id === id);
    if (!group) throw new BpyError('ReferenceError', 'StructRNA of type VertexGroup has been removed');
    return group;
  };
  const slots = (list: ActionSlot[], ops?: List['ops']): List => objects(list, (x) => s.ref(x, 'ActionSlot'), (x) => `OB${x.name}`, ops);
  const slotArg = (v: unknown, action: Action | null | undefined): ActionSlot | undefined => action?.slots.find((x) => x === v);

  const elemProps = {
    index: integer('index'),
    select: flag('select'),
    hide: flag('hide'),
    is_valid: { get: (o) => o.alive }
  } satisfies Props<BMElem>;

  const newData = (kind: IdKind, a: unknown[]): ID => {
    const name = str(a[0], 'name');
    const b = s.blend;
    switch (kind) {
      case 'objects': {
        const d = a[1] ?? null;
        if (d === null || isObjectData(d)) return b.newObject(name, d);
        throw d instanceof ID ? unsupported(`An object with data of type ${ID_TYPES[d.kind]}`, 'Use a mesh, curve, armature, camera or light, or None for an empty.') : new BpyError('TypeError', `BlendDataObjects.new(): error with argument 2, "object_data" -  Function.object_data expected a ID type, not ${pyType(d)}`);
      }
      case 'meshes':
        return b.newMesh(name);
      case 'armatures':
        return b.newArmature(name);
      case 'curves': {
        const type = enumOf(a[1], ['CURVE', 'SURFACE', 'FONT'], 'type');
        if (type === 'SURFACE') throw unsupported("bpy.data.curves.new(type='SURFACE')", "Use type='CURVE', or build the surface as a mesh.");
        return b.newCurve(name, type);
      }
      case 'images': {
        for (const [i, k] of ['width', 'height'].entries()) if (a[i + 1] === undefined || a[i + 1] === null) throw new BpyError('TypeError', `BlendDataImages.new(): required parameter "${k}" not specified`);
        const [alpha, float, stereo, isData, tiled] = a.slice(3).map((x) => x === true || x === 1);
        if (float || stereo || tiled) throw unsupported(`bpy.data.images.new(${float ? 'float_buffer' : stereo ? 'stereo3d' : 'tiled'}=True)`, 'Leave it out: the image has 8 bits a channel.');
        const image = b.newImage(name);
        image.width = Math.max(1, int(a[1], 'width'));
        image.height = Math.max(1, int(a[2], 'height'));
        image.alpha = !!alpha;
        image.colorspace = isData ? 'Non-Color' : 'sRGB';
        image.reload();
        return image;
      }
      case 'actions':
        return b.newAction(name);
      case 'materials':
        return b.newMaterial(name);
      case 'cameras':
        return b.newCamera(name);
      case 'lights':
        return b.newLight(name, enumOf<LightType>(a[1], ['POINT', 'SUN', 'SPOT', 'AREA'], 'type'));
      case 'worlds':
        return b.newWorld(name);
      case 'textures': {
        if (a[1] === undefined) throw new BpyError('TypeError', 'BlendDataTextures.new(): required parameter "type" not specified');
        const type = textureType(a[1], 'type');
        return Object.assign(b.newTexture(name), { type });
      }
      case 'collections':
        return b.newCollection(name);
      case 'scenes':
        throw unsupported('bpy.data.scenes.new()', 'Work in the one scene, bpy.context.scene.');
    }
  };
  const blendData = (kind: IdKind): List => {
    const type = `BlendData${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
    return ids(s.blend.list(kind), {
      new: (a) => s.id(newData(kind, a)),
      ...(kind === 'meshes' && {
        new_from_object: (a: unknown[]) => {
          const obj = argument(a[0], Obj, 'Object', `${type}.new_from_object()`, 'object');
          return s.id(fillMesh(meshed(obj), s.blend.newMesh(meshed(obj).name)));
        }
      }),
      ...(kind === 'images' && {
        // Python reads the file: the core has no access to it
        load: (a: unknown[]) => {
          const [path, bytes] = [str(a[0], 'filepath'), str(a[1], 'bytes')];
          const have = a[2] === true ? s.blend.images.find((i) => i.path === path) : undefined;
          if (have) return s.id(have);
          const read = readImage(fromBase64(bytes));
          if (!read) throw unsupported(`Reading ${path}, which is no PNG, JPEG or WebP,`, "Convert it with Pillow first: from PIL import Image; Image.open(path).save('picture.png').");
          return s.id(Object.assign(s.blend.newImage(path.replace(/^.*\//, '')), read, { path }));
        }
      }),
      remove: (a) => {
        const id = argument(a[0], ID, ID_TYPES[kind], `${type}.remove()`, ID_TYPES[kind].toLowerCase());
        s.blend.remove(id);
      }
    });
  };

  /** The curve of a path and index among these, made when asked to */
  const curveIn = (curves: FCurve[], v: unknown, i: unknown, make: boolean): unknown => {
    const path = str(v, 'data_path');
    const index = i === undefined || i === null ? 0 : int(i, 'index');
    let c = curves.find((x) => x.path === path && x.index === index);
    if (!c && make) {
      checkPath(path, 'fcurves.new()');
      curves.push((c = { path, index, keys: [] }));
    }
    return c ? s.ref(c, 'FCurve') : null;
  };

  /** The object as the depsgraph evaluates it: a copy, outside bpy.data, whose mesh has the modifiers applied */
  const evaluated = (o: Obj): Obj => {
    if (originals.has(o) || !(o.data instanceof Mesh)) return o;
    const me = new Mesh();
    me.name = o.data.name;
    me.data = evaluatedMesh(o, o.data);
    me.materials = me.data.slots ?? [...o.data.materials];
    const e = Object.assign(copyInto(o, new Obj(null)), { name: o.name, data: me, modifiers: [] });
    originals.set(e, o);
    return e;
  };

  const tables = {
    BlendData: { lists: Object.fromEntries(Object.keys(ID_TYPES).filter(isIdKind).map((kind) => [kind, () => blendData(kind)])) },

    Object: {
      props: {
        ...idProps,
        type: { get: (o) => o.type },
        is_evaluated: { get: (o) => originals.has(o) },
        original: { get: (o) => s.id(originals.get(o) ?? o) },
        data: {
          get: (o) => s.id(o.data),
          set: (o, v, p) => {
            if (o.data instanceof Armature && v instanceof Armature) {
              o.data = v;
              o.pose = [];
            } else if ((o.type === 'MESH' && v instanceof Mesh) || (o.type === 'CAMERA' && v instanceof Camera) || (o.type === 'LIGHT' && v instanceof Light)) o.data = v;
            else throw o.data ? new BpyError('TypeError', `${p.what} expected a ${ID_TYPES[o.data.kind]} type, not ${pyType(v)}`) : unsupported('Giving data to an empty', 'Make the object with its data: bpy.data.objects.new(name, data).');
          }
        },
        ...placed,
        delta_location: vector('deltaLocation'),
        dimensions: {
          get: (o, p) => s.math('Vector', boundsSize(o).map((x, i) => f32(x * Math.abs(at(o.scale, i)))), [p.ref, p.name]),
          set: (o, v) => {
            const want = vec3(v, ASSIGN);
            const size = boundsSize(o);
            const k = (i: number) => (at(size, i) > 0 ? at(want, i) / at(size, i) : at(o.scale, i));
            o.scale = f32v([k(0), k(1), k(2)]);
          }
        },
        parent: {
          get: (o) => s.id(o.parent),
          set: (o, v, p) => {
            const parent = pointer(v, Obj, 'Object', p.what);
            for (let x = parent; x; x = x.parent) if (x === o) throw new BpyError('RuntimeError', `Loop in parents`);
            o.setParent(parent);
          }
        },
        parent_type: {
          get: (o) => o.parentType,
          set: (o, v) => {
            const kind = enumOf(v, o.parent?.data instanceof Armature ? ['OBJECT', 'ARMATURE', 'BONE'] : ['OBJECT'], ASSIGN);
            if (kind === 'ARMATURE') throw unsupported("parent_type = 'ARMATURE'", "Leave it 'OBJECT' and give the mesh an Armature modifier: m = obj.modifiers.new('Armature', 'ARMATURE'); m.object = rig.");
            o.parentType = kind === 'BONE' ? 'BONE' : 'OBJECT';
          }
        },
        parent_bone: { get: (o) => o.parentBone, set: (o, v, p) => (o.parentBone = str(v, p.what)) },
        pose: { get: (o) => (o.data instanceof Armature ? s.ref(o, 'Pose') : null) },
        matrix_world: matrixProp((o) => o.matrixWorld, (o, m) => (o.matrixWorld = m)),
        matrix_basis: matrixProp((o) => o.matrixBasis, (o, m) => (o.matrixBasis = m)),
        matrix_local: matrixProp(
          (o) => (o.parent ? mul(o.matrixParentInverse, o.matrixBasis) : o.matrixBasis),
          (o, m) => (o.matrixBasis = o.parent ? mul(invert(o.matrixParentInverse), m) : m)
        ),
        matrix_parent_inverse: matrixProp((o) => o.matrixParentInverse, (o, m) => (o.matrixParentInverse = m.map(f32))),
        animation_data: { get: (o) => (o.animation ? s.ref(o, 'AnimData') : null) },
        hide_viewport: flag('hideViewport'),
        hide_render: flag('hideRender'),
        display_type: choice('displayType', ['BOUNDS', 'WIRE', 'SOLID', 'TEXTURED']),
        show_in_front: fixed(false, bool),
        show_name: fixed(false, bool),
        empty_display_type: choice('emptyDisplayType', EMPTY_TYPES),
        empty_display_size: float('emptyDisplaySize', 1e-4, 1000),
        active_material_index: {
          get: (o) => o.activeMaterialIndex,
          set: (o, v, p) => (o.activeMaterialIndex = Math.max(0, Math.min(int(v, p.what, p.float), Math.max(o.slotCount - 1, 0))))
        },
        active_material: {
          get: (o) => s.id(o.slotMaterialAt(o.activeMaterialIndex)),
          set: (o, v, p) => {
            const m = pointer(v, Material, 'Material', p.what);
            if (!(o.data instanceof Mesh)) throw unsupported(`active_material on a ${o.type} object`, 'Give materials to mesh objects.');
            if (!o.slotCount) o.data.materials.push(m);
            else setSlot(o, o.data, o.activeMaterialIndex, m);
          }
        },
        children: { get: (o) => s.blend.objects.filter((c) => c.parent === o).map((c) => s.id(c)) },
        users_collection: { get: (o) => s.blend.usersCollection(o).map((c) => s.id(c)) },
        mode: { get: (o) => o.mode }
      },
      methods: {
        ...customProps,
        animation_data_create: (o) => {
          o.animation ??= { action: null, slot: 0 };
          return s.ref(o, 'AnimData');
        },
        animation_data_clear: (o) => {
          o.animation = null;
        },
        keyframe_insert: (o, a, kw) => insertKeys(o, a, kw),
        keyframe_delete: (o, a, kw) => deleteKeys(o, a, kw),
        select_set: (o, a, kw) => s.blend.select(o, bool(a[0] ?? kw.state, 'state')),
        select_get: (o) => s.blend.inViewLayer(o) && s.blend.viewLayer.selected.has(o),
        hide_set: (o, a, kw) => {
          o.hidden = bool(a[0] ?? kw.state, 'state');
        },
        hide_get: (o) => o.hidden,
        visible_get: (o) => s.blend.inViewLayer(o) && !o.hidden && !o.hideViewport,
        copy: (o) => {
          const c = copyInto(o, s.blend.newObject(o.name, o.data));
          // A copy of a selected object is selected once it is linked, as in Blender
          if (s.blend.viewLayer.selected.has(o)) s.blend.viewLayer.selected.add(c);
          return s.id(c);
        },
        evaluated_get: (o, a, kw) => {
          depsgraph(a[0] ?? kw.depsgraph);
          return s.id(evaluated(o));
        },
        ray_cast: (o, a, kw) => {
          const what = 'Object.ray_cast()';
          if (a.length > 2) throw new BpyError('TypeError', `${what}: required parameter "distance" to be a keyword argument!`);
          const spare = Object.keys(kw).find((k) => !['origin', 'direction', 'distance', 'depsgraph'].includes(k));
          if (spare) throw new BpyError('TypeError', `${what}: was called with invalid keyword argument(s) (${spare}), expected (origin, direction, distance, depsgraph)`);
          const given = (i: number, k: string): Vec3 => {
            const v = a[i] ?? kw[k];
            if (v === undefined) throw new BpyError('TypeError', `${what}: required parameter "${k}" not specified`);
            return vec3(v, `${what}: error with argument ${i + 1}, "${k}" - `);
          };
          const from = given(0, 'origin');
          const way = f32v(normalize(given(1, 'direction')));
          if (kw.depsgraph) depsgraph(kw.depsgraph);
          const shown = s.blend.inViewLayer(originals.get(o) ?? o) && !o.hideViewport ? s.raysAt(o, () => shownMesh(o)) : undefined;
          if (!shown) throw new BpyError('RuntimeError', `Error: Object '${o.name}' has no evaluated mesh data`);
          const { tri, far } = shown.ahead(from, way, num(kw.distance ?? Infinity, 'distance'));
          const [at, normal]: [Vec3, Vec3] = tri < 0 ? [[0, 0, 0], [0, 0, 0]] : [f32v(add(from, scale(way, far))), f32v(shown.normal(tri))];
          return [tri >= 0, s.math('Vector', at), s.math('Vector', normal), shown.faceOf[tri] ?? -1];
        },
        to_mesh: (o, a, kw) => {
          const given = a[1] ?? kw.depsgraph;
          if (given) depsgraph(given);
          const me = new Mesh();
          me.name = meshed(o).name;
          return s.id(fillMesh(meshed(o), me));
        },
        to_mesh_clear: nothing
      },
      lists: {
        vertex_groups: (o) => {
          const me = o.data instanceof Mesh ? o.data : undefined;
          const groups = me?.data.groups ?? [];
          const ref = (g: VertexGroup | undefined) => (me && g ? s.ref(me, 'VertexGroup', g.id) : null);
          const active = () => groups.findIndex((g) => g.id === me?.data.activeGroup);
          return objects(groups, ref, (g) => g.name, {
            new: (a) => {
              if (!me) throw new BpyError('RuntimeError', `Error: VertexGroups.new() is not supported for '${o.data ? ID_TYPES[o.data.kind] : 'Empty'}' objects`);
              const name = typeof a[0] === 'string' ? cut(a[0], 63) : '';
              const g = me.data.addGroup(numbered(name || 'Group', (n) => groups.some((x) => x.name === n)));
              me.data.activeGroup = g.id;
              return ref(g);
            },
            remove: (a, raw) => {
              const r = refOf(raw[0]);
              if (r?.t !== 'VertexGroup') throw new BpyError('TypeError', `VertexGroups.remove(): error with argument 1, "group" -  Function.group expected a VertexGroup type, not ${pyType(a[0])}`);
              if (!me || a[0] !== me) throw new BpyError('RuntimeError', `Error: VertexGroup not in object '${o.name}'`);
              const i = groups.indexOf(groupAt(me, r.i ?? 0));
              groups.splice(i, 1);
              if (active() < 0) me.data.activeGroup = groups[Math.max(0, i - 1)]?.id ?? 0;
            },
            clear: () => {
              if (me) me.data.groups = [];
            },
            active: () => ref(groups[active()]),
            active_index: active,
            set: (a, raw) => {
              const i = a[0] === 'active' ? groups.findIndex((g) => g.id === refOf(raw[1])?.i) : int(a[1], 'active_index');
              if (me && groups[i]) me.data.activeGroup = groups[i].id;
            }
          });
        },
        material_slots: (o) => places(o.slotCount, o, 'MaterialSlot', { key: (i) => o.slotMaterialAt(i)?.name ?? '' }),
        modifiers: (o) => {
          const ref = (m: Modifier) => s.ref(m, modifierClass(m.type));
          return objects(o.modifiers, ref, (m) => m.name, {
            new: (a) => {
              if (!(o.data instanceof Mesh)) throw unsupported(`Modifiers on a ${o.type} object`, o.data instanceof Curve ? "Convert it to a mesh first: bpy.ops.object.convert(target='MESH')." : 'Add modifiers to mesh objects.');
              return ref(newModifier(o, str(a[0], 'name'), str(a[1], 'type')));
            },
            remove: (a) => {
              removeModifiers(o, (m) => m === a[0]);
            },
            clear: () => {
              removeModifiers(o, () => true);
            },
            move: (a) => {
              const from = int(a[0], 'from_index');
              const to = int(a[1], 'to_index');
              const n = o.modifiers.length;
              if (from < 0 || from >= n || to < 0 || to >= n) throw new BpyError('RuntimeError', 'Error: Cannot move modifier beyond the end of the stack');
              o.modifiers.splice(to, 0, ...o.modifiers.splice(from, 1));
            }
          });
        }
      }
    } satisfies Struct<Obj>,

    MaterialSlot: {
      props: {
        material: {
          get: (o, p) => s.id(o.slotMaterialAt(p.i)),
          set: (o, v, p) => {
            const m = pointer(v, Material, 'Material', p.what);
            if (o.data instanceof Mesh) setSlot(o, o.data, p.i, m);
          }
        },
        link: {
          get: (o, p) => o.slotLink[p.i] ?? 'DATA',
          set: (o, v, p) => (o.slotLink[p.i] = enumOf(v, ['DATA', 'OBJECT'], ASSIGN))
        },
        name: { get: (o, p) => o.slotMaterialAt(p.i)?.name ?? '' }
      }
    } satisfies Struct<Obj>,

    Mesh: {
      props: {
        ...idProps,
        is_editmode: always(false),
        remesh_voxel_size: within((o) => o.remesh, float('size', 0)),
        use_remesh_preserve_volume: within((o) => o.remesh, flag('volume')),
        use_remesh_preserve_attributes: within((o) => o.remesh, flag('attributes')),
        remesh_mode: onlyAs('mesh.remesh_mode', 'VOXEL', "Leave it 'VOXEL'."),
        remesh_voxel_adaptivity: onlyAs('mesh.remesh_voxel_adaptivity', 0, 'Leave it 0; a larger remesh_voxel_size gives fewer faces.'),
        use_remesh_fix_poles: onlyAs('mesh.use_remesh_fix_poles', false, 'Leave it off.')
      },
      methods: {
        ...customProps,
        from_pydata: (o, a, kw) => {
          const [verts = kw.vertices, edges = kw.edges, faces = kw.faces, shadeFlat = kw.shade_flat ?? true] = a;
          fromPydata(o.data, verts, edges, faces, bool(shadeFlat, 'shade_flat'));
        },
        update: (o, a, kw) => {
          if (bool(a[0] ?? kw.calc_edges ?? false, 'calc_edges')) o.data.calcEdges();
        },
        validate: (o) => validate(o.data),
        transform: (o, a, kw) => o.data.transform(matrix(a[0] ?? kw.matrix, 'matrix')),
        shade_smooth: (o) => {
          o.data.sharpFace = o.data.sharpFace.map(() => false);
        },
        set_sharp_from_angle: (o, a, kw) => {
          if (a.length) throw new BpyError('TypeError', 'Mesh.set_sharp_from_angle(): required parameter "angle" to be a keyword argument!');
          o.data.sharpenByAngle(f32(num(kw.angle ?? Math.PI, 'angle')));
        },
        shade_flat: (o) => {
          o.data.sharpFace = o.data.sharpFace.map(() => true);
        },
        clear_geometry: (o) => {
          o.data = new MeshData();
        },
        copy: (o) => s.id(copyInto(o, s.blend.newMesh(o.name))),
        calc_loop_triangles: nothing
      },
      lists: {
        vertices: (o) =>
          elements(o, 'vertices', o.data.vertCount, 'MeshVertex', {
            add: (a) => {
              for (let i = int(a[0], 'count'); i > 0; i--) o.data.co.push(0, 0, 0);
              o.data.fitAttributes();
            }
          }),
        edges: (o) =>
          elements(o, 'edges', o.data.edges.length / 2, 'MeshEdge', {
            add: (a) => {
              for (let i = int(a[0], 'count'); i > 0; i--) {
                o.data.edges.push(0, 0);
                o.data.sharpEdge.push(false);
              }
            }
          }),
        polygons: (o) => elements(o, 'polygons', o.data.faceCount, 'MeshPolygon'),
        loops: (o) => elements(o, 'loops', o.data.loopCount, 'MeshLoop'),
        uv_layers: (o) => {
          const { data } = o;
          return places(data.uvLayers.length, o, 'MeshUVLoopLayer', {
            key: (i) => data.uvLayers[i]?.name ?? '',
            ops: {
              new: (a) => {
                const name = free(typeof a[0] === 'string' ? a[0] : 'UVMap', (n) => data.uvLayers.some((l) => l.name === n), 'UVMap');
                const src = data.uvLayers[data.activeUv];
                data.uvLayers.push({ name, uv: src ? [...src.uv] : Array.from({ length: data.loopCount * 2 }, () => 0) });
                if (data.uvLayers.length === 1) data.activeUv = 0;
                return s.ref(o, 'MeshUVLoopLayer', data.uvLayers.length - 1);
              },
              active: () => (data.uvLayers.length ? s.ref(o, 'MeshUVLoopLayer', data.activeUv) : null),
              remove: (_a, raw) => {
                const i = itemOf(raw[0], 'MeshUVLoopLayer');
                if (i < 0 || i >= data.uvLayers.length) throw new BpyError('ValueError', 'Unable to remove UV layer');
                data.uvLayers.splice(i, 1);
                if (data.activeUv >= i && data.activeUv > 0) data.activeUv--;
              }
            }
          });
        },
        skin_vertices: (o) => places(o.data.skin ? 1 : 0, o, 'MeshSkinVertexLayer', { key: () => 'skin_modifier_radius' }),
        color_attributes: (o) => {
          const { data } = o;
          const ref = (i: number) => (i < data.colors.length ? s.ref(o, 'ColorAttribute', i) : null);
          return places(data.colors.length, o, 'ColorAttribute', {
            key: (i) => data.colors[i]?.name ?? '',
            ops: {
              new: (a) => {
                for (const [i, name] of ['name', 'type', 'domain'].entries()) if (a[i] === undefined || a[i] === null) throw new BpyError('TypeError', `AttributeGroupMesh.new(): required parameter "${name}" not specified`);
                const type = str(a[1], 'type');
                const domain = str(a[2], 'domain');
                if (type !== 'FLOAT_COLOR' && type !== 'BYTE_COLOR') throw unsupported(`color_attributes.new(type='${type}')`, "Use type='FLOAT_COLOR' or 'BYTE_COLOR'.");
                if (domain !== 'POINT' && domain !== 'CORNER') throw unsupported(`color_attributes.new(domain='${domain}')`, "Use domain='POINT' or 'CORNER'.");
                data.colors.push(newColors(data, free(str(a[0], 'name') || 'Attribute', (n) => [...data.colors, ...data.uvLayers].some((c) => c.name === n)), type, domain));
                return ref(data.colors.length - 1);
              },
              remove: (_a, raw) => {
                const i = itemOf(raw[0], 'ColorAttribute');
                if (i < 0 || i >= data.colors.length) throw new BpyError('RuntimeError', 'Error: Attribute not found in this group');
                data.colors.splice(i, 1);
                for (const k of ['activeColor', 'renderColor'] as const) if (data[k] >= i && data[k] > 0) data[k]--;
              },
              active_color: () => ref(data.activeColor),
              active_color_index: () => (data.colors.length ? data.activeColor : -1),
              active_color_name: () => data.colors[data.activeColor]?.name ?? '',
              render_color_index: () => (data.colors.length ? data.renderColor : -1),
              default_color_name: () => data.colors[data.renderColor]?.name ?? '',
              set: (a, raw) => {
                const name = str(a[0], 'name');
                const i = name === 'active_color' ? itemOf(raw[1], 'ColorAttribute') : name.endsWith('_name') ? data.colors.findIndex((c) => c.name === a[1]) : int(a[1], name);
                if (i < 0 || i >= data.colors.length) return;
                if (name.startsWith('active')) data.activeColor = i;
                else data.renderColor = i;
              }
            }
          });
        },
        materials: (o) =>
          materials(o, {
            pop: (a) => s.id(o.materials.splice(a[0] === undefined ? o.materials.length - 1 : int(a[0], 'index'), 1)[0] ?? null),
            setitem: (a) => {
              const i = int(a[0], 'index');
              if (i < 0 || i >= o.materials.length) throw new BpyError('IndexError', `bpy_prop_collection[index] = value: index ${i} out of range`);
              const m = a[1];
              if (m !== null && !(m instanceof Material)) throw new BpyError('TypeError', `bpy_prop_collection[key] = value: invalid, expected a StructRNA type or None, not a ${pyType(m)}`);
              o.materials[i] = m;
            }
          })
      }
    } satisfies Struct<Mesh>,

    MeshVertex: {
      props: {
        co: { get: (o, p) => s.math('Vector', o.data.vert(p.i), [p.ref, p.name]), set: (o, v, p) => o.data.setVert(p.i, vec3(v, ASSIGN)) },
        index,
        normal: { get: (o, p) => s.math('Vector', s.normalsOf(o.data, 'vertexNormals')[p.i] ?? [0, 0, 0]) },
        select: selected('vert'),
        hide: onlyAs('hide', false, 'Delete the elements instead (bmesh.ops.delete).')
      },
      lists: { groups: (o, p) => objects(o.data.groups.filter((g) => at(g.w, p.i) >= 0), (g) => s.ref(o, 'VertexGroupElement', p.i, g.id), undefined, {}) }
    } satisfies Struct<Mesh>,

    VertexGroupElement: {
      props: {
        group: { get: (o, p) => o.data.groups.indexOf(groupAt(o, p.j)) },
        weight: {
          get: (o, p) => at(groupAt(o, p.j).w, p.i),
          set: (o, v, p) => (groupAt(o, p.j).w[p.i] = weightOf(num(v, p.what)))
        }
      }
    } satisfies Struct<Mesh>,

    VertexGroup: {
      props: {
        name: {
          get: (o, p) => groupAt(o, p.i).name,
          set: (o, v, p) => {
            const g = groupAt(o, p.i);
            g.name = numbered(cut(str(v, p.what), 63), (n) => o.data.groups.some((x) => x !== g && x.name === n));
          }
        },
        index: { get: (o, p) => o.data.groups.indexOf(groupAt(o, p.i)) },
        lock_weight: fixed(false, bool)
      },
      methods: {
        weight: (o, a, kw, p) => {
          const w = groupAt(o, p.i).w[int(a[0] ?? kw.index, 'index')] ?? -1;
          if (w < 0) throw new BpyError('RuntimeError', 'Error: Vertex not in group');
          return decimal(w);
        },
        add: (o, a, kw, p) => {
          const { w } = groupAt(o, p.i);
          const [index = kw.index, weight = kw.weight, type = kw.type] = a;
          const fn = 'VertexGroup.add()';
          const vertices = indices(index, fn);
          for (const [name, v] of [['weight', weight], ['type', type]] as const) if (v === undefined) throw new BpyError('TypeError', `${fn}: required parameter "${name}" not specified`);
          const how = enumOf(type, ['REPLACE', 'ADD', 'SUBTRACT'], `${fn}: error with argument 3, "type" - `);
          const n = weightOf(num(weight, `${fn}: error with argument 2, "weight" -  Function.weight`));
          for (const v of vertices) {
            const was = w[v];
            // A vertex that is not there is passed over, and one not in the group has nothing taken from it
            if (was === undefined || (was < 0 && how === 'SUBTRACT')) continue;
            w[v] = how === 'REPLACE' || was < 0 ? n : weightOf(how === 'ADD' ? was + n : was - n);
          }
        },
        remove: (o, a, kw, p) => {
          const { w } = groupAt(o, p.i);
          for (const v of indices(a[0] ?? kw.index, 'VertexGroup.remove()')) if (w[v] !== undefined) w[v] = -1;
        }
      }
    } satisfies Struct<Mesh>,

    Armature: {
      props: {
        ...idProps,
        display_type: choice('displayType', ['OCTAHEDRAL', 'STICK', 'BBONE', 'ENVELOPE', 'WIRE']),
        pose_position: choice('posePosition', ['POSE', 'REST']),
        is_editmode: { get: (o) => o.editBones !== null },
        show_names: fixed(false, bool),
        show_axes: fixed(false, bool)
      },
      methods: {
        ...customProps,
        copy: (o) => s.id(copyInto(o, s.blend.newArmature(o.name))),
        transform: (o, a, kw) => {
          const m = matrix(a[0] ?? kw.matrix, 'matrix');
          for (const b of o.editBones ?? o.bones) moveBone(b, m, true, true);
        }
      },
      lists: {
        bones: (o) => boneList(o, 'Bone'),
        edit_bones: (o) =>
          boneList(o, 'EditBone', {
            new: (a) => {
              const name = str(a[0], 'name');
              const bones = o.editBones;
              if (!bones) throw new BpyError('RuntimeError', `Error: Armature '${o.name}' not in edit mode, cannot add an editbone`);
              const bone = newBone(++o.last, numbered(cut(name, 63) || 'Bone', (n) => bones.some((b) => b.name === n)));
              bones.push(bone);
              return s.ref(o, 'EditBone', bone.id);
            },
            remove: (a, raw) => {
              const bone = boneArg(a[0], raw[0], o.editBones ?? [], 'EditBone', 'ArmatureEditBones.remove(): error with argument 1, "bone" -  Function.bone');
              if (o.editBones) o.editBones = removeBone(o.editBones, bone);
              if (o.active === bone.id) o.active = 0;
            }
          })
      }
    } satisfies Struct<Armature>,

    EditBone: {
      props: {
        ...boneProps('EditBone'),
        head: { get: (o, p) => s.math('Vector', boneAt(o, p).head, [p.ref, p.name]), set: (o, v, p) => setHead(o.editBones ?? [], boneAt(o, p), vec3(v, ASSIGN)) },
        tail: { get: (o, p) => s.math('Vector', boneAt(o, p).tail, [p.ref, p.name]), set: (o, v, p) => setTail(o.editBones ?? [], boneAt(o, p), vec3(v, ASSIGN)) },
        roll: { get: (o, p) => boneAt(o, p).roll, set: (o, v, p) => (boneAt(o, p).roll = f32(num(v, p.what))) },
        length: {
          get: (o, p) => f32(boneLength(boneAt(o, p))),
          set: (o, v, p) => {
            const b = boneAt(o, p);
            setTail(o.editBones ?? [], b, add(b.head, scale(normalize(sub(b.tail, b.head)), num(v, p.what))));
          }
        },
        center: { get: (o, p) => s.math('Vector', scale(add(boneAt(o, p).head, boneAt(o, p).tail), 0.5).map(f32)) },
        parent: {
          get: (o, p) => {
            const parent = parentOf(o.editBones ?? [], boneAt(o, p));
            return parent ? s.ref(o, 'EditBone', parent.id) : null;
          },
          set: (o, v, p) => {
            if (v !== null && v !== o) throw new BpyError('TypeError', `${p.what} expected a EditBone type, not ${pyType(v)}`);
            const bone = boneAt(o, p);
            setParent(o.editBones ?? [], bone, v === null ? null : boneArg(v, p.raw, o.editBones ?? [], 'EditBone', p.what));
          }
        },
        use_connect: { get: (o, p) => boneAt(o, p).connect, set: (o, v, p) => setConnect(o.editBones ?? [], boneAt(o, p), bool(v, p.what, p.float)) },
        matrix: { get: (o, p) => s.math('Matrix', rows(restMatrix(boneAt(o, p))), [p.ref, p.name]), set: (o, v, p) => layAlong(boneAt(o, p), matrix(v, p.what)) },
        select: fixed(false, bool),
        select_head: fixed(false, bool),
        select_tail: fixed(false, bool)
      },
      methods: {
        align_roll: (o, a, kw, p) => alignRoll(boneAt(o, p), vec3(a[0] ?? kw.vector, 'EditBone.align_roll(): error with argument 1, "vector" - ')),
        align_orientation: (o, a, _kw, p) => {
          if (a[0] !== o) throw new BpyError('TypeError', 'EditBone.align_orientation(): expected another bone of the armature');
          const like = boneArg(a[0], p.raw, o.editBones ?? [], 'EditBone', 'EditBone.align_orientation():');
          const b = boneAt(o, p);
          b.tail = f32v(add(b.head, scale(normalize(sub(like.tail, like.head)), boneLength(b))));
          b.roll = like.roll;
        },
        transform: (o, a, kw, p) => moveBone(boneAt(o, p), matrix(a[0] ?? kw.matrix, 'matrix'), bool(kw.scale ?? a[1] ?? true, 'scale'), bool(kw.roll ?? a[2] ?? true, 'roll')),
        translate: (o, a, kw, p) => moveBone(boneAt(o, p), translation(vec3(a[0] ?? kw.vec, 'vec')), false, false)
      }
    } satisfies Struct<Armature>,

    Bone: {
      props: {
        ...boneProps('Bone'),
        parent: {
          get: (o, p) => {
            const parent = parentOf(o.bones, boneAt(o, p));
            return parent ? s.ref(o, 'Bone', parent.id) : null;
          }
        },
        use_connect: { get: (o, p) => boneAt(o, p).connect },
        length: { get: (o, p) => f32(boneLength(boneAt(o, p))) },
        head_local: { get: (o, p) => s.math('Vector', boneAt(o, p).head) },
        tail_local: { get: (o, p) => s.math('Vector', boneAt(o, p).tail) },
        matrix_local: { get: (o, p) => s.math('Matrix', rows(restMatrix(boneAt(o, p)))) },
        // From the end of its parent, along the parent's axes
        matrix: { get: (o, p) => s.math('Matrix', rows(fromParent(o, boneAt(o, p)), 3)) },
        head: { get: (o, p) => s.math('Vector', fromEnd(o, boneAt(o, p), 'head').map(f32)) },
        tail: { get: (o, p) => s.math('Vector', fromEnd(o, boneAt(o, p), 'tail').map(f32)) },
        center: { get: (o, p) => s.math('Vector', scale(add(fromEnd(o, boneAt(o, p), 'head'), fromEnd(o, boneAt(o, p), 'tail')), 0.5).map(f32)) }
      }
    } satisfies Struct<Armature>,

    Pose: {
      lists: { bones: (o) => objects(armatureOf(o).bones, (b) => s.ref(o, 'PoseBone', b.id), (b) => b.name, {}) }
    } satisfies Struct<Obj>,

    PoseBone: {
      props: {
        ...Object.fromEntries(Object.entries(placed).map(([k, prop]): [string, Prop<Obj>] => [k, ofItem(poseAtRef, prop)])),
        name: { get: (o, p) => boneAt(armatureOf(o), p).name, set: (o, v, p) => renameBone(s.blend, armatureOf(o), boneAt(armatureOf(o), p), str(v, p.what)) },
        bone: { get: (o, p) => s.ref(armatureOf(o), 'Bone', p.i) },
        parent: {
          get: (o, p) => {
            const parent = parentOf(armatureOf(o).bones, boneAt(armatureOf(o), p));
            return parent ? s.ref(o, 'PoseBone', parent.id) : null;
          }
        },
        children: { get: (o, p) => childrenOf(armatureOf(o).bones, boneAt(armatureOf(o), p)).map((b) => s.ref(o, 'PoseBone', b.id)) },
        matrix: {
          get: (o, p) => s.math('Matrix', rows(posedAt(o, p)), [p.ref, p.name]),
          set: (o, v, p) => poseAt(armatureOf(o), o.pose, boneAt(armatureOf(o), p), matrix(v, p.what))
        },
        matrix_basis: { get: (o, p) => s.math('Matrix', rows(poseMatrix(poseAtRef(o, p), boneAt(armatureOf(o), p))), [p.ref, p.name]), set: (o, v, p) => placeAt(poseAtRef(o, p), matrix(v, p.what)) },
        matrix_channel: { get: (o, p) => s.math('Matrix', rows(mul(posedAt(o, p), invert(restMatrix(boneAt(armatureOf(o), p)))))) },
        head: { get: (o, p) => s.math('Vector', transformPoint(posedAt(o, p), [0, 0, 0]).map(f32)) },
        tail: { get: (o, p) => s.math('Vector', transformPoint(posedAt(o, p), [0, boneLength(boneAt(armatureOf(o), p)), 0]).map(f32)) },
        length: { get: (o, p) => f32(boneLength(boneAt(armatureOf(o), p))) },
        x_axis: { get: (o, p) => s.math('Vector', column(posedAt(o, p), 0).map(f32)) },
        y_axis: { get: (o, p) => s.math('Vector', column(posedAt(o, p), 1).map(f32)) },
        z_axis: { get: (o, p) => s.math('Vector', column(posedAt(o, p), 2).map(f32)) },
        lock_location: fixed([false, false, false], (v) => sequence(v, 3, ASSIGN)),
        lock_rotation: fixed([false, false, false], (v) => sequence(v, 3, ASSIGN)),
        lock_scale: fixed([false, false, false], (v) => sequence(v, 3, ASSIGN)),
        select: fixed(false, bool)
      },
      methods: {
        keyframe_insert: (o, a, kw, p) => insertKeys(o, a, kw, boneAt(armatureOf(o), p).name),
        keyframe_delete: (o, a, kw, p) => deleteKeys(o, a, kw, boneAt(armatureOf(o), p).name)
      }
    } satisfies Struct<Obj>,

    MeshEdge: {
      props: {
        index,
        vertices: { get: (o, p) => s.math('Array', edgeVerts(o, p)) },
        key: { get: (o, p) => edgeVerts(o, p).sort((a, b) => a - b) },
        use_edge_sharp: {
          get: (o, p) => !!o.data.sharpEdge[p.i],
          set: (o, v, p) => (o.data.sharpEdge[p.i] = bool(v, p.what, p.float))
        },
        select: selected('edge')
      }
    } satisfies Struct<Mesh>,

    MeshPolygon: {
      props: {
        index,
        vertices: {
          get: (o, p) => s.math('Array', o.data.faceVerts(p.i)),
          set: (o, v, p) => {
            const start = at(o.data.loopStart, p.i);
            if (Array.isArray(v)) v.forEach((x, k) => (o.data.loopVert[start + k] = int(x, 'vertices')));
          }
        },
        loop_start: { get: (o, p) => at(o.data.loopStart, p.i) },
        loop_total: { get: (o, p) => at(o.data.loopTotal, p.i) },
        loop_indices: { get: (o, p) => Array.from({ length: at(o.data.loopTotal, p.i) }, (_, k) => at(o.data.loopStart, p.i) + k) },
        use_smooth: {
          get: (o, p) => !o.data.sharpFace[p.i],
          set: (o, v, p) => (o.data.sharpFace[p.i] = !bool(v, p.what, p.float))
        },
        material_index: {
          get: (o, p) => at(o.data.materialIndex, p.i),
          set: (o, v, p) => (o.data.materialIndex[p.i] = Math.max(0, Math.min(32766, int(v, p.what, p.float))))
        },
        normal: { get: (o, p) => s.math('Vector', o.data.faceNormal(p.i).map(f32)) },
        center: { get: (o, p) => s.math('Vector', o.data.faceCenter(p.i).map(f32)) },
        area: { get: (o, p) => f32(polygonArea(o.data.faceVerts(p.i).map((v) => o.data.vert(v)))) },
        select: selected('face'),
        hide: onlyAs('hide', false, 'Delete the elements instead (bmesh.ops.delete).')
      }
    } satisfies Struct<Mesh>,

    MeshLoop: {
      props: {
        index,
        vertex_index: {
          get: (o, p) => at(o.data.loopVert, p.i),
          set: (o, v, p) => (o.data.loopVert[p.i] = int(v, p.what, p.float))
        },
        normal: { get: (o, p) => s.math('Vector', (s.normalsOf(o.data, 'cornerNormals')[p.i] ?? [0, 0, 0]).map(f32)) }
      }
    } satisfies Struct<Mesh>,

    MeshUVLoopLayer: {
      props: {
        name: {
          get: (o, p) => o.data.uvLayers[p.i]?.name ?? '',
          set: (o, v, p) => {
            const l = o.data.uvLayers[p.i];
            if (l) l.name = str(v, p.what);
          }
        },
        active: {
          get: (o, p) => o.data.activeUv === p.i,
          set: (o, v, p) => {
            if (bool(v, p.what, p.float)) o.data.activeUv = p.i;
          }
        },
        active_render: { get: (_o, p) => p.i === 0 }
      },
      lists: { data: (o, p) => ({ size: o.data.loopCount, item: (i) => s.ref(o, 'MeshUVLoop', i, p.i) }) }
    } satisfies Struct<Mesh>,

    MeshUVLoop: { props: { uv: uv((o, j) => o.data.uvLayers[j]?.uv) } } satisfies Struct<Mesh>,

    MeshSkinVertexLayer: {
      props: { name: { get: () => 'skin_modifier_radius' } },
      lists: {
        data: (o) => {
          o.data.fitAttributes();
          const skin = o.data.skin ?? [];
          return places(skin.length, o, 'MeshSkinVertex', {
            ops: {
              foreach_get: (a) => {
                const attr = str(a[0], 'attr');
                if (attr === 'radius') return skin.flatMap((v) => v.radius);
                if (attr === 'use_root') return skin.map((v) => v.root);
                throw unsupported(`skin_vertices[0].data.foreach_get("${attr}")`, 'Supported: radius, use_root.');
              },
              foreach_set: (a) => {
                const attr = str(a[0], 'attr');
                if (attr !== 'radius' && attr !== 'use_root') throw unsupported(`skin_vertices[0].data.foreach_set("${attr}")`, 'Supported: radius, use_root.');
                const n = attr === 'radius' ? 2 : 1;
                const values = Array.isArray(a[1]) ? a[1].map((x) => (typeof x === 'boolean' ? Number(x) : num(x, attr))) : [];
                if (values.length !== skin.length * n) throw new BpyError('RuntimeError', 'internal error setting the array');
                skin.forEach((v, i) => {
                  if (n === 2) v.radius = skinRadius(values.slice(i * 2));
                  else v.root = values[i] !== 0;
                });
              }
            }
          });
        }
      }
    } satisfies Struct<Mesh>,

    MeshSkinVertex: {
      props: {
        radius: {
          get: (o, p) => s.math('Floats', o.data.skin?.[p.i]?.radius ?? [0, 0], [p.ref, p.name]),
          set: (o, v, p) => {
            const x = o.data.skin?.[p.i];
            if (x) x.radius = skinRadius(floats(v, 2, ASSIGN));
          }
        },
        use_root: {
          get: (o, p) => o.data.skin?.[p.i]?.root ?? false,
          set: (o, v, p) => {
            const x = o.data.skin?.[p.i];
            if (x) x.root = bool(v, p.what, p.float);
          }
        },
        use_loose: onlyAs('use_loose of a skin vertex', false, 'Leave it off.')
      }
    } satisfies Struct<Mesh>,

    ColorAttribute: {
      type: (o, p) => (o.data.colors[p.i]?.type === 'BYTE_COLOR' ? 'ByteColorAttribute' : 'FloatColorAttribute'),
      props: {
        name: {
          get: (o, p) => o.data.colors[p.i]?.name ?? '',
          set: (o, v, p) => {
            const c = o.data.colors[p.i];
            if (c) c.name = str(v, p.what);
          }
        },
        data_type: { get: (o, p) => o.data.colors[p.i]?.type },
        domain: { get: (o, p) => o.data.colors[p.i]?.domain }
      },
      lists: {
        data: (o, p) => {
          const c = o.data.colors[p.i];
          if (!c) return undefined;
          const srgbOf = (a: unknown): boolean => {
            if (a !== 'color' && a !== 'color_srgb') throw missing('FloatColorAttributeValue', String(a));
            return a === 'color_srgb';
          };
          return {
            size: c.v.length / 4,
            item: (i) => s.ref(o, 'ColorAttributeValue', i, p.i),
            ops: {
              foreach_get: (a) => (srgbOf(a[0]) ? c.v.map((x, i) => (i % 4 === 3 ? x : f32(toSrgb(x)))) : c.v),
              foreach_set: (a) => {
                const srgb = srgbOf(a[0]);
                const v = Array.isArray(a[1]) ? a[1].map((x) => num(x, 'color')) : [];
                if (v.length !== c.v.length) throw new BpyError('RuntimeError', 'internal error setting the array');
                c.v = Array.from({ length: v.length / 4 }, (_, i) => keptColor(c.type, v.slice(i * 4, i * 4 + 4), srgb)).flat();
              }
            }
          };
        }
      }
    } satisfies Struct<Mesh>,

    ColorAttributeValue: {
      type: (o, p) => (o.data.colors[p.j]?.type === 'BYTE_COLOR' ? 'ByteColorAttributeValue' : 'FloatColorAttributeValue'),
      props: { color: attributeColor(false), color_srgb: attributeColor(true) }
    } satisfies Struct<Mesh>,

    Image: {
      props: {
        ...idProps,
        size: { get: (o) => s.math('Array', [o.width, o.height]) },
        channels: always(4),
        depth: { get: (o) => o.file?.depth ?? (o.alpha ? 32 : 24) },
        is_float: { get: (o) => (o.file?.depth ?? 0) > 32 },
        ...Object.fromEntries(['filepath', 'filepath_raw'].map((k): [string, Prop<Image>] => [k, {
          get: (o) => o.path,
          set: (_o, v) => {
            throw unsupported(`image.${k} = '${str(v, ASSIGN)}'`, 'Read a picture with bpy.data.images.load(path); export_scene.gltf writes the images its materials use into the file.');
          }
        }])),
        has_data: always(true),
        is_dirty: { get: (o) => o.dirty },
        source: { get: (o) => (o.packed || o.file ? 'FILE' : 'GENERATED') },
        type: { get: (o) => (o.packed || o.file ? 'IMAGE' : 'UV_TEST') },
        file_format: {
          get: (o) => o.file?.format ?? 'PNG',
          set: (o, v) => {
            const f = str(v, ASSIGN);
            if (f !== (o.file?.format ?? 'PNG')) throw unsupported(`image.file_format = '${f}'`, 'Leave it: a picture from a file goes into the glTF as it is, another as PNG.');
          }
        },
        alpha_mode: onlyAs('image.alpha_mode', 'STRAIGHT', "Leave it 'STRAIGHT'."),
        colorspace_settings: { get: (o) => s.ref(o, 'ColorManagedInputColorspaceSettings') },
        packed_file: { get: (o) => (o.packed ? s.ref(o, 'PackedFile') : null) }
      },
      methods: {
        ...customProps,
        copy: (o) => {
          const copy = copyInto(o, s.blend.newImage(o.name));
          copy.reload();
          return s.id(copy);
        },
        pack: (o) => {
          if (o.unchanged) {
            o.packed = o.unchanged.bytes;
            return;
          }
          delete o.file;
          o.packed = o.alpha ? o.pixels.slice() : o.pixels.map((x, i) => (i % 4 === 3 ? 255 : x));
          o.dirty = false;
        },
        update: nothing,
        // The pixels as bytes, whose floats Python has as an array
        pixels_get: (o) => toBase64(new Uint8Array(Float32Array.from(pixelsOf(o), (x) => x / 255).buffer)),
        pixels_set: (o, a) => {
          const v = new Float32Array(fromBase64(str(a[0], 'pixels')).buffer);
          o.pixels = Uint8Array.from(v, (x) => Math.round(f32(Math.min(1, Math.max(0, x)) * 255)));
          o.dirty = true;
        },
        ...Object.fromEntries(['save', 'save_render', 'reload', 'scale'].map((k) => [k, () => {
          throw unsupported(`Image.${k}()`, k === 'scale' ? 'Make the image at the size it needs.' : 'export_scene.gltf writes the images its materials use into the file.');
        }]))
      }
    } satisfies Struct<Image>,

    AnimData: {
      props: {
        action: { get: (o) => s.id(o.animation?.action ?? null), set: (o, v, p) => assignAction(o, pointer(v, Action, 'Action', p.what)) },
        action_slot: {
          get: (o) => {
            const slot = slotOf(o);
            return slot ? s.ref(slot, 'ActionSlot') : null;
          },
          set: (o, v) => {
            const { action = null } = o.animation ?? {};
            const slot = slotArg(v, action);
            if (v !== null && !slot) throw new BpyError('TypeError', `${ASSIGN} AnimData.action_slot expected a slot of its action`);
            o.animation = { action, slot: slot?.handle ?? 0, last: slot?.name ?? o.animation?.last };
          }
        },
        action_suitable_slots: { get: (o) => (o.animation?.action?.slots ?? []).map((x) => s.ref(x, 'ActionSlot')) }
      }
    } satisfies Struct<Obj>,

    Action: {
      props: {
        ...idProps,
        frame_range: { get: (o) => s.math('Vector', frameRange(o.slots.flatMap((x) => x.curves ?? []))) },
        curve_frame_range: { get: (o) => s.math('Vector', frameRange(o.slots.flatMap((x) => x.curves ?? []))) },
        is_action_layered: always(true),
        is_action_legacy: always(false),
        is_empty: { get: (o) => !o.slots.length && o.layer === null }
      },
      methods: {
        ...customProps,
        copy: (o) => s.id(copyInto(o, s.blend.newAction(o.name))),
        fcurve_ensure_for_datablock: (o, a, kw) => {
          const obj = argument(a[0] ?? kw.datablock, Obj, 'Object', 'Action.fcurve_ensure_for_datablock()', 'datablock');
          if (obj.animation?.action !== o) throw new BpyError('RuntimeError', `Error: Assign action "${o.name}" to "${obj.name}" before calling this function`);
          return curveIn(ensureCurves(s.blend, obj), a[1] ?? kw.data_path, kw.index, true);
        }
      },
      lists: {
        slots: (o) =>
          slots(o.slots, {
            new: (a) => {
              if (a[0] !== 'OBJECT') throw unsupported(`An action's slot for ${String(a[0])}`, "Use id_type='OBJECT'.");
              return s.ref(newSlot(o, str(a[1], 'name')), 'ActionSlot');
            },
            remove: (a) => {
              o.slots = o.slots.filter((x) => x !== a[0]);
              s.blend.stale = true;
            }
          }),
        layers: (o) => ({
          size: o.layer === null ? 0 : 1,
          item: () => s.ref(o, 'ActionLayer'),
          key: () => o.layer ?? '',
          ops: {
            new: (a) => {
              if (o.layer !== null) throw new BpyError('RuntimeError', 'Error: An Action may not have more than one layer');
              o.layer = str(a[0], 'name');
              return s.ref(o, 'ActionLayer');
            }
          }
        })
      }
    } satisfies Struct<Action>,

    ActionLayer: {
      props: { name: { get: (o) => o.layer, set: (o, v, p) => (o.layer = str(v, p.what)) } },
      lists: {
        strips: (o) => ({
          size: o.strip ? 1 : 0,
          item: () => s.ref(o, 'ActionKeyframeStrip'),
          ops: {
            new: () => {
              if (o.strip) throw new BpyError('RuntimeError', 'Error: A layer may not have more than one strip');
              o.strip = true;
              return s.ref(o, 'ActionKeyframeStrip');
            }
          }
        })
      }
    } satisfies Struct<Action>,

    ActionKeyframeStrip: {
      props: { type: always('KEYFRAME') },
      methods: {
        channelbag: (o, a, kw) => {
          const slot = slotArg(a[0] ?? kw.slot, o);
          if (!slot) throw new BpyError('RuntimeError', 'Error: Cannot return channelbag when slot is None');
          if (a[1] === true || kw.ensure === true) bagOf(o, slot);
          return slot.curves && s.ref(slot, 'ActionChannelbag');
        }
      },
      lists: { channelbags: (o) => objects(o.slots.filter((x) => x.curves), (x) => s.ref(x, 'ActionChannelbag'), undefined, {}) }
    } satisfies Struct<Action>,

    ActionSlot: {
      props: {
        identifier: { get: (o) => `OB${o.name}` },
        name_display: { get: (o) => o.name },
        handle: { get: (o) => o.handle },
        target_id_type: always('OBJECT')
      }
    } satisfies Struct<ActionSlot>,

    ActionChannelbag: {
      props: { slot: { get: (o) => s.ref(o, 'ActionSlot') }, slot_handle: { get: (o) => o.handle } },
      lists: {
        fcurves: (o) => {
          const curves = o.curves ?? [];
          return objects(curves, (c) => s.ref(c, 'FCurve'), undefined, {
            find_curve: (a) => curveIn(curves, a[0], a[1], false),
            new: (a) => {
              if (curveIn(curves, a[0], a[1], false)) throw new BpyError('RuntimeError', `Error: F-Curve '${String(a[0])}[${Number(a[1] ?? 0)}]' already exists in this channelbag`);
              return curveIn(curves, a[0], a[1], true);
            },
            ensure: (a) => curveIn(curves, a[0], a[1], true),
            remove: (a) => {
              o.curves = curves.filter((c) => c !== a[0]);
              s.blend.stale = true;
            },
            clear: () => {
              o.curves = [];
              s.blend.stale = true;
            }
          });
        }
      }
    } satisfies Struct<ActionSlot>,

    FCurve: {
      props: {
        data_path: { get: (o) => o.path },
        array_index: { get: (o) => o.index },
        extrapolation: onlyAs('fcurve.extrapolation', 'CONSTANT', 'Key the values out to where the motion ends.'),
        is_valid: always(true),
        is_empty: { get: (o) => !o.keys.length },
        mute: onlyAs('fcurve.mute', false, 'Remove the curve instead.')
      },
      methods: {
        evaluate: (o, a, kw) => f32(sampler(o)(num(a[0] ?? kw.frame, 'frame'))),
        range: (o) => s.math('Vector', frameRange([o])),
        update: (o) => {
          settle(o);
          s.blend.stale = true;
        }
      },
      lists: {
        modifiers: (o) =>
          objects(o.cycles ? [o.cycles] : [], (x) => s.ref(x, 'FModifierCycles'), () => 'Cycles', {
            new: (a) => {
              if (a[0] !== 'CYCLES' || o.cycles) throw unsupported(o.cycles ? 'A second modifier on an F-curve' : `fcurve.modifiers.new('${String(a[0])}')`, 'Work out the values in the script and key them.');
              o.cycles = { before: 'REPEAT', after: 'REPEAT', timesBefore: 0, timesAfter: 0 };
              s.blend.stale = true;
              return s.ref(o.cycles, 'FModifierCycles');
            },
            remove: () => {
              delete o.cycles;
              s.blend.stale = true;
            }
          }),
        keyframe_points: (o) =>
          objects(o.keys, (k) => s.ref(k, 'Keyframe'), undefined, {
            insert: (a) => {
              s.blend.stale = true;
              return s.ref(insertKey(o, num(a[0], 'frame'), num(a[1], 'value')), 'Keyframe');
            },
            add: (a) => {
              o.loose = true;
              for (let i = 0; i < int(a[0] ?? 1, 'count'); i++) o.keys.push({ frame: 0, value: 0, interpolation: 'BEZIER' });
            },
            remove: (a) => {
              o.keys = o.keys.filter((k) => k !== a[0]);
              s.blend.stale = true;
            },
            clear: () => {
              o.keys = [];
              s.blend.stale = true;
            },
            foreach_get: (a) => {
              if (a[0] !== 'co') throw unsupported(`keyframe_points.foreach_get("${String(a[0])}")`, 'Supported: co.');
              return o.keys.flatMap((k) => [k.frame, k.value]);
            },
            foreach_set: (a) => {
              if (a[0] !== 'co') throw unsupported(`keyframe_points.foreach_set("${String(a[0])}")`, 'Supported: co. Set interpolation on each key.');
              const values = floats(a[1], o.keys.length * 2, 'foreach_set(attr, seq)');
              o.keys.forEach((k, i) => Object.assign(k, { frame: at(values, i * 2), value: at(values, i * 2 + 1) }));
              o.loose = true;
              s.blend.stale = true;
            }
          })
      }
    } satisfies Struct<FCurve>,

    Keyframe: {
      props: {
        co: animated({
          get: (o, p) => s.math('Vector', [o.frame, o.value], [p.ref, p.name]),
          set: (o, v) => {
            const [frame = 0, value = 0] = floats(v, 2, ASSIGN);
            Object.assign(o, { frame, value });
            for (const x of s.blend.actions) for (const slot of x.slots) for (const c of slot.curves ?? []) c.loose ||= c.keys.includes(o);
          }
        }),
        interpolation: animated({
          get: (o) => o.interpolation,
          set: (o, v) => {
            const kind = enumOf(v, ['CONSTANT', 'LINEAR', 'BEZIER', 'SINE', 'QUAD', 'CUBIC', 'QUART', 'QUINT', 'EXPO', 'CIRC', 'BACK', 'BOUNCE', 'ELASTIC'], ASSIGN);
            const kept = INTERPOLATIONS.find((x) => x === kind);
            if (!kept) throw unsupported(`keyframe.interpolation = '${kind}'`, "Use 'BEZIER', 'LINEAR' or 'CONSTANT', and more keys for another way of moving.");
            o.interpolation = kept;
          }
        }),
        handle_left_type: onlyAs('keyframe.handle_left_type', 'AUTO_CLAMPED', 'Leave the handles automatic, and add keys to shape the curve.'),
        handle_right_type: onlyAs('keyframe.handle_right_type', 'AUTO_CLAMPED', 'Leave the handles automatic, and add keys to shape the curve.'),
        easing: onlyAs('keyframe.easing', 'AUTO', 'Leave it out.'),
        type: always('KEYFRAME')
      }
    } satisfies Struct<Key>,

    FModifierCycles: {
      props: {
        type: always('CYCLES'),
        mode_before: animated(choice('before', CYCLE_MODES)),
        mode_after: animated(choice('after', CYCLE_MODES)),
        cycles_before: animated(integer('timesBefore', 0, 32767)),
        cycles_after: animated(integer('timesAfter', 0, 32767))
      }
    } satisfies Struct<Cycles>,

    Preferences: { props: { edit: { get: (o) => s.ref(o, 'PreferencesEdit') } } } satisfies Struct<Session['preferences']>,
    PreferencesEdit: {
      props: {
        keyframe_new_interpolation_type: choice('interpolation', ['CONSTANT', 'LINEAR', 'BEZIER', 'SINE', 'QUAD', 'CUBIC', 'QUART', 'QUINT', 'EXPO', 'CIRC', 'BACK', 'BOUNCE', 'ELASTIC']),
        keyframe_new_handle_type: onlyAs('keyframe_new_handle_type', 'AUTO_CLAMPED', 'Leave the handles automatic.')
      }
    } satisfies Struct<Session['preferences']>,

    ColorManagedInputColorspaceSettings: {
      props: {
        name: {
          get: (o) => o.colorspace,
          set: (o, v) => {
            if (v !== 'sRGB' && v !== 'Non-Color') throw unsupported(`colorspace_settings.name = ${JSON.stringify(v)}`, "Use 'sRGB' for colors and 'Non-Color' for data.");
            o.colorspace = v;
            o.reload();
          }
        }
      }
    } satisfies Struct<Image>,

    PackedFile: { props: { size: { get: (o) => o.packed?.length ?? 0 } } } satisfies Struct<Image>,

    Material: {
      props: {
        ...idProps,
        use_nodes: fixed(true, bool),
        node_tree: { get: (o) => s.ref(o, 'NodeTree') },
        diffuse_color: color('diffuseColor', 4),
        metallic: float('metallic', 0, 1),
        roughness: float('roughness', 0, 1),
        use_backface_culling: flag('useBackfaceCulling'),
        // Kept by Blender for old scripts: another way to say surface_render_method
        blend_method: {
          get: (o) => (o.surfaceRenderMethod === 'BLENDED' ? 'BLEND' : 'HASHED'),
          set: (o, v) => (o.surfaceRenderMethod = enumOf(v, ['OPAQUE', 'CLIP', 'HASHED', 'BLEND'], ASSIGN) === 'BLEND' ? 'BLENDED' : 'DITHERED')
        },
        surface_render_method: choice('surfaceRenderMethod', ['DITHERED', 'BLENDED'])
      },
      methods: {
        ...customProps,
        copy: (o) => s.id(copyInto(o, s.blend.newMaterial(o.name)))
      }
    } satisfies Struct<Material>,

    NodeTree: {
      type: () => 'ShaderNodeTree',
      props: { name: { get: (o) => (o instanceof Material ? 'Shader Nodetree' : 'World Nodetree') }, type: always('SHADER') },
      lists: {
        nodes: (o) => {
          const ref = (n: ShaderNode) => s.ref(n, 'ShaderNode');
          return objects(o.nodes, ref, (n) => n.name, {
            new: (a) => {
              const type = str(a[0], 'type');
              const kind = NODE_TYPES[type];
              if (!kind) throw new BpyError('RuntimeError', `Error: Node type ${type} undefined`);
              const n = new ShaderNode(free(kind.name, (x) => o.nodes.some((y) => y.name === x)), type);
              o.nodes.push(n);
              return ref(n);
            },
            remove: (a) => {
              const n = a[0];
              if (!o.nodes.some((x) => x === n)) throw new BpyError('RuntimeError', 'Error: Unable to locate node in node tree');
              o.nodes = o.nodes.filter((x) => x !== n);
              o.links = o.links.filter((l) => l.from !== n && l.to !== n);
            },
            clear: () => {
              o.nodes = [];
              o.links = [];
            }
          });
        },
        links: (o) => {
          const ref = (l: NodeLink) => s.ref(l, 'NodeLink');
          return objects(o.links, ref, undefined, {
            new: (_a, raw) => {
              const [a, b] = [socketRef(raw[0]), socketRef(raw[1])];
              // Either order works, as in Blender: the output feeds the input
              const [from, to] = a.output ? [a, b] : [b, a];
              if (!from.output || to.output || !o.nodes.includes(from.node) || !o.nodes.includes(to.node)) throw new BpyError('RuntimeError', 'Error: Same input/output direction of sockets');
              const link: NodeLink = { from: from.node, fromSocket: from.node.kind.outputs[from.i]?.id ?? '', to: to.node, toSocket: to.node.kind.inputs[to.i]?.id ?? '' };
              // An input takes one link: a new one replaces it
              o.links = [...o.links.filter((l) => !(l.to === link.to && l.toSocket === link.toSocket)), link];
              return ref(link);
            },
            remove: (a) => {
              o.links = o.links.filter((x) => x !== a[0]);
            },
            clear: () => {
              o.links = [];
            }
          });
        }
      }
    } satisfies Struct<Material | World>,

    ShaderNode: {
      type: (o) => o.idname,
      props: {
        name: {
          get: (o) => o.name,
          set: (o, v, p) => (o.name = str(v, p.what))
        },
        label: {
          get: (o) => o.label,
          set: (o, v, p) => (o.label = str(v, p.what))
        },
        bl_idname: { get: (o) => o.idname },
        type: { get: (o) => o.kind.type },
        location: {
          get: (o, p) => s.math('Vector', o.location, [p.ref, p.name]),
          set: (o, v) => {
            const a = floats(v, 2, ASSIGN);
            o.location = [at(a, 0), at(a, 1)];
          }
        },
        color_ramp: {
          get: (o) => {
            if (!o.ramp) throw missing(o.idname, 'color_ramp');
            return s.ref(o, 'ColorRamp');
          }
        },
        ...nodeSettings(s)
      },
      lists: { inputs: (o) => sockets(o, o.kind.inputs, 0), outputs: (o) => sockets(o, o.kind.outputs, 1) }
    } satisfies Struct<ShaderNode>,

    NodeSocket: {
      type: (o, p) => socketType(socket(o, p)),
      props: {
        name: { get: (o, p) => socket(o, p)?.n ?? '' },
        identifier: { get: (o, p) => socket(o, p)?.id ?? '' },
        enabled: { get: (o, p) => !socket(o, p)?.off },
        is_output: { get: (_o, p) => p.j === 1 },
        is_linked: { get: (o, p) => isLinked(o, socket(o, p)?.id ?? '', p.j === 1) },
        type: { get: (o, p) => socket(o, p)?.t ?? '' },
        node: { get: (o) => s.ref(o, 'ShaderNode') },
        default_value: {
          get: (o, p) => {
            const k = socket(o, p);
            if (k?.d === undefined) throw missing(socketType(k), p.name);
            const v = p.j === 1 ? o.outputValue(k.id) : o.inputs.get(k.id);
            if (v === undefined) throw missing(socketType(k), p.name);
            return Array.isArray(v) ? s.math(v.length === 3 && k.t !== 'RGBA' ? 'Vector' : 'Floats', v, [p.ref, p.name]) : k.t === 'INT' ? v : decimal(v);
          },
          set: (o, v, p) => {
            const k = socket(o, p);
            if (!k) return;
            const old = p.j === 1 ? o.outputValue(k.id) : o.inputs.get(k.id);
            if (old === undefined) throw missing(socketType(k), p.name);
            (p.j === 1 ? o.outputs : o.inputs).set(k.id, Array.isArray(old) ? floats(v, old.length, ASSIGN) : typeof old === 'boolean' ? bool(v, p.what, p.float) : typeof old === 'string' ? str(v, p.what) : k.t === 'INT' ? int(v, p.what, p.float) : f32(num(v, p.what)));
          }
        }
      }
    } satisfies Struct<ShaderNode>,

    NodeLink: {
      props: {
        from_node: { get: (o) => s.ref(o.from, 'ShaderNode') },
        to_node: { get: (o) => s.ref(o.to, 'ShaderNode') },
        from_socket: { get: (o) => s.ref(o.from, 'NodeSocket', o.from.kind.outputs.findIndex((x) => x.id === o.fromSocket), 1) },
        to_socket: { get: (o) => s.ref(o.to, 'NodeSocket', o.to.kind.inputs.findIndex((x) => x.id === o.toSocket), 0) },
        is_valid: always(true)
      }
    } satisfies Struct<NodeLink>,

    ColorRamp: {
      props: {
        interpolation: {
          get: (o) => o.ramp?.interpolation,
          set: (o, v) => {
            if (o.ramp) o.ramp.interpolation = enumOf(v, ['EASE', 'CARDINAL', 'LINEAR', 'B_SPLINE', 'CONSTANT'], ASSIGN);
          }
        },
        color_mode: {
          get: (o) => o.ramp?.colorMode,
          set: (o, v) => {
            if (o.ramp) o.ramp.colorMode = enumOf(v, ['RGB', 'HSV', 'HSL'], ASSIGN);
          }
        }
      },
      lists: {
        elements: (o) => {
          const stops = o.ramp?.stops;
          if (!stops) return undefined;
          return places(stops.length, o, 'ColorRampElement', {
            ops: {
              new: (a) => {
                if (stops.length >= 32) throw new BpyError('RuntimeError', 'Error: Unable to add element to colorband (limit 32)');
                const position = f32(num(a[0], 'position'));
                const stop = { position, color: rampColor(stops, position) };
                stops.push(stop);
                sortStops(stops);
                return s.ref(o, 'ColorRampElement', stops.indexOf(stop));
              },
              remove: (_a, raw) => {
                const i = itemOf(raw[0], 'ColorRampElement');
                if (stops.length <= 1) throw new BpyError('RuntimeError', 'Error: Unable to remove last element from colorband');
                if (i < 0 || i >= stops.length) throw new BpyError('ValueError', 'Element not found in element collection or last element');
                stops.splice(i, 1);
              }
            }
          });
        }
      }
    } satisfies Struct<ShaderNode>,

    ColorRampElement: {
      props: {
        position: {
          get: (o, p) => o.ramp?.stops[p.i]?.position ?? 0,
          set: (o, v, p) => {
            const stops = o.ramp?.stops ?? [];
            const stop = stops[p.i];
            if (stop) stop.position = f32(Math.min(1, Math.max(0, num(v, p.what))));
            sortStops(stops);
          }
        },
        color: {
          get: (o, p) => s.math('Floats', o.ramp?.stops[p.i]?.color ?? [0, 0, 0, 1], [p.ref, p.name]),
          set: (o, v, p) => {
            const stop = o.ramp?.stops[p.i];
            if (stop) stop.color = floats(v, 4, ASSIGN);
          }
        },
        alpha: {
          get: (o, p) => o.ramp?.stops[p.i]?.color[3] ?? 1,
          set: (o, v, p) => {
            const stop = o.ramp?.stops[p.i];
            if (stop) stop.color[3] = f32(num(v, p.what));
          }
        }
      }
    } satisfies Struct<ShaderNode>,

    Curve: {
      type: (o) => (o instanceof TextCurve ? 'TextCurve' : 'Curve'),
      props: {
        ...idProps,
        dimensions: choice('dimensions', ['2D', '3D']),
        bevel_depth: float('bevelDepth'),
        bevel_resolution: integer('bevelResolution', 0, 32),
        resolution_u: integer('resolutionU', 1, 1024),
        render_resolution_u: fixed(0, int),
        use_fill_caps: flag('useFillCaps'),
        extrude: float('extrude', 0),
        fill_mode: {
          get: (o) => o.fillMode,
          set: (o, v) => {
            const m = enumOf(v, o.dimensions === '3D' ? ['FULL', 'BACK', 'FRONT', 'HALF'] : ['NONE', 'FRONT', 'BACK', 'BOTH'], ASSIGN);
            o.fillFront = m === 'FRONT' || m === 'BOTH' || m === 'HALF';
            o.fillBack = m === 'BACK' || m === 'BOTH' || m === 'HALF';
          }
        },
        twist_mode: onlyAs('twist_mode', 'MINIMUM', "Leave twist_mode at 'MINIMUM'."),
        bevel_mode: onlyAs('bevel_mode', 'ROUND', "Leave bevel_mode at 'ROUND'."),
        offset: float('offset'),
        twist_smooth: onlyAs('twist_smooth', 0, 'Leave twist_smooth at 0.'),
        use_radius: fixed(true, bool),
        bevel_object: onlyAs('bevel_object', null, 'Use bevel_depth for a round tube.'),
        taper_object: onlyAs('taper_object', null, "Use the points' radius to vary the thickness."),
        body: ofText({
          get: (o) => o.body,
          set: (o, v, p) => {
            const body = str(v, p.what);
            checkText(body);
            o.body = body;
          }
        }),
        size: ofText(float('size', 1e-4, 10000)),
        align_x: ofText(choice('alignX', ALIGN_X)),
        align_y: ofText(choice('alignY', ALIGN_Y)),
        space_character: ofText(float('spaceCharacter', 0, 10)),
        space_word: ofText(float('spaceWord', 0, 10)),
        space_line: ofText(float('spaceLine', 0, 10)),
        offset_x: ofText(float('offsetX')),
        offset_y: ofText(float('offsetY')),
        shear: ofText(float('shear', -1, 1)),
        follow_curve: ofText(onlyAs('follow_curve', null, 'Make an object for each letter and place them along the curve.')),
        overflow: ofText(onlyAs('overflow', 'NONE', 'Break the lines with \\n and choose the size.'))
      },
      lists: {
        materials: (o) => materials(o),
        splines: (o) =>
          places(o.splines.length, o, 'Spline', {
            ops: {
              new: (a) => {
                const type = enumOf(a[0], ['POLY', 'BEZIER', 'NURBS'], 'type');
                if (type === 'NURBS') throw unsupported("splines.new('NURBS')", "Use 'BEZIER' or 'POLY'.");
                o.splines.push({ type, bezierPoints: type === 'BEZIER' ? [newBezierPoint()] : [], points: type === 'POLY' ? [newSplinePoint()] : [], resolutionU: o.resolutionU, useCyclicU: false, useSmooth: true, materialIndex: 0 });
                return s.ref(o, 'Spline', o.splines.length - 1);
              },
              remove: (_a, raw) => {
                const i = itemOf(raw[0], 'Spline');
                if (i < 0 || i >= o.splines.length) throw new BpyError('ValueError', 'Curve.splines.remove: spline not found');
                o.splines.splice(i, 1);
              },
              clear: () => {
                o.splines = [];
              }
            }
          })
      }
    } satisfies Struct<Curve>,

    Spline: {
      props: {
        type: { get: (o, p) => o.splines[p.i]?.type ?? '' },
        resolution_u: ofItem(spline, integer('resolutionU', 1, 1024)),
        use_cyclic_u: ofItem(spline, flag('useCyclicU')),
        use_smooth: ofItem(spline, flag('useSmooth')),
        material_index: ofItem(spline, integer('materialIndex', 0)),
        use_endpoint_u: fixed(false, bool),
        order_u: fixed(4, int)
      },
      lists: { bezier_points: (o, p) => points(o, p.i, 'bezier_points'), points: (o, p) => points(o, p.i, 'points') }
    } satisfies Struct<Curve>,

    BezierSplinePoint: {
      props: {
        co: ofItem(bezierPoint, vector('co')),
        handle_left: handle('handleLeft'),
        handle_right: handle('handleRight'),
        handle_left_type: ofItem(bezierPoint, choice('handleLeftType', HANDLES)),
        handle_right_type: ofItem(bezierPoint, choice('handleRightType', HANDLES)),
        radius: ofItem(bezierPoint, float('radius')),
        tilt: ofItem(bezierPoint, float('tilt')),
        select_control_point: fixed(false, bool)
      }
    } satisfies Struct<Curve>,

    SplinePoint: {
      props: {
        co: {
          get: (o, p) => {
            const x = splinePoint(o, p);
            return x && s.math('Vector', x.co, [p.ref, p.name]);
          },
          set: (o, v, p) => {
            const x = splinePoint(o, p);
            if (!x) return;
            x.co = Array.isArray(v) && v.length === 3 ? [...vec3(v, ASSIGN), x.co[3]] : vec4(v, ASSIGN);
          }
        },
        radius: ofItem(splinePoint, float('radius')),
        tilt: ofItem(splinePoint, float('tilt')),
        weight: ofItem(splinePoint, float('weight'))
      }
    } satisfies Struct<Curve>,

    Camera: {
      props: {
        ...idProps,
        type: {
          get: (o) => o.type,
          set: (o, v) => {
            const type = enumOf(v, ['PERSP', 'ORTHO', 'PANO', 'CUSTOM'], ASSIGN);
            if (type === 'PANO' || type === 'CUSTOM') throw unsupported(`camera.type = '${type}'`, "glTF has no such camera: use 'PERSP' or 'ORTHO'.");
            o.type = type;
          }
        },
        lens: float('lens', 1),
        sensor_width: float('sensorWidth', 1),
        sensor_height: float('sensorHeight', 1),
        sensor_fit: choice('sensorFit', ['AUTO', 'HORIZONTAL', 'VERTICAL']),
        clip_start: float('clipStart', 1e-6),
        clip_end: float('clipEnd', 1e-6),
        ortho_scale: float('orthoScale', 0),
        shift_x: float('shiftX'),
        shift_y: float('shiftY'),
        lens_unit: choice('lensUnit', ['MILLIMETERS', 'FOV']),
        angle: {
          get: (o) => f32(o.angle),
          set: (o, v, p) => (o.lens = f32(o.sensorWidth / 2 / Math.tan(num(v, p.what) / 2)))
        }
      },
      methods: { ...customProps, copy: (o) => s.id(copyInto(o, s.blend.newCamera(o.name))) }
    } satisfies Struct<Camera>,

    Light: {
      type: lightClass,
      props: {
        ...idProps,
        type: choice('type', ['POINT', 'SUN', 'SPOT', 'AREA']),
        energy: float('energy'),
        color: color('color', 3),
        shadow_soft_size: ofLight(float('shadowSoftSize', 0)),
        spot_size: ofLight(float('spotSize', Math.PI / 180, Math.PI)),
        spot_blend: ofLight(float('spotBlend', 0, 1)),
        angle: ofLight(float('angle', 0, Math.PI)),
        shape: ofLight(choice('shape', ['SQUARE', 'RECTANGLE', 'DISK', 'ELLIPSE'])),
        size: ofLight(float('size', 0)),
        size_y: ofLight(float('sizeY', 0)),
        use_custom_distance: flag('useCustomDistance'),
        cutoff_distance: float('cutoffDistance', 0),
        exposure: float('exposure'),
        normalize: flag('normalize'),
        use_shadow: fixed(true, bool)
      },
      methods: { ...customProps, copy: (o) => s.id(copyInto(o, s.blend.newLight(o.name, o.type))) }
    } satisfies Struct<Light>,

    World: {
      props: { ...idProps, color: color('color', 3), use_nodes: fixed(true, bool), node_tree: { get: (o) => s.ref(o, 'NodeTree') } },
      methods: { ...customProps, copy: (o) => s.id(copyInto(o, s.blend.newWorld(o.name))) }
    } satisfies Struct<World>,

    Texture: {
      type: textureClass,
      props: {
        ...idProps,
        type: { get: (o) => o.type, set: (o, v) => (o.type = textureType(v, ASSIGN)) },
        noise_scale: float('noiseScale', 0.0001),
        intensity: float('intensity', 0, 2),
        contrast: float('contrast', 0, 5),
        use_clamp: onlyAs('Texture.use_clamp', false, 'Leave it off.'),
        use_color_ramp: onlyAs('Texture.use_color_ramp', false, 'Leave it off, and change strength and mid_level of the modifier.'),
        noise_depth: ofTexture(integer('noiseDepth', 0, 30)),
        noise_type: ofTexture(choice('noiseType', ['SOFT_NOISE', 'HARD_NOISE'])),
        noise_basis: ofTexture(onlyAs('CloudsTexture.noise_basis', 'BLENDER_ORIGINAL', 'Leave it as it is.')),
        cloud_type: ofTexture(onlyAs('CloudsTexture.cloud_type', 'GRAYSCALE', 'Leave it as it is.')),
        weight_1: ofTexture(weight(0)),
        weight_2: ofTexture(weight(1)),
        weight_3: ofTexture(weight(2)),
        weight_4: ofTexture(weight(3)),
        noise_intensity: ofTexture(float('noiseIntensity', 0.01, 10)),
        distance_metric: ofTexture(onlyAs('VoronoiTexture.distance_metric', 'DISTANCE', 'Leave it as it is.')),
        color_mode: ofTexture(onlyAs('VoronoiTexture.color_mode', 'INTENSITY', 'Leave it as it is.'))
      },
      methods: {
        ...customProps,
        evaluate: (o, a, kw) => {
          const v = f32(textureAt(o, vec3(a[0] ?? kw.value, 'Texture.evaluate()')));
          return s.math('Vector', [0, 0, 0, v]);
        },
        copy: (o) => s.id(copyInto(o, s.blend.newTexture(o.name)))
      }
    } satisfies Struct<Texture>,

    Collection: {
      props: { ...idProps, hide_viewport: flag('hideViewport'), hide_render: flag('hideRender'), all_objects: { get: (o) => [...allObjects(o)].map((x) => s.id(x)) } },
      methods: { ...customProps, copy: (o) => s.id(copyInto(o, s.blend.newCollection(o.name))) },
      lists: {
        objects: (o) => ids(o.objects, { link: (a) => s.blend.link(o, argument(a[0], Obj, 'Object', 'CollectionObjects.link()', 'object')), unlink: (a) => s.blend.unlink(o, argument(a[0], Obj, 'Object', 'CollectionObjects.unlink()', 'object')) }),
        children: (o) =>
          ids(o.children, {
            link: (a) => {
              const c = argument(a[0], Collection, 'Collection', 'CollectionChildren.link()', 'child');
              if (o.children.includes(c)) throw new BpyError('RuntimeError', `Collection '${c.name}' already in collection '${o.name}'`);
              o.children.push(c);
            },
            unlink: (a) => {
              o.children = o.children.filter((c) => c !== a[0]);
            }
          })
      }
    } satisfies Struct<Collection>,

    Scene: {
      props: {
        ...idProps,
        collection: { get: (o) => s.id(o.collection) },
        camera: {
          get: (o) => s.id(o.camera),
          set: (o, v, p) => (o.camera = pointer(v, Obj, 'Object', p.what))
        },
        world: {
          get: (o) => s.id(o.world),
          set: (o, v, p) => (o.world = pointer(v, World, 'World', p.what))
        },
        render: { get: (o) => s.ref(o, 'RenderSettings') },
        cursor: { get: (o) => s.ref(o, 'View3DCursor') },
        unit_settings: { get: (o) => s.ref(o, 'UnitSettings') },
        frame_current: animated({
          get: (o) => o.frameCurrent,
          set: (o, v, p) => {
            o.frameCurrent = int(v, p.what, p.float);
            o.subframe = 0;
          }
        }),
        frame_subframe: { get: (o) => o.subframe },
        frame_current_final: { get: (o) => o.frameCurrent + o.subframe },
        frame_float: { get: (o) => o.frameCurrent + o.subframe },
        frame_step: integer('frameStep', 0),
        frame_start: integer('frameStart'),
        frame_end: integer('frameEnd')
      },
      methods: {
        ...customProps,
        frame_set: (o, a, kw) => {
          const frame = a[0] ?? kw.frame;
          if (frame === undefined) throw new BpyError('TypeError', 'Scene.frame_set(): required parameter "frame" not specified');
          if (typeof frame !== 'number' || !Number.isInteger(frame)) throw new BpyError('TypeError', `Scene.frame_set(): error with argument 1, "frame" -  Function.frame expected an int type, not ${typeof frame === 'number' ? 'float' : pyType(frame)}`);
          o.frameCurrent = frame;
          o.subframe = num(a[1] ?? kw.subframe ?? 0, 'subframe');
          s.blend.stale = true;
          s.update();
        },
        copy: () => {
          throw unsupported('Scene.copy()', 'Work in the one scene, bpy.context.scene.');
        }
      },
      lists: { objects: () => ids(s.blend.sceneObjects()) }
    } satisfies Struct<Scene>,

    RenderSettings: {
      props: {
        resolution_x: integer('resolutionX', 4),
        resolution_y: integer('resolutionY', 4),
        resolution_percentage: integer('resolutionPercentage'),
        pixel_aspect_x: float('pixelAspectX', 1),
        pixel_aspect_y: float('pixelAspectY', 1),
        fps: integer('fps', 1, 32767),
        fps_base: float('fpsBase', 1e-5, 1e6),
        engine: choice('engine', ['BLENDER_EEVEE', 'BLENDER_WORKBENCH', 'CYCLES'])
      }
    } satisfies Struct<Scene>,

    // Kept for scripts that set them; Blender's glTF export does not read them
    UnitSettings: {
      props: {
        system: choice('unitSystem', ['NONE', 'METRIC', 'IMPERIAL']),
        system_rotation: choice('unitRotation', ['DEGREES', 'RADIANS']),
        scale_length: float('unitScale', 1e-5, 1e5),
        length_unit: choice('lengthUnit', ['ADAPTIVE', 'KILOMETERS', 'METERS', 'CENTIMETERS', 'MILLIMETERS', 'MICROMETERS', 'MILES', 'FEET', 'INCHES', 'THOU']),
        mass_unit: choice('massUnit', ['ADAPTIVE', 'TONNES', 'KILOGRAMS', 'GRAMS', 'MILLIGRAMS', 'POUNDS', 'OUNCES']),
        use_separate: flag('unitSeparate')
      }
    } satisfies Struct<Scene>,

    View3DCursor: {
      props: {
        location: {
          get: (_o, p) => s.math('Vector', s.blend.cursor, [p.ref, p.name]),
          set: (_o, v) => (s.blend.cursor = vec3(v, ASSIGN))
        }
      }
    } satisfies Struct<Scene>,

    ViewLayer: {
      props: { name: { get: (o) => o.name }, depsgraph: { get: () => s.ref(s.depsgraph, 'Depsgraph') } },
      methods: { update: () => s.update() },
      lists: { objects: () => ids(s.blend.sceneObjects()) }
    } satisfies Struct<ViewLayer>,

    Depsgraph: { props: { scene: { get: () => s.id(s.blend.scene) }, view_layer: { get: () => s.ref(s.blend.viewLayer, 'ViewLayer') } }, methods: { update: () => s.update() } },

    BMesh: {
      props: { is_wrapped: always(false), select_mode: always(['VERT']) },
      methods: {
        free: (o) => {
          o.clear();
          o.freed = true;
        },
        to_mesh: (o, a, kw) => {
          const me = a[0] ?? kw.mesh;
          if (!(me instanceof Mesh)) throw new BpyError('TypeError', 'to_mesh(mesh): expected a Mesh');
          const { activeColor, renderColor } = me.data;
          me.data = Object.assign(o.toMesh(), { activeColor, renderColor });
        },
        from_mesh: (o, a, kw) => {
          const me = a[0] ?? kw.mesh;
          if (!(me instanceof Mesh)) throw new BpyError('TypeError', 'from_mesh(mesh): expected a Mesh');
          o.fromMesh(me.data);
        },
        from_object: (o, a) => {
          const obj = a[0];
          depsgraph(a[1]);
          if (!(obj instanceof Obj) || !(obj.data instanceof Mesh)) throw new BpyError('TypeError', 'from_object(object, depsgraph): expected a mesh Object');
          o.fromMesh(originals.has(obj) ? obj.data.data : evaluatedMesh(obj, obj.data));
        },
        normal_update: (o) => o.normalUpdate(),
        clear: (o) => o.clear(),
        copy: (o) => {
          const c = new BMesh();
          c.fromMesh(o.toMesh());
          return s.ref(c, 'BMesh');
        },
        calc_volume: (o, a, kw) => decimal(bmVolume(o, bool(a[0] ?? kw.signed ?? false, 'signed'))),
        // The sequences bm.verts, bm.edges and bm.faces, named by the first argument
        seq_new: (o, a) => {
          const seq = str(a[0], 'seq');
          o.lookup.delete(seq);
          if (seq === 'verts') return s.elem(o.newVert(a[1] === undefined || a[1] === null ? [0, 0, 0] : vec3(a[1], 'verts.new(co)')));
          const vs = Array.isArray(a[1]) ? a[1] : [];
          if (!vs.every((v): v is BMVert => v instanceof BMVert)) throw new BpyError('TypeError', `${seq}.new(verts): expected a sequence of BMVert`);
          if (seq === 'faces') return s.elem(o.newFace(vs));
          const [p, q] = vs;
          if (vs.length !== 2 || !p || !q) throw new BpyError('ValueError', 'edges.new(): sequence must have 2 vertices');
          return s.elem(o.newEdge(p, q));
        },
        seq_len: (o, a) => bmSeq(o, a).size,
        seq_item: (o, a) => {
          const { all } = bmSeq(o, a);
          if (!o.lookup.has(str(a[0], 'seq'))) throw new BpyError('IndexError', `BMElemSeq[index]: outdated internal index table, run ensure_lookup_table() first`);
          const i = int(a[1], 'index');
          const e = all[i < 0 ? all.length + i : i];
          if (!e) throw new BpyError('IndexError', `BMElemSeq[index]: index ${i} out of range`);
          return s.elem(e);
        },
        seq_all: (o, a) => elems(bmSeq(o, a).all),
        seq_lookup: (o, a) => void o.lookup.add(str(a[0], 'seq')),
        seq_index_update: (o, a) => bmSeq(o, a).all.forEach((e, i) => (e.index = i)),
        seq_remove: (o, a) => {
          const e = a[1];
          if (e instanceof BMFace) o.killFace(e);
          else if (e instanceof BMEdge) o.killEdge(e);
          else if (e instanceof BMVert) o.killVert(e);
          o.lookup.clear();
        },
        seq_get: (o, a) => {
          const vs = Array.isArray(a[1]) ? a[1].filter((x): x is BMVert => x instanceof BMVert) : [];
          const [p, q] = vs;
          const hit = a[0] === 'faces' ? o.faceWithVerts(vs) : vs.length === 2 && p && q ? o.edgeBetween(p, q) : undefined;
          return hit ? s.elem(hit) : a[2];
        },
        uv_layers: (o) => o.uvLayers,
        uv_layer_new: (o, a) => {
          const name = free(typeof a[0] === 'string' ? a[0] : 'UVMap', (n) => o.uvLayers.includes(n), 'UVMap');
          for (const f of o.faces.all) bmUv(f, name);
          return o.uvLayers.push(name) - 1;
        }
      }
    } satisfies Struct<BMesh>,

    BMVert: {
      props: { ...elemProps, co: vector('co'), normal: { get: (o) => s.math('Vector', bmVertNormal(o)) } },
      methods: { link_faces: (o) => elems(o.bm.facesOfVert(o)), link_edges: (o) => elems(o.bm.edgesOfVert(o)), copy_from: nothing }
    } satisfies Struct<BMVert>,

    BMEdge: {
      props: {
        ...elemProps,
        verts: { get: (o) => elems([o.v1, o.v2]) },
        smooth: flag('smooth'),
        seam: flag('seam'),
        is_boundary: { get: (o) => o.bm.facesOfEdge(o).length === 1 },
        is_manifold: { get: (o) => o.bm.facesOfEdge(o).length === 2 },
        is_wire: { get: (o) => o.bm.facesOfEdge(o).length === 0 }
      },
      methods: {
        link_faces: (o) => elems(o.bm.facesOfEdge(o)),
        other_vert: (o, a) => (a[0] === o.v1 ? s.elem(o.v2) : a[0] === o.v2 ? s.elem(o.v1) : null),
        calc_length: (o) => decimal(length(sub(o.v1.co, o.v2.co)))
      }
    } satisfies Struct<BMEdge>,

    BMFace: {
      props: {
        ...elemProps,
        verts: { get: (o) => elems(o.verts) },
        normal: {
          get: (o, p) => s.math('Vector', o.normal.map(f32), [p.ref, p.name]),
          set: (o, v) => (o.normal = vec3(v, ASSIGN))
        },
        smooth: flag('smooth'),
        material_index: integer('materialIndex')
      },
      methods: {
        edges: (o) => elems(o.bm.faceEdges(o)),
        calc_center_median: (o) => s.math('Vector', faceCenter(o).map(f32)),
        calc_center_bounds: (o) =>
          s.math(
            'Vector',
            [0, 1, 2].map((k) => {
              const xs = o.verts.map((v) => at(v.co, k));
              return f32((Math.min(...xs) + Math.max(...xs)) / 2);
            })
          ),
        calc_area: (o) => decimal(faceArea(o)),
        normal_update: (o) => {
          o.normal = o.bm.calcNormal(o);
        },
        normal_flip: (o) => o.bm.reverseFace(o),
        copy_from: nothing
      }
    } satisfies Struct<BMFace>,

    BMLoop: {
      props: {
        vert: {
          get: (o, p) => {
            const v = o.verts[p.i] ?? o.verts[0];
            return v && s.elem(v);
          }
        },
        face: { get: (o) => s.elem(o) },
        index
      }
    } satisfies Struct<BMFace>,

    BMLoopUV: { props: { uv: uv((o, j) => bmUv(o, o.bm.uvLayers[j] ?? 'UVMap')) } } satisfies Struct<BMFace>
  };
  return { ...tables, ...Object.fromEntries([...MODIFIERS.keys()].map((type) => [modifierClass(type), { props: modifierProps(s, type) }])) };
}

// Blender's data, read and changed ------------------------------------------------------------------------------------

/** One of a matrix's columns */
const column = (m: Mat4, k: number): Vec3 => [at(m, k), at(m, 4 + k), at(m, 8 + k)];
/** A bone at rest from its parent's axes */
function fromParent(o: Armature, b: Bone): Mat4 {
  const parent = parentOf(o.bones, b);
  return mul(invert(parent ? restMatrix(parent) : identity()), restMatrix(b));
}
/** An end of a bone from the tail of its parent, along the parent's axes */
function fromEnd(o: Armature, b: Bone, end: 'head' | 'tail'): Vec3 {
  const parent = parentOf(o.bones, b);
  return parent ? sub(transformPoint(invert(restMatrix(parent)), b[end]), [0, boneLength(parent), 0]) : b[end];
}
/** How much a vertex belongs to a group, as Blender keeps it */
const weightOf = (x: number): number => f32(Math.min(1, Math.max(0, x)));
/** The vertices a vertex group's function is given */
function indices(v: unknown, fn: string): number[] {
  if (v === undefined) throw new BpyError('TypeError', `${fn}: required parameter "index" not specified`);
  if (!Array.isArray(v)) throw new BpyError('TypeError', `${fn}: error with argument 1, "index" -  expected a sequence of vertex indices, not ${pyType(v)}`);
  return v.map((x) => {
    if (typeof x === 'number' && Number.isInteger(x)) return x;
    throw new BpyError('TypeError', `${fn}: error with argument 1, "index" -  expected sequence items of type int, not ${pyType(x)}`);
  });
}

/** The property of an item an object holds, such as a spline of a curve */
function ofItem<T, X>(of: (o: T, p: Place) => X | undefined, prop: Prop<X>): Prop<T> {
  return {
    get: (o, p) => {
      const x = of(o, p);
      return x && prop.get(x, p);
    },
    set: (o, v, p) => {
      const x = of(o, p);
      if (x) prop.set?.(x, v, p);
    }
  };
}
const spline = (o: Curve, p: Place): Spline | undefined => o.splines[p.i];
const bezierPoint = (o: Curve, p: Place): BezierPoint | undefined => o.splines[p.i]?.bezierPoints[p.j];
const splinePoint = (o: Curve, p: Place): SplinePoint | undefined => o.splines[p.i]?.points[p.j];
const HANDLES: HandleType[] = ['FREE', 'AUTO', 'VECTOR', 'ALIGNED'];

/** The class of a socket, but for the variants a unit or a range gives a number's */
const SOCKETS: Record<string, string | undefined> = { RGBA: 'Color', VALUE: 'Float', INT: 'Int', BOOLEAN: 'Bool', VECTOR: 'Vector', STRING: 'String', SHADER: 'Shader' };
const socketType = (k: SocketType | undefined): string => `NodeSocket${SOCKETS[k?.t ?? ''] ?? ''}`;

const edgeVerts = (o: Mesh, p: Place): number[] => [at(o.data.edges, p.i * 2), at(o.data.edges, p.i * 2 + 1)];

/** select of a mesh's vertex, edge or face */
function selected(kind: 'vert' | 'edge' | 'face'): Prop<Mesh> {
  return {
    get: (o, p) => o.data.select?.[kind][p.i] ?? true,
    set: (o, v, p) => {
      const d = o.data;
      const all = (n: number) => Array.from({ length: n }, () => true);
      d.select ??= { vert: all(d.vertCount), edge: all(d.edges.length / 2), face: all(d.faceCount) };
      d.select[kind][p.i] = bool(v, p.what, p.float);
    }
  };
}

interface Column {
  get(me: MeshData): number[] | boolean[];
  set?(me: MeshData, v: number[]): void;
}
/** What foreach_get and foreach_set reach of a mesh */
const COLUMNS = {
  vertices: {
    co: {
      get: (me) => me.co,
      set: (me, v) => (me.co = v.map(f32))
    }
  },
  edges: {
    vertices: {
      get: (me) => me.edges,
      set: (me, v) => {
        me.edges = v.map(Math.trunc);
        while (me.sharpEdge.length < me.edges.length / 2) me.sharpEdge.push(false);
      }
    }
  },
  polygons: {
    use_smooth: {
      get: (me) => me.sharpFace.map((x) => !x),
      set: (me, v) => (me.sharpFace = v.map((x) => !x))
    },
    material_index: {
      get: (me) => me.materialIndex,
      set: (me, v) => (me.materialIndex = v.map(Math.trunc))
    },
    loop_start: { get: (me) => me.loopStart },
    loop_total: { get: (me) => me.loopTotal },
    vertices: { get: (me) => me.loopVert }
  },
  loops: { vertex_index: { get: (me) => me.loopVert } }
} satisfies Record<string, Record<string, Column>>;

/** Mesh.from_pydata, as Blender's Python does it: vertices, edges, faces, then the edges the faces need */
function fromPydata(me: MeshData, verts: unknown, edges: unknown, faces: unknown, shadeFlat: boolean): void {
  const list = (v: unknown, what: string): unknown[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new BpyError('TypeError', `from_pydata(): ${what} must be a sequence`);
    return v;
  };
  const [vs, es, fs] = [list(verts, 'vertices'), list(edges, 'edges'), list(faces, 'faces')];
  for (const v of vs) me.co.push(...vec3(v, ASSIGN));
  for (const e of es) {
    if (!Array.isArray(e) || e.length !== 2) throw new BpyError('ValueError', 'from_pydata(): each edge must be two indices');
    me.edges.push(int(e[0], 'edges'), int(e[1], 'edges'));
    me.sharpEdge.push(false);
  }
  me.addFaces(
    fs.map((f) => {
      if (!Array.isArray(f)) throw new BpyError('TypeError', 'from_pydata(): each face must be a sequence of indices');
      return f.map((x) => int(x, 'faces'));
    })
  );
  if (shadeFlat) me.sharpFace = me.sharpFace.map(() => true);
  me.fitAttributes();
  if (fs.length) me.calcEdges();
}

function validate(me: MeshData): boolean {
  const bad = (v: number) => v < 0 || v >= me.vertCount;
  if (me.loopVert.some(bad) || me.edges.some(bad)) throw unsupported('Mesh.validate() on a mesh with indices out of range', 'Fix the indices given to from_pydata.');
  return false;
}

/** Gives a mesh another's geometry and materials: what a mesh made from an object has of it */
function fillMesh(from: Mesh | Curve, to: Mesh): Mesh {
  to.data = from instanceof Mesh ? from.data.copy() : curveToMesh(from);
  to.materials = [...from.materials];
  return to;
}

/** What an object's mesh is made from */
function meshed(o: Obj): Mesh | Curve {
  if (o.data instanceof Mesh || o.data instanceof Curve) return o.data;
  throw new BpyError('RuntimeError', 'Error: Object does not have geometry data');
}

/** Gives a slot a material, in the object or its data as the slot links */
function setSlot(o: Obj, data: Mesh, i: number, m: Material | null): void {
  (o.slotLink[i] === 'OBJECT' ? o.slotMaterial : data.materials)[i] = m;
}

/** The mesh an object shows, when it shows one: with its modifiers, or of its curve */
const shownMesh = (o: Obj): MeshData | undefined => (o.data instanceof Mesh ? evaluatedMesh(o, o.data) : o.data instanceof Curve ? curveToMesh(o.data) : undefined);

/** The object's bounding box size in its own axes, before scale */
function boundsSize(o: Obj): number[] {
  const { data, pose } = o;
  const co = shownMesh(o)?.co ?? (data instanceof Armature ? data.bones.flatMap((b) => [0, boneLength(b)].flatMap((y) => transformPoint(posedMatrix(data, pose, b), [0, y, 0]))) : []);
  if (!co.length) return [0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  co.forEach((x, i) => {
    min[i % 3] = Math.min(at(min, i % 3), x);
    max[i % 3] = Math.max(at(max, i % 3), x);
  });
  return max.map((x, i) => x - at(min, i));
}

function allObjects(c: Collection): Set<Obj> {
  return new Set([...c.objects, ...c.children.flatMap((k) => [...allObjects(k)])]);
}

function polygonArea(vs: Vec3[]): number {
  let n: Vec3 = [0, 0, 0];
  vs.forEach((p, i) => (n = add(n, cross(p, vs[(i + 1) % vs.length] ?? p))));
  return length(n) / 2;
}

function bmUv(f: BMFace, layer: string): number[] {
  let uv = f.uv.get(layer);
  if (!uv) {
    uv = Array.from({ length: f.verts.length * 2 }, () => 0);
    f.uv.set(layer, uv);
  }
  return uv;
}

/** The sum of the normals of the faces around a vertex, as they were last computed */
function bmVertNormal(v: BMVert): number[] {
  return normalize(v.bm.facesOfVert(v).reduce<Vec3>((n, f) => add(n, f.normal), [0, 0, 0])).map(f32);
}

function bmVolume(bm: BMesh, signed: boolean): number {
  let v = 0;
  for (const f of bm.faces.all) {
    const [a, ...rest] = f.verts.map((x) => x.co);
    if (!a) continue;
    for (let i = 0; i + 1 < rest.length; i++) {
      const b = rest[i] ?? a;
      const c = rest[i + 1] ?? a;
      v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return signed ? v : Math.abs(v);
}

/** The settings of every node type (shader-nodes.json): each node answers those of its own type */
function nodeSettings(s: Session): Props<ShaderNode> {
  const names = new Set(Object.values(NODE_TYPES).flatMap((k) => Object.keys(k?.props ?? {})));
  return Object.fromEntries(
    [...names].map((k): [string, Prop<ShaderNode>] => [
      k,
      {
        get: (o) => {
          if (!o.props.has(k)) throw missing(o.idname, k);
          const v = o.props.get(k);
          return v instanceof ID ? s.id(v) : typeof v === 'number' ? (o.kind.props[k]?.t === 'int' ? v : decimal(v)) : typeof v === 'string' || typeof v === 'boolean' ? v : null;
        },
        set: (o, v, { what }) => {
          const p = o.kind.props[k];
          if (!p) throw missing(o.idname, k);
          o.props.set(k, p.t === 'enum' ? enumOf(v, p.items ?? [], ASSIGN) : p.t === 'string' ? str(v, what) : p.t === 'image' ? pointer(v, Image, 'Image', what) : p.t === 'bool' ? bool(v, what) : p.t === 'int' ? int(v, what) : f32(num(v, what)));
        }
      }
    ])
  );
}

/** Blender keeps a color ramp's stops in order of position */
const sortStops = (stops: RampStop[]) => stops.sort((a, b) => a.position - b.position);

/** The color a ramp gives at a position, as a new stop there takes it */
function rampColor(stops: RampStop[], p: number): number[] {
  const after = stops.findIndex((x) => x.position >= p);
  const b = stops[after];
  const a = stops[after - 1];
  if (!b) return [...(stops.at(-1)?.color ?? [0, 0, 0, 1])];
  if (!a || b.position === a.position) return [...b.color];
  const t = (p - a.position) / (b.position - a.position);
  return a.color.map((c, k) => f32(c + ((b.color[k] ?? 0) - c) * t));
}

// Modifiers -----------------------------------------------------------------------------------------------------------

/** Blender's class of a modifier type */
const modifierClass = (type: string): string => `${{ SUBSURF: 'Subsurf', SIMPLE_DEFORM: 'SimpleDeform', EDGE_SPLIT: 'EdgeSplit' }[type] ?? type.charAt(0) + type.slice(1).toLowerCase()}Modifier`;

/** A modifier's properties: its name and switches, and the settings of its type (modifier-rna.json) */
function modifierProps(s: Session, type: string): Props<Modifier> {
  const t = modifierClass(type);
  const kept = (value: boolean): Prop<unknown> => ({ get: () => value, set: () => undefined });
  const props: Props<Modifier> = {
    name: {
      get: (o) => o.name,
      set: (o, v, p) => (o.name = str(v, p.what))
    },
    type: { get: (o) => o.type },
    show_viewport: flag('showViewport'),
    show_render: flag('showRender'),
    show_in_editmode: kept(true),
    show_on_cage: kept(false),
    show_expanded: kept(true),
    use_pin_to_last: onlyAs(`${t}.use_pin_to_last`, type === SMOOTH_BY_ANGLE, 'Leave it as it is; order the modifiers with obj.modifiers.move(from, to).')
  };
  const unchangeable = MODIFIERS.get(type)?.fixed ?? {};
  for (const [k, p] of Object.entries(MODIFIER_RNA[type] ?? {})) {
    props[k] = {
      get: (o, { ref }) => {
        const v = o.settings.get(k);
        if (v instanceof ID) return s.id(v);
        if (!Array.isArray(v) || p.flag) return p.t === 'float' ? decimal(v) : v;
        return s.math(p.t !== 'float' ? 'Array' : v.length === 3 ? 'Vector' : 'Floats', p.t === 'bool' ? v.map((x) => x === true) : v.map(Number), [ref, k]);
      },
      set: (o, raw, { what, float: isFloat }) => {
        const v = modifierValue(p, raw, what, isFloat);
        if (v instanceof Obj && v.modifiers.includes(o)) throw new BpyError('TypeError', `${what} ID type does not support assignment to itself`);
        const hint = unchangeable[k];
        if (hint !== undefined && (v instanceof ID || JSON.stringify(v) !== JSON.stringify(p.d))) throw unsupported(`${t}.${k} other than ${JSON.stringify(p.d)}`, hint);
        o.settings.set(k, v);
        // Simple Deform keeps one value for its angle (twist, bend) and its factor (taper, stretch)
        if (type === 'SIMPLE_DEFORM' && (k === 'angle' || k === 'factor')) o.settings.set(k === 'angle' ? 'factor' : 'angle', v);
      }
    };
  }
  return props;
}

/** A value for a modifier setting, checked and stored as Blender stores it */
function modifierValue(p: PropRna, v: unknown, what: string, isFloat = false): unknown {
  const clamp = (x: number) => Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, x));
  if (Array.isArray(p.d) && !p.flag) {
    const n = p.d.length;
    if (p.t === 'bool') {
      return sequence(v, n, ASSIGN).map((x) => bool(x, what));
    }
    return floats(v, n, ASSIGN).map((x) => (p.t === 'int' ? Math.trunc(clamp(x)) : f32(clamp(x))));
  }
  switch (p.t) {
    case 'bool':
      return bool(v, what, isFloat);
    case 'int':
      return clamp(int(v, what, isFloat));
    case 'float':
      return f32(clamp(num(v, what)));
    case 'str':
      return str(v, what);
    case 'enum': {
      const items = p.items ?? [];
      return p.flag ? [...new Set((Array.isArray(v) ? v : []).map((x) => enumOf(x, items, ASSIGN)))].sort() : enumOf(v, items, ASSIGN);
    }
    case 'ptr':
      if (v === null || (p.fixed === 'Object' && v instanceof Obj) || (p.fixed === 'Collection' && v instanceof Collection) || (p.fixed === 'Texture' && v instanceof Texture)) return v;
      throw new BpyError('TypeError', `${what} expected a ${p.fixed ?? 'ID'} type, not ${pyType(v)}`);
  }
}
