// Animation of objects, of the bones they pose and of the shape keys of meshes: keys on F-curves, held by an Action's slot, and the values they give at a frame. Blender's keys
// have automatic handles, which make each piece between two keys a cubic with a slope at each end
import { poseOf } from './bones';
import { CONSTRAINT_RNA, type Constraint } from './constraints';
import { at, f32 } from './math';
import { playing, slotOfStrip, stripAt, tracksOf } from './nla';
import type { Placed } from './placed';
import { Armature, BpyError, Curve, Mesh, Obj, unsupported, type Action, type ActionSlot, type Animated, type Blend, type FCurve, type Interpolation, type Key } from './scene';
import { blenderHas } from './rna';
import type { ShapeKey } from './shapes';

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
  delta_rotation_euler: { get: (o) => o.deltaRotationEuler, set: (o, i, v) => (o.deltaRotationEuler[i] = v) },
  delta_rotation_quaternion: { get: (o) => o.deltaRotationQuaternion, set: (o, i, v) => (o.deltaRotationQuaternion[i] = v) },
  delta_scale: { get: (o) => o.deltaScale, set: (o, i, v) => (o.deltaScale[i] = v) },
  hide_viewport: { get: (o) => [Number(o.hideViewport)], set: (o, _i, v) => (o.hideViewport = v >= 0.5) },
  hide_render: { get: (o) => [Number(o.hideRender)], set: (o, _i, v) => (o.hideRender = v >= 0.5) }
};
const SHAPE: Record<string, Keyed<ShapeKey> | undefined> = { value: { get: (o) => [o.value], set: (o, _i, v) => (o.value = Math.min(o.sliderMax, Math.max(o.sliderMin, v))) } };
const NOT_ANIMATABLE = new Set(['name', 'name_full', 'type', 'data', 'parent', 'children', 'dimensions', 'matrix_world', 'matrix_basis', 'matrix_local', 'matrix_parent_inverse', 'active_material', 'animation_data', 'users', 'mode']);

const quoted = (name: string): string => `"${name.replace(/["\\]/g, '\\$&')}"`;
/** The path of a bone from the object that poses it, and of a shape key from the keys of its mesh */
export const bonePath = (name: string): string => `pose.bones[${quoted(name)}]`;
export const shapePath = (name: string): string => `key_blocks[${quoted(name)}]`;
/** The path of a constraint from its object or its bone */
export const constraintPath = (name: string): string => `constraints[${quoted(name)}]`;
/** The curves of something go on under a part's new name */
export const renamePaths = (o: Animated, was: string, now: string): void => {
  for (const c of everyCurve(o)) if (c.path.startsWith(`${was}.`)) c.path = now + c.path.slice(was.length);
};
/** The property a path ends in, and the bone or the shape key whose it is, when it is one's */
export function partsOf(path: string): { bone?: string; shape?: string; prop: string } {
  const [, of, name, prop = path] = /^(pose\.bones|key_blocks)\["((?:[^"\\]|\\.)*)"\]\.(.+)$/.exec(path) ?? [];
  return { [of === 'key_blocks' ? 'shape' : 'bone']: name?.replace(/\\(.)/g, '$1'), prop };
}

/** A keyed property of one object */
interface Held {
  get(): number[];
  set(i: number, v: number): void;
}
/** The constraint a property is of, and which of its settings */
function onConstraint(path: string): { name: string; prop: string } | undefined {
  const [, name, prop] = /^constraints\["((?:[^"\\]|\\.)*)"\]\.(\w+)$/.exec(path) ?? [];
  return name !== undefined && prop !== undefined ? { name: name.replace(/\\(.)/g, '$1'), prop } : undefined;
}
/** A number or a switch of a constraint */
function heldBy(c: Constraint | undefined, prop: string): Held | undefined {
  if (!c) return undefined;
  if (prop === 'influence') return { get: () => [c.influence], set: (_i, v) => (c.influence = Math.min(1, Math.max(0, v))) };
  if (prop === 'mute' || prop === 'enabled') return { get: () => [Number(c.mute === (prop === 'mute'))], set: (_i, v) => (c.mute = v >= 0.5 === (prop === 'mute')) };
  const kind = CONSTRAINT_RNA[c.type]?.[prop]?.t ?? '';
  return ['bool', 'int', 'float'].includes(kind) ? { get: () => [Number(c.settings.get(prop))], set: (_i, v) => void c.settings.set(prop, kind === 'bool' ? v >= 0.5 : kind === 'int' ? Math.round(v) : v) } : undefined;
}
const CURVE: Record<string, Keyed<Curve> | undefined> = { eval_time: { get: (o) => [o.evalTime ?? 0], set: (o, _i, v) => (o.evalTime = v) } };

