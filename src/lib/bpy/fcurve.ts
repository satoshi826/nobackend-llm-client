// The keys of an F-curve and what it gives at a frame: between two keys an ease or a cubic that their handles shape,
// outside them its first or last value or a straight line on, and its modifiers over all of that
import { eased } from './easing';
import { loops, modified } from './fmodifiers';
import { f32 } from './math';
import { unsupported, type FCurve, type KeyHandle, type Key, type Side } from './scene';

/** The frames of the first key and the last */
export function frameRange(curves: FCurve[]): [number, number] {
  const frames = curves.flatMap((c) => c.keys.map((k) => k.frame));
  return frames.length ? [Math.min(...frames), Math.max(...frames)] : [0, 0];
}

export const handleType = (k: Key, side: Side): KeyHandle => k[side] ?? 'AUTO_CLAMPED';
export const isAuto = (type: KeyHandle): boolean => type.startsWith('AUTO');
/** A handle that stays where it was put; an aligned one keeps its length */
const isHeld = (type: KeyHandle): boolean => type === 'FREE' || type === 'ALIGNED';
const SIDES = ['left', 'right'] as const satisfies Side[];
const OTHER = { left: 'right', right: 'left' } as const;

/** Keys nearer than this are at one frame */
const SAME_FRAME = 0.01;
/** Puts a value at a frame: over the key there, or as a new key that runs on like the one before it */
export function insertKey(curve: FCurve, frame: number, value: number): Key {
  settle(curve);
  const there = curve.keys.find((k) => Math.abs(k.frame - f32(frame)) < SAME_FRAME);
  if (there) {
    there.value = f32(value);
    return there;
  }
  const i = curve.keys.filter((k) => k.frame < frame).length;
  const beside = curve.keys[i - 1] ?? curve.keys[i];
  const key: Key = { frame: f32(frame), value: f32(value), interpolation: beside?.interpolation ?? (curve.whole === 'STEP' ? 'CONSTANT' : curve.whole ? 'LINEAR' : 'BEZIER') };
  curve.keys.splice(i, 0, key);
  return key;
}
/** The keys in order, their handles worked out again */
export function settle(curve: FCurve): void {
  curve.keys.sort((a, b) => a.frame - b.frame);
  delete curve.loose;
  for (const k of curve.keys) {
    for (const side of SIDES) if (k.at && !isHeld(handleType(k, side))) delete k.at[side];
  }
  const now = curve.keys.some((k) => SIDES.some((s) => handleType(k, s) === 'ALIGNED')) ? handlesOf(curve, true) : [];
  now.forEach((h, i) => {
    for (const side of SIDES) {
      const k = curve.keys[i];
      if (k?.at && handleType(k, side) === 'ALIGNED') k.at[side] = h[side];
    }
  });
}

/** Where the handles of a key are, from the key */
export type Handles = Record<Side, [number, number]>;
type Vec = [number, number];

/** What a handle's length is of the way to the next key: where the bend goes on over the keys, and where each has the mean of the slopes beside it */
const [EVEN, PLAIN] = [1 / 3, 0.3904115];

/** The way from a key to the one on a side: how many frames, and how steep */
interface Way {
  h: number;
  d: number;
}
type Ways = Partial<Record<Side, Way>>;

/**
 * The handles of the keys, those that were put somewhere as they are. An automatic one has the mean of the slopes beside
 * it; a clamped one is level where the values turn, and never past the next key's value; a vector points at the next
 * key. Then (unless the curve says not to) the bend is made to go on over the keys whose handles are both automatic,
 * level at the ends of a curve that does not go straight on, and to be none at a vector. In a loop the last key comes before the first
 */
