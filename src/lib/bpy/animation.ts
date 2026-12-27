// Animation of objects, of the bones they pose and of the shape keys of meshes: F-curves (fcurve.ts), held by an Action's slot, and what they set at a frame
import { poseOf } from './bones';
import { CONSTRAINT_RNA, type Constraint } from './constraints';
import { frameRange, sampler } from './fcurve';
import { f32 } from './math';
import { over, playing, slotOfStrip, stillOf, stripAt, tracksOf } from './nla';
import type { Placed } from './placed';
import { Armature, BpyError, Curve, ID_TYPES, Mesh, Movable, Obj, OwnNodes, unsupported, type Action, type ActionSlot, type Animated, type Blend, type FCurve, type IdKind, type NLA_BLENDS } from './scene';
import { LACKING, rna, type Held } from './reach';
import { blenderHas } from './rna';
import type { ShapeKey } from './shapes';
import { plain } from './values';

/** A property that takes keys, as numbers */
interface Keyed<T> {
  get(o: T): number[];
  set(o: T, i: number, v: number): void;
  whole?: Held['whole'];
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
  hide_viewport: { whole: 'STEP', get: (o) => [Number(o.hideViewport)], set: (o, _i, v) => (o.hideViewport = v >= 0.5) },
  hide_render: { whole: 'STEP', get: (o) => [Number(o.hideRender)], set: (o, _i, v) => (o.hideRender = v >= 0.5) }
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

/** The constraint a property is of, and which of its settings */
function onConstraint(path: string): { name: string; prop: string } | undefined {
  const [, name, prop] = /^constraints\["((?:[^"\\]|\\.)*)"\]\.(\w+)$/.exec(path) ?? [];
  return name !== undefined && prop !== undefined ? { name: name.replace(/\\(.)/g, '$1'), prop } : undefined;
}
/** A number or a switch of a constraint */
function heldBy(c: Constraint | undefined, prop: string): Held | undefined {
  if (!c) return undefined;
  if (prop === 'influence') return { get: () => [c.influence], set: (_i, v) => (c.influence = Math.min(1, Math.max(0, v))) };
  if (prop === 'mute' || prop === 'enabled') return { get: () => [Number(c.mute === (prop === 'mute'))], set: (_i, v) => (c.mute = v >= 0.5 === (prop === 'mute')), whole: 'STEP' };
  const kind = CONSTRAINT_RNA[c.type]?.[prop]?.t ?? '';
  return ['bool', 'int', 'float'].includes(kind) ? { get: () => [Number(c.settings.get(prop))], set: (_i, v) => void c.settings.set(prop, kind === 'bool' ? v >= 0.5 : kind === 'int' ? Math.round(v) : v), ...(kind !== 'float' && { whole: kind === 'int' ? 'INT' as const : 'STEP' as const }) } : kind ? LACKING : undefined;
}
const CURVE: Record<string, Keyed<Curve> | undefined> = { eval_time: { get: (o) => [o.evalTime], set: (o, _i, v) => (o.evalTime = v) } };

/** Blender's two letters for what an action moves */
const LETTERS: Partial<Record<IdKind, string>> = { objects: 'OB', meshes: 'KE', curves: 'CU', metaballs: 'MB', lattices: 'LT', armatures: 'AR', materials: 'MA', cameras: 'CA', lights: 'LA', worlds: 'WO', textures: 'TE', node_groups: 'NT', scenes: 'SC' };
export const lettersOf = (o: Animated): string => (o instanceof OwnNodes ? 'NT' : (LETTERS[o.kind] ?? 'OB'));

