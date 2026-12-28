// The nodes that put colors and matrices together and take them apart, turn axes into a rotation, and pick by a menu
import { at, cross, det3, f32v, identity, invert, matToQuat, mul, normalize, scale, transformDir, transformPoint, type Mat4, type Vec3 } from '../../math';
import { unsupported } from '../../scene';
import { each, type Field, type Get } from '../field';
import type { NodeCall, NodeFn } from '../node';
import type { Kind } from '../set';
import { switched } from './fn';

const vec = (get: Get, j: number): Vec3 => [get(j, 0), get(j, 1), get(j, 2)];
const mat = (get: Get, j: number): Mat4 => Array.from({ length: 16 }, (_, k) => get(j, k));
/** A field worked out from others whose value is a row of numbers */
const rows = (t: Kind, inputs: Field[], fn: (get: Get) => number[]): Field => each(t, inputs, (get, put) => fn(get).forEach((x, k) => put(k, x)));

/** The full color of a hue: each of red, green and blue is whole up to a sixth of the wheel from its own place, and gone from a third on; past the wheel's ends the color is that of the end */
function pureOf(hue: number): number[] {
  const h = saturate(hue);
  return [0, 1 / 3, 2 / 3].map((own) => {
    const away = Math.abs(h - own);
    return saturate(2 - 6 * Math.min(away, 1 - away));
  });
}
const saturate = (x: number): number => Math.max(0, Math.min(1, x));
const FROM: Record<string, ((x: Vec3) => number[]) | undefined> = {
  RGB: (x) => x,
  HSV: ([h, s, v]) => pureOf(h).map((x) => v * (1 - s * (1 - x))),
  // The spread of the three is the widest at half the lightness
  HSL: ([h, s, l]) => pureOf(h).map((x) => l + s * (1 - Math.abs(2 * l - 1)) * (x - 0.5))
};
/** Where on the wheel a color is, its largest and its smallest part */
function onWheel(rgb: Vec3): Vec3 {
  const [most, least] = [Math.max(...rgb), Math.min(...rgb)];
  const [r, g, b] = rgb.map((x) => (x - least) / (most - least || 1));
  const h = most === least || r === undefined || g === undefined || b === undefined ? 0 : r === 1 ? (g - b) / 6 : g === 1 ? (2 + b - r) / 6 : (4 + r - g) / 6;
  return [h < 0 ? h + 1 : h, most, least];
}
const TO: Record<string, ((x: Vec3) => number[]) | undefined> = {
  RGB: (x) => x,
  HSV: (rgb) => {
    const [h, most, least] = onWheel(rgb);
    return [h, most ? (most - least) / most : 0, most];
  },
  HSL: (rgb) => {
    const [h, most, least] = onWheel(rgb);
    const whole = most + least;
    // Of a color over 1 the lightness ends at 1, and the saturation can be any number, as in Blender
    return [h, most === least ? 0 : (most - least) / (whole > 1 ? 2 - whole : whole), Math.min(1, whole / 2)];
  }
};
const modeOf = (c: NodeCall, modes: typeof FROM): ((x: Vec3) => number[]) => {
  const f = modes[c.prop('mode')];
  if (!f) throw unsupported(`The geometry node "${c.node.name}" with mode = '${c.prop('mode')}'`, 'Use RGB, HSV or HSL.');
  return f;
};

/** A direction across another, which Blender takes where only one is given */
const across = ([x, y, z]: Vec3): Vec3 => (x || y ? normalize([-y, x, 0]) : [z < 0 ? 1 : -1, 0, 0]);
/** The rotation whose one axis looks along a vector and whose second is as near another as it can be */
function fromAxes(first: Vec3, second: Vec3, i: number, j: number): number[] {
  const [p, s] = [f32v(normalize(first)), f32v(normalize(second))];
  const [hasP, hasS] = [p.some(Boolean), s.some(Boolean)];
  if (!hasP && !hasS) return [1, 0, 0, 0];
  const main = hasP ? p : across(s);
  const side = hasS ? s : across(p);
  const third = cross(main, side);
  const up = third.some(Boolean) ? normalize(third) : across(main);
  const m = identity();
  const column = (k: number, v: Vec3): void => v.forEach((x, r) => (m[r * 4 + k] = x));
  column(i, main);
  column(j, cross(up, main));
  // X, Y and Z in turn are right-handed; the other way round the third axis points back
  column(3 - i - j, (j - i + 3) % 3 === 1 ? up : scale(up, -1));
  return matToQuat(m);
}

