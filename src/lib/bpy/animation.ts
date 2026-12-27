// Animation of objects, of the bones they pose and of the shape keys of meshes: F-curves (fcurve.ts), held by an Action's slot, and what they set at a frame
import { frameRange, sampler } from './fcurve';
import { f32 } from './math';
import { over, playing, slotOfStrip, stillOf, stripAt, tracksOf } from './nla';
import { BpyError, ID_LETTERS, ID_TYPES, Mesh, Movable, Obj, OwnNodes, unsupported, type Action, type ActionSlot, type Animated, type Blend, type FCurve, type NLA_BLENDS } from './scene';
import { driven, driversOf } from './drivers';
import { bonePath, held, KEYED, onConstraint, partsOf } from './held';
import type { Held } from './reach';
import { blenderHas } from './rna';

const NOT_ANIMATABLE = new Set(['name', 'name_full', 'type', 'data', 'parent', 'children', 'dimensions', 'matrix_world', 'matrix_basis', 'matrix_local', 'matrix_parent_inverse', 'active_material', 'animation_data', 'users', 'mode']);

/** The curves of something go on under a part's new name */
export const renamePaths = (o: Animated, was: string, now: string): void => {
  for (const c of everyCurve(o)) if (c.path.startsWith(`${was}.`)) c.path = now + c.path.slice(was.length);
};
/** Blender's two letters for what an action moves */
export const lettersOf = (o: Animated): string => (o instanceof OwnNodes ? 'NT' : o instanceof Mesh ? 'KE' : ID_LETTERS[o.kind]);

/** The types whose names a wrong path is told by */
const typeOf = (o: Animated, bone?: string, shape?: string): string => (o instanceof OwnNodes ? 'ShaderNodeTree' : bone !== undefined ? 'PoseBone' : o instanceof Mesh ? (shape === undefined ? 'Key' : 'ShapeKey') : ID_TYPES[o.kind]);
/** What a path names, on the thing itself or on a part of it (within): its whole path, its numbers, and which of them index asks for, all when it is -1 */
export function keyedPath(o: Animated, path: string, index: number, fn: string, within = ''): { path: string; values: number[]; items: number[]; whole?: Held['whole'] } {
  const whole = within ? `${within}${path.startsWith('[') ? '' : '.'}${path}` : path;
  const { bone, shape, prop } = partsOf(whole);
  if (/^(data|shape_keys|node_tree)\./.test(prop)) throw new BpyError('ValueError', `${fn} path spans ID blocks`);
  // From a posed bone Blender does not find what its constraints have
  const lostIt = bone !== undefined && within === bonePath(bone) && path.startsWith('constraints[');
  const [, base] = /^(.+?)(?:\.[xyzwrgba]|\[\d+\])$/.exec(whole) ?? [];
  if (base !== undefined && held(o, base)) throw new BpyError('ValueError', `${fn} path includes index, must be a separate argument`);
  const found = lostIt || NOT_ANIMATABLE.has(prop) || /\.(name|type|\w*target|\w+_space)$/.test(prop) ? undefined : held(o, whole);
  if (!found || found.still || found.lacking) {
    if (found?.still || NOT_ANIMATABLE.has(prop) || (!lostIt && onConstraint(prop))) throw new BpyError('TypeError', `${fn} property "${path}" not animatable`);
    const last = /^\w*/.exec(prop)?.[0] ?? '';
    if (found || (!whole.includes('[') && blenderHas(typeOf(o, bone, shape), last))) throw unsupported(`Keying ${path}`, 'Key what is a number, a row of numbers or a switch, and what this bpy has.');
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
/** What sets everything animated to a frame, and then what drivers move by that */
export function animator(blend: Blend, note?: (what: string) => unknown): (frame: number) => void {
  const runs = blend.animated.flatMap((o) => movesOf(o).map(({ path, index, value }) => ({ i: index, of: moving(o, path), value })));
  const drive = driven(blend, note);
  return (frame) => {
    for (const { i, of, value } of runs) of?.set(i, f32(value(frame)));
    drive(frame);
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
  const others = moved.flatMap((o) => [...new Set([...everyCurve(o), ...driversOf(o)].map((c) => c.path))].flatMap((path) => held(o, path) ?? [])).map((of) => ({ of, was: of.get() }));
  return () => {
    for (const { of, was } of others) was.forEach((x, i) => of.set(i, x));
    for (const { o, p, v } of kept) v.forEach((x, i) => p?.set(o, i, x));
    for (const { o, pose } of poses) o.pose = pose;
    for (const { c, was } of constraints) Object.assign(c, was);
    for (const { key, value } of values) key.value = value;
  };
}
