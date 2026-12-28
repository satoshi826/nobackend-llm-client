// The bones of an armature: where each stands at rest, where a pose puts it, and what editing one does to the others.
// A bone lies along the Y axis of its own space, its head at the origin
import { add, at, column, det3, dot, f32, f32v, fromColumns, identity, invert, length, mul, normalize, scale, scaling, sizes, sub, transformDir, transformPoint, translation, turnOf, UP, upright, type Mat4, type Space, type Vec3 } from './math';
import { placeOf, type Placed } from './placed';

/** A bone at rest, in its armature's space */
export interface Bone {
  /** Its own in the armature for good: what refers to it goes on doing so when it is renamed or moved in the list */
  id: number;
  name: string;
  /** The id of the bone it hangs on; 0: none */
  parent: number;
  head: Vec3;
  tail: Vec3;
  /** How far it is turned about its length */
  roll: number;
  /** Its head stays at the parent's tail */
  connect: boolean;
  /** Whether it moves the skin */
  deform: boolean;
  headRadius: number;
  tailRadius: number;
  envelopeDistance: number;
  envelopeWeight: number;
  /** What it takes from the bone it hangs on: its turn, and its size in one of Blender's ways */
  inheritRotation: boolean;
  inheritScale: Inherited;
  /** Its pose moves it along its own axes, not those of the bone it hangs on */
  localLocation: boolean;
}
export const INHERITED = ['FULL', 'FIX_SHEAR', 'ALIGNED', 'AVERAGE', 'NONE', 'NONE_LEGACY'] as const;
export type Inherited = (typeof INHERITED)[number];
/** How an object poses one of its armature's bones: its place beside its rest */
export interface PoseBone extends Placed {
  /** The bone's id */
  bone: number;
  /** What IK may do with it about each of its axes, once a script says so */
  ik?: { lock: boolean[]; limit: boolean[]; min: number[]; max: number[]; stiffness: number[]; stretch: number };
  select?: boolean;
}
/** An armature's bones as they are out of edit mode */
interface Skeleton {
  bones: Bone[];
  posePosition: 'POSE' | 'REST';
}

export const newBone = (id: number, name: string): Bone => ({ id, name, parent: 0, head: [0, 0, 0], tail: [0, 0, 0], roll: 0, connect: false, deform: true, headRadius: f32(0.1), tailRadius: f32(0.05), envelopeDistance: 0.25, envelopeWeight: 1, inheritRotation: true, inheritScale: 'FULL', localLocation: true });
/** A bone's pose in a list of them, made where there is none */
export function poseOf(pose: PoseBone[], bone: number): PoseBone {
  let p = pose.find((x) => x.bone === bone);
  if (!p) pose.push((p = atRest({ bone, rotationMode: 'QUATERNION' })));
  return p;
}
/** The pose of a bone that is not moved */
export const atRest = ({ bone, rotationMode, ik }: Pick<PoseBone, 'bone' | 'rotationMode' | 'ik'>): PoseBone => ({ bone, ...(ik && { ik }), location: [0, 0, 0], rotationMode, rotationEuler: [0, 0, 0], rotationQuaternion: [1, 0, 0, 0], rotationAxisAngle: [0, 0, 1, 0], scale: [1, 1, 1] });

export const boneLength = (b: Bone): number => length(sub(b.tail, b.head));
export const childrenOf = (bones: Bone[], b: Bone): Bone[] => bones.filter((x) => x.parent === b.id);
export const parentOf = (bones: Bone[], b: Bone): Bone | undefined => (b.parent ? bones.find((x) => x.id === b.parent) : undefined);

