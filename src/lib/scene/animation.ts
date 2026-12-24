// Animation over a SceneState: the scene at a time (pose), an edit made to that pose put back as keys (edited), and
// what the timeline does to keys. Plain values in, new values out, as everywhere in the scene. Loaded with the first
// scene that has animation, or when the animation mode opens; the layout alone does not need it.
import { activeClip, isObjectTarget, targetKey } from './clips';
import {
  CAMERA_PATHS,
  LIGHT_PATHS,
  MATERIAL_PATHS,
  morphAt,
  morphPath,
  NODE_PATHS,
  SUN_PATHS,
  TEXTURE_VALUES,
  type AnimationState,
  type Clip,
  type Ease,
  type Key,
  type LightPath,
  type MaterialPath,
  type MaterialValues,
  type SceneObject,
  type SceneState,
  type TextureValue,
  type Track,
  type TrackTarget
} from './model';

/** Two keys closer than this, in seconds, are at one time */
const SAME_TIME = 1e-4;
/** A key this little ahead, in seconds, is reached: a file's times are 32-bit, so a key on a frame may come back just after it */
const REACHED = 1e-5;

// ---- values ----

type Value = number | readonly number[];
const numbersOf = (v: Value): number[] => (typeof v === 'number' ? [v] : [...v]);

/** A path as the light's value it names, or as a texture's; null for one of the object's or the material's own */
const lightPath = (path: string): LightPath | null => LIGHT_PATHS.find((p) => path === `light.${p}`) ?? null;
function texturePath(path: MaterialPath): { slot: string; value: TextureValue } | null {
  const dot = path.lastIndexOf('.');
  const value = TEXTURE_VALUES.find((v) => v === path.slice(dot + 1));
  return dot > 0 && value ? { slot: path.slice(0, dot), value } : null;
}

function objectValue(o: SceneObject, path: string): Value | undefined {
  const light = lightPath(path);
  if (light) return o.light?.[light];
  const morph = morphAt(path);
  if (morph !== undefined) return o.weights[morph];
  const own = NODE_PATHS.find((p) => p === path);
  return own && o[own];
}

function materialValue(m: MaterialValues, path: MaterialPath): Value | undefined {
  const at = texturePath(path);
  if (at) return m.textures.find((x) => x.slot === at.slot)?.[at.value];
  const own = MATERIAL_PATHS.find((p) => p === path);
  return own && m[own];
}

/** The value a target has in a state; undefined for what the state does not have (an object that is gone, a light that is none) */
export function valueOf(state: SceneState, t: TrackTarget): number[] | undefined {
  const value = (): Value | undefined => {
    if ('camera' in t) return state.camera[t.camera];
    if ('sun' in t) return state.sun[t.sun];
    if (isObjectTarget(t)) {
      const o = state.objects[t.object];
      return o && objectValue(o, t.path);
    }
    const m = state.materials[t.material];
    return m && materialValue(m, t.path);
  };
  const v = value();
  return v === undefined ? undefined : numbersOf(v);
}

/** The state with a target's value set (what the state does not have is left out) */
export function withValue(state: SceneState, t: TrackTarget, value: readonly number[]): SceneState {
  const now = valueOf(state, t);
  if (!now) return state;
  const v = now.length === 1 ? (value[0] ?? 0) : [...value];
  if ('camera' in t) return { ...state, camera: { ...state.camera, [t.camera]: v } };
  if ('sun' in t) return { ...state, sun: { ...state.sun, [t.sun]: v } };
  if (isObjectTarget(t)) {
    const o = state.objects[t.object];
    if (!o) return state;
    const morph = morphAt(t.path);
    if (morph !== undefined) return { ...state, objects: { ...state.objects, [t.object]: { ...o, weights: o.weights.map((w, i) => (i === morph ? (value[0] ?? 0) : w)) } } };
    const light = lightPath(t.path);
    return { ...state, objects: { ...state.objects, [t.object]: light && o.light ? { ...o, light: { ...o.light, [light]: v } } : { ...o, [t.path]: v } } };
  }
  const m = state.materials[t.material];
  if (!m) return state;
  const at = texturePath(t.path);
  const next = at ? { ...m, textures: m.textures.map((x) => (x.slot === at.slot ? { ...x, [at.value]: v } : x)) } : { ...m, [t.path]: v };
  return { ...state, materials: { ...state.materials, [t.material]: next } };
}

