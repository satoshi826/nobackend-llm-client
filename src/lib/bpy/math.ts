// Vectors, matrices and rotations as Blender's mathutils has them: a matrix is 4×4, row-major (m[row * 4 + col]),
// and it multiplies column vectors (m @ v), so a world matrix is parent @ local
export type Vec3 = [number, number, number];
/** The normal of what has none of its own */
export const UP: Vec3 = [0, 0, 1];
/** w, x, y, z, as mathutils.Quaternion orders them */
export type Quat = [number, number, number, number];
export type Mat4 = number[];

/** The number at an index the caller knows is inside the array */
export const at = (a: ArrayLike<number>, i: number): number => a[i] ?? 0;
export function zeros(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(0);
  return out;
}
/** Blender keeps its floats in 32 bits: what is written reads back rounded */
export const f32 = Math.fround;
export const f32v = <T extends number[]>(v: T): T => {
  for (let i = 0; i < v.length; i++) v[i] = f32(at(v, i));
  return v;
};

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.sqrt(dot(a, a));
/** The length up to which a vector counts as zero */
const NO_LENGTH = 3.1622776e-18;
/** a normalized; the zero vector stays zero, as Blender's normalize leaves it */
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > NO_LENGTH ? scale(a, 1 / l) : [0, 0, 0];
};
/** The angle between two vectors, 0 when either is zero */
export const angle = (a: Vec3, b: Vec3): number => {
  const d = dot(normalize(a), normalize(b));
  return Math.acos(Math.max(-1, Math.min(1, d)));
};
/**
 * How much a face's corner between two directions weighs in a vertex's normal: the angle, as closely as Blender takes
 * it, with the cubic of OpenImageIO's fast_acos (up to 0.00005 off)
 */
export const cornerWeight = (a: Vec3, b: Vec3): number => {
  const d = dot32(over32(a), over32(b));
  const m = Math.abs(d) < 1 ? f32(1 - f32(1 - Math.abs(d))) : 1;
  const w = f32(f32(Math.sqrt(f32(1 - m))) * f32(f32(1.5707963267) + f32(m * f32(f32(-0.213300989) + f32(m * f32(f32(0.077980478) + f32(m * f32(-0.02164095))))))));
  return d < 0 ? f32(f32(Math.PI) - w) : w;
};
/** A vector in 32 bits over its length; unit32 gives it times one over its length, which rounds otherwise */
export const over32 = (v: Vec3): Vec3 => {
  const a: Vec3 = [f32(v[0]), f32(v[1]), f32(v[2])];
  const l = f32(Math.sqrt(square(a)));
  return l > NO_LENGTH ? [f32(a[0] / l), f32(a[1] / l), f32(a[2] / l)] : [0, 0, 0];
};

/** 32-bit vectors' dot product */
export const dot32 = (a: Vec3, b: Vec3): number => f32(f32(f32(a[0] * b[0]) + f32(a[1] * b[1])) + f32(a[2] * b[2]));
/** The angle between two 32-bit unit vectors, by the length of what is between them */
export const angle32 = (a: Vec3, b: Vec3): number => {
  const apart = (d: Vec3): number => f32(2 * f32(Math.asin(Math.min(1, f32(f32(Math.sqrt(dot32(d, d))) / 2)))));
  return dot32(a, b) >= 0 ? apart(f32v(sub(a, b))) : f32(f32(Math.PI) - apart(f32v([a[0] + b[0], a[1] + b[1], a[2] + b[2]])));
};
/** The length of a 32-bit vector, squared */
export const square = ([x, y, z]: Vec3): number => f32(f32(f32(x * x) + f32(y * y)) + f32(z * z));
/** 32-bit vectors' difference and cross product */
export const sub32 = (a: Vec3, b: Vec3): Vec3 => [f32(a[0] - b[0]), f32(a[1] - b[1]), f32(a[2] - b[2])];
export const cross32 = (a: Vec3, b: Vec3): Vec3 => [f32(f32(a[1] * b[2]) - f32(a[2] * b[1])), f32(f32(a[2] * b[0]) - f32(a[0] * b[2])), f32(f32(a[0] * b[1]) - f32(a[1] * b[0]))];