/** Nearer than this to straight back a direction counts as straight back */
const STRAIGHT_BACK = 0.00025;
/** The rotation that lays Y along a direction by the shortest way, then turns about it */
function along(dir: Vec3, roll: number): Mat4 {
  const [x, y, z] = normalize(dir);
  // Straight back there is no shortest way: Blender turns about Z
  const back = y < 0 && Math.hypot(x, z) < STRAIGHT_BACK;
  const k = 1 / (1 + y);
  const turn: Mat4 = back ? [-1, x, 0, 0, 0, y, 0, 0, 0, z, 1, 0, 0, 0, 0, 1] : [1 - x * x * k, x, -x * z * k, 0, -x, y, -z, 0, -x * z * k, z, 1 - z * z * k, 0, 0, 0, 0, 1];
  const [c, s] = [Math.cos(roll), Math.sin(roll)];
  return mul(turn, [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]);
}

/** Where a bone stands at rest, in the armature's space */
export const restMatrix = (b: Bone): Mat4 => mul(translation(b.head), along(sub(b.tail, b.head), b.roll));

/** A matrix made of at right angles as far as Y may stay as it is: how long its other axes are then, for the same volume */
function squared(m: Mat4): Vec3 {
  const straight = upright(m);
  const along = (k: number): number => Math.abs(dot(column(straight, k), column(m, k)));
  const [x, y, z] = [along(0), along(1), along(2)];
  const by = Math.sqrt(Math.abs(det3(m)) / (x * y * z)) || 0;
  return [x * by, y, z * by];
}

/** Hangs a bone on its parent as that is posed: the space its pose is told in */
export function hangOf(bones: Bone[], b: Bone, parentAt: Mat4 | undefined): Space {
  const rest = restMatrix(b);
  const parent = parentOf(bones, b);
  if (!parent || !parentAt) return spaceOf(rest, identity(), b.localLocation ? rest : identity(), column(rest, 3));
  const beside = mul(invert(restMatrix(parent)), rest);
  const full = mul(parentAt, beside);
  const volume = Math.abs(det3(parentAt));
  // Without the parent's turn its size is as if it stood at rest, where it is not sheared
  const from = b.inheritRotation ? parentAt : mul(turnOf(restMatrix(parent)), scaling(sizes(parentAt)));
  const same = Math.cbrt(volume / Math.abs(det3(from))) || 0;
  const straight = mul(upright(from), turnOf(beside));
  // The turn, with sizes along the bone's axes at rest, and sizes along those it has once the pose turns it
  const made: Record<Inherited, () => [Mat4, Mat4?]> = {
    FULL: () => [mul(from, beside)],
    FIX_SHEAR: () => [mul(upright(mul(from, beside)), scaling(scale(squared(mul(from, beside)), same)))],
    ALIGNED: () => [straight, scaling(scale(squared(from), same))],
    AVERAGE: () => [mul(straight, scaling(scale([1, 1, 1], Math.cbrt(volume))))],
    NONE: () => [straight],
    NONE_LEGACY: () => [mul(turnOf(from), turnOf(beside))]
  };
  const [turn, size = identity()] = made[b.inheritScale]();
  return spaceOf(turn, size, b.localLocation ? full : parentAt, column(full, 3));
}
/** A space whose turn and size are told by one matrix, with sizes after the pose's own, and whose places by another, from a head */
function spaceOf(turn: Mat4, size: Mat4, place: Mat4, head: Vec3): Space {
  const shaped = (m: Mat4, to: Vec3): Mat4 => fromColumns(column(m, 0), column(m, 1), column(m, 2), to);
  const from = shaped(turn, [0, 0, 0]);
  const out = (local: Mat4): Mat4 => shaped(mul(mul(from, shaped(local, [0, 0, 0])), size), add(head, transformDir(place, column(local, 3))));
  return {
    at: out(identity()),
    out,
    into: (world) => shaped(mul(mul(invert(from), shaped(world, [0, 0, 0])), invert(size)), transformDir(invert(shaped(place, [0, 0, 0])), sub(column(world, 3), head)))
  };
}

/** Where a pose alone puts a bone, in the armature's space: stands.ts has it with its constraints */
export function posedMatrix(a: Skeleton, pose: PoseBone[], b: Bone): Mat4 {
  const p = a.posePosition === 'REST' ? undefined : pose.find((x) => x.bone === b.id);
  const parent = parentOf(a.bones, b);
  const from = hangOf(a.bones, b, parent && posedMatrix(a, pose, parent));
  return p ? from.out(poseMatrix(p, b)) : from.at;
}
/** A bone's pose beside its rest: one that is connected does not leave its parent's tail */
export const poseMatrix = (p: PoseBone, b: Bone): Mat4 => placeOf(b.connect ? { ...p, location: [0, 0, 0] } : p);

