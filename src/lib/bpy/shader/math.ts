// The nodes that work with numbers and vectors
import { at, eulerToMat, invert, normalMatrix, type Mat4 } from '../math';
import { unsupported, type ShaderNode } from '../scene';
import type { NodeCall, NodeFn, Outputs } from './node';
import { filled, type Column, type Columns } from './points';

const { fround, floor } = Math;

/** A function of up to three numbers, worked out at every point */
type Fn = (a: number, b: number, c: number) => number;
export function each(f: Fn, a: Column, b: Column = a, c: Column = a): Column {
  const out = new Float32Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = f(a[i] ?? 0, b[i] ?? 0, c[i] ?? 0);
  return out;
}
/** The same function on each part of vectors */
const parts = (f: Fn, a: Columns, b: Columns = a, c: Columns = a): Columns => [each(f, a[0], b[0], c[0]), each(f, a[1], b[1], c[1]), each(f, a[2], b[2], c[2])];
const empty = (n: number): Columns => [new Float32Array(n), new Float32Array(n), new Float32Array(n)];

export const saturate = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);
/** Dividing by zero gives zero in Blender's nodes */
const divide = (a: number, b: number): number => (b ? a / b : 0);
/** Whole steps are counted on the quotient as a float has it: 0.3 / 0.1 is 3 */
const steps = (a: number, b: number): number => floor(fround(a / b));
const power = (a: number, b: number): number => ((a < 0 && b !== Math.trunc(b)) || (a === 0 && b < 0) ? 0 : a ** b);
const round = (a: number): number => floor(fround(a + 0.5));
const fract = (a: number): number => a - floor(a);
const wrap = (a: number, max: number, min: number): number => {
  const range = fround(max - min);
  return range ? a - range * steps(fround(a - min), range) : min;
};
const smoothMin = (a: number, b: number, c: number): number => {
  if (!c) return Math.min(a, b);
  const h = Math.max(c - Math.abs(a - b), 0) / c;
  return Math.min(a, b) - (h * h * h * c) / 6;
};
const pingpong = (a: number, b: number): number => (b ? Math.abs(fract(fround((a - b) / (b * 2))) * b * 2 - b) : 0);

/** The operations a Math and a Vector Math node share: the vector's work on each part */
const SHARED: Record<string, Fn | undefined> = {
  ADD: (a, b) => a + b,
  SUBTRACT: (a, b) => a - b,
  MULTIPLY: (a, b) => a * b,
  DIVIDE: divide,
  MULTIPLY_ADD: (a, b, c) => a * b + c,
  POWER: power,
  ABSOLUTE: (a) => Math.abs(a),
  MINIMUM: (a, b) => Math.min(a, b),
  MAXIMUM: (a, b) => Math.max(a, b),
  SIGN: (a) => Math.sign(a),
  ROUND: round,
  FLOOR: (a) => floor(a),
  CEIL: (a) => Math.ceil(a),
  MODULO: (a, b) => (b ? a % b : 0),
  WRAP: wrap,
  SNAP: (a, b) => (b ? steps(a, b) * b : 0),
  SINE: (a) => Math.sin(a),
  COSINE: (a) => Math.cos(a),
  TANGENT: (a) => Math.tan(a)
};
/** The least difference that Compare takes for none */
const ALIKE = 2 ** -23;
const MATH: Record<string, Fn | undefined> = {
  ...SHARED,
  LOGARITHM: (a, b) => (a > 0 && b > 0 ? divide(Math.log(a), Math.log(b)) : 0),
  SQRT: (a) => Math.sqrt(Math.max(0, a)),
  INVERSE_SQRT: (a) => (a > 0 ? 1 / Math.sqrt(a) : 0),
  EXPONENT: (a) => Math.exp(a),
  LESS_THAN: (a, b) => Number(a < b),
  GREATER_THAN: (a, b) => Number(a > b),
  COMPARE: (a, b, c) => Number(a === b || Math.abs(fround(a - b)) <= Math.max(c, ALIKE)),
  SMOOTH_MIN: smoothMin,
  SMOOTH_MAX: (a, b, c) => -smoothMin(-a, -b, c),
  TRUNC: (a) => Math.trunc(a),
  FRACT: fract,
  FLOORED_MODULO: (a, b) => (b ? a - steps(a, b) * b : 0),
  PINGPONG: pingpong,
  ARCSINE: (a) => Math.asin(Math.min(1, Math.max(-1, a))),
  ARCCOSINE: (a) => Math.acos(Math.min(1, Math.max(-1, a))),
  ARCTANGENT: (a) => Math.atan(a),
  ARCTAN2: (a, b) => Math.atan2(a, b),
  SINH: (a) => Math.sinh(a),
  COSH: (a) => Math.cosh(a),
  TANH: (a) => Math.tanh(a),
  RADIANS: (a) => (a * Math.PI) / 180,
  DEGREES: (a) => (a * 180) / Math.PI
};
/** What is left of a vector's part is taken from a float quotient, unlike a number's */
const PARTS: Record<string, Fn | undefined> = { ...SHARED, FRACTION: fract, MODULO: (a, b) => (b ? a - Math.trunc(fround(a / b)) * b : 0) };