/** Newell's sum over a polygon's corners: along its normal, twice its area long */
export function newell(vs: Vec3[]): Vec3 {
  let [x, y, z] = [0, 0, 0];
  let a = vs.at(-1) ?? [0, 0, 0];
  for (const b of vs) {
    x = f32(x + f32(f32(a[1] - b[1]) * f32(a[2] + b[2])));
    y = f32(y + f32(f32(a[2] - b[2]) * f32(a[0] + b[0])));
    z = f32(z + f32(f32(a[0] - b[0]) * f32(a[1] + b[1])));
    a = b;
  }
  return [x, y, z];
}
/** A 32-bit vector at length 1; zero stays zero */
export function unit32(n: Vec3): Vec3 {
  const l = f32(Math.sqrt(square(n)));
  const by = f32(1 / l);
  return l > NO_LENGTH ? [f32(n[0] * by), f32(n[1] * by), f32(n[2] * by)] : [0, 0, 0];
}

/**
 * A polygon's normal: the cross product of a triangle, of a quad's diagonals, or Newell's sum for more corners. In 32
 * bits as Blender has it, for whether two faces meet at more than an angle can come down to the rounding
 */
export function polygonNormal(vs: Vec3[]): Vec3 {
  const [a, b, c, d] = vs;
  if (vs.length === 3 && a && b && c) return unit32(cross32(sub32(a, b), sub32(b, c)));
  return unit32(vs.length === 4 && a && b && c && d ? cross32(sub32(a, c), sub32(b, d)) : newell(vs));
}
/** The length of a 32-bit vector */
export const length32 = (v: Vec3): number => f32(Math.sqrt(square(v)));
export function polygonArea(vs: Vec3[]): number {
  const [a, b, c] = vs;
  return length32(vs.length === 3 && a && b && c ? cross32(sub32(a, b), sub32(b, c)) : newell(vs)) / 2;
}
/** 32-bit vectors added up, each times the same factor */
export const sum32 = (vs: Vec3[], part: number): Vec3 => vs.reduce<Vec3>((c, v) => [f32(c[0] + f32(v[0] * part)), f32(c[1] + f32(v[1] * part)), f32(c[2] + f32(v[2] * part))], [0, 0, 0]);
/** The mean of a polygon's corners */
export const polygonCenter = (vs: Vec3[]): Vec3 => (vs.length === 3 ? f32v(scale(sum32(vs, 1), 1 / 3)) : sum32(vs, f32(1 / vs.length)));

export const identity = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** In 32 bits at each step, and the terms added two by two, as Blender does it; so are the points and matrices below */
export function mul(a: Mat4, b: Mat4): Mat4 {
  const m: Mat4 = [];
  for (let r = 0; r < 16; r += 4) {
    const [x, y, z, w] = [a[r] ?? 0, a[r + 1] ?? 0, a[r + 2] ?? 0, a[r + 3] ?? 0];
    // From 0, so that no element is -0
    for (let c = 0; c < 4; c++) m.push(0 + f32(f32(f32(x * (b[c] ?? 0)) + f32(y * (b[4 + c] ?? 0))) + f32(f32(z * (b[8 + c] ?? 0)) + f32(w * (b[12 + c] ?? 0)))));
  }
  return m;
}

export const transformPoint = (m: Mat4, [x, y, z]: Vec3): Vec3 => [
  f32(f32(f32(f32((m[0] ?? 0) * x) + f32((m[1] ?? 0) * y)) + f32((m[2] ?? 0) * z)) + (m[3] ?? 0)),
  f32(f32(f32(f32((m[4] ?? 0) * x) + f32((m[5] ?? 0) * y)) + f32((m[6] ?? 0) * z)) + (m[7] ?? 0)),
  f32(f32(f32(f32((m[8] ?? 0) * x) + f32((m[9] ?? 0) * y)) + f32((m[10] ?? 0) * z)) + (m[11] ?? 0))
];
export const transformDir = (m: Mat4, [x, y, z]: Vec3): Vec3 => [
  (m[0] ?? 0) * x + (m[1] ?? 0) * y + (m[2] ?? 0) * z,
  (m[4] ?? 0) * x + (m[5] ?? 0) * y + (m[6] ?? 0) * z,
  (m[8] ?? 0) * x + (m[9] ?? 0) * y + (m[10] ?? 0) * z
];