/** The custom property a path names */
const customName = (path: string): string | undefined => /^\["((?:[^"\\]|\\.)*)"\]$/.exec(path)?.[1]?.replace(/\\(.)/g, '$1');
/** A custom property that is a number or a row of them, its floats marked as Python gives them */
function custom(props: Map<string, unknown>, name: string): Held | undefined {
  const [kept, now] = [props.get(name), plain(props.get(name))];
  const row = Array.isArray(now);
  if (![now].flat().every((x) => typeof x === 'number' || (!row && typeof x === 'boolean'))) return undefined;
  const get = (): number[] => [plain(props.get(name))].flat().map(Number);
  const whole = typeof now === 'boolean' ? 'STEP' : kept === now ? 'INT' : undefined;
  const as = (x: number): unknown => (whole === 'STEP' ? x >= 0.5 : whole ? Math.floor(x + 0.5) : x);
  const set = (i: number, x: number) => {
    const v = row ? get().map((was, k) => as(k === i ? x : was)) : as(x);
    props.set(name, whole ? v : { $f: v });
  };
  return { get, set, ...(whole && { whole }) };
}

/** What a path names, if there is such a thing: what moves most is told here, the rest as Python finds it */
export function held(o: Animated, path: string): Held | undefined {
  const of = <T>(x: T, prop: Keyed<T> | undefined): Held | undefined => prop && { get: () => prop.get(x), set: (i, v) => prop.set(x, i, v), ...(prop.whole && { whole: prop.whole }) };
  const { bone, shape, prop } = partsOf(path);
  const own = customName(path);
  if (own !== undefined) return o instanceof OwnNodes ? undefined : custom(o.props, own);
  if (!(o instanceof Obj || o instanceof Mesh || o instanceof Curve)) return rna.reach(o, path);
  if (o instanceof Mesh) {
    const key = o.data.shapes.find((k) => k.name === shape);
    return (key && of(key, SHAPE[prop])) ?? rna.reach(o, path);
  }
  if (shape !== undefined) return undefined;
  if (o instanceof Curve) return of(o, CURVE[prop]) ?? rna.reach(o, path);
  const b = bone !== undefined && o.data instanceof Armature ? o.data.bones.find((x) => x.name === bone) : undefined;
  if (bone !== undefined && !b) return undefined;
  const on = onConstraint(prop);
  if (on) return heldBy(o.constraints.find((c) => c.name === on.name && c.bone === b?.id), on.prop);
  return (b ? of(poseOf(o.pose, b.id), PLACE[prop]) : of(o, KEYED[prop])) ?? rna.reach(o, path);
}

/** The types whose names a wrong path is told by */
const typeOf = (o: Animated, bone?: string, shape?: string): string => (o instanceof OwnNodes ? 'ShaderNodeTree' : bone !== undefined ? 'PoseBone' : o instanceof Mesh ? (shape === undefined ? 'Key' : 'ShapeKey') : ID_TYPES[o.kind]);
/** What a path names, on the thing itself or on a part of it (within): its whole path, its numbers, and which of them index asks for, all when it is -1 */
export function keyedPath(o: Animated, path: string, index: number, fn: string, within = ''): { path: string; values: number[]; items: number[]; whole?: Held['whole'] } {
  const whole = within ? `${within}${path.startsWith('[') ? '' : '.'}${path}` : path;
  const { bone, shape, prop } = partsOf(whole);
  if (/^(data|shape_keys|node_tree)\./.test(prop)) throw new BpyError('ValueError', `${fn} path spans ID blocks`);
  // From a posed bone Blender does not find what its constraints have
  const lostIt = bone !== undefined && within === bonePath(bone) && path.startsWith('constraints[');
  const found = lostIt || NOT_ANIMATABLE.has(prop) || /\.(name|type|\w*target|\w+_space)$/.test(prop) ? undefined : held(o, whole);
  if (!found || found.still || found.lacking) {
    if (found?.still || NOT_ANIMATABLE.has(prop) || (!lostIt && onConstraint(prop))) throw new BpyError('TypeError', `${fn} property "${path}" not animatable`);
    const [, base] = /^(.+?)(?:\.[xyzwrgba]|\[\d+\])$/.exec(whole) ?? [];
    if (base !== undefined && held(o, base)) throw new BpyError('ValueError', `${fn} path includes index, must be a separate argument`);
    const last = /^\w*/.exec(prop)?.[0] ?? '';
    if (found || blenderHas(typeOf(o, bone, shape), last)) throw unsupported(`Keying ${path}`, 'Key what is a number, a row of numbers or a switch, and what this bpy has.');
    throw new BpyError('TypeError', `${fn} property "${path}" not found`);
  }
  const values = found.get();
  const n = values.length;
  if (n > 1 && index >= n) throw new BpyError('TypeError', `${fn} index out of range "${path}", given ${index}, array length is ${n}`);
  return { path: whole, values, items: index < 0 || n === 1 ? values.map((_, i) => i) : [index], ...(found.whole && { whole: found.whole }) };
}