const differs = (a: readonly number[] | undefined, b: readonly number[] | undefined): boolean => !a || !b || a.length !== b.length || a.some((v, i) => v !== b[i]);

// ---- evaluating ----

const isRotation = (t: TrackTarget): boolean => isObjectTarget(t) && t.path === 'rotation';

function normalize(q: number[]): number[] {
  const n = Math.hypot(...q) || 1;
  return q.map((v) => v / n);
}

/** The shortest turn from a to b, a share u of the way */
function slerp(a: readonly number[], b: readonly number[], u: number): number[] {
  let dot = a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
  const to = dot < 0 ? b.map((v) => -v) : [...b];
  dot = Math.abs(dot);
  if (dot > 0.9995) return normalize(a.map((v, i) => v + ((to[i] ?? 0) - v) * u));
  const angle = Math.acos(Math.min(1, dot));
  const s = Math.sin(angle);
  const ka = Math.sin((1 - u) * angle) / s;
  const kb = Math.sin(u * angle) / s;
  return a.map((v, i) => v * ka + (to[i] ?? 0) * kb);
}

/**
 * How glTF writes a track, whose sampler goes one way through all its keys: as lines or steps where every key goes so,
 * else as a cubic spline, whose tangents can say a line and each ease. The last key's own ease counts for nothing yet.
 */
export function samplerOf(keys: readonly Key[]): 'LINEAR' | 'STEP' | 'CUBICSPLINE' {
  const going = keys.length > 1 ? keys.slice(0, -1) : keys;
  if (going.every((k) => k.ease === 'linear')) return 'LINEAR';
  return going.every((k) => k.ease === 'step') ? 'STEP' : 'CUBICSPLINE';
}

/** The way from one key to the next as a cubic: the tangents per second at its ends, and where it ends */
export interface Cubic {
  out: number[];
  in: number[];
  /** The next key's value; the negative of a rotation's, the same rotation, where that is the shorter turn */
  to: number[];
}

/**
 * The cubic from a key to the next. An ease's tangents are flat where it is slow and twice the line's where it is
 * fast, which makes an ease in t², an ease out its mirror and both the smooth step between. A rotation's line is the
 * arc of its shortest turn, which the cubic follows to a fraction of a degree. A step, which holds, has none: flat.
 */
export function cubicOf(a: Key, b: Key, rotation: boolean): Cubic {
  const flat = a.value.map(() => 0);
  if (a.ease === 'spline') return { out: [...(a.tangents?.out ?? flat)], in: [...(b.tangents?.in ?? flat)], to: [...b.value] };
  const dot = rotation ? a.value.reduce((sum, v, i) => sum + v * (b.value[i] ?? 0), 0) : 1;
  const to = dot < 0 ? b.value.map((v) => -v) : [...b.value];
  if (a.ease === 'step' || a.ease === 'inOut') return { out: flat, in: flat, to };
  const cos = Math.min(1, Math.abs(dot));
  const angle = Math.acos(cos);
  const rate = (angle > 1e-3 ? angle / Math.sin(angle) : 1) / (b.time - a.time);
  const leaving = a.value.map((v, i) => ((to[i] ?? 0) - v * cos) * rate);
  const arriving = a.value.map((v, i) => ((to[i] ?? 0) * cos - v) * rate);
  if (a.ease === 'in') return { out: flat, in: arriving.map((v) => 2 * v), to };
  if (a.ease === 'out') return { out: leaving.map((v) => 2 * v), in: flat, to };
  return { out: leaving, in: arriving, to };
}

