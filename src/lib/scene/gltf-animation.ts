// The animation part of the saved format (gltf.ts says the rest), loaded only for a file or a scene that has one.
//
// Each clip is a glTF animation of that name. An object's translation, rotation, scale and morph weights are its node's
// channels, as any glTF reader plays them: times in seconds, LINEAR (a rotation by the shortest turn), STEP or CUBICSPLINE.
// A sampler goes one way through all its keys, so keys that go on in different ways, or ease, are a CUBICSPLINE whose
// tangents are each key's line or ease (animation.ts cubicOf). A step among them holds by one more key with its value
// at the last 32-bit time before the next key. They are known again by those tangents; the sampler's extras
// `easing: [...]`, each key's as chosen, say it where the tangents cannot (between two equal values every way is the
// same) and are not believed where the tangents differ (another tool changed them). Tangents that are none of the
// choices are the file's own spline, and go back as they came.
// The shot camera's values are the animation's extras, which only this editor reads:
//   length: seconds, the clip's end (else its last key's time)
//   camera: { position | target | fovY | fStop | focusDistance: { keys: [{ time, value, easing?, tangents? }] } }
//     value: [x, y, z] for position and target, a number for the others; fovY in degrees
//     easing: linear where missing (`interpolation: 'step'` beside keys, as once written: step); tangents: { in, out }, lists, for a spline
// so that other readers still see the camera move, the camera's node also gets translation and rotation channels,
// sampled at every frame, which this editor does not read back when the extras are there. A file without them whose
// camera node (at the top of the scene) is animated has that motion read as the camera's position and target keys.
// The scene's extras `animation: { fps, active }` give the frame rate (24 where missing) and the clip shown.
// What else a file animates (by KHR_animation_pointer a material or a light, the sun's node, what hangs under the
// camera) is a clip's `others`: when its keys are, for the timeline to show. It is kept on its channels as it is.
import { Node, type Accessor, type Animation, type AnimationSampler, type Document, type GLTF } from '@gltf-transform/core';
import { fieldsOf, finiteOf, isOneOf, listOf } from '../parse';
import { activeClip, cubicOf, isObjectTarget, pose, samplerOf, valueAt } from './animation';
import { pointed } from './gltf-keep';
import { CAMERA_PATHS, EASES, EMPTY_ANIMATION, OBJECT_PATHS, type AnimationState, type CameraPath, type CameraState, type Clip, type Ease, type Key, type ObjectPath, type OtherTrack, type SceneState, type Track } from './model';

const isObjectPath = (p: unknown): p is ObjectPath => isOneOf(OBJECT_PATHS, p);

const isEase = (v: unknown): v is Ease => v === 'spline' || isOneOf(EASES, v);

const INTERPOLATION: Record<GLTF.AnimationSamplerInterpolation, OtherTrack['interpolation']> = { LINEAR: 'linear', STEP: 'step', CUBICSPLINE: 'spline' };

// ---- easing, in glTF's terms ----

/** A key of a CUBICSPLINE sampler */
type SplineKey = Required<Omit<Key, 'ease'>>;

const isFlat = (v: readonly number[]): boolean => v.every((x) => x === 0);
const isSame = (a: readonly number[], b: readonly number[]): boolean => a.every((x, i) => x === b[i]);

/** The 32-bit float before a positive one */
function floatBefore(x: number): number {
  const float = new Float32Array([x]);
  const bits = new Uint32Array(float.buffer);
  bits[0] = (bits[0] ?? 0) - 1;
  return float[0] ?? 0;
}

