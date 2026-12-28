// The bones of an armature: where each stands at rest, where a pose puts it, and what editing one does to the others.
// A bone lies along the Y axis of its own space, its head at the origin
import { add, at, column, det3, dot, f32, f32v, fromColumns, identity, invert, length, mul, normalize, scale, scaling, sizes, sub, transformDir, transformPoint, translation, turnOf, upright, type Mat4, type Space, type Vec3 } from './math';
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

/** The rotation that lays Y along a direction by the shortest way, then turns about it */
function along(dir: Vec3, roll: number): Mat4 {
  const [x, y, z] = normalize(dir);
  // Straight back there is no shortest way: Blender turns about Z
  const back = y < 0 && Math.hypot(x, z) < 2.5e-4;
  const k = 1 / (1 + y);
  const turn: Mat4 = back ? [-1, x, 0, 0, 0, y, 0, 0, 0, z, 1, 0, 0, 0, 0, 1] : [1 - x * x * k, x, -x * z * k, 0, -x, y, -z, 0, -x * z * k, z, 1 - z * z * k, 0, 0, 0, 0, 1];
  const [c, s] = [Math.cos(roll), Math.sin(roll)];
  return mul(turn, [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]);
}

/** Where a bone stands at rest, in the armature's space */
export const restMatrix = (b: Bone): Mat4 => mul(translation(b.head), along(sub(b.tail, b.head), b.roll));

/** What a bone's pose is told from */
export interface Hang extends Space {
  /** Where the pose moves it, and what it turns and sizes */
  place: Mat4;
  turn: Mat4;
  /** What sizes it along its own axes once it is posed */
  after: Vec3;
}
/** The same matrix with its size across Y shared so that it has no shear and the volume it had */
function withoutShear(m: Mat4): Mat4 {
  const turn = upright(m);
  const [x, y, z] = [0, 1, 2].map((k) => Math.abs(dot(column(turn, k), column(m, k))));
  const k = Math.sqrt(Math.abs(det3(m)) / ((x ?? 1) * (y ?? 1) * (z ?? 1) || 1));
  return mul(turn, scaling([(x ?? 1) * k, y ?? 1, (z ?? 1) * k]));
}
const NO_SIZE: Vec3 = [1, 1, 1];
/** Hangs a bone on its parent as that is posed: where it is comes from all of the parent, how it is turned and sized from what it inherits */
export function hangOf(bones: Bone[], b: Bone, parentAt: Mat4 | undefined): Hang {
  const parent = parentOf(bones, b);
  const rest = restMatrix(b);
  if (!parent || !parentAt) return hung(rest, b.localLocation ? rest : moved(identity(), rest), rest, NO_SIZE);
  const [parentRest, how] = [restMatrix(parent), b.inheritScale];
  const beside = mul(invert(parentRest), rest);
  const at = mul(parentAt, beside);
  const place = b.localLocation ? at : moved(parentAt, at);
  if (b.inheritRotation && how === 'FULL') return hung(at, place, at, NO_SIZE);
  const plain = b.inheritRotation ? (how === 'NONE_LEGACY' ? turnOf(parentAt) : upright(parentAt)) : parentRest;
  const volume = Math.cbrt(Math.abs(det3(parentAt)));
  // Without the parent's turn its sizes are along the axes it has at rest
  const own = sizes(parentAt);
  const even = volume / (Math.cbrt(own[0] * own[1] * own[2]) || 1);
  const sized = (k: number): Mat4 => (b.inheritRotation ? parentAt : mul(parentRest, scaling([own[0] * k, own[1] * k, own[2] * k])));
  if (how === 'FULL') return hung(at, place, mul(sized(1), beside), NO_SIZE);
  if (how === 'FIX_SHEAR') return hung(at, place, withoutShear(mul(sized(even), beside)), NO_SIZE);
  if (how === 'ALIGNED') return hung(at, place, mul(plain, beside), b.inheritRotation ? sizes(withoutShear(parentAt)) : [own[0] * even, own[1] * even, own[2] * even]);
  return hung(at, place, mul(plain, how === 'AVERAGE' ? mul(scaling([volume, volume, volume]), beside) : beside), NO_SIZE);
}
/** head: a matrix that stands where the bone does before its pose */
function hung(head: Mat4, place: Mat4, turn: Mat4, after: Vec3): Hang {
  const [own, back, size, less] = [moved(turn, head), invert(turn), scaling(after), scaling([1 / after[0], 1 / after[1], 1 / after[2]])];
  return {
    at: mul(own, size), place, turn, after,
    out: (local) => moved(mul(mul(turn, local), size), translation(transformPoint(place, origin(local)))),
    into: (pose) => moved(mul(mul(back, pose), less), translation(transformPoint(invert(place), origin(pose))))
  };
}
const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];
/** A matrix's axes, standing where another does */
const moved = (m: Mat4, to: Mat4): Mat4 => fromColumns(column(m, 0), column(m, 1), column(m, 2), origin(to));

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

/** The bones as they are once edited: one before those that hang on it, and none without a length */
export function settled(bones: Bone[], under = 0): Bone[] {
  return bones
    .filter((b) => b.parent === under)
    .flatMap((b) => {
      const head: Vec3 = [...b.head];
      return [{ ...b, head, tail: boneLength(b) < 1e-6 ? f32v<Vec3>([head[0], head[1], head[2] + 2e-6]) : f32v<Vec3>([...b.tail]) }, ...settled(bones, b.id)];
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
