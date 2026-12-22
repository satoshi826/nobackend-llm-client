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
// The sun's, likewise:
//   sun: { azimuth | elevation | angularDiameter: as above } (all its values, for a sun that is off, which is no light of the file)
// with a rotation channel of its node's, sampled at every frame; a file without them has its node's turning read as
// the sun's azimuth and elevation.
// A material's values and a light's (the sun's colour and intensity among them) are channels of KHR_animation_pointer
// (gltf-pointer.ts). The base colour and the opacity are one value there: where the editor has keys for one or both,
// the sampler's extras `parts: { baseColor | opacity: { times, easing } }` say which are whose; a file without them
// has both, but for one that stays what it is without the clip. A light that several nodes hold is animated for all of them.
// The scene's extras `animation: { fps, active }` give the frame rate (24 where missing) and the clip shown.
// glTF has no animation without a channel, which a clip of nothing but a sun that is off would be: the scene's extras
// `animation.unplayed: [{ at, name, extras }]` hold it, at its place among the clips, extras as the animation's would be.
// What else a file animates (what else a pointer names, the sun's place) is a clip's `others`: when its keys are, for the timeline to show. It is kept on its channels as it is.
import { Material, Node, type Accessor, type Animation, type AnimationSampler, type Document, type GLTF, type Property } from '@gltf-transform/core';
import { Light } from '@gltf-transform/extensions';
import { fieldsOf, finiteOf, isOneOf, listOf } from '../parse';
import { activeClip, cubicOf, isObjectTarget, pose, samplerOf, valueAt } from './animation';
import { pointAt, pointed } from './gltf-keep';
import { BASE_COLOR, inDegrees, lightPathAt, lightPointer, materialPathAt, materialPointer } from './gltf-pointer';
import {
  CAMERA_PATHS,
  EASES,
  EMPTY_ANIMATION,
  LIGHT_PATHS,
  NODE_PATHS,
  SUN_PATHS,
  sunDirection,
  type AnimationState,
  type CameraState,
  type Clip,
  type Ease,
  type Key,
  type MaterialValues,
  type NodePath,
  type OtherTrack,
  type SceneState,
  type SunState,
  type Track,
  type TrackTarget,
  type Vec3
} from './model';

const isNodePath = (p: unknown): p is NodePath => isOneOf(NODE_PATHS, p);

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

/** A sampler's keys as those of a CUBICSPLINE (without their tangents for another): each its numbers in a row; empty where they do not fit together */
function sampled(sampler: AnimationSampler, input: Accessor, output: Accessor): SplineKey[] {
  const n = input.getCount();
  const each = sampler.getInterpolation() === 'CUBICSPLINE' ? 3 : 1;
  const numbers = Array.from({ length: output.getCount() }, (_, i) => output.getElement(i, [])).flat();
  const wide = numbers.length / (n * each);
  if (!Number.isInteger(wide) || wide < 1) return [];
  const part = (i: number) => numbers.slice(i * wide, (i + 1) * wide);
  const keys: SplineKey[] = [];
  for (let i = 0; i < n; i++) {
    const time = input.getScalar(i);
    if (!Number.isFinite(time) || (keys.length > 0 && time <= (keys[keys.length - 1]?.time ?? 0))) continue;
    keys.push(each === 3 ? { time, value: part(i * 3 + 1), tangents: { in: part(i * 3), out: part(i * 3 + 2) } } : { time, value: part(i), tangents: { in: [], out: [] } });
  }
  return keys;
}

/** Keys with how each goes on, by their sampler and what its extras say of them */
function easedBy(sampler: AnimationSampler, keys: readonly SplineKey[], said: unknown, rotation: boolean): Key[] {
  const interpolation = INTERPOLATION[sampler.getInterpolation()];
  if (interpolation === 'spline') return eased(keys, said, rotation);
  const last = listOf(said)[keys.length - 1];
  return keys.map(({ time, value }, i) => ({ time, value, ease: i === keys.length - 1 && isEase(last) ? last : interpolation }));
}

