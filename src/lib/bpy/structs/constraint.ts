// Constraints of objects and of the bones they pose: the switches all have, and the settings of each type
// (constraint-rna.json)
import { bonePath, constraintPath, renamePaths } from '../animation';
import { CONSTRAINT_RNA, SOLVED, type Constraint } from '../constraints';
import { identity, type Mat4 } from '../math';
import { isBlenderConstraint, titled } from '../rna';
import { Armature, BpyError, Curve, Mesh, numbered, Obj, unsupported } from '../scene';
import { defaultSettings } from '../settings';
import { ASSIGN, bool, enumOf, int, pyType, str } from '../values';
import { deleteKeys, insertKeys } from './animation';
import { settingProp } from './modifier';
import { fixed, flag, float, matrixProp, objects, onlyAs, type List, type Method, type Place, type Prop, type Props, type Struct } from './struct';

const words = (type: string): string[] => type.split('_').map(titled);
/** Blender's class of a constraint type, and what it calls a new one */
const classOf = (type: string): string => `${{ IK: 'Kinematic', SPLINE_IK: 'SplineIK' }[type] ?? words(type).join('')}Constraint`;
const nameOf = (type: string): string => ({ IK: 'IK', SPLINE_IK: 'Spline IK', TRANSFORM: 'Transformation' })[type] ?? words(type).join(' ');

/** Settings that must keep Blender's default, each with what to do instead */
const FIXED: Record<string, string | undefined> = {
  ik_type: 'Leave it COPY_POSE.',
  reference_axis: 'Leave it BONE.',
  bulge_smooth: 'Leave it 0.',
  remove_target_shear: 'Leave it off.',
  ...Object.fromEntries(['location', 'rotation'].flatMap((k) => ['x', 'y', 'z'].map((x) => [`lock_${k}_${x}`, 'Leave it on.'])))
};
const SPACES = ['WORLD', 'CUSTOM', 'LOCAL'];
const BONE_SPACES = ['WORLD', 'CUSTOM', 'POSE', 'LOCAL_WITH_PARENT', 'LOCAL'];

/** Whose a constraint is */
function ownerOf(p: Place, c: Constraint): Obj {
  const o = p.s.blend.objects.find((x) => x.constraints.includes(c));
  if (!o) throw new BpyError('ReferenceError', `StructRNA of type ${classOf(c.type)} has been removed`);
  return o;
}
const boneName = (o: Obj, bone: number): string => (o.data instanceof Armature ? (o.data.bones.find((b) => b.id === bone)?.name ?? '') : '');
/** What a data path names it by, from the object */
const pathOf = (o: Obj, c: Constraint): string => (c.bone === undefined ? '' : `${bonePath(boneName(o, c.bone))}.`) + constraintPath(c.name);
const besides = (o: Obj, c: Constraint): Constraint[] => o.constraints.filter((x) => x.bone === c.bone);

const space = (key: 'ownerSpace' | 'targetSpace'): Prop<Constraint> => ({
  get: (o) => o[key],
  set: (o, v) => {
    const all = o.bone === undefined ? SPACES : key === 'ownerSpace' ? BONE_SPACES : [...BONE_SPACES, 'LOCAL_OWNER_ORIENT'];
    const to = enumOf(v, all, ASSIGN);
    if (to === 'CUSTOM') throw unsupported("The space 'CUSTOM' of a constraint", 'Use WORLD or LOCAL.');
    o[key] = to;
  }
});

function constraintProps(type: string): Props<Constraint> {
  const t = classOf(type);
  const props: Props<Constraint> = {
    name: {
      get: (o) => o.name,
      set: (o, v, p) => {
        const owner = ownerOf(p, o);
        const was = pathOf(owner, o);
        o.name = numbered(str(v, p.what), (n) => besides(owner, o).some((x) => x !== o && x.name === n));
        renamePaths(owner, was, pathOf(owner, o));
      }
    },
    type: { get: (o) => o.type },
    mute: flag('mute'),
    enabled: { get: (o) => !o.mute, set: (o, v, p) => (o.mute = !bool(v, p.what, p.float)) },
    influence: float('influence', 0, 1),
    owner_space: space('ownerSpace'),
    target_space: space('targetSpace'),
    space_object: onlyAs(`${t}.space_object`, null, 'Use the space WORLD or LOCAL.'),
    is_valid: { get: (o) => !('target' in (CONSTRAINT_RNA[type] ?? {})) || o.settings.get('target') instanceof Obj },
    show_expanded: fixed(true, bool),
    is_override_data: { get: () => false }
  };
  for (const [k, rna] of Object.entries(CONSTRAINT_RNA[type] ?? {})) {
    const prop = settingProp<Constraint>(k, rna, t, FIXED[k]);
    props[k] = {
      ...prop,
      set: (o, v, p) => {
        // Blender takes no notice of an object made its own target, nor of a bone
        const owner = ownerOf(p, o);
        if (k.endsWith('subtarget') ? o.settings.get(k.replace('subtarget', 'target')) === owner && o.bone !== undefined && v === boneName(owner, o.bone) : v === owner && o.bone === undefined) return;
        const aim = k.replace('subtarget', 'target');
        const [target, name] = k === aim ? [v, o.settings.get(k.replace('target', 'subtarget'))] : [o.settings.get(aim), v];
        if (target instanceof Obj && target.data instanceof Mesh && target.data.data.groups.some((g) => g.name === name)) throw unsupported(`${t}.${k}: a vertex group as the target`, 'Add an empty where the group is and target that.');
        prop.set?.(o, v, p);
        // As in Blender, a curve to go along is set going
        if (['FOLLOW_PATH', 'CLAMP_TO', 'SPLINE_IK'].includes(type) && target instanceof Obj && target.data instanceof Curve) target.data.usePath = true;
      }
    };
  }
  // The switch of older files is one of the ways to mix
  if (type === 'COPY_ROTATION') props.use_offset = { get: (o) => o.settings.get('mix_mode') === 'OFFSET', set: (o, v, p) => void o.settings.set('mix_mode', bool(v, p.what, p.float) ? 'OFFSET' : 'REPLACE') };
  if (type === 'CHILD_OF') props.inverse_matrix = matrixProp((o) => o.inverse ?? identity(), (o, m) => {
    o.inverse = m;
    o.settings.set('set_inverse_pending', false);
  });
  // One that is taken away says so whatever is read of it
  return Object.fromEntries(
    Object.entries(props).map(([k, prop]) => [
      k,
      {
        ...prop,
        get: (o, p) => {
          ownerOf(p, o);
          return prop.get(o, p);
        }
      } satisfies Prop<Constraint>
    ])
  );
}
const keys = (run: (p: Place, o: Obj, a: unknown[], kw: Record<string, unknown>, within?: string) => boolean): Method<Constraint> => (o, a, kw, p) => {
  const owner = ownerOf(p, o);
  return run(p, owner, a, kw, pathOf(owner, o));
};

