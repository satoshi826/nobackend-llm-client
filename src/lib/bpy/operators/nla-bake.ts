// bpy.ops.nla.bake: what objects and posed bones do over the frames, whatever makes them do it, as keys of their own
import type { Session } from '../api';
import { animator, assignAction, ensureCurves } from '../animation';
import { poseMatrix, poseOf, type Bone } from '../bones';
import { insertKey } from '../fcurve';
import { bonePath, held } from '../held';
import { at, f32, identity, invert, matToEuler, mul, type Mat4, type Vec3 } from '../math';
import { objectsInMode, settleEdits } from '../mode';
import { compatibleEuler, placeAt, rotationOf, withoutDelta, type Delta, type Placed } from '../placed';
import { Armature, BpyError, type FCurve, type Obj } from '../scene';
import { atOnce, posedAt, posedFrom, worldOf } from '../stands';
import type { OpArgs } from './args';
import { CANCELLED, FINISHED, type OpFn } from './operator';

const CHANNELS = ['LOCATION', 'ROTATION', 'SCALE', 'BBONE', 'PROPS'] as const;
type Channel = (typeof CHANNELS)[number];

/** A bone's, or an object's, which may have more on top of it */
type Place = Placed | (Placed & Delta);

/** An object or a posed bone, and where it is told to stand at the frame of now */
interface Baked {
  o: Obj;
  bone?: Bone;
  /** What has the place: the object, or its pose of the bone */
  placed: Place;
  path: string;
  matrix: () => Mat4;
  keys: { frame: number; place: Placed; props: { path: string; values: number[] }[] }[];
}

/** The place of a matrix in the kind of turn something uses, next to the place it had a frame before */
function placeNext(from: Place, m: Mat4, last: Placed | undefined): Placed {
  const p = { ...from, rotationEuler: [0, 0, 0] satisfies Vec3 };
  placeAt(p, m);
  if ('deltaScale' in p) withoutDelta(p);
  const { location, scale, rotationMode, rotationEuler, rotationQuaternion, rotationAxisAngle } = p;
  const place: Placed = { location, scale, rotationMode, rotationEuler, rotationQuaternion, rotationAxisAngle };
  if (!last) return place;
  if (rotationMode === 'QUATERNION') {
    const [w, x, y, z] = rotationQuaternion;
    if (rotationQuaternion.reduce((sum, v, i) => sum + v * at(last.rotationQuaternion, i), 0) < 0) place.rotationQuaternion = [-w, -x, -y, -z];
  } else if (rotationMode !== 'AXIS_ANGLE') {
    // Two rows of angles make the same turn: the one that is nearer
    const angles = matToEuler(rotationOf(p), rotationMode);
    const middle = 'XYZ'.indexOf(rotationMode.charAt(1));
    const turned = (x: number, i: number): number => (i === middle ? Math.PI - x : x + Math.PI);
    const [one, other] = [angles, [turned(angles[0], 0), turned(angles[1], 1), turned(angles[2], 2)] satisfies Vec3].map((e) => compatibleEuler(e, last.rotationEuler));
    const far = (e: Vec3 | undefined): number => (e ?? []).reduce((sum, x, i) => sum + Math.abs(x - at(last.rotationEuler, i)), 0);
    place.rotationEuler = (far(one) > far(other) ? other : one) ?? angles;
  }
  return place;
}

/** What is baked: with POSE and only what is selected, the rigs of the selected bones; else the selected objects, their bones only where all are rigs */
function chosen(s: Session, types: Set<string>, onlySelected: boolean): { o: Obj; bones: Bone[] }[] {
  const { blend } = s;
  const pose = types.has('POSE');
  const posing = blend.mode === 'POSE' ? objectsInMode(blend) : [];
  const bonesOf = (o: Obj): Bone[] => (o.data instanceof Armature ? o.data.bones : []);
  if (pose && onlySelected) return posing.map((o) => ({ o, bones: bonesOf(o).filter((b) => poseOf(o.pose, b.id).select) })).filter(({ bones }) => bones.length);
  const selected = blend.selectedObjects();
  const rigs = selected.filter((o) => o.data instanceof Armature);
  if (!types.has('OBJECT')) return pose ? (posing.length ? posing : rigs).map((o) => ({ o, bones: bonesOf(o) })) : [];
  return selected.map((o) => ({ o, bones: pose && rigs.length === selected.length ? bonesOf(o) : [] }));
}

/** Where an object is told to stand. As in Blender, the inverse kept of a parent, and the bone it is on, count only by what they make of its place in the world */
function toldPlace(o: Obj, visual: boolean, free: boolean): Mat4 {
  const parent = o.parent ? worldOf(o.parent) : identity();
  if (visual) return free ? worldOf(o) : mul(invert(parent), worldOf(o));
  return free ? mul(parent, o.matrixBasis) : o.matrixBasis;
}

const TURNS: Record<string, 'rotationQuaternion' | 'rotationAxisAngle' | undefined> = { QUATERNION: 'rotationQuaternion', AXIS_ANGLE: 'rotationAxisAngle' };
const PATHS = { rotationQuaternion: 'rotation_quaternion', rotationAxisAngle: 'rotation_axis_angle', rotationEuler: 'rotation_euler' } as const;