/** Keys with their numbers in another unit */
const scaled = (keys: readonly Key[], by: number): Key[] => {
  const all = (v: readonly number[]) => v.map((x) => x * by);
  return by === 1 ? [...keys] : keys.map((k) => ({ ...k, value: all(k.value), ...(k.tangents ? { tangents: { in: all(k.tangents.in), out: all(k.tangents.out) } } : {}) }));
};

/** The numbers from `a` to `b` of each key */
const numbersOf = (keys: readonly SplineKey[], a: number, b: number): SplineKey[] =>
  keys.map((k) => ({ time: k.time, value: k.value.slice(a, b), tangents: { in: k.tangents.in.slice(a, b), out: k.tangents.out.slice(a, b) } }));

/** The base colour's keys as those of the colour and of the opacity: as the extras `parts` say, where the numbers bear it out */
function colourTracks(material: string, sampler: AnimationSampler, keys: readonly SplineKey[], still: MaterialValues): Track[] {
  const parts = sampler.getExtras().parts;
  return (['baseColor', 'opacity'] as const).flatMap((path): Track[] => {
    const target = { material, path };
    const own = path === 'opacity' ? numbersOf(keys, 3, 4) : numbersOf(keys, 0, 3);
    const all: Track = { target, keys: easedBy(sampler, own, undefined, false) };
    const said = fieldsOf(fieldsOf(parts)[path]);
    const times = listOf(said.times).flatMap((t) => finiteOf(t) ?? []);
    const chosen = own.filter((k) => times.some((t) => Math.abs(t - k.time) < 1e-5));
    // Of two keys that close, the first holds a step up to the second
    const kept = chosen.filter((k, i) => (chosen[i + 1]?.time ?? Infinity) - k.time > 1e-5);
    const easing = listOf(said.easing);
    if (times.length > 0 && kept.length === times.length) {
      const track: Track = { target, keys: kept.map((k, i) => ({ ...k, ease: isEase(easing[i]) ? easing[i] : 'linear' })) };
      const checked = own.flatMap(({ time }, i) => [time, (time + (own[i + 1]?.time ?? time)) / 2]).filter((t) => !own.some((k) => k.time > t && k.time - t < 1e-5));
      const [was, now] = [checked.map((t) => valueAt(all, t)), checked.map((t) => valueAt(track, t))];
      if (was.every((v, i) => v.every((x, k) => Math.abs(x - (now[i]?.[k] ?? 0)) < 1e-4))) return [track.keys.some((k) => k.ease === 'spline') ? track : { target, keys: track.keys.map(({ time, value, ease }) => ({ time, value, ease })) }];
    }
    const rest = path === 'opacity' ? [still.opacity] : still.baseColor;
    const stays = own.every((k) => [k.tangents.in, k.tangents.out].every(isFlat) && k.value.every((v, i) => Math.abs(v - (rest[i] ?? 0)) < 1e-6));
    return stays ? [] : [all];
  });
}

/** A track kept in the animation's extras (of the camera, the sun): its keys as written there, each of `wide` numbers */
function extrasTrack(target: TrackTarget, wide: number, v: unknown): Track[] {
  const fields = fieldsOf(v);
  const otherwise: Ease = fields.interpolation === 'step' ? 'step' : 'linear';
  const keys: Key[] = [];
  for (const item of listOf(fields.keys)) {
    const k = fieldsOf(item);
    const time = finiteOf(k.time);
    const numbers = (x: unknown) => (typeof x === 'number' ? [x] : listOf(x).map(finiteOf)).filter((n): n is number => n !== undefined);
    const value = numbers(k.value);
    const tangents = { in: numbers(fieldsOf(k.tangents).in), out: numbers(fieldsOf(k.tangents).out) };
    const curved = tangents.in.length === wide && tangents.out.length === wide;
    if (time === undefined || time < 0 || value.length !== wide || (keys.length > 0 && time <= (keys[keys.length - 1]?.time ?? 0))) continue;
    keys.push({ time, value, ease: isEase(k.easing) ? k.easing : otherwise, ...(curved ? { tangents } : {}) });
  }
  return keys.length > 0 ? [{ target, keys }] : [];
}

