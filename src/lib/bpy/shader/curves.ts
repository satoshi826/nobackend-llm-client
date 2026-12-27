// The nodes that turn values by curves drawn by hand. A render reads them in its own way: one table for each channel, and
// beyond it the line of the table's last two values; the clipping bounds do not hold what a Float Curve gives
import { readersOf, STEPS, type CurveReader } from '../curve-mapping';
import { each } from './math';
import type { NodeCall, NodeFn } from './node';
import type { Column, Columns } from './points';

const { abs, floor, max, min } = Math;

/** The node's values turned by its curves, the first by the first. Where there is a fourth, each goes through that before */
function turned({ node: { mapping } }: NodeCall, values: Column[], share: Column): Column[] {
  if (!mapping) return values;
  const curves = readersOf(mapping);
  const from = min(...curves.map((c) => c.from));
  const to = max(...curves.map((c) => c.to));
  const before = curves[3]?.at ?? ((x: number) => x);
  const turn = (v: Column, { at }: CurveReader): Column => {
    const table = Float32Array.from({ length: STEPS + 1 }, (_, k) => at(before(from + ((to - from) * k) / STEPS)));
    const read = (x: number): number => {
      const p = ((x - from) / (to - from)) * STEPS;
      const inside = min(STEPS, max(0, p));
      const i = min(STEPS - 1, floor(inside));
      const [a = 0, b = 0] = [table[i], table[i + 1]];
      const y = a + (b - a) * (inside - i);
      return p === inside || mapping.extend === 'HORIZONTAL' ? y : y + (p < 0 ? a - b : b - a) * abs(p - inside);
    };
    return each((x, t) => x + (read(x) - x) * t, v, share);
  };
  return values.map((v, k) => (curves[k] ? turn(v, curves[k]) : v));
}
const three = (c: NodeCall, id: string): Columns => {
  const [x, y, z] = c.vector(id);
  const [a = x, b = y, d = z] = turned(c, [x, y, z], c.number('Fac'));
  return [a, b, d];
};

export const CURVE_NODES: Record<string, NodeFn> = {
  ShaderNodeFloatCurve: (c) => {
    const x = c.number('Value');
    return { Value: turned(c, [x], c.number('Factor'))[0] ?? x };
  },
  ShaderNodeRGBCurve: (c) => ({ Color: three(c, 'Color') }),
  ShaderNodeVectorCurve: (c) => ({ Vector: three(c, 'Vector') })
};
