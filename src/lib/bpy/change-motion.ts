// The movement another tool changed in the glTF of a blend, put into the blend's actions: a clip is the action of its
// name, and only the curves of what was changed are made anew. What glTF moves and a curve here cannot is told
import { assignAction, bagOf, curvesOf, lettersOf, newSlot, slotOf } from './animation';
import { parentOf as parentBone, poseOf, restMatrix } from './bones';
import { driversOf } from './drivers';
import { frameRange, settle } from './fcurve';
import { TO_BLENDER, TO_GLTF } from './gltf-skin';
import { arr, fingerprint, numOr, obj, type GltfFile, type Json } from './gltfread';
import { bonePath, shapePath } from './held';
import { intoScene, type Placing } from './import-animation';
import { UNCORRECT } from './importer';
import { at, f32, identity, invert, mul, quatToMat, slerp, type Quat } from './math';
import { newStrip, newTrack, playing, slotOfStrip, tracksOf } from './nla';
import { isPlain, turnTo, type Placed } from './placed';
import { Armature, Mesh, type Action, type Animated, type Blend, type FCurve, type Key, type Obj } from './scene';
import { parentMatrix } from './stands';
import { jointsOf, objectNodes, worldAbove, type Untaken } from './outside';

/** Something a clip moves: of a node, or what a pointer names; print: how it moves */
interface Channel {
  path: string;
  /** What it is of, by its name */
  name: string;
  node: number | undefined;
  sampler: Json;
  print: string;
}
interface Clip {
  name: string;
  channels: Map<string, Channel>;
  /** What the animation says beside its channels */
  extras: Json;
}

/** The thing a pointer starts at ('/materials/3/...'), and the way on from it */
function pointed(file: GltfFile, pointer: string): { name: string; rest: string } {
  let v: unknown = file.json;
  const parts = pointer.split('/').slice(1);
  for (const [i, p] of parts.entries()) {
    v = Array.isArray(v) ? v[Number(p)] : obj(v)[p];
    if (/^\d+$/.test(p)) return { name: String(obj(v).name), rest: [...parts.slice(0, i), ...parts.slice(i + 1)].join('/') };
  }
  return { name: pointer, rest: '' };
}

function clipsOf(file: GltfFile): Clip[] {
  const nodes = arr(file.json.nodes).map(obj);
  return arr(file.json.animations).map(obj).map((a) => {
    const samplers = arr(a.samplers).map(obj);
    const channels = new Map<string, Channel>();
    for (const c of arr(a.channels).map(obj)) {
      const target = obj(c.target);
      const sampler = samplers[numOr(c.sampler, -1)];
      if (!sampler) continue;
      const pointer = obj(obj(target.extensions).KHR_animation_pointer).pointer;
      const node = typeof target.node === 'number' ? target.node : undefined;
      const { name, rest } = typeof pointer === 'string' ? pointed(file, pointer) : { name: String(nodes[node ?? -1]?.name), rest: String(target.path) };
      const print = `${JSON.stringify(sampler.interpolation ?? 'LINEAR')} ${fingerprint([sampler.input, sampler.output].map((x) => file.accessorBytes(x)))}`;
      channels.set(`${rest} ${name}`, { path: rest, name, node: pointer === undefined ? node : undefined, sampler, print });
    }
    return { name: String(a.name), channels, extras: obj(a.extras) };
  });
}

/** Has the blend move as the glTF `now` does where it does not as `was` did; gives what is not taken */
export function takeMotion(blend: Blend, was: GltfFile, now: GltfFile): Untaken[] {
  const lost = new Set<string>();
  const [before, after] = [clipsOf(was), clipsOf(now)];
  const names = (clips: Clip[]) => new Set(clips.map((c) => c.name));
  const [had, has] = [names(before), names(after)];
  const actionOf = (name: string): Action | undefined => blend.actions.find((a) => a.name === name);
  // One that moves all as one that is gone did has a new name
  for (const c of before) {
    const to = has.has(c.name) ? undefined : after.find((x) => !had.has(x.name) && x.channels.size === c.channels.size && [...c.channels].every(([key, { print }]) => x.channels.get(key)?.print === print));
    const action = actionOf(c.name);
    if (!to || !action) continue;
    action.name = to.name;
    c.name = to.name;
    had.add(to.name);
  }
  for (const c of before) {
    if (after.some((x) => x.name === c.name)) continue;
    const action = actionOf(c.name);
    if (action) blend.remove(action);
    else for (const x of c.channels.values()) lost.add(x.name);
  }
  const mover = new Mover(blend, now);
  for (const clip of after) {
    const old = before.find((x) => x.name === clip.name);
    const changed = [...clip.channels].filter(([key, c]) => old?.channels.get(key)?.print !== c.print).map(([, c]) => c);
    const gone = [...(old?.channels ?? [])].filter(([key]) => !clip.channels.has(key)).map(([, c]) => c);
    // The camera's place and where it looks are its node's; the rest of what this app keeps beside the channels has no curve
    for (const [of, name, told] of [['camera', blend.scene.camera?.name ?? 'Camera', ['position', 'target']], ['sun', 'Sun', ['azimuth', 'elevation']]] as const) {
      const [a, b] = [obj(old?.extras[of]), obj(clip.extras[of])];
      if ([...Object.keys(a), ...Object.keys(b)].some((k) => !told.some((x) => x === k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]))) lost.add(name);
    }
    if (!changed.length && !gone.length) continue;
    const action = actionOf(clip.name);
    // As the exporter moves one that starts before 0
    const shift = Math.min(0, frameRange(action?.slots.flatMap((s) => s.curves ?? []) ?? [])[0]);
    for (const c of changed) if (!mover.move(clip.name, c, shift)) lost.add(c.name);
    for (const c of gone) if (!mover.still(clip.name, c)) lost.add(c.name);
  }
  return [...lost].map((name) => ({ what: 'motion', name }));
}

