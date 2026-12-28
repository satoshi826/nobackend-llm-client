// Inverse kinematics: turns the joints of a chain of bones so that its end reaches a place. The steps are those of
// selectively damped least squares (Buss and Kim, 2005), with the sizes that land where Blender's solver does (bpy-diff):
// of the many poses that reach the place, this one is some thousandths of the chain's length from Blender's
import { at, axisAngleToQuat, cross, dot, length, mulQuat, normalizeQuat, scale, slerp, sub, add, type Quat, type Vec3 } from './math';

/** What turns: a bone about its head */
export interface Joint {
  /** The joint it hangs on; -1: none */
  parent: number;
  head: Vec3;
  turn: Quat;
  /** The turn it has when it is not posed, from the world */
  rest: Quat;
  /** What each of its own axes may do */
  axes: { locked: boolean; min: number; max: number; stiffness: number }[];
  /** How freely it grows or shrinks along its Y axis; 0: not at all */
  stretch: number;
  /** How long it is */
  long: number;
}
/** An end of a chain, carried by a joint, and where it is to be */
export interface Reach {
  joint: number;
  tip: Vec3;
  /** How much each of the two counts; 0: not at all */
  weight: number;
  goal: Vec3;
  turnWeight: number;
  turn: Quat;
  /** What the chain bends towards, and how far the first joint's X axis is turned from there */
  pole?: { root: number; at: Vec3; angle: number };
  /** How much of the way each joint turns */
  part: number;
}
export interface Turned {
  head: Vec3;
  /** How far it is turned from where it stood */
  by: Quat;
  /** How much longer it is than it was */
  grown: number;
}

