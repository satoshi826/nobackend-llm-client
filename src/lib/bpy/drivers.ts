// Drivers: properties that get their values from others, by the places of objects and bones or by an expression
import { held } from './held';
import { sizes, turnOf } from './constraints';
import { evalNotes } from './eval-notes';
import { Beyond, expression, Failed, type Names } from './expression';
import { sampler } from './fcurve';
import { at, det3, f32, invert, length, matToEuler, matToQuat, mul, sub, type Mat4, type Quat, type Vec3 } from './math';
import { compatibleEuler } from './placed';
import type { Held } from './reach';
import { Material, Mesh, Movable, nodesOf, Obj, OwnNodes, Scene, World, type Animated, type Blend, type Driver, type DriverTarget, type DriverVariable, type FCurve } from './scene';
import { placeFor } from './stands';

export const driversOf = (o: Animated): FCurve[] => o.animation?.drivers ?? [];

/** A target nothing is found at: the driver goes on with 0, or with what the target falls back to */
const NOWHERE = undefined;
type Read = (frame: number) => number | undefined;

const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];
const facing = (m: Mat4): Quat => {
  const turn = turnOf(m);
  // One that mirrors is turned right side in first, as in Blender
  const q = matToQuat(det3(turn) < 0 ? turn.map((v, i) => (i % 4 < 3 ? -v : v)) : turn);
  return q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
};
const half = (x: number): number => Math.min(1, Math.max(-1, x));

/** A turn about one axis, and the swing that aims it: the whole swing, and how much of it is about each other axis */
function swingTwist(q: Quat, axis: number): number[] {
  const twist = 2 * Math.atan2(at(q, axis), q[0]);
  const [c, s] = [Math.cos(twist / 2), -Math.sin(twist / 2)];
  // q · (the twist turned back)
  const [w, x, y, z] = q;
  const back: Quat = axis === 1 ? [w * c - x * s, x * c + w * s, y * c + z * s, z * c - y * s] : axis === 2 ? [w * c - y * s, x * c - z * s, y * c + w * s, z * c + x * s] : [w * c - z * s, x * c + y * s, y * c - x * s, z * c + w * s];
  const sign = back[0] < 0 ? -1 : 1;
  return back.map((v, k) => (k === 0 ? 2 * Math.acos(half(v * sign)) : k === axis ? twist : 2 * Math.asin(half(v * sign))));
}
const AXES = ['W', 'X', 'Y', 'Z'];
function transformOf({ id, bone, transform, space, rotation }: DriverTarget): number | undefined {
  const place = id instanceof Obj ? placeFor(id, bone, space) : undefined;
  if (!place) return NOWHERE;
  const { m, mode, euler } = place;
  const [kind, axis = 'X'] = transform.split('_');
  const k = AXES.indexOf(axis);
  if (kind === 'LOC') return at(origin(m), k - 1);
  if (kind === 'SCALE') return axis === 'AVG' ? Math.cbrt(det3(m)) : at(sizes(m), k - 1);
  if (rotation === 'QUATERNION') return at(facing(m), k);
  if (rotation.startsWith('SWING_TWIST_')) return at(swingTwist(facing(m), AXES.indexOf(rotation.slice(-1))), k);
  if (k === 0) return 0;
  const turn = turnOf(m);
  if (rotation !== 'AUTO') return at(matToEuler(turn, rotation), k - 1);
  return at(mode.length === 3 ? compatibleEuler(matToEuler(turn, mode), euler) : matToEuler(turn), k - 1);
}
const placeOf = ({ id, bone, space }: DriverTarget, where = space): Mat4 | undefined => (id instanceof Obj ? placeFor(id, bone, where)?.m : undefined);
/** How something is turned, to measure from: an object in the world, a bone in its armature */
const aimOf = (t: DriverTarget): Quat | undefined => {
  const m = placeOf(t, 'WORLD_SPACE');
  return m && facing(t.bone && t.id instanceof Obj ? mul(invert(t.id.matrixWorld), m) : m);
};
/** Where something is, to measure from: by its own numbers alone, without what an object has on top of them */
const spotOf = (t: DriverTarget): Vec3 | undefined => {
  const m = placeOf(t);
  return m && (t.id instanceof Obj && !t.bone && t.space === 'TRANSFORM_SPACE' ? t.id.location : origin(m));
};

/** What a target's path begins at */
const rootOf = ({ id, kind }: DriverTarget): Animated | undefined => (kind === 'NODETREE' && (id instanceof Material || id instanceof World) ? nodesOf(id) : id instanceof Movable || id instanceof Mesh ? id : undefined);
/** The number at a path, of an ID or of the scene */
function readAt(root: Animated | undefined, path: string): Read {
  // The scene's frame is that being worked out, which another part of an export goes through
  if (root instanceof Scene && /^frame_(current|current_final|float)$/.test(path)) return (frame) => (path === 'frame_current' ? Math.floor(frame) : frame);
  const [, base = path, item, letter] = /^(.*?)(?:\[(\d+)\]|\.([xyzw]))$/.exec(path) ?? [];
  const find = (): { of: Held; i: number } | undefined => {
    if (!root) return undefined;
    const whole = held(root, path);
    if (whole && !whole.lacking) return whole.get().length === 1 ? { of: whole, i: 0 } : undefined;
    const row = base === path ? undefined : held(root, base);
    const n = row?.get().length ?? 0;
    const i = item === undefined ? 'xyzw'.indexOf(letter ?? '') + (n === 4 && letter === 'w' ? -3 : n === 4 ? 1 : 0) : Number(item);
    return row && i >= 0 && i < n ? { of: row, i } : undefined;
  };
  return () => {
    const got = find();
    return got && got.of.get()[got.i];
  };
}