/** The places of a matrix's numbers by its columns, as the sockets go */
const BY_COLUMN = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
const transposed = (m: Mat4): Mat4 => BY_COLUMN.map((i) => at(m, i));
const det4 = (m: Mat4): number => {
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    // The three rows below the first without column k
    const rest = [1, 2, 3].flatMap((r) => [...[0, 1, 2, 3].filter((x) => x !== k).map((x) => at(m, r * 4 + x)), 0]);
    sum += (k % 2 ? -1 : 1) * at(m, k) * det3(rest);
  }
  return sum;
};

const matrixNode = (fn: (m: Mat4) => Mat4): NodeFn => (c) => ({ Matrix: rows('MATRIX', [c.field('Matrix')], (get) => fn(mat(get, 0))) });

export const VALUE_NODES: Record<string, NodeFn> = {
  FunctionNodeCombineColor: (c) => {
    const f = modeOf(c, FROM);
    return { Color: rows('RGBA', [c.field('Red'), c.field('Green'), c.field('Blue'), c.field('Alpha')], (get) => [...f([get(0), get(1), get(2)]), get(3)]) };
  },
  FunctionNodeSeparateColor: (c) => {
    const f = modeOf(c, TO);
    const parts = rows('RGBA', [c.field('Color')], (get) => [...f(vec(get, 0)), get(0, 3)]);
    return Object.fromEntries(c.node.kind.outputs.map((o, k) => [o.id, each('VALUE', [parts], (get, put) => put(0, get(0, k)))]));
  },
  FunctionNodeAxesToRotation: (c) => {
    const [i, j] = [c.prop('primary_axis'), c.prop('secondary_axis')].map((a) => 'XYZ'.indexOf(a));
    if (i === undefined || j === undefined || i === j) throw unsupported('The geometry node Axes to Rotation with one axis for both', 'Set another secondary_axis.');
    return { Rotation: rows('ROTATION', [c.field('Primary Axis'), c.field('Secondary Axis')], (get) => fromAxes(vec(get, 0), vec(get, 1), i, j)) };
  },
  FunctionNodeCombineMatrix: (c) => {
    const parts = c.node.kind.inputs.map((s) => c.field(s.id));
    return { Matrix: rows('MATRIX', parts, (get) => transposed(parts.map((_, k) => get(k)))) };
  },
  FunctionNodeSeparateMatrix: (c) => Object.fromEntries(c.node.kind.outputs.map((o, i) => [o.id, each('VALUE', [c.field('Matrix')], (get, put) => put(0, get(0, at(BY_COLUMN, i))))])),
  FunctionNodeMatrixMultiply: (c) => ({ Matrix: rows('MATRIX', [c.field('Matrix'), c.field('Matrix_001')], (get) => mul(mat(get, 0), mat(get, 1))) }),
  FunctionNodeInvertMatrix: (c) => ({
    ...matrixNode((m) => invert(m))(c),
    Invertible: each('BOOLEAN', [c.field('Matrix')], (get, put) => put(0, Number(Math.abs(det4(mat(get, 0))) > 1e-8)))
  }),
  FunctionNodeTransposeMatrix: matrixNode(transposed),
  FunctionNodeMatrixDeterminant: (c) => ({ Determinant: each('VALUE', [c.field('Matrix')], (get, put) => put(0, det4(mat(get, 0)))) }),
  FunctionNodeTransformPoint: (c) => ({ Vector: rows('VECTOR', [c.field('Vector'), c.field('Transform')], (get) => transformPoint(mat(get, 1), vec(get, 0))) }),
  FunctionNodeTransformDirection: (c) => ({ Direction: rows('VECTOR', [c.field('Direction'), c.field('Transform')], (get) => transformDir(mat(get, 1), vec(get, 0))) }),
  FunctionNodeProjectPoint: (c) => ({
    Vector: rows('VECTOR', [c.field('Vector'), c.field('Transform')], (get) => {
      const [m, v] = [mat(get, 1), vec(get, 0)];
      const w = Math.abs(at(m, 12) * v[0] + at(m, 13) * v[1] + at(m, 14) * v[2] + at(m, 15));
      return scale(transformPoint(m, v), w ? 1 / w : 0);
    })
  }),
  GeometryNodeMenuSwitch: (c) => {
    const items = c.node.kind.inputs.filter((s) => s.id.startsWith('Item_')).map((s) => s.id);
    const numbers = items.map((id) => Number(id.slice(5)));
    // The place of the item with the menu's number, -1 where that has gone
    const place = each('INT', [c.field('Menu')], (get, put) => put(0, numbers.indexOf(get(0))));
    return { Output: switched(c, place, items, c.prop('data_type')), ...Object.fromEntries(items.map((id, i) => [id, each('BOOLEAN', [place], (get, put) => put(0, Number(get(0) === i)))])) };
  }
};
