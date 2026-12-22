// The animation part of the saved format (gltf.ts says the rest), loaded only for a file or a scene that has one.
//
// Each clip is a glTF animation of that name. An object's translation, rotation, scale and morph weights are its node's
// channels, as any glTF reader plays them: times in seconds, LINEAR (a rotation by the shortest turn), STEP or CUBICSPLINE. The
// shot camera's values are the animation's extras, which only this editor reads:
//   length: seconds, the clip's end (else its last key's time)
//   camera: { position | target | fovY | fStop | focusDistance: { interpolation: 'linear' | 'step', keys: [{ time, value }] } }
//     value: [x, y, z] for position and target, a number for the others; fovY in degrees
// so that other readers still see the camera move, the camera's node also gets translation and rotation channels,
// sampled at every frame, which this editor does not read back when the extras are there. A file without them whose
// camera node (at the top of the scene) is animated has that motion read as the camera's position and target keys.
// The scene's extras `animation: { fps, active }` give the frame rate (24 where missing) and the clip shown.
// What else a file animates (by KHR_animation_pointer a material or a light, the sun's node, what hangs under the
// camera) is a clip's `others`: when its keys are, for the timeline to show. It is kept on its channels as it is.
import { Node, type Accessor, type Animation, type Document, type GLTF } from '@gltf-transform/core';
import { fieldsOf, finiteOf, isOneOf, listOf } from '../parse';
import { activeClip, isObjectTarget, pose, valueAt } from './animation';
import { pointed } from './gltf-keep';
import { CAMERA_PATHS, EMPTY_ANIMATION, OBJECT_PATHS, type AnimationState, type CameraPath, type CameraState, type Clip, type Interpolation, type Key, type ObjectPath, type OtherTrack, type SceneState, type Track } from './model';

const isObjectPath = (p: unknown): p is ObjectPath => isOneOf(OBJECT_PATHS, p);

const INTERPOLATION: Record<GLTF.AnimationSamplerInterpolation, Interpolation> = { LINEAR: 'linear', STEP: 'step', CUBICSPLINE: 'cubic' };
const SAMPLER: Record<Interpolation, GLTF.AnimationSamplerInterpolation> = { linear: 'LINEAR', step: 'STEP', cubic: 'CUBICSPLINE' };

/** Keys from a sampler's times and values; empty where they do not fit together. Weights are numbers in a row, each key's of every target */
function keysOf(input: Accessor, output: Accessor, interpolation: Interpolation, path: ObjectPath): Key[] {
  const n = input.getCount();
  const cubic = interpolation === 'cubic';
  const wide = path === 'weights' ? output.getCount() / (cubic ? n * 3 : n) : 1;
  if (!Number.isInteger(wide) || wide < 1 || output.getCount() !== (cubic ? n * 3 : n) * wide) return [];
  const element = (a: Accessor, i: number): number[] => (path === 'weights' ? Array.from({ length: wide }, (_, k) => a.getElement(i * wide + k, [])[0] ?? 0) : a.getElement(i, []));
  const keys: Key[] = [];
  for (let i = 0; i < n; i++) {
    const time = input.getScalar(i);
    if (!Number.isFinite(time) || (keys.length > 0 && time <= (keys[keys.length - 1]?.time ?? 0))) continue;
    keys.push(cubic ? { time, value: element(output, i * 3 + 1), tangents: { in: element(output, i * 3), out: element(output, i * 3 + 2) } } : { time, value: element(output, i) });
  }
  return keys;
}

