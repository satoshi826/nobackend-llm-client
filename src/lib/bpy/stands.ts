// Where objects and posed bones stand, their constraints worked out. A thing that is asked for while it is being worked
// out, as one that follows what follows it, stands there as if it had none
import { atRest, boneLength, hangOf, parentOf, posedMatrix, poseMatrix, restMatrix, type Bone, type Hang } from './bones';
import { alongCurve } from './constraint-spline';
import { evalNotes } from './eval-notes';
import { carried, inEnvelope, type Carrier } from './deform';
import { constrain, settleConstraint, type Constraint, type ConstraintTarget, type Stand } from './constraints';
import { reach, type Joint, type Reach, type Turned } from './ik';
import { at, cross, identity, invert, length, matToQuat, mul, normalize, quatToMat, scale, scaling, sub, spaceAt, transformPoint, translation, turnOf, type Mat4, type Quat, type Space, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Armature, Obj } from './scene';

const facing = (m: Mat4): Quat => matToQuat(turnOf(m));
const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];
const placed = (turn: Mat4, p: Vec3): Mat4 => mul(translation(p), [at(turn, 0), at(turn, 1), at(turn, 2), 0, at(turn, 4), at(turn, 5), at(turn, 6), 0, at(turn, 8), at(turn, 9), at(turn, 10), 0, 0, 0, 0, 1]);

// What is worked out once ---------------------------------------------------------------------------------------------

/** By object, and in it by bone, with the object itself at 0: null while it is being worked out */
let known: Map<Obj, Map<number, Mat4 | null>> | undefined;
/** Reads places while nothing changes them, so that each is worked out once */
export function atOnce<T>(read: () => T): T {
  if (known) return read();
  known = new Map();
  try {
    return read();
  } finally {
    known = undefined;
  }
}
const OBJECT = 0;
function once(o: Obj, of: number, work: (keep: (id: number, m: Mat4 | null) => void) => Mat4, bare: () => Mat4): Mat4 {
  return atOnce(() => {
    const places = known?.get(o) ?? new Map<number, Mat4 | null>();
    known?.set(o, places);
    const have = places.get(of);
    if (have !== undefined) return have ?? bare();
    places.set(of, null);
    const m = work((id, x) => places.set(id, x));
    places.set(of, m);
    return m;
  });
}

// Objects -------------------------------------------------------------------------------------------------------------

const armatureOf = (o: Obj): Armature | undefined => (o.data && 'posePosition' in o.data ? o.data : undefined);
const constraintsOf = (o: Obj, bone?: number): Constraint[] => (o.constraints.length ? o.constraints.filter((c) => c.bone === bone) : o.constraints);
/** What constraints there are to work out: some do nothing */
const works = (c: Constraint): boolean => !c.mute && c.influence > 0;

/** Where three vertices of a mesh are: their middle, with X along the first two and Z off their plane */
function atVertices(me: MeshData, of: number[]): Mat4 {
  const [a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0]] = of.map((i) => me.vert(i));
  const x = normalize(sub(b, a));
  const z = normalize(cross(sub(b, a), sub(c, a)));
  const y = cross(z, x);
  const m = [0, 1, 2].map((k) => (at(a, k) + at(b, k) + at(c, k)) / 3);
  return [x[0], y[0], z[0], at(m, 0), x[1], y[1], z[1], at(m, 1), x[2], y[2], z[2], at(m, 2), 0, 0, 0, 1];
}
/** Where what an object hangs on stands: its parent, the end of the parent's posed bone, or vertices of its mesh */
export function parentPlace(o: Obj): Mat4 {
  const { parent } = o;
  if (!parent) return identity();
  const world = worldOf(parent);
  if (o.parentType === 'VERTEX' || o.parentType === 'VERTEX_3') {
    const me = parent.data && 'data' in parent.data ? parent.data.data : undefined;
    if (!me || o.parentVertices.some((v) => v >= me.vertCount)) return world;
    // One gives a place only, three also the turn and the size
    return o.parentType === 'VERTEX' ? translation(transformPoint(world, me.vert(o.parentVertices[0]))) : mul(world, atVertices(me, o.parentVertices));
  }
  const armature = o.parentType === 'BONE' ? armatureOf(parent) : undefined;
  if (!armature) return world;
  const bone = armature.bones.find((b) => b.name === o.parentBone);
  return mul(world, bone ? mul(posedAt(parent, armature, bone), translation([0, boneLength(bone), 0])) : identity());
}
/** What its place is told from: what it hangs on, and the parent's inverse at the time */
export const parentMatrix = (o: Obj): Mat4 => mul(parentPlace(o), o.matrixParentInverse);
const bareWorld = (o: Obj): Mat4 => (o.parent ? mul(parentMatrix(o), o.matrixBasis) : o.matrixBasis);