/** A track as the animation's extras keep it */
const forExtras = ({ keys }: Track) => ({
  keys: keys.map((k) => ({ time: k.time, value: k.value.length === 1 ? (k.value[0] ?? 0) : [...k.value], ...(k.ease === 'linear' ? {} : { easing: k.ease }), ...(k.tangents ? { tangents: k.tangents } : {}) }))
});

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

const DEG = 180 / Math.PI;
/** Degrees between two directions */
const between = (a: readonly number[], b: readonly number[]): number => Math.hypot(...a.map((v, i) => v - (b[i] ?? 0))) * DEG;

/**
 * The sun's node's own turning as azimuth and elevation keys. Where the two do not go as the node does (a turn over
 * the top of the sky), keys between keep them within a fifth of a degree of it.
 */
function sunFromNode(turn: Track, still: SunState): Track[] {
  const directionAt = (time: number): Vec3 => {
    const [x = 0, y = 0, z = 0] = rotate(valueAt(turn, time), [0, 0, 1]);
    return [x, y, z];
  };
  let azimuth = still.azimuth;
  /** The angles at a time, the azimuth on from the one before by the shorter way */
  const anglesAt = (time: number): [number, number] => {
    const [x, y, z] = directionAt(time);
    if (Math.hypot(x, z) > 1e-6) {
      const by = Math.atan2(x, z) * DEG - azimuth;
      azimuth += by - 360 * Math.round(by / 360);
    }
    return [azimuth, Math.asin(Math.max(-1, Math.min(1, y))) * DEG];
  };
  const keys: Key[] = [];
  const target: TrackTarget = { sun: 'azimuth' };
  /** The keys from one to the next (this one left out) */
  const on = (a: Key, b: Key): Key[] => {
    const track: Track = { target, keys: [a, b] };
    const goes = (u: number) => {
      const time = a.time + (b.time - a.time) * u;
      const [az = 0, el = 0] = valueAt(track, time);
      return between(sunDirection({ azimuth: az, elevation: el }), directionAt(time)) < 0.2;
    };
    if (a.ease !== 'spline' && [0.25, 0.5, 0.75].every(goes)) return [a];
    if (b.time - a.time < 1 / 240) return [{ ...a, ease: 'linear' }];
    const time = (a.time + b.time) / 2;
    azimuth = a.value[0] ?? 0;
    const middle: Key = { time, value: anglesAt(time), ease: 'linear' };
    // The way over the middle decides which way round the end is
    const end: Key = { ...b, value: anglesAt(b.time) };
    return [...on({ ...a, ease: 'linear' }, middle), ...on(middle, end)];
  };
  for (const [i, k] of turn.keys.entries()) {
    const key: Key = { time: k.time, value: anglesAt(k.time), ease: k.ease };
    const before = keys.pop();
    if (before) {
      keys.push(...on(before, key));
      azimuth = keys.at(-1)?.value[0] ?? azimuth;
    }
    keys.push({ ...key, value: anglesAt(k.time), ease: i === turn.keys.length - 1 && k.ease === 'spline' ? 'linear' : k.ease });
  }
  return (['azimuth', 'elevation'] as const).flatMap((sun, i) => {
    const own = keys.map((k) => ({ ...k, value: [k.value[i] ?? 0] }));
    return own.every((k) => Math.abs((k.value[0] ?? 0) - still[sun]) < 1e-3) ? [] : [{ target: { sun }, keys: own }];
  });
}

