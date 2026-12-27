// The place on a tree's triangles nearest a point, and of the triangles as near the one Blender takes: the first, by
// distances worked out in single precision, whose rounding is what sets the two faces at an edge apart
import { dot32, f32, sub32, type Vec3 } from '../../math';
import type { Spot, TriTree } from '../../tri-tree';

/** A place moved by shares of ways from it */
const moved = (from: Vec3, way: Vec3, share: number): Vec3 => [f32(from[0] + f32(way[0] * share)), f32(from[1] + f32(way[1] * share)), f32(from[2] + f32(way[2] * share))];

/** A triangle's nearest place to p, and how much of it is each corner's (Ericson, Real-Time Collision Detection, 5.1.5).
 * A triangle whose last two corners are one is an edge, one of a single place a point */
function nearestOf(p: Vec3, a: Vec3, b: Vec3, c: Vec3): { place: Vec3; parts: Vec3 } {
  const [ab, ac] = [sub32(b, a), sub32(c, a)];
  const [ap, bp, cp] = [sub32(p, a), sub32(p, b), sub32(p, c)];
  const [d1, d2] = [dot32(ab, ap), dot32(ac, ap)];
  if (d1 <= 0 && d2 <= 0) return { place: a, parts: [1, 0, 0] };
  const [d3, d4] = [dot32(ab, bp), dot32(ac, bp)];
  if (d3 >= 0 && d4 <= d3) return { place: b, parts: [0, 1, 0] };
  const vc = f32(f32(d1 * d4) - f32(d3 * d2));
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = f32(d1 / f32(d1 - d3));
    return { place: moved(a, ab, v), parts: [1 - v, v, 0] };
  }
  const [d5, d6] = [dot32(ab, cp), dot32(ac, cp)];
  if (d6 >= 0 && d5 <= d6) return { place: c, parts: [0, 0, 1] };
  const vb = f32(f32(d5 * d2) - f32(d1 * d6));
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = f32(d2 / f32(d2 - d6));
    return { place: moved(a, ac, w), parts: [1 - w, 0, w] };
  }
  const va = f32(f32(d3 * d6) - f32(d5 * d4));
  const [e, g] = [f32(d4 - d3), f32(d5 - d6)];
  if (va <= 0 && e >= 0 && g >= 0) {
    const w = f32(e / f32(e + g));
    return { place: moved(b, sub32(c, b), w), parts: [0, 1 - w, w] };
  }
  const whole = f32(1 / f32(f32(va + vb) + vc));
  const [v, w] = [f32(vb * whole), f32(vc * whole)];
  return { place: moved(moved(a, ab, v), ac, w), parts: [1 - v - w, v, w] };
}

/** More than what single precision takes from a distance or adds to it */
const ROOM = 1e-6;
/** The nearest place; tri is -1 where the tree has no triangle */
export function nearestIn(tree: TriTree, [x, y, z]: Vec3): Spot {
  const p: Vec3 = [f32(x), f32(y), f32(z)];
  const best: Spot = { tri: -1, parts: [0, 0, 0], far: Infinity };
  // Blender compares the squares
  let least = Infinity;
  tree.nearest(p, Infinity, (tri, near) => {
    const rough = tree.nearestOn(tri, p, near);
    if (rough > best.far * (1 + ROOM) + ROOM) return rough;
    const { place, parts } = nearestOf(p, ...tree.corners(tri));
    const away = sub32(p, place);
    const far = dot32(away, away);
    if (far < least || (far === least && tri < best.tri)) {
      least = far;
      Object.assign(best, { tri, parts, far: Math.sqrt(far) });
    }
    return Math.sqrt(far);
  });
  return best;
}
