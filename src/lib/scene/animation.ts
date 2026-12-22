// Animation over a SceneState: the scene at a time (pose), an edit made to that pose put back as keys (edited), and
// what the timeline does to keys. Plain values in, new values out, as everywhere in the scene. Loaded with the first
// scene that has animation, or when the animation mode opens; the layout alone does not need it.
import { OBJECT_PATHS, type AnimationState, type CameraPath, type CameraState, type Clip, type Ease, type Key, type SceneState, type Track, type TrackTarget } from './model';

/** Two keys closer than this, in seconds, are at one time */
const SAME_TIME = 1e-4;
/** A key this little ahead, in seconds, is reached: a file's times are 32-bit, so a key on a frame may come back just after it */
const REACHED = 1e-5;

export const isObjectTarget = (t: TrackTarget): t is Extract<TrackTarget, { object: string }> => 'object' in t;

/** A name for a target, the same for the same target: tracks and keys are found by it */
export const targetKey = (t: TrackTarget): string => (isObjectTarget(t) ? `${t.object}:${t.path}` : `camera:${t.camera}`);

export const activeClip = (a: AnimationState): Clip | undefined => a.clips[a.active];

// ---- values ----

const cameraValue = (c: CameraState, path: CameraPath): number[] => {
  const v = c[path];
  return typeof v === 'number' ? [v] : [...v];
};

/** The value a target has in a state; undefined for an object the state does not have */
export function valueOf(state: SceneState, t: TrackTarget): number[] | undefined {
  if (!isObjectTarget(t)) return cameraValue(state.camera, t.camera);
  const o = state.objects[t.object];
  return o ? [...o[t.path]] : undefined;
}

const vec3 = (v: readonly number[]): readonly [number, number, number] => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
const quat = (v: readonly number[]): readonly [number, number, number, number] => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1];

/** The state with a target's value set (an object the state does not have is left out) */
export function withValue(state: SceneState, t: TrackTarget, value: readonly number[]): SceneState {
  if (isObjectTarget(t)) {
    const o = state.objects[t.object];
    if (!o) return state;
    const next = t.path === 'rotation' ? { ...o, rotation: quat(value) } : { ...o, [t.path]: t.path === 'weights' ? [...value] : vec3(value) };
    return { ...state, objects: { ...state.objects, [t.object]: next } };
  }
  const v = t.camera === 'position' || t.camera === 'target' ? vec3(value) : (value[0] ?? 0);
  return { ...state, camera: { ...state.camera, [t.camera]: v } };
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
  return a.clips.length === 0 ? { ...a, clips: [next], active: 0 } : { ...a, clips: a.clips.map((c, i) => (i === a.active ? next : c)) };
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

/** The animatable values that differ between two states (of objects both have) */
function changedTargets(a: SceneState, b: SceneState): TrackTarget[] {
  const out: TrackTarget[] = [];
  if (a.objects !== b.objects) {
    for (const [id, o] of Object.entries(b.objects)) {
      const was = a.objects[id];
      if (!was || was === o) continue;
      for (const path of OBJECT_PATHS) if (differs(was[path], o[path])) out.push({ object: id, path });
    }
  }
  if (a.camera !== b.camera) {
    for (const path of ['position', 'target', 'fovY', 'fStop', 'focusDistance'] as const) if (differs(cameraValue(a.camera, path), cameraValue(b.camera, path))) out.push({ camera: path });
  }
  return out;
}

/** The times of the tracks' keys, each once, in order */
export function keyTimes(tracks: readonly Track[]): number[] {
  const times = tracks.flatMap((t) => t.keys.map((k) => k.time));
  return [...new Set(times.map((x) => Math.round(x / SAME_TIME) * SAME_TIME))].sort((a, b) => a - b);
}
