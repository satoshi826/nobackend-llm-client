// Which points merge by distance, and into which, as Blender's bmesh.ops.remove_doubles chooses them
import { at, f32, type Vec3 } from './math';

/**
 * The points within dist of one another: each that merges, and the one it merges into. The points are taken in the
 * order of a balanced k-d tree; each not yet taken gathers those near it. The one that stays is the nearest to the
 * group's centre, with the point that gathered it counted twice; among equals the first. The centre is in 32 bits, as
 * copies of one point are told apart by its rounding.
 */
export function doubleTargets(points: Vec3[], dist: number): Map<number, number> {
  const order = kdOrder(points);
  const taken = new Set<number>();
  const target = new Map<number, number>();
  for (const i of order) {
    if (taken.has(i)) continue;
    const p = point(points, i);
    const group: number[] = [];
    gather(points, order, p, dist, (j) => {
      if (!taken.has(j)) group.push(j);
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
      taken.add(j);
      if (j !== stays) target.set(j, stays);
    }
  }
  return target;
}

const point = (points: Vec3[], i: number): Vec3 => points[i] ?? [0, 0, 0];
const distSq = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** The points as a k-d tree lies in an array: the middle one splits, x then y then z. Quickselect, last as pivot */
function kdOrder(points: Vec3[]): number[] {
  const ids = points.map((_, i) => i);
  const swap = (i: number, j: number) => {
    const t = at(ids, i);
    ids[i] = at(ids, j);
    ids[j] = t;
  };
  const split = (from: number, to: number, axis: number): void => {
    if (to - from < 2) return;
    const x = (i: number) => at(point(points, at(ids, i)), axis);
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

/** Calls near for each point within dist of p */
function gather(points: Vec3[], order: number[], p: Vec3, dist: number, near: (i: number) => void): void {
  const look = (from: number, to: number, axis: number): void => {
    if (from >= to) return;
    const mid = from + Math.floor((to - from) / 2);
    const i = at(order, mid);
    const q = point(points, i);
    const side = at(p, axis) - at(q, axis);
    if (side <= dist) look(from, mid, (axis + 1) % 3);
    if (distSq(p, q) <= dist * dist) near(i);
    if (side >= -dist) look(mid + 1, to, (axis + 1) % 3);
  };
  look(0, order.length, 0);
}