/** Keys as a CUBICSPLINE sampler has them: tangents for every ease, and a step's extra key */
function splined(keys: readonly Key[], rotation: boolean): SplineKey[] {
  // Reckoned from the numbers the file will hold, for the reader to find the same tangents
  const float = keys.map((k) => ({ ...k, time: Math.fround(k.time), value: k.value.map(Math.fround) }));
  const out: SplineKey[] = [];
  // A rotation goes to the nearer of the next one's two quaternions, and all after it with it
  let sign = 1;
  const signed = (v: readonly number[]) => v.map((x) => (sign < 0 ? -x : x));
  let into = float[0]?.tangents?.in ?? float[0]?.value.map(() => 0) ?? [];
  for (const [i, k] of float.entries()) {
    const next = float[i + 1];
    const value = signed(k.value);
    if (!next) {
      out.push({ time: k.time, value, tangents: { in: into, out: signed(k.tangents?.out ?? k.value.map(() => 0)) } });
      break;
    }
    const cubic = cubicOf(k, next, rotation);
    out.push({ time: k.time, value, tangents: { in: into, out: signed(cubic.out) } });
    into = signed(cubic.in);
    if (k.ease === 'step') out.push({ time: floatBefore(next.time), value, tangents: { in: into, out: into } });
    if (!isSame(cubic.to, next.value)) sign = -sign;
  }
  return out;
}

/** Whether the way between two keys of a CUBICSPLINE is what an ease makes it */
function goesBy(ease: Ease, a: SplineKey, b: SplineKey, rotation: boolean): boolean {
  const cubic = cubicOf({ ...a, ease }, { ...b, ease }, rotation);
  if (!isSame(cubic.to, b.value)) return false;
  const [out, into] = [a.tangents.out, b.tangents.in];
  const slack = 1e-4 * Math.max(...out.map(Math.abs), ...into.map(Math.abs)) + (1e-6 * Math.max(...a.value.map(Math.abs), ...b.value.map(Math.abs))) / (b.time - a.time);
  return cubic.out.every((v, i) => Math.abs(v - (out[i] ?? 0)) <= slack) && cubic.in.every((v, i) => Math.abs(v - (into[i] ?? 0)) <= slack);
}

/** Keys with how each goes on: as `said` where the tangents bear it out, else as the tangents have it */
function eased(keys: readonly SplineKey[], said: unknown, rotation: boolean): Key[] {
  const kept: { key: SplineKey; step: boolean; next?: SplineKey }[] = [];
  for (let i = 0; i < keys.length; i++) {
    const [key, end, next] = [keys[i], keys[i + 1], keys[i + 2]];
    if (!key) break;
    const step = !!end && !!next && floatBefore(next.time) === end.time && isSame(key.value, end.value) && [key.tangents.out, end.tangents.in, end.tangents.out, next.tangents.in].every(isFlat);
    kept.push({ key, step, next: step ? next : end });
    if (step) i++;
  }
  const list = listOf(said);
  const eases: Ease[] = [];
  for (const [i, { key, step, next }] of kept.entries()) {
    const word = list.length === kept.length ? list[i] : undefined;
    const hint = isEase(word) ? word : undefined;
    if (step) eases.push('step');
    // The last one goes nowhere yet: on as the way to it
    else if (!next) eases.push(hint ?? eases.at(-1) ?? 'spline');
    // Flat at both ends is the smooth one first: with equal values it is every one, and stays smooth when they part
    else eases.push([...(hint && hint !== 'step' ? [hint] : []), ...(['inOut', 'linear', 'in', 'out'] as const)].find((e) => goesBy(e, key, next, rotation)) ?? 'spline');
  }
  const own = eases.includes('spline');
  return kept.map(({ key }, i) => ({ time: key.time, value: key.value, ease: eases[i] ?? 'linear', ...(own ? { tangents: key.tangents } : {}) }));
}

/** What a sampler's extras say of keys: how each goes on, where the sampler alone does not tell */
function easingOf(keys: readonly Key[], sampler: ReturnType<typeof samplerOf>): { easing: Ease[] } | undefined {
  const told: Ease | undefined = sampler === 'LINEAR' ? 'linear' : sampler === 'STEP' ? 'step' : undefined;
  return keys.some((k) => k.ease !== (told ?? 'spline')) ? { easing: keys.map((k) => k.ease) } : undefined;
}