export const translation = (v: Vec3): Mat4 => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2], 0, 0, 0, 1];
export const scaling = (v: Vec3): Mat4 => [v[0], 0, 0, 0, 0, v[1], 0, 0, 0, 0, v[2], 0, 0, 0, 0, 1];

/** The axes in the sequence an order such as 'XYZ' turns about them */
const axesOf = (order: string): number[] => Array.from(order, (axis) => 'XYZ'.indexOf(axis));

/** The rotation of an Euler angle in one of Blender's orders: 'XYZ' rotates about X first */
export function eulerToMat(e: Vec3, order = 'XYZ'): Mat4 {
  const m = identity();
  for (const axis of axesOf(order)) {
    const [cos, sin] = [Math.cos(at(e, axis)), Math.sin(at(e, axis))];
    // A turn about one axis mixes the rows of the two others
    const [p, q] = [((axis + 1) % 3) * 4, ((axis + 2) % 3) * 4];
    for (let c = 0; c < 3; c++) {
      const [u, v] = [at(m, p + c), at(m, q + c)];
      m[p + c] = cos * u - sin * v;
      m[q + c] = sin * u + cos * v;
    }
  }
  return f32v(m);
}

/** The unit quaternion of an Euler angle in one of Blender's orders */
export function eulerToQuat(e: Vec3, order = 'XYZ'): Quat {
  let q: Quat = [1, 0, 0, 0];
  for (const axis of axesOf(order)) {
    const half = at(e, axis) / 2;
    const turn: Quat = [Math.cos(half), 0, 0, 0];
    turn[axis + 1] = Math.sin(half);
    q = mulQuat(turn, q);
  }
  return q;
}

/** The length of a 32-bit quaternion, squared */
const squareQuat = (q: Quat): number => f32(square([q[0], q[1], q[2]]) + f32(q[3] * q[3]));
/** normalizeQuat in 32 bits at each step: it gives another last bit, which matrices show */
const unitQuat32 = (q: Quat): Quat => {
  const l = f32(Math.sqrt(squareQuat(q)));
  const by = f32(1 / l);
  return l > NO_LENGTH ? f32v([q[0] * by, q[1] * by, q[2] * by, q[3] * by]) : [1, 0, 0, 0];
};

/** The rotation matrix of a quaternion of any length, in 32 bits */
export function quatToMat(q: Quat): Mat4 {
  const [w, x, y, z] = unitQuat32(q);
  return f32v([
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 0,
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 0,
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1
  ]);
}

/** The rotation about an axis of any length by Rodrigues' formula, in 32 bits at each step: through a quaternion the last bits are others */
export function axisAngleToMat(axis: Vec3, angle: number): Mat4 {
  const [x, y, z] = unit32(axis);
  const [cos, sin] = [f32(Math.cos(angle)), f32(Math.sin(angle))];
  const rest = f32(1 - cos);
  const both = (a: number, b: number): number => f32(f32(a * b) * rest);
  const [sx, sy, sz] = [f32(x * sin), f32(y * sin), f32(z * sin)];
  return f32v([
    both(x, x) + cos, both(x, y) - sz, both(x, z) + sy, 0,
    both(x, y) + sz, both(y, y) + cos, both(y, z) - sx, 0,
    both(x, z) - sy, both(y, z) + sx, both(z, z) + cos, 0,
    0, 0, 0, 1
  ]);
}

/** The turn of b, then that of a */
export const mulQuat = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]
];
export const normalizeQuat = (q: Quat): Quat => {
  const l = Math.hypot(...q);
  return l > NO_LENGTH ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [1, 0, 0, 0];
};

