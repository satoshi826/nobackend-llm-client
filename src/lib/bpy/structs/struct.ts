// What a type is to Python: its properties, its methods and its collections, and what the types' tables are written
// with. The tables are in the files beside this one, by subject
import type { Session } from '../api';
import type { Row } from '../columns';
import { at, f32, type Mat4, type Vec3 } from '../math';
import { turnMode, type Placed } from '../placed';
import { blenderHas, missing } from '../rna';
import { Action, BpyError, Collection, copyInto, dataType, ID, ID_LETTERS, kindOfLetters, Obj, unsupported, type Animated, type Blend, type Movable } from '../scene';
import { ASSIGN, bool, enumOf, floats, int, isRecord, mathValue, matrix, num, pyType, refOf, str, vec3, vec4, type MathValue, type Ref } from '../values';

/** What Python asks about: a property, method or collection of what a reference names */
export class Place {
  readonly s: Session;
  /** The reference as it came, and which item of its object it names (0 when it names the object itself) */
  readonly ref: Ref;
  readonly i: number;
  readonly j: number;
  /** The name asked for, and how an error of setting it names it (Object.location) */
  readonly name: string;
  readonly what: string;
  /** What it is set to came as a Python float, which a whole number or a boolean does not take */
  float = false;
  /** What it is set to, or a function's first argument, as it came: a reference that is an item of an object keeps which */
  raw: unknown;
  constructor(s: Session, ref: Ref, name: string, type: string) {
    this.s = s;
    this.ref = ref;
    this.i = ref.i ?? 0;
    this.j = ref.j ?? 0;
    this.name = name;
    this.what = `${ASSIGN} ${type}.${name}`;
  }
  /** A value bound to the property: changing it in Python writes it back */
  bound(kind: MathValue['$m'], v: MathValue['v'], order?: string): MathValue {
    return mathValue(kind, v, [this.ref, this.name], order);
  }
}

export interface Prop<T> {
  get(o: T, p: Place): unknown;
  set?(o: T, v: unknown, p: Place): void;
  /** Setting it moves a vertex of a mesh and changes nothing else */
  moves?: boolean;
}
export type Props<T> = Record<string, Prop<T>>;
/** The functions of a type T are given what its references name, so a table of all types can hold them */
export type Method<T> = { run(o: T, a: unknown[], kw: Record<string, unknown>, p: Place): unknown }['run'];
type MakeList<T> = { run(o: T, p: Place): List | undefined }['run'];

/** A collection as it is now */
export interface List {
  size: number;
  item(i: number): unknown;
  /** The names its items are found by, when it is a collection to look names up in */
  key?: (i: number) => string;
  /** Another name an item is found by, after every key */
  alias?: (i: number) => string | undefined;
  /** Whether an item is there to look up: not a socket that is off */
  on?: (i: number) => boolean;
  /** The arguments with references resolved, and as they came */
  ops?: Record<string, (a: unknown[], raw: unknown[]) => unknown>;
}

export interface Struct<T> {
  /** The type's name in Blender, when it depends on the object */
  type?: { run(o: T, ref: Pick<Ref, 'i' | 'j'>): string }['run'];
  props?: Props<T>;
  /** A property whose name the object says: an input of a modifier's group, by its identifier */
  other?: { run(o: T, name: string): Prop<T> | undefined }['run'];
  methods?: Record<string, Method<T>>;
  lists?: Record<string, MakeList<T>>;
}

// Properties that are not the object's -----------------------------------------------------------------------------

/** A property nothing here reads: a value of its type is taken and dropped */
export const fixed = (value: unknown, check: (v: unknown, what: string, float?: boolean) => unknown): Prop<unknown> => ({ get: () => value, set: (_o, v, p) => void check(v, p.what, p.float) });
/** A property that only ever reads the same */
export const always = (value: unknown): Prop<unknown> => ({ get: () => value });
/** Any value but the one this supports fails */
export const onlyAs = (name: string, value: string | number | boolean | null, hint: string): Prop<unknown> => ({
  get: () => value,
  set: (_o, v) => {
    if (v !== value) throw unsupported(`${name} = ${JSON.stringify(v instanceof ID ? v.name : v)}`, hint);
  }
});
export const index: Prop<unknown> = { get: (_o, p) => p.i };
export const nothing = (): undefined => undefined;

// Properties that are a field of the object ------------------------------------------------------------------------

