// The curves of Float Curve, RGB Curves and Vector Curves, and of a modifier's falloff: their points, and what they
// give, read as in Blender from a table of 257 values that is made of the curve when it is updated
import { f32 } from './math';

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
  tables?: CurveTable[];
}

type Vec = [number, number];
/** An end of a curve: its point, and the way on from there */
interface End {
  at: Vec;
  way: Vec;
}
interface CurveTable {
  from: number;
  to: number;
  y: Float32Array;
  start: End;
  end: End;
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

/** How many pieces a table has */
export const STEPS = 256;
/** How many places of the curve between two points a table is made of, in straight lines */
const PLACES = 32;
/** How far up a curve is right beyond an end that it leaves straight up */
const STEEP = 10000;

// All in 32-bit floats: where two points are in the same place, what is lost on the way says which of them the table takes
const sub = (a: Vec, b: Vec): Vec => [f32(a[0] - b[0]), f32(a[1] - b[1])];
/** A place and so many times a way from it */
const along = (a: Vec, way: Vec, by: number): Vec => [f32(a[0] + f32(way[0] * by)), f32(a[1] + f32(way[1] * by))];
const long = ([x, y]: Vec): number => f32(Math.sqrt(f32(f32(x * x) + f32(y * y))));
const [THIRD, ROUND] = [f32(1 / 3), f32(2.5614)];

/** Where the handles of a curve's points are, before and after each */
function handlesOf(ps: CurvePoint[]): { left: Vec; right: Vec }[] {
  const all = ps.map((p, i) => {
    const [before, after] = [ps[i - 1], ps[i + 1]];
    const at: Vec = [p.x, p.y];
    // An end has the neighbor it has on its other side too
    const beside = before ?? after;
    const other: Vec = !beside ? [0, 0] : beside === before ? sub(at, [beside.x, beside.y]) : sub([beside.x, beside.y], at);
    const [into, on] = [other, after ? sub([after.x, after.y], at) : other];
    if (p.handle === 'VECTOR') return { left: along(at, into, -THIRD), right: along(at, on, THIRD) };
    const [a, b] = [long(into) || 1, long(on) || 1];
    const way: Vec = [f32(f32(on[0] / b) + f32(into[0] / a)), f32(f32(on[1] / b) + f32(into[1] / a))];
    const by = f32(long(way) * ROUND);
    // With no way to point in they are where Blender starts them
    if (!by) return { left: [0, 0] satisfies Vec, right: [0, 0] satisfies Vec };
    const [left, right] = [along(at, way, -f32(a / by)), along(at, way, f32(b / by))];
    if (p.handle === 'AUTO_CLAMPED' && before && after) {
      // Level where the curve turns, and never past a neighbor's height
      if (into[1] * on[1] <= 0) left[1] = right[1] = p.y;
      else {
        if ((left[1] - before.y) * into[1] < 0) left[1] = before.y;
        if ((after.y - right[1]) * on[1] < 0) right[1] = after.y;
      }
    }
    return { left, right };
  });
  // An automatic end points at the handle beside it, as far as that lies on its own side
  const aim = (i: number, near: Vec | undefined, side: 'left' | 'right'): void => {
    const [p, h] = [ps[i], all[i]];
    if (!p || !h || !near || p.handle !== 'AUTO') return;
    const at: Vec = [p.x, p.y];
    const way = sub([side === 'right' ? Math.max(near[0], p.x) : Math.min(near[0], p.x), near[1]], at);
    const l = long(way);
    if (l) h[side] = along(at, way, f32(long(sub(h[side], at)) / l));
  };
  const n = ps.length;
  if (n > 2) {
    aim(0, all[1]?.left, 'right');
    aim(n - 1, all[n - 2]?.right, 'left');
  }
  return all;
}

/** One of the numbers of a Bézier curve at even steps, each from the one before */
function stepped(a: number, b: number, c: number, d: number): number[] {
  const n = PLACES - 1;
  const one = f32(f32(3 * f32(b - a)) / n);
  const two = f32(f32(3 * f32(f32(a - 2 * b) + c)) / n ** 2);
  const three = f32(f32(f32(d - a) + f32(3 * f32(b - c))) / n ** 3);
  let v = a;
  let by = f32(f32(one + two) + three);
  let turn = f32(2 * two + f32(6 * three));
  return Array.from({ length: PLACES }, () => {
    const now = v;
    v = f32(v + by);
    by = f32(by + turn);
    turn = f32(turn + f32(6 * three));
    return now;
  });
}

/** The places of a curve that its table is made of */
function placesOf(ps: CurvePoint[], handles: { left: Vec; right: Vec }[]): { x: number[]; y: number[] } {
  const out: { x: number[]; y: number[] } = { x: [], y: [] };
  for (let i = 0; i + 1 < ps.length; i++) {
    const [p, q, from, to] = [ps[i], ps[i + 1], handles[i]?.right, handles[i + 1]?.left];
    if (!p || !q || !from || !to) continue;
    const [a, d]: [Vec, Vec] = [[p.x, p.y], [q.x, q.y]];
    // Handles that would run over each other are both cut to where they meet
    const [ahead, back] = [sub(from, a), sub(to, d)];
    const [gap, both] = [f32(d[0] - a[0]), f32(Math.abs(ahead[0]) + Math.abs(back[0]))];
    const [b, c] = both > gap ? [along(a, ahead, f32(gap / both)), along(d, back, f32(gap / both))] : [from, to];
    out.x.push(...stepped(a[0], b[0], c[0], d[0]));
    out.y.push(...stepped(a[1], b[1], c[1], d[1]));
  }
  return out;
}

/** What a curve gives beyond one of its ends. One that has no way on from there (two points in one place) stays level, where Blender gives no number */
const beyond = ({ at, way }: End, x: number, extend: CurveMapping['extend']): number =>
  extend === 'HORIZONTAL' || (!way[0] && !way[1]) ? at[1] : at[1] + (way[0] ? ((x - at[0]) * way[1]) / way[0] : (x < at[0]) === way[1] > 0 ? -STEEP : STEEP);

function tableOf(ps: CurvePoint[], { clip, extend }: CurveMapping): CurveTable {
  const [first = newPoint(), last = first] = [ps[0], ps.at(-1)];
  const [a, b]: [Vec, Vec] = [[first.x, first.y], [last.x, last.y]];
  const handles = handlesOf(ps);
  const start: End = { at: a, way: sub(handles[0]?.right ?? a, a) };
  const end: End = { at: b, way: sub(b, handles.at(-1)?.left ?? b) };
  const [from, to] = [Math.min(clip[0], first.x), Math.max(clip[2], last.x)];
  const places = placesOf(ps, handles);
  const place = (i: number): Vec => [places.x[i] ?? first.x, places.y[i] ?? first.y];
  const top = places.x.length - 1;
  const y = new Float32Array(STEPS + 1);
  const step = f32(f32(to - from) / STEPS);
  let i = 1;
  for (let k = 0; k <= STEPS; k++) {
    const x = Math.min(to, f32(from + f32(k * step)));
    if (x < first.x || x > last.x) {
      y[k] = beyond(x < first.x ? start : end, x, extend);
      continue;
    }
    while (i < top && place(i)[0] <= x) i++;
    const [[x0, y0], [x1, y1]] = [place(i - 1), place(i)];
    y[k] = x >= x1 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  // Beyond the table it goes on from the table's own ends
  return { from, to, y, start: { at: [from, y[0] ?? 0], way: start.way }, end: { at: [to, y[STEPS] ?? 0], way: end.way } };
}
const tablesOf = (m: CurveMapping): CurveTable[] => m.curves.map((ps) => tableOf(ps, m));

/** Makes the tables where there are none yet, as Blender does before a curve is read */
export const initialize = (m: CurveMapping): CurveTable[] => (m.tables ??= tablesOf(m));
/** Puts the points in order and the curves in use as they are now. Selected points are moved together into the clipping bounds */
export function update(m: CurveMapping): void {
  const { clip: [x0, y0, x1, y1] } = m;
  for (const ps of m.curves) {
    if (m.useClip) {
      const by: Vec = [0, 0];
      const chosen = ps.filter((p) => p.select);
      for (const { x, y } of chosen) {
        if (x < x0) by[0] = Math.max(by[0], x0 - x);
        if (x > x1) by[0] = Math.min(by[0], x1 - x);
        if (y < y0) by[1] = Math.max(by[1], y0 - y);
        if (y > y1) by[1] = Math.min(by[1], y1 - y);
      }
      for (const p of chosen) [p.x, p.y] = [f32(p.x + by[0]), f32(p.y + by[1])];
    }
    ps.sort((a, b) => a.x - b.x);
  }
  m.tables = tablesOf(m);
}

/** A curve as it is read: where its table goes from and to, and what it gives at a place */
export interface CurveReader {
  from: number;
  to: number;
  at: (x: number) => number;
}
export const readersOf = (m: CurveMapping): CurveReader[] =>
  (m.tables ?? tablesOf(m)).map(({ from, to, y, start, end }) => {
    const by = STEPS / (to - from);
    return {
      from,
      to,
      at: (x) => {
        if (x < from || x > to) return beyond(x < from ? start : end, x, m.extend);
        const p = (x - from) * by;
        const k = Math.floor(p);
        const a = y[k] ?? 0;
        return a + ((y[k + 1] ?? a) - a) * (p - k);
      }
    };
  });
