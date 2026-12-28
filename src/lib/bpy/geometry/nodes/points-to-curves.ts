// Points to Curves: a curve through the points of each group
import { unsupported } from '../../scene';
import { ctxOf, pick } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { CURVE_TYPES, Curves, type Attr, type Attrs, type Cloud, type Kind } from '../set';
import { everywhere, taken } from './util';

/** The attributes Blender knows on curves: those of points with their one type, and those of whole curves, which no point gives */
const KNOWN: Record<string, [Kind, Attr['as']?] | 'CURVE' | undefined> = {
  position: ['VECTOR'], radius: ['VALUE'], tilt: ['VALUE'], nurbs_weight: ['VALUE'], custom_normal: ['VECTOR'],
  handle_left: ['VECTOR'], handle_right: ['VECTOR'], handle_type_left: ['INT', 'INT8'], handle_type_right: ['INT', 'INT8'],
  curve_type: 'CURVE', cyclic: 'CURVE', resolution: 'CURVE', nurbs_order: 'CURVE', knots_mode: 'CURVE', normal_mode: 'CURVE', material_index: 'CURVE'
};
/** Whether curves take a point's attribute: one of a known name only as it is known */
function goes([name, { t, as }]: [string, Attr]): boolean {
  const known = KNOWN[name];
  return !known || (known !== 'CURVE' && known[0] === t && known[1] === (as === 'GROUP' ? undefined : as));
}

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
  const attrs: Attrs = new Map([...taken(points.attrs, 'POINT', order)].filter(goes));
  attrs.set('curve_type', { t: 'INT', domain: 'CURVE', a: new Int32Array(groups.size).fill(CURVE_TYPES.indexOf('POLY')), as: 'INT8' });
  return new Curves(Int32Array.from(offsets), attrs);
}

export const POINTS_TO_CURVES: Record<string, NodeFn> = {
  // Only points: meshes and curves go
  GeometryNodePointsToCurves: (c) => ({
    Curves: () => everywhere(c, c.geo('Points'), (g) => g.with({ mesh: undefined, points: undefined, curves: g.points?.n ? curvesOf(c, g.points) : undefined }))
  })
};