/** A setting there is no function for: a new one of Blender's */
export const unknown = (node: ShaderNode, prop: string): Error => unsupported(`Baking the node "${node.name}" with ${prop} = '${String(node.props.get(prop))}'`, 'Use another setting.');

const dots = ([ax, ay, az]: Columns, [bx, by, bz]: Columns): Column => {
  const out = new Float32Array(ax.length);
  for (let i = 0; i < out.length; i++) out[i] = (ax[i] ?? 0) * (bx[i] ?? 0) + (ay[i] ?? 0) * (by[i] ?? 0) + (az[i] ?? 0) * (bz[i] ?? 0);
  return out;
};
const lengths = (v: Columns): Column => each((x) => Math.sqrt(x), dots(v, v));
const scaled = (v: Columns, by: Column): Columns => parts((x, s) => x * s, v, [by, by, by]);
const units = (v: Columns): Columns => {
  const long = lengths(v);
  return parts(divide, v, [long, long, long]);
};
const crossed = ([ax, ay, az]: Columns, [bx, by, bz]: Columns): Columns => {
  const part = (p: Column, q: Column, r: Column, s: Column): Column => p.map((x, i) => x * (q[i] ?? 0) - (r[i] ?? 0) * (s[i] ?? 0));
  return [part(ay, bz, az, by), part(az, bx, ax, bz), part(ax, by, ay, bx)];
};
/** Light going from one matter into another: the way it goes on, or nothing where all of it is thrown back (Snell's law) */
function refracted(way: Columns, normal: Columns, ior: Column): Columns {
  const n = units(normal);
  const cos = dots(n, way);
  const across = each((d, eta) => 1 - eta * eta * (1 - d * d), cos, ior);
  const along = each((d, eta, k) => (k < 0 ? 0 : eta * d + Math.sqrt(k)), cos, ior, across);
  return parts((a, b) => a - b, scaled(way, each((eta, k) => (k < 0 ? 0 : eta), ior, across)), scaled(n, along));
}

/** The operations of a Vector Math node that need the whole vector */
const WHOLE: Record<string, ((c: NodeCall) => Outputs) | undefined> = {
  CROSS_PRODUCT: (c) => ({ Vector: crossed(c.vector('Vector'), c.vector('Vector_001')) }),
  PROJECT: (c) => {
    const [a, b] = [c.vector('Vector'), c.vector('Vector_001')];
    return { Vector: scaled(b, each(divide, dots(a, b), dots(b, b))) };
  },
  REFLECT: (c) => {
    const [a, n] = [c.vector('Vector'), units(c.vector('Vector_001'))];
    return { Vector: parts((x, y) => x - 2 * y, a, scaled(n, dots(a, n))) };
  },
  REFRACT: (c) => ({ Vector: refracted(c.vector('Vector'), c.vector('Vector_001'), c.number('Scale')) }),
  FACEFORWARD: (c) => ({ Vector: scaled(c.vector('Vector'), each((d) => (d < 0 ? 1 : -1), dots(c.vector('Vector_002'), c.vector('Vector_001')))) }),
  DOT_PRODUCT: (c) => ({ Value: dots(c.vector('Vector'), c.vector('Vector_001')) }),
  DISTANCE: (c) => ({ Value: lengths(parts((a, b) => a - b, c.vector('Vector'), c.vector('Vector_001'))) }),
  LENGTH: (c) => ({ Value: lengths(c.vector('Vector')) }),
  SCALE: (c) => ({ Vector: scaled(c.vector('Vector'), c.number('Scale')) }),
  NORMALIZE: (c) => ({ Vector: units(c.vector('Vector')) })
};

/** How far a value is on its way from one end to the other, with the steps between them */
const WAYS: Record<string, Fn | undefined> = {
  LINEAR: (t) => t,
  STEPPED: (t, steps) => (steps > 0 ? floor(fround(t * (steps + 1))) / steps : 0),
  SMOOTHSTEP: (t) => saturate(t) ** 2 * (3 - 2 * saturate(t)),
  SMOOTHERSTEP: (t) => saturate(t) ** 3 * (saturate(t) * (saturate(t) * 6 - 15) + 10)
};
const between = (x: number, a: number, b: number): number => (a > b ? Math.min(a, Math.max(b, x)) : Math.min(b, Math.max(a, x)));

