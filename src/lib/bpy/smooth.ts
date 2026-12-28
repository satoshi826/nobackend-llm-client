// Vertices moved toward the middle of those beside them
import type { BMFace, BMVert } from './bmesh';
import { edgeWeightedCenter } from './bmesh';
import { add, at, dot, f32v, scale, sub, type Vec3 } from './math';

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

/** bmesh.ops.planar_faces: brings faces of more than three corners nearer to the planes they had by the normals they hold, each vertex by the mean of its faces' */
export function flattenFaces(faces: BMFace[], iterations: number, factor: number): void {
  const planes = new Map<BMVert, { normal: Vec3; middle: Vec3 }[]>();
  for (const f of faces) {
    if (f.verts.length < 4) continue;
    const plane = { normal: f.normal, middle: edgeWeightedCenter(f) };
    for (const v of f.verts) planes.set(v, [...(planes.get(v) ?? []), plane]);
  }
  for (const [v, own] of planes) for (let i = 0; i < iterations; i++) {
    const moves = own.map(({ normal, middle }) => scale(normal, dot(sub(middle, v.co), normal)));
    v.co = f32v(add(v.co, scale(moves.reduce(add), factor / moves.length)));
  }
}