/** The most a joint turns in a step */
const STEP = Math.PI / 4;
/** How many steps without coming nearer are enough, and how many go aside */
const PATIENCE = 20;
const DETOUR = 5;
/** A chain that still turns this much in a step has not come to rest */
const SWING = 0.05;
/** How short a bone may get, beside its chain, and how little a way is free that is not locked */
const LEAST = 0.01;
const STIFFEST = 0.0001;
/** The way of a joint that is no turn, after its three axes */
const LENGTH = 3;
const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const UNTURNED: Quat = [1, 0, 0, 0];
const back = ([w, x, y, z]: Quat): Quat => [w, -x, -y, -z];
const turned = (q: Quat, v: Vec3): Vec3 => {
  const [, x, y, z] = mulQuat(mulQuat(q, [0, ...v]), back(q));
  return [x, y, z];
};
const turnBy = (v: Vec3): Quat => axisAngleToQuat(v, length(v));
/** The axis of a turn, as long as its angle */
const axisOf = (q: Quat): Vec3 => {
  const [w, x, y, z] = q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
  const sin = Math.hypot(x, y, z);
  return sin < 1e-12 ? [2 * x, 2 * y, 2 * z] : scale([x, y, z], (2 * Math.atan2(sin, w)) / sin);
};
const unit = (v: Vec3): Vec3 => {
  const l = length(v);
  return l > 1e-12 ? scale(v, 1 / l) : [0, 0, 0];
};
const across = (v: Vec3, axis: Vec3): Vec3 => sub(axis, scale(unit(v), dot(axis, unit(v))));
const most = (v: number[]): number => v.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
/** Made smaller as a whole until no turn is over the limit */
function within(v: number[], limit: number, turning: boolean[]): number[] {
  const far = most(v.filter((_, i) => turning[i]));
  return far > limit ? v.map((x) => (x * limit) / far) : v;
}
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** The joints turned so that each end is where it is to be, or as near as they come */
export function reach(joints: Joint[], ends: Reach[], iterations: number): Turned[] {
  // How each is turned from where it stood, beside its parent
  let own: Quat[] = joints.map(() => UNTURNED);
  // How much longer each is than it was
  let grown = joints.map(() => 0);
  const along = joints.map((j) => turned(j.turn, [0, 1, 0]));
  const now = (): Turned[] => {
    const all: Turned[] = [];
    joints.forEach((j, i) => {
      const parent = all[j.parent];
      const from = joints[j.parent];
      const by = own[i] ?? UNTURNED;
      const more = at(grown, i);
      all.push(parent && from ? { by: mulQuat(parent.by, by), grown: more, head: add(parent.head, turned(parent.by, add(sub(j.head, from.head), scale(along[j.parent] ?? [0, 0, 0], parent.grown)))) } : { by, grown: more, head: j.head });
    });
    return all;
  };
  const tipOf = (e: Reach, all: Turned[]): Vec3 => {
    const [j, t] = [joints[e.joint], all[e.joint]];
    return j && t ? add(t.head, turned(t.by, add(sub(e.tip, j.head), scale(along[e.joint] ?? [0, 0, 0], t.grown)))) : e.tip;
  };
  const over = (e: Reach): number[] => {
    const chain: number[] = [];
    for (let i = e.joint; i >= 0; i = joints[i]?.parent ?? -1) chain.push(i);
    return chain;
  };
  const chains = ends.map(over);
  for (const e of ends) if (e.pole) own[e.pole.root] = facing(joints, e, e.pole);

  // A step moves an end by half a bone at most
  const lengths = joints.map((j, i) => length(sub(joints.find((c) => c.parent === i)?.head ?? ends.find((e) => e.joint === i)?.tip ?? j.head, j.head)));
  const size = lengths.reduce((a, b) => a + b, 0);
  const stride = size / joints.length / 2;
  if (!size) return now();
  const partly = (all: Quat[], much: number[]): Turned[] => {
    const part = joints.map((_, i) => Math.min(1, ...ends.flatMap((e, n) => (chains[n]?.includes(i) ? [e.part] : []))));
    own = all.map((q, i) => slerp(UNTURNED, q, at(part, i)));
    grown = much.map((x, i) => x * at(part, i));
    return now();
  };
  const folded = (all: Turned[]) => ends.some((e, i) => length(sub(tipOf(e, all), joints[chains[i]?.at(-1) ?? 0]?.head ?? e.tip)) < stride);
  // A chain folded onto its first joint can go to and fro there: one that gets no nearer goes aside a few times and tries
  // again from there, and the best it had is what counts
  let best = { far: Infinity, own, grown };
  let since = 0;
  let aside = 0;
  let margin = 0;
  let last = 0;
  for (let round = 0; round < iterations; round++) {
    const all = now();
    const errors = ends.flatMap((e): { v: Vec3; end: number; turns: boolean; weight: number }[] => {
      const i = ends.indexOf(e);
      const way = sub(e.goal, tipOf(e, all));
      const [t, j] = [all[e.joint], joints[e.joint]];
      const turn = t && j ? axisOf(mulQuat(e.turn, back(mulQuat(t.by, j.turn)))) : way;
      return [...(e.weight ? [{ v: way, end: i, turns: false, weight: e.weight }] : []), ...(e.turnWeight ? [{ v: turn, end: i, turns: true, weight: e.turnWeight }] : [])];
    });
    if (errors.every(({ v, turns }) => length(v) < (turns ? 1e-5 : size * 1e-6))) return partly(own, grown);
    const far = Math.hypot(...errors.flatMap(({ v, weight }) => scale(v, weight)));
    since = far < best.far - size * 1e-6 ? 0 : since + 1;
    if (far < best.far - margin) {
      best = { far, own: [...own], grown };
      margin = 0;
    }
    if (since > PATIENCE) {
      if (last < SWING || !folded(all) || ++aside > AXES.length) break;
      since = -DETOUR;
      margin = size * 1e-3;
    }
    const goals = errors.flatMap(({ v, turns, weight }) => {
      const way = since < 0 && !turns ? across(v, AXES[aside - 1] ?? v) : v;
      return scale(way, weight * Math.min(1, (turns ? STEP : stride) / Math.max(length(way), 1e-12)));
    });
    // Every way a joint can turn, and what each does to each end
    const ways = joints.flatMap((j, i) => {
      const t = all[i];
      if (!t) return [];
      const turns = j.axes.flatMap((limits, k) => {
        if (limits.locked || limits.stiffness >= 1) return [];
        const axis = turned(mulQuat(t.by, j.turn), AXES[k] ?? [0, 0, 0]);
        const free = 1 - limits.stiffness;
        const moves = errors.map(({ end, turns, weight }): Vec3 => {
          const e = ends[end];
          if (!e || !chains[end]?.includes(i)) return [0, 0, 0];
          return scale(turns ? axis : cross(axis, sub(tipOf(e, all), t.head)), weight * Math.sqrt(free));
        });
        return [{ joint: i, k, axis, free, moves }];
      });
      if (!j.stretch) return turns;
      // Longer or shorter, told in lengths of the chain
      const axis = turned(t.by, along[i] ?? [0, 0, 0]);
      const free = Math.max(STIFFEST, j.stretch ** 2) * size;
      return [...turns, { joint: i, k: LENGTH, axis, free, moves: errors.map(({ end, turns: turning, weight }): Vec3 => (turning || !chains[end]?.includes(i) ? [0, 0, 0] : scale(axis, weight * Math.sqrt(free * size)))) }];
    });
    let turns = ways.map(() => 0);
    const stopped = new Set<number>();
    // An axis at its limit goes no further, and the others do what it would have done
    for (let again = true; again; ) {
      again = false;
      turns = step(ways.map((w, i) => (stopped.has(i) ? [] : w.moves.flat())), goals, ways.map((w) => w.k !== LENGTH));
      for (const [i, w] of ways.entries()) {
        const j = joints[w.joint];
        const limits = j?.axes[w.k];
        if (!j || !limits || stopped.has(i) || (limits.min === -Infinity && limits.max === Infinity)) continue;
        const angle = angles(j, all, w.joint, joints)[w.k] ?? 0;
        const by = at(turns, i) * w.free;
        if (Math.abs(by) > 1e-9 && (angle + by > limits.max + 1e-6 || angle + by < limits.min - 1e-6)) {
          stopped.add(i);
          again = true;
        }
      }
    }
    last = most(turns);
    grown = grown.map((x, i) => Math.max(LEAST * size - (joints[i]?.long ?? 0), x + ways.reduce((s, w, n) => (w.joint === i && w.k === LENGTH ? s + at(turns, n) * w.free : s), 0)));
    if (last < 1e-9) break;
    joints.forEach((j, i) => {
      const above = all[j.parent]?.by ?? UNTURNED;
      let by: Vec3 = [0, 0, 0];
      ways.forEach((w, n) => {
        if (w.joint === i && w.k !== LENGTH) by = add(by, scale(w.axis, at(turns, n) * w.free));
      });
      own[i] = normalizeQuat(mulQuat(mulQuat(back(above), mulQuat(turnBy(by), above)), own[i] ?? UNTURNED));
    });
  }
  return partly(best.own, best.grown);
}