export const float = <K extends string>(key: K, min = -Infinity, max = Infinity): Prop<Record<K, number>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = f32(Math.min(max, Math.max(min, num(v, p.what)))))
});
export const integer = <K extends string>(key: K, min = -Infinity, max = Infinity): Prop<Record<K, number>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = Math.min(max, Math.max(min, int(v, p.what, p.float))))
});
export const flag = <K extends string>(key: K): Prop<Record<K, boolean>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = bool(v, p.what, p.float))
});
export const choice = <K extends string, E extends string>(key: K, items: readonly E[]): Prop<Record<K, E>> => ({
  get: (o) => o[key],
  set: (o, v) => (o[key] = enumOf(v, items, ASSIGN))
});
export const text = <K extends string>(key: K): Prop<Record<K, string>> => ({
  get: (o) => o[key],
  set: (o, v, p) => (o[key] = str(v, p.what))
});
export const color = <K extends string>(key: K, n: number): Prop<Record<K, number[]>> => ({
  get: (o, p) => p.bound(n === 3 ? 'Color' : 'Floats', o[key]),
  set: (o, v) => (o[key] = floats(v, n, ASSIGN))
});
export const vector = <K extends string>(key: K): Prop<Record<K, Vec3>> => ({
  get: (o, p) => p.bound('Vector', o[key]),
  set: (o, v) => (o[key] = vec3(v, ASSIGN))
});

// Properties worked out from the object ----------------------------------------------------------------------------

/** A vector nothing sets */
export const shown = <T>(get: (o: T, p: Place) => Vec3): Prop<T> => ({ get: (o, p) => p.bound('Vector', get(o, p).map(f32)) });
/** A matrix; without a way to set it, one that only reads */
export const matrixProp = <T>(get: (o: T, p: Place) => Mat4, set?: (o: T, m: Mat4, p: Place) => void, n = 4): Prop<T> => {
  const rows = (o: T, p: Place): number[][] => {
    const m = get(o, p);
    return Array.from({ length: n }, (_, k) => m.slice(k * 4, k * 4 + n).map(f32));
  };
  return { get: (o, p) => p.bound('Matrix', rows(o, p)), ...(set && { set: (o, v, p) => set(o, matrix(v, p.what), p) }) };
};
/** The two UVs from a place in a flat list */
export const uv = <T>(of: (o: T, j: number) => number[] | Row | undefined): Prop<T> => ({
  get: (o, p) => {
    const l = of(o, p.j);
    return l && p.bound('Vector', [at(l, p.i * 2), at(l, p.i * 2 + 1)]);
  },
  set: (o, v, p) => {
    const l = of(o, p.j);
    floats(v, 2, ASSIGN).forEach((x, k) => {
      if (l) l[p.i * 2 + k] = x;
    });
  }
});
/** Where an object is, or a bone it poses */
export const placed: Props<Placed> = {
  location: vector('location'),
  scale: vector('scale'),
  rotation_euler: {
    get: (o, p) => p.bound('Euler', o.rotationEuler, o.rotationMode.length === 3 ? o.rotationMode : 'XYZ'),
    set: (o, v) => (o.rotationEuler = vec3(v, ASSIGN))
  },
  rotation_quaternion: {
    get: (o, p) => p.bound('Quaternion', o.rotationQuaternion),
    set: (o, v) => (o.rotationQuaternion = vec4(v, ASSIGN))
  },
  rotation_axis_angle: {
    get: (o, p) => p.bound('Floats', o.rotationAxisAngle),
    set: (o, v) => (o.rotationAxisAngle = vec4(v, ASSIGN))
  },
  rotation_mode: {
    get: (o) => o.rotationMode,
    set: (o, v) => turnMode(o, enumOf(v, ['QUATERNION', 'XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX', 'AXIS_ANGLE'], ASSIGN))
  }
};

// Properties of a part, or of some objects only --------------------------------------------------------------------

/** The property of something an object holds, such as a spline of a curve: of nothing where there is none */
export const ofItem = <T, X>(of: (o: T, p: Place) => X | undefined, prop: Prop<X>): Prop<T> => ({
  get: (o, p) => {
    const x = of(o, p);
    return x && prop.get(x, p);
  },
  set: (o, v, p) => {
    const x = of(o, p);
    if (x) prop.set?.(x, v, p);
  }
});
/** Makes properties that only some of a type's kinds have */
export const ofKind = <T>(classOf: (o: T) => string) => (prop: Prop<T>): Prop<T> =>
  ofItem((o, p) => {
    if (!blenderHas(classOf(o), p.name)) throw missing(classOf(o), p.name);
    return o;
  }, prop);

// Collections ------------------------------------------------------------------------------------------------------

