// The Curve modifier, as Blender 5.3 computes it: a vertex's place along one axis becomes a distance along the first
// spline of a curve object, and its place across that axis an offset in the curve's frame there
import { influence, taken } from './influence';
import { add, at, cross, invert, length, mul, scale, slerp, sub, transformPoint, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Curve, Obj, TextCurve } from './scene';
import { distinct, frames, rotate, samples, tangents, vecToQuat } from './spline';

/** A place and a frame at any distance along the curve: past an open curve's ends it goes on straight, a closed one goes round */
type Path = (distance: number) => { co: Vec3; radius: number; offset: (y: number, z: number) => Vec3 };

function pathOf(c: Curve): { length: number; at: Path } | undefined {
  const spline = c.splines[0];
  if (!spline) return undefined;
  const { pts: all, first, last } = samples(spline);
  const cyclic = spline.useCyclicU;
  const pts = distinct(all, cyclic);
  if (pts.length < 2) return undefined;
  const flat = c.dimensions === '2D';
  // A closed flat curve goes round clockwise, whichever way its points do
  if (flat && cyclic && pts.reduce((sum, p, i) => sum + cross(pts[i - 1]?.co ?? pts.at(-1)?.co ?? p.co, p.co)[2], 0) > 0) pts.reverse();
  const dirs = tangents(pts, cyclic, first, last);
  // A flat curve is not twisted along, nor tilted: it stands the same way up everywhere
  const qs = flat ? dirs.map(vecToQuat) : frames(dirs, pts, cyclic, c);
  if (cyclic) {
    pts.push(...pts.slice(0, 1));
    qs.push(...qs.slice(0, 1));
  }
  const ends: number[] = [0];
  for (let i = 1; i < pts.length; i++) ends.push(at(ends, i - 1) + length(sub(pts[i]?.co ?? [0, 0, 0], pts[i - 1]?.co ?? [0, 0, 0])));
  const total = ends.at(-1) ?? 0;
  return {
    length: total,
    at(distance) {
      const d = cyclic ? ((distance % total) + total) % total : distance;
      // The step the distance lies in, the first or the last when it is past an end
      let lo = 0;
      let hi = pts.length - 2;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (at(ends, mid) <= d) lo = mid;
        else hi = mid - 1;
      }
      const t = (d - at(ends, lo)) / (at(ends, lo + 1) - at(ends, lo));
      const within = Math.min(1, Math.max(0, t));
      const [a, b] = [pts[lo], pts[lo + 1]];
      const [qa, qb] = [qs[lo], qs[lo + 1]];
      if (!a || !b || !qa || !qb) throw new RangeError(`no step ${lo} on the curve`);
      const q = slerp(qa, qb, within);
      // The frame's own Z is to the side of the curve, its X up from it
      const side = rotate(q, [0, 0, 1]);
      const up = rotate(q, [1, 0, 0]);
      return {
        co: add(a.co, scale(sub(b.co, a.co), t)),
        radius: a.radius + (b.radius - a.radius) * within,
        offset: (u, v) => add(scale(side, u), scale(up, v))
      };
    }
  };
}

export function curveModifier(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const target = s.get('object');
  if (!(target instanceof Obj) || !(target.data instanceof Curve) || target.data instanceof TextCurve) return me;
  const curve = target.data;
  const path = pathOf(curve);
  if (!path) return me;
  const axis = 'XYZ'.indexOf(s.str('deform_axis').slice(-1));
  const negative = s.str('deform_axis').startsWith('NEG');
  // The two other axes, across the curve: its side and its up
  const [y, z] = negative ? [(axis + 2) % 3, (axis + 1) % 3] : [(axis + 1) % 3, (axis + 2) % 3];
  const sign = negative ? -1 : 1;
  const into = mul(invert(target.matrixWorld), o.matrixWorld);
  const back = invert(into);
  const places = Array.from({ length: me.vertCount }, (_, v) => transformPoint(into, me.vert(v)));
  // With bounds, the mesh starts where the curve does: the bounds of the vertices the group takes
  let min = Infinity;
  let max = -Infinity;
  const takes = taken(me.groups, s);
  places.forEach((p, v) => {
    if (!takes(v)) return;
    min = Math.min(min, at(p, axis));
    max = Math.max(max, at(p, axis));
  });
  const distance = (x: number): number => {
    const from = curve.useDeformBounds ? (negative ? max - x : x - min) : sign * x;
    if (!curve.useStretch) return from;
    return curve.useDeformBounds ? (max > min ? (from / (max - min)) * path.length : 0) : from * path.length;
  };
  const share = influence(me.groups, s);
  const out = me.copy();
  places.forEach((p, v) => {
    const w = share(v);
    if (!w) return;
    const here = path.at(distance(at(p, axis)));
    const r = curve.useRadius ? here.radius : 1;
    const moved = transformPoint(back, add(here.co, here.offset(sign * at(p, y) * r, sign * at(p, z) * r)));
    const from = me.vert(v);
    out.setVert(v, w === 1 ? moved : add(from, scale(sub(moved, from), w)));
  });
  return out;
}
