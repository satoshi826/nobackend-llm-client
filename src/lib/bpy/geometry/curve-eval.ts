// Curves as they are drawn: the points between a curve's own, how far along the curve each is, and the frame (a
// tangent and a normal) at each
import { add, at, cross, dot, f32, length, normalize, scale, slerp, sub, type Quat, type Vec3 } from '../math';
import { Curves, rowOf, WIDTH, type Attr, type Attrs } from './set';

export const [CATMULL_ROM, POLY, BEZIER, NURBS] = [0, 1, 2, 3] as const;
/** The kinds of a Bézier point's handles, as handle_type_left and handle_type_right count them */
export const [FREE, AUTO, VECTOR, ALIGN] = [0, 1, 2, 3] as const;
/** What the attribute knots_mode says of a NURBS curve's knots */
const [, ENDPOINT, BEZIER_KNOTS, ENDPOINT_BEZIER] = [0, 1, 2, 3] as const;
/** What the attribute normal_mode says: the default turns the normal as little as it can along the curve */
const [Z_UP, CUSTOM] = [1, 2] as const;

export type Share = readonly [from: number, share: number];
const vecAt = (a: ArrayLike<number>, i: number): Vec3 => [at(a, i * 3), at(a, i * 3 + 1), at(a, i * 3 + 2)];
export const numberOf = (c: Curves, name: string, i: number, other: number): number => {
  const a = c.attrs.get(name);
  return a ? at(a.a, i) : other;
};
export const typeOf = (c: Curves, i: number): number => numberOf(c, 'curve_type', i, POLY);
/** Curves taken from others, without the attributes that no curve of their kinds goes by */
export function usedOnly(c: Curves): Curves {
  const types = Array.from({ length: c.curveCount }, (_, i) => typeOf(c, i));
  const unused = [
    ...(types.includes(BEZIER) ? [] : ['handle_left', 'handle_right', 'handle_type_left', 'handle_type_right']),
    ...(types.includes(NURBS) ? [] : ['nurbs_order', 'nurbs_weight', 'knots_mode']),
    ...(types.some((t) => t !== POLY) ? [] : ['resolution'])
  ];
  return new Curves(c.offsets.slice(), new Map([...c.attrs].filter(([name]) => !unused.includes(name))));
}
export const isCyclic = (c: Curves, i: number): boolean => numberOf(c, 'cyclic', i, 0) !== 0;

/** New elements, each made of shares of some old ones */
export class Mix {
  private readonly start = [0];
  private readonly from: number[] = [];
  private readonly part: number[] = [];
  get n(): number {
    return this.start.length - 1;
  }
  add(...shares: Share[]): void {
    for (const [from, part] of shares) {
      if (part === 0) continue;
      this.from.push(from);
      this.part.push(part);
    }
    this.start.push(this.from.length);
  }
  /** The old elements that a new one is made of */
  sources(i: number): number[] {
    return this.from.slice(at(this.start, i), at(this.start, i + 1));
  }
  /** An attribute's values on the new elements: whole numbers rounded, a switch on from the half. adds: how
   * Blender adds up an element's whole numbers, where it is known: in 64 bits, or in steps of 32 */
  of(a: Attr, adds?: (i: number) => 32 | 64): Attr {
    const whole = a.t === 'INT';
    const w = WIDTH[a.t];
    const out = rowOf(a.t, this.n);
    for (let i = 0; i < this.n; i++) {
      const [s, e] = [at(this.start, i), at(this.start, i + 1)];
      if (a.t === 'ROTATION' && e - s === 2) {
        const q = (j: number): Quat => {
          const f = at(this.from, j) * 4;
          return [at(a.a, f), at(a.a, f + 1), at(a.a, f + 2), at(a.a, f + 3)];
        };
        out.set(slerp(q(s), q(s + 1), at(this.part, s + 1)), i * 4);
        continue;
      }
      // A whole number alone stays as it is, also where 32 bits of a float do not hold it
      if (whole && e - s === 1 && at(this.part, s) === 1) {
        out[i] = at(a.a, at(this.from, s));
        continue;
      }
      // Colors kept as bytes and whole numbers are rounded after this, so they take the rounding of Blender's 32 bits
      const bits = whole ? adds?.(i) : undefined;
      const short = a.t === 'RGBA' || bits === 32;
      for (let k = 0; k < w; k++) {
        let sum = 0;
        if (short) for (let j = s; j < e; j++) sum = f32(sum + f32(f32(at(a.a, at(this.from, j) * w + k)) * f32(at(this.part, j))));
        else for (let j = s; j < e; j++) sum += at(a.a, at(this.from, j) * w + k) * (bits ? f32(at(this.part, j)) : at(this.part, j));
        out[i * w + k] = a.t === 'BOOLEAN' ? Number(f32(sum) >= 0.5) : whole ? Math.sign(sum) * Math.round(Math.abs(bits ? sum : f32(sum))) : sum;
      }
    }
    return { ...a, a: out };
  }
}