const PROPS = { translation: ['location'], rotation: ['rotation_euler', 'rotation_quaternion', 'rotation_axis_angle'], scale: ['scale'] } as const;
const isPlace = (path: string): path is keyof typeof PROPS => path in PROPS;
/** The keys of a channel as numbers: when, what, and for a cubic one how steep before and after */
interface Read {
  kind: 'STEP' | 'LINEAR' | 'CUBICSPLINE';
  times: number[];
  values: number[][];
  slopes: { in: number[]; out: number[] }[] | undefined;
}

class Mover {
  private readonly blend: Blend;
  private readonly file: GltfFile;
  private readonly objects: Map<string, Obj>;
  private readonly named: Map<string, number>;
  private readonly joints: ReturnType<typeof jointsOf>;
  private readonly fps: number;

  constructor(blend: Blend, file: GltfFile) {
    this.blend = blend;
    this.file = file;
    this.objects = new Map(blend.objects.map((o) => [o.name, o]));
    this.joints = jointsOf(file);
    this.named = objectNodes(file, this.joints).named;
    this.fps = blend.scene.fps / blend.scene.fpsBase;
  }

  /** What a channel moves here, and the start of its curves' paths; nothing where something beside curves moves it too, or it is none of the blend's */
  private aimOf(c: Channel): { o: Animated; within: string; place?: { of: Placed; by: Placing } } | undefined {
    const joint = c.node === undefined ? undefined : this.joints.get(c.node);
    const o = this.objects.get(joint?.rig ?? c.name);
    if (!o || (!joint && c.node !== undefined && this.named.get(c.name) !== c.node)) return undefined;
    if (c.path === 'weights') return o.data instanceof Mesh && !driversOf(o.data).length && !stacked(o.data) ? { o: o.data, within: '' } : undefined;
    if (!isPlace(c.path) || driversOf(o).length || stacked(o)) return undefined;
    if (joint) {
      const bone = o.data instanceof Armature ? o.data.bones.find((b) => b.name === joint.name) : undefined;
      if (!bone || !(o.data instanceof Armature) || o.constraints.some((x) => x.bone === bone.id)) return undefined;
      const parent = parentBone(o.data.bones, bone);
      const rest = parent ? mul(invert(restMatrix(parent)), restMatrix(bone)) : mul(TO_GLTF, restMatrix(bone));
      return { o, within: `${bonePath(bone.name)}.`, place: { of: poseOf(o.pose, bone.id), by: { o, bone: bone.name, before: invert(rest), after: identity() } } };
    }
    if (o.constraints.some((x) => x.bone === undefined) || !isPlain(o) || c.node === undefined) return undefined;
    // Blender's axes · where what it hangs on is · the node · glTF's axes, seen from what it hangs on here
    const under = mul(TO_BLENDER, worldAbove(this.file, c.node));
    const before = o.parent ? mul(invert(parentMatrix(o)), under) : under;
    return { o, within: '', place: { of: o, by: { o, before, after: o.type === 'CAMERA' || o.type === 'LIGHT' ? mul(TO_GLTF, UNCORRECT) : TO_GLTF } } };
  }

