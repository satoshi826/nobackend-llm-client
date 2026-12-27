// The operators that add a curve
import type { Session } from '../api';
import { f32, type Vec3 } from '../math';
import { newBezierPoint, newSpline, newSplinePoint, type Spline } from '../scene';
import type { OpArgs } from './args';
import { addObject, type OpFn } from './operator';

/** Adds a curve object of one spline, which `shape` makes of the operator's radius */
const primitive =
  (name: string, shape: (r: number) => Spline): OpFn =>
  (s: Session, a: OpArgs) => {
    const c = s.blend.newCurve(name, 'CURVE');
    c.dimensions = '3D';
    c.splines = [shape(a.num('radius', 1, 0))];
    return addObject(s, name, c, a);
  };
/** A Bézier spline through points on the ground, each with its handle to the right; the left one is opposite */
const bezier = (points: [number, number, number, number][], own: Partial<Spline>, type: 'ALIGNED' | 'AUTO') => (r: number): Spline => ({
  ...newSpline('BEZIER', 12),
  bezierPoints: points.map((p) => {
    const [x, y, right, up] = p.map((v) => v * r);
    const at = (k: number): Vec3 => [f32((x ?? 0) + k * (right ?? 0)), f32((y ?? 0) + k * (up ?? 0)), 0];
    return { ...newBezierPoint(), co: at(0), handleLeft: at(-1), handleRight: at(1), handleLeftType: type, handleRightType: type, selected: [true, true, true] };
  }),
  ...own
});
/** A NURBS spline of points on the ground with their weights */
const nurbs = (points: [number, number, number][], own: Partial<Spline>) => (r: number): Spline => ({
  ...newSpline('NURBS', 12),
  points: points.map(([x, y, w]) => ({ ...newSplinePoint(), co: [f32(x * r), f32(y * r), 0, w] })),
  ...own
});

const DIAGONAL = f32(Math.SQRT1_2);
export const CURVE_OPS: Record<string, OpFn> = {
  'curve.primitive_bezier_curve_add': primitive('BézierCurve', bezier([[-1, 0, 0.5, 0.5], [1, 0, 1, 0]], {}, 'ALIGNED')),
  'curve.primitive_bezier_circle_add': primitive('BézierCircle', bezier([[-1, 0, 0, 0], [0, 1, 0, 0], [1, 0, 0, 0], [0, -1, 0, 0]], { useCyclicU: true }, 'AUTO')),
  'curve.primitive_nurbs_curve_add': primitive('NurbsCurve', nurbs([[-1.5, 0, 1], [-1, 1, 1], [1, 1, 1], [1.5, 0, 1]], {})),
  'curve.primitive_nurbs_circle_add': primitive(
    'NurbsCircle',
    nurbs([[0, -1, 1], [-1, -1, DIAGONAL], [-1, 0, 1], [-1, 1, DIAGONAL], [0, 1, 1], [1, 1, DIAGONAL], [1, 0, 1], [1, -1, DIAGONAL]], { useCyclicU: true, useEndpointU: true, useBezierU: true, orderU: 3 })
  ),
  'curve.primitive_nurbs_path_add': primitive('NurbsPath', nurbs([[-2, 0, 1], [-1, 0, 1], [0, 0, 1], [1, 0, 1], [2, 0, 1]], { useEndpointU: true, orderU: 5 }))
};