/** The slot the animation runs from */
export const slotOf = (o: Animated): ActionSlot | undefined => o.animation?.action?.slots.find((s) => s.handle === o.animation?.slot);
export const curvesOf = (o: Animated): FCurve[] => slotOf(o)?.curves ?? [];
/** Those of its NLA tracks too, playing or not */
export const everyCurve = (o: Animated): FCurve[] => [...new Set([...curvesOf(o), ...tracksOf(o).flatMap((t) => t.strips.flatMap((s) => slotOfStrip(s)?.curves ?? []))])];

/** Whether a slot is for things of this kind */
export const suits = (slot: ActionSlot, o: Animated): boolean => slot.kind === lettersOf(o);
const slotName = (o: Animated): string => (o instanceof Mesh ? o.keyName : o.name);

/** Gives something an action: it runs the slot it ran before, or the one of its name, as in Blender */
export function assignAction(o: Animated, action: Action | null): void {
  const { last = slotName(o) } = o.animation ?? {};
  o.animation = { ...o.animation, action, slot: action?.slots.find((s) => s.name === last && suits(s, o))?.handle ?? 0, last };
}

export function newSlot(action: Action, name: string, kind = 'OB'): ActionSlot {
  let n = name;
  for (let i = 1; action.slots.some((s) => s.name === n && s.kind === kind); i++) n = `${name}.${String(i).padStart(3, '0')}`;
  const slot: ActionSlot = { handle: Math.max(0, ...action.slots.map((s) => s.handle)) + 1, name: n, kind, curves: null };
  action.slots.push(slot);
  return slot;
}

/** The curves a slot has in the action's strip, which are made with it when they are asked for */
export function bagOf(action: Action, slot: ActionSlot): FCurve[] {
  action.layer ??= 'Layer';
  action.strip = true;
  return (slot.curves ??= []);
}

/** The curves the keys go to: the action and its slot are made with the first key. An object and its data share one, when no other object has the data; the nodes of a material take the material's */
export function ensureCurves(blend: Blend, o: Animated): FCurve[] {
  const nodes = o instanceof OwnNodes;
  const data = o instanceof Obj ? o.data : nodes ? null : o;
  const users = blend.objects.filter((x) => x.data === data);
  const other = nodes ? o.owner : data && users.length === 1 && (data instanceof Mesh || data instanceof Movable) ? (o === data ? users[0] : data) : undefined;
  const action = o.animation?.action ?? other?.animation?.action ?? blend.newAction(`${nodes ? o.owner.name : o.name}Action`);
  if (o.animation?.action !== action) assignAction(o, action);
  const slot = slotOf(o) ?? newSlot(action, slotName(o), lettersOf(o));
  o.animation = { ...o.animation, action, slot: slot.handle, last: slot.name };
  return bagOf(action, slot);
}

/** Whether a curve gives values: one without keys may by its modifiers */
export const moves = (c: FCurve): boolean => !c.mute && (c.keys.length > 0 || !!c.modifiers?.length);

/** Whether it gives more than one value */
export const movesOver = (c: FCurve): boolean => moves(c) && (!!c.modifiers?.length || c.keys.some((k) => k.value !== c.keys[0]?.value));