  move(clip: string, c: Channel, shift: number): boolean {
    const aim = this.aimOf(c);
    if (!aim) return false;
    const { o, within, place } = aim;
    const read = this.read(c.sampler);
    const frames = read.times.map((t) => frameOf(t * this.fps + shift));
    // Blender plays the scene's frames
    const { scene } = this.blend;
    scene.frameEnd = Math.max(scene.frameEnd, Math.ceil(frames.at(-1) ?? 0));
    if (!place) {
      if (!(o instanceof Mesh)) return false;
      const mesh = arr(this.file.json.meshes)[numOr(obj(arr(this.file.json.nodes)[c.node ?? -1]).mesh, -1)];
      const targets = arr(obj(obj(mesh).extras).targetNames).map(String);
      if (targets.some((name) => !o.data.shapes.some((s) => s.name === name))) return false;
      const curves = this.curvesFor(clip, o);
      targets.forEach((name, i) => {
        const path = `${shapePath(name)}.value`;
        const flat = read.values.every((v) => v[i] === read.values[0]?.[i]);
        if (flat && !curves.some((x) => x.path === path)) return;
        drop(curves, [path]);
        put(curves, path, 0, keysOf(read, frames, i, this.fps));
      });
      return true;
    }
    if (!isPlace(c.path)) return false;
    const curves = this.curvesFor(clip, o);
    drop(curves, PROPS[c.path].map((p) => within + p));
    const { of, by } = place;
    if (c.path === 'rotation' && of.rotationMode !== 'QUATERNION') {
      this.turn(curves, within, of, by, read, shift);
      return true;
    }
    const to = intoScene(c.path, by);
    const values = read.values.map(to);
    // How steep it is there, from the values just beside: what turns or stretches a place does so evenly
    const slope = (k: number, side: 'in' | 'out') => {
      const [v, m] = [read.values[k] ?? [], read.slopes?.[k]?.[side] ?? []];
      const [p, q] = [1, -1].map((s) => to(v.map((x, i) => x + s * STEP * at(m, i))));
      return (p ?? []).map((x, i) => (x - at(q ?? [], i)) / (2 * STEP));
    };
    const slopes = read.slopes?.map((_, k) => ({ in: slope(k, 'in'), out: slope(k, 'out') }));
    if (c.path === 'rotation') {
      // The short way from key to key
      values.forEach((q, k) => {
        if (k === 0 || q.reduce((sum, x, i) => sum + x * at(values[k - 1] ?? [], i), 0) >= 0) return;
        values[k] = q.map((x) => -x);
        const s = slopes?.[k];
        if (s) Object.assign(s, { in: s.in.map((x) => -x), out: s.out.map((x) => -x) });
      });
    }
    const [prop] = c.path === 'rotation' ? ['rotation_quaternion'] : PROPS[c.path];
    (values[0] ?? []).forEach((_, i) => put(curves, within + prop, i, keysOf({ ...read, values, slopes }, frames, i, this.fps)));
    return true;
  }

  /** What is no longer moved stays as it is */
  still(clip: string, c: Channel): boolean {
    const aim = this.aimOf(c);
    if (!aim) return !this.objects.has(c.name) && c.node !== undefined;
    const curves = this.slotFor(clip, aim.o)?.curves;
    if (!curves) return false;
    drop(curves, isPlace(c.path) ? PROPS[c.path].map((p) => aim.within + p) : aim.o instanceof Mesh ? aim.o.data.shapes.map((s) => `${shapePath(s.name)}.value`) : []);
    return true;
  }

  /** Angles go no straight way from one turn to another: a key at each frame */
  private turn(curves: FCurve[], within: string, of: Placed, by: Placing, read: Read, shift: number): void {
    const to = intoScene('rotation', by);
    const [first = 0, last = 0] = [read.times[0], read.times.at(-1)].map((t) => frameOf((t ?? 0) * this.fps + shift));
    const every = read.kind === 'STEP' ? read.times.map((t) => frameOf(t * this.fps + shift)) : Array.from({ length: Math.ceil(last - first) + 1 }, (_, i) => Math.min(first + i, last));
    const scratch: Placed = { ...of };
    const prop = of.rotationMode === 'AXIS_ANGLE' ? 'rotation_axis_angle' : 'rotation_euler';
    const values = every.map((frame, k) => {
      const [w, x, y, z] = to(read.kind === 'STEP' ? (read.values[k] ?? []) : turnedAt(read, (frame - shift) / this.fps));
      turnTo(scratch, quatToMat([w ?? 1, x ?? 0, y ?? 0, z ?? 0]));
      return [...(prop === 'rotation_euler' ? scratch.rotationEuler : scratch.rotationAxisAngle)];
    });
    const kind = read.kind === 'STEP' ? 'STEP' : 'LINEAR';
    (values[0] ?? []).forEach((_, i) => put(curves, within + prop, i, keysOf({ kind, times: [], values, slopes: undefined }, every, i, this.fps)));
  }

