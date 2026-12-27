// Drivers as Python has them: on what a data path names, with their variables and what those look at
import { keyedPath } from '../animation';
import { driversOf, isPlain, isSound } from '../drivers';
import { f32 } from '../math';
import { BpyError, DRIVER_VARIABLES, DRIVERS, ID, ID_KINDS, ID_LETTERS, kindOfLetters, Material, Mesh, NodeGroup, World, type Animated, type Driver, type DriverTarget, type DriverVariable, type FCurve } from '../scene';
import { ASSIGN, bool, enumOf, int, num, pyType, refOf, str } from '../values';
import { placeOf } from './reach';
import { fixed, objects, text, type List, type Method, type Place, type Prop, type Struct } from './struct';

const ROTATIONS = ['AUTO', 'XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX', 'QUATERNION', 'SWING_TWIST_X', 'SWING_TWIST_Y', 'SWING_TWIST_Z'];
const TRANSFORMS = ['LOC_X', 'LOC_Y', 'LOC_Z', 'ROT_X', 'ROT_Y', 'ROT_Z', 'ROT_W', 'SCALE_X', 'SCALE_Y', 'SCALE_Z', 'SCALE_AVG'];
const SPACES = ['WORLD_SPACE', 'TRANSFORM_SPACE', 'LOCAL_SPACE'];

export const newTarget = (): DriverTarget => ({ id: null, kind: 'OBJECT', path: '', bone: '', transform: 'LOC_X', space: 'WORLD_SPACE', rotation: 'AUTO', context: 'ACTIVE_SCENE', fallback: 0, falls: false });
const targetsFor = (type: DriverVariable['type']): number => (type.endsWith('_DIFF') ? 2 : 1);

/** What changes a driver shows at the next update, which goes through all of them */
const chosen = <T, K extends keyof T>(key: K, of: readonly (T[K] & string)[]): Prop<T> => ({ get: (o) => o[key], set: (o, v) => (o[key] = enumOf(v, of, ASSIGN)) });
/** The kind of an ID, and the ID as a target has it: the keys of a mesh by the mesh, the nodes of a material by the material */
const kindOf = (id: ID, t: string | undefined): string | undefined => (t === 'Key' ? 'KEY' : t === 'NodeTree' ? 'NODETREE' : kindOfLetters(ID_LETTERS[id.kind]));

const all = (p: Place): FCurve[] => p.s.blend.animated.flatMap(driversOf);
const taken = (p: Place, v: DriverVariable) => (name: string) => all(p).some((c) => c.driver?.variables.includes(v) && c.driver.variables.some((x) => x !== v && x.name === name));
/** Numbered by the first that is free, in place of the number it has */
const numbered = (name: string, has: (n: string) => boolean): string => {
  const base = name.replace(/_\d+$/, '');
  for (let n = name, i = 1; ; n = `${base}_${String(i++).padStart(3, '0')}`) if (!has(n)) return n;
};

const newDriver = (path: string, index: number): FCurve => ({
  path, index, extrapolation: 'LINEAR', driver: { type: 'SCRIPTED', expression: '0.0', self: false, variables: [] },
  keys: [0, 1].map((x) => ({ frame: x, value: x, interpolation: 'BEZIER' }))
});
function put(o: Animated, curve: FCurve): FCurve {
  o.animation = { action: null, slot: 0, ...o.animation, drivers: [...driversOf(o), curve] };
  return curve;
}
const pathArgs = (p: Place, o: unknown, a: unknown[], kw: Record<string, unknown>, fn: string) => {
  const place = placeOf(p.s.blend, p.ref, o, fn);
  const index = a[1] ?? kw.index;
  return { ...keyedPath(place.o, str(a[0] ?? kw.path, 'path'), index === undefined ? -1 : int(index, 'index'), fn, place.path), o: place.o };
};
export const driverMethods: Record<'driver_add' | 'driver_remove', Method<unknown>> = {
  driver_add: (x, a, kw, p) => {
    const { o, path, values, items } = pathArgs(p, x, a, kw, 'bpy_struct.driver_add():');
    const made = items.map((index) => p.s.ref(driversOf(o).find((c) => c.path === path && c.index === index) ?? put(o, newDriver(path, index)), 'FCurve'));
    return values.length > 1 && items.length > 1 ? made : (made[0] ?? null);
  },
  driver_remove: (x, a, kw, p) => {
    const { o, path: at } = placeOf(p.s.blend, p.ref, x, 'bpy_struct.driver_remove():');
    const [path, index] = [`${at ? `${at}.` : ''}${str(a[0] ?? kw.path, 'path')}`, a[1] ?? kw.index ?? -1];
    const left = driversOf(o).filter((c) => c.path !== path || (index !== -1 && c.index !== index));
    if (left.length === driversOf(o).length) return false;
    if (o.animation) o.animation.drivers = left;
    return true;
  }
};

