// Which points merge by distance, and into which, as Blender's bmesh.ops.remove_doubles chooses them
import { at, f32, type Vec3 } from './math';

/**
 * The points within dist of one another: each that merges, and the one it merges into. The points are taken in the
 * order of a balanced k-d tree; each not yet taken gathers those near it. The one that stays is the nearest to the
 * group's centre, with the point that gathered it counted twice; among equals the first. The centre is in 32 bits, as
 * copies of one point are told apart by its rounding.
 */
export function doubleTargets(points: Vec3[], dist: number): Map<number, number> {
  const co = Float64Array.from(points.flat());
  const tree = kdTree(co);
  // The coordinates in the tree's order, which the search reads one after another
  const placed = new Float64Array(co.length);
  tree.forEach((i, k) => placed.set(co.subarray(i * 3, i * 3 + 3), k * 3));
  const taken = new Uint8Array(points.length);
  const target = new Map<number, number>();
  for (const i of tree) {
    if (taken[i]) continue;
    const group: number[] = [];
    const p = point(points, i);
    near(placed, p[0], p[1], p[2], dist, 0, tree.length, 0, (k) => {
      const j = at(tree, k);
      if (!taken[j]) group.push(j);
    });
    if (group.length < 2) continue;
    const sum: Vec3 = [0, 0, 0];
    for (const j of [...group, i]) point(points, j).forEach((x, k) => (sum[k] = f32(at(sum, k) + x)));
    const n = group.length + 1;
    const centre: Vec3 = [f32(sum[0] / n), f32(sum[1] / n), f32(sum[2] / n)];
    group.sort((a, b) => a - b);
    const from = group.map((j) => distSq(point(points, j), centre));
    const stays = at(group, from.indexOf(Math.min(...from)));
    for (const j of group) {
      taken[j] = 1;
      if (j !== stays) target.set(j, stays);
    }
  }
  return target;
}

const point = (points: Vec3[], i: number): Vec3 => points[i] ?? [0, 0, 0];
const distSq = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** The points as a k-d tree lies in an array: the middle one splits, x then y then z. Quickselect, last as pivot */
function kdTree(co: Float64Array): Int32Array {
  const ids = Int32Array.from({ length: co.length / 3 }, (_, i) => i);
  const swap = (i: number, j: number) => {
    const t = at(ids, i);
    ids[i] = at(ids, j);
    ids[j] = t;
  };
  const split = (from: number, to: number, axis: number): void => {
    if (to - from < 2) return;
    const x = (i: number) => at(co, at(ids, i) * 3 + axis);
    const mid = from + Math.floor((to - from) / 2);
    let lo = from;
    let hi = to - 1;
    while (hi > lo) {
      const pivot = x(hi);
      let i = lo - 1;
      let j = hi;
      for (;;) {
        while (x(++i) < pivot);
        while (x(--j) > pivot && j > lo);
        if (i >= j) break;
        swap(i, j);
      }
      swap(i, hi);
      if (i >= mid) hi = i - 1;
      if (i <= mid) lo = i + 1;
    }
    split(from, mid, (axis + 1) % 3);
    split(mid + 1, to, (axis + 1) % 3);
  };
  split(0, ids.length, 0);
  return ids;
}

/** Calls found for each place of the tree, from `from` to `to`, whose point is within dist of (x, y, z) */
function near(co: Float64Array, x: number, y: number, z: number, dist: number, from: number, to: number, axis: number, found: (k: number) => void): void {
  while (from < to) {
    const mid = (from + to) >> 1;
    const dx = x - at(co, mid * 3);
    const dy = y - at(co, mid * 3 + 1);
    const dz = z - at(co, mid * 3 + 2);
    const side = axis === 0 ? dx : axis === 1 ? dy : dz;
    axis = axis === 2 ? 0 : axis + 1;
    if (side > dist) {
      from = mid + 1;
      continue;
    }
    near(co, x, y, z, dist, from, mid, axis, found);
    if (dx * dx + dy * dy + dz * dz <= dist * dist) found(mid);
    if (side < -dist) return;
    from = mid + 1;
  }
}