/** How far a joint is turned from its rest about each of its own axes: about Y along its length, and by the swing of that */
function angles(j: Joint, all: Turned[], i: number, joints: Joint[]): Vec3 {
  const parent = joints[j.parent];
  const above = all[j.parent]?.by ?? UNTURNED;
  // Where its rest is now that what it hangs on is turned
  const rest = parent ? mulQuat(above, j.rest) : j.rest;
  const [w, x, y, z] = mulQuat(back(rest), mulQuat(all[i]?.by ?? UNTURNED, j.turn));
  const l = Math.hypot(w, y) || 1;
  const twist: Quat = [w / l, 0, y / l, 0];
  const swing = axisOf(mulQuat([w, x, y, z], back(twist)));
  return [swing[0], axisOf(twist)[1], swing[2]];
}

/** How the first joint is turned so that the chain's end is towards its place and the chain faces the pole */
function facing(joints: Joint[], e: Reach, pole: NonNullable<Reach['pole']>): Quat {
  const root = joints[pole.root];
  if (!root) return UNTURNED;
  const from = unit(sub(e.tip, root.head));
  const to = unit(sub(e.goal, root.head));
  const axis = cross(from, to);
  const swing = length(axis) > 1e-9 ? axisAngleToQuat(axis, Math.atan2(length(axis), dot(from, to))) : UNTURNED;
  const flat = (v: Vec3): Vec3 => sub(v, scale(to, dot(v, to)));
  const x = flat(turned(mulQuat(swing, root.turn), [1, 0, 0]));
  const want = flat(sub(pole.at, root.head));
  if (length(want) < 1e-9 || length(x) < 1e-9) return swing;
  return mulQuat(axisAngleToQuat(to, Math.atan2(dot(cross(x, want), to), dot(x, want)) + pole.angle), swing);
}