function cameraTrackOf(path: CameraPath, v: unknown): Track | undefined {
  const fields = fieldsOf(v);
  const interpolation = fields.interpolation === 'step' ? 'step' : 'linear';
  const width = path === 'position' || path === 'target' ? 3 : 1;
  const keys: Key[] = [];
  for (const item of listOf(fields.keys)) {
    const k = fieldsOf(item);
    const time = finiteOf(k.time);
    const raw = typeof k.value === 'number' ? [k.value] : listOf(k.value).map(finiteOf);
    const value = raw.filter((x): x is number => x !== undefined);
    if (time === undefined || time < 0 || value.length !== width || (keys.length > 0 && time <= (keys[keys.length - 1]?.time ?? 0))) continue;
    keys.push({ time, value });
  }
  return keys.length > 0 ? { target: { camera: path }, interpolation, keys } : undefined;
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

/** A camera node's own motion as position and target keys, the target `reach` ahead along its view */
function cameraFromNode(node: Node, tracks: Partial<Record<'translation' | 'rotation', Track>>, reach: number): Track[] {
  const times = [...new Set(Object.values(tracks).flatMap((t) => t.keys.map((k) => k.time)))].sort((a, b) => a - b);
  if (times.length === 0) return [];
  const position: Key[] = [];
  const target: Key[] = [];
  for (const time of times) {
    const p = tracks.translation ? valueAt(tracks.translation, time) : node.getTranslation();
    const q = tracks.rotation ? valueAt(tracks.rotation, time) : node.getRotation();
    const forward = rotate(q, [0, 0, -1]);
    position.push({ time, value: p });
    target.push({ time, value: p.map((v, i) => v + (forward[i] ?? 0) * reach) });
  }
  return [
    { target: { camera: 'position' }, interpolation: 'linear', keys: position },
    { target: { camera: 'target' }, interpolation: 'linear', keys: target }
  ];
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
      const interpolation = INTERPOLATION[sampler.getInterpolation()];
      const keys = node && isObjectPath(path) ? keysOf(input, output, interpolation, path) : [];
      const object = node ? reading.objectOf(node) : undefined;
      if (object && isObjectPath(path) && keys.length > 0) tracks.push({ target: { object, path }, interpolation, keys });
      // Read as the motion of a node with no id: only valueAt reads these, which turns a rotation by the shortest turn
      else if (node && node === reading.camera?.node && (path === 'translation' || path === 'rotation') && keys.length > 0) cameraNode[path] = { target: { object: '', path }, interpolation, keys };
      else {
        const at = pointed(channel);
        const of = node ?? at?.of;
        others.push({ of: of?.getName() ?? '', path: at?.path || String(path ?? ''), interpolation, times: Array.from({ length: input.getCount() }, (_, i) => input.getScalar(i)) });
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
    else others.push(...Object.entries(cameraNode).map(([path, t]) => ({ of: reading.camera?.node.getName() ?? '', path, interpolation: t.interpolation, times: t.keys.map((k) => k.time) })));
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
    const channel = (node: Node, path: ObjectPath, track: Pick<Track, 'interpolation' | 'keys'>) => {
      const values = track.keys.flatMap((k) => (track.interpolation === 'cubic' ? [...(k.tangents?.in ?? k.value.map(() => 0)), ...k.value, ...(k.tangents?.out ?? k.value.map(() => 0))] : [...k.value]));
      const sampler = doc
        .createAnimationSampler()
        .setInput(accessor(track.keys.map((k) => k.time), 'SCALAR'))
        .setOutput(accessor(values, path === 'rotation' ? 'VEC4' : path === 'weights' ? 'SCALAR' : 'VEC3'))
        .setInterpolation(SAMPLER[track.interpolation]);
      animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
    };
    const camera: Record<string, unknown> = {};
    for (const track of clip.tracks) {
      const { target } = track;
      if (track.keys.length === 0) continue;
      if (isObjectTarget(target)) {
        const node = writing.nodeOf(target.object);
        if (node) channel(node, target.path, track);
        continue;
      }
      const scalar = target.camera !== 'position' && target.camera !== 'target';
      // A curve's tangents are this editor's own: its camera keys go as straight lines
      camera[target.camera] = { interpolation: track.interpolation === 'step' ? 'step' : 'linear', keys: track.keys.map((k) => ({ time: k.time, value: scalar ? (k.value[0] ?? 0) : [...k.value] })) };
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
      channel(shot.node, 'translation', { interpolation: 'linear', keys: keys.map((k) => ({ time: k.time, value: k.translation })) });
      channel(shot.node, 'rotation', { interpolation: 'linear', keys: keys.map((k) => ({ time: k.time, value: k.rotation })) });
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
