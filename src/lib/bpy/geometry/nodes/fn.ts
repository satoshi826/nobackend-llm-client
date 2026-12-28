// The nodes that work a value out of others: random values, comparisons, whole numbers, switches and rotations
import { at, axisAngleToQuat, cross, dot, eulerToQuat, f32, identity, matToEuler, mulQuat, normalize, normalizeQuat, quatToMat, slerp, type Quat, type Vec3 } from '../../math';
import { unsupported } from '../../scene';
import { constant, convert, each, Field, flag, ID, type Get } from '../field';
import { hash2, hash3, unit } from '../hash';
import type { NodeCall, NodeFn, Out, Value } from '../node';
import { matRotation, rounded } from '../ops';
import { kindOf, socketValue } from '../socket';
import { dataKind } from './input';
import { SHARED_NODES } from './shared';
import { blank } from './util';

const unknown = (c: NodeCall, prop: string): Error => unsupported(`The geometry node "${c.node.name}" (${c.node.idname}) with ${prop} = '${c.prop(prop)}'`, 'Use another setting.');

const quat = (get: Get, j: number): Quat => [get(j, 0), get(j, 1), get(j, 2), get(j, 3)];
const vec = (get: Get, j: number): Vec3 => [get(j, 0), get(j, 1), get(j, 2)];
/** A vector turned by a rotation */
export function turned(q: Quat, v: Vec3): Vec3 {
  const m = quatToMat(q);
  return [0, 1, 2].map((r) => (m[r * 4] ?? 0) * v[0] + (m[r * 4 + 1] ?? 0) * v[1] + (m[r * 4 + 2] ?? 0) * v[2]).reduce<Vec3>((o, x, k) => ((o[k] = x), o), [0, 0, 0]);
}

const BOOLEAN: Record<string, ((a: boolean, b: boolean) => boolean) | undefined> = {
  AND: (a, b) => a && b,
  OR: (a, b) => a || b,
  NOT: (a) => !a,
  NAND: (a, b) => !(a && b),
  NOR: (a, b) => !(a || b),
  XNOR: (a, b) => a === b,
  XOR: (a, b) => a !== b,
  IMPLY: (a, b) => !a || b,
  NIMPLY: (a, b) => a && !b
};

const gcd = (a: number, b: number): number => {
  [a, b] = [Math.abs(a), Math.abs(b)];
  while (b) [a, b] = [b, a % b];
  return a;
};
/** A whole power, whose high bits are lost as in 32 bits */
function power(a: number, b: number): number {
  if (b < 0) return a === 1 ? 1 : a === -1 ? (b % 2 ? -1 : 1) : 0;
  let out = 1;
  for (; b; b = Math.floor(b / 2)) {
    if (b % 2) out = Math.imul(out, a);
    a = Math.imul(a, a);
  }
  return out;
}
const flooredMod = (a: number, b: number): number => (b ? a - Math.floor(a / b) * b : 0);
const INTEGER: Record<string, ((a: number, b: number, c: number) => number) | undefined> = {
  ADD: (a, b) => a + b,
  SUBTRACT: (a, b) => a - b,
  MULTIPLY: (a, b) => Math.imul(a, b),
  DIVIDE: (a, b) => (b ? Math.trunc(a / b) : 0),
  MULTIPLY_ADD: (a, b, c) => Math.imul(a, b) + c,
  ABSOLUTE: (a) => Math.abs(a),
  NEGATE: (a) => -a,
  POWER: power,
  MINIMUM: (a, b) => Math.min(a, b),
  MAXIMUM: (a, b) => Math.max(a, b),
  SIGN: (a) => Math.sign(a),
  DIVIDE_ROUND: (a, b) => (b ? Math.trunc((a >= 0 === b >= 0 ? 2 * a + b : 2 * a - b) / (2 * b)) : 0),
  DIVIDE_FLOOR: (a, b) => (b ? Math.floor(a / b) : 0),
  DIVIDE_CEIL: (a, b) => (b ? Math.ceil(a / b) : 0),
  FLOORED_MODULO: flooredMod,
  MODULO: (a, b) => (b ? a % b : 0),
  GCD: gcd,
  LCM: (a, b) => (a && b ? Math.abs(a * b) / gcd(a, b) : 0)
};

