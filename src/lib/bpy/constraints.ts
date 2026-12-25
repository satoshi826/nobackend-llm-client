// The constraints of objects and of posed bones: each takes where its owner stands, and gives where it is to stand by its
// target or by its limits. What each makes of them was measured in Blender 5.3 (bpy-diff); IK is in ik.ts, and who
// stands where is worked out in stands.ts
import RNA from './constraint-rna.json';
import { add, at, axisAngleToQuat, cross, det3, dot, eulerToMat, f32, identity, invert, length, matToEuler, matToQuat, mul, normalize, quatToMat, scale, slerp, sub, type Mat4, type Vec3 } from './math';
import { settingsRna } from './settings';

/** A constraint of an object, or of a bone it poses: they are worked out in order */
export interface Constraint {
  name: string;
  type: string;
  /** The id of the bone it is on; none: the object itself */
  bone?: number;
  mute: boolean;
  influence: number;
  ownerSpace: string;
  targetSpace: string;
  /** Its settings, by Blender's property names */
  settings: Map<string, unknown>;
  /** What of its target Child Of takes as no move */
  inverse?: Mat4;
}

export const CONSTRAINT_RNA = settingsRna(RNA);

/** What a constraint moves or looks at, as it stands in the world */
export interface Stand {
  world: Mat4;
  /** What a space tells places from, in the world */
  space(name: string): Mat4;
  /** The order of its rotation's angles */
  order: string;
  /** A bone at rest from its armature, and its end in the world */
  rest?: Mat4;
  tail?: Vec3;
}

const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];
const column = (m: Mat4, k: number): Vec3 => [at(m, k), at(m, 4 + k), at(m, 8 + k)];
const fromColumns = (x: Vec3, y: Vec3, z: Vec3, p: Vec3): Mat4 => [x[0], y[0], z[0], p[0], x[1], y[1], z[1], p[1], x[2], y[2], z[2], p[2], 0, 0, 0, 1];
const each = (f: (i: number) => number): Vec3 => [f(0), f(1), f(2)];
const sizes = (m: Mat4): Vec3 => each((i) => length(column(m, i)));
/** Its rotation alone */
export const turnOf = (m: Mat4): Mat4 => fromColumns(normalize(column(m, 0)), normalize(column(m, 1)), normalize(column(m, 2)), [0, 0, 0]);
/** The rotation of a matrix whose axes are not at right angles: Y stays, and the others give way as much */
function upright(m: Mat4): Mat4 {
  const y = normalize(column(m, 1));
  const [x, z] = [across(column(m, 0), y), across(column(m, 2), y)];
  const [half, rest] = [normalize(add(x, z)), normalize(sub(x, z))];
  return fromColumns(scale(add(half, rest), Math.SQRT1_2), y, scale(sub(half, rest), Math.SQRT1_2), [0, 0, 0]);
}
const placed = (turn: Mat4, size: Vec3, p: Vec3): Mat4 => fromColumns(scale(column(turn, 0), size[0]), scale(column(turn, 1), size[1]), scale(column(turn, 2), size[2]), p);
const moved = (m: Mat4, p: Vec3): Mat4 => placed(m, [1, 1, 1], p);

/** Part of the way from one matrix to another: the turn, the size and the place each by itself */
function between(a: Mat4, b: Mat4, t: number): Mat4 {
  if (t >= 1) return b;
  const [ra, rb] = [turnOf(a), turnOf(b)];
  const [sa, sb] = [mul(invert(ra), moved(a, [0, 0, 0])), mul(invert(rb), moved(b, [0, 0, 0]))];
  const turn = quatToMat(slerp(matToQuat(ra), matToQuat(rb), t));
  const [p, q] = [origin(a), origin(b)];
  return moved(mul(turn, sa.map((x, i) => x + (at(sb, i) - x) * t)), add(p, scale(sub(q, p), t)));
}