/** How far each way turns to bring the ends nearer: along each direction the ends can go together, no further than is safe there */
function step(ways: number[][], goals: number[], turning: boolean[]): number[] {
  const n = goals.length;
  const square = goals.map((_, a) => goals.map((_x, b) => ways.reduce((s, w) => s + at(w, a) * at(w, b), 0)));
  let turns = ways.map(() => 0);
  for (const { value, vector } of principal(square)) {
    const gain = Math.sqrt(value);
    if (gain < 1e-9) continue;
    const each = ways.map((w) => w.reduce((s, x, a) => s + x * at(vector, a), 0) / gain);
    let ends = 0;
    let moved = 0;
    for (let a = 0; a < n; a += 3) {
      ends += Math.hypot(at(vector, a), at(vector, a + 1), at(vector, a + 2));
      ways.forEach((w, i) => (moved += Math.abs(at(each, i)) * Math.hypot(at(w, a), at(w, a + 1), at(w, a + 2))));
    }
    const far = goals.reduce((s, g, a) => s + g * at(vector, a), 0) / gain;
    const part = within(each.map((x) => x * far), STEP * clamp((ends * gain) / moved, 0, 1), turning);
    turns = turns.map((t, i) => t + at(part, i));
  }
  return within(turns, STEP, turning);
}

/** The directions a symmetric matrix only stretches, and by how much each (Jacobi) */
export function principal(m: number[][]): { value: number; vector: number[] }[] {
  const n = m.length;
  const a = m.map((r) => [...r]);
  const v = m.map((_, i) => m.map((_x, j) => (i === j ? 1 : 0)));
  const mix = (r: number[][], p: number, q: number, c: number, s: number, rows: boolean) => {
    for (let k = 0; k < n; k++) {
      const [rp, rq] = rows ? [r[p], r[q]] : [r[k], r[k]];
      const [ip, iq] = rows ? [k, k] : [p, q];
      if (!rp || !rq) continue;
      const [x, y] = [at(rp, ip), at(rq, iq)];
      rp[ip] = c * x - s * y;
      rq[iq] = s * x + c * y;
    }
  };
  for (let round = 0, off = 1; round < 50 && off > 1e-22; round++) {
    off = 0;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const x = at(a[p] ?? [], q);
        off += x * x;
        if (Math.abs(x) < 1e-16) continue;
        const h = (at(a[q] ?? [], q) - at(a[p] ?? [], p)) / (2 * x);
        const t = (h < 0 ? -1 : 1) / (Math.abs(h) + Math.sqrt(h * h + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        mix(a, p, q, c, t * c, false);
        mix(a, p, q, c, t * c, true);
        mix(v, p, q, c, t * c, false);
      }
  }
  return a.map((r, i) => ({ value: Math.max(0, at(r, i)), vector: v.map((x) => at(x, i)) }));
}