export function worldOf(o: Obj): Mat4 {
  const all = constraintsOf(o).filter(works);
  if (!all.length) return bareWorld(o);
  const bare = () => bareWorld(o);
  return once(o, OBJECT, () => all.reduce((world, c) => constrained(c, o, standOf(o, world)), bare()), bare);
}
const standOf = (o: Obj, world: Mat4): Stand => ({
  obj: o,
  world,
  // One that hangs on nothing is told along its own axes, as in Blender
  space: (name) => spaceAt(name === 'WORLD' ? identity() : o.parent ? parentMatrix(o) : quatToMat(facing(o.matrixBasis))),
  order: o.rotationMode.length === 3 ? o.rotationMode : 'XYZ'
});

/** A custom space is where the object or bone it names stands; with none named it is the world */
function spaced(c: Constraint, stand: Stand): Stand {
  if (c.ownerSpace !== 'CUSTOM' && c.targetSpace !== 'CUSTOM') return stand;
  return {
    ...stand,
    space: (name) => {
      if (name !== 'CUSTOM') return stand.space(name);
      const o = c.settings.get('space_object');
      if (!isObject(o)) return spaceAt(identity());
      const armature = armatureOf(o);
      const bone = armature?.bones.find((b) => b.name === c.settings.get('space_subtarget'));
      const at3 = bone && armature ? mul(worldOf(o), posedAt(o, armature, bone)) : worldOf(o);
      const [x = 0, y = 0, z = 0] = [0, 1, 2].map((k) => Math.hypot(at(at3, k), at(at3, 4 + k), at(at3, 8 + k)));
      if (c.type === 'LIMIT_ROTATION' && Math.max(x, y, z) - Math.min(x, y, z) > 1e-4) evalNotes.add(`Warning: Limit Rotation in the space of "${o.name}", whose scale differs between its axes, may turn otherwise than in Blender. Give it one scale on all axes.`);
      return spaceAt(at3);
    }
  };
}

/** What a constraint looks at: nothing when it names no object, or no bone where it must */
function targetOf(c: Constraint, owner: Obj, by = ''): Stand | undefined {
  const o = c.settings.get(`${by}target`);
  const name = c.settings.get(`${by}subtarget`);
  if (!isObject(o)) return undefined;
  const armature = armatureOf(o);
  if (!armature || !name) return armature && o === owner ? undefined : spaced(c, standOf(o, worldOf(o)));
  const bone = armature.bones.find((b) => b.name === name);
  return bone && spaced(c, boneStand(o, bone, posedAt(o, armature, bone), () => posedFrom(o, armature, bone)));
}
const constrained = (c: Constraint, o: Obj, at: Stand): Mat4 => {
  const stand = spaced(c, at);
  return constrain(c, stand, targetOf(c, o), c.targets && carryOf(c, c.targets, o, stand));
};
/** What the bones of an Armature constraint make of its owner's place. One that is not there leaves it without any */
function carryOf(c: Constraint, targets: ConstraintTarget[], owner: Obj, stand: Stand): Mat4 | undefined {
  // An envelope, and what keeps volumes, look at where a bone is without its pose, unless told to look at where it is now
  const here = origin(stand.rest && c.settings.get('use_current_location') !== true ? mul(worldOf(owner), stand.rest) : stand.space(c.ownerSpace).into(stand.world));
  const all = targets.map(({ target: o, subtarget, weight }): Carrier | undefined => {
    const a = o && armatureOf(o);
    const bone = a?.bones.find((b) => b.name === subtarget);
    if (!o || !a || !bone) return undefined;
    const [place, rest] = [worldOf(o), restMatrix(bone)];
    const back = invert(place);
    const near = c.settings.get('use_bone_envelopes') === true ? inEnvelope(bone, transformPoint(back, here)) : 1;
    return { weight: weight * near, rest: mul(place, rest), move: mul(mul(place, mul(posedAt(o, a, bone), invert(rest))), back) };
  });
  return all.every((x) => x !== undefined) ? carried(all, c.settings.get('use_deform_preserve_volume') === true ? here : undefined) : undefined;
}
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && 'kind' in v && v.kind === 'objects';