const AXES = ['x', 'y', 'z'] as const;
/** The rotation that takes one direction to another by the shortest way */
function shortest(from: Vec3, to: Vec3): Mat4 {
  const axis = cross(from, to);
  const turn = Math.atan2(length(axis), dot(from, to));
  // Straight back there is no shortest way: about any axis across it
  const about = length(axis) > 1e-6 ? axis : cross(from, Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  return quatToMat(axisAngleToQuat(about, turn));
}
/** The axis a setting names, as TRACK_NEGATIVE_Z or UP_Y: which, and which way */
const axisOf = (v: unknown): [number, number] => {
  const name = String(v);
  return ['XYZ'.indexOf(name.slice(-1)), name.includes('NEGATIVE') ? -1 : 1];
};
/** Right-handed axes of which two are given */
function axes(i: number, a: Vec3, j: number, b: Vec3): Mat4 {
  const k = 3 - i - j;
  const c = (j - i + 3) % 3 === 1 ? cross(a, b) : cross(b, a);
  const all: Vec3[] = [];
  all[i] = a;
  all[j] = b;
  all[k] = c;
  return fromColumns(all[0] ?? a, all[1] ?? a, all[2] ?? a, [0, 0, 0]);
}
/** What of a direction is across another, at length 1 */
const across = (v: Vec3, along: Vec3): Vec3 => normalize(sub(v, scale(along, dot(v, along))));

/** A constraint as it is worked out: where its owner stands and its target, each in the space told */
interface Task {
  c: Constraint;
  m: Mat4;
  target: Mat4;
  order: string;
  on: (name: string) => boolean;
  num: (name: string) => number;
}

/** What each kind makes of its owner's matrix, in the owner's space */
const SOLVE: Partial<Record<string, (t: Task) => Mat4>> = {
  COPY_LOCATION: ({ m, target, on }) => {
    const [p, q] = [origin(m), origin(target)];
    return moved(m, each((i) => (on(`use_${AXES[i]}`) ? (on(`invert_${AXES[i]}`) ? -at(q, i) : at(q, i)) + (on('use_offset') ? at(p, i) : 0) : at(p, i))));
  },
  COPY_ROTATION: ({ c, m, target, order, on }) => {
    const [own, other] = [matToEuler(turnOf(m), order), matToEuler(upright(target), order)];
    const mix = c.settings.get('mix_mode');
    if (mix === 'OFFSET') {
      // One axis after another, each turned on from what those before it made
      const to: Vec3 = [...other];
      AXES.forEach((x, i) => {
        if (!on(`use_${x}`)) to[i] = at(own, i);
        else {
          const about = AXES.map((_, k) => (k === i ? at(own, i) : 0));
          const [a = 0, b = 0, d = 0] = about;
          matToEuler(mul(eulerToMat(to, order), eulerToMat([a, b, d], order)), order).forEach((v, k) => (to[k] = v));
          if (on(`invert_${x}`)) to[i] = -at(to, i);
        }
      });
      return placed(eulerToMat(to, order), sizes(m), origin(m));
    }
    const e = each((i) => (on(`use_${AXES[i]}`) ? (on(`invert_${AXES[i]}`) ? -1 : 1) * at(other, i) : mix === 'REPLACE' ? at(own, i) : 0));
    const turn = eulerToMat(e, order);
    const mixed: Partial<Record<string, () => Mat4>> = {
      ADD: () => eulerToMat(each((i) => at(own, i) + at(e, i)), order),
      BEFORE: () => mul(turn, turnOf(m)),
      AFTER: () => mul(turnOf(m), turn)
    };
    const to = mixed[String(mix)]?.() ?? turn;
    return placed(to, sizes(m), origin(m));
  },
  COPY_SCALE: ({ m, target, on, num }) => {
    const [own, other] = [sizes(m), sizes(target).map((s) => s ** num('power'))];
    const same = on('use_make_uniform') ? Math.abs(det3(target)) ** (num('power') / 3) : undefined;
    const size = each((i) => {
      const s = same ?? (on(`use_${AXES[i]}`) ? at(other, i) : 1);
      if (on('use_offset')) return on('use_add') ? at(own, i) + s - 1 : at(own, i) * s;
      return same ?? (on(`use_${AXES[i]}`) ? s : at(own, i));
    });
    return placed(turnOf(m), size, origin(m));
  },
  COPY_TRANSFORMS: ({ c, m, target }) => {
    const mix = String(c.settings.get('mix_mode'));
    const [first, last] = mix.startsWith('BEFORE') ? [target, m] : [m, target];
    if (mix === 'REPLACE') return target;
    const whole = mul(first, last);
    if (mix.endsWith('FULL')) return whole;
    const size = each((i) => at(sizes(first), i) * at(sizes(last), i));
    return placed(mul(turnOf(first), turnOf(last)), size, mix.endsWith('SPLIT') ? add(origin(m), origin(target)) : origin(whole));
  },
  LIMIT_LOCATION: ({ m, on, num }) => moved(m, limits(origin(m), on, num)),
  LIMIT_SCALE: ({ m, on, num }) => placed(turnOf(m), limits(sizes(m), on, num), origin(m)),
  LIMIT_ROTATION: ({ m, order, on, num }) => {
    const e = matToEuler(turnOf(m), order);
    const to = each((i) => {
      const [a, lo, hi] = [at(e, i), num(`min_${AXES[i]}`), num(`max_${AXES[i]}`)];
      if (!on(`use_limit_${AXES[i]}`)) return a;
      if (on('use_legacy_behavior')) return Math.min(hi, Math.max(lo, a));
      if (hi - lo >= 2 * Math.PI) return a;
      // The angle as it is nearest to the middle of the range
      const mid = (lo + hi) / 2;
      return Math.max(lo, Math.min(hi, a - Math.round((a - mid) / (2 * Math.PI)) * 2 * Math.PI));
    });
    return placed(eulerToMat(to, order), sizes(m), origin(m));
  },
  DAMPED_TRACK: ({ c, m, target }) => {
    const [i, sign] = axisOf(c.settings.get('track_axis'));
    const to = normalize(sub(origin(target), origin(m)));
    const from = scale(normalize(column(m, i)), sign);
    return length(to) && length(from) ? moved(mul(shortest(from, to), moved(m, [0, 0, 0])), origin(m)) : m;
  },
  TRACK_TO: ({ c, m, target, on }) => {
    const [i, sign] = axisOf(c.settings.get('track_axis'));
    const [j] = axisOf(c.settings.get('up_axis'));
    const to = scale(normalize(sub(origin(target), origin(m))), sign);
    const up = on('use_target_z') ? normalize(column(target, 2)) : ([0, 0, 1] satisfies Vec3);
    if (i === j || !length(to)) return m;
    const above = across(up, to);
    return placed(axes(i, to, j, length(above) ? above : across([0, 1, 0], to)), sizes(m), origin(m));
  },
  LOCKED_TRACK: ({ c, m, target }) => {
    const [i, sign] = axisOf(c.settings.get('track_axis'));
    const [j] = axisOf(c.settings.get('lock_axis'));
    const axis = normalize(column(m, j));
    const to = scale(across(sub(origin(target), origin(m)), axis), sign);
    return i === j || !length(to) ? m : placed(axes(j, axis, i, to), sizes(m), origin(m));
  },
  STRETCH_TO: ({ c, m, target, on, num }) => {
    const way = sub(origin(target), origin(m));
    const far = length(way);
    if (!far) return m;
    const y = scale(way, 1 / far);
    const keep = c.settings.get('keep_axis');
    const long = num('rest_length') ? far / (num('rest_length') * at(sizes(m), 1)) : 1;
    let bulge = (1 / long) ** num('bulge');
    if (on('use_bulge_max') && bulge > 1) bulge = Math.min(bulge, Math.max(num('bulge_max'), 1));
    if (on('use_bulge_min') && bulge < 1) bulge = Math.max(bulge, Math.min(num('bulge_min'), 1));
    const volume = String(c.settings.get('volume'));
    const thick = volume === 'NO_VOLUME' ? 1 : volume === 'VOLUME_XZX' ? Math.sqrt(bulge) : bulge;
    const wide: Vec3 = [volume === 'VOLUME_Z' ? 1 : thick, long, volume === 'VOLUME_X' ? 1 : thick];
    const x = column(m, 0);
    const z = column(m, 2);
    const turn = keep === 'SWING_Y' ? mul(shortest(normalize(column(m, 1)), y), turnOf(m)) : keep === 'PLANE_X' ? axes(1, y, 0, across(x, y)) : axes(1, y, 2, across(z, y));
    return placed(turn, each((i) => at(sizes(m), i) * at(wide, i)), origin(m));
  },
  CHILD_OF: ({ c, m, target, order, on }) => {
    const p = mul(mul(taken(c, target, order), taken(c, c.inverse ?? identity(), order)), m);
    // What the parent's place does not move stays the owner's own
    return moved(p, each((i) => at(origin(on(`use_location_${AXES[i]}`) ? p : m), i)));
  }
};
/** What Child Of takes of a parent's place, or of where it counts from */
function taken({ settings }: Constraint, m: Mat4, order: string): Mat4 {
  const [p, e, s] = [origin(m), matToEuler(turnOf(m), order), sizes(m)];
  const parts = (k: string, of: Vec3, without: number) => each((i) => (settings.get(`use_${k}_${AXES[i]}`) === true ? at(of, i) : without));
  const some = ['location', 'rotation', 'scale'].some((k) => AXES.some((x) => settings.get(`use_${k}_${x}`) !== true));
  return some ? placed(eulerToMat(parts('rotation', e, 0), order), parts('scale', s, 1), parts('location', p, 0)) : m;
}
const limits = (v: Vec3, on: Task['on'], num: Task['num']): Vec3 =>
  each((i) => {
    const x = AXES[i];
    return Math.max(on(`use_min_${x}`) ? num(`min_${x}`) : -Infinity, Math.min(on(`use_max_${x}`) ? num(`max_${x}`) : Infinity, at(v, i)));
  });

/** Those that are worked out here (IK in ik.ts); others are kept as they are in a file */
export const SOLVED = ['IK', ...Object.keys(SOLVE)];
const NO_TARGET = new Set(['LIMIT_LOCATION', 'LIMIT_ROTATION', 'LIMIT_SCALE']);

/** Keeps what a constraint takes from where its target first is: Stretch To its length, Child Of the place it counts from */
export function settleConstraint(c: Constraint, owner: Stand, target: Stand): void {
  if (c.type === 'STRETCH_TO' && !c.settings.get('rest_length')) {
    const m = mul(invert(owner.space(c.ownerSpace)), owner.world);
    c.settings.set('rest_length', f32(length(sub(origin(seen(c, owner, target)), origin(m))) / at(sizes(m), 1)));
  }
  if (c.type !== 'CHILD_OF' || c.settings.get('set_inverse_pending') !== true) return;
  c.inverse = childInverse(c, owner, target);
  c.settings.set('set_inverse_pending', false);
}

/** What makes Child Of leave its owner where it is, as seen from the armature for a bone */
const childInverse = (c: Constraint, owner: Stand, target: Stand): Mat4 => mul(invert(taken(c, seen(c, owner, target), orderOf(c, owner))), c.bone === undefined ? identity() : owner.space('POSE'));
const orderOf = ({ settings }: Constraint, owner: Stand): string => {
  const order = settings.get('euler_order');
  return typeof order === 'string' && order !== 'AUTO' ? order : owner.order;
};

/** Where a constraint puts its owner in the world. A target it needs and has not leaves it where it is */
export function constrain(c: Constraint, owner: Stand, target: Stand | undefined): Mat4 {
  const solve = SOLVE[c.type];
  if (!solve || c.mute || !c.influence || (!target && !NO_TARGET.has(c.type))) return owner.world;
  const from = owner.space(c.ownerSpace);
  const { settings } = c;
  const to = solve({
    c,
    m: mul(invert(from), owner.world),
    target: target ? seen(c, owner, target) : identity(),
    order: orderOf(c, owner),
    on: (name) => settings.get(name) === true,
    num: (name) => Number(settings.get(name))
  });
  // Child Of takes its owner in the space told, and puts it in the world
  return between(owner.world, c.type === 'CHILD_OF' ? to : mul(from, to), c.influence);
}

/** Where a target is, in the space the constraint tells it in; some look at a place along a bone */
function seen(c: Constraint, owner: Stand, target: Stand): Mat4 {
  const along = Number(c.settings.get('head_tail') ?? 0);
  const [p, end] = [origin(target.world), target.tail];
  const world = along && end ? moved(target.world, add(p, scale(sub(end, p), along))) : target.world;
  const m = mul(invert(target.space(c.targetSpace)), world);
  if (c.targetSpace !== 'LOCAL_OWNER_ORIENT' || !target.rest || !owner.rest) return m;
  // As it moves from its own rest, in the axes of the owner's
  const turn = mul(invert(turnOf(owner.rest)), turnOf(target.rest));
  return mul(mul(turn, m), invert(turn));
}
