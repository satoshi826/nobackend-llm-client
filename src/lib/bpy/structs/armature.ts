// Armatures: bones at rest, in edit mode, and posed by an object
import { renameBone } from '../armature';
import { alignRoll, boneLength, childrenOf, layAlong, moveBone, newBone, parentOf, poseMatrix, poseOf, removeBone, restMatrix, setConnect, setHead, setParent, setTail, type Bone, type PoseBone } from '../bones';
import { add, at, f32, f32v, identity, invert, mul, normalize, scale, sub, transformPoint, translation, type Mat4, type Vec3 } from '../math';
import { placeAt } from '../placed';
import { Armature, BpyError, cut, numbered, type Obj, unsupported } from '../scene';
import { inChain, posedAt, posedFrom } from '../stands';
import { ASSIGN, bool, mathValue, matrix, num, pyType, refOf, sequence, str, vec3 } from '../values';
import { bonePath } from '../animation';
import { deleteKeys, insertKeys } from './animation';
import { constraintList } from './constraint';
import { choice, datablock, fixed, flag, float, matrixProp, objects, ofItem, onlyAs, placed, shown, type List, type Place, type Prop, type Props, type Struct } from './struct';

// A bone as its reference names it: by its id, in the armature or its edit mode, or posed by an object
const boneAt = (o: Armature, p: Pick<Place, 'i' | 'ref'>): Bone => {
  const bone = (p.ref.t === 'EditBone' ? (o.editBones ?? []) : o.bones).find((b) => b.id === p.i);
  if (!bone) throw new BpyError('ReferenceError', `StructRNA of type ${p.ref.t} has been removed`);
  return bone;
};
const armatureOf = (o: Obj): Armature => {
  if (o.data instanceof Armature) return o.data;
  throw new BpyError('ReferenceError', 'StructRNA of type Pose has been removed');
};
/** The bone a pose's reference names */
const posed = (o: Obj, p: Place): Bone => boneAt(armatureOf(o), p);
const stands = (o: Obj, p: Place): Mat4 => posedAt(o, armatureOf(o), posed(o, p));
const poseAtRef = (o: Obj, p: Place): PoseBone => poseOf(o.pose, posed(o, p).id);
/** The bone a value from Python is, of this type and armature or object */
const boneArg = (v: unknown, raw: unknown, bones: Bone[], t: string, what: string): Bone => {
  const bone = refOf(raw)?.t === t ? bones.find((b) => b.id === refOf(raw)?.i) : undefined;
  if (!bone) throw new BpyError('TypeError', `${what} expected a ${t} type, not ${refOf(raw)?.t ?? pyType(v)}`);
  return bone;
};
const above = (bones: Bone[], b: Bone): Bone[] => {
  const parent = parentOf(bones, b);
  return parent ? [parent, ...above(bones, parent)] : [];
};
const below = (bones: Bone[], b: Bone): Bone[] => childrenOf(bones, b).flatMap((c) => [c, ...below(bones, c)]);
/** One of a matrix's columns */
const column = (m: Mat4, k: number): Vec3 => [at(m, k), at(m, 4 + k), at(m, 8 + k)];
/** A bone at rest from its parent's axes */
function fromParent(o: Armature, b: Bone): Mat4 {
  const parent = parentOf(o.bones, b);
  return mul(invert(parent ? restMatrix(parent) : identity()), restMatrix(b));
}
/** An end of a bone from the tail of its parent, along the parent's axes */
function fromEnd(o: Armature, b: Bone, end: 'head' | 'tail'): Vec3 {
  const parent = parentOf(o.bones, b);
  return parent ? sub(transformPoint(invert(restMatrix(parent)), b[end]), [0, boneLength(parent), 0]) : b[end];
}
/** What a bone at rest and one in edit mode both have */
const boneProps = (t: 'Bone' | 'EditBone'): Props<Armature> => {
  const all = (o: Armature): Bone[] => (t === 'EditBone' ? (o.editBones ?? []) : o.bones);
  const refs = (of: (bones: Bone[], b: Bone) => Bone[]): Prop<Armature> => ({ get: (o, p) => of(all(o), boneAt(o, p)).map((b) => p.s.ref(o, t, b.id)) });
  const axis = (k: number): Prop<Armature> => (shown((o, p) => column(restMatrix(boneAt(o, p)), k)));
  return {
    name: { get: (o, p) => boneAt(o, p).name, set: (o, v, p) => renameBone(p.s.blend, o, boneAt(o, p), str(v, p.what)) },
    basename: { get: (o, p) => boneAt(o, p).name.split('.')[0] },
    children: refs(childrenOf),
    children_recursive: refs(below),
    parent_recursive: refs(above),
    vector: ofItem(boneAt, { get: (b) => mathValue('Vector', sub(b.tail, b.head).map(f32)) }),
    x_axis: axis(0),
    y_axis: axis(1),
    z_axis: axis(2),
    use_deform: ofItem(boneAt, flag('deform')),
    head_radius: ofItem(boneAt, float('headRadius', 0)),
    tail_radius: ofItem(boneAt, float('tailRadius', 0)),
    envelope_distance: ofItem(boneAt, float('envelopeDistance', 0, 1000)),
    envelope_weight: ofItem(boneAt, float('envelopeWeight', 0, 1000)),
    use_inherit_rotation: onlyAs('use_inherit_rotation', true, 'Leave it on: a bone turns with its parent in glTF.'),
    inherit_scale: onlyAs('inherit_scale', 'FULL', "Leave it 'FULL': a bone is scaled with its parent in glTF."),
    use_local_location: onlyAs('use_local_location', true, 'Leave it on.'),
    bbone_segments: onlyAs('bbone_segments', 1, 'Leave it 1: glTF bones do not bend. Make a chain of bones.'),
    hide: fixed(false, bool)
  };
};
const boneList = (p: Place, o: Armature, t: 'Bone' | 'EditBone', ops: List['ops'] = {}): List => {
  const bones = t === 'EditBone' ? (o.editBones ?? []) : o.bones;
  const active = bones.find((b) => b.id === o.active);
  return objects(bones, (b) => p.s.ref(o, t, b.id), (b) => b.name, {
    active: () => (active ? p.s.ref(o, t, active.id) : null),
    set: (a, raw) => {
      o.active = a[1] === null ? 0 : boneArg(a[1], raw[1], bones, t, `${ASSIGN} ${t === 'EditBone' ? 'ArmatureEditBones' : 'ArmatureBones'}.active`).id;
    },
    ...ops
  });
};

