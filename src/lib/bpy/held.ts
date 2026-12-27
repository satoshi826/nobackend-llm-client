// What the path of a curve or a driver names: a property of an object, of a bone it poses, of a constraint, of a shape key, or a custom one
import { poseOf } from './bones';
import { CONSTRAINT_RNA, type Constraint } from './constraints';
import type { Placed } from './placed';
import { LACKING, rna, type Held } from './reach';
import { Armature, Curve, Mesh, Obj, OwnNodes, type Animated } from './scene';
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
export const KEYED: Record<string, Keyed<Obj> | undefined> = {
  ...PLACE,
  delta_location: { get: (o) => o.deltaLocation, set: (o, i, v) => (o.deltaLocation[i] = v) },
  delta_rotation_euler: { get: (o) => o.deltaRotationEuler, set: (o, i, v) => (o.deltaRotationEuler[i] = v) },
  delta_rotation_quaternion: { get: (o) => o.deltaRotationQuaternion, set: (o, i, v) => (o.deltaRotationQuaternion[i] = v) },
  delta_scale: { get: (o) => o.deltaScale, set: (o, i, v) => (o.deltaScale[i] = v) },
  hide_viewport: { whole: 'STEP', get: (o) => [Number(o.hideViewport)], set: (o, _i, v) => (o.hideViewport = v >= 1) },
  hide_render: { whole: 'STEP', get: (o) => [Number(o.hideRender)], set: (o, _i, v) => (o.hideRender = v >= 1) }
};
const SHAPE: Record<string, Keyed<ShapeKey> | undefined> = { value: { get: (o) => [o.value], set: (o, _i, v) => (o.value = Math.min(o.sliderMax, Math.max(o.sliderMin, v))) } };

const quoted = (name: string): string => `"${name.replace(/["\\]/g, '\\$&')}"`;
/** The path of a bone from the object that poses it, and of a shape key from the keys of its mesh */
export const bonePath = (name: string): string => `pose.bones[${quoted(name)}]`;
export const shapePath = (name: string): string => `key_blocks[${quoted(name)}]`;
/** The path of a constraint from its object or its bone */
export const constraintPath = (name: string): string => `constraints[${quoted(name)}]`;
/** The property a path ends in, and the bone or the shape key whose it is, when it is one's */
export function partsOf(path: string): { bone?: string; shape?: string; prop: string } {
  const [, of, name, prop = path] = /^(pose\.bones|key_blocks)\["((?:[^"\\]|\\.)*)"\]\.(.+)$/.exec(path) ?? [];
  return { [of === 'key_blocks' ? 'shape' : 'bone']: name?.replace(/\\(.)/g, '$1'), prop };
}

/** The constraint a property is of, and which of its settings */
export function onConstraint(path: string): { name: string; prop: string } | undefined {
  const [, name, prop] = /^constraints\["((?:[^"\\]|\\.)*)"\]\.(\w+)$/.exec(path) ?? [];
  return name !== undefined && prop !== undefined ? { name: name.replace(/\\(.)/g, '$1'), prop } : undefined;
}
/** A number or a switch of a constraint */
function heldBy(c: Constraint | undefined, prop: string): Held | undefined {
  if (!c) return undefined;
  if (prop === 'influence') return { get: () => [c.influence], set: (_i, v) => (c.influence = Math.min(1, Math.max(0, v))) };
  if (prop === 'mute' || prop === 'enabled') return { get: () => [Number(c.mute === (prop === 'mute'))], set: (_i, v) => (c.mute = v >= 1 === (prop === 'mute')), whole: 'STEP' };
  const kind = CONSTRAINT_RNA[c.type]?.[prop]?.t ?? '';
  return ['bool', 'int', 'float'].includes(kind) ? { get: () => [Number(c.settings.get(prop))], set: (_i, v) => void c.settings.set(prop, kind === 'bool' ? v >= 1 : kind === 'int' ? Math.trunc(v) : v), ...(kind !== 'float' && { whole: kind === 'int' ? 'INT' as const : 'STEP' as const }) } : kind ? LACKING : undefined;
}
const CURVE: Record<string, Keyed<Curve> | undefined> = { eval_time: { get: (o) => [o.evalTime], set: (o, _i, v) => (o.evalTime = v) } };

/** The custom property a path names */
const customName = (path: string): string | undefined => /^\["((?:[^"\\]|\\.)*)"\]$/.exec(path)?.[1]?.replace(/\\(.)/g, '$1');
/** A custom property that is a number or a row of them, its floats marked as Python gives them */
function custom(props: Map<string, unknown>, name: string): Held | undefined {
  const [kept, now] = [props.get(name), plain(props.get(name))];
  const row = Array.isArray(now);
  if (![now].flat().every((x) => typeof x === 'number' || (!row && typeof x === 'boolean'))) return undefined;
  const get = (): number[] => [plain(props.get(name))].flat().map(Number);
  const whole = typeof now === 'boolean' ? 'STEP' : kept === now && [now].flat().every(Number.isInteger) ? 'INT' : undefined;
  const as = (x: number): unknown => (whole === 'STEP' ? x >= 1 : whole ? Math.trunc(x) : x);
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