// Editing --------------------------------------------------------------------------------------------------------------

/** A bone shorter than this gets a length, and which */
const [NO_LENGTH, SHORTEST] = [1e-6, 2e-6];
/** The bones as they are once edited: one before those that hang on it, and none without a length */
export function settled(bones: Bone[], under = 0): Bone[] {
  return bones
    .filter((b) => b.parent === under)
    .flatMap((b) => {
      const way = boneLength(b) ? normalize(sub(b.tail, b.head)) : UP;
      return [{ ...b, head: [...b.head], tail: f32v<Vec3>(boneLength(b) < NO_LENGTH ? add(b.head, scale(way, SHORTEST)) : [...b.tail]) }, ...settled(bones, b.id)];
    });
}
/** Takes a bone away; those that hung on it hang on what it hung on */
export function removeBone(bones: Bone[], b: Bone): Bone[] {
  for (const c of childrenOf(bones, b)) {
    c.parent = b.parent;
    c.connect = false;
  }
  return bones.filter((x) => x !== b);
}

/** Moves a bone's head, and the parent's tail with it when they are connected */
export function setHead(bones: Bone[], b: Bone, head: Vec3): void {
  const parent = b.connect ? parentOf(bones, b) : undefined;
  if (parent) setTail(bones, parent, head);
  b.head = f32v([...head]);
}
/** Moves a bone's tail, and the heads that are connected to it */
export function setTail(bones: Bone[], b: Bone, tail: Vec3): void {
  b.tail = f32v([...tail]);
  for (const c of childrenOf(bones, b)) if (c.connect) c.head = [...b.tail];
}
export function setParent(bones: Bone[], b: Bone, parent: Bone | null): void {
  // Blender takes no notice of a bone hung on itself or on one below it
  for (let x = parent ?? undefined; x; x = parentOf(bones, x)) if (x === b) return;
  b.parent = parent?.id ?? 0;
  setConnect(bones, b, b.connect && parent !== null);
}
export function setConnect(bones: Bone[], b: Bone, connect: boolean): void {
  b.connect = connect;
  const parent = parentOf(bones, b);
  if (connect && parent) b.head = [...parent.tail];
}

/** Turns a bone so that its Z axis points as near to a direction as it can */
export function alignRoll(b: Bone, to: Vec3): void {
  const flat = along(sub(b.tail, b.head), 0);
  const [x, , z] = transformDir(invert(flat), normalize(to));
  if (Math.hypot(x, z) > 1e-6) b.roll = f32(Math.atan2(x, z));
}
/** Lays a bone along the Y axis of a matrix from its origin, as long as it was; those connected to it stay, as in Blender */
export function layAlong(b: Bone, m: Mat4): void {
  const size = boneLength(b);
  b.head = f32v([at(m, 3), at(m, 7), at(m, 11)]);
  b.tail = f32v(add(b.head, scale(normalize([at(m, 1), at(m, 5), at(m, 9)]), size)));
  alignRoll(b, [at(m, 2), at(m, 6), at(m, 10)]);
}
/** Moves a bone by a matrix, its size and its Z axis with it unless told not to; those connected to it stay, as in Blender */
export function moveBone(b: Bone, m: Mat4, sizes: boolean, turns: boolean): void {
  const rest = restMatrix(b);
  b.head = f32v(transformPoint(m, b.head));
  b.tail = f32v(transformPoint(m, b.tail));
  if (turns) alignRoll(b, transformDir(m, [at(rest, 2), at(rest, 6), at(rest, 10)]));
  if (!sizes) return;
  const size = length(transformDir(m, normalize([1, 1, 1])));
  b.headRadius = f32(b.headRadius * size);
  b.tailRadius = f32(b.tailRadius * size);
}