/** The drivers of something */
export const driverList = (o: Animated, p: Place): List => {
  const have = driversOf(o);
  const find = (path: unknown, index: unknown) => have.find((c) => c.path === str(path, 'data_path') && c.index === (index === undefined ? 0 : int(index, 'index')));
  return objects(have, (c) => p.s.ref(c, 'FCurve'), undefined, {
    find_curve: (a) => {
      const c = find(a[0], a[1]);
      return c ? p.s.ref(c, 'FCurve') : null;
    },
    new: (a) => {
      if (find(a[0], a[1])) throw new BpyError('RuntimeError', `Error: Driver '${String(a[0])}[${Number(a[1] ?? 0)}]' already exists\n`);
      return p.s.ref(put(o, newDriver(str(a[0], 'data_path'), a[1] === undefined ? 0 : int(a[1], 'index'))), 'FCurve');
    },
    from_existing: (a) => {
      const from = all(p).find((c) => c === a[0]);
      return p.s.ref(put(o, from ? structure(from) : newDriver('', 0)), 'FCurve');
    },
    remove: (a) => {
      if (o.animation) o.animation.drivers = have.filter((c) => c !== a[0]);
    }
  });
};
/** A copy of a driver, that looks at the same */
const structure = (c: FCurve): FCurve => ({
  ...c, keys: c.keys.map((k) => ({ ...k })), ...(c.modifiers && { modifiers: c.modifiers.map((m) => ({ ...m, settings: new Map(m.settings) })) }),
  ...(c.driver && { driver: { ...c.driver, variables: c.driver.variables.map((v) => ({ ...v, targets: v.targets.map((t) => ({ ...t })) })) } })
});

export const driverStructs = {
  Driver: {
    props: {
      type: chosen<Driver, 'type'>('type', DRIVERS),
      expression: text('expression'),
      use_self: { get: (o) => o.self, set: (o, v, p) => (o.self = bool(v, p.what)) },
      is_valid: { get: (o) => isSound(o) },
      is_simple_expression: { get: (o) => isPlain(o) }
    },
    lists: {
      variables: (o, p) => objects(o.variables, (v) => p.s.ref(v, 'DriverVariable'), (v) => v.name, {
        new: () => {
          const v: DriverVariable = { name: numbered('var', (n) => o.variables.some((x) => x.name === n)), type: 'SINGLE_PROP', targets: [newTarget()] };
          o.variables.push(v);
          return p.s.ref(v, 'DriverVariable');
        },
        remove: (a) => {
          if (!o.variables.some((x) => x === a[0])) throw new BpyError('RuntimeError', 'Error: Driver does not have this variable');
          o.variables = o.variables.filter((x) => x !== a[0]);
        }
      })
    }
  } satisfies Struct<Driver>,

  DriverVariable: {
    props: {
      name: { get: (o) => o.name, set: (o, v, p) => (o.name = numbered(str(v, p.what), taken(p, o))) },
      type: {
        get: (o) => o.type,
        set: (o, v) => {
          o.type = enumOf(v, DRIVER_VARIABLES, ASSIGN);
          o.targets = Array.from({ length: targetsFor(o.type) }, (_, i) => o.targets[i] ?? newTarget());
        }
      },
      is_name_valid: { get: (o) => /^[A-Za-z]\w*$/.test(o.name) }
    },
    lists: { targets: (o, p) => objects(o.targets, (t) => p.s.ref(t, 'DriverTarget'), undefined, {}) }
  } satisfies Struct<DriverVariable>,

  DriverTarget: {
    props: {
      id: {
        get: (o, p) => (o.id instanceof Mesh && o.kind === 'KEY' ? p.s.ref(o.id, 'Key') : (o.id instanceof Material || o.id instanceof World) && o.kind === 'NODETREE' ? p.s.ref(o.id, 'NodeTree') : p.s.id(o.id)),
        set: (o, v, p) => {
          if (v !== null && !(v instanceof ID)) throw new BpyError('TypeError', `${ASSIGN} DriverTarget.id expected a ID type, not ${pyType(v)}`);
          const kind = v && kindOf(v, v instanceof NodeGroup ? undefined : refOf(p.raw)?.t);
          if (kind && kind !== o.kind) throw new BpyError('TypeError', `${ASSIGN} DriverTarget.id expected a ${typeName(o.kind)} type, not ${typeName(kind)}`);
          o.id = v;
        }
      },
      id_type: {
        get: (o) => o.kind,
        set: (o, v) => {
          const kind = enumOf(v, Object.keys(ID_KINDS), ASSIGN);
          if (kind !== o.kind) Object.assign(o, { kind, id: null });
        }
      },
      data_path: text('path'),
      bone_target: text('bone'),
      transform_type: chosen<DriverTarget, 'transform'>('transform', TRANSFORMS),
      transform_space: chosen<DriverTarget, 'space'>('space', SPACES),
      rotation_mode: chosen<DriverTarget, 'rotation'>('rotation', ROTATIONS),
      context_property: chosen<DriverTarget, 'context'>('context', ['ACTIVE_SCENE', 'ACTIVE_VIEW_LAYER']),
      use_fallback_value: { get: (o) => o.falls, set: (o, v, p) => (o.falls = bool(v, p.what)) },
      fallback_value: { get: (o) => o.fallback, set: (o, v, p) => (o.fallback = f32(num(v, p.what))) },
      is_fallback_used: fixed(false, bool)
    }
  } satisfies Struct<DriverTarget>
};
const typeName = (kind: string): string => ({ META: 'MetaBall', NODETREE: 'NodeTree' })[kind] ?? kind.charAt(0) + kind.slice(1).toLowerCase();