export interface AnimationReading {
  /** The object id of a node, if it is an object */
  objectOf(node: Node): string | undefined;
  /** A material's id, and its values */
  materialOf(material: Material): { id: string; values: MaterialValues } | undefined;
  /** The editor's camera node, and how far ahead its target is */
  camera?: { node: Node; reach: number };
  /** The sun's node, and its values */
  sun?: { node: Node; values: SunState };
}

/** What a clip is called: a file's animation, by its place where it has no name */
const nameOf = (animation: Animation, place: number): string => animation.getName() || `Animation ${place + 1}`;

/** The nodes that hold a light */
export const holdersOf = (light: Property): Node[] => light.listParents().filter((p) => p instanceof Node);

/** The file's animations in the editor's terms, with the scene's extras `animation` */
export function readAnimation(doc: Document, sceneExtras: unknown, reading: AnimationReading): AnimationState {
  const settings = fieldsOf(sceneExtras);
  const fps = finiteOf(settings.fps);
  /** The tracks of a channel whose pointer names a value of the editor's */
  const pointedTracks = (of: Property | null, path: string, sampler: AnimationSampler, sample: readonly SplineKey[]): Track[] => {
    const [first] = sample;
    if (!first) return [];
    const wide = first.value.length;
    const keysIn = (as: string) => scaled(easedBy(sampler, sample, sampler.getExtras().easing, false), inDegrees(as));
    if (of instanceof Material) {
      const material = reading.materialOf(of);
      const at = materialPathAt(path);
      if (!material || !at) return [];
      if (path === BASE_COLOR) return wide === 4 ? colourTracks(material.id, sampler, sample, material.values) : [];
      const target: TrackTarget = { material: material.id, path: at };
      return [{ target, keys: keysIn(at) }];
    }
    const at = of instanceof Light ? lightPathAt(path) : undefined;
    if (!of || !at || wide !== (at === 'color' ? 3 : 1)) return [];
    return holdersOf(of).flatMap((node): Track[] => {
      const object = reading.objectOf(node);
      if (object) return [{ target: { object, path: `light.${at}` }, keys: keysIn(at) }];
      return node === reading.sun?.node && (at === 'color' || at === 'intensity') ? [{ target: { sun: at }, keys: keysIn(at) }] : [];
    });
  };
  const clips: Clip[] = [];
  for (const [place, animation] of doc.getRoot().listAnimations().entries()) {
    const extras = animation.getExtras();
    const tracks: Track[] = [];
    const others: OtherTrack[] = [];
    const cameraNode: Partial<Record<'translation' | 'rotation', Track>> = {};
    let sunNode: Track | undefined;
    for (const channel of animation.listChannels()) {
      const node = channel.getTargetNode();
      const path = channel.getTargetPath();
      const sampler = channel.getSampler();
      const input = sampler?.getInput();
      const output = sampler?.getOutput();
      if (!sampler || !input || !output) continue;
      const sample = sampled(sampler, input, output);
      const at = pointed(channel);
      const unknown = () => {
        const of = node ?? at?.of;
        others.push({ of: of?.getName() ?? '', path: at?.path || String(path ?? ''), interpolation: INTERPOLATION[sampler.getInterpolation()], times: Array.from({ length: input.getCount() }, (_, i) => input.getScalar(i)) });
      };
      if (!node || !isNodePath(path) || sample.length === 0) {
        const found = at ? pointedTracks(at.of, at.path, sampler, sample) : [];
        if (found.length > 0) tracks.push(...found);
        else unknown();
        continue;
      }
      const keys = easedBy(sampler, sample, sampler.getExtras().easing, path === 'rotation');
      const object = reading.objectOf(node);
      if (object) tracks.push({ target: { object, path }, keys });
      // Read as the motion of a node with no id: only valueAt reads these, which turns a rotation by the shortest turn
      else if (node === reading.camera?.node && (path === 'translation' || path === 'rotation')) cameraNode[path] = { target: { object: '', path }, keys };
      else if (node === reading.sun?.node && path === 'rotation') sunNode = { target: { object: '', path }, keys };
      else unknown();
    }
    /** The motion of a node that is not the editor's own value: under another node, it is not in the world */
    const own = (node: Node, moved: readonly Track[]) =>
      others.push(...moved.map((t) => ({ of: node.getName(), path: 'path' in t.target ? t.target.path : '', interpolation: INTERPOLATION[samplerOf(t.keys)], times: t.keys.map((k) => k.time) })));
    const isTop = (node: Node) => !node.listParents().some((p) => p instanceof Node);
    const [camera, sun] = [fieldsOf(extras.camera), fieldsOf(extras.sun)];
    const shot = CAMERA_PATHS.flatMap((p) => extrasTrack({ camera: p }, p === 'position' || p === 'target' ? 3 : 1, camera[p]));
    if (shot.length > 0) tracks.push(...shot);
    else if (reading.camera && isTop(reading.camera.node)) tracks.push(...cameraFromNode(reading.camera.node, cameraNode, reading.camera.reach));
    else if (reading.camera) own(reading.camera.node, Object.values(cameraNode));
    const daylight = SUN_PATHS.flatMap((p) => extrasTrack({ sun: p }, p === 'color' ? 3 : 1, sun[p]));
    if (daylight.length > 0) tracks.push(...daylight);
    else if (reading.sun && sunNode) {
      if (isTop(reading.sun.node)) tracks.push(...sunFromNode(sunNode, reading.sun.values));
      else own(reading.sun.node, [sunNode]);
    }
    if (tracks.length === 0 && others.length === 0) continue;
    const last = Math.max(0, ...tracks.flatMap((t) => t.keys.map((k) => k.time)), ...others.flatMap((t) => t.times));
    const length = finiteOf(extras.length);
    clips.push({ name: nameOf(animation, place), length: length && length > 0 ? length : last > 0 ? last : 1, tracks, others });
  }
  for (const x of listOf(settings.unplayed)) {
    const { at, name, extras } = fieldsOf(x);
    const { sun, length } = fieldsOf(extras);
    const tracks = SUN_PATHS.flatMap((p) => extrasTrack({ sun: p }, p === 'color' ? 3 : 1, fieldsOf(sun)[p]));
    if (tracks.length === 0) continue;
    const said = finiteOf(length);
    clips.splice(finiteOf(at) ?? clips.length, 0, { name: typeof name === 'string' ? name : '', length: said && said > 0 ? said : Math.max(...tracks.flatMap((t) => t.keys.map((k) => k.time))) || 1, tracks, others: [] });
  }
  const active = finiteOf(settings.active);
  return {
    fps: fps && fps > 0 && fps <= 240 ? fps : EMPTY_ANIMATION.fps,
    clips,
    active: active !== undefined && Number.isInteger(active) && active >= 0 && active < clips.length ? active : 0
  };
}