/** A track's value at a time: held before its first key and after its last. As a glTF player has it once saved (samplerOf) */
export function valueAt(track: Track, time: number): number[] {
  const { keys } = track;
  const first = keys[0];
  if (!first) return [];
  if (time <= first.time) return [...first.value];
  // The last key at or before the time
  let lo = 0;
  let hi = keys.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((keys[mid]?.time ?? 0) <= time + REACHED) lo = mid;
    else hi = mid - 1;
  }
  const a = keys[lo];
  const b = keys[lo + 1];
  if (!a) return [];
  if (!b || a.ease === 'step') return [...a.value];
  const dt = b.time - a.time;
  const u = dt > 0 ? Math.max(0, time - a.time) / dt : 0;
  const rotation = isRotation(track.target);
  if (a.ease === 'linear' && !rotation) return a.value.map((v, i) => v + ((b.value[i] ?? 0) - v) * u);
  if (samplerOf(keys) !== 'LINEAR') {
    // glTF's Hermite spline, tangents in units per second
    const u2 = u * u;
    const u3 = u2 * u;
    const { out, in: into, to } = cubicOf(a, b, rotation);
    const v = a.value.map((p0, i) => (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * dt * (out[i] ?? 0) + (-2 * u3 + 3 * u2) * (to[i] ?? 0) + (u3 - u2) * dt * (into[i] ?? 0));
    return rotation ? normalize(v) : v;
  }
  return slerp(a.value, b.value, u);
}

/** The scene at a time of its active clip (the state itself where nothing is animated) */
export function pose(state: SceneState, time: number): SceneState {
  const clip = activeClip(state.animation);
  if (!clip || clip.tracks.length === 0) return state;
  return clip.tracks.reduce((s, track) => (track.keys.length > 0 ? withValue(s, track.target, valueAt(track, time)) : s), state);
}

// ---- keys ----

/**
 * How a new key goes on: as the key before it (else the one after it). In a spline of the file's own it takes the
 * slope there, so that the curve on both sides stays; past the spline's ends there is no curve to keep.
 */
function joining(keys: readonly Key[], time: number): Pick<Key, 'ease' | 'tangents'> {
  const before = keys.findLast((k) => k.time < time);
  const after = keys.find((k) => k.time > time);
  const ease = before?.ease ?? after?.ease ?? 'linear';
  if (ease !== 'spline') return { ease };
  if (!before || !after) return { ease: 'inOut' };
  const dt = after.time - before.time;
  const u = (time - before.time) / dt;
  const { out, in: into, to } = cubicOf(before, after, false);
  const slope = before.value.map((v, i) => ((6 * u * u - 6 * u) * (v - (to[i] ?? 0))) / dt + (3 * u * u - 4 * u + 1) * (out[i] ?? 0) + (3 * u * u - 2 * u) * (into[i] ?? 0));
  return { ease, tangents: { in: slope, out: slope } };
}

/** The track with a key at a time: a new one, or the value of the one there replaced (how it goes on kept) */
export function withKey(track: Track, time: number, value: readonly number[]): Track {
  const at = track.keys.findIndex((k) => Math.abs(k.time - time) < SAME_TIME);
  // Of the two quaternions of a rotation, the one on the side of the one there: a spline's own tangents go with it
  const other = isRotation(track.target) && valueAt(track, time).reduce((sum, v, i) => sum + v * (value[i] ?? 0), 0) < 0;
  const set = value.map((v) => (other ? -v : v));
  if (at >= 0) return { ...track, keys: track.keys.map((k, i) => (i === at ? { ...k, value: set } : k)) };
  return { ...track, keys: [...track.keys, { time, value: set, ...joining(track.keys, time) }].sort((a, b) => a.time - b.time) };
}

/** The animation with the active clip changed; a new clip is made for it where there is none */
export function withClip(a: AnimationState, change: (clip: Clip) => Clip, length = 5): AnimationState {
  const clip = activeClip(a) ?? { name: 'Animation', length, tracks: [], others: [] };
  const next = change(clip);
  if (next === clip && a.clips.length > 0) return a;
  if (a.clips.length === 0) return { ...a, clips: [next], active: 0 };
  return { ...a, clips: a.active === 'all' ? eachOf(a.clips, clip, next) : a.clips.map((c, i) => (i === a.active ? next : c)) };
}

