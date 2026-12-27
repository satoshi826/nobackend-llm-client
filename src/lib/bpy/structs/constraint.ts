// Constraints of objects and of the bones they pose: the switches all have, and the settings of each type
// (constraint-rna.json)
import '../constraint-action';
import '../constraint-shrinkwrap';
import { renamePaths } from '../animation';
import { bonePath, constraintPath } from '../held';
import { carries, CONSTRAINT_RNA, SOLVED, type Constraint, type ConstraintTarget } from '../constraints';
import { identity, type Mat4 } from '../math';
import { isBlenderConstraint, titled } from '../rna';
import { Action, Armature, BpyError, Curve, Mesh, numbered, Obj, unsupported, type ActionSlot } from '../scene';
import { defaultSettings } from '../settings';
import { ASSIGN, bool, enumOf, int, pointer, pyType, str } from '../values';
import { settingProp } from './modifier';
import { fixed, flag, float, matrixProp, objects, type List, type Place, type Prop, type Props, type Struct } from './struct';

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

/** The slots of an Action constraint's action that an object's own place or a bone's can run from */
const slotsOf = (c: Constraint): ActionSlot[] => {
  const action = c.settings.get('action');
  return action instanceof Action ? action.slots.filter((s) => s.kind === 'OB') : [];
};
const slotIn = (c: Constraint): ActionSlot | undefined => slotsOf(c).find((s) => s.handle === c.settings.get('action_slot_handle'));
const takeSlot = (c: Constraint, slot: ActionSlot | undefined): void => {
  c.settings.set('action_slot_handle', slot?.handle ?? 0);
  if (slot) c.settings.set('last_slot_identifier', `OB${slot.name}`);
};