/** Whether a channel's pointer names a value the editor holds, of a thing it holds (`held`) */
export function isPointedValue(channel: Parameters<typeof pointed>[0], held: (of: Property) => boolean): boolean {
  const at = pointed(channel);
  if (at?.of instanceof Material) return materialPathAt(at.path) !== undefined && held(at.of);
  return at?.of instanceof Light && lightPathAt(at.path) !== undefined && holdersOf(at.of).some(held);
}

export interface AnimationWriting {
  /** The node an object is written as, if it is written */
  nodeOf(id: string): Node | undefined;
  /** The material an id is written as, if it is written */
  materialOf(id: string): Material | undefined;
  /** The file's own animations: a clip of one's name is written there, beside what of it the editor does not hold */
  own: readonly Animation[];
  /** The file's clips without a channel, as the scene's extras hold them */
  unplayed: unknown;
  /** The editor's camera node, and its translation and rotation for a camera; there where a track moves the camera */
  camera?: { node: Node; trs(camera: CameraState): { translation: number[]; rotation: number[] } };
  /** The sun's node, and its rotation for a sun; not there for one that is off */
  sun?: { node: Node; rotation(sun: SunState): number[] };
}

/** Two tracks' keys as those of one value, the first's numbers and then the second's, wherever either has a key */
function sideBySide(a: readonly SplineKey[], b: readonly SplineKey[]): SplineKey[] {
  /** A spline's own key at a time: one there, else one put in without changing the curve; past an end it stands */
  const keyAt = (keys: readonly SplineKey[], time: number): SplineKey => {
    const at = keys.findLastIndex((k) => k.time <= time);
    const [before, after] = [keys[at], keys[at + 1]];
    const flat = (keys[0]?.value ?? []).map(() => 0);
    if (!before) return { time, value: after?.value ?? [], tangents: { in: flat, out: flat } };
    if (before.time === time) return { ...before, tangents: { in: at === 0 ? flat : before.tangents.in, out: after ? before.tangents.out : flat } };
    if (!after) return { time, value: before.value, tangents: { in: flat, out: flat } };
    const dt = after.time - before.time;
    const u = (time - before.time) / dt;
    const value: number[] = [];
    const slope: number[] = [];
    before.value.forEach((p, i) => {
      const [q = 0, m = 0, n = 0] = [after.value[i], before.tangents.out[i], after.tangents.in[i]];
      value.push((2 * u ** 3 - 3 * u ** 2 + 1) * p + (u ** 3 - 2 * u ** 2 + u) * dt * m + (-2 * u ** 3 + 3 * u ** 2) * q + (u ** 3 - u ** 2) * dt * n);
      slope.push(((6 * u ** 2 - 6 * u) * (p - q)) / dt + (3 * u ** 2 - 4 * u + 1) * m + (3 * u ** 2 - 2 * u) * n);
    });
    return { time, value, tangents: { in: slope, out: slope } };
  };
  const times = [...new Set([...a, ...b].map((k) => k.time))].sort((x, y) => x - y);
  return times.map((time) => {
    const [x, y] = [keyAt(a, time), keyAt(b, time)];
    return { time, value: [...x.value, ...y.value], tangents: { in: [...x.tangents.in, ...y.tangents.in], out: [...x.tangents.out, ...y.tangents.out] } };
  });
}

