// bmesh.ops.spin: extrudes (or duplicates) geometry around an axis in steps, as Blender does
import { BMVert, weld, type BMElem, type BMesh } from './bmesh';
import { copiesOf, duplicate as copy, extrudeFaceRegion } from './extrude';
import { axisAngleToMat, f32, f32v, invert, mul, scale, transformPoint, translation, type Mat4, type Vec3 } from './math';

export interface Spin {
  cent: Vec3;
  axis: Vec3;
  /** A move with each step */
  dvec?: Vec3;
  angle: number;
  steps: number;
  /** The space all of that is in */
  space: Mat4;
  merge: boolean;
  flip: boolean;
  duplicate: boolean;
}

/** Extrudes the elements around the axis, or copies them, in so many steps; merge joins the last ring to the first. Gives the last ring */
export function spin(bm: BMesh, geom: BMElem[], { cent, axis, dvec = [0, 0, 0], angle, steps, space, merge, flip, duplicate }: Spin): BMElem[] {
  // With fewer steps there is no ring to close
  const closes = merge && !duplicate && steps > 2;
  const within = (m: Mat4): Mat4 => mul(mul(f32v(invert(space)), m), space);
  const rings: BMElem[][] = [geom];
  const from = new Map<BMVert, BMVert>();
  let moved: Mat4 = translation([0, 0, 0]);
  for (let i = 0; i < steps; i++) {
    const last = rings[i] ?? [];
    // Only the first walls are flipped; those after them run as the ones beside them do
    const dupe = duplicate ? copy(bm, last, i > 0) : extrudeFaceRegion(bm, last, { normalFlip: flip && !i, normalFromAdjacent: i > 0, keepSide: true, keepOrig: closes }).dupe;
    for (const [v, n] of dupe.verts) {
      const first = from.get(v) ?? v;
      from.set(n, first);
      n.co = [...first.co];
    }
    // Each ring is the first one turned by all steps so far at once, so that no rounding adds up from ring to ring; the
    // moves of all those steps are turned as far too
    const turn = axisAngleToMat(axis, f32(f32(angle) * f32((i + 1) / steps)));
    moved = within(translation(f32v(scale(transformPoint(turn, dvec), i + 1))));
    bm.transformVerts(within(mul(mul(translation(cent), turn), translation(scale(cent, -1)))), [...dupe.verts.values()]);
    bm.transformVerts(moved, [...dupe.verts.values()]);
    rings.push(copiesOf(dupe));
  }
  if (closes) {
    const vertsOf = (ring?: BMElem[]): BMVert[] => ring?.filter((x) => x instanceof BMVert) ?? [];
    weld(bm, new Map(vertsOf(rings.pop()).map((v) => [v, from.get(v) ?? v])));
    // The moves of the whole turn fall on the ring that is now the last, as in Blender
    bm.transformVerts(moved, vertsOf(rings.at(-1)));
  }
  return rings.at(-1) ?? [];
}
