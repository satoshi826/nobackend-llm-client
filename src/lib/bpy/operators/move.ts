// Moving an object in the world, and what a curve has within it
import { add, at, f32, f32v, invert, mul, transformDir, transformPoint, type Mat4, type Vec3 } from '../math';
import { TextCurve, type Curve, type Obj } from '../scene';

/** Has an object stand elsewhere in the world, turned and scaled as it is */
export function moveObject(o: Obj, by: Vec3): void {
  o.location = f32v(add(o.location, transformDir(invert(mul(o.matrixWorld, invert(o.matrixBasis))), by)));
}

/** Moves a curve's points; with its properties, what is one number for all directions (a point's radius, a text's size) takes the mean of the scale */
export function scaleCurve(c: Curve, m: Mat4, properties: boolean): void {
  const mean = !properties ? 1 : f32(Math.sqrt([0, 1, 2].reduce((sum, i) => sum + at(m, i) ** 2 + at(m, 4 + i) ** 2 + at(m, 8 + i) ** 2, 0) / 3));
  const move = (p: Vec3) => f32v(transformPoint(m, p));
  if (c instanceof TextCurve) c.size = f32(c.size * mean);
  for (const s of c.splines) {
    s.bezierPoints = s.bezierPoints.map((p) => ({ ...p, co: move(p.co), handleLeft: move(p.handleLeft), handleRight: move(p.handleRight), radius: f32(p.radius * mean) }));
    s.points = s.points.map((p) => ({ ...p, co: [...move([p.co[0], p.co[1], p.co[2]]), p.co[3]], radius: f32(p.radius * mean) }));
  }
}