/** What kind of thing a slot moves */
export type Moved = 'object' | 'shapes' | 'curve';
export const movedBy = (o: Animated): Moved => (o instanceof Mesh ? 'shapes' : o instanceof Curve ? 'curve' : 'object');
export const slotMoves = ({ shapes, curve }: ActionSlot): Moved => (shapes ? 'shapes' : curve ? 'curve' : 'object');

/** What a path names: nothing where there is not such a bone or shape key */
function held(o: Animated, path: string): Held | undefined {
  const of = <T>(x: T, prop: Keyed<T> | undefined): Held | undefined => prop && { get: () => prop.get(x), set: (i, v) => prop.set(x, i, v) };
  const { bone, shape, prop } = partsOf(path);
  if (o instanceof Mesh) {
    const key = o.data.shapes.find((k) => k.name === shape);
    return key && of(key, SHAPE[prop]);
  }
  if (shape !== undefined) return undefined;
  if (o instanceof Curve) return of(o, CURVE[prop]);
  const b = bone !== undefined && o.data instanceof Armature ? o.data.bones.find((x) => x.name === bone) : undefined;
  if (bone !== undefined && !b) return undefined;
  const on = onConstraint(prop);
  if (on) return heldBy(o.constraints.find((c) => c.name === on.name && c.bone === b?.id), on.prop);
  return !b ? of(o, KEYED[prop]) : of(poseOf(o.pose, b.id), PLACE[prop]);
}

/** Fails for a path that names nothing that takes keys, on what a slot of this kind moves. A property may be named beside the bone or key whose it is (within) */
export function checkPath(path: string, fn: string, moved: Moved, within?: string): void {
  const { bone, shape, prop } = partsOf(within === undefined ? path : `${within}.${path}`);
  if (/^(data|shape_keys)\./.test(prop)) throw new BpyError('ValueError', `${fn} path spans ID blocks`);
  const shapes = moved === 'shapes';
  const on = moved === 'object' ? onConstraint(prop) : undefined;
  // From a posed bone Blender does not find what its constraints have
  if (on && (within === undefined || !path.startsWith('constraints['))) {
    if (/target$|_space$|^(name|type)$/.test(on.prop)) throw new BpyError('TypeError', `${fn} property "${path}" not animatable`);
    return;
  }
  const known = moved === 'curve' ? CURVE : shapes ? (shape === undefined ? {} : SHAPE) : bone === undefined ? KEYED : PLACE;
  const type = moved === 'curve' ? 'Curve' : shapes ? (shape === undefined ? 'Key' : 'ShapeKey') : bone === undefined ? 'Object' : 'PoseBone';
  if (!known[prop]) {
    const [, base = ''] = /^(\w+)(?:\.\w+|\[\d+\])$/.exec(prop) ?? [];
    if (known[base]) throw new BpyError('ValueError', `${fn} path includes index, must be a separate argument`);
    if (NOT_ANIMATABLE.has(prop)) throw new BpyError('TypeError', `${fn} property "${path}" not animatable`);
    if (blenderHas(type, /^\w*/.exec(prop)?.[0] ?? '')) throw unsupported(`Keying ${path}`, shapes ? "Key the value of a shape key: shape_keys.key_blocks[name].keyframe_insert('value', frame=…)." : `Key ${Object.keys(known).join(', ')}.`);
    throw new BpyError('TypeError', `${fn} property "${path}" not found`);
  }
}

/** What a path names, on the thing itself or on a bone or shape key of it (within): its whole path, its numbers, and which of them index asks for, all when it is -1 */
export function keyedPath(o: Animated, path: string, index: number, fn: string, within?: string): { path: string; values: number[]; items: number[] } {
  checkPath(path, fn, movedBy(o), within);
  const whole = within === undefined ? path : `${within}.${path}`;
  const values = held(o, whole)?.get();
  if (!values) throw new BpyError('TypeError', `${fn} property "${path}" not found`);
  const n = values.length;
  if (n > 1 && index >= n) throw new BpyError('TypeError', `${fn} index out of range "${path}", given ${index}, array length is ${n}`);
  return { path: whole, values, items: index < 0 || n === 1 ? values.map((_, i) => i) : [index] };
}