/** What IK may do with a bone about each of its axes */
function ikProps(): Props<Obj> {
  const free = (): NonNullable<PoseBone['ik']> => ({ lock: [false, false, false], limit: [false, false, false], min: [-Math.PI, -Math.PI, -Math.PI].map(f32), max: [Math.PI, Math.PI, Math.PI].map(f32), stiffness: [0, 0, 0] });
  const flagAt = (key: 'lock' | 'limit', k: number): Prop<Obj> => ({ get: (o, p) => poseAtRef(o, p).ik?.[key][k] ?? false, set: (o, v, p) => ((poseAtRef(o, p).ik ??= free())[key][k] = bool(v, p.what, p.float)) });
  const numberAt = (key: 'min' | 'max' | 'stiffness', k: number, low: number, high: number): Prop<Obj> => ({ get: (o, p) => at((poseAtRef(o, p).ik ?? free())[key], k), set: (o, v, p) => ((poseAtRef(o, p).ik ??= free())[key][k] = f32(Math.min(high, Math.max(low, num(v, p.what))))) });
  return Object.fromEntries(['x', 'y', 'z'].flatMap((x, k): [string, Prop<Obj>][] => [
    [`lock_ik_${x}`, flagAt('lock', k)],
    [`use_ik_limit_${x}`, flagAt('limit', k)],
    [`ik_min_${x}`, numberAt('min', k, -Math.PI, 0)],
    [`ik_max_${x}`, numberAt('max', k, 0, Math.PI)],
    [`ik_stiffness_${x}`, numberAt('stiffness', k, 0, 0.99)]
  ]));
}

