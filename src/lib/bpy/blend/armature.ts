// Armatures: their bones, one inside the other as they hang together, and how an object poses them
import { at, boneLength, INHERITED, childrenOf, invert, mul, newBone, parentOf, posedMatrix, restMatrix, transformPoint, type Armature, type Bone, type Mat4, type Obj, type PoseBone, type Vec3 } from './core';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const CONNECTED = 16;
const SELECTED = 64;
const AXES = ['x', 'y', 'z'] as const;
/** A matrix as Blender keeps it: its columns one after another */
export const columns = (m: Mat4): number[] => [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => at(m, r * 4 + c)));
export const fromColumns = (v: number[]): Mat4 => {
  const m = (r: number, c: number) => at(v, c * 4 + r);
  return [m(0, 0), m(0, 1), m(0, 2), m(0, 3), m(1, 0), m(1, 1), m(1, 2), m(1, 3), m(2, 0), m(2, 1), m(2, 2), m(2, 3), m(3, 0), m(3, 1), m(3, 2), m(3, 3)];
};
const turn = (m: Mat4): number[] => [0, 1, 2].flatMap((c) => [0, 1, 2].map((r) => at(m, r * 4 + c)));

export function writeArmature(w: BlendWriter, a: Armature, id: Fields): Rec {
  const level = (under: Bone | undefined): Fields => {
    const bones = a.bones.filter((b) => b.parent === (under?.id ?? 0));
    return w.list(bones.map((b) => {
      const rest = restMatrix(b);
      // A bone's own numbers are told from its parent's end, along its parent
      const from = under && mul(invert(restMatrix(under)), rest);
      const local = (p: Vec3): Vec3 => {
        if (!under) return p;
        const [x, y, z] = transformPoint(invert(restMatrix(under)), p);
        return [x, y - boneLength(under), z];
      };
      const rec = w.one('Bone', {
        name: b.name, parent: w.of(under), head: local(b.head), tail: local(b.tail), arm_head: b.head, arm_tail: b.tail, arm_mat: columns(rest), bone_mat: turn(from ?? rest), roll: b.roll, arm_roll: b.roll, length: boneLength(b),
        childbase: childrenOf(a.bones, b).length ? level(b) : {}
      });
      setProps([rec], rnaPlaces('Bone'), [['use_deform', b.deform], ['head_radius', b.headRadius], ['tail_radius', b.tailRadius], ['envelope_distance', b.envelopeDistance], ['envelope_weight', b.envelopeWeight],
        ['use_inherit_rotation', b.inheritRotation], ['inherit_scale', b.inheritScale], ['use_local_location', b.localLocation]]);
      return rec.set({ flag: b.connect ? rec.num('flag') | CONNECTED : rec.num('flag') });
    }), bones.map((b) => w.of(b)));
  };
  const rec = w.one('bArmature', { id, bonebase: level(undefined) });
  setProps([rec], rnaPlaces('Armature'), [['pose_position', a.posePosition], ['display_type', a.displayType]]);
  return rec;
}