/** The slot the animation runs from */
export const slotOf = (o: Animated): ActionSlot | undefined => o.animation?.action?.slots.find((s) => s.handle === o.animation?.slot);
export const curvesOf = (o: Animated): FCurve[] => slotOf(o)?.curves ?? [];
/** Those of its NLA tracks too, playing or not */
export const everyCurve = (o: Animated): FCurve[] => [...new Set([...curvesOf(o), ...tracksOf(o).flatMap((t) => t.strips.flatMap((s) => slotOfStrip(s)?.curves ?? []))])];

/** Whether a slot is for things of this kind */
export const suits = (slot: ActionSlot, o: Animated): boolean => slotMoves(slot) === movedBy(o);
const slotName = (o: Animated): string => (o instanceof Mesh ? o.keyName : o.name);

/** Gives something an action: it runs the slot it ran before, or the one of its name, as in Blender */
export function assignAction(o: Animated, action: Action | null): void {
  const { last = slotName(o) } = o.animation ?? {};
  o.animation = { ...o.animation, action, slot: action?.slots.find((s) => s.name === last && suits(s, o))?.handle ?? 0, last };
}

export function newSlot(action: Action, name: string, moved: Moved = 'object'): ActionSlot {
  let n = name;
  for (let i = 1; action.slots.some((s) => s.name === n && slotMoves(s) === moved); i++) n = `${name}.${String(i).padStart(3, '0')}`;
  const slot: ActionSlot = { handle: Math.max(0, ...action.slots.map((s) => s.handle)) + 1, name: n, ...(moved === 'shapes' && { shapes: true }), ...(moved === 'curve' && { curve: true }), curves: null };
  action.slots.push(slot);
  return slot;
}

/** The curves a slot has in the action's strip, which are made with it when they are asked for */
export function bagOf(action: Action, slot: ActionSlot): FCurve[] {
  action.layer ??= 'Layer';
  action.strip = true;
  return (slot.curves ??= []);
}

