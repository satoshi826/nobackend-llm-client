// Animations as Blender's glTF exporter writes them: every frame of an action, or of the scene, read from the objects
import { animator, curvesOf, frameRange } from './animation';
import type { Quat, Vec3 } from './math';
import type { Blend, Obj } from './scene';

type Json = Record<string, unknown>;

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

interface Out {
  node: (o: Obj) => number | undefined;
  trs: (o: Obj) => Trs;
  /** The exported object whose place o's is told from */
  parent: (o: Obj) => Obj | null;
  /** Stores numbers for an accessor, and gives its index */
  store: (values: number[], type: 'SCALAR' | 'VEC3' | 'VEC4') => number;
}
/** An object's frames in one animation */
interface Run {
  o: Obj;
  start: number;
  end: number;
}

/** The scene's animations. The objects are left at the last frame read */
export function animationsJson(blend: Blend, opt: AnimationOptions, objects: Obj[], out: Out): Json[] {
  const go = animator(blend.objects);
  const { frameStart, frameEnd, fps, fpsBase } = blend.scene;
  const inScene = opt.mode === 'SCENE';
  /** An object and those above it that the file leaves out: what moves its node */
  const moves = (o: Obj): boolean => {
    for (let x: Obj | null = o; x && x !== out.parent(o); x = x.parent) if (curvesOf(x).length) return true;
    return false;
  };
  const cut = (o: Obj, first: number, last: number): Run[] => {
    const start = Math.max(first, opt.sceneRange || inScene ? frameStart : -Infinity, inScene || opt.negative === 'CROP' ? 0 : -Infinity);
    const end = Math.min(last, opt.sceneRange || inScene ? frameEnd : Infinity);
    return start <= end ? [{ o, start, end }] : [];
  };
  const runs = objects.flatMap((o): Run[] => {
    if (inScene) return moves(o) ? cut(o, -Infinity, Infinity) : [];
    // An action runs from its first key to its last, whichever object's they are
    const [start, end] = frameRange(o.animation?.action?.slots.flatMap((s) => s.curves ?? []) ?? []);
    return curvesOf(o).length ? cut(o, Math.trunc(start), Math.trunc(end)) : [];
  });
  if (!runs.length) return [];

  // The steps count from the first frame of all
  const first = Math.min(...runs.map((r) => r.start));
  const last = Math.max(...runs.map((r) => r.end));
  const samples = new Map<Obj, { frame: number; trs: Trs }[]>(runs.map((r) => [r.o, []]));
  for (let frame = first; frame <= last; frame += opt.step) {
    go(frame);
    for (const r of runs) if (frame >= r.start && frame <= r.end) samples.get(r.o)?.push({ frame, trs: out.trs(r.o) });
  }

  const times = new Map<string, number>();
  const input = (seconds: number[]): number => {
    const key = seconds.join();
    const have = times.get(key) ?? out.store(seconds, 'SCALAR');
    times.set(key, have);
    return have;
  };
  const made = new Map<string, { channels: Json[]; samplers: Json[] }>();
  const nameOf = (o: Obj): string => (inScene ? (opt.split ? o.name : blend.scene.name) : opt.mode === 'ACTIVE_ACTIONS' ? opt.merged : (o.animation?.action?.name ?? ''));
  for (const { o, start } of runs) {
    const list = samples.get(o) ?? [];
    const shift = opt.fromZero ? start : inScene ? 0 : Math.min(start, 0);
    for (const path of PATHS) {
      const curves = curvesOf(o).filter((c) => c.keys.length && drives(o, c.path) === path);
      if (!list.length || (!inScene && !curves.length)) continue;
      const values = list.map((s) => s.trs[path]);
      const still = values.length > 1 && [0, 1, 2, 3].every((i) => spread(values.map((v) => v[i] ?? 0)) <= 1e-4);
      if (still && inScene) continue;
      const two = still && opt.optimize;
      const kept = two ? [list[0], list.at(-1)].flatMap((s) => (s ? [s] : [])) : list;
      const flat = kept.map((s) => [...s.trs[path]]);
      const steps = two ? String(flat[0]) === String(flat[1]) : !inScene && opt.step === 1 && curves.every((c) => c.keys.every((k) => k.interpolation === 'CONSTANT'));
      const name = nameOf(o);
      const a = made.get(name) ?? { channels: [], samplers: [] };
      made.set(name, a);
      a.channels.push({ sampler: a.samplers.length, target: { node: out.node(o), path } });
      a.samplers.push({ input: input(kept.map((s) => (s.frame - shift) / (fps * fpsBase))), interpolation: steps ? 'STEP' : 'LINEAR', output: out.store(flat.flat(), path === 'rotation' ? 'VEC4' : 'VEC3') });
    }
  }
  const names = [...made.keys()];
  if (opt.mode === 'ACTIONS') names.sort(byText);
  return names.map((name) => ({ ...made.get(name), name }));
}

/** What of a node a curve moves, which for a rotation is the kind the object uses */
function drives(o: Obj, path: string): Path | undefined {
  if (path === 'location' || path === 'delta_location') return 'translation';
  if (path === 'scale') return 'scale';
  const turn = o.rotationMode === 'QUATERNION' ? 'rotation_quaternion' : o.rotationMode === 'AXIS_ANGLE' ? 'rotation_axis_angle' : 'rotation_euler';
  return path === turn ? 'rotation' : undefined;
}
const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
