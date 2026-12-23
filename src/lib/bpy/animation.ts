// Animation of objects and of the bones they pose: keys on F-curves, held by an Action's slot, and the values they give at a frame. Blender's keys
// have automatic handles, which make each piece between two keys a cubic with a slope at each end
import { poseOf } from './bones';
import { at, f32 } from './math';
import type { Placed } from './placed';
import { Armature, BpyError, unsupported, type Action, type ActionSlot, type Blend, type FCurve, type Interpolation, type Key, type Obj } from './scene';
import { blenderHas } from './rna';

/** A property that takes keys, as numbers */
interface Keyed<T> {
  get(o: T): number[];
  set(o: T, i: number, v: number): void;
}
/** What of a place takes keys: an object's own, or that of a bone it poses */
const PLACE: Record<string, Keyed<Placed> | undefined> = {
  location: { get: (o) => o.location, set: (o, i, v) => (o.location[i] = v) },
  rotation_euler: { get: (o) => o.rotationEuler, set: (o, i, v) => (o.rotationEuler[i] = v) },
  rotation_quaternion: { get: (o) => o.rotationQuaternion, set: (o, i, v) => (o.rotationQuaternion[i] = v) },
  rotation_axis_angle: { get: (o) => o.rotationAxisAngle, set: (o, i, v) => (o.rotationAxisAngle[i] = v) },
  scale: { get: (o) => o.scale, set: (o, i, v) => (o.scale[i] = v) }
};
const KEYED: Record<string, Keyed<Obj> | undefined> = {
  ...PLACE,
  delta_location: { get: (o) => o.deltaLocation, set: (o, i, v) => (o.deltaLocation[i] = v) },
  hide_viewport: { get: (o) => [Number(o.hideViewport)], set: (o, _i, v) => (o.hideViewport = v >= 0.5) },
  hide_render: { get: (o) => [Number(o.hideRender)], set: (o, _i, v) => (o.hideRender = v >= 0.5) }
};
const NOT_ANIMATABLE = new Set(['name', 'name_full', 'type', 'data', 'parent', 'children', 'dimensions', 'matrix_world', 'matrix_basis', 'matrix_local', 'matrix_parent_inverse', 'active_material', 'animation_data', 'users', 'mode']);

/** The path of a bone's property from the object that poses it */
export const bonePath = (bone: string, prop: string): string => `pose.bones["${bone.replace(/["\\]/g, '\\$&')}"].${prop}`;
/** The property a path ends in, and the bone whose it is, when it is one's */
export function partsOf(path: string): { bone?: string; prop: string } {
  const [, bone, prop = path] = /^pose\.bones\["((?:[^"\\]|\\.)*)"\]\.(.+)$/.exec(path) ?? [];
  return { bone: bone?.replace(/\\(.)/g, '$1'), prop };
}

/** A keyed property of one object */
interface Held {
  get(): number[];
  set(i: number, v: number): void;
}
/** What a path names on an object: nothing where it has not such a bone */
function held(o: Obj, path: string): Held | undefined {
  const of = <T>(x: T, prop: Keyed<T> | undefined): Held | undefined => prop && { get: () => prop.get(x), set: (i, v) => prop.set(x, i, v) };
  const { bone, prop } = partsOf(path);
  if (bone === undefined) return of(o, KEYED[prop]);
  const b = o.data instanceof Armature ? o.data.bones.find((x) => x.name === bone) : undefined;
  return b && of(poseOf(o.pose, b.id), PLACE[prop]);
}

/** Fails for a path that names nothing that takes keys. A property of a bone may be named beside it (within) */
export function checkPath(path: string, fn: string, within?: string): void {
  const { bone = within, prop } = partsOf(path);
  const known = bone === undefined ? KEYED : PLACE;
  if (!known[prop]) {
    const [, base = ''] = /^(\w+)(?:\.\w+|\[\d+\])$/.exec(prop) ?? [];
    if (known[base]) throw new BpyError('ValueError', `${fn} path includes index, must be a separate argument`);
    if (NOT_ANIMATABLE.has(prop)) throw new BpyError('TypeError', `${fn} property "${path}" not animatable`);
    if (blenderHas(bone === undefined ? 'Object' : 'PoseBone', /^\w*/.exec(prop)?.[0] ?? '')) throw unsupported(`Keying ${path}`, `Key ${Object.keys(known).join(', ')}.`);
    throw new BpyError('TypeError', `${fn} property "${path}" not found`);
  }
}