/** Turns every vector by one matrix, or by a matrix of its own where the turn differs from point to point */
function turned(v: Columns, turn: Mat4 | ((i: number) => Mat4)): Columns {
  if (typeof turn !== 'function') {
    const row = (k: number): Column => {
      const [a, b, c, d] = [at(turn, k), at(turn, k + 1), at(turn, k + 2), at(turn, k + 3)];
      return each((x, y, z) => a * x + b * y + c * z + d, ...v);
    };
    return [row(0), row(4), row(8)];
  }
  const out = empty(v[0].length);
  for (let i = 0; i < v[0].length; i++) {
    const m = turn(i);
    const [x, y, z] = [v[0][i] ?? 0, v[1][i] ?? 0, v[2][i] ?? 0];
    out[0][i] = at(m, 0) * x + at(m, 1) * y + at(m, 2) * z;
    out[1][i] = at(m, 4) * x + at(m, 5) * y + at(m, 6) * z;
    out[2][i] = at(m, 8) * x + at(m, 9) * y + at(m, 10) * z;
  }
  return out;
}
const flipped = (m: Mat4): Mat4 => [at(m, 0), at(m, 4), at(m, 8), 0, at(m, 1), at(m, 5), at(m, 9), 0, at(m, 2), at(m, 6), at(m, 10), 0, 0, 0, 0, 1];
/** The turn an input of Euler angles gives: one for all when nothing is linked to it */
function euler(c: NodeCall, back: boolean): Mat4 | ((i: number) => Mat4) {
  const [x, y, z] = c.vector('Rotation');
  const turn = (i: number): Mat4 => {
    const m = eulerToMat([x[i] ?? 0, y[i] ?? 0, z[i] ?? 0]);
    return back ? flipped(m) : m;
  };
  return c.linked('Rotation') ? turn : turn(0);
}

function mapping(c: NodeCall): Columns {
  const [v, by] = [c.vector('Vector'), c.vector('Scale')];
  const type = String(c.node.props.get('vector_type'));
  if (type === 'TEXTURE') return parts(divide, turned(parts((a, b) => a - b, v, c.vector('Location')), euler(c, true)), by);
  if (type === 'NORMAL') return units(turned(parts(divide, v, by), euler(c, false)));
  const out = turned(parts((a, b) => a * b, v, by), euler(c, false));
  if (type === 'VECTOR') return out;
  if (type !== 'POINT') throw unknown(c.node, 'vector_type');
  return parts((a, b) => a + b, out, c.vector('Location'));
}

/** Turns vectors about an axis by an angle (Rodrigues' formula); without an axis they stay */
function about(v: Columns, axis: Columns, angle: Column): Columns {
  const k = units(axis);
  const [side, along] = [crossed(k, v), dots(k, v)];
  const out = empty(angle.length);
  for (let i = 0; i < angle.length; i++) {
    const still = !k[0][i] && !k[1][i] && !k[2][i];
    const [cos, sin] = still ? [1, 0] : [Math.cos(angle[i] ?? 0), Math.sin(angle[i] ?? 0)];
    const up = (along[i] ?? 0) * (1 - cos);
    out[0][i] = (v[0][i] ?? 0) * cos + (side[0][i] ?? 0) * sin + (k[0][i] ?? 0) * up;
    out[1][i] = (v[1][i] ?? 0) * cos + (side[1][i] ?? 0) * sin + (k[1][i] ?? 0) * up;
    out[2][i] = (v[2][i] ?? 0) * cos + (side[2][i] ?? 0) * sin + (k[2][i] ?? 0) * up;
  }
  return out;
}
function rotate(c: NodeCall): Columns {
  const type = String(c.node.props.get('rotation_type'));
  const back = c.node.props.get('invert') === true;
  const center = c.vector('Center');
  const v = parts((a, b) => a - b, c.vector('Vector'), center);
  const put = (out: Columns): Columns => parts((a, b) => a + b, out, center);
  if (type === 'EULER_XYZ') return put(turned(v, euler(c, back)));
  const angle = each(back ? (a) => -a : (a) => a, c.number('Angle'));
  if (type === 'AXIS_ANGLE') return put(about(v, c.vector('Axis'), angle));
  const k = ['X_AXIS', 'Y_AXIS', 'Z_AXIS'].indexOf(type);
  if (k < 0) throw unknown(c.node, 'rotation_type');
  return put(about(v, [filled(c.n, Number(k === 0)), filled(c.n, Number(k === 1)), filled(c.n, Number(k === 2))], angle));
}