  private read({ input, output, interpolation }: Json): Read {
    const times = Array.from(this.file.accessor(input).v);
    const { v } = this.file.accessor(output);
    const kind = interpolation === 'STEP' || interpolation === 'CUBICSPLINE' ? interpolation : 'LINEAR';
    const width = v.length / times.length / (kind === 'CUBICSPLINE' ? 3 : 1);
    const part = (k: number, nth: number) => Array.from({ length: width }, (_, i) => at(v, (kind === 'CUBICSPLINE' ? k * 3 + nth : k) * width + i));
    return { kind, times, values: times.map((_, k) => part(k, 1)), slopes: kind === 'CUBICSPLINE' ? times.map((_, k) => ({ in: part(k, 0), out: part(k, 2) })) : undefined };
  }

  /** The slot a clip moves something from */
  private slotFor(clip: string, o: Animated) {
    if (o.animation?.action?.name === clip) return slotOf(o);
    const strip = tracksOf(o).flatMap((t) => t.strips).find((s) => s.action?.name === clip);
    return strip && slotOfStrip(strip);
  }
  /** Its curves, made where there are none: the action it runs, or one more in a track that is not played, as Blender's importer does */
  private curvesFor(clip: string, o: Animated): FCurve[] {
    const action = this.blend.actions.find((a) => a.name === clip) ?? this.blend.newAction(clip);
    const have = this.slotFor(clip, o);
    if (have) return bagOf(action, have);
    const slot = newSlot(action, o instanceof Mesh ? o.keyName : o.name, lettersOf(o));
    if (!o.animation?.action || !curvesOf(o).length) {
      assignAction(o, action);
      o.animation = { ...o.animation, action, slot: slot.handle, last: slot.name };
    } else {
      const track = Object.assign(newTrack(o), { name: action.name, mute: true, lock: true });
      newStrip(o, track, action.name, 1, action, slot);
    }
    return bagOf(action, slot);
  }
}

const STEP = 1e-3;
/** Whether tracks play under its action */
const stacked = (o: Animated): boolean => !!o.animation && playing(o.animation).tracks.length > 0;
/** Seconds are not quite the frames they were made of */
const frameOf = (x: number): number => f32(Math.abs(x - Math.round(x)) < 1e-3 ? Math.round(x) : x);

function drop(curves: FCurve[], paths: string[]): void {
  curves.splice(0, curves.length, ...curves.filter((c) => !paths.includes(c.path)));
}
function put(curves: FCurve[], path: string, index: number, keys: Key[]): void {
  const curve: FCurve = { path, index, keys };
  settle(curve);
  curves.push(curve);
}
/** One number of the keys; a cubic one has its handles a third of the way to the next key, where glTF's curve and Blender's are the same */
function keysOf(read: Read, frames: number[], i: number, fps: number): Key[] {
  return frames.map((frame, k): Key => {
    const key = { frame, value: f32(at(read.values[k] ?? [], i)) };
    const s = read.slopes?.[k];
    if (!s) return { ...key, interpolation: read.kind === 'STEP' ? 'CONSTANT' : 'LINEAR' };
    const [to, from] = [(frames[k + 1] ?? frame) - frame, frame - (frames[k - 1] ?? frame)];
    return { ...key, interpolation: 'BEZIER', left: 'FREE', right: 'FREE', at: { left: [-from / 3, (-from / 3 / fps) * at(s.in, i)], right: [to / 3, (to / 3 / fps) * at(s.out, i)] } };
  });
}
/** The turn at a time, as glTF goes from key to key */
function turnedAt({ kind, times, values, slopes }: Read, time: number): number[] {
  const k = Math.max(0, times.findLastIndex((t) => t <= time + 1e-6));
  const [p, q] = [values[k] ?? [], values[k + 1]];
  const [from, to] = [times[k] ?? 0, times[k + 1]];
  if (!q || to === undefined || time <= from) return p;
  const u = Math.min(1, (time - from) / (to - from));
  const quat = (v: number[]): Quat => [at(v, 3), at(v, 0), at(v, 1), at(v, 2)];
  if (kind === 'LINEAR') {
    const [w, x, y, z] = slerp(quat(p), quat(q), u);
    return [x, y, z, w];
  }
  const [m, n] = [slopes?.[k]?.out ?? [], slopes?.[k + 1]?.in ?? []];
  const v = p.map((a, i) => (2 * u ** 3 - 3 * u ** 2 + 1) * a + (u ** 3 - 2 * u ** 2 + u) * (to - from) * at(m, i) + (-2 * u ** 3 + 3 * u ** 2) * at(q, i) + (u ** 3 - u ** 2) * (to - from) * at(n, i));
  const size = Math.hypot(...v) || 1;
  return v.map((x) => x / size);
}