/** How an object poses its armature: every bone, at rest or not. constraints: the list of each bone's */
export function writePose(w: BlendWriter, o: Obj, a: Armature, constraints: (bone: Bone) => Fields): bigint {
  const place = a.bones.map(() => w.address());
  const placeOf = (b: Bone | undefined) => (b ? (place[a.bones.indexOf(b)] ?? 0n) : 0n);
  const chans = a.bones.map((b) => {
    const p = o.pose.find((x) => x.bone === b.id);
    const world = posedMatrix(a, o.pose, b);
    const rec = w.one('bPoseChannel', {
      name: b.name, flag: p?.select ? SELECTED : 0, parent: placeOf(parentOf(a.bones, b)), constraints: constraints(b), pose_mat: columns(world), pose_head: transformPoint(world, [0, 0, 0]), pose_tail: transformPoint(world, [0, boneLength(b), 0])
    });
    if (p) setProps([rec], rnaPlaces('PoseBone'), poseProps(p));
    return p ? rec.set(axisAngle(p)) : rec;
  });
  return w.data('bPose', { chanbase: w.list(chans, place) });
}
const axisAngle = ({ rotationAxisAngle: [angle, ...axis] }: Pick<PoseBone, 'rotationAxisAngle'>): Fields => ({ rotAxis: axis, rotAngle: angle });
const poseProps = (p: PoseBone): [string, unknown][] => [
  ['location', p.location], ['rotation_mode', p.rotationMode], ['rotation_euler', p.rotationEuler], ['rotation_quaternion', p.rotationQuaternion], ['scale', p.scale],
  ...(p.ik ? AXES.flatMap((x, i): [string, unknown][] => [[`lock_ik_${x}`, p.ik?.lock[i]], [`use_ik_limit_${x}`, p.ik?.limit[i]], [`ik_min_${x}`, p.ik?.min[i]], [`ik_max_${x}`, p.ik?.max[i]], [`ik_stiffness_${x}`, p.ik?.stiffness[i]]]) : []), ...(p.ik ? [['ik_stretch', p.ik.stretch] satisfies [string, unknown]] : [])
];

export function readArmature(r: Rec, a: Armature): void {
  const props = getProps([r], rnaPlaces('Armature'));
  a.posePosition = props.get('pose_position') === 'REST' ? 'REST' : 'POSE';
  a.displayType = String(props.get('display_type'));
  const level = (list: Rec[], parent: number) => {
    for (const b of list) {
      const p = getProps([b], rnaPlaces('Bone'));
      const bone: Bone = {
        ...newBone(++a.last, b.text('name')), parent, head: three(b, 'arm_head'), tail: three(b, 'arm_tail'), roll: b.num('arm_roll'), connect: (b.num('flag') & CONNECTED) !== 0, deform: p.get('use_deform') === true,
        headRadius: Number(p.get('head_radius')), tailRadius: Number(p.get('tail_radius')), envelopeDistance: Number(p.get('envelope_distance')), envelopeWeight: Number(p.get('envelope_weight')),
        inheritRotation: p.get('use_inherit_rotation') === true, inheritScale: INHERITED.find((x) => x === p.get('inherit_scale')) ?? 'FULL', localLocation: p.get('use_local_location') === true
      };
      a.bones.push(bone);
      level(b.list('childbase'), bone.id);
    }
  };
  level(r.list('bonebase'), 0);
}
export const three = (r: Rec, field: string): Vec3 => [r.num(field), r.num(field, 1), r.num(field, 2)];

export function readPose(pose: Rec, o: Obj, a: Armature, constraints: (list: Rec[], bone: number) => void): void {
  for (const c of pose.list('chanbase')) {
    const bone = a.bones.find((b) => b.name === c.text('name'));
    if (!bone) continue;
    const props = getProps([c], rnaPlaces('PoseBone'));
    const axes = <T>(name: string, of: (v: unknown) => T) => AXES.map((x) => of(props.get(name + x)));
    const ik = { lock: axes('lock_ik_', (v) => v === true), limit: axes('use_ik_limit_', (v) => v === true), min: axes('ik_min_', Number), max: axes('ik_max_', Number), stiffness: axes('ik_stiffness_', Number), stretch: Number(props.get('ik_stretch')) };
    const set = ik.lock.some(Boolean) || ik.limit.some(Boolean) || ik.stiffness.some(Boolean) || ik.stretch > 0;
    o.pose.push({
      bone: bone.id, ...(set && { ik }), select: (c.num('flag') & SELECTED) !== 0, location: three(c, 'loc'), rotationMode: String(props.get('rotation_mode')), rotationEuler: three(c, 'eul'), rotationQuaternion: [c.num('quat'), c.num('quat', 1), c.num('quat', 2), c.num('quat', 3)],
      rotationAxisAngle: [c.num('rotAngle'), ...three(c, 'rotAxis')], scale: three(c, 'size')
    });
    constraints(c.list('constraints'), bone.id);
  }
}