export const constraintStructs: Record<string, Struct<Constraint>> = Object.fromEntries(
  Object.keys(CONSTRAINT_RNA).map((type) => [classOf(type), { props: constraintProps(type), methods: { keyframe_insert: keys(insertKeys), keyframe_delete: keys(deleteKeys) } }])
);

/** Adds a constraint of this type to an object, or to a bone it poses */
export function newConstraint(o: Obj, type: string, bone?: number): Constraint {
  const types = SOLVED;
  if (!types.includes(type)) {
    if (!isBlenderConstraint(type)) throw new BpyError('TypeError', `${bone === undefined ? 'Object' : 'PoseBone'}Constraints.new(): error with argument 1, "type" -  enum "${type}" not found in (${types.map((k) => `'${k}'`).join(', ')}, and others not supported here)`);
    throw unsupported(`Constraint '${type}'`, `Supported: ${types.join(', ')}; otherwise work the movement out in the script and key it.`);
  }
  if (type === 'IK' && bone === undefined) throw unsupported("An 'IK' constraint on an object", 'Add it to a posed bone: obj.pose.bones[name].constraints.new("IK").');
  // On a bone Blender's limits and turns start from the pose, on an object from the world
  const c: Constraint = { name: '', type, ...(bone !== undefined && { bone }), mute: false, influence: 1, ownerSpace: bone !== undefined && type === 'CHILD_OF' ? 'POSE' : 'WORLD', targetSpace: 'WORLD', settings: defaultSettings(CONSTRAINT_RNA[type]) };
  c.name = numbered(nameOf(type), (n) => besides(o, c).some((x) => x.name === n));
  o.constraints.push(c);
  return c;
}

/** The constraints of an object, or of a bone it poses */
export function constraintList(o: Obj, p: Place, bone?: number): List {
  const ref = (c: Constraint) => p.s.ref(c, classOf(c.type));
  const all = o.constraints.filter((c) => c.bone === bone);
  const others = () => o.constraints.filter((c) => c.bone !== bone);
  const t = bone === undefined ? 'Object' : 'PoseBone';
  const mine = (v: unknown, raw: unknown, fn: string): Constraint => {
    const c = all.find((x) => x === v);
    if (!c) throw v instanceof Obj || v === null || typeof v !== 'object' ? new BpyError('TypeError', `${t}Constraints.${fn}(): error with argument 1, "constraint" -  Function.constraint expected a Constraint type, not ${pyType(raw)}`) : new BpyError('RuntimeError', `Error: Constraint not found in ${t === 'Object' ? 'object' : 'pose bone'}`);
    return c;
  };
  return objects(all, ref, (c) => c.name, {
    new: (a) => {
      if (a[0] === undefined) throw new BpyError('TypeError', `${t}Constraints.new(): required parameter "type" not specified`);
      return ref(newConstraint(o, str(a[0], 'type'), bone));
    },
    remove: (a, raw) => {
      const c = mine(a[0], raw[0], 'remove');
      o.constraints = o.constraints.filter((x) => x !== c);
    },
    clear: () => {
      o.constraints = others();
    },
    move: (a) => {
      const [from, to] = [int(a[0], 'from_index'), int(a[1], 'to_index')];
      if (!all[from] || !all[to]) throw new BpyError('RuntimeError', `Error: Could not move constraint from index '${from}' to '${to}'`);
      all.splice(to, 0, ...all.splice(from, 1));
      o.constraints = [...others(), ...all];
    },
    copy: (a, raw) => {
      const c = mine(a[0], raw[0], 'copy');
      const made = { ...c, settings: new Map(c.settings), ...(c.inverse && { inverse: [...c.inverse] satisfies Mat4 }), name: numbered(c.name, (n) => all.some((x) => x.name === n)) };
      o.constraints.push(made);
      return ref(made);
    },
    active: () => {
      const last = all.at(-1);
      return last ? ref(last) : null;
    }
  });
}