export const axisAngleToQuat = (axis: Vec3, a: number): Quat => {
  const n = normalize(axis);
  const s = Math.sin(a / 2);
  return [Math.cos(a / 2), n[0] * s, n[1] * s, n[2] * s];
};

/** The rotation a share of the way from one to another; it is the first for 0 and the second for 1 */
export function slerp(a: Quat, b: Quat, t: number): Quat {
  const cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const angle = Math.acos(Math.min(1, Math.abs(cos)));
  const [wa, wb] = angle < 1e-6 || t === 0 || t === 1 ? [1 - t, t] : [Math.sin((1 - t) * angle) / Math.sin(angle), Math.sin(t * angle) / Math.sin(angle)];
  const mix = (x: number, y: number) => wa * x + (cos < 0 ? -wb : wb) * y;
  return [mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2]), mix(a[3], b[3])];
}

/** How far from 1 the squared length of a matrix's quaternion may be: more comes of axes that are not at right angles */
const NEARLY_UNIT = 0.0006;

/** The unit quaternion of a rotation matrix with unit axes, its first part not negative */
export function matToQuat(m: Mat4): Quat {
  const [xx, yy, zz] = [at(m, 0), at(m, 5), at(m, 10)];
  // The matrix has the products of the parts, two by two. All are divided by one part that is never small (Mike Day's choice)
  const k = zz < 0 ? (xx > yy ? 1 : 2) : xx < -yy ? 3 : 0;
  const squared = [xx, yy, zz].reduce((sum, v, i) => f32(sum + (k === 0 || k === i + 1 ? v : -v)), 1);
  const withW = [at(m, 9) - at(m, 6), at(m, 2) - at(m, 8), at(m, 4) - at(m, 1)];
  const products = k === 0 ? [0, ...withW] : [at(withW, k - 1), ...[0, 1, 2].map((i) => at(m, (k - 1) * 4 + i) + at(m, i * 4 + k - 1))];
  const four = f32(2 * f32(Math.sqrt(squared))) * (at(products, 0) < 0 ? -1 : 1);
  const by = f32(1 / four);
  const part = (i: number): number => (i === k ? four / 4 : f32(f32(at(products, i)) * by));
  const q: Quat = [part(0), part(1), part(2), part(3)];
  return Math.abs(squareQuat(q) - 1) > NEARLY_UNIT ? unitQuat32(q) : q;
}

/** A matrix's columns' lengths, negated all three when it mirrors */
function columnScale(m: Mat4): Vec3 {
  const s: Vec3 = [columnLength(m, 0), columnLength(m, 1), columnLength(m, 2)];
  return det3(m) < 0 ? [-s[0], -s[1], -s[2]] : s;
}

export const det3 = (m: Mat4): number =>
  at(m, 0) * (at(m, 5) * at(m, 10) - at(m, 6) * at(m, 9)) - at(m, 1) * (at(m, 4) * at(m, 10) - at(m, 6) * at(m, 8)) + at(m, 2) * (at(m, 4) * at(m, 9) - at(m, 5) * at(m, 8));

/** Matrix.decompose(): translation, rotation and scale */
export function decompose(m: Mat4): { t: Vec3; r: Quat; s: Vec3 } {
  const s = columnScale(m);
  const rot = identity();
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) rot[r * 4 + c] = at(s, c) === 0 ? 0 : at(m, r * 4 + c) / at(s, c);
  return { t: [at(m, 3), at(m, 7), at(m, 11)], r: matToQuat(rot), s };
}

/** The cosine of the middle angle up to which the two others turn about the same axis: only the first is told then */
const ONE_AXIS = 3.75e-5;

