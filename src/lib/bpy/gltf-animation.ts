// Animations as Blender's glTF exporter writes them: every frame of an action, or of the scene, read from the objects
import type { Json } from './gltfread';
import { animator, curvesOf, everyCurve, keepValues, moves } from './animation';
import { partsOf } from './held';
import { driversOf } from './drivers';
import { atRest, poseOf, type Bone } from './bones';
import { frameRange } from './fcurve';
import type { Quat, Vec3 } from './math';
import { slotOfStrip, stripEnd, tracksOf as nlaTracks } from './nla';
import type { Placed } from './placed';
import { Armature, Mesh, Obj, type Action, type Animated, type Animation, type Blend, type FCurve } from './scene';
import { atOnce } from './stands';

export interface AnimationOptions {
  /** One animation for each action, all actions in one, one for each name of NLA tracks, or the scene's frames */
  mode: 'ACTIONS' | 'ACTIVE_ACTIONS' | 'NLA_TRACKS' | 'SCENE';
  /** In the scene's frames, one animation for each object, or one for all */
  split: boolean;
  /** Only the frames of the scene */
  sceneRange: boolean;
  step: number;
  /** Frames before 0: the action moved to start there, or left out */
  negative: 'SLIDE' | 'CROP';
  /** Each animation starts at 0 */
  fromZero: boolean;
  /** A value that stays the same has two keys */
  optimize: boolean;
  /** Whether what NLA tracks of one name do is one animation, of that name; else what one action does */
  byTrack: boolean;
  /** What ACTIVE_ACTIONS calls its one animation */
  merged: string;
  /** The shape keys' values too */
  morph: boolean;
}
export const DEFAULT_ANIMATION: AnimationOptions = { mode: 'ACTIONS', split: true, sceneRange: false, step: 1, negative: 'SLIDE', fromZero: false, optimize: true, byTrack: false, merged: 'Animation', morph: true };

/** An object's place in the file: x y z, the turn as x y z w, the size */
export interface Trs {
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
}
const PATHS = ['translation', 'rotation', 'scale', 'weights'] as const;
type Path = (typeof PATHS)[number];

/** What of a node an animation gives: its place, or how much of each morph target its mesh has */
type State = Partial<Record<Path, number[]>>;
/** What of the file moves: an object's node, or that of a bone it poses, or a node's morph targets */
interface Track {
  node: number | undefined;
  read: () => State;
  /** What of the node a curve of these moves */
  drives: (curve: FCurve) => Path | undefined;
  curves: FCurve[];
  /** Written though nothing keys it: a bone, whose pose is the animation's, and morph targets */
  whole: boolean;
  /** Moved by constraints too: written where that changes it, though nothing keys it */
  led: boolean;
}
/** How a node is at a frame */
interface Sample {
  frame: number;
  state: State;
}
interface Out {
  node: (o: Obj, bone?: Bone) => number | undefined;
  /** Where the node stands now, from its parent's in the file */
  trs: (o: Obj, bone?: Bone) => Trs;
  /** The bones of an object that are in the file */
  joints: (o: Obj) => Bone[];
  /** Reads how much of each morph target an object's node has, when it has any */
  weights: (o: Obj) => (() => number[]) | undefined;
  /** Whether a frame moves the object's node, which its own curves and those above it may do */
  moves: (o: Obj) => boolean;
  /** Stores numbers for an accessor, and gives its index */
  store: (values: number[], type: 'SCALAR' | 'VEC3' | 'VEC4') => number;
}
/** The frames of an object, and of its bones, in one animation */
interface Run {
  start: number;
  end: number;
  name: string;
  tracks: Track[];
}