/** The four points of the Bézier curve that is the part of another from u to v */
export function part([a, b, c, d]: readonly [Vec3, Vec3, Vec3, Vec3], u: number, v: number): [Vec3, Vec3, Vec3, Vec3] {
  // Each of them is the curve's blossom at three places, every one u or v
  const at3 = (r: number, s: number, t: number): Vec3 => {
    const mix = (x: Vec3, y: Vec3, k: number): Vec3 => add(scale(x, 1 - k), scale(y, k));
    const [ab, bc, cd] = [mix(a, b, r), mix(b, c, r), mix(c, d, r)];
    return mix(mix(ab, bc, s), mix(bc, cd, s), t);
  };
  return [at3(u, u, u), at3(u, u, v), at3(u, v, v), at3(v, v, v)];
}

/** How much the points before, at, after and two after count, a share of the way from a point of a Catmull-Rom curve to the next */
function catmullRom(u: number): [number, number, number, number] {
  const [u2, u3] = [u * u, u * u * u];
  return [(-u3 + 2 * u2 - u) / 2, (3 * u3 - 5 * u2 + 2) / 2, (-3 * u3 + 4 * u2 + u) / 2, (u3 - u2) / 2];
}

/** One curve's own points, and the steps from each to the next */
export class Spline {
  readonly type: number;
  readonly cyclic: boolean;
  /** The first of its points among all */
  readonly from: number;
  readonly n: number;
  /** Steps from point to point: one more when the curve is closed */
  readonly segments: number;
  private readonly c: Curves;
  constructor(c: Curves, i: number) {
    this.c = c;
    this.type = typeOf(c, i);
    this.cyclic = isCyclic(c, i);
    this.from = at(c.offsets, i);
    this.n = at(c.offsets, i + 1) - this.from;
    this.segments = this.cyclic && this.n > 1 ? this.n : Math.max(0, this.n - 1);
  }
  /** The number among all of one of its points; past the end of a closed curve it goes on from the start */
  point(k: number): number {
    return this.from + (this.cyclic ? (k + this.n) % this.n : Math.max(0, Math.min(this.n - 1, k)));
  }
  /** What a place a share of the way along a step is made of */
  shares(step: number, u: number): Share[] {
    if (this.type !== CATMULL_ROM) return [[this.point(step), 1 - u], [this.point(step + 1), u]];
    // Of two points in a closed curve neither has another neighbor: it goes as in an open one
    const [a, b] = this.n === 2 ? [step, step + 1] : [step - 1, step + 2];
    return catmullRom(u).map((w, j): Share => [this.point([a, step, step + 1, b][j] ?? step), w]);
  }
  private handle(name: string, k: number, type: string): { co: Vec3; vector: boolean } {
    const a = this.c.attrs.get(name);
    return { co: a ? vecAt(a.a, k) : this.co(k), vector: numberOf(this.c, type, k, FREE) === VECTOR };
  }
  co(p: number): Vec3 {
    return vecAt(this.c.attrs.get('position')?.a ?? [], p);
  }
  /** The Bézier curve of a step, and whether it is a straight line by its handles */
  bezier(step: number): { points: [Vec3, Vec3, Vec3, Vec3]; straight: boolean } {
    const [a, b] = [this.point(step), this.point(step + 1)];
    const [right, left] = [this.handle('handle_right', a, 'handle_type_right'), this.handle('handle_left', b, 'handle_type_left')];
    return { points: [this.co(a), right.co, left.co, this.co(b)], straight: right.vector && left.vector };
  }
}

/** Where on a drawn curve something is: a share of the way from one of the drawn points to another */
export interface Place {
  a: number;
  b: number;
  u: number;
}

/** What a point at a place is made of, from the drawn points */
export const sharesAt = ({ a, b, u }: Place): Share[] => [[a, 1 - u], [b, u]];