export const armatureStructs = {
  Armature: datablock<Armature>((b, name) => b.newArmature(name), {
    props: {
      display_type: choice('displayType', ['OCTAHEDRAL', 'STICK', 'BBONE', 'ENVELOPE', 'WIRE']),
      pose_position: choice('posePosition', ['POSE', 'REST']),
      is_editmode: { get: (o) => o.editBones !== null },
      show_names: fixed(false, bool),
      show_axes: fixed(false, bool)
    },
    methods: {
      transform: (o, a, kw) => {
        const m = matrix(a[0] ?? kw.matrix, 'matrix');
        for (const b of o.editBones ?? o.bones) moveBone(b, m, true, true);
      }
    },
    lists: {
      bones: (o, p) => boneList(p, o, 'Bone'),
      edit_bones: (o, p) =>
        boneList(p, o, 'EditBone', {
          new: (a) => {
            const name = str(a[0], 'name');
            const bones = o.editBones;
            if (!bones) throw new BpyError('RuntimeError', `Error: Armature '${o.name}' not in edit mode, cannot add an editbone`);
            const bone = newBone(++o.last, numbered(cut(name, 63) || 'Bone', (n) => bones.some((b) => b.name === n)));
            bones.push(bone);
            return p.s.ref(o, 'EditBone', bone.id);
          },
          remove: (a, raw) => {
            const bone = boneArg(a[0], raw[0], o.editBones ?? [], 'EditBone', 'ArmatureEditBones.remove(): error with argument 1, "bone" -  Function.bone');
            if (o.editBones) o.editBones = removeBone(o.editBones, bone);
            if (o.active === bone.id) o.active = 0;
          }
        })
    }
  }),

  EditBone: {
    props: {
      ...boneProps('EditBone'),
      head: { get: (o, p) => p.bound('Vector', boneAt(o, p).head), set: (o, v, p) => setHead(o.editBones ?? [], boneAt(o, p), vec3(v, ASSIGN)) },
      tail: { get: (o, p) => p.bound('Vector', boneAt(o, p).tail), set: (o, v, p) => setTail(o.editBones ?? [], boneAt(o, p), vec3(v, ASSIGN)) },
      roll: { get: (o, p) => boneAt(o, p).roll, set: (o, v, p) => (boneAt(o, p).roll = f32(num(v, p.what))) },
      length: {
        get: (o, p) => f32(boneLength(boneAt(o, p))),
        set: (o, v, p) => {
          const b = boneAt(o, p);
          setTail(o.editBones ?? [], b, add(b.head, scale(normalize(sub(b.tail, b.head)), num(v, p.what))));
        }
      },
      center: shown((o, p) => scale(add(boneAt(o, p).head, boneAt(o, p).tail), 0.5)),
      parent: {
        get: (o, p) => {
          const parent = parentOf(o.editBones ?? [], boneAt(o, p));
          return parent ? p.s.ref(o, 'EditBone', parent.id) : null;
        },
        set: (o, v, p) => {
          if (v !== null && v !== o) throw new BpyError('TypeError', `${p.what} expected a EditBone type, not ${pyType(v)}`);
          const bone = boneAt(o, p);
          setParent(o.editBones ?? [], bone, v === null ? null : boneArg(v, p.raw, o.editBones ?? [], 'EditBone', p.what));
        }
      },
      use_connect: { get: (o, p) => boneAt(o, p).connect, set: (o, v, p) => setConnect(o.editBones ?? [], boneAt(o, p), bool(v, p.what, p.float)) },
      matrix: matrixProp((o, p) => restMatrix(boneAt(o, p)), (o, m, p) => layAlong(boneAt(o, p), m)),
      select: fixed(false, bool),
      select_head: fixed(false, bool),
      select_tail: fixed(false, bool)
    },
    methods: {
      align_roll: (o, a, kw, p) => alignRoll(boneAt(o, p), vec3(a[0] ?? kw.vector, 'EditBone.align_roll(): error with argument 1, "vector" - ')),
      align_orientation: (o, a, _kw, p) => {
        if (a[0] !== o) throw new BpyError('TypeError', 'EditBone.align_orientation(): expected another bone of the armature');
        const like = boneArg(a[0], p.raw, o.editBones ?? [], 'EditBone', 'EditBone.align_orientation():');
        const b = boneAt(o, p);
        b.tail = f32v(add(b.head, scale(normalize(sub(like.tail, like.head)), boneLength(b))));
        b.roll = like.roll;
      },
      transform: (o, a, kw, p) => moveBone(boneAt(o, p), matrix(a[0] ?? kw.matrix, 'matrix'), bool(kw.scale ?? a[1] ?? true, 'scale'), bool(kw.roll ?? a[2] ?? true, 'roll')),
      translate: (o, a, kw, p) => moveBone(boneAt(o, p), translation(vec3(a[0] ?? kw.vec, 'vec')), false, false)
    }
  } satisfies Struct<Armature>,

  Bone: {
    props: {
      ...boneProps('Bone'),
      parent: {
        get: (o, p) => {
          const parent = parentOf(o.bones, boneAt(o, p));
          return parent ? p.s.ref(o, 'Bone', parent.id) : null;
        }
      },
      use_connect: { get: (o, p) => boneAt(o, p).connect },
      length: { get: (o, p) => f32(boneLength(boneAt(o, p))) },
      head_local: shown((o, p) => boneAt(o, p).head),
      tail_local: shown((o, p) => boneAt(o, p).tail),
      matrix_local: matrixProp((o, p) => restMatrix(boneAt(o, p))),
      // From the end of its parent, along the parent's axes
      matrix: matrixProp((o, p) => fromParent(o, boneAt(o, p)), undefined, 3),
      head: shown((o, p) => fromEnd(o, boneAt(o, p), 'head')),
      tail: shown((o, p) => fromEnd(o, boneAt(o, p), 'tail')),
      center: shown((o, p) => scale(add(fromEnd(o, boneAt(o, p), 'head'), fromEnd(o, boneAt(o, p), 'tail')), 0.5))
    }
  } satisfies Struct<Armature>,

  Pose: {
    lists: { bones: (o, p) => objects(armatureOf(o).bones, (b) => p.s.ref(o, 'PoseBone', b.id), (b) => b.name, {}) }
  } satisfies Struct<Obj>,

  PoseBone: {
    props: {
      ...Object.fromEntries(Object.entries(placed).map(([k, prop]): [string, Prop<Obj>] => [k, ofItem(poseAtRef, prop)])),
      name: { get: (o, p) => posed(o, p).name, set: (o, v, p) => renameBone(p.s.blend, armatureOf(o), posed(o, p), str(v, p.what)) },
      bone: { get: (o, p) => p.s.ref(armatureOf(o), 'Bone', p.i) },
      parent: {
        get: (o, p) => {
          const parent = parentOf(armatureOf(o).bones, posed(o, p));
          return parent ? p.s.ref(o, 'PoseBone', parent.id) : null;
        }
      },
      children: { get: (o, p) => childrenOf(armatureOf(o).bones, posed(o, p)).map((b) => p.s.ref(o, 'PoseBone', b.id)) },
      matrix: matrixProp(stands, (o, m, p) => placeAt(poseAtRef(o, p), mul(invert(posedFrom(o, armatureOf(o), posed(o, p))), m))),
      matrix_basis: matrixProp((o, p) => poseMatrix(poseAtRef(o, p), posed(o, p)), (o, m, p) => placeAt(poseAtRef(o, p), m)),
      matrix_channel: matrixProp((o, p) => mul(stands(o, p), invert(restMatrix(posed(o, p))))),
      head: shown((o, p) => transformPoint(stands(o, p), [0, 0, 0])),
      tail: shown((o, p) => transformPoint(stands(o, p), [0, boneLength(posed(o, p)), 0])),
      length: { get: (o, p) => f32(boneLength(posed(o, p))) },
      custom_shape: {
        get: () => null,
        set: (_o, v) => {
          if (v !== null) throw unsupported('A shape for PoseBone.custom_shape', "Leave it out: it only shows in Blender's window.");
        }
      },
      x_axis: shown((o, p) => column(stands(o, p), 0)),
      y_axis: shown((o, p) => column(stands(o, p), 1)),
      z_axis: shown((o, p) => column(stands(o, p), 2)),
      lock_location: fixed([false, false, false], (v) => sequence(v, 3, ASSIGN)),
      lock_rotation: fixed([false, false, false], (v) => sequence(v, 3, ASSIGN)),
      lock_scale: fixed([false, false, false], (v) => sequence(v, 3, ASSIGN)),
      select: fixed(false, bool),
      is_in_ik_chain: { get: (o, p) => inChain(o, armatureOf(o), posed(o, p)) },
      ...ikProps(),
      ik_stretch: onlyAs('PoseBone.ik_stretch', 0, 'Leave it 0: a chain that is too short does not reach.')
    },
    lists: { constraints: (o, p) => constraintList(o, p, posed(o, p).id) },
    methods: {
      keyframe_insert: (o, a, kw, p) => insertKeys(p, o, a, kw, bonePath(posed(o, p).name)),
      keyframe_delete: (o, a, kw, p) => deleteKeys(p, o, a, kw, bonePath(posed(o, p).name))
    }
  } satisfies Struct<Obj>
};