const COMPARE: Record<string, ((a: number, b: number, e: number) => boolean) | undefined> = {
  LESS_THAN: (a, b) => a < b,
  LESS_EQUAL: (a, b) => a <= b,
  GREATER_THAN: (a, b) => a > b,
  GREATER_EQUAL: (a, b) => a >= b,
  EQUAL: (a, b, e) => Math.abs(f32(a - b)) <= e,
  NOT_EQUAL: (a, b, e) => Math.abs(f32(a - b)) > e
};
const ROUNDING: Record<string, ((x: number) => number) | undefined> = { ROUND: rounded, FLOOR: (x) => Math.floor(x), CEILING: (x) => Math.ceil(x), TRUNCATE: (x) => Math.trunc(x) };

/** The angle between two unit vectors, from how far apart their ends are; one that is zero is 60 degrees from any */
function between(a: Vec3, b: Vec3): number {
  const apart = (sign: number): number => 2 * Math.asin(Math.min(1, Math.hypot(a[0] - sign * b[0], a[1] - sign * b[1], a[2] - sign * b[2]) / 2));
  return dot(a, b) >= 0 ? apart(1) : Math.PI - apart(-1);
}
/** The rotation that takes a rotation's axis to a vector the short way, or about a pivot axis only; factor: how much of the way */
function aligned(rot: Quat, axis: Vec3, pivot: Vec3 | undefined, vector: Vec3, factor: number): Quat {
  const to = normalize(vector);
  if (!to.some(Boolean) || pivot === axis) return rot;
  const old = turned(rot, axis);
  let about: Vec3;
  let angle: number;
  if (pivot) {
    // Both seen along the pivot: the angle between what is left of them
    about = turned(rot, pivot);
    const flat = (v: Vec3): Vec3 => normalize([v[0] - about[0] * dot(v, about), v[1] - about[1] * dot(v, about), v[2] - about[2] * dot(v, about)]);
    const [a, b] = [flat(old), flat(to)];
    angle = between(a, b) * (dot(cross(a, b), about) < 0 ? -1 : 1);
  } else {
    about = normalize(cross(old, to));
    angle = between(old, to);
    // Opposite ways: any axis across the old one turns it over
    if (!about.some(Boolean)) about = normalize(cross(old, Math.abs(old[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  }
  return normalizeQuat(mulQuat(axisAngleToQuat(about, angle * factor), rot));
}
const AXES: Record<string, Vec3 | undefined> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

const THINGS = ['STRING', 'MATERIAL', 'OBJECT', 'COLLECTION', 'IMAGE'];
const isFieldType = (type: string): boolean => type !== 'GEOMETRY' && !THINGS.includes(type);
/** What a socket of a type gives when nothing is chosen: no geometry, no object, zeros */
export const nothing = (type: string): Value => (kindOf(type) || type === 'FLOAT' ? constant(dataKind(type), type === 'MATRIX' ? identity() : blank(dataKind(type), 1)) : socketValue(type, undefined));
/** One of several inputs: whole when the number that picks it is one value, element by element when it is a
 * field. A number past the ends gives nothing: zeros, no geometry */
export function switched(c: NodeCall, which: Field, options: string[], type: string): Out {
  return () => {
    if (which.single || !isFieldType(type)) {
      const id = options[which.value[0] ?? 0];
      return id === undefined ? nothing(type) : c.raw(id);
    }
    const kind = dataKind(type);
    const start = blank(kind, 1);
    return each(kind, [which, ...options.map((o) => c.field(o, kind))], (get, put) => {
      const j = get(0);
      for (let k = 0; k < start.length; k++) put(k, j >= 0 && j < options.length ? get(j + 1, k) : at(start, k));
    });
  };
}

/** A color node shared with materials, with the alpha a geometry tree keeps and a material does not */
function withAlpha(c: NodeCall, id: string, alpha: (out: Record<string, Out>) => Out | undefined): Record<string, Out> {
  const out = SHARED_NODES[c.node.idname]?.(c) ?? {};
  const [color, a] = [out[id], alpha(out)].map((x) => (typeof x === 'function' ? x() : x));
  return color instanceof Field && a instanceof Field ? { ...out, [id]: each('RGBA', [color, a], (get, put) => [get(0, 0), get(0, 1), get(0, 2), get(1)].forEach((x, k) => put(k, x))) } : out;
}
/** The alpha of two mixed colors: only a plain mix reaches into the second's */
const mixedAlpha = (c: NodeCall, factor: string, a: string, b: string, clamp: boolean): Field =>
  each('VALUE', [c.field(factor), c.field(a), c.field(b)], (get, put) => {
    const t = c.prop('blend_type') === 'MIX' ? (clamp ? Math.min(1, Math.max(0, get(0))) : get(0)) : 0;
    put(0, get(1, 3) * (1 - t) + get(2, 3) * t);
  });

/** A hash as a number from min to max, each step in 32 bits as Blender takes it: Hash Value reads the bits */
const ranged = (h: number, min: number, max: number): number => Math.fround(Math.fround(Math.fround(Math.fround(h) / 2 ** 32) * Math.fround(max - min)) + min);

export const FUNCTION_NODES: Record<string, NodeFn> = {
  ShaderNodeValToRGB: (c) => withAlpha(c, 'Color', (out) => out.Alpha),
  ShaderNodeMixRGB: (c) => withAlpha(c, 'Color', () => mixedAlpha(c, 'Fac', 'Color1', 'Color2', true)),
  ShaderNodeMix: (c) => {
    const clamp = c.on('clamp_factor');
    if (c.prop('data_type') !== 'ROTATION') return withAlpha(c, 'Result_Color', () => mixedAlpha(c, 'Factor_Float', 'A_Color', 'B_Color', clamp));
    return { Result_Rotation: each('ROTATION', [c.field('Factor_Float'), c.field('A_Rotation'), c.field('B_Rotation')], (get, put) => slerp(quat(get, 1), quat(get, 2), clamp ? Math.min(1, Math.max(0, get(0))) : get(0)).forEach((x, k) => put(k, x))) };
  },
  FunctionNodeRandomValue: (c) => {
    const type = c.prop('data_type');
    const id = c.linked('ID') ? c.field('ID') : ID;
    const seed = c.field('Seed');
    if (type === 'FLOAT') return { Value: each('VALUE', [c.field('Min'), c.field('Max'), id, seed], (get, put) => put(0, ranged(hash2(get(3), get(2)), get(0), get(1)))) };
    if (type === 'FLOAT_VECTOR') return { Value: each('VECTOR', [c.field('Min'), c.field('Max'), id, seed], (get, put) => { for (let k = 0; k < 3; k++) put(k, ranged(hash3(get(3), get(2), k), get(0, k), get(1, k))); }) };
    if (type === 'INT') return { Value: each('INT', [c.field('Min'), c.field('Max'), id, seed], (get, put) => put(0, Math.min(get(0), get(1)) + (hash2(get(2), get(3)) % (Math.abs(get(1) - get(0)) + 1)))) };
    if (type === 'BOOLEAN') return { Value: each('BOOLEAN', [c.field('Probability'), id, seed], (get, put) => put(0, Number(unit(hash2(get(1), get(2))) < get(0)))) };
    throw unknown(c, 'data_type');
  },
  FunctionNodeBooleanMath: (c) => {
    const fn = BOOLEAN[c.prop('operation')];
    if (!fn) throw unknown(c, 'operation');
    return { Boolean: each('BOOLEAN', ['Boolean', 'Boolean_001'].filter((id) => c.has(id)).map((id) => c.field(id)), (get, put) => put(0, Number(fn(get(0) !== 0, get(1) !== 0)))) };
  },
  FunctionNodeIntegerMath: (c) => {
    const fn = INTEGER[c.prop('operation')];
    if (!fn) throw unknown(c, 'operation');
    return { Value: each('INT', ['Value', 'Value_001', 'Value_002'].filter((id) => c.has(id)).map((id) => c.field(id)), (get, put) => put(0, fn(get(0), get(1), get(2)))) };
  },
  FunctionNodeFloatToInt: (c) => {
    const fn = ROUNDING[c.prop('rounding_mode')];
    if (!fn) throw unknown(c, 'rounding_mode');
    return { Integer: each('INT', [c.field('Float')], (get, put) => put(0, fn(get(0)))) };
  },
  FunctionNodeCompare: (c) => {
    const operation = c.prop('operation');
    const type = c.prop('data_type');
    if (type === 'STRING') return { Result: flag((c.text('A') === c.text('B')) === (operation === 'EQUAL')) };
    // A color is brighter by its luminance
    if (type === 'RGBA' && (operation === 'BRIGHTER' || operation === 'DARKER')) return { Result: each('BOOLEAN', [convert(c.field('A'), 'VALUE'), convert(c.field('B'), 'VALUE')], (get, put) => put(0, Number(operation === 'BRIGHTER' ? get(0) > get(1) : get(0) < get(1)))) };
    const fn = COMPARE[operation];
    if (!fn) throw unknown(c, 'operation');
    const exact = operation !== 'EQUAL' && operation !== 'NOT_EQUAL';
    const eps = exact || type === 'INT' ? constant('VALUE', [0]) : c.field('Epsilon');
    if (type === 'FLOAT' || type === 'INT') return { Result: each('BOOLEAN', [c.field('A', type === 'INT' ? 'INT' : 'VALUE'), c.field('B', type === 'INT' ? 'INT' : 'VALUE'), eps], (get, put) => put(0, Number(fn(get(0), get(1), get(2))))) };
    const mode = type === 'VECTOR' ? c.prop('mode') : 'ELEMENT';
    const [a, b] = [c.field('A', 'VECTOR'), c.field('B', 'VECTOR')];
    const long = (v: Vec3) => Math.hypot(...v);
    return {
      Result: each('BOOLEAN', [a, b, eps, ...(mode === 'DOT_PRODUCT' ? [c.field('C')] : mode === 'DIRECTION' ? [c.field('Angle')] : [])], (get, put) => {
        const [x, y, e] = [vec(get, 0), vec(get, 1), get(2)];
        if (mode === 'LENGTH') put(0, Number(fn(long(x), long(y), e)));
        else if (mode === 'AVERAGE') put(0, Number(fn((x[0] + x[1] + x[2]) / 3, (y[0] + y[1] + y[2]) / 3, e)));
        else if (mode === 'DOT_PRODUCT') put(0, Number(fn(dot(x, y), get(3), e)));
        else if (mode === 'DIRECTION') put(0, Number(fn(Math.acos(Math.min(1, Math.max(-1, dot(normalize(x), normalize(y))))), get(3), e)));
        else {
          const each3 = [0, 1, 2].map((k) => fn(x[k] ?? 0, y[k] ?? 0, e));
          put(0, Number(operation === 'NOT_EQUAL' ? each3.some(Boolean) : each3.every(Boolean)));
        }
      })
    };
  },
  GeometryNodeSwitch: (c) => ({ Output: switched(c, c.field('Switch', 'INT'), ['False', 'True'], c.prop('input_type')) }),
  GeometryNodeIndexSwitch: (c) => ({ Output: switched(c, c.field('Index', 'INT'), c.node.kind.inputs.filter((s) => s.id !== 'Index' && s.id !== '__extend__').map((s) => s.id), c.prop('data_type')) }),

  FunctionNodeEulerToRotation: (c) => ({ Rotation: each('ROTATION', [c.field('Euler', 'VECTOR')], (get, put) => eulerToQuat(vec(get, 0)).forEach((x, k) => put(k, x))) }),
  FunctionNodeRotationToEuler: (c) => ({ Euler: each('VECTOR', [c.field('Rotation')], (get, put) => matToEuler(quatToMat(quat(get, 0))).forEach((x, k) => put(k, x))) }),
  FunctionNodeAxisAngleToRotation: (c) => ({ Rotation: each('ROTATION', [c.field('Axis'), c.field('Angle')], (get, put) => {
    const axis = normalize(vec(get, 0));
    (axis.some(Boolean) ? axisAngleToQuat(axis, get(1)) : [1, 0, 0, 0]).forEach((x, k) => put(k, x));
  }) }),
  FunctionNodeQuaternionToRotation: (c) => ({ Rotation: each('ROTATION', [c.field('W'), c.field('X'), c.field('Y'), c.field('Z')], (get, put) => normalizeQuat([get(0), get(1), get(2), get(3)]).forEach((x, k) => put(k, x))) }),
  FunctionNodeRotationToQuaternion: (c) => {
    const part = (k: number): Field => each('VALUE', [c.field('Rotation')], (get, put) => put(0, get(0, k)));
    return { W: part(0), X: part(1), Y: part(2), Z: part(3) };
  },
  FunctionNodeRotationToAxisAngle: (c) => {
    const parts = each('RGBA', [c.field('Rotation')], (get, put) => {
      const [w, ...v] = quat(get, 0);
      const l = Math.hypot(...v);
      // A rotation that turns nothing has the axis Y
      (l ? v.map((x) => x / l) : [0, 1, 0]).forEach((x, k) => put(k, x));
      put(3, 2 * Math.atan2(l, w));
    });
    return { Axis: convert(parts, 'VECTOR'), Angle: each('VALUE', [parts], (get, put) => put(0, get(0, 3))) };
  },
  FunctionNodeInvertRotation: (c) => ({ Rotation: each('ROTATION', [c.field('Rotation')], (get, put) => [get(0, 0), -get(0, 1), -get(0, 2), -get(0, 3)].forEach((x, k) => put(k, x))) }),
  FunctionNodeRotateRotation: (c) => {
    const local = c.prop('rotation_space') === 'LOCAL';
    return { Rotation: each('ROTATION', [c.field('Rotation'), c.field('Rotate By')], (get, put) => (local ? mulQuat(quat(get, 0), quat(get, 1)) : mulQuat(quat(get, 1), quat(get, 0))).forEach((x, k) => put(k, x))) };
  },
  FunctionNodeRotateVector: (c) => ({ Vector: each('VECTOR', [c.field('Vector'), c.field('Rotation')], (get, put) => turned(quat(get, 1), vec(get, 0)).forEach((x, k) => put(k, x))) }),
  FunctionNodeAlignRotationToVector: (c) => {
    const axis = AXES[c.prop('axis')] ?? [0, 0, 1];
    const pivot = AXES[c.prop('pivot_axis')];
    return { Rotation: each('ROTATION', [c.field('Rotation'), c.field('Factor'), c.field('Vector')], (get, put) => aligned(quat(get, 0), axis, pivot, vec(get, 2), get(1)).forEach((x, k) => put(k, x))) };
  },
  FunctionNodeCombineTransform: (c) => ({
    Transform: each('MATRIX', [c.field('Translation'), c.field('Rotation'), c.field('Scale')], (get, put) => {
      const m = quatToMat(quat(get, 1));
      for (let r = 0; r < 3; r++) {
        for (let k = 0; k < 3; k++) put(r * 4 + k, (m[r * 4 + k] ?? 0) * get(2, k));
        put(r * 4 + 3, get(0, r));
      }
      put(15, 1);
    })
  }),
  FunctionNodeSeparateTransform: (c) => {
    const m = c.field('Transform');
    return {
      Translation: each('VECTOR', [m], (get, put) => [3, 7, 11].forEach((i, k) => put(k, get(0, i)))),
      Scale: each('VECTOR', [m], (get, put) => [0, 1, 2].forEach((k) => put(k, Math.hypot(get(0, k), get(0, 4 + k), get(0, 8 + k))))),
      Rotation: each('ROTATION', [m], (get, put) => matRotation(Array.from({ length: 16 }, (_, k) => get(0, k))).forEach((q, k) => put(k, q)))
    };
  }
};