/** What a channel animates in the document: a value of a node's, or what a pointer names from a thing on */
type Aim = { node: Node; path: NodePath } | { of: Property; pointer: string };

/** A clip without a channel, in the scene's extras */
export interface Unplayed {
  at: number;
  name: string;
  extras: Record<string, unknown>;
}

/** The state's clips as the document's animations, with what the scene's extras keep of them */
export function writeAnimation(doc: Document, state: SceneState, writing: AnimationWriting): { fps: number; active: number; unplayed: Unplayed[] } {
  const { fps } = state.animation;
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const accessor = (array: number[], type: GLTF.AccessorType) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(array));
  /** The node whose light a track animates, and which value */
  const lit = ({ target }: Track) => {
    if ('sun' in target) return (target.sun === 'color' || target.sun === 'intensity') && writing.sun ? { node: writing.sun.node, path: target.sun } : undefined;
    const path = isObjectTarget(target) ? LIGHT_PATHS.find((p) => target.path === `light.${p}`) : undefined;
    const node = path && isObjectTarget(target) ? writing.nodeOf(target.object) : undefined;
    return node && path ? { node, path } : undefined;
  };
  unshare(state.animation.clips.map((clip) => clip.tracks.flatMap((track) => {
    const at = lit(track);
    return at ? [{ ...at, keys: track.keys }] : [];
  })));
  const written: Clip[] = [];
  const unplayed: Unplayed[] = [];
  const animations: Animation[] = [];
  const free = writing.own.map((animation, i) => ({ animation, name: nameOf(animation, i) }));
  state.animation.clips.forEach((clip) => {
    const at = free.findIndex((a) => a.name === clip.name);
    const animation = free.splice(at, at < 0 ? 0 : 1)[0]?.animation ?? doc.createAnimation(clip.name).setExtras({ ...fieldsOf(fieldsOf(listOf(writing.unplayed).find((x) => fieldsOf(x).name === clip.name)).extras) });
    const add = (aim: Aim, interpolation: ReturnType<typeof samplerOf>, keys: readonly (Key | SplineKey)[], extras: Record<string, unknown>) => {
      const values = keys.flatMap((k) => (interpolation === 'CUBICSPLINE' && k.tangents ? [...k.tangents.in, ...k.value, ...k.tangents.out] : [...k.value]));
      const wide = keys[0]?.value.length;
      const sampler = doc
        .createAnimationSampler()
        .setInput(accessor(keys.map((k) => k.time), 'SCALAR'))
        .setOutput(accessor(values, 'node' in aim && aim.path === 'weights' ? 'SCALAR' : wide === 4 ? 'VEC4' : wide === 3 ? 'VEC3' : wide === 2 ? 'VEC2' : 'SCALAR'))
        .setInterpolation(interpolation)
        .setExtras(extras);
      const channel = doc.createAnimationChannel().setSampler(sampler);
      if ('node' in aim) channel.setTargetNode(aim.node).setTargetPath(aim.path);
      else pointAt(doc, channel, aim.of, aim.pointer);
      animation.addSampler(sampler).addChannel(channel);
    };
    const channel = (aim: Aim, keys: readonly Key[]) => {
      const interpolation = samplerOf(keys);
      add(aim, interpolation, interpolation === 'CUBICSPLINE' ? splined(keys, 'node' in aim && aim.path === 'rotation') : keys, easingOf(keys, interpolation) ?? {});
    };
    const kept: Record<'camera' | 'sun', Record<string, unknown>> = { camera: {}, sun: {} };
    const colours = new Map<string, Partial<Record<'baseColor' | 'opacity', readonly Key[]>>>();
    const animated: { of: Property; pointer: string }[] = [];
    for (const track of clip.tracks) {
      const { target, keys } = track;
      if (keys.length === 0) continue;
      const light = lit(track);
      const held = light?.node.getExtension<Light>('KHR_lights_punctual');
      if (light && held) {
        // Those that hold the one light move it as one
        const pointer = lightPointer(light.path);
        if (!animated.some((x) => x.of === held && x.pointer === pointer)) channel({ of: held, pointer }, scaled(keys, 1 / inDegrees(light.path)));
        animated.push({ of: held, pointer });
      } else if ('camera' in target) kept.camera[target.camera] = forExtras(track);
      else if ('sun' in target) kept.sun[target.sun] = forExtras(track);
      else if ('material' in target) {
        const material = writing.materialOf(target.material);
        if (!material) continue;
        const { path } = target;
        const pointer = materialPointer(path);
        if (path === 'baseColor' || path === 'opacity') colours.set(target.material, { ...colours.get(target.material), [path]: keys });
        else if (pointer) channel({ of: material, pointer }, scaled(keys, 1 / inDegrees(path)));
      } else {
        const node = writing.nodeOf(target.object);
        const path = NODE_PATHS.find((p) => p === target.path);
        if (node && path) channel({ node, path }, keys);
      }
    }
    for (const [id, { baseColor, opacity }] of colours) {
      const [material, still] = [writing.materialOf(id), state.materials[id]];
      if (!material || !still) continue;
      const stands = (value: readonly number[]): Key[] => [{ time: (baseColor ?? opacity)?.[0]?.time ?? 0, value, ease: 'linear' }];
      const both = [baseColor ?? stands(still.baseColor), opacity ?? stands([still.opacity])].map((keys) => ({ interpolation: samplerOf(keys), keys }));
      const ways = new Set(both.filter((x) => x.keys.length > 1).map((x) => x.interpolation));
      const [way = 'LINEAR'] = ways;
      const plain = ways.size < 2 && way === 'LINEAR';
      const [a = [], b = []] = both.map((x) => splined(x.keys, false));
      const said = (keys: readonly Key[] | undefined) => keys && { times: keys.map((k) => k.time), easing: keys.map((k) => k.ease) };
      const parts = Object.fromEntries(Object.entries({ baseColor: said(baseColor), opacity: said(opacity) }).filter(([, v]) => v));
      add({ of: material, pointer: BASE_COLOR }, plain ? 'LINEAR' : 'CUBICSPLINE', sideBySide(a, b), { parts });
    }
    // The motion of the camera and the sun as every reader plays it, a key at each frame
    const frames = Math.max(1, Math.round(clip.length * fps));
    const baked = <T>(of: (s: SceneState) => T) =>
      Array.from({ length: frames + 1 }, (_, i) => {
        const time = Math.min(i / fps, clip.length);
        return { time, at: of(pose({ ...state, animation: { ...state.animation, clips: [clip], active: 0 } }, time)) };
      });
    const { camera: shot, sun } = writing;
    if (shot && Object.keys(kept.camera).length > 0) {
      const keys = baked((s) => shot.trs(s.camera));
      channel({ node: shot.node, path: 'translation' }, keys.map((k) => ({ time: k.time, value: k.at.translation, ease: 'linear' })));
      channel({ node: shot.node, path: 'rotation' }, keys.map((k) => ({ time: k.time, value: k.at.rotation, ease: 'linear' })));
    }
    if (sun && Object.keys(kept.sun).length > 0) channel({ node: sun.node, path: 'rotation' }, baked((s) => sun.rotation(s.sun)).map((k) => ({ time: k.time, value: k.at, ease: 'linear' })));
    const { camera: _, sun: __, ...rest } = animation.getExtras();
    const extras = { ...rest, length: clip.length, ...Object.fromEntries(Object.entries(kept).filter(([, v]) => Object.keys(v).length > 0)) };
    if (animation.listChannels().length > 0) animations.push(animation.setExtras(extras));
    else {
      animation.dispose();
      // A clip of nothing at all is not kept
      if (Object.keys(kept.sun).length === 0) return;
      unplayed.push({ at: written.length, name: clip.name, extras });
    }
    written.push(clip);
  });
  // One made now comes last in the document: from the first out of the clips' order on, each is put there again
  const order = doc.getRoot().listAnimations().filter((a) => animations.includes(a));
  const astray = order.findIndex((a, i) => a !== animations[i]);
  if (astray >= 0)
    for (const animation of animations.slice(astray)) {
      animation.clone();
      animation.dispose();
    }
  const shown = activeClip(state.animation);
  return { fps, active: Math.max(0, shown ? written.indexOf(shown) : 0), unplayed };
}

/** Gives the nodes that hold one light a light each where the clips do not animate it alike for all of them */
function unshare(clips: readonly (readonly { node: Node; path: string; keys: readonly Key[] }[])[]): void {
  const lights = new Set(clips.flat().flatMap(({ node }) => node.getExtension<Light>('KHR_lights_punctual') ?? []));
  const ways = (node: Node) => JSON.stringify(clips.map((tracks) => LIGHT_PATHS.map((path) => tracks.find((t) => t.node === node && t.path === path)?.keys)));
  for (const light of lights) {
    const groups = new Map<string, Node[]>();
    for (const node of holdersOf(light)) groups.set(ways(node), [...(groups.get(ways(node)) ?? []), node]);
    for (const nodes of [...groups.values()].slice(1)) {
      const own = light.clone();
      nodes.forEach((n) => n.setExtension('KHR_lights_punctual', own));
    }
  }
}