/** What a path names on an object, or on a bone it poses (within): its whole path, its numbers, and which of them index asks for, all when it is -1 */
export function keyedPath(o: Obj, path: string, index: number, fn: string, within?: string): { path: string; values: number[]; items: number[] } {
  checkPath(path, fn, within);
  const whole = within === undefined ? path : bonePath(within, path);
  const values = held(o, whole)?.get();
  if (!values) throw new BpyError('TypeError', `${fn} property "${path}" not found`);
  const n = values.length;
  if (n > 1 && index >= n) throw new BpyError('TypeError', `${fn} index out of range "${path}", given ${index}, array length is ${n}`);
  return { path: whole, values, items: index < 0 || n === 1 ? values.map((_, i) => i) : [index] };
}

/** The slot an object's animation runs from */
export const slotOf = (o: Obj): ActionSlot | undefined => o.animation?.action?.slots.find((s) => s.handle === o.animation?.slot);
export const curvesOf = (o: Obj): FCurve[] => slotOf(o)?.curves ?? [];

/** Gives an object an action: it runs the slot it ran before, or the one of its name, as in Blender */
export function assignAction(o: Obj, action: Action | null): void {
  const { last = o.name } = o.animation ?? {};
  o.animation = { action, slot: action?.slots.find((s) => s.name === last)?.handle ?? 0, last };
}

export function newSlot(action: Action, name: string): ActionSlot {
  let n = name;
  for (let i = 1; action.slots.some((s) => s.name === n); i++) n = `${name}.${String(i).padStart(3, '0')}`;
  const slot: ActionSlot = { handle: Math.max(0, ...action.slots.map((s) => s.handle)) + 1, name: n, curves: null };
  action.slots.push(slot);
  return slot;
}

/** The curves a slot has in the action's strip, which are made with it when they are asked for */
export function bagOf(action: Action, slot: ActionSlot): FCurve[] {
  action.layer ??= 'Layer';
  action.strip = true;
  return (slot.curves ??= []);
}

/** The curves an object's keys go to: its action and its slot are made with the first key */
export function ensureCurves(blend: Blend, o: Obj): FCurve[] {
  const action = o.animation?.action ?? blend.newAction(`${o.name}Action`);
  if (o.animation?.action !== action) assignAction(o, action);
  const slot = slotOf(o) ?? newSlot(action, o.name);
  o.animation = { action, slot: slot.handle, last: slot.name };
  return bagOf(action, slot);
}

/** The frames of the first key and the last */
export function frameRange(curves: FCurve[]): [number, number] {
  const frames = curves.flatMap((c) => c.keys.map((k) => k.frame));
  return frames.length ? [Math.min(...frames), Math.max(...frames)] : [0, 0];
}

/** Puts a value at a frame: over the key there, or as a new key that runs on like the one before it */
export function insertKey(curve: FCurve, frame: number, value: number): Key {
  settle(curve);
  const there = curve.keys.find((k) => Math.abs(k.frame - frame) < 0.01);
  if (there) {
    there.value = f32(value);
    return there;
  }
  const i = curve.keys.filter((k) => k.frame < frame).length;
  const key: Key = { frame: f32(frame), value: f32(value), interpolation: (curve.keys[i - 1] ?? curve.keys[i])?.interpolation ?? 'BEZIER' };
  curve.keys.splice(i, 0, key);
  return key;
}
/** The keys in order, their handles worked out again */
export function settle(curve: FCurve): void {
  curve.keys.sort((a, b) => a.frame - b.frame);
  curve.loose = false;
}

/**
 * The slope at each key with Blender's automatic clamped handles: level at the ends and where the values turn, else
 * the one that makes the curve's bend continuous, held so that no piece runs past its keys. In a loop the last key
 * comes before the first
 */
