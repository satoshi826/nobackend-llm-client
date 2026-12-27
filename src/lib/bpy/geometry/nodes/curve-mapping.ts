// The nodes that turn values by a curve drawn by hand: Float Curve, RGB Curves, Vector Curves
import { readersOf } from '../../curve-mapping';
import { each } from '../field';
import type { NodeCall, NodeFn } from '../node';

type Fn = (x: number) => number;
/** The curves of a node, as functions; those it has none for change nothing */
function curves({ node }: NodeCall): { of: (i: number) => Fn; limited: Fn } {
  const { mapping } = node;
  const all = mapping ? readersOf(mapping) : [];
  const [, low, , high] = mapping?.clip ?? [];
  return {
    of: (i) => all[i]?.at ?? ((x) => x),
    limited: (y) => (mapping?.useClip && low !== undefined && high !== undefined ? Math.min(high, Math.max(low, y)) : y)
  };
}
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export const CURVE_NODES: Record<string, NodeFn> = {
  ShaderNodeFloatCurve: (c) => {
    const { of, limited } = curves(c);
    const at = of(0);
    // Its result alone is kept in the clipping bounds
    return { Value: each('VALUE', [c.field('Factor'), c.field('Value')], (get, put) => put(0, mix(get(1), limited(at(get(1))), get(0)))) };
  },
  ShaderNodeRGBCurve: (c) => {
    const { of } = curves(c);
    // The curve of all three comes before each one's own
    const [all, ...own] = [of(3), of(0), of(1), of(2)];
    return {
      Color: each('RGBA', [c.field('Fac'), c.field('Color')], (get, put) => {
        own.forEach((at, k) => put(k, mix(get(1, k), at(all(get(1, k))), get(0))));
        // What comes out covers all, however see-through what went in was
        put(3, 1);
      })
    };
  },
  ShaderNodeVectorCurve: (c) => {
    const { of } = curves(c);
    const own = [of(0), of(1), of(2)];
    return { Vector: each('VECTOR', [c.field('Fac'), c.field('Vector')], (get, put) => own.forEach((at, k) => put(k, mix(get(1, k), at(get(1, k)), get(0))))) };
  }
};
