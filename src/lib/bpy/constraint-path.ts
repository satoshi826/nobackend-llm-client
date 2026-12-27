// The first spline of a curve object as the constraints go along it, in the curve's own space: places by how far along
// it they are (0 at its start, 1 at its end), and how it is turned there
import { add, cross, dot, length, normalize, scale, slerp, sub, type Quat, type Vec3 } from './math';
import type { Curve, Obj } from './scene';
import { distinct, frames, samples, tangents, vecToQuat } from './spline';

/** A place on the path */
export interface On {
  co: Vec3;
  /** Y along the path, X up */
  turn: Quat;
  radius: number;
}
export interface Path {
  cyclic: boolean;
  /** The places it goes through; a closed one ends where it starts */
  stops: On[];
  length: number;
  /** The last stop before t, and how far on it is from there to the next */
  place(t: number): { i: number; share: number };
  /** A closed path goes on round; past an open one's ends the place goes on straight, turned as at the end */
  at(t: number): On;
  /** How far along is the first place after t that is this far, in a straight line, from the place at t */
  beyond(t: number, far: number): number;
}

const isCurve = (d: Obj['data']): d is Curve => d !== null && 'splines' in d;
export const curveOf = (o: Obj): Curve | undefined => (isCurve(o.data) ? o.data : undefined);

/** once: a closed path ends where it starts, and goes on straight like an open one */
export function pathOf(o: Obj, once = false): Path | undefined {
  const curve = curveOf(o);
  const spline = curve?.splines[0];
  if (!curve || !spline) return undefined;
  const cyclic = spline.useCyclicU;
  const { pts: all, first, last } = samples(spline);
  const pts = distinct(all, cyclic);
  if (pts.length < 2) return undefined;
  const flat = curve.dimensions === '2D';
  // A closed flat curve goes round clockwise, whichever way its points do
  if (flat && cyclic && pts.reduce((sum, p, i) => sum + cross(pts[i - 1]?.co ?? pts.at(-1)?.co ?? p.co, p.co)[2], 0) > 0) pts.reverse();
  const dirs = tangents(pts, cyclic, first, last);
  // A flat curve is not twisted along: it stands the same way up everywhere
  const turns = flat ? dirs.map(vecToQuat) : frames(dirs, pts, cyclic, curve);
  const stops = pts.map((p, i): On => ({ co: p.co, turn: turns[i] ?? [1, 0, 0, 0], radius: p.radius }));
  // Walked along once, a closed one has no radius where it ends in Blender
  if (cyclic) stops.push(...stops.slice(0, 1).map((s) => (once ? { ...s, radius: 0 } : s)));
  const from = [0];
  stops.forEach((s, i) => {
    const before = stops[i - 1];
    if (before) from.push((from[i - 1] ?? 0) + length(sub(s.co, before.co)));
  });
  const long = from.at(-1) ?? 0;
  const path: Path = {
    cyclic,
    stops,
    length: long,
    beyond(t, far) {
      const [here, start, count] = [path.at(t).co, t * long, stops.length - 1];
      for (let k = 0; k < count; k++) {
        const end = from[k + 1] ?? 0;
        const b = stops[k + 1]?.co;
        if (!b || end <= start || length(sub(b, here)) < far) continue;
        const begin = Math.max(start, from[k] ?? 0);
        const a = begin > start ? (stops[k]?.co ?? here) : here;
        return (begin + reaches(a, sub(b, a), here, far) * (end - begin)) / long;
      }
      // Past the end it goes on straight
      const [before, last] = [stops.at(-2)?.co ?? here, stops.at(-1)?.co ?? here];
      return (long + reaches(last, normalize(sub(last, before)), here, far)) / long;
    },
    place(t) {
      const far = (cyclic && !once ? t - Math.floor(t) : t) * long;
      const i = Math.max(0, Math.min(stops.length - 2, from.findLastIndex((x) => x <= far)));
      const [start = 0, end = 0] = [from[i], from[i + 1]];
      return { i, share: end > start ? (far - start) / (end - start) : 0 };
    },
    at(t) {
      const { i, share } = path.place(t);
      const [a, b] = [stops[i], stops[i + 1]];
      if (!a || !b) throw new RangeError('A path of one point');
      const within = Math.max(0, Math.min(1, share));
      return { co: add(a.co, scale(sub(b.co, a.co), share)), turn: slerp(a.turn, b.turn, within), radius: a.radius + (b.radius - a.radius) * within };
    }
  };
  return path;
}

/** How many times `way` from `a` it is to where the line leaves the ball of radius `far` about `from` */
function reaches(a: Vec3, way: Vec3, from: Vec3, far: number): number {
  const w = sub(a, from);
  const [all, half, rest] = [dot(way, way), dot(w, way), dot(w, w) - far * far];
  return (Math.sqrt(Math.max(0, half * half - all * rest)) - half) / all;
}