/** A number of something over time */
interface Move {
  path: string;
  index: number;
  value: (frame: number) => number;
}
/** What a layer gives of the numbers of a property at a frame, and how it goes over the layers under it */
interface Layer {
  paths: Map<string, Set<number>>;
  at: (path: string, frame: number) => { own: (number | undefined)[]; how: (typeof NLA_BLENDS)[number]; share: number } | undefined;
}
const byPath = (curves: FCurve[]): Map<string, ((frame: number) => number)[]> => {
  const out = new Map<string, ((frame: number) => number)[]>();
  for (const c of curves) {
    const all = out.get(c.path) ?? [];
    all[c.index] = sampler(c);
    out.set(c.path, all);
  }
  return out;
};
const read = (all: ((frame: number) => number)[] | undefined, frame: number): (number | undefined)[] => Array.from(all ?? [], (f) => f?.(frame));
/** What moves something: its action, over what its NLA tracks give, over what a property is by itself */
function movesOf(o: Animated): Move[] {
  const own = curvesOf(o).filter(moves);
  const { alone, tracks } = playing(o.animation ?? { action: null, slot: 0 });
  if (!tracks.length) return own.map((c) => ({ path: c.path, index: c.index, value: sampler(c) }));
  const paths = (curves: FCurve[]) => new Map([...new Set(curves.map((c) => c.path))].map((p) => [p, new Set(curves.flatMap((c) => (c.path === p ? [c.index] : [])))]));
  const layers = tracks.map((track): Layer => {
    const curves = track.strips.map((s) => (slotOfStrip(s)?.curves ?? []).filter(moves));
    const values = new Map(track.strips.map((s, i) => [s, byPath(curves[i] ?? [])]));
    return { paths: paths(curves.flat()), at: (path, frame) => {
      const now = stripAt(track, frame);
      return now && { own: read(values.get(now.strip)?.get(path), now.frame), how: now.strip.blend ?? 'REPLACE', share: now.share };
    } };
  });
  if (!alone && own.length) {
    const values = byPath(own);
    const [first, last] = frameRange(own);
    const { blend: how = 'REPLACE', influence: share = 1, extrapolation = 'HOLD' } = o.animation?.over ?? {};
    layers.push({ paths: paths(own), at: (path, frame) => ((extrapolation === 'HOLD' || frame >= first) && (extrapolation !== 'NOTHING' || frame <= last) ? { own: read(values.get(path), frame), how, share } : undefined) });
  }
  return [...new Set(layers.flatMap((l) => [...l.paths.keys()]))].flatMap((path) => {
    const { prop } = partsOf(path);
    const indices = [...new Set(layers.flatMap((l) => [...(l.paths.get(path) ?? [])]))];
    // The numbers of a turn go over each other together
    const n = prop === 'rotation_quaternion' ? 4 : Math.max(...indices) + 1;
    let kept: { frame: number; values: number[] } | undefined;
    const values = (frame: number): number[] => {
      if (kept?.frame === frame) return kept.values;
      const made = layers.reduce((under, l) => {
        const now = l.at(path, frame);
        return now?.own.length ? over(prop, under, now.own, now.how, now.share) : under;
      }, Array.from({ length: n }, (_, i) => stillOf(prop, i)));
      kept = { frame, values: made };
      return made;
    };
    return (prop === 'rotation_quaternion' ? [0, 1, 2, 3] : indices).map((index) => ({ path, index, value: (frame: number) => values(frame)[index] ?? 0 }));
  });
}

/** What a curve of a path moves, if it may move */
const moving = (o: Animated, path: string): Held | undefined => {
  const of = held(o, path);
  return of?.still ? undefined : of;
};
/** What sets everything animated to a frame */
export function animator(objects: Animated[]): (frame: number) => void {
  const runs = objects.flatMap((o) => movesOf(o).map(({ path, index, value }) => ({ i: index, of: moving(o, path), value })));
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
  // Before these, what they know no more of than its path
  const others = moved.flatMap((o) => [...new Set(everyCurve(o).map((c) => c.path))].flatMap((path) => held(o, path) ?? [])).map((of) => ({ of, was: of.get() }));
  return () => {
    for (const { of, was } of others) was.forEach((x, i) => of.set(i, x));
    for (const { o, p, v } of kept) v.forEach((x, i) => p?.set(o, i, x));
    for (const { o, pose } of poses) o.pose = pose;
    for (const { c, was } of constraints) Object.assign(c, was);
    for (const { key, value } of values) key.value = value;
  };
}
