// The tangents a normal map is read with, one for each corner: the way u grows on the surface, evened out over the
// triangles around a corner that hang together there, as MikkTSpace has them
import { add, angle, at, cross, dot, length, normalize, scale, sub, type Vec3 } from '../math';
import { grouping, type Surface } from './points';

/** Four numbers a corner: the tangent in the object's space, and the side the other tangent lies on (1 or -1) */
export function tangents(on: Surface, uv: ArrayLike<number>, name: string): Float32Array {
  return on.once(`tangent ${name}`, () => {
    const { me, corners } = on;
    const normals = me.cornerNormals();
    const uvOf = (l: number): [number, number] => [at(uv, l * 2), at(uv, l * 2 + 1)];
    const ways: Vec3[] = [];
    const sides: number[] = [];
    const groups = grouping(corners.length);
    /** A side of a triangle, by what its two corners are like, and the corner it was first seen from */
    const seen = new Map<string, number>();
    for (let t = 0; t < corners.length; t += 3) {
      const ls = [at(corners, t), at(corners, t + 1), at(corners, t + 2)];
      const ps = ls.map((l) => me.vert(at(me.loopVert, l)));
      const [p0 = [0, 0, 0], p1 = [0, 0, 0], p2 = [0, 0, 0]] = ps;
      const [[u0, v0], [u1, v1], [u2, v2]] = [uvOf(ls[0] ?? 0), uvOf(ls[1] ?? 0), uvOf(ls[2] ?? 0)];
      const area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
      const side = area < 0 ? -1 : 1;
      const way = scale(sub(scale(sub(p1, p0), v2 - v0), scale(sub(p2, p0), v1 - v0)), side);
      const keys = ls.map((l) => [at(me.loopVert, l), side, ...uvOf(l), ...(normals[l] ?? []).map((x) => Math.round(x * 1e4))].join());
      ls.forEach((l, k) => {
        const n = normals[l] ?? [0, 0, 1];
        const flat = (d: Vec3): Vec3 => normalize(sub(d, scale(n, dot(d, n))));
        const p = ps[k] ?? p0;
        ways.push(area ? scale(flat(way), angle(flat(sub(ps[(k + 1) % 3] ?? p0, p)), flat(sub(ps[(k + 2) % 3] ?? p0, p)))) : [0, 0, 0]);
        sides.push(side);
        // Only triangles that share a side go together, not those that touch at a corner
        const next = (k + 1) % 3;
        for (const [a, b] of [[k, next], [next, k]] as const) {
          const edge = `${keys[a]} ${keys[b]}`;
          const other = seen.get(edge);
          if (other === undefined) seen.set(edge, t + a);
          else groups.join(other, t + a);
        }
      });
    }
    const sums = new Map<number, Vec3>();
    ways.forEach((way, i) => sums.set(groups.of(i), add(sums.get(groups.of(i)) ?? [0, 0, 0], way)));
    const out = new Float32Array(me.loopCount * 4);
    corners.forEach((l, i) => {
      const n = normals[l] ?? [0, 0, 1];
      const sum = sums.get(groups.of(i)) ?? [0, 0, 0];
      const way = length(sum) > 1e-12 ? normalize(sum) : normalize(cross(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n));
      out.set([...way, sides[i] ?? 1], l * 4);
    });
    return out;
  });
}