function variable(v: DriverVariable, scene: Animated | undefined): Read {
  const [a, b] = v.targets;
  if (!a) return () => NOWHERE;
  switch (v.type) {
    case 'SINGLE_PROP': return falling(a, readAt(rootOf(a), a.path));
    case 'CONTEXT_PROP': return falling(a, readAt(a.context === 'ACTIVE_SCENE' ? scene : undefined, a.path));
    case 'TRANSFORMS': return () => transformOf(a);
    case 'ROTATION_DIFF': return () => {
      const [p, q] = [aimOf(a), b && aimOf(b)];
      if (!p || !q) return NOWHERE;
      return 2 * Math.acos(half(Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3])));
    };
    case 'LOC_DIFF': return () => {
      const [m, n] = [spotOf(a), b && spotOf(b)];
      return m && n ? length(sub(m, n)) : NOWHERE;
    };
  }
}
const falling = (t: DriverTarget, read: Read): Read => (t.falls ? (frame) => read(frame) ?? t.fallback : read);

/** What a driver gives at a frame: nothing where its expression is not worked out here */
function valueOf(d: Driver, scene: Animated | undefined, note: (what: string) => unknown): Read {
  const reads = d.variables.map((v) => ({ name: v.name, read: variable(v, scene) }));
  if (d.type !== 'SCRIPTED') return (frame) => {
    const all = reads.map(({ read }) => read(frame) ?? 0);
    if (!all.length) return 0;
    const sum = all.reduce((x, y) => x + y, 0);
    return d.type === 'MIN' ? Math.min(...all) : d.type === 'MAX' ? Math.max(...all) : d.type === 'SUM' ? sum : sum / all.length;
  };
  try {
    const run = expression(d.expression, ['frame', ...reads.map((x) => x.name)]);
    return (frame) => {
      const names: Names = Object.fromEntries([['frame', frame], ...reads.map(({ name, read }): [string, number] => [name, read(frame) ?? 0])]);
      try {
        const v = run(names);
        return Number.isFinite(v) ? v : 0;
      } catch (e) {
        // What Python gives an error for is 0 in Blender
        if (e instanceof Failed) return 0;
        throw e;
      }
    };
  } catch (e) {
    if (!(e instanceof Beyond)) throw e;
    note(`"${d.expression}"${e.message ? ` (at ${e.message})` : ''}`);
    return () => undefined;
  }
}

const reads = (d: Driver): ReturnType<typeof expression> | undefined => {
  try {
    return expression(d.expression, ['frame', ...d.variables.map((v) => v.name)]);
  } catch {
    return undefined;
  }
};
/** Whether an expression is one worked out here, and whether every variable finds what it looks at */
export const isPlain = (d: Driver): boolean => d.type === 'SCRIPTED' && !!reads(d);
export const isSound = (d: Driver): boolean => (d.type !== 'SCRIPTED' || isPlain(d)) && d.variables.every((v) => variable(v, undefined)(0) !== undefined);
/** What of its drivers this bpy does not work out */
export const beyondDrivers = (o: Animated): string[] => driversOf(o).flatMap(({ path, driver: d }) => {
  const at = held(o, path);
  if (at?.lacking) return [path];
  return !at || d?.type !== 'SCRIPTED' || isPlain(d) ? [] : [`${path} by "${d.expression}"`];
});

/** How often drivers that look at one another are gone through, before what goes round in a circle is left */
const ROUNDS = 32;
/** What gives the driven properties of all these their values at a frame, those that look at others after them */
export function driven({ animated: all, scene }: Blend, note = (what: string): unknown => evalNotes.add(what)): (frame: number) => void {
  const runs = all.flatMap((o) => driversOf(o).flatMap((c) => {
    const of = held(o, c.path);
    if (c.mute || !c.driver || !of || of.still || of.lacking) return [];
    const name = o instanceof OwnNodes ? o.owner.name : o.name;
    const read = valueOf(c.driver, scene, (what) => note(`Warning: the driver of ${c.path} of ${name} is not worked out by this bpy, and what it moves stays as it is: ${what}`));
    return [{ of, i: c.index, read, over: c.keys.length || c.modifiers?.length ? sampler(c) : (x: number) => x }];
  }));
  if (!runs.length) return () => undefined;
  return (frame) => {
    for (let round = 0; round < ROUNDS; round++) {
      let changed = false;
      for (const { of, i, read, over } of runs) {
        const x = read(frame);
        if (x === undefined) continue;
        const was = of.get()[i];
        of.set(i, f32(over(x)));
        changed ||= of.get()[i] !== was;
      }
      if (!changed) return;
    }
  };
}