const actionProps: Props<Constraint> = {
  action: {
    get: (o, p) => {
      const action = o.settings.get('action');
      return p.s.id(action instanceof Action ? action : null);
    },
    set: (o, v, p) => {
      const action = pointer(v, Action, 'Action', p.what);
      o.settings.set('action', action);
      // The slot it ran before, or the one of its owner's name, or the only one there is
      const slots = slotsOf(o);
      const names = [o.settings.get('last_slot_identifier'), `OB${ownerOf(p, o).name}`];
      takeSlot(o, names.map((n) => slots.find((s) => `OB${s.name}` === n)).find(Boolean) ?? (slots.length === 1 ? slots[0] : undefined));
    }
  },
  action_slot: {
    get: (o, p) => {
      const slot = slotIn(o);
      return slot ? p.s.ref(slot, 'ActionSlot') : null;
    },
    set: (o, v) => {
      const slot = slotsOf(o).find((s) => s === v);
      if (v !== null && !slot) throw new BpyError('TypeError', `${ASSIGN} ActionConstraint.action_slot expected a slot of its action for an object`);
      takeSlot(o, slot);
    }
  },
  action_suitable_slots: { get: (o, p) => slotsOf(o).map((s) => p.s.ref(s, 'ActionSlot')) }
};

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
    o[key] = enumOf(v, all, ASSIGN);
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
    space_object: {
      get: (o, p) => {
        const v = o.settings.get('space_object');
        return p.s.id(v instanceof Obj ? v : null);
      },
      set: (o, v, p) => void o.settings.set('space_object', pointer(v, Obj, 'Object', p.what))
    },
    space_subtarget: { get: (o) => o.settings.get('space_subtarget') ?? '', set: (o, v, p) => void o.settings.set('space_subtarget', str(v, p.what)) },
    is_valid: { get: (o) => (o.targets ? carries(o.targets) : !('target' in (CONSTRAINT_RNA[type] ?? {})) || o.settings.get('target') instanceof Obj) },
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
  if (type === 'ACTION') {
    Object.assign(props, actionProps);
    // As in Blender, the way of mixing also sets the space: the world for what is added after, else the owner's own
    const mix = props.mix_mode;
    if (mix) props.mix_mode = { ...mix, set: (o, v, p) => {
      mix.set?.(o, v, p);
      const to = o.settings.get('mix_mode');
      o.ownerSpace = to === 'AFTER' || to === 'AFTER_FULL' ? 'WORLD' : 'LOCAL';
    } };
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
const targetsOf = (o: Constraint, p: Place): List => {
  const all = o.targets ?? [];
  const ref = (t: ConstraintTarget) => p.s.ref(t, 'ConstraintTargetBone');
  return objects(all, ref, undefined, {
    new: (a) => {
      if (a.length) throw new BpyError('TypeError', `ArmatureConstraintTargets.new(): takes at most 0 arguments, got ${a.length}`);
      const t = { target: null, subtarget: '', weight: 1 };
      all.push(t);
      return ref(t);
    },
    remove: (a) => {
      const i = all.findIndex((t) => t === a[0]);
      if (i < 0) throw new BpyError('RuntimeError', 'Error: Target is not in the constraint target list');
      all.splice(i, 1);
    },
    clear: () => void all.splice(0)
  });
};
export const constraintStructs: Record<string, Struct<Constraint> | Struct<ConstraintTarget>> = {
  ...Object.fromEntries(Object.keys(CONSTRAINT_RNA).map((type) => [classOf(type), { props: constraintProps(type), ...(type === 'ARMATURE' && { lists: { targets: targetsOf } }) } satisfies Struct<Constraint>])),
  ConstraintTargetBone: {
    props: {
      // Blender takes no notice of what is no armature, nor of the bone the constraint is on
      target: { get: (o, p) => p.s.id(o.target), set: (o, v, p) => {
        const to = pointer(v, Obj, 'Object', p.what);
        if (!to || to.data instanceof Armature) o.target = to;
      } },
      subtarget: { get: (o) => o.subtarget, set: (o, v, p) => {
        const name = str(v, p.what);
        const owner = p.s.blend.objects.find((x) => x.constraints.some((c) => c.targets?.includes(o)));
        const bone = owner?.constraints.find((c) => c.targets?.includes(o))?.bone;
        if (!owner || bone === undefined || o.target !== owner || boneName(owner, bone) !== name) o.subtarget = name;
      } },
      weight: float('weight', 0, 1)
    }
  } satisfies Struct<ConstraintTarget>
};

/** Adds a constraint of this type to an object, or to a bone it poses */
export function newConstraint(o: Obj, type: string, bone?: number): Constraint {
  const types = SOLVED;
  if (!types.includes(type)) {
    if (!isBlenderConstraint(type)) throw new BpyError('TypeError', `${bone === undefined ? 'Object' : 'PoseBone'}Constraints.new(): error with argument 1, "type" -  enum "${type}" not found in (${types.map((k) => `'${k}'`).join(', ')}, and others not supported here)`);
    throw unsupported(`Constraint '${type}'`, `Supported: ${types.join(', ')}; otherwise work the movement out in the script and key it.`);
  }
  if ((type === 'IK' || type === 'SPLINE_IK') && bone === undefined) throw unsupported(`An '${type}' constraint on an object`, `Add it to a posed bone: obj.pose.bones[name].constraints.new("${type}").`);
  // On a bone Blender's limits and turns start from the pose, on an object from the world
  const c: Constraint = { name: '', type, ...(bone !== undefined && { bone }), mute: false, influence: 1, ownerSpace: bone !== undefined && type === 'CHILD_OF' ? 'POSE' : 'WORLD', targetSpace: 'WORLD', settings: defaultSettings(CONSTRAINT_RNA[type]), ...(type === 'ARMATURE' && { targets: [] }) };
  if (type === 'ACTION' && bone !== undefined) {
    c.ownerSpace = 'LOCAL';
    c.settings.set('mix_mode', 'BEFORE_SPLIT');
  }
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
      const made = { ...c, settings: new Map(c.settings), ...(c.inverse && { inverse: [...c.inverse] satisfies Mat4 }), ...(c.targets && { targets: c.targets.map((t) => ({ ...t })) }), name: numbered(c.name, (n) => all.some((x) => x.name === n)) };
      o.constraints.push(made);
      return ref(made);
    },
    active: () => {
      const last = all.at(-1);
      return last ? ref(last) : null;
    }
  });
}