// Bones ---------------------------------------------------------------------------------------------------------------

function parentPosed(o: Obj, a: Armature, b: Bone): Mat4 | undefined {
  const parent = parentOf(a.bones, b);
  return parent && posedAt(o, a, parent);
}
/** A posed bone in the world, from where its pose is in the armature */
function boneStand(o: Obj, b: Bone, pose: Mat4, from: () => Hang): Stand {
  const place = worldOf(o);
  const rest = restMatrix(b);
  const mode = o.pose.find((p) => p.bone === b.id)?.rotationMode ?? '';
  const space = (name: string): Space => {
    if (name === 'WORLD') return spaceAt(identity());
    if (name === 'POSE') return spaceAt(place);
    if (name === 'LOCAL_WITH_PARENT') return spaceAt(mul(place, rest));
    const [own, back] = [from(), invert(place)];
    return { at: mul(place, own.at), into: (world) => own.into(mul(back, world)), out: (local) => mul(place, own.out(local)) };
  };
  return { obj: o, world: mul(place, pose), space, order: mode.length === 3 ? mode : 'XYZ', rest, tail: transformPoint(mul(place, pose), [0, boneLength(b), 0]) };
}
/** A bone as its pose and its constraints but IK put it, in the armature's space */
function held(o: Obj, a: Armature, b: Bone, parentAt: Mat4 | undefined): Mat4 {
  const from = hangOf(a.bones, b, parentAt);
  const p = o.pose.find((x) => x.bone === b.id);
  const pose = p ? from.out(poseMatrix(p, b)) : from.at;
  const all = constraintsOf(o, b.id).filter((c) => works(c) && c.type !== 'IK');
  if (!all.length) return pose;
  const place = worldOf(o);
  return mul(invert(place), all.reduce((world, c) => constrained(c, o, { ...boneStand(o, b, pose, () => from), world }), mul(place, pose)));
}
/** Where a bone stands, in its armature's space */
export function posedAt(o: Obj, a: Armature, b: Bone): Mat4 {
  const bare = () => posedMatrix(a, o.pose, b);
  if (a.posePosition === 'REST' || !o.constraints.some((c) => c.bone !== undefined && works(c))) return bare();
  return once(o, b.id, (keep) => {
    const spline = splineOf(o, a, b);
    if (spline) {
      for (const x of spline.bones) keep(x.id, null);
      const got = alongSpline(o, a, spline);
      spline.bones.forEach((x, i) => keep(x.id, got[i] ?? null));
      return got[spline.bones.indexOf(b)] ?? bare();
    }
    const chain = chainOf(o, a, b);
    if (!chain) return held(o, a, b, parentPosed(o, a, b));
    for (const x of chain.bones) keep(x.id, null);
    const all = reached(o, a, chain);
    for (const [x, m] of all) keep(x.id, m);
    return all.get(b) ?? bare();
  }, bare);
}

/** What a posed bone's place is told from now */
export const posedFrom = (o: Obj, a: Armature, b: Bone): Hang => hangOf(a.bones, b, parentPosed(o, a, b));

/** Where an object or a posed bone of it is, for a driver: in the world, by its own numbers alone, or with its constraints beside what it hangs on */
export function placeFor(o: Obj, boneName: string, name: string): { m: Mat4; mode: string; euler: Vec3 } | undefined {
  const armature = armatureOf(o);
  if (!armature || !boneName) {
    const stand = standOf(o, worldOf(o));
    return { m: name === 'WORLD_SPACE' ? stand.world : name === 'TRANSFORM_SPACE' ? o.matrixBasis : stand.space('LOCAL').into(stand.world), mode: o.rotationMode, euler: o.rotationEuler };
  }
  const bone = armature.bones.find((b) => b.name === boneName);
  if (!bone) return undefined;
  const pose = o.pose.find((p) => p.bone === bone.id) ?? atRest({ bone: bone.id, rotationMode: 'QUATERNION' });
  const stand = boneStand(o, bone, posedAt(o, armature, bone), () => posedFrom(o, armature, bone));
  return { m: name === 'WORLD_SPACE' ? stand.world : name === 'TRANSFORM_SPACE' ? poseMatrix(pose, bone) : stand.space('LOCAL').into(stand.world), mode: pose.rotationMode, euler: pose.rotationEuler };
}

