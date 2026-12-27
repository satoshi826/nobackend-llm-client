// The animations of a glTF as Blender's importer makes them: an action for each, with a slot for each object, armature
// and mesh it moves. Each has a muted NLA track for every one, and runs those of the first
import { animator, bagOf, lettersOf, newSlot } from './animation';
import { bonePath, shapePath } from './held';
import { settle } from './fcurve';
import { arr, numOr, obj, type GltfFile, type Json } from './gltfread';
import { at, decompose, f32, matToQuat, mul, mulQuat, scaling, transformPoint, type Mat4, type Quat, type Vec3 } from './math';
import { newStrip, newTrack } from './nla';
import { Mesh, type ActionSlot, type Animated, type Blend, type Interpolation, type Obj } from './scene';

/** What of the scene a node is: its place there is before · the node's matrix · after */
export interface Placing {
  o: Obj;
  /** The name of the bone, when it is one */
  bone?: string;
  before: Mat4;
  after: Mat4;
}

const AXES = { translation: ['location', 'VEC3'], rotation: ['rotation_quaternion', 'VEC4'], scale: ['scale', 'VEC3'] } as const;
const isAxis = (path: unknown): path is keyof typeof AXES => typeof path === 'string' && path in AXES;
const KINDS: Record<string, Interpolation | undefined> = { STEP: 'CONSTANT', CUBICSPLINE: 'BEZIER' };

/** placed: where nodes are in the scene; shown: the mesh of a node */
export function importAnimations(blend: Blend, file: GltfFile, placed: Map<number, Placing>, shown: Map<number, Mesh>, left: Set<string>): void {
  const nodes = arr(file.json.nodes).map(obj);
  const fps = blend.scene.fps / blend.scene.fpsBase;
  arr(file.json.animations).map(obj).forEach((json, nth) => {
    const moved = new Map<Animated, ActionSlot>();
    const action = blend.newAction(typeof json.name === 'string' ? json.name : `Anim_${nth}`);
    const samplers = arr(json.samplers).map(obj);
    const key = (o: Animated, name: string, path: string, index: number, times: ArrayLike<number>, kind: Interpolation, value: (key: number) => number) => {
      const slot = moved.get(o) ?? newSlot(action, name, lettersOf(o));
      moved.set(o, slot);
      const curves = bagOf(action, slot);
      // The first of two channels for the same is the one
      if (curves.some((c) => c.path === path && c.index === index)) return;
      const curve = { path, index, keys: Array.from(times, (t, k) => ({ frame: f32(t * fps), value: f32(value(k)), interpolation: kind, ...(kind === 'BEZIER' && { left: 'AUTO' as const, right: 'AUTO' as const }) })) };
      settle(curve);
      curves.push(curve);
    };
    const channel = (target: Json, sampler: Json) => {
      const node = numOr(target.node, -1);
      const { path } = target;
      const times = file.accessor(sampler.input).v;
      const { v } = file.accessor(sampler.output);
      const kind = KINDS[String(sampler.interpolation)] ?? 'LINEAR';
      // A cubic one has the slopes before and after each value, where Blender has its own
      const each = v.length / times.length;
      const width = kind === 'BEZIER' ? each / 3 : each;
      const read = (k: number, i: number): number => at(v, k * each + (kind === 'BEZIER' ? width : 0) + i);
      const mesh = shown.get(node);
      const { name } = nodes[node] ?? {};
      const called = typeof name === 'string' ? name : (mesh?.name ?? '');
      if (path === 'weights' && mesh) mesh.data.shapes.slice(1).forEach((shape, i) => key(mesh, called, `${shapePath(shape.name)}.value`, 0, times, kind, (k) => read(k, i)));
      const by = placed.get(node);
      if (!by || !isAxis(path)) return;
      const [prop] = AXES[path];
      const values = placedValues(path, by, times.length, read);
      for (let i = 0; i < width; i++) key(by.o, by.o.name, by.bone === undefined ? prop : `${bonePath(by.bone)}.${prop}`, i, times, kind, (k) => at(values[k] ?? [], i));
    };
    const channels = arr(json.channels).map(obj).map((c) => ({ target: obj(c.target), sampler: samplers[numOr(c.sampler, -1)] }));
    if (channels.some((c) => c.target.path === 'pointer')) left.add('animations of what is no place and no shape key');
    // Slots in the order of the nodes, a mesh's after its object's
    const order = ({ target: { node, path } }: { target: Json }): number => numOr(node, -1) + (path === 'weights' ? 0.5 : 0);
    for (const { target, sampler } of channels.sort((a, b) => order(a) - order(b))) if (sampler) channel(target, sampler);
    if (!moved.size) blend.remove(action);
    for (const [o, slot] of moved) {
      o.animation ??= { action: nth ? null : action, slot: nth ? 0 : slot.handle, last: slot.name, tracks: [] };
      const track = newTrack(o);
      Object.assign(track, { name: action.name, mute: true, lock: true });
      newStrip(o, track, action.name, 1, action, slot);
      // The first is the uppermost
      o.animation.tracks?.unshift(...o.animation.tracks.splice(-1));
    }
  });
  animator(blend)(blend.scene.frameCurrent + blend.scene.subframe);
}

/** The values of a channel as those of the object or the bone */
function placedValues(path: keyof typeof AXES, { before, after, bone }: Placing, count: number, read: (key: number, i: number) => number): number[][] {
  const [first, last] = [decompose(before).r, matToQuat(after)];
  // The short way from key to key, and for a bone from its rest to the first
  let was: Quat = bone === undefined ? [0, 0, 0, 0] : [1, 0, 0, 0];
  return Array.from({ length: count }, (_, k) => {
    const three: Vec3 = [read(k, 0), read(k, 1), read(k, 2)];
    if (path === 'translation') return transformPoint(before, three);
    if (path === 'scale') return decompose(mul(scaling(three), after)).s;
    let q = mulQuat(mulQuat(first, [read(k, 3), three[0], three[1], three[2]]), last);
    if (q.reduce((sum, x, i) => sum + x * at(was, i), 0) < 0) q = [-q[0], -q[1], -q[2], -q[3]];
    was = q;
    return q;
  });
}