export function handlesOf(curve: FCurve, settling = false): Handles[] {
  const { keys } = curve;
  // Those of a file are taken as it has them: Blender works them out again only when the curve is edited
  if (!settling && keys.every((k) => k.at?.left && k.at.right)) return keys.map((k) => ({ left: [...(k.at?.left ?? [0, 0])], right: [...(k.at?.right ?? [0, 0])] }));
  const n = keys.length;
  const smooth = curve.smoothing !== 'NONE';
  const part = smooth ? EVEN : PLAIN;
  const auto = keys.map((k) => SIDES.every((s) => isAuto(handleType(k, s))));
  const joined = loops(curve) && n > 1 && auto[0] === true && auto[n - 1] === true;
  const way = (from: Key | undefined, to: Key | undefined): Way | undefined => from && to && { h: to.frame - from.frame, d: (to.value - from.value) / (to.frame - from.frame) };
  const own = keys.map((k, i): Ways => ({ left: way(keys[i - 1], k), right: way(k, keys[i + 1]) }));
  // In a loop the first key has that of the last on its left, and the last that of the first on its right
  const ways = joined ? own.map((w): Ways => ({ left: w.left ?? own[n - 1]?.left, right: w.right ?? own[0]?.right })) : own;
  const out = keys.map((k, i): Handles => {
    const { left = ways[i]?.right, right = ways[i]?.left } = ways[i] ?? {};
    const lone = curve.extrapolation !== 'LINEAR' && auto[i] === true && !(ways[i]?.left && ways[i].right);
    const turns = !left || !right || left.d * right.d <= 0;
    const mean = left && right ? (left.d + right.d) / 2 : 0;
    // The steepest at which neither handle passes the value of its next key
    const most = left && right ? Math.min(Math.abs(left.d), Math.abs(right.d)) / part : 0;
    const put = (side: Side): Vec => {
      const kept = k.at?.[side];
      if (kept) return [...kept];
      // At an end a handle is as long as the one on the other side
      const { h, d } = own[i]?.[side] ?? own[i]?.[OTHER[side]] ?? { h: 1 / part, d: 0 };
      const x = (side === 'left' ? -h : h) * (isAuto(handleType(k, side)) ? part : EVEN);
      if (!isAuto(handleType(k, side))) return [x, x * d];
      const slope = lone ? 0 : handleType(k, side) === 'AUTO' ? mean : turns ? 0 : Math.max(-most, Math.min(most, mean));
      return [x, x * slope];
    };
    return { left: put('left'), right: put('right') };
  });
  align(keys, out);
  if (smooth) {
    bend(curve, own, ways, out, auto, joined);
    align(keys, out);
  }
  return out;
}
/** Turns aligned handles to go on straight from the other, when that is not a free one; of two, the right one. */
function align(keys: Key[], all: Handles[]): void {
  keys.forEach((k, i) => {
    for (const side of SIDES) {
      const [own, other] = [all[i]?.[side], all[i]?.[OTHER[side]]];
      const leads = handleType(k, OTHER[side]);
      if (!own || !other || handleType(k, side) !== 'ALIGNED' || leads === 'FREE' || (leads === 'ALIGNED' && side === 'left') || !Math.hypot(...other)) continue;
      const by = -Math.hypot(...own) / Math.hypot(...other);
      own[0] = other[0] * by;
      own[1] = other[1] * by;
    }
  });
}

/** Moves the handles for the bend to go on over the keys */
function bend({ keys, extrapolation }: FCurve, own: Ways[], ways: Ways[], all: Handles[], auto: boolean[], joined: boolean): void {
  const n = keys.length;
  const isClamped = (k: Key) => SIDES.some((s) => handleType(k, s) === 'AUTO_CLAMPED');
  /** The handle that faces a key's on a side, cut where both would run over each other, and the piece between them */
  const facing = (i: number, side: Side, { h, d }: Way): { x: number; y: number; h: number; rise: number } => {
    const beside = side === 'left' ? (joined && i === 0 ? n - 2 : i - 1) : joined && i === n - 1 ? 1 : i + 1;
    const [x, y] = all[beside]?.[OTHER[side]] ?? [0, 0];
    const cut = Math.min(1, h / (h / 3 + Math.abs(x)));
    return { x: Math.abs(x) * cut, y: (side === 'left' ? -y : y) * cut, h, rise: h * d };
  };
  /** No further than the values beside it */
  const held = (slope: number, d: number): number => Math.sign(d) * Math.max(0, Math.min(3 * Math.abs(d), slope * Math.sign(d)));
  /** The keys the bend goes on over */
  const over = keys.flatMap((k, i) => {
    const { left, right } = ways[i] ?? {};
    if (auto[i] !== true || !left || !right || (joined && i === n - 1) || (isClamped(k) && left.d * right.d <= 0)) return [];
    return [{ i, left, right, clamped: isClamped(k) }];
  });
  /** The handles where there is none: vectors, and at an end an automatic one whose other is not, or on a curve that goes straight on */
  const straight = keys.flatMap((k, i) => SIDES.flatMap((side) => {
    const way = own[i]?.[side];
    const type = handleType(k, side);
    return way && (type === 'VECTOR' || (isAuto(type) && (auto[i] !== true || (extrapolation === 'LINEAR' && !joined)) && !own[i]?.[OTHER[side]])) ? [{ i, side, way, clamped: isClamped(k) }] : [];
  }));
  // Each from those beside it, over and over until none changes
  for (let round = 0, moved = Infinity; round < 400 && moved > 1e-9; round++) {
    moved = 0;
    const turn = (h: [number, number] | undefined, slope: number) => {
      if (!h) return;
      moved = Math.max(moved, Math.abs(slope - h[1] / h[0]));
      h[1] = h[0] * slope;
    };
    for (const { i, side, way, clamped } of straight) {
      const { x, y, h, rise } = facing(i, side, way);
      if (h - x < 1e-6) continue;
      const slope = (rise + y) / (h - x);
      turn(all[i]?.[side], clamped ? held(slope, way.d) : slope);
    }
    for (const { i, left, right, clamped } of over) {
      const [a, b] = [facing(i, 'left', left), facing(i, 'right', right)];
      const free = ((a.rise + a.y) / a.h ** 2 + (b.rise + b.y) / b.h ** 2) / ((a.h - a.x) / a.h ** 2 + (b.h - b.x) / b.h ** 2);
      const slope = clamped ? held(held(free, left.d), right.d) : free;
      for (const h of joined && i === 0 ? [all[0], all[n - 1]] : [all[i]]) for (const s of SIDES) turn(h?.[s], slope);
    }
  }
  // The outer handle of an end goes on straight from the inner
  for (const [i, side] of [[0, 'left'], [n - 1, 'right']] as const) {
    const [k, h] = [keys[i], all[i]];
    if (k && h && n > 1 && !isHeld(handleType(k, side)) && !isHeld(handleType(k, OTHER[side]))) h[side] = [-h[OTHER[side]][0], -h[OTHER[side]][1]];
  }
}