/** The Euler angles of a rotation matrix in an order: of the two sets that give the turn, the one that turns less in all */
export function matToEuler(m: Mat4, order = 'XYZ'): Vec3 {
  const [i = 0, j = 1, k = 2] = axesOf(order);
  // A column without a length stays zero, as in Blender
  const over = [0, 1, 2].map((c) => columnLength(m, c)).map((l) => (l > NO_LENGTH ? f32(1 / l) : 0));
  const cell = (r: number, c: number): number => f32(at(m, r * 4 + c) * at(over, c));
  const level = f32(Math.hypot(cell(i, i), cell(j, i)));
  const angles = (side: number): number[] => [
    Math.atan2(side * cell(k, j), side * cell(k, k)),
    Math.atan2(-cell(k, i), side * level),
    Math.atan2(side * cell(j, i), side * cell(i, i))
  ];
  const all = (set: number[]): number => set.reduce((sum, a) => sum + Math.abs(a), 0);
  const [near, far] = level > ONE_AXIS ? [angles(1), angles(-1)] : [[Math.atan2(-cell(j, k), cell(j, j)), Math.atan2(-cell(k, i), level), 0]];
  const least = far && all(far) < all(near) ? far : near;
  // The axes of the other three orders are left-handed: the same matrix with the angles the other way
  const hand = (i + 1) % 3 === j ? 1 : -1;
  const e: Vec3 = [0, 0, 0];
  [i, j, k].forEach((axis, n) => (e[axis] = f32(hand * at(least, n))));
  return e;
}

/** The length of a column in 32 bits */
const columnLength = (m: Mat4, c: number): number => {
  const [x, y, z] = [at(m, c), at(m, 4 + c), at(m, 8 + c)];
  return f32(Math.sqrt(f32(f32(f32(x * x) + f32(y * y)) + f32(z * z))));
};

export function invert(m: Mat4): Mat4 {
  const inv = Array.from({ length: 16 }, () => 0);
  const a = (i: number) => m[i] ?? 0;
  inv[0] = a(5) * a(10) * a(15) - a(5) * a(11) * a(14) - a(9) * a(6) * a(15) + a(9) * a(7) * a(14) + a(13) * a(6) * a(11) - a(13) * a(7) * a(10);
  inv[4] = -a(4) * a(10) * a(15) + a(4) * a(11) * a(14) + a(8) * a(6) * a(15) - a(8) * a(7) * a(14) - a(12) * a(6) * a(11) + a(12) * a(7) * a(10);
  inv[8] = a(4) * a(9) * a(15) - a(4) * a(11) * a(13) - a(8) * a(5) * a(15) + a(8) * a(7) * a(13) + a(12) * a(5) * a(11) - a(12) * a(7) * a(9);
  inv[12] = -a(4) * a(9) * a(14) + a(4) * a(10) * a(13) + a(8) * a(5) * a(14) - a(8) * a(6) * a(13) - a(12) * a(5) * a(10) + a(12) * a(6) * a(9);
  inv[1] = -a(1) * a(10) * a(15) + a(1) * a(11) * a(14) + a(9) * a(2) * a(15) - a(9) * a(3) * a(14) - a(13) * a(2) * a(11) + a(13) * a(3) * a(10);
  inv[5] = a(0) * a(10) * a(15) - a(0) * a(11) * a(14) - a(8) * a(2) * a(15) + a(8) * a(3) * a(14) + a(12) * a(2) * a(11) - a(12) * a(3) * a(10);
  inv[9] = -a(0) * a(9) * a(15) + a(0) * a(11) * a(13) + a(8) * a(1) * a(15) - a(8) * a(3) * a(13) - a(12) * a(1) * a(11) + a(12) * a(3) * a(9);
  inv[13] = a(0) * a(9) * a(14) - a(0) * a(10) * a(13) - a(8) * a(1) * a(14) + a(8) * a(2) * a(13) + a(12) * a(1) * a(10) - a(12) * a(2) * a(9);
  inv[2] = a(1) * a(6) * a(15) - a(1) * a(7) * a(14) - a(5) * a(2) * a(15) + a(5) * a(3) * a(14) + a(13) * a(2) * a(7) - a(13) * a(3) * a(6);
  inv[6] = -a(0) * a(6) * a(15) + a(0) * a(7) * a(14) + a(4) * a(2) * a(15) - a(4) * a(3) * a(14) - a(12) * a(2) * a(7) + a(12) * a(3) * a(6);
  inv[10] = a(0) * a(5) * a(15) - a(0) * a(7) * a(13) - a(4) * a(1) * a(15) + a(4) * a(3) * a(13) + a(12) * a(1) * a(7) - a(12) * a(3) * a(5);
  inv[14] = -a(0) * a(5) * a(14) + a(0) * a(6) * a(13) + a(4) * a(1) * a(14) - a(4) * a(2) * a(13) - a(12) * a(1) * a(6) + a(12) * a(2) * a(5);
  inv[3] = -a(1) * a(6) * a(11) + a(1) * a(7) * a(10) + a(5) * a(2) * a(11) - a(5) * a(3) * a(10) - a(9) * a(2) * a(7) + a(9) * a(3) * a(6);
  inv[7] = a(0) * a(6) * a(11) - a(0) * a(7) * a(10) - a(4) * a(2) * a(11) + a(4) * a(3) * a(10) + a(8) * a(2) * a(7) - a(8) * a(3) * a(6);
  inv[11] = -a(0) * a(5) * a(11) + a(0) * a(7) * a(9) + a(4) * a(1) * a(11) - a(4) * a(3) * a(9) - a(8) * a(1) * a(7) + a(8) * a(3) * a(5);
  inv[15] = a(0) * a(5) * a(10) - a(0) * a(6) * a(9) - a(4) * a(1) * a(10) + a(4) * a(2) * a(9) + a(8) * a(1) * a(6) - a(8) * a(2) * a(5);
  const det = a(0) * at(inv, 0) + a(1) * at(inv, 4) + a(2) * at(inv, 8) + a(3) * at(inv, 12);
  if (det === 0) return identity();
  return inv.map((v) => v / det);
}

