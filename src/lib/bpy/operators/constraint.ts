// bpy.ops for constraints: adding one, and taking a target as it is now for no move (Child Of)
import type { Session } from '../api';
import type { Constraint } from '../constraints';
import { identity } from '../math';
import { Armature, BpyError, type Obj } from '../scene';
import { settleConstraints } from '../stands';
import { newConstraint } from '../structs/constraint';
import type { OpArgs } from './args';
import { CANCELLED, FINISHED, type OpFn } from './operator';

const activeOf = (s: Session, op: string): Obj => {
  const o = s.blend.viewLayer.active;
  if (!o) throw new BpyError('RuntimeError', `Operator bpy.ops.${op}.poll() Context missing active object`);
  return o;
};
/** The id of the active posed bone, in pose mode */
const activeBone = (s: Session, o: Obj): number | undefined => (s.blend.mode === 'POSE' && o.data instanceof Armature && o.data.active ? o.data.active : undefined);

/** The Child Of an operator names, on the active object or on its active posed bone */
function childOf(s: Session, a: OpArgs, op: string): { o: Obj; c: Constraint } {
  const o = activeOf(s, op);
  const name = a.str('constraint', '');
  const ofBone = a.enum('owner', ['OBJECT', 'BONE'], 'OBJECT') === 'BONE';
  const bone = ofBone ? activeBone(s, o) : undefined;
  const c = o.constraints.find((x) => x.name === name && x.type === 'CHILD_OF' && x.bone === bone && (bone !== undefined || !ofBone));
  const onBone = !c && o.constraints.some((x) => x.name === name && x.type === 'CHILD_OF' && x.bone !== undefined);
  if (!c) throw new BpyError('RuntimeError', `Error: Could not find constraint data for Child-Of ${op.includes('set') ? 'Set' : 'Clear'} Inverse${onBone ? ". For a bone's, be in pose mode with that bone active, and give owner='BONE'" : ''}`);
  return { o, c };
}

export const CONSTRAINT_OPS: Record<string, OpFn> = {
  'object.constraint_add': (s, a) => {
    const o = activeOf(s, 'object.constraint_add');
    const type = a.str('type', '');
    if (!type) return CANCELLED;
    newConstraint(o, type);
    return FINISHED;
  },
  'object.constraints_clear': (s) => {
    activeOf(s, 'object.constraints_clear');
    for (const o of s.blend.selectedObjects()) o.constraints = o.constraints.filter((c) => c.bone !== undefined);
    return FINISHED;
  },
  'pose.constraint_add': (s, a) => {
    const o = activeOf(s, 'pose.constraint_add');
    const bone = activeBone(s, o);
    if (!bone) throw new BpyError('RuntimeError', 'Error: No active pose bone to add a constraint to');
    const type = a.str('type', '');
    if (!type) return CANCELLED;
    newConstraint(o, type, bone);
    return FINISHED;
  },
  'constraint.childof_set_inverse': (s, a) => {
    const { o, c } = childOf(s, a, 'constraint.childof_set_inverse');
    c.settings.set('set_inverse_pending', true);
    settleConstraints([o]);
    return FINISHED;
  },
  'constraint.childof_clear_inverse': (s, a) => {
    const { c } = childOf(s, a, 'constraint.childof_clear_inverse');
    c.inverse = identity();
    return FINISHED;
  }
};