function transform(c: NodeCall): Columns {
  const { props } = c.node;
  const [from, to, type] = [String(props.get('convert_from')), String(props.get('convert_to')), String(props.get('vector_type'))];
  for (const space of [from, to]) if (space !== 'WORLD' && space !== 'OBJECT') throw unsupported(`Baking the node "${c.node.name}" with the space '${space}'`, "A bake has no camera and no light: use 'WORLD' and 'OBJECT'.");
  const v = c.vector('Vector');
  const { world } = c.points.on;
  if (from === to) return v;
  const way = from === 'OBJECT' ? world : invert(world);
  if (type === 'NORMAL') return units(turned(v, normalMatrix(way)));
  return turned(v, type === 'POINT' ? way : way.map((x, i) => (i % 4 === 3 ? 0 : x)));
}

export const MATH_NODES: Record<string, NodeFn> = {
  ShaderNodeValue: ({ n, node }) => ({ Value: filled(n, Number(node.outputValue('Value') ?? 0)) }),
  ShaderNodeCombineXYZ: (c) => ({ Vector: [c.number('X'), c.number('Y'), c.number('Z')] }),
  ShaderNodeSeparateXYZ: (c) => {
    const [X, Y, Z] = c.vector('Vector');
    return { X, Y, Z };
  },
  ShaderNodeMath: (c) => {
    const f = MATH[String(c.node.props.get('operation'))];
    if (!f) throw unknown(c.node, 'operation');
    const value = each(f, c.number('Value'), c.number('Value_001'), c.number('Value_002'));
    return { Value: c.node.props.get('use_clamp') === true ? each(saturate, value) : value };
  },
  ShaderNodeVectorMath: (c) => {
    const operation = String(c.node.props.get('operation'));
    const whole = WHOLE[operation];
    if (whole) return whole(c);
    const f = PARTS[operation];
    if (!f) throw unknown(c.node, 'operation');
    return { Vector: parts(f, c.vector('Vector'), c.vector('Vector_001'), c.vector('Vector_002')) };
  },
  ShaderNodeMapRange: (c): Outputs => {
    const { props } = c.node;
    const type = String(props.get('interpolation_type'));
    const f = WAYS[type];
    if (!f) throw unknown(c.node, 'interpolation_type');
    const clamp = props.get('clamp') === true;
    const range = (v: Column, a: Column, b: Column, to: Column, end: Column, count: Column): Column => {
      const t = each(f, each((x, lo, hi) => divide(x - lo, hi - lo), v, a, b), count);
      return each((x, lo, hi) => lo + x * (hi - lo), t, to, end);
    };
    if (props.get('data_type') === 'FLOAT_VECTOR') {
      const [v, a, b, to, end, count] = [c.vector('Vector'), c.vector('From_Min_FLOAT3'), c.vector('From_Max_FLOAT3'), c.vector('To_Min_FLOAT3'), c.vector('To_Max_FLOAT3'), c.vector('Steps_FLOAT3')];
      const part = (k: 0 | 1 | 2): Column => range(v[k], a[k], b[k], to[k], end[k], count[k]);
      const out: Columns = [part(0), part(1), part(2)];
      return { Vector: clamp ? parts(between, out, to, end) : out };
    }
    const [a, b, to, end] = [c.number('From Min'), c.number('From Max'), c.number('To Min'), c.number('To Max')];
    const out = range(c.number('Value'), a, b, to, end, c.number('Steps'));
    // With no range to come from, a number is zero and a vector the start
    for (let i = 0; i < out.length; i++) if (a[i] === b[i]) out[i] = 0;
    return { Result: clamp ? each(between, out, to, end) : out };
  },
  ShaderNodeClamp: (c) => ({ Result: each(c.node.props.get('clamp_type') === 'RANGE' ? between : (x, lo, hi) => Math.min(Math.max(x, lo), hi), c.number('Value'), c.number('Min'), c.number('Max')) }),
  ShaderNodeMapping: (c) => ({ Vector: mapping(c) }),
  ShaderNodeVectorRotate: (c) => ({ Vector: rotate(c) }),
  ShaderNodeVectorTransform: (c) => ({ Vector: transform(c) }),
  ShaderNodeNormal: (c) => {
    const v = c.node.outputValue('Normal');
    const [x = 0, y = 0, z = 1] = Array.isArray(v) ? v : [];
    const way = units([filled(c.n, x), filled(c.n, y), filled(c.n, z)]);
    return { Normal: way, Dot: () => dots(way, units(c.vector('Normal'))) };
  }
};
