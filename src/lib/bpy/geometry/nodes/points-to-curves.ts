// Points to Curves: a curve through the points of each group
import { unsupported } from '../../scene';
import { ctxOf, pick } from '../field';
import { fits } from '../known';
import type { NodeCall, NodeFn } from '../node';
import { CURVE_TYPES, Curves, type Attrs, type Cloud } from '../set';
import { everywhere, taken } from './util';

function curvesOf(c: NodeCall, points: Cloud): Curves {
  const ctx = ctxOf({ k: 'POINTCLOUD', points }, 'POINT');
  const [group, weight] = [c.field('Curve Group ID').at(ctx), c.field('Weight').at(ctx)];
  const odd = weight.a.filter(Number.isNaN).length;
  if (odd && odd < weight.a.length) throw unsupported('Points to Curves with a Weight that is not a number at some of the points', 'Give each point a number.');
  // Curves in the order their groups come first, each one's points by weight, else as they were
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ctx.n; i++) {
    const own = groups.get(pick(group, i));
    if (own) own.push(i);
    else groups.set(pick(group, i), [i]);
  }
  const order: number[] = [];
  const offsets = [0];
  for (const own of groups.values()) {
    for (const p of own.toSorted((a, b) => pick(weight, a) - pick(weight, b))) order.push(p);
    offsets.push(order.length);
  }
  const attrs: Attrs = new Map([...taken(points.attrs, 'POINT', order)].filter(([name, a]) => fits('CURVE', name, a, 'POINT')));
  attrs.set('curve_type', { t: 'INT', domain: 'CURVE', a: new Int32Array(groups.size).fill(CURVE_TYPES.indexOf('POLY')), as: 'INT8' });
  return new Curves(Int32Array.from(offsets), attrs);
}

export const POINTS_TO_CURVES: Record<string, NodeFn> = {
  // Only points: meshes and curves go
  GeometryNodePointsToCurves: (c) => ({
    Curves: () => everywhere(c, c.geo('Points'), (g) => g.with({ mesh: undefined, points: undefined, curves: g.points?.n ? curvesOf(c, g.points) : undefined }))
  })
};
