// The scene's objects as geometry: a mesh object's mesh, a curve object's splines
import { at } from '../math';
import type { MeshData } from '../mesh';
import { Curve, Mesh, TextCurve, type Material, type Obj } from '../scene';
import { CURVE_TYPES, Curves, Geo, meshIn, type Attrs } from './set';

/** A curve object's splines as curves: a Bézier's handles, a NURBS's weights and order, and how finely each is drawn */
export function curvesIn(c: Curve): Curves {
  const offsets = [0];
  const co: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  const radius: number[] = [];
  const tilt: number[] = [];
  const weight: number[] = [];
  const types: number[] = [];
  const cyclic: number[] = [];
  const resolution: number[] = [];
  const order: number[] = [];
  const knots: number[] = [];
  const kinds: [number[], number[]] = [[], []];
  const HANDLES = ['FREE', 'AUTO', 'VECTOR', 'ALIGNED'];
  for (const s of c.splines) {
    if (s.type === 'BEZIER') {
      for (const p of s.bezierPoints) {
        co.push(...p.co);
        left.push(...p.handleLeft);
        right.push(...p.handleRight);
        radius.push(p.radius);
        tilt.push(p.tilt);
        weight.push(1);
        kinds[0].push(HANDLES.indexOf(p.handleLeftType));
        kinds[1].push(HANDLES.indexOf(p.handleRightType));
      }
    } else {
      for (const p of s.points) {
        co.push(p.co[0], p.co[1], p.co[2]);
        left.push(0, 0, 0);
        right.push(0, 0, 0);
        radius.push(p.radius);
        tilt.push(p.tilt);
        weight.push(p.co[3]);
        kinds[0].push(0);
        kinds[1].push(0);
      }
    }
    offsets.push(radius.length);
    types.push(CURVE_TYPES.indexOf(s.type));
    cyclic.push(Number(s.useCyclicU));
    resolution.push(s.resolutionU);
    order.push(s.orderU);
    knots.push(Number(s.useEndpointU) + 2 * Number(s.useBezierU));
  }
  const attrs: Attrs = new Map([
    ['position', { t: 'VECTOR', domain: 'POINT', a: Float32Array.from(co) }],
    ['radius', { t: 'VALUE', domain: 'POINT', a: Float32Array.from(radius) }],
    ['tilt', { t: 'VALUE', domain: 'POINT', a: Float32Array.from(tilt) }],
    ['curve_type', { t: 'INT', domain: 'CURVE', a: Int32Array.from(types), as: 'INT8' }],
    ['cyclic', { t: 'BOOLEAN', domain: 'CURVE', a: Uint8Array.from(cyclic) }],
    ['resolution', { t: 'INT', domain: 'CURVE', a: Int32Array.from(resolution) }]
  ]);
  if (c.splines.some((s) => s.type === 'BEZIER')) {
    attrs.set('handle_left', { t: 'VECTOR', domain: 'POINT', a: Float32Array.from(left) });
    attrs.set('handle_right', { t: 'VECTOR', domain: 'POINT', a: Float32Array.from(right) });
    attrs.set('handle_type_left', { t: 'INT', domain: 'POINT', a: Int32Array.from(kinds[0]), as: 'INT8' });
    attrs.set('handle_type_right', { t: 'INT', domain: 'POINT', a: Int32Array.from(kinds[1]), as: 'INT8' });
  }
  if (c.splines.some((s) => s.type === 'NURBS')) {
    attrs.set('nurbs_weight', { t: 'VALUE', domain: 'POINT', a: Float32Array.from(weight) });
    attrs.set('nurbs_order', { t: 'INT', domain: 'CURVE', a: Int32Array.from(order), as: 'INT8' });
    attrs.set('knots_mode', { t: 'INT', domain: 'CURVE', a: Int32Array.from(knots), as: 'INT8' });
  }
  return new Curves(Int32Array.from(offsets), attrs);
}

/** An object's own geometry: mesh gives a mesh object's evaluated mesh, slots its materials */
export function objectGeo(o: Obj, mesh: (o: Obj, me: Mesh) => MeshData, slots: (o: Obj, me: MeshData) => (Material | null)[]): Geo {
  const d = o.data;
  if (d instanceof Mesh) {
    const me = mesh(o, d);
    const made = meshIn(me, slots(o, me));
    made.of = o;
    return new Geo({ mesh: made });
  }
  if (d instanceof Curve && !(d instanceof TextCurve) && at(d.splines.map((s) => s.points.length + s.bezierPoints.length), 0) > 0) return new Geo({ curves: curvesIn(d) });
  return new Geo();
}
