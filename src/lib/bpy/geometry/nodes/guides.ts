// Which guide curves a point goes by, how each turns to it, and where along a guide its points are taken
import { at, axisAngleToQuat, cross, dot, f32, length, normalize, quatToMat, sub, transformDir, type Vec3 } from '../../math';
import type { Share } from '../curve-eval';

export const vec = (a: ArrayLike<number>, i: number): Vec3 => [at(a, i * 3), at(a, i * 3 + 1), at(a, i * 3 + 2)];

/** A guide and how much of a curve is its */
export type Near = { guide: number; share: number };
export interface Guide {
  id: number;
  root: Vec3;
}

/** How far from a guide a point is at least taken to be, so that a guide in its very place has a share too */
const LEAST_FAR = 1e-6;

/** For a point, the guides of a group nearest to it with their shares: by how near each is, less what the next one left
 * out would have, so that a guide's share is nothing where it stops being among the nearest. The nearest is first */
export function nearestGuides(all: Guide[], most: number): (p: Vec3) => Near[] {
  const sorted = [...all].sort((a, b) => a.root[0] - b.root[0] || a.id - b.id);
  return (p) => {
    let from = 0;
    for (let to = sorted.length; from < to; ) {
      const mid = (from + to) >> 1;
      if ((sorted[mid]?.root[0] ?? 0) < p[0]) from = mid + 1;
      else to = mid;
    }
    const best: { id: number; far: number }[] = [];
    // Outwards along X, until those further on cannot be near enough
    let [before, after] = [from - 1, from];
    for (;;) {
      const [a, b] = [sorted[before], sorted[after]];
      const left = a ? p[0] - a.root[0] : Infinity;
      const right = b ? b.root[0] - p[0] : Infinity;
      const next = left < right ? a : b;
      const reach = best.length > most ? (best.at(-1)?.far ?? Infinity) : Infinity;
      if (!next || Math.min(left, right) > reach) break;
      if (left < right) before--;
      else after++;
      const one = { id: next.id, far: length(sub(next.root, p)) };
      const i = best.findIndex((x) => x.far > one.far || (x.far === one.far && x.id > one.id));
      best.splice(i < 0 ? best.length : i, 0, one);
      best.length = Math.min(best.length, most + 1);
    }
    const weight = (far: number): number => 1 / Math.max(far, LEAST_FAR);
    const last = best.length > most ? weight(best[most]?.far ?? 0) : 0;
    const shares = best.slice(0, most).map((x) => ({ guide: x.id, share: weight(x.far) - last }));
    const whole = shares.reduce((sum, x) => sum + x.share, 0);
    return whole > 0 ? shares.map((x) => ({ guide: x.guide, share: x.share / whole })) : [];
  };
}

/** A direction straight across from another: as much along the two axes the other goes least along, and along the third what makes it straight */
function across(v: Vec3): Vec3 {
  const sizes = v.map(Math.abs);
  const main = sizes.lastIndexOf(Math.max(...sizes));
  const out: Vec3 = [1, 1, 1];
  out[main] = -v.reduce((sum, x, k) => (k === main ? sum : sum + x), 0) / at(v, main);
  return normalize(out);
}
/** The turn that takes one direction to another, the short way */
export function turn(from: Vec3, to: Vec3): (v: Vec3) => Vec3 {
  const [a, b] = [normalize(from), normalize(to)];
  if (a.every((x, k) => x === b[k])) return (v) => v;
  const axis = cross(a, b);
  const sin = length(axis);
  const m = sin < 1e-6 ? undefined : quatToMat(axisAngleToQuat(normalize(axis), Math.atan2(sin, dot(a, b))));
  if (m) return (v) => transformDir(m, v);
  if (dot(a, b) > 0) return (v) => v;
  const pole = across(a);
  return (v) => {
    const along = 2 * dot(pole, v);
    return [along * pole[0] - v[0], along * pole[1] - v[1], along * pole[2] - v[2]];
  };
}

/** How far apart two places are, each step rounded as Blender's build for this kind of processor does */
function apart(a: Vec3, b: Vec3): number {
  const [x, y, z] = [f32(b[0] - a[0]), f32(b[1] - a[1]), f32(b[2] - a[2])];
  return f32(Math.sqrt(f32(z * z + f32(y * y + f32(x * x)))));
}
/** Where a guide has each of n points spread evenly along the straight lines between its points: which two and how far
 * between, in Blender's short floats, as a whole number halfway is rounded by the last digit */
export function spread(co: ArrayLike<number>, from: number, count: number): (n: number) => Share[][] {
  const lengths = [0];
  for (let i = 1; i < count; i++) lengths.push(f32(at(lengths, i - 1) + apart(vec(co, from + i - 1), vec(co, from + i))));
  const whole = at(lengths, count - 1);
  return (n) => {
    let i = 0;
    return Array.from({ length: n }, (_, k): Share[] => {
      const along = n > 1 ? f32((whole * k) / (n - 1)) : 0;
      while (i < count - 2 && at(lengths, i + 1) < along) i++;
      const step = f32(at(lengths, i + 1) - at(lengths, i));
      const u = step > 0 ? Math.min(1, f32(f32(along - at(lengths, i)) * f32(1 / step))) : 0;
      return count > 1 ? [[from + i, f32(1 - u)], [from + i + 1, u]] : [[from, 1]];
    });
  };
}
