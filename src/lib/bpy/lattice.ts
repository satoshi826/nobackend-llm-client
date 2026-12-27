// What changes a lattice as a whole
import { add, scale, sub, transformPoint, type Mat4, type Vec3 } from './math';
import type { Lattice } from './scene';

/** Whether a point has been moved from where it rests */
export const isDeformed = (lt: Lattice): boolean => lt.points.some((p) => p.co.some((c, a) => c !== p.coDeform[a]));

/** Moves the points by a matrix; where they rest stays, so what the lattice deforms follows */
export function transformLattice(lt: Lattice, m: Mat4): void {
  for (const p of lt.points) p.coDeform = transformPoint(m, p.coDeform);
}

/**
 * What use_outside does when it is set: every point inside goes where the points on the sides put it, the mean over the
 * three axes of what lies between the two sides there
 */
export function moveInner(lt: Lattice): void {
  const counts = [lt.pointsU, lt.pointsV, lt.pointsW];
  const strides = [1, lt.pointsU, lt.pointsU * lt.pointsV];
  const moved = lt.points.map((p) => sub(p.coDeform, p.co));
  lt.points.forEach((point, i) => {
    const places = counts.map((n, a) => Math.floor(i / (strides[a] ?? 1)) % n);
    if (places.some((place, a) => place === 0 || place === (counts[a] ?? 1) - 1)) return;
    const by = places.reduce<Vec3>((sum, place, a) => {
      const stride = strides[a] ?? 1;
      const most = (counts[a] ?? 1) - 1;
      const low = i - place * stride;
      const t = place / most;
      return add(sum, scale(add(scale(moved[low] ?? [0, 0, 0], 1 - t), scale(moved[low + most * stride] ?? [0, 0, 0], t)), 1 / 3));
    }, [0, 0, 0]);
    point.coDeform = add(point.co, by);
  });
}