export class Drawn {
  readonly curves: Curves;
  /** The drawn points of curve i are those from offsets[i] to offsets[i + 1] */
  readonly offsets: number[] = [0];
  readonly splines: Spline[] = [];
  /** What each drawn point is made of */
  readonly mix = new Mix();
  /** Which drawn point each of the curves' own points is; a NURBS curve does not go through its own */
  readonly own: Int32Array;
  readonly co: Float32Array;
  /** How far along its curve each drawn point is, and after each curve's last point the length of the whole */
  private readonly along: Float32Array;

  constructor(curves: Curves) {
    this.curves = curves;
    this.own = new Int32Array(curves.pointCount).fill(-1);
    const bezier: [number, Vec3][] = [];
    for (let i = 0; i < curves.curveCount; i++) {
      const s = new Spline(curves, i);
      this.splines.push(s);
      const res = Math.max(1, numberOf(curves, 'resolution', i, 12));
      if (s.type === NURBS) nurbs(curves, s, i, res, this.mix);
      else {
        for (let k = 0; k < s.n; k++) {
          this.own[s.from + k] = this.mix.n;
          this.mix.add([s.from + k, 1]);
          if (s.type === POLY || k >= s.segments) continue;
          const b = s.type === BEZIER ? s.bezier(k) : undefined;
          for (let j = 1; j < (b?.straight ? 1 : res); j++) {
            if (b) bezier.push([this.mix.n, part(b.points, j / res, j / res)[0]]);
            this.mix.add(...s.shares(k, j / res));
          }
        }
      }
      this.offsets.push(this.mix.n);
    }
    const position = curves.attrs.get('position');
    this.co = position ? Float32Array.from(this.mix.of(position).a) : new Float32Array(this.mix.n * 3);
    for (const [p, co] of bezier) this.co.set(co, p * 3);
    this.along = new Float32Array(this.mix.n + this.splines.length);
    this.splines.forEach((s, i) => {
      const [from, to] = [at(this.offsets, i), at(this.offsets, i + 1)];
      for (let p = from + 1; p < to; p++) this.along[p + i] = at(this.along, p + i - 1) + length(sub(this.at(p), this.at(p - 1)));
      if (to > from) this.along[to + i] = at(this.along, to + i - 1) + (s.cyclic ? length(sub(this.at(from), this.at(to - 1))) : 0);
    });
  }
  /** Where a drawn point is */
  at(p: number): Vec3 {
    return vecAt(this.co, p);
  }
  /** The length of a curve */
  total(i: number): number {
    return at(this.along, at(this.offsets, i + 1) + i);
  }
  /** How far along curve i a drawn point of it is */
  far(i: number, p: number): number {
    return at(this.along, p + i);
  }
  /** The place that far along a curve */
  place(i: number, far: number): Place {
    const [from, to] = [at(this.offsets, i), at(this.offsets, i + 1)];
    const last = to - from - (this.splines[i]?.cyclic ? 0 : 1);
    let [lo, hi] = [0, Math.max(0, last - 1)];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (at(this.along, from + mid + i) <= far) lo = mid;
      else hi = mid - 1;
    }
    const [x, y] = [at(this.along, from + lo + i), at(this.along, from + lo + 1 + i)];
    const next = from + lo + 1;
    return { a: from + lo, b: next < to ? next : last > lo ? from : from + lo, u: y > x ? Math.min(1, Math.max(0, (far - x) / (y - x))) : 0 };
  }
  private ways: Float32Array | undefined;
  /** The way each curve goes at each drawn point */
  get tangents(): Float32Array {
    if (this.ways) return this.ways;
    const out = new Float32Array(this.co.length);
    this.splines.forEach((s, i) => {
      const [from, to] = [at(this.offsets, i), at(this.offsets, i + 1)];
      const ways = tangents(Array.from({ length: to - from }, (_, k) => this.at(from + k)), s.cyclic);
      if (s.type === BEZIER && !s.cyclic && s.n) {
        // An open Bézier curve starts and ends along its handles
        const [first, last] = [s.bezier(0).points, s.bezier(Math.max(0, s.n - 2)).points];
        const [a, b] = [sub(first[1], first[0]), sub(last[3], last[2])];
        if (length(a) > 0) ways[0] = normalize(a);
        if (length(b) > 0) ways[ways.length - 1] = normalize(b);
      }
      ways.forEach((w, k) => out.set(w, (from + k) * 3));
    });
    return (this.ways = out);
  }
  private sides: Float32Array | undefined;
  /** What is across the curve at each drawn point, as the curve's normal mode has it, turned by the tilt */
  get normals(): Float32Array {
    if (this.sides) return this.sides;
    const out = new Float32Array(this.co.length);
    const { curves, tangents: ways } = this;
    const [tilt, custom] = ['tilt', 'custom_normal'].map((name) => {
      const a = curves.attrs.get(name);
      return a && this.mix.of(a).a;
    });
    this.splines.forEach((s, i) => {
      const [from, to] = [at(this.offsets, i), at(this.offsets, i + 1)];
      const t = Array.from({ length: to - from }, (_, k) => vecAt(ways, from + k));
      const mode = numberOf(curves, 'normal_mode', i, 0);
      const sides = mode === CUSTOM && custom ? t.map((_, k) => normalize(vecAt(custom, from + k))) : mode === Z_UP ? t.map(level) : leastTwist(t, s.cyclic);
      sides.forEach((side, k) => out.set(tilt ? turned(side, vecAt(ways, from + k), at(tilt, from + k)) : side, (from + k) * 3));
    });
    return (this.sides = out);
  }
}

