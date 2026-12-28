// The curves of Float Curve, RGB Curves and Vector Curves, and of a modifier's falloff: their points, and what they
// give, as they were when last updated
import { add, at, f32, f32v, length, normalize, scale, sub, type Vec3 } from './math';
import { automatic } from './spline';

export const POINT_HANDLES = ['AUTO', 'AUTO_CLAMPED', 'VECTOR'] as const;
export const EXTENDS = ['HORIZONTAL', 'EXTRAPOLATED'] as const;
export const TONES = ['STANDARD', 'FILMLIKE'] as const;
export interface CurvePoint {
  x: number;
  y: number;
  handle: (typeof POINT_HANDLES)[number];
  select: boolean;
}
export interface CurveMapping {
  curves: CurvePoint[][];
  useClip: boolean;
  /** min_x, min_y, max_x, max_y */
  clip: [number, number, number, number];
  extend: (typeof EXTENDS)[number];
  tone: (typeof TONES)[number];
  black: number[];
  white: number[];
  /** What the curves gave when they were last updated: changed points count from the next update on */
  tables?: CurveReader[];
}

const newPoint = (): CurvePoint => ({ x: 0, y: 0, handle: 'AUTO', select: false });
/** The curves a new node of a type has */
export function startMapping(idname: string): CurveMapping | undefined {
  const [count, low] = idname === 'ShaderNodeFloatCurve' ? [1, 0] : idname === 'ShaderNodeRGBCurve' ? [4, 0] : idname === 'ShaderNodeVectorCurve' ? [3, -1] : [0, 0];
  return count ? newMapping(count, low) : undefined;
}
function newMapping(count: number, low: number): CurveMapping {
  const curves = Array.from({ length: count }, () => [{ ...newPoint(), x: low, y: low }, { ...newPoint(), x: 1, y: 1 }]);
  return { curves, useClip: true, clip: [low, low, 1, 1], extend: 'EXTRAPOLATED', tone: 'STANDARD', black: [0, 0, 0], white: [1, 1, 1] };
}

/** The setting of a modifier that is a curve drawn by hand, by the modifier's type: what falloff_type CURVE goes by */
const FALLOFFS: Record<string, string | undefined> = { HOOK: 'falloff_curve', WARP: 'falloff_curve', VERTEX_WEIGHT_EDIT: 'map_curve', VERTEX_WEIGHT_PROXIMITY: 'map_curve' };
export const falloffName = (type: string): string | undefined => FALLOFFS[type];
export const newFalloff = (): CurveMapping => newMapping(1, 0);
export const isMapping = (v: unknown): v is CurveMapping => typeof v === 'object' && v !== null && 'curves' in v && 'useClip' in v;

/** How many even steps a render reads a curve at */
export const STEPS = 256;

/** A curve is drawn by hand as Bézier pieces, each a line of this many steps */
const PIECES = 31;
/** How far up or down a curve is beyond an end where it goes straight up or down */
const FAR = 10000;

/** The handles of the points, from them: to the left and to the right, none longer than what is between two points allows */
function handlesOf(points: CurvePoint[], places: Vec3[]): [Vec3, Vec3][] {
  const way = (k: number): Vec3 | undefined => places[k] && places[k + 1] && sub(places[k + 1] ?? [0, 0, 0], places[k] ?? [0, 0, 0]);
  const out = points.map(({ handle }, k): [Vec3, Vec3] => {
    const [before = [0, 0, 0], after = [0, 0, 0]] = [way(k - 1) ?? way(k), way(k) ?? way(k - 1)];
    const [left, right] = (handle !== 'VECTOR' && automatic(before, after, Infinity)) || [scale(before, -1 / 3), scale(after, 1 / 3)];
    if (handle !== 'AUTO_CLAMPED' || !way(k - 1) || !way(k)) return [left, right];
    // Level where the points turn, else no farther up or down than the next one
    const level = before[1] * after[1] <= 0;
    const held = (h: Vec3, to: number): Vec3 => [h[0], level ? 0 : Math.sign(h[1]) * Math.min(Math.abs(h[1]), Math.abs(to)), 0];
    return [held(left, before[1]), held(right, after[1])];
  });
  // An automatic handle at an end points at the handle that comes toward it, but never out of the curve
  const last = points.length - 1;
  for (const [k, side, to] of [[0, 1, 1], [last, 0, last - 1]] as const) {
    const [own, beside, from, next] = [out[k], out[to], places[k], places[to]];
    if (points[k]?.handle !== 'AUTO' || last < 2 || !own || !beside || !from || !next) continue;
    const [x, y] = sub(add(next, beside[1 - side] ?? next), from);
    own[side] = scale(normalize([side ? Math.max(0, x) : Math.min(0, x), y, 0]), length(own[side]));
  }
  // Two that would run past each other are both cut
  for (let k = 0; k < last; k++) {
    const [a, b, w] = [out[k], out[k + 1], way(k)?.[0] ?? 0];
    if (!a || !b) continue;
    const both = a[1][0] - b[0][0];
    if (both > w) [a[1], b[0]] = [scale(a[1], w / both), scale(b[0], w / both)];
  }
  return out;
}