/** Keys from a sampler's times and values; empty where they do not fit together. Weights are numbers in a row, each key's of every target */
function keysOf(sampler: AnimationSampler, input: Accessor, output: Accessor, path: ObjectPath): Key[] {
  const n = input.getCount();
  const interpolation = INTERPOLATION[sampler.getInterpolation()];
  const cubic = interpolation === 'spline';
  const wide = path === 'weights' ? output.getCount() / (cubic ? n * 3 : n) : 1;
  if (!Number.isInteger(wide) || wide < 1 || output.getCount() !== (cubic ? n * 3 : n) * wide) return [];
  const element = (a: Accessor, i: number): number[] => (path === 'weights' ? Array.from({ length: wide }, (_, k) => a.getElement(i * wide + k, [])[0] ?? 0) : a.getElement(i, []));
  const keys: SplineKey[] = [];
  for (let i = 0; i < n; i++) {
    const time = input.getScalar(i);
    if (!Number.isFinite(time) || (keys.length > 0 && time <= (keys[keys.length - 1]?.time ?? 0))) continue;
    keys.push(cubic ? { time, value: element(output, i * 3 + 1), tangents: { in: element(output, i * 3), out: element(output, i * 3 + 2) } } : { time, value: element(output, i), tangents: { in: [], out: [] } });
  }
  const said = sampler.getExtras().easing;
  if (interpolation === 'spline') return eased(keys, said, path === 'rotation');
  const last = listOf(said)[keys.length - 1];
  return keys.map(({ time, value }, i) => ({ time, value, ease: i === keys.length - 1 && isEase(last) ? last : interpolation }));
}

function cameraTrackOf(path: CameraPath, v: unknown): Track | undefined {
  const fields = fieldsOf(v);
  const otherwise: Ease = fields.interpolation === 'step' ? 'step' : 'linear';
  const width = path === 'position' || path === 'target' ? 3 : 1;
  const keys: Key[] = [];
  for (const item of listOf(fields.keys)) {
    const k = fieldsOf(item);
    const time = finiteOf(k.time);
    const numbers = (x: unknown) => (typeof x === 'number' ? [x] : listOf(x).map(finiteOf)).filter((n): n is number => n !== undefined);
    const value = numbers(k.value);
    const tangents = { in: numbers(fieldsOf(k.tangents).in), out: numbers(fieldsOf(k.tangents).out) };
    const curved = tangents.in.length === width && tangents.out.length === width;
    if (time === undefined || time < 0 || value.length !== width || (keys.length > 0 && time <= (keys[keys.length - 1]?.time ?? 0))) continue;
    keys.push({ time, value, ease: isEase(k.easing) ? k.easing : otherwise, ...(curved ? { tangents } : {}) });
  }
  return keys.length > 0 ? { target: { camera: path }, keys } : undefined;
}