/** The curves the keys go to: the action and its slot are made with the first key. An object and its data (the shape keys of a mesh, a curve) share one, when no other object has the data */
export function ensureCurves(blend: Blend, o: Animated): FCurve[] {
  const data = o instanceof Obj ? o.data : o;
  const users = blend.objects.filter((x) => x.data === data);
  const other = users.length === 1 && (data instanceof Mesh || data instanceof Curve) ? (o === data ? users[0] : data) : undefined;
  const action = o.animation?.action ?? other?.animation?.action ?? blend.newAction(`${o.name}Action`);
  if (o.animation?.action !== action) assignAction(o, action);
  const slot = slotOf(o) ?? newSlot(action, slotName(o), movedBy(o));
  o.animation = { ...o.animation, action, slot: slot.handle, last: slot.name };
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
 * The slope at each key with Blender's automatic handles: level at the ends, else the one that makes the curve's bend
 * continuous. A clamped one is level where the values turn too, and held so that no piece runs past its keys. In a loop the last key
 * comes before the first
 */
export function slopes(keys: Key[], loop: boolean): number[] {
  const n = keys.length;
  const x = keys.map((k) => k.frame);
  const y = keys.map((k) => k.value);
  const h = x.slice(1).map((v, i) => v - at(x, i));
  const d = y.slice(1).map((v, i) => (v - at(y, i)) / at(h, i));
  const m = keys.map(() => 0);
  // The key and the piece before each; the first key's slope is the last's too
  const before = keys.map((_, i) => i - 1);
  if (loop) before[0] = n - 2;
  const free = keys.flatMap((_, i) => (i < n - 1 && (i > 0 || (loop && n > 1)) && (keys[i]?.free || at(d, at(before, i)) * at(d, i) > 0) ? [i] : []));
  // Each slope from its neighbors', over and over until none changes
  for (let round = 0, moved = Infinity; round < 400 && moved > 1e-9; round++) {
    moved = 0;
    for (const i of free) {
      const [h0, h1, d0, d1] = [at(h, at(before, i)), at(h, i), at(d, at(before, i)), at(d, i)];
      const v = (3 * (d0 / h0 + d1 / h1) - at(m, at(before, i)) / h0 - at(m, i + 1) / h1) / (2 * (1 / h0 + 1 / h1));
      const s = Math.sign(d1);
      const next = keys[i]?.free ? v : s * Math.max(0, Math.min(3 * Math.min(Math.abs(d0), Math.abs(d1)), v * s));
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

/** A number of something over time */
interface Move {
  path: string;
  index: number;
  value: (frame: number) => number;
}
/** What moves something: its action, over what its NLA tracks give, over what a property is by itself */
function movesOf(o: Animated): Move[] {
  const own = curvesOf(o).filter((c) => c.keys.length);
  const { alone, tracks } = playing(o.animation ?? { action: null, slot: 0 });
  if (!tracks.length) return own.map((c) => ({ path: c.path, index: c.index, value: sampler(c) }));
  const layers = [
    ...tracks.map((track) => {
      const values = new Map(track.strips.map((s) => [s, new Map((slotOfStrip(s)?.curves ?? []).filter((c) => c.keys.length).map((c) => [`${c.path} ${c.index}`, { c, value: sampler(c) }]))]));
      return { curves: [...values.values()].flatMap((v) => [...v.values()].map((x) => x.c)), at: (key: string, frame: number) => {
        const now = stripAt(track, frame);
        return now && values.get(now.strip)?.get(key)?.value(now.frame);
      } };
    }),
    ...(alone ? [] : own.map((c) => ({ c, value: sampler(c) })).map(({ c, value }) => ({ curves: [c], at: (key: string, frame: number) => (key === `${c.path} ${c.index}` ? value(frame) : undefined) })))
  ].reverse();
  const all = new Map(layers.flatMap((l) => l.curves.map((c) => [`${c.path} ${c.index}`, c])));
  return [...all].map(([key, { path, index }]) => {
    const { prop } = partsOf(path);
    const still = prop === 'scale' || (prop === 'rotation_quaternion' && index === 0) || (prop === 'rotation_axis_angle' && index === 2) ? 1 : 0;
    const by = layers.filter((l) => l.curves.some((c) => c.path === path && c.index === index));
    return {
      path,
      index,
      value: (frame) => {
        for (const l of by) {
          const v = l.at(key, frame);
          if (v !== undefined) return v;
        }
        return still;
      }
    };
  });
}

/** What sets everything animated to a frame */
export function animator(objects: Animated[]): (frame: number) => void {
  const runs = objects.flatMap((o) => movesOf(o).map(({ path, index, value }) => ({ i: index, of: held(o, path), value })));
  return (frame) => {
    for (const { i, of, value } of runs) of?.set(i, f32(value(frame)));
  };
}

/** Whether the keys of something give it another place or shape at one frame than at another */
export const movesBetween = (o: Animated, a: number, b: number): boolean =>
  movesOf(o).some(({ value }) => Math.abs(value(a) - value(b)) > 1e-4);

/** Keeps what these hold now of what takes keys, and gives what puts it back */
export function keepValues(moved: Animated[]): () => void {
  const animated = moved.filter((o) => o instanceof Obj);
  const values = moved.flatMap((o) => (o instanceof Mesh ? o.data.shapes : [])).map((key) => ({ key, value: key.value }));
  const kept = animated.flatMap((o) => Object.values(KEYED).map((p) => ({ o, p, v: [...(p?.get(o) ?? [])] })));
  const poses = animated.map((o) => ({ o, pose: structuredClone(o.pose) }));
  const constraints = animated.flatMap((o) => o.constraints).map((c) => ({ c, was: { mute: c.mute, influence: c.influence, settings: new Map(c.settings) } }));
  const times = moved.filter((o) => o instanceof Curve).map((o) => ({ o, was: o.evalTime }));
  return () => {
    for (const { o, was } of times) o.evalTime = was;
    for (const { o, p, v } of kept) v.forEach((x, i) => p?.set(o, i, x));
    for (const { o, pose } of poses) o.pose = pose;
    for (const { c, was } of constraints) Object.assign(c, was);
    for (const { key, value } of values) key.value = value;
  };
}

export const INTERPOLATIONS = ['CONSTANT', 'LINEAR', 'BEZIER'] as const satisfies Interpolation[];
