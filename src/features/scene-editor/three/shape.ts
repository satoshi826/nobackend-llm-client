// A surface in a few numbers, to tell whether a model made an object another shape: its area, and the mean and the
// spread of its points. They are of the surface, not of its vertices, so they stay the same when an exporter orders,
// splits or triangulates the same surface another way.
import { Vector3, type BufferAttribute, type BufferGeometry, type Matrix4 } from 'three';

export interface Shape {
  area: number;
  mean: Vector3;
  /** The mean of the squares, each way */
  squares: Vector3;
}

/** The surface of an object's meshes, each where it is in the object; null for one with no surface */
export function shapeOf(meshes: readonly { geometry: BufferGeometry; at: Matrix4 }[]): Shape | null {
  let area = 0;
  const mean = new Vector3();
  const squares = new Vector3();
  const [a, b, c, sum, cross, edge] = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  for (const { geometry, at } of meshes) {
    const { position } = geometry.attributes;
    const index: BufferAttribute | null = geometry.index;
    if (!position) continue;
    const corner = (i: number, to: Vector3) => to.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(at);
    const n = index ? index.count : position.count;
    for (let i = 0; i + 2 < n; i += 3) {
      corner(i, a);
      corner(i + 1, b);
      corner(i + 2, c);
      const w = cross.subVectors(b, a).cross(edge.subVectors(c, a)).length() / 2;
      area += w;
      sum.copy(a).add(b).add(c);
      mean.addScaledVector(sum, w / 3);
      // The mean of x² over a triangle is ((a + b + c)² + a² + b² + c²) / 12
      squares.addScaledVector(sum.multiply(sum).add(a.multiply(a)).add(b.multiply(b)).add(c.multiply(c)), w / 12);
    }
  }
  return area > 0 ? { area, mean: mean.divideScalar(area), squares: squares.divideScalar(area) } : null;
}

/** Whether two surfaces are the same but for a file's rounding (a thousandth of their size) */
export function sameShape(a: Shape | null, b: Shape | null): boolean {
  if (!a || !b) return a === b;
  const size = Math.sqrt(Math.max(a.squares.x + a.squares.y + a.squares.z, b.squares.x + b.squares.y + b.squares.z));
  const near = (x: number, y: number, by: number) => Math.abs(x - y) <= by * 1e-3;
  return near(a.area, b.area, Math.max(a.area, b.area)) && a.mean.toArray().every((v, i) => near(v, b.mean.getComponent(i), size)) && a.squares.toArray().every((v, i) => near(v, b.squares.getComponent(i), size * size));
}