/** The normal matrix of a transform: its inverse transposed, for directions that stay perpendicular to surfaces */
export function normalMatrix(m: Mat4): Mat4 {
  const i = invert(m);
  return [at(i, 0), at(i, 4), at(i, 8), 0, at(i, 1), at(i, 5), at(i, 9), 0, at(i, 2), at(i, 6), at(i, 10), 0, 0, 0, 0, 1];
}

// The axes of a matrix, by themselves ----------------------------------------------------------------------------------

export const column = (m: Mat4, k: number): Vec3 => [at(m, k), at(m, 4 + k), at(m, 8 + k)];
export const fromColumns = (x: Vec3, y: Vec3, z: Vec3, p: Vec3): Mat4 => [x[0], y[0], z[0], p[0], x[1], y[1], z[1], p[1], x[2], y[2], z[2], p[2], 0, 0, 0, 1];
export const sizes = (m: Mat4): Vec3 => [length(column(m, 0)), length(column(m, 1)), length(column(m, 2))];
/** Its rotation alone */
export const turnOf = (m: Mat4): Mat4 => fromColumns(normalize(column(m, 0)), normalize(column(m, 1)), normalize(column(m, 2)), [0, 0, 0]);
/** What of a direction is across another, at length 1 */
export const across = (v: Vec3, along: Vec3): Vec3 => normalize(sub(v, scale(along, dot(v, along))));
/** The rotation of a matrix whose axes are not at right angles: Y stays, and the others give way as much */
export function upright(m: Mat4): Mat4 {
  const y = normalize(column(m, 1));
  const [x, z] = [across(column(m, 0), y), across(column(m, 2), y)];
  const [half, rest] = [normalize(add(x, z)), normalize(sub(x, z))];
  return fromColumns(scale(add(half, rest), Math.SQRT1_2), y, scale(sub(half, rest), Math.SQRT1_2), [0, 0, 0]);
}

/** A space that places are told in, as a place in the world goes into it and comes out */
export interface Space {
  /** Where it is, and its axes */
  at: Mat4;
  into(world: Mat4): Mat4;
  out(local: Mat4): Mat4;
}
export const spaceAt = (at: Mat4): Space => ({ at, into: (world) => mul(invert(at), world), out: (local) => mul(at, local) });