const thingOf = (t: TrackTarget): string => (isObjectTarget(t) ? t.object : 'material' in t ? t.material : 'camera' in t ? 'camera' : 'sun');

/**
 * The clips after a change to them as one: each keeps its tracks. A new track goes to the clip that moves something else
 * of the same thing, else to the first
 */
function eachOf(clips: readonly Clip[], was: Clip, now: Clip): Clip[] {
  const placeOf = (target: TrackTarget) => {
    const own = clips.findIndex((c) => c.tracks.some((t) => targetKey(t.target) === targetKey(target)));
    return own >= 0 ? own : Math.max(0, clips.findIndex((c) => c.tracks.some((t) => thingOf(t.target) === thingOf(target))));
  };
  const tracksOf = clips.map((): Track[] => []);
  for (const track of now.tracks) tracksOf[placeOf(track.target)]?.push(track);
  return clips.map((c, i) => {
    const tracks = tracksOf[i] ?? [];
    const changed = tracks.length !== c.tracks.length || tracks.some((t, k) => t !== c.tracks[k]);
    // The longest are as long as all together, and one that ends before takes in a key put after its end
    if (changed) return { ...c, tracks, length: Math.max(c.length, ...tracks.flatMap((t) => t.keys.map((k) => k.time))) };
    return now.length === was.length ? c : { ...c, length: c.length === was.length ? now.length : Math.min(c.length, now.length) };
  });
}

/**
 * The state with keys at a time for the targets, at the values they have then; a target with no track gets one
 * (linear). One the state does not have (an object deleted) is left out.
 */
export function keyed(state: SceneState, targets: readonly TrackTarget[], time: number): SceneState {
  const posed = pose(state, time);
  const animation = withClip(state.animation, (clip) => {
    let tracks = [...clip.tracks];
    for (const target of targets) {
      const value = valueOf(posed, target);
      if (!value) continue;
      const k = targetKey(target);
      const at = tracks.findIndex((t) => targetKey(t.target) === k);
      const track = tracks[at] ?? { target, keys: [] };
      if (at >= 0) tracks[at] = withKey(track, time, value);
      else tracks = [...tracks, withKey(track, time, value)];
    }
    return { ...clip, tracks };
  });
  return animation === state.animation ? state : { ...state, animation };
}

/** A key on the timeline: the track's target, by targetKey, and its time */
export interface KeyRef {
  track: string;
  time: number;
}

const refers = (refs: readonly KeyRef[], track: Track, key: Key): boolean => {
  const k = targetKey(track.target);
  return refs.some((r) => r.track === k && Math.abs(r.time - key.time) < SAME_TIME);
};

/** The keys that are there of those named */
export const keysAt = (a: AnimationState, refs: readonly KeyRef[]): Key[] => activeClip(a)?.tracks.flatMap((t) => t.keys.filter((k) => refers(refs, t, k))) ?? [];

/** The keys going on to the next one by an ease */
export function easedKeys(a: AnimationState, refs: readonly KeyRef[], ease: Ease): AnimationState {
  if (keysAt(a, refs).every((k) => k.ease === ease)) return a;
  return withClip(a, (clip) => ({ ...clip, tracks: clip.tracks.map((t) => ({ ...t, keys: t.keys.map((k) => (refers(refs, t, k) ? { ...k, ease } : k)) })) }));
}

/** The keys taken away; a track left with none goes too */
export function withoutKeys(a: AnimationState, refs: readonly KeyRef[]): AnimationState {
  return withClip(a, (clip) => ({
    ...clip,
    tracks: clip.tracks.flatMap((t) => {
      const keys = t.keys.filter((k) => !refers(refs, t, k));
      return keys.length === t.keys.length ? [t] : keys.length > 0 ? [{ ...t, keys }] : [];
    })
  }));
}

/**
 * The keys moved by `by` seconds (kept at 0 or later); one that lands where another key of its track is takes its
 * place. Gives the keys where they are now, for the selection to follow.
 */
