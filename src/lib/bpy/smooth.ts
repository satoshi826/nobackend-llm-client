// Vertices moved toward the middle of those beside them
import type { BMVert } from './bmesh';
import { add, at, f32v, type Vec3 } from './math';

/** bmesh.ops.smooth_vert: along the axes that are on; with mirror, one within clip of the middle of an axis goes onto it */
export function smoothVerts(verts: BMVert[], factor: number, axes: { on: boolean; mirror: boolean }[], clip: number): void {
  const moves = verts.map((v): [BMVert, number[]] => {
    const n = v.edges.length;
    const middle = v.edges.reduce<Vec3>((sum, e) => add(sum, e.other(v).co), [0, 0, 0]);
    return [v, v.co.map((x, k) => {
      const { on, mirror } = axes[k] ?? { on: false, mirror: false };
      const to = n ? x + (at(middle, k) / n - x) * factor : x;
      return !on ? x : mirror && Math.abs(x) <= clip ? 0 : to;
    })];
  });
  for (const [v, [x = 0, y = 0, z = 0]] of moves) v.co = f32v([x, y, z]);
}