/** A vector turned by a unit quaternion */
function rotate(q: readonly number[], v: readonly number[]): number[] {
  const [x = 0, y = 0, z = 0, w = 1] = q;
  const [vx = 0, vy = 0, vz = 0] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/**
 * A camera node's own motion as position and target keys, the target `reach` ahead along its view. The target of a node
 * that turns by anything but lines has no track of its own to take over: it goes by the slopes it has at the keys.
 */
function cameraFromNode(node: Node, tracks: Partial<Record<'translation' | 'rotation', Track>>, reach: number): Track[] {
  const both = Object.values(tracks);
  const times = [...new Set(both.flatMap((t) => t.keys.map((k) => k.time)))].sort((a, b) => a - b);
  const [start] = times;
  if (start === undefined) return [];
  const positionAt = (time: number) => (tracks.translation ? valueAt(tracks.translation, time) : node.getTranslation());
  const targetAt = (time: number) => {
    const forward = rotate(tracks.rotation ? valueAt(tracks.rotation, time) : node.getRotation(), [0, 0, -1]);
    return positionAt(time).map((v, i) => v + (forward[i] ?? 0) * reach);
  };
  /** How a track goes on from a time; none where it stands */
  const easeAt = (t: Track, time: number): Ease[] => {
    const at = t.keys.findLastIndex((k) => k.time <= time);
    const key = t.keys[at];
    return key && at < t.keys.length - 1 ? [key.ease] : [];
  };
  const ways = times.map((time) => both.flatMap((t) => easeAt(t, time)));
  const position: Track = { target: { camera: 'position' }, keys: tracks.translation?.keys ?? [{ time: start, value: positionAt(start), ease: 'linear' }] };
  if (ways.every((w) => w.every((e) => e === 'linear')) || ways.every((w) => w.every((e) => e === 'step')))
    return [position, { target: { camera: 'target' }, keys: times.map((time, i) => ({ time, value: targetAt(time), ease: ways[i]?.[0] ?? ways[i - 1]?.[0] ?? 'linear' })) }];
  /** The slope at a time, by the values a little (`by`) and twice as far to one side of it */
  const slope = (time: number, by: number) => {
    const [v, near, far] = [targetAt(time), targetAt(time + by), targetAt(time + 2 * by)];
    return v.map((x, i) => (4 * (near[i] ?? 0) - 3 * x - (far[i] ?? 0)) / (2 * by));
  };
  const target = times.map((time, i): SplineKey => {
    const [before, after] = [times[i - 1], times[i + 1]];
    const flat = [0, 0, 0];
    return { time, value: targetAt(time), tangents: { in: before === undefined ? flat : slope(time, (before - time) / 100), out: after === undefined ? flat : slope(time, (after - time) / 100) } };
  });
  return [position, { target: { camera: 'target' }, keys: eased(target, undefined, false) }];
}

export interface AnimationReading {
  /** The object id of a node, if it is an object */
  objectOf(node: Node): string | undefined;
  /** The editor's camera node, and how far ahead its target is */
  camera?: { node: Node; reach: number };
}

/** What a clip is called: a file's animation, by its place where it has no name */
const nameOf = (animation: Animation, place: number): string => animation.getName() || `Animation ${place + 1}`;

/** The file's animations in the editor's terms, with the scene's extras `animation` */
export function readAnimation(doc: Document, sceneExtras: unknown, reading: AnimationReading): AnimationState {
  const settings = fieldsOf(sceneExtras);
  const fps = finiteOf(settings.fps);
  const clips: Clip[] = [];
  for (const [place, animation] of doc.getRoot().listAnimations().entries()) {
    const extras = animation.getExtras();
    const tracks: Track[] = [];
    const others: OtherTrack[] = [];
    const cameraNode: Partial<Record<'translation' | 'rotation', Track>> = {};
    for (const channel of animation.listChannels()) {
      const node = channel.getTargetNode();
      const path = channel.getTargetPath();
      const sampler = channel.getSampler();
      const input = sampler?.getInput();
      const output = sampler?.getOutput();
      if (!sampler || !input || !output) continue;
      const keys = node && isObjectPath(path) ? keysOf(sampler, input, output, path) : [];
      const object = node ? reading.objectOf(node) : undefined;
      if (object && isObjectPath(path) && keys.length > 0) tracks.push({ target: { object, path }, keys });
      // Read as the motion of a node with no id: only valueAt reads these, which turns a rotation by the shortest turn
      else if (node && node === reading.camera?.node && (path === 'translation' || path === 'rotation') && keys.length > 0) cameraNode[path] = { target: { object: '', path }, keys };
      else {
        const at = pointed(channel);
        const of = node ?? at?.of;
        others.push({ of: of?.getName() ?? '', path: at?.path || String(path ?? ''), interpolation: INTERPOLATION[sampler.getInterpolation()], times: Array.from({ length: input.getCount() }, (_, i) => input.getScalar(i)) });
      }
    }
    const camera = fieldsOf(extras.camera);
    const written = CAMERA_PATHS.flatMap((p) => {
      const track = cameraTrackOf(p, camera[p]);
      return track ? [track] : [];
    });
    if (written.length > 0) tracks.push(...written);
    else if (reading.camera && !reading.camera.node.listParents().some((p) => p instanceof Node)) tracks.push(...cameraFromNode(reading.camera.node, cameraNode, reading.camera.reach));
    // Under another node, its own motion is not the camera's in the world
    else others.push(...Object.entries(cameraNode).map(([path, t]) => ({ of: reading.camera?.node.getName() ?? '', path, interpolation: INTERPOLATION[samplerOf(t.keys)], times: t.keys.map((k) => k.time) })));
    if (tracks.length === 0 && others.length === 0) continue;
    const last = Math.max(0, ...tracks.flatMap((t) => t.keys.map((k) => k.time)), ...others.flatMap((t) => t.times));
    const length = finiteOf(extras.length);
    clips.push({ name: nameOf(animation, place), length: length && length > 0 ? length : last > 0 ? last : 1, tracks, others });
  }
  const active = finiteOf(settings.active);
  return {
    fps: fps && fps > 0 && fps <= 240 ? fps : EMPTY_ANIMATION.fps,
    clips,
    active: active !== undefined && Number.isInteger(active) && active >= 0 && active < clips.length ? active : 0
  };
}

export interface AnimationWriting {
  /** The node an object is written as, if it is written */
  nodeOf(id: string): Node | undefined;
  /** The file's own animations: a clip of one's name is written there, beside what of it the editor does not hold */
  own: readonly Animation[];
  /** The editor's camera node, and its translation and rotation for a camera; there where a track moves the camera */
  camera?: { node: Node; trs(camera: CameraState): { translation: number[]; rotation: number[] } };
}

/** The state's clips as the document's animations, with what the scene's extras keep of them */
export function writeAnimation(doc: Document, state: SceneState, writing: AnimationWriting): { fps: number; active: number } {
  const { fps } = state.animation;
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const accessor = (array: number[], type: GLTF.AccessorType) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(array));
  const written: Clip[] = [];
  const free = writing.own.map((animation, i) => ({ animation, name: nameOf(animation, i) }));
  state.animation.clips.forEach((clip) => {
    const at = free.findIndex((a) => a.name === clip.name);
    const animation = free.splice(at, at < 0 ? 0 : 1)[0]?.animation ?? doc.createAnimation(clip.name);
    const channel = (node: Node, path: ObjectPath, keys: readonly Key[]) => {
      const interpolation = samplerOf(keys);
      const spline = interpolation === 'CUBICSPLINE' ? splined(keys, path === 'rotation') : undefined;
      const values = spline ? spline.flatMap((k) => [...k.tangents.in, ...k.value, ...k.tangents.out]) : keys.flatMap((k) => [...k.value]);
      const sampler = doc
        .createAnimationSampler()
        .setInput(accessor((spline ?? keys).map((k) => k.time), 'SCALAR'))
        .setOutput(accessor(values, path === 'rotation' ? 'VEC4' : path === 'weights' ? 'SCALAR' : 'VEC3'))
        .setInterpolation(interpolation)
        .setExtras(easingOf(keys, interpolation) ?? {});
      animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
    };
    const camera: Record<string, unknown> = {};
    for (const track of clip.tracks) {
      const { target } = track;
      if (track.keys.length === 0) continue;
      if (isObjectTarget(target)) {
        const node = writing.nodeOf(target.object);
        if (node) channel(node, target.path, track.keys);
        continue;
      }
      const scalar = target.camera !== 'position' && target.camera !== 'target';
      camera[target.camera] = { keys: track.keys.map((k) => ({ time: k.time, value: scalar ? (k.value[0] ?? 0) : [...k.value], ...(k.ease === 'linear' ? {} : { easing: k.ease }), ...(k.tangents ? { tangents: k.tangents } : {}) })) };
    }
    const shot = writing.camera;
    if (shot && Object.keys(camera).length > 0) {
      // The camera's motion as every reader plays it, a key at each frame
      const frames = Math.max(1, Math.round(clip.length * fps));
      const keys = Array.from({ length: frames + 1 }, (_, i) => {
        const time = Math.min(i / fps, clip.length);
        const at = pose({ ...state, animation: { ...state.animation, clips: [clip], active: 0 } }, time);
        return { time, ...shot.trs(at.camera) };
      });
      channel(shot.node, 'translation', keys.map((k) => ({ time: k.time, value: k.translation, ease: 'linear' })));
      channel(shot.node, 'rotation', keys.map((k) => ({ time: k.time, value: k.rotation, ease: 'linear' })));
    }
    if (animation.listChannels().length === 0) {
      // glTF has no animation without a channel: a clip of nothing written is not kept
      animation.dispose();
      return;
    }
    const { camera: _, ...extras } = animation.getExtras();
    animation.setExtras({ ...extras, length: clip.length, ...(Object.keys(camera).length > 0 ? { camera } : {}) });
    written.push(clip);
  });
  const shown = activeClip(state.animation);
  return { fps, active: Math.max(0, shown ? written.indexOf(shown) : 0) };
}