function slopes(keys: Key[], loop: boolean): number[] {
  const n = keys.length;
  const x = keys.map((k) => k.frame);
  const y = keys.map((k) => k.value);
  const h = x.slice(1).map((v, i) => v - at(x, i));
  const d = y.slice(1).map((v, i) => (v - at(y, i)) / at(h, i));
  const m = keys.map(() => 0);
  // The key and the piece before each; the first key's slope is the last's too
  const before = keys.map((_, i) => i - 1);
  if (loop) before[0] = n - 2;
  const free = keys.flatMap((_, i) => (i < n - 1 && (i > 0 || (loop && n > 1)) && at(d, at(before, i)) * at(d, i) > 0 ? [i] : []));
  // Each slope from its neighbors', over and over until none changes
  for (let round = 0, moved = Infinity; round < 400 && moved > 1e-9; round++) {
    moved = 0;
    for (const i of free) {
      const [h0, h1, d0, d1] = [at(h, at(before, i)), at(h, i), at(d, at(before, i)), at(d, i)];
      const v = (3 * (d0 / h0 + d1 / h1) - at(m, at(before, i)) / h0 - at(m, i + 1) / h1) / (2 * (1 / h0 + 1 / h1));
      const s = Math.sign(d1);
      const next = s * Math.max(0, Math.min(3 * Math.min(Math.abs(d0), Math.abs(d1)), v * s));
      moved = Math.max(moved, Math.abs(next - at(m, i)));
      m[i] = next;
      if (i === 0) m[n - 1] = next;
    }
  }
  return m;
}

/** What a curve gives at any frame: outside its keys the value of the nearest, or its cycles */
export function sampler(curve: FCurve): (frame: number) => number {
  const value = keysSampler(curve);
  const { cycles } = curve;
  const [first, last] = frameRange([curve]);
  const length = last - first;
  if (!cycles || !length) return value;
  return (t) => {
    const after = t > last;
    const mode = after ? cycles.after : cycles.before;
    const past = after ? t - last : first - t;
    const nth = Math.ceil(past / length);
    const times = after ? cycles.timesAfter : cycles.timesBefore;
    if (past <= 0 || mode === 'NONE' || (times && nth > times)) return value(t);
    // How far into its cycle, from the end it is entered by: up to the whole length, which is the other end
    const into = past - (nth - 1) * length;
    const fromFirst = after !== (mode === 'MIRROR' && nth % 2 === 1);
    const rise = mode === 'REPEAT_OFFSET' ? (after ? nth : -nth) * (value(last) - value(first)) : 0;
    return value(fromFirst ? first + into : last - into) + rise;
  };
}

function keysSampler(curve: FCurve): (frame: number) => number {
  const keys = curve.keys.toSorted((a, b) => a.frame - b.frame);
  if (curve.loose && keys.some((k) => k.interpolation === 'BEZIER')) throw unsupported('Moving the keys of an F-curve without updating it', 'Call fcurve.update() after setting co.');
  const c = curve.cycles;
  const m = slopes(keys, !!c && !c.timesBefore && !c.timesAfter && [c.before, c.after].every((x) => x.startsWith('REPEAT')));
  return (t) => {
    const i = keys.findLastIndex((k) => k.frame <= t);
    const a = keys[Math.max(i, 0)];
    const b = keys[i + 1];
    if (!a || !b || i < 0 || a.interpolation === 'CONSTANT') return a?.value ?? 0;
    const h = b.frame - a.frame;
    const u = (t - a.frame) / h;
    if (a.interpolation === 'LINEAR') return a.value + (b.value - a.value) * u;
    const v = 1 - u;
    return v * v * (1 + 2 * u) * a.value + u * u * (3 - 2 * u) * b.value + h * u * v * (v * at(m, i) - u * at(m, i + 1));
  };
}

/** What sets every animated object to a frame */
export function animator(objects: Obj[]): (frame: number) => void {
  const runs = objects.flatMap((o) => curvesOf(o).filter((c) => c.keys.length).map((c) => ({ i: c.index, of: held(o, c.path), value: sampler(c) })));
  return (frame) => {
    for (const { i, of, value } of runs) of?.set(i, f32(value(frame)));
  };
}

/** Keeps what the animated objects hold now, and gives what puts it back */
export function keepValues(objects: Obj[]): () => void {
  const animated = objects.filter((o) => curvesOf(o).length);
  const kept = animated.flatMap((o) => Object.values(KEYED).map((p) => ({ o, p, v: [...(p?.get(o) ?? [])] })));
  const poses = animated.map((o) => ({ o, pose: structuredClone(o.pose) }));
  return () => {
    for (const { o, p, v } of kept) v.forEach((x, i) => p?.set(o, i, x));
    for (const { o, pose } of poses) o.pose = pose;
  };
}

export const INTERPOLATIONS = ['CONSTANT', 'LINEAR', 'BEZIER'] as const satisfies Interpolation[];
