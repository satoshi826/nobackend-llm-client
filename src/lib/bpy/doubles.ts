// Which points merge by distance, and into which, as Blender's bmesh.ops.remove_doubles chooses them
import { f32, type Vec3 } from './math';

/** The squared distance of two places, in 32 bits */
function squared(from: Vec3, px: number, py: number, pz: number): number {
  const [x, y, z] = [f32(from[0] - px), f32(from[1] - py), f32(from[2] - pz)];
  return f32(f32(f32(x * x) + f32(y * y)) + f32(z * z));
}

/**
 * The points as a k-d tree (Bentley 1975): the middle one of a range divides the rest by x, those on either side divide
 * theirs by y, then z, then x again. They lie in the tree's order, so that a range is all a branch is known by
 */
class Tree {
  /** The point at each place */
  readonly order: Int32Array;
  private readonly co: Float32Array;
  constructor(points: Vec3[]) {
    this.order = Int32Array.from(points, (_, i) => i);
    this.co = new Float32Array(points.length * 3);
    points.forEach((p, i) => this.co.set(p, i * 3));
    this.divide(0, points.length - 1, 0);
  }

  private divide(first: number, last: number, axis: number): void {
    if (first >= last) return;
    const middle = (first + last + 1) >> 1;
    this.select(first, last, middle, axis);
    this.divide(first, middle - 1, (axis + 1) % 3);
    this.divide(middle + 1, last, (axis + 1) % 3);
  }

  /**
   * Quickselect (Hoare 1961): brings the point that belongs at a place there, and those below it before it. The pivot is
   * the last of the range, and points equal to it change sides: which of equal ones comes first shows in the results
   */
  private select(first: number, last: number, place: number, axis: number): void {
    const { order, co } = this;
    const key = (i: number) => co[(order[i] ?? 0) * 3 + axis] ?? 0;
    const swap = (i: number, j: number) => {
      const was = order[i] ?? 0;
      order[i] = order[j] ?? 0;
      order[j] = was;
    };
    // Points sorted already take a round each, as in Blender. Where that would be a matter of seconds, from some 30,000 in a
    // row on, the pivot is from the middle instead: of points closer than the distance others may stay then
    let patience = 5e8;
    while (first < last) {
      if (patience < 0) swap((first + last) >> 1, last);
      patience -= last - first;
      const pivot = key(last);
      let low = first;
      let high = last - 1;
      for (;;) {
        while (key(low) < pivot) low++;
        while (high > first && key(high) > pivot) high--;
        if (low >= high) break;
        swap(low++, high--);
      }
      swap(low, last);
      if (low >= place) last = low - 1;
      if (low <= place) first = low + 1;
    }
  }

  /** Gives the points within a distance, squared, of a place: the one that divides a range, then those after it, then those before */
  near(from: Vec3, far: number, found: (i: number) => void): void {
    const { order, co } = this;
    const look = (first: number, last: number, axis: number): void => {
      if (first > last) return;
      const middle = (first + last + 1) >> 1;
      const i = order[middle] ?? 0;
      if (this.apart(i, from) <= far) found(i);
      const beside = f32((from[axis] ?? 0) - (co[i * 3 + axis] ?? 0));
      const reaches = f32(beside * beside) <= far;
      if (reaches || beside > 0) look(middle + 1, last, (axis + 1) % 3);
      if (reaches || beside < 0) look(first, middle - 1, (axis + 1) % 3);
    };
    look(0, order.length - 1, 0);
  }

  /** The distance of a point from a place, squared */
  apart(i: number, from: Vec3): number {
    const { co } = this;
    return squared(from, co[i * 3] ?? 0, co[i * 3 + 1] ?? 0, co[i * 3 + 2] ?? 0);
  }

  /** The middle of points, in 32 bits */
  middle(of: number[]): Vec3 {
    let [x, y, z] = [0, 0, 0];
    for (const i of of) {
      x = f32(x + (this.co[i * 3] ?? 0));
      y = f32(y + (this.co[i * 3 + 1] ?? 0));
      z = f32(z + (this.co[i * 3 + 2] ?? 0));
    }
    return [f32(x / of.length), f32(y / of.length), f32(z / of.length)];
  }
}

/**
 * The points within dist of one another: each that merges, and the one it merges into. Which one stays, and which go
 * together where they lie in a row, is as in Blender. Those that are kept never go, and take the points they are nearest to
 */
export function doubleTargets(points: Vec3[], dist: number, kept: ReadonlySet<number> = new Set()): Map<number, number> {
  const tree = new Tree(points);
  const far = f32(f32(dist) * f32(dist));
  const target = new Map<number, number>();
  const taken = new Uint8Array(points.length);
  const least = new Map<number, number>();
  for (const k of kept) {
    const from = points[k];
    taken[k] = 1;
    if (from) tree.near(from, far, (i) => {
      const apart = tree.apart(i, from);
      if (kept.has(i) || apart >= (least.get(i) ?? Infinity)) return;
      taken[i] = 1;
      least.set(i, apart);
      target.set(i, k);
    });
  }
  for (const seed of tree.order) {
    const from = points[seed];
    if (!from || taken[seed]) continue;
    const group: number[] = [];
    tree.near(from, far, (i) => {
      if (!taken[i]) group.push(i);
    });
    if (group.length < 2) continue;
    // The one nearest to the middle stays, and of equal ones the first. The one the group was found from counts twice there
    const middle = tree.middle([...group, seed]);
    let stays = seed;
    let least = Infinity;
    for (const i of group) {
      taken[i] = 1;
      const apart = tree.apart(i, middle);
      if (apart < least || (apart === least && i < stays)) {
        stays = i;
        least = apart;
      }
    }
    for (const i of group) if (i !== stays) target.set(i, stays);
  }
  return target;
}

/** The same among points that are linked: each in turn takes those it reaches within dist by others that are left there */
export function connectedTargets(points: Vec3[], dist: number, kept: ReadonlySet<number>, beside: (i: number) => number[]): Map<number, number> {
  const far = f32(f32(dist) * f32(dist));
  const target = new Map<number, number>();
  const takes = new Set<number>();
  points.forEach((from, i) => {
    if (target.has(i)) return;
    const reached = new Set([i]);
    for (const j of reached) for (const k of beside(j)) {
      const p = points[k];
      if (p && !target.has(k) && !kept.has(k) && !takes.has(k) && squared(from, ...p) <= far) reached.add(k);
    }
    reached.delete(i);
    for (const j of reached) target.set(j, i);
    if (reached.size) takes.add(i);
  });
  return target;
}