function readerOf(points: CurvePoint[], m: CurveMapping): CurveReader {
  const places = points.map(({ x, y }): Vec3 => [x, y, 0]);
  const handles = handlesOf(points, places);
  const drawn: Vec3[] = places.slice(0, 1);
  for (let k = 0; k + 1 < places.length; k++) {
    const [a, b, right, left] = [places[k], places[k + 1], handles[k]?.[1], handles[k + 1]?.[0]];
    if (!a || !b || !right || !left) continue;
    const [p, q] = [add(a, right), add(b, left)];
    for (let i = 1; i <= PIECES; i++) {
      const [t, u] = [i / PIECES, 1 - i / PIECES];
      drawn.push(f32v(add(add(scale(a, u ** 3), scale(p, 3 * u * u * t)), add(scale(q, 3 * u * t * t), scale(b, t ** 3)))));
    }
  }
  const [first, last]: [Vec3, Vec3] = [drawn[0] ?? [0, 0, 0], drawn.at(-1) ?? [0, 0, 0]];
  /** What is beyond a place, there at y: level, or the way the handle of the end points; one that goes straight up ends far away. A changed extend counts at once */
  const beyond = (x0: number, y: number, [w, h]: Vec3) => (x: number): number => (m.extend === 'HORIZONTAL' ? y : w ? y + (h / w) * (x - x0) : y + Math.sign(h) * FAR);
  // Straight up from one point to the next there is no room for handles
  const toward = (handle: Vec3 | undefined, end: Vec3, next: Vec3): Vec3 => (handle && length(handle) ? scale(handle, -1) : sub(end, next));
  const out = toward(handles[0]?.[1], first, places[1] ?? first);
  const on = toward(handles.at(-1)?.[0], last, places.at(-2) ?? last);
  const [before, after] = [beyond(first[0], first[1], out), beyond(last[0], last[1], on)];
  const [from, to] = [Math.min(m.clip[0], first[0]), Math.max(m.clip[2], last[0])];
  let k = 0;
  const table = Float32Array.from({ length: STEPS + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / STEPS;
    if (x < first[0]) return before(x);
    if (x > last[0]) return after(x);
    // Of points above each other the last counts, but at the end the first
    while (x < last[0] ? (drawn[k + 1]?.[0] ?? Infinity) <= x : (drawn[k + 1]?.[0] ?? Infinity) < x) k++;
    const [a, b] = [drawn[k] ?? first, drawn[k + 1] ?? last];
    return b[0] > a[0] ? a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]) : b[1];
  });
  const [lower, upper] = [beyond(from, at(table, 0), out), beyond(to, at(table, STEPS), on)];
  return {
    from,
    to,
    at: (x) => {
      if (x < from) return lower(x);
      if (x > to) return upper(x);
      const p = ((x - from) / (to - from)) * STEPS;
      const i = Math.min(STEPS - 1, Math.floor(p));
      return f32(at(table, i) + (p - i) * (at(table, i + 1) - at(table, i)));
    }
  };
}
const readersNow = (m: CurveMapping): CurveReader[] => m.curves.map((ps) => readerOf(ps, m));

/** Makes the curves ready where they are not yet, as Blender does before one is read */
export const initialize = (m: CurveMapping): CurveReader[] => (m.tables ??= readersNow(m));
/** Puts the points in order and the curves in use as they are now. Selected points are moved together into the clipping bounds */
export function update(m: CurveMapping): void {
  for (const points of m.curves) {
    const chosen = m.useClip ? points.filter((p) => p.select) : [];
    for (const [axis, low, high] of [['x', m.clip[0], m.clip[2]], ['y', m.clip[1], m.clip[3]]] as const) {
      // As far as the one farthest outside asks; where they are on both sides, the last of them decides
      const by = chosen.reduce((so, { [axis]: v }) => (v > high ? Math.min(so, high - v) : v < low ? Math.max(so, low - v) : so), 0);
      for (const p of chosen) p[axis] = f32(p[axis] + by);
    }
    points.sort((a, b) => a.x - b.x);
  }
  m.tables = readersNow(m);
}

/** A curve as it is read: where it goes from and to, and what it gives at a place */
export interface CurveReader {
  from: number;
  to: number;
  at: (x: number) => number;
}
export const readersOf = (m: CurveMapping): CurveReader[] => m.tables ?? readersNow(m);