/** Puts what was read at each frame into curves, in place of the keys at those frames */
function write(curves: FCurve[], { o, path, placed, keys }: Baked, channels: Set<Channel>): void {
  const put = (name: string, rows: { frame: number; values: readonly number[] }[], linear: boolean): void => rows[0]?.values.forEach((_, index) => {
    let curve = curves.find((c) => c.path === name && c.index === index);
    const whole = held(o, name)?.whole;
    if (!curve) curves.push((curve = { path: name, index, keys: [], ...(whole && { whole }) }));
    for (const { frame, values } of rows) {
      const value = at(values, index);
      const last = curve.keys.at(-1);
      if (linear && (!last || last.frame < frame)) curve.keys.push({ frame, value: f32(value), interpolation: 'LINEAR' });
      else Object.assign(insertKey(curve, frame, value), linear && { interpolation: 'LINEAR' });
    }
  });
  const places = (of: (p: Placed) => readonly number[]) => keys.map(({ frame, place }) => ({ frame, values: of(place) }));
  for (const [i, p] of (keys[0]?.props ?? []).entries()) put(p.path, keys.map(({ frame, props }) => ({ frame, values: props[i]?.values ?? p.values })), false);
  const turn = TURNS[placed.rotationMode] ?? 'rotationEuler';
  if (channels.has('LOCATION')) put(`${path}location`, places((p) => p.location), true);
  if (channels.has('ROTATION')) put(path + PATHS[turn], places((p) => p[turn]), true);
  if (channels.has('SCALE')) put(`${path}scale`, places((p) => p.scale), true);
}

function bakeAction(s: Session, a: OpArgs): string[] {
  const [start, end, step] = [a.int('frame_start', 1, 0, 300000), a.int('frame_end', 250, 1, 300000), a.int('step', 1, 1, 120)];
  const types = a.kw.bake_types === undefined ? new Set(['POSE']) : a.flags('bake_types', ['POSE', 'OBJECT']);
  const channels = a.kw.channel_types === undefined ? new Set(CHANNELS) : a.flags('channel_types', CHANNELS);
  const [visual, unbound, free, over] = [a.bool('visual_keying', false), a.bool('clear_constraints', false), a.bool('clear_parents', false), a.bool('use_current_action', false)];
  a.onlyDefault('clean_curves', false, 'It would take out keys the others make up for: leave them, or bake with a larger step.');
  const all = chosen(s, types, a.bool('only_selected', true));
  a.done();
  if (!all.length) {
    s.messages.push('Info: Nothing to bake');
    return CANCELLED;
  }
  if (end < start) throw new BpyError('RuntimeError', `Error: nla.bake has no frame from frame_start=${start} to frame_end=${end}`);
  const { blend } = s;
  settleEdits(blend);
  const objects = types.has('OBJECT');
  const baked = all.map(({ o, bones }) => ({ o, parts: [
    ...bones.map((bone): Baked => ({ o, bone, placed: poseOf(o.pose, bone.id), path: `${bonePath(bone.name)}.`, keys: [], matrix: () => {
      const rig = o.data;
      return visual && rig instanceof Armature ? posedFrom(o, rig, bone).into(posedAt(o, rig, bone)) : poseMatrix(poseOf(o.pose, bone.id), bone);
    } })),
    ...(objects ? [{ o, placed: o, path: '', keys: [], matrix: () => toldPlace(o, visual, free) } satisfies Baked] : [])
  ] }));
  const parts: Baked[] = baked.flatMap((x) => x.parts);
  const play = animator(blend, s.tellOnce);
  for (let frame = start; frame <= end; frame += step) {
    play(frame);
    atOnce(() => {
      for (const { o, bone, placed, matrix, keys } of parts) {
        const props = bone || !channels.has('PROPS') ? [] : [...o.props.keys()].flatMap((name) => {
          const path = `["${name.replace(/["\\]/g, '\\$&')}"]`;
          const values = held(o, path)?.get();
          return values ? [{ path, values }] : [];
        });
        keys.push({ frame, props, place: placeNext(placed, matrix(), keys.at(-1)?.place) });
      }
    });
  }
  for (const { o, parts: own } of baked) {
    if (!over || !o.animation?.action) assignAction(o, blend.newAction('Action'));
    if (o.animation?.over) delete o.animation.over.blend;
    const curves = ensureCurves(blend, o);
    for (const part of own) {
      write(curves, part, channels);
      // What gets no keys stays as the last frame had it
      const place = part.keys.at(-1)?.place;
      if (place) Object.assign(part.placed, place, place.rotationMode.length === 3 && { rotationEuler: matToEuler(rotationOf(place), place.rotationMode) });
    }
    if (unbound) o.constraints = o.constraints.filter((c) => !own.some(({ bone }) => bone?.id === c.bone));
    if (objects && free) {
      o.setParent(null);
      o.matrixParentInverse = identity();
    }
  }
  // Everything goes back to the frame of now, as the keys have it
  blend.stale = true;
  s.update();
  return FINISHED;
}

export const NLA_OPS: Record<string, OpFn> = { 'nla.bake': bakeAction };