export function movedKeys(a: AnimationState, refs: readonly KeyRef[], by: number): { animation: AnimationState; refs: KeyRef[] } {
  const moved: KeyRef[] = [];
  const animation = withClip(a, (clip) => ({
    ...clip,
    tracks: clip.tracks.map((t) => {
      const going = t.keys.filter((k) => refers(refs, t, k));
      if (going.length === 0) return t;
      const least = Math.min(...going.map((k) => k.time));
      const shift = Math.max(by, -least);
      const arriving = going.map((k) => ({ ...k, time: k.time + shift }));
      arriving.forEach((k) => moved.push({ track: targetKey(t.target), time: k.time }));
      const staying = t.keys.filter((k) => !refers(refs, t, k) && !arriving.some((m) => Math.abs(m.time - k.time) < SAME_TIME));
      return { ...t, keys: [...staying, ...arriving].sort((x, y) => x.time - y.time) };
    })
  }));
  return { animation, refs: moved };
}

// ---- editing a pose ----

/**
 * An edit made to the scene as it is at a time, put back into the stored scene: a value a track animates keeps its
 * stored value, and a change to it is a key at that time; any other change is the stored scene's. With `autoKey`, a
 * value that changed and has no track gets one, keyed at that time.
 */
export function edited(base: SceneState, time: number, change: (s: SceneState) => SceneState, autoKey = false): SceneState {
  const before = pose(base, time);
  const after = change(before);
  if (after === before) return base;
  const clip = activeClip(after.animation);
  if (!clip && !autoKey) return after;
  let next = after;
  let tracks = clip ? [...clip.tracks] : [];
  let keysChanged = false;
  tracks = tracks.map((track) => {
    const was = valueOf(before, track.target);
    const now = valueOf(after, track.target);
    const stored = valueOf(base, track.target);
    if (stored) next = withValue(next, track.target, stored);
    if (!now || !differs(was, now)) return track;
    keysChanged = true;
    return withKey(track, time, now);
  });
  if (autoKey) {
    const tracked = new Set(tracks.map((t) => targetKey(t.target)));
    for (const target of changedTargets(before, after)) {
      if (tracked.has(targetKey(target))) continue;
      const now = valueOf(after, target);
      if (!now) continue;
      tracks = [...tracks, withKey({ target, keys: [] }, time, now)];
      keysChanged = true;
    }
  }
  if (!keysChanged) return next;
  return { ...next, animation: withClip(after.animation, (c) => ({ ...c, tracks })) };
}

/** The animatable values that differ between two states (of objects and materials both have) */
function changedTargets(a: SceneState, b: SceneState): TrackTarget[] {
  /** The things of one kind that differ, with a target for each of their values */
  const among = (was: Readonly<Record<string, unknown>>, now: Readonly<Record<string, unknown>>, targets: (id: string) => TrackTarget[]) =>
    was === now ? [] : Object.keys(now).flatMap((id) => (was[id] !== undefined && was[id] !== now[id] ? targets(id) : []));
  const targets: TrackTarget[] = [
    ...among(a.objects, b.objects, (object) => [...NODE_PATHS, ...LIGHT_PATHS.map((p) => `light.${p}` as const), ...(b.objects[object]?.weights ?? []).map((_, i) => morphPath(i))].map((path) => ({ object, path }))),
    ...among(a.materials, b.materials, (material) => MATERIAL_PATHS.map((path) => ({ material, path }))),
    ...(a.camera === b.camera ? [] : CAMERA_PATHS.map((camera) => ({ camera }))),
    ...(a.sun === b.sun ? [] : SUN_PATHS.map((sun) => ({ sun })))
  ];
  return targets.filter((t) => {
    const [was, now] = [valueOf(a, t), valueOf(b, t)];
    return was && now && differs(was, now);
  });
}

/** The times of the tracks' keys, each once, in order */
export function keyTimes(tracks: readonly Track[]): number[] {
  const times = tracks.flatMap((t) => t.keys.map((k) => k.time));
  return [...new Set(times.map((x) => Math.round(x / SAME_TIME) * SAME_TIME))].sort((a, b) => a - b);
}