// Chains --------------------------------------------------------------------------------------------------------------

/** The chain a Spline IK constraint lays along its curve: from the bone that has it up, the first of them first */
interface Spline {
  c: Constraint;
  curve: Obj;
  bones: Bone[];
}
function splineOf(o: Obj, a: Armature, b: Bone): Spline | undefined {
  for (const c of o.constraints) {
    const curve = c.settings.get('target');
    if (c.type !== 'SPLINE_IK' || !works(c) || !c.influence || !isObject(curve)) continue;
    const bones: Bone[] = [];
    for (let x = a.bones.find((y) => y.id === c.bone); x && bones.length < Number(c.settings.get('chain_count')); x = parentOf(a.bones, x)) bones.unshift(x);
    if (bones.includes(b)) return { c, curve, bones };
  }
  return undefined;
}
function alongSpline(o: Obj, a: Armature, { c, curve, bones }: Spline): Mat4[] {
  // As the poses alone put them, each on the one before
  const posed: Mat4[] = [];
  for (const [i, b] of bones.entries()) posed.push(held(o, a, b, posed[i - 1] ?? parentPosed(o, a, b)));
  return alongCurve({ c, bones, posed, place: worldOf(o), curve, curveWorld: worldOf(curve) }) ?? bones.map((b, i) => posed[i] ?? restMatrix(b));
}

/** A bone that is to reach a place, and those that turn for it, from its own to the first */
interface End {
  c: Constraint;
  owner: Bone;
  bones: Bone[];
  target: Stand;
}
/** Bones that IK moves as one: the first before what hangs on it. Groups of ends are worked out one after another */
interface Chain {
  bones: Bone[];
  groups: End[][];
}
/** The chain a bone is in, when an IK constraint moves it: those that share bones are one */
function chainOf(o: Obj, a: Armature, b: Bone): Chain | undefined {
  const all = o.constraints.flatMap((c) => {
    const owner = c.type === 'IK' && works(c) ? a.bones.find((x) => x.id === c.bone) : undefined;
    if (!owner) return [];
    const count = Number(c.settings.get('chain_count')) || Infinity;
    const bones: Bone[] = [];
    for (let x = c.settings.get('use_tail') === true ? owner : parentOf(a.bones, owner); x && bones.length < count; x = parentOf(a.bones, x)) bones.push(x);
    return [{ c, owner, bones }];
  });
  const together = new Set([b]);
  for (let size = 0; size !== together.size; ) {
    size = together.size;
    for (const { bones } of all) if (bones.some((x) => together.has(x))) for (const x of bones) together.add(x);
  }
  const ends = all.filter(({ bones }) => bones.some((x) => together.has(x))).flatMap((x) => {
    const target = targetOf(x.c, o);
    return target ? [{ ...x, target }] : [];
  });
  const depth = (x: Bone): number => {
    const parent = parentOf(a.bones, x);
    return parent ? depth(parent) + 1 : 0;
  };
  if (!ends.length) return undefined;
  // Ends that part from one first bone are reached together. One that is on the way to another goes before it
  const groups: End[][] = [];
  for (const end of ends.sort((x, y) => depth(x.owner) - depth(y.owner))) {
    const group = groups.find((all) => all.every((e) => e.bones.at(-1) === end.bones.at(-1) && !end.bones.includes(e.owner)));
    if (group) group.push(end);
    else groups.push([end]);
  }
  return { groups, bones: [...new Set(ends.flatMap((e) => e.bones))].sort((x, y) => depth(x) - depth(y)) };
}

export const inChain = (o: Obj, a: Armature, b: Bone): boolean => chainOf(o, a, b) !== undefined;