export const ids = (p: Place, list: (ID | null)[], ops?: List['ops']): List => ({
  size: list.length,
  item: (i) => p.s.id(list[i] ?? null),
  key: (i) => list[i]?.name ?? '',
  ops
});
export const objects = <X>(list: X[], ref: (x: X) => unknown, key: ((x: X) => string) | undefined, ops: List['ops']): List => {
  const of = <T>(i: number, f: (x: X) => T): T | undefined => list.slice(i, i + 1).map(f)[0];
  return { size: list.length, item: (i) => of(i, ref), key: key && ((i) => of(i, key) ?? ''), ops };
};
/** Items that are places of an object: vertices, points, slots */
export const places = (p: Place, size: number, o: object, t: string, more: Partial<List> = {}): List => ({ size, item: (i) => p.s.ref(o, t, i), ...more });
/** Which item a reference as it came names, when it is of this type */
export const itemOf = (v: unknown, t: string): number => {
  const r = refOf(v);
  return r?.t === t ? (r.i ?? -1) : -1;
};

// Datablocks -------------------------------------------------------------------------------------------------------

/** The datablock something is part of, where a reference to it names that */
export const idData: Prop<ID> = { get: (o, p) => p.s.id(o) };
const idProps: Props<ID> = {
  name: { get: (o) => o.name, set: (o, v, p) => p.s.blend.rename(o, str(v, p.what)) },
  users: { get: (o, p) => p.s.blend.users(o) },
  use_fake_user: flag('useFakeUser'),
  name_full: { get: (o) => o.name },
  id_data: idData
};
const customProps: Record<string, Method<ID>> = {
  prop_get: (o, a) => {
    const k = str(a[0], 'key');
    if (!o.props.has(k)) throw new BpyError('KeyError', `bpy_struct[key]: key "${k}" not found`);
    return o.props.get(k);
  },
  prop_set: (o, a) => {
    const ok = (x: unknown): boolean => typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean' || (Array.isArray(x) ? x.every(ok) : isRecord(x) && Object.values(x).every(ok));
    if (!ok(a[1])) throw unsupported('A custom property of this type (an ID or other object)', 'Store numbers, strings, lists or dicts of them.');
    o.props.set(str(a[0], 'key'), a[1]);
  },
  prop_del: (o, a) => {
    if (!o.props.delete(str(a[0], 'key'))) throw new BpyError('KeyError', 'property not found in group');
  },
  prop_keys: (o) => [...o.props.keys()]
};
/** The action and the tracks that move something */
export const animationData = {
  prop: { get: (o, p) => (o.animation ? p.s.ref(o, 'AnimData') : null) } satisfies Prop<Animated>,
  methods: {
    animation_data_create: (o, _a, _kw, p) => {
      o.animation ??= { action: null, slot: 0 };
      return p.s.ref(o, 'AnimData');
    },
    animation_data_clear: (o) => {
      o.animation = null;
    }
  } satisfies Record<string, Method<Animated>>
};
/** Everything that uses the ID uses another instead. What it is parent of, or an action or a collection holds, is not looked at here */
const userRemap: Method<ID> = (o, a, kw, p) => {
  const to = a[0] ?? kw.new_id;
  if (!(to instanceof ID)) throw new BpyError('TypeError', `ID.user_remap(): error with argument 1, "new_id" - Function.new_id expected a ID type, not ${pyType(to ?? null)}`);
  if (o instanceof Obj || o instanceof Collection || o instanceof Action) throw unsupported(`${dataType(o)}.user_remap()`, 'Set what uses it one by one.');
  if (dataType(to) === dataType(o)) p.s.blend.remap(o, to);
};
/** A type of datablock: what they all have, a copy made in a new one of its kind, and its own */
export const datablock = <T extends ID>(make: (b: Blend, name: string, o: T) => T, own: Struct<T>): Struct<T> => ({
  ...own,
  props: { id_type: { get: (o) => kindOfLetters(ID_LETTERS[o.kind]) }, ...idProps, ...own.props },
  methods: { ...customProps, user_remap: userRemap, copy: (o, _a, _kw, p) => p.s.id(copyInto(o, make(p.s.blend, o.name, o))), ...own.methods }
});
/** One of a type that actions may move */
export const movable = <T extends Movable>(make: (b: Blend, name: string, o: T) => T, own: Struct<T>): Struct<T> =>
  datablock(make, { ...own, props: { animation_data: animationData.prop, ...own.props }, methods: { ...animationData.methods, ...own.methods } });