/** The way a line goes at each of its points: halfway between the steps before and after it */
function tangents(points: Vec3[], cyclic: boolean): Vec3[] {
  const n = points.length;
  const step = (k: number): Vec3 => {
    const [a, b] = [points[(k + n) % n], points[(k + 1) % n]];
    return a && b && (cyclic || (k >= 0 && k < n - 1)) ? normalize(sub(b, a)) : [0, 0, 0];
  };
  const out = points.map((_, k): Vec3 => {
    const [before, after] = [step(k - 1), step(k)];
    const sum = add(before, after);
    // Where the line turns back it goes the way of the step after
    return length(sum) > 1e-6 ? normalize(sum) : after;
  });
  // A point in the place of its neighbors goes the way of the one before it, or of the first that goes anywhere
  let way = out.find((t) => length(t) > 0) ?? [0, 0, 1];
  return out.map((t) => (way = length(t) > 0 ? t : way));
}

/** What is level across a tangent */
const level = (t: Vec3): Vec3 => (Math.abs(t[0]) + Math.abs(t[1]) < f32(1e-4) ? [1, 0, 0] : normalize([t[1], -t[0], 0]));
/** A vector turned about an axis of length 1 */
function turned(v: Vec3, axis: Vec3, a: number): Vec3 {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}
/** A normal carried from one tangent to the next, turned as little as takes one to the other */
function carried(side: Vec3, a: Vec3, b: Vec3): Vec3 {
  const axis = cross(a, b);
  const sin = length(axis);
  return sin < 1e-7 ? side : turned(side, scale(axis, 1 / sin), Math.atan2(sin, dot(a, b)));
}
function leastTwist(ways: Vec3[], cyclic: boolean): Vec3[] {
  const [first] = ways;
  if (!first) return [];
  const start = level(first);
  let [side, before] = [start, first];
  const out = ways.map((t) => {
    side = carried(side, before, t);
    before = t;
    return side;
  });
  if (!cyclic) return out;
  // Carried on to the start the normal comes back turned: each point takes its share of that
  const back = carried(side, before, first);
  const angle = Math.atan2(dot(cross(back, start), first), dot(back, start));
  return out.map((s, k) => turned(s, ways[k] ?? first, (angle * k) / ways.length));
}

/** The points of a NURBS curve: so many for each step of its knots, spaced evenly over them */
function nurbs(c: Curves, s: Spline, i: number, res: number, out: Mix): void {
  const order = numberOf(c, 'nurbs_order', i, 4);
  const mode = numberOf(c, 'knots_mode', i, 0);
  const [bezier, ends] = [mode === BEZIER_KNOTS || mode === ENDPOINT_BEZIER, mode === ENDPOINT || mode === ENDPOINT_BEZIER];
  // Too few points for the order: the line through them
  if (s.n < order) {
    for (let k = 0; k < s.n; k++) out.add([s.from + k, 1]);
    return;
  }
  // A closed curve goes on over its first points, or ends on the first one where the knots hold it to its ends
  const count = s.n + (s.cyclic ? (ends ? 1 : order - 1) : 0);
  const inner = count - order + 1;
  const knots = Array.from({ length: count + order }, (_, k) => (bezier ? Math.max(0, 1 + Math.floor((k - (ends ? 1 : 2)) / (order - 1))) : ends ? Math.max(0, Math.min(inner, k - order + 1)) : k));
  const place = (span: number, t: number): void => {
    const shares = basis(knots, order, span, t).map((w, j): Share => {
      const p = s.from + ((span - order + 1 + j) % s.n);
      return [p, w * numberOf(c, 'nurbs_weight', p, 1)];
    });
    const total = shares.reduce((sum, [, w]) => sum + w, 0);
    out.add(...shares.map(([p, w]): Share => [p, total ? w / total : 0]));
  };
  let last = 0;
  for (let k = order - 1; k < count; k++) {
    const [a, b] = [at(knots, k), at(knots, k + 1)];
    if (b <= a) continue;
    last = k;
    for (let j = 0; j < res; j++) place(k, a + ((b - a) * j) / res);
  }
  if (!s.cyclic && last) place(last, at(knots, last + 1));
}
/** How much each of the points that shape a place between knots i and i + 1 counts there (Cox and de Boor) */
function basis(knots: number[], order: number, i: number, t: number): number[] {
  let out = [1];
  for (let d = 1; d < order; d++) {
    const next = Array.from({ length: d + 1 }, () => 0);
    out.forEach((x, r) => {
      const [from, to] = [at(knots, i + 1 - d + r), at(knots, i + 1 + r)];
      const share = to > from ? x / (to - from) : 0;
      next[r] = at(next, r) + (to - t) * share;
      next[r + 1] = at(next, r + 1) + (t - from) * share;
    });
    out = next;
  }
  return out;
}