/** The last chain each IK constraint was the first of, and where it came to: its frames often ask for the same */
const solved = new WeakMap<Constraint, { asked: string; got: Turned[] }>();
/** Where the bones of a chain stand once its ends are where they are to be */
function reached(o: Obj, a: Armature, { bones, groups }: Chain): Map<Bone, Mat4> {
  const start = new Map<Bone, Mat4>();
  for (const b of bones) {
    const parent = parentOf(a.bones, b);
    start.set(b, held(o, a, b, parent && (start.get(parent) ?? posedAt(o, a, parent))));
  }
  for (const ends of groups) {
    const moved = turnedBy(o, a, start, ends);
    const was = new Map(start);
    for (const b of bones) {
      const parent = parentOf(a.bones, b);
      const [from, to, old] = [parent && was.get(parent), parent && start.get(parent), was.get(b)];
      start.set(b, moved.get(b) ?? (from && to && old ? mul(mul(to, invert(from)), old) : (old ?? identity())));
    }
  }
  return start;
}
/** Where one group of ends has its bones, from where all bones stood before */
function turnedBy(o: Obj, a: Armature, start: Map<Bone, Mat4>, ends: End[]): Map<Bone, Mat4> {
  const bones = [...start.keys()].filter((b) => ends.some((e) => e.bones.includes(b)));
  const place = invert(worldOf(o));
  const stretches = (b: Bone): boolean => ends.some((e) => e.bones.includes(b) && e.c.settings.get('use_stretch') === true);
  const joints = bones.map((b): Joint => {
    const parent = parentOf(a.bones, b);
    const ik = o.pose.find((p) => p.bone === b.id)?.ik;
    const from = hangOf(a.bones, b, parent && (start.get(parent) ?? posedAt(o, a, parent))).at;
    return {
      parent: parent ? bones.indexOf(parent) : -1,
      head: origin(start.get(b) ?? from),
      turn: facing(start.get(b) ?? from),
      rest: facing(from),
      axes: [0, 1, 2].map((k) => ({ locked: ik?.lock[k] === true, min: ik?.limit[k] ? at(ik.min, k) : -Infinity, max: ik?.limit[k] ? at(ik.max, k) : Infinity, stiffness: at(ik?.stiffness ?? [], k) })),
      stretch: stretches(b) ? (ik?.stretch ?? 0) : 0,
      long: length(sub(transformPoint(start.get(b) ?? from, [0, boneLength(b), 0]), origin(start.get(b) ?? from)))
    };
  });
  const reaches = ends.map(({ c, owner, bones: own, target }): Reach => {
    const num = (k: string) => Number(c.settings.get(k));
    const last = own[0] ?? owner;
    const root = own.at(-1) ?? owner;
    const lastAt = start.get(last) ?? identity();
    const tip = last === owner ? transformPoint(lastAt, [0, boneLength(owner), 0]) : origin(held(o, a, owner, lastAt));
    const goal = mul(place, target.world);
    const pole = targetOf(c, o, 'pole_');
    return {
      joint: bones.indexOf(last),
      tip,
      weight: c.settings.get('use_location') === true ? num('weight') : 0,
      // With a pole each bone turns a part of the way, else the place to reach is a part of the way
      goal: pole ? origin(goal) : sub(tip, scale(sub(tip, origin(goal)), c.influence)),
      part: pole ? c.influence : 1,
      turnWeight: c.settings.get('use_rotation') === true ? num('orient_weight') : 0,
      turn: facing(goal),
      ...(pole && { pole: { root: bones.indexOf(root), at: transformPoint(place, origin(pole.world)), angle: num('pole_angle') } })
    };
  });
  const iterations = Math.max(...ends.map(({ c }) => Number(c.settings.get('iterations')) || 500));
  const asked = JSON.stringify([joints, reaches, iterations]);
  const [first] = ends;
  const kept = first && solved.get(first.c);
  const got = kept?.asked === asked ? kept.got : reach(joints, reaches, iterations);
  if (first) solved.set(first.c, { asked, got });
  return new Map(bones.flatMap((b, i): [Bone, Mat4][] => {
    const [from, to, long] = [start.get(b), got[i], joints[i]?.long];
    if (!from || !to) return [];
    const k = long ? 1 + to.grown / long : 1;
    return [[b, placed(mul(mul(quatToMat(to.by), from), scaling([k, k, k])), to.head)]];
  }));
}

/** Keeps what constraints take from where their targets first are (Child Of, Stretch To, Limit Distance) */
export function settleConstraints(objects: Obj[]): void {
  for (const o of objects) {
    for (const c of o.constraints) {
      if (c.type !== 'CHILD_OF' && c.type !== 'STRETCH_TO' && c.type !== 'LIMIT_DISTANCE') continue;
      const target = targetOf(c, o);
      const a = armatureOf(o);
      const bone = a?.bones.find((b) => b.id === c.bone);
      if (!target || (c.bone !== undefined && !bone)) continue;
      const owner = spaced(c, a && bone ? boneStand(o, bone, posedAt(o, a, bone), () => posedFrom(o, a, bone)) : standOf(o, worldOf(o)));
      settleConstraint(c, owner, target);
    }
  }
}