/** The scene's animations. The objects are left at the last frame read */
export function animationsJson(blend: Blend, opt: AnimationOptions, objects: Obj[], out: Out): Json[] {
  const { frameStart, frameEnd, fps, fpsBase } = blend.scene;
  const inScene = opt.mode === 'SCENE';
  const clipCurves = opt.mode === 'ACTIONS' || opt.mode === 'ACTIVE_ACTIONS' ? curvesOf : everyCurve;
  const tracksOf = (o: Obj): Track[] => {
    const parts = clipCurves(o).filter(moves).map((curve) => ({ curve, ...partsOf(curve.path) }));
    const track = (curves: FCurve[], bone?: Bone): Track => {
      const of = bone ? poseOf(o.pose, bone.id) : o;
      return { node: out.node(o, bone), read: () => ({ ...out.trs(o, bone) }), drives: (c) => drives(of, partsOf(c.path).prop), curves, whole: bone !== undefined, led: bone === undefined && (o.constraints.some((c) => c.bone === undefined) || driversOf(o).length > 0) };
    };
    const own = parts.flatMap((p) => (p.bone === undefined ? [p.curve] : []));
    return [...((inScene || own.length) && out.moves(o) ? [track(own)] : []), ...out.joints(o).map((b) => track(parts.flatMap((p) => (p.bone === b.name ? [p.curve] : [])), b)), ...objects.flatMap((x) => (rigOf(x) === o ? weightsOf(x, []) : []))];
  };
  // Shape keys that drivers move are in the animations of the armature their object hangs on, as in Blender
  const rigOf = (o: Obj): Obj | null => (o.parent?.data instanceof Armature && o.data instanceof Mesh && driversOf(o.data).length && objects.includes(o.parent) ? o.parent : null);
  const weightsOf = (o: Obj, curves = o.data instanceof Mesh ? clipCurves(o.data) : []): Track[] => {
    const read = opt.morph ? out.weights(o) : undefined;
    return read ? [{ node: out.node(o), read: () => ({ weights: read() }), drives: () => 'weights', curves, whole: true, led: false }] : [];
  };
  const cut = (all: Track[], first: number, last: number, name: string): Run[] => {
    const start = Math.max(first, opt.sceneRange || inScene ? frameStart : -Infinity, inScene || opt.negative === 'CROP' ? 0 : -Infinity);
    const end = Math.min(last, opt.sceneRange || inScene ? frameEnd : Infinity);
    return start <= end && all.length ? [{ start, end, name, tracks: all }] : [];
  };
  /** Reads the frames of these, which run at once */
  const frames = <T extends Run>(runs: T[]) => {
    const go = animator(blend);
    // The steps count from the first frame of all
    const first = Math.min(...runs.map((r) => r.start));
    const last = Math.max(...runs.map((r) => r.end));
    const samples = new Map<Track, Sample[]>(runs.flatMap((r) => r.tracks.map((t) => [t, []])));
    for (let frame = first; frame <= last; frame += opt.step) {
      go(frame);
      atOnce(() => {
        for (const r of runs) if (frame >= r.start && frame <= r.end) for (const t of r.tracks) samples.get(t)?.push({ frame, state: t.read() });
      });
    }
    return runs.flatMap((r) => r.tracks.map((t) => ({ ...r, ...t, samples: samples.get(t) ?? [] })));
  };
  const runOf = (o: Obj): Run[] => {
    if (inScene) return cut([...tracksOf(o), ...(rigOf(o) && o.parentType !== 'BONE' ? [] : weightsOf(o))], -Infinity, Infinity, opt.split ? o.name : blend.scene.name);
    return [...clipOf(o, () => tracksOf(o)), ...(o.data instanceof Mesh ? clipOf(o.data, () => weightsOf(o)) : [])];
  };
  const clipOf = (o: Animated, tracks: () => Track[]): Run[] => {
    if (opt.mode === 'NLA_TRACKS') {
      const strips = nlaTracks(o).flatMap((t) => t.strips);
      return strips.length ? cut(tracks(), Math.trunc(Math.min(...strips.map((s) => s.start))), Math.trunc(Math.max(...strips.map(stripEnd))), nlaTracks(o)[0]?.name ?? '') : [];
    }
    const { action } = o.animation ?? {};
    if (!action || !curvesOf(o).length) return [];
    // An action runs from its first key to its last, whichever object's they are
    const [start, end] = frameRange(action.slots.flatMap((s) => s.curves ?? []));
    return cut(tracks(), Math.trunc(start), Math.trunc(end), opt.mode === 'ACTIVE_ACTIONS' ? opt.merged : action.name);
  };

  // What the actions they run now do is one pass; each other action, or each name of NLA tracks, is one of its own
  const more = new Map<Action | string, { o: Animated; animation: Animation; name?: string }[]>();
  const later = (by: Action | string, o: Animated, animation: Animation, name?: string) => {
    const all = more.get(by) ?? [];
    more.set(by, all);
    if (!all.some((x) => x.o === o)) all.push({ o, animation, ...(name !== undefined && { name }) });
  };
  for (const o of objects.flatMap((x): Animated[] => (x.data instanceof Mesh ? [x, x.data] : [x]))) {
    for (const t of nlaTracks(o)) {
      const [strip, second] = t.strips;
      if (opt.mode === 'NLA_TRACKS') later(t.name, o, { action: null, slot: 0, tracks: [{ ...t, mute: false, solo: false }] });
      // A track of several strips is no one action
      else if (opt.mode === 'ACTIONS' && strip?.action && !second && strip.action !== o.animation?.action && slotOfStrip(strip)?.curves?.length) later(strip.action, o, { action: strip.action, slot: strip.slot }, opt.byTrack ? t.name : undefined);
    }
  }
  // A scene with one armature has an animation for each action made for it, whether a track has it or not
  const [rig, second] = objects.filter((o) => o.data instanceof Armature);
  if (opt.mode === 'ACTIONS' && rig?.animation && !second) {
    for (const action of blend.actions) {
      const slot = action === rig.animation.action ? undefined : action.slots.find((s) => s.name === rig.name && s.curves?.some((c) => partsOf(c.path).bone !== undefined));
      if (slot) later(action, rig, { action, slot: slot.handle });
    }
  }
  const passes = [...(opt.mode === 'NLA_TRACKS' ? [] : [[]]), ...more.values()];
  const again = [...new Set([...more.values()].flat().map((x) => x.o))];
  const restore = keepValues(again);
  // Each pass of an armature starts from the bones at rest, as in Blender, so that none has the pose another left
  const rigs = again.filter((o) => o instanceof Obj);
  const read = passes.flatMap((pass) => {
    for (const o of rigs) o.pose = o.pose.map(atRest);
    const now = pass.map(({ o }) => ({ o, animation: o.animation }));
    for (const { o, animation } of pass) o.animation = animation;
    const runs = objects.flatMap((o) => (pass.length && !pass.some((x) => x.o === o || x.o === o.data) ? [] : runOf(o).map((run) => ({ ...run, name: pass.find((x) => x.o === o || x.o === o.data)?.name ?? run.name, o }))));
    const out = runs.length ? frames(runs) : [];
    for (const { o, animation } of now) o.animation = animation;
    return out;
  });
  restore();

  const times = new Map<string, number>();
  const input = (seconds: number[]): number => {
    const key = seconds.join();
    const have = times.get(key) ?? out.store(seconds, 'SCALAR');
    times.set(key, have);
    return have;
  };
  const made = new Map<string, { channels: Json[]; samplers: Json[] }>();
  for (const { start, name, node, drives, curves: all, whole, led, samples } of read) {
    const shift = opt.fromZero ? start : inScene ? 0 : Math.min(start, 0);
    for (const path of PATHS) {
      const curves = all.filter((c) => drives(c) === path);
      const values = samples.flatMap((s) => (s.state[path] ? [s.state[path]] : []));
      if (!values.length || (!inScene && !whole && !led && !curves.length)) continue;
      const still = values.length > 1 && (values[0] ?? []).every((_, i) => spread(values.map((v) => v[i] ?? 0)) <= 1e-4);
      if (still && !whole && (inScene || !curves.length)) continue;
      const two = still && opt.optimize;
      const ends = <T>(v: T[]): T[] => (two ? [...v.slice(0, 1), ...v.slice(-1)] : v);
      const flat = ends(values);
      const steps = path === 'weights' ? false : two ? (flat[0] ?? []).every((x, i) => Math.abs(x - (flat[1]?.[i] ?? 0)) < 1e-6) : !inScene && opt.step === 1 && curves.length > 0 && curves.every((c) => c.keys.every((k) => k.interpolation === 'CONSTANT'));
      const a = made.get(name) ?? { channels: [], samplers: [] };
      made.set(name, a);
      a.channels.push({ sampler: a.samplers.length, target: { node, path } });
      a.samplers.push({ input: input(ends(samples).map((s) => (s.frame - shift) / (fps * fpsBase))), interpolation: steps ? 'STEP' : 'LINEAR', output: out.store(flat.flat(), path === 'rotation' ? 'VEC4' : path === 'weights' ? 'SCALAR' : 'VEC3') });
    }
  }
  // The actions of each object in the order of their names
  const names = opt.mode === 'ACTIONS' ? new Set(objects.flatMap((o) => [...new Set(read.flatMap((r) => (r.o === o ? [r.name] : [])))].sort(byText))) : made.keys();
  return [...names].filter((name) => made.has(name)).map((name) => ({ ...made.get(name), name }));
}

/** What of a node a curve moves, which for a rotation is the kind in use */
function drives(o: Placed, path: string): Path | undefined {
  if (path === 'location' || path === 'delta_location') return 'translation';
  if (path === 'scale') return 'scale';
  const turn = o.rotationMode === 'QUATERNION' ? 'rotation_quaternion' : o.rotationMode === 'AXIS_ANGLE' ? 'rotation_axis_angle' : 'rotation_euler';
  return path === turn ? 'rotation' : undefined;
}
const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