/** Puts the automatic handles of Bézier curves where their points ask for them; the curves are the caller's own copy */
export function autoHandles(c: Curves): void {
  const [left, right] = [c.attrs.get('handle_left'), c.attrs.get('handle_right')];
  if (!left || !right) return;
  for (let i = 0; i < c.curveCount; i++) {
    const s = new Spline(c, i);
    if (s.type !== BEZIER || s.n < 2) continue;
    for (let k = 0; k < s.n; k++) {
      const p = s.from + k;
      const types = [numberOf(c, 'handle_type_left', p, FREE), numberOf(c, 'handle_type_right', p, FREE)];
      const co = s.co(p);
      const last = !s.cyclic && k === s.n - 1;
      const first = !s.cyclic && k === 0;
      // An end has a neighbor as if the curve went on straight
      const da = first ? sub(s.co(s.point(k + 1)), co) : sub(co, s.co(s.point(k - 1)));
      const db = last ? da : sub(s.co(s.point(k + 1)), co);
      const [la, lb] = [length(da) || 1, length(db) || 1];
      const way = add(scale(da, 1 / la), scale(db, 1 / lb));
      const l = length(way) * 2.5614;
      const handles = [left, right].map((h, side) => {
        const [t, d, own, other] = side ? [types[1], db, lb, la] : [types[0], scale(da, -1), la, lb];
        if (t === VECTOR) return add(co, scale(d, 1 / 3));
        // An automatic handle is at most five times as long as the other, and stays where all points are in one place
        if (t === AUTO && Math.max(length(da), length(db)) > 1e-6 && l > 0) return add(co, scale(way, ((side ? 1 : -1) * Math.min(own, 5 * other)) / l));
        return vecAt(h.a, p);
      });
      // An aligned handle turns to be opposite one of another kind; two of them stay as they are
      const side = types[0] === ALIGN ? 0 : 1;
      const [own, other] = [handles[side], handles[1 - side]];
      if (types[side] === ALIGN && types[1 - side] !== ALIGN && own && other) handles[side] = aligned(co, own, other);
      [left, right].forEach((h, side) => h.a.set(handles[side] ?? co, p * 3));
    }
  }
}
/** A handle turned to be opposite another */
export const aligned = (co: Vec3, own: Vec3, other: Vec3): Vec3 => (length(sub(other, co)) > 0 ? sub(co, scale(normalize(sub(other, co)), length(sub(own, co)))) : own);

/** The attributes that say how a curve is drawn, which nothing made from it has */
const SHAPE = ['position', 'handle_left', 'handle_right', 'handle_type_left', 'handle_type_right', 'curve_type', 'cyclic', 'resolution', 'nurbs_order', 'nurbs_weight', 'knots_mode', 'tilt', 'normal_mode', 'custom_normal'];
/** What a curve's points and curves keep, on the points made from them: which of the curves each new point is of comes with */
export function carriedOver(c: Curves, mix: Mix, curveOf: ArrayLike<number>): Attrs {
  const spread = new Mix();
  for (let i = 0; i < curveOf.length; i++) spread.add([at(curveOf, i), 1]);
  return new Map([...c.attrs].filter(([name]) => !SHAPE.includes(name)).map(([name, a]) => [name, { ...(a.domain === 'CURVE' ? spread : mix).of(a), domain: 'POINT' }]));
}
