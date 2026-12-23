// Animations as Blender's glTF exporter writes them: every frame of an action, or of the scene, read from the objects
import type { Json } from './gltfread';
import { animator, assignAction, curvesOf, frameRange, partsOf } from './animation';
import { atRest, poseOf, type Bone } from './bones';
import type { Quat, Vec3 } from './math';
import type { Placed } from './placed';
import { Armature, type Blend, type FCurve, type Obj } from './scene';



export interface AnimationOptions {
  /** One animation for each action, all actions in one, or the scene's frames */
  mode: 'ACTIONS' | 'ACTIVE_ACTIONS' | 'SCENE';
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
  /** What ACTIVE_ACTIONS calls its one animation */
  merged: string;
}
export const DEFAULT_ANIMATION: AnimationOptions = { mode: 'ACTIONS', split: true, sceneRange: false, step: 1, negative: 'SLIDE', fromZero: false, optimize: true, merged: 'Animation' };

/** An object's place in the file: x y z, the turn as x y z w, the size */
export interface Trs {
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
}
const PATHS = ['translation', 'rotation', 'scale'] as const;
type Path = (typeof PATHS)[number];

/** What of the file moves: an object's node, or that of a bone it poses */
interface Track {
  node: number | undefined;
  trs: () => Trs;
  /** What its curves move */
  of: Placed;
  curves: FCurve[];
  /** Written though nothing keys it: a bone, whose pose is the animation's */
  whole: boolean;
}
/** Where a node stands at a frame */
interface Sample {
  frame: number;
  trs: Trs;
}
interface Out {
  node: (o: Obj, bone?: Bone) => number | undefined;
  /** Where the node stands now, from its parent's in the file */
  trs: (o: Obj, bone?: Bone) => Trs;
  /** The bones of an object that are in the file */
  joints: (o: Obj) => Bone[];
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
  const tracksOf = (o: Obj): Track[] => {
    const parts = curvesOf(o).filter((c) => c.keys.length).map((curve) => ({ curve, ...partsOf(curve.path) }));
    const track = (curves: FCurve[], bone?: Bone): Track => ({ node: out.node(o, bone), trs: () => out.trs(o, bone), of: bone ? poseOf(o.pose, bone.id) : o, curves, whole: bone !== undefined });
    const own = parts.flatMap((p) => (p.bone === undefined ? [p.curve] : []));
    return [...((inScene || own.length) && out.moves(o) ? [track(own)] : []), ...out.joints(o).map((b) => track(parts.flatMap((p) => (p.bone === b.name ? [p.curve] : [])), b))];
  };
  const cut = (o: Obj, first: number, last: number, name: string): Run[] => {
    const start = Math.max(first, opt.sceneRange || inScene ? frameStart : -Infinity, inScene || opt.negative === 'CROP' ? 0 : -Infinity);
    const end = Math.min(last, opt.sceneRange || inScene ? frameEnd : Infinity);
    const tracks = start <= end ? tracksOf(o) : [];
    return tracks.length ? [{ start, end, name, tracks }] : [];
  };
  const runOf = (o: Obj): Run[] => {
    const { action } = o.animation ?? {};
    if (inScene) return cut(o, -Infinity, Infinity, opt.split ? o.name : blend.scene.name);
    if (!action || !curvesOf(o).length) return [];
    // An action runs from its first key to its last, whichever object's they are
    const [start, end] = frameRange(action.slots.flatMap((s) => s.curves ?? []));
    return cut(o, Math.trunc(start), Math.trunc(end), opt.mode === 'ACTIVE_ACTIONS' ? opt.merged : action.name);
  };

  // A scene with one armature has an animation for each action made for it, not only for the one it runs
  const [rig, second] = objects.filter((o) => o.data instanceof Armature);
  const others = opt.mode === 'ACTIONS' && rig && !second ? blend.actions.filter((a) => a !== rig.animation?.action && a.slots.some((s) => s.name === rig.name && s.curves?.some((c) => partsOf(c.path).bone !== undefined))) : [];
  const now = rig && { pose: rig.pose, animation: rig.animation };
  // Each then starts from the bones at rest, as in Blender, so that none has the pose another left
  if (rig && others.length) rig.pose = rig.pose.map(atRest);
  const passes: (() => Run[])[] = [() => objects.flatMap(runOf), ...others.map((action) => () => {
    if (!rig) return [];
    rig.pose = rig.pose.map(atRest);
    assignAction(Object.assign(rig, { animation: null }), action);
    return runOf(rig);
  })];
  const read = passes.flatMap((pass) => {
    const runs = pass();
    if (!runs.length) return [];
    const go = animator(blend.objects);
    // The steps count from the first frame of all
    const first = Math.min(...runs.map((r) => r.start));
    const last = Math.max(...runs.map((r) => r.end));
    const samples = new Map<Track, Sample[]>(runs.flatMap((r) => r.tracks.map((t) => [t, []])));
    for (let frame = first; frame <= last; frame += opt.step) {
      go(frame);
      for (const r of runs) if (frame >= r.start && frame <= r.end) for (const t of r.tracks) samples.get(t)?.push({ frame, trs: t.trs() });
    }
    return runs.flatMap((r) => r.tracks.map((t) => ({ start: r.start, name: r.name, ...t, samples: samples.get(t) ?? [] })));
  });
  if (rig && others.length) Object.assign(rig, now);

  const times = new Map<string, number>();
  const input = (seconds: number[]): number => {
    const key = seconds.join();
    const have = times.get(key) ?? out.store(seconds, 'SCALAR');
    times.set(key, have);
    return have;
  };
  const made = new Map<string, { channels: Json[]; samplers: Json[] }>();
  for (const { start, name, node, of, curves: all, whole, samples } of read) {
    const shift = opt.fromZero ? start : inScene ? 0 : Math.min(start, 0);
    for (const path of PATHS) {
      const curves = all.filter((c) => drives(of, partsOf(c.path).prop) === path);
      if (!samples.length || (!inScene && !whole && !curves.length)) continue;
      const values = samples.map((s) => s.trs[path]);
      const still = values.length > 1 && [0, 1, 2, 3].every((i) => spread(values.map((v) => v[i] ?? 0)) <= 1e-4);
      if (still && inScene && !whole) continue;
      const two = still && opt.optimize;
      const kept = two ? [samples[0], samples.at(-1)].flatMap((s) => (s ? [s] : [])) : samples;
      const flat = kept.map((s) => [...s.trs[path]]);
      const steps = two ? String(flat[0]) === String(flat[1]) : !inScene && opt.step === 1 && curves.length > 0 && curves.every((c) => c.keys.every((k) => k.interpolation === 'CONSTANT'));
      const a = made.get(name) ?? { channels: [], samplers: [] };
      made.set(name, a);
      a.channels.push({ sampler: a.samplers.length, target: { node, path } });
      a.samplers.push({ input: input(kept.map((s) => (s.frame - shift) / (fps * fpsBase))), interpolation: steps ? 'STEP' : 'LINEAR', output: out.store(flat.flat(), path === 'rotation' ? 'VEC4' : 'VEC3') });
    }
  }
  const names = [...made.keys()];
  if (opt.mode === 'ACTIONS') names.sort(byText);
  return names.map((name) => ({ ...made.get(name), name }));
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