/** What a curve gives at any frame */
export function sampler(curve: FCurve): (frame: number) => number {
  const at = modified(curve, keysSampler(curve));
  return curve.whole === 'INT' ? (frame) => Math.floor(at(frame) + 0.5) : at;
}

function keysSampler(curve: FCurve): (frame: number) => number {
  const sorted = { ...curve, keys: curve.keys.toSorted((a, b) => a.frame - b.frame) };
  const { keys } = sorted;
  if (curve.loose && keys.some((k) => k.interpolation === 'BEZIER')) throw unsupported('Moving the keys of an F-curve without updating it', 'Call fcurve.update() after setting co.');
  const handles = handlesOf(sorted);
  const pieces = keys.map((a, i) => {
    const [b, own, next] = [keys[i + 1], handles[i], handles[i + 1]];
    if (!b || !own || !next || a.interpolation === 'CONSTANT' || curve.whole === 'STEP') return () => a.value;
    if (a.interpolation === 'BEZIER') return cubic(a, b, own.right, next.left);
    const ease = eased(a);
    return (t: number) => ease(t - a.frame, a.value, b.value - a.value, b.frame - a.frame);
  });
  const [first, last] = [keys[0], keys.at(-1)];
  /** How steep it goes on from an end */
  const on = (k: Key | undefined, side: Side, beside: Key | undefined): number => {
    if (!k || curve.extrapolation !== 'LINEAR' || k.interpolation === 'CONSTANT') return 0;
    if (k.interpolation === 'LINEAR') return beside ? (beside.value - k.value) / (beside.frame - k.frame) : 0;
    const [x, y] = handles[keys.indexOf(k)]?.[side] ?? [0, 0];
    return x ? y / x : 0;
  };
  const [before, after] = [on(first, 'left', keys[1]), on(last, 'right', keys.at(-2))];
  return (t) => {
    if (!first || !last) return 0;
    if (t <= first.frame) return first.value + before * (t - first.frame);
    if (t >= last.frame) return last.value + after * (t - last.frame);
    return pieces[keys.findLastIndex((k) => k.frame <= t)]?.(t) ?? 0;
  };
}

/** The piece from one key to the next that their handles shape: none reaches past the other key */
function cubic(a: Key, b: Key, right: Vec, left: Vec): (t: number) => number {
  const h = b.frame - a.frame;
  const [first, second] = [right, left].map(([x, y]) => [x, y].map((v) => v * Math.min(1, h / Math.abs(x || h))));
  const [x1, x2] = [first?.[0] ?? 0, h + (second?.[0] ?? 0)];
  const [y0, y1, y2, y3] = [a.value, a.value + (first?.[1] ?? 0), b.value + (second?.[1] ?? 0), b.value];
  const even = Math.abs(x1 - h / 3) < 1e-6 * h && Math.abs(x2 - (2 * h) / 3) < 1e-6 * h;
  const xAt = (u: number) => u * (3 * (1 - u) * ((1 - u) * x1 + u * x2) + u * u * h);
  const uAt = (x: number): number => {
    if (even) return x / h;
    // Halve until it is found
    let [low, high] = [0, 1];
    for (let i = 0; i < 48; i++) {
      const mid = (low + high) / 2;
      if (xAt(mid) < x) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  };
  return (t) => {
    const u = uAt(t - a.frame);
    const v = 1 - u;
    return v * v * (v * y0 + 3 * u * y1) + u * u * (3 * v * y2 + u * y3);
  };
}
