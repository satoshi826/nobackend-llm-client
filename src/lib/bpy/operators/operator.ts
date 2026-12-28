// What the operators of every module share
import type { Session } from '../api';
import type { BMesh } from '../bmesh';
import { eulerToMat, f32v, mul, translation, type Mat4 } from '../math';
import { objectsInMode, setMode } from '../mode';
import { Armature, BpyError, Mesh, unsupported, type Obj, type ObjectData } from '../scene';
import type { OpArgs } from './args';

export type OpFn = (s: Session, a: OpArgs) => unknown;
export const FINISHED = ['FINISHED'];
export const CANCELLED = ['CANCELLED'];
export const PASS_THROUGH = ['PASS_THROUGH'];

export const INCORRECT = 'failed, context is incorrect';
export const HIDDEN = 'Cannot edit hidden object';
export const pollFailed = (op: string, why = INCORRECT): BpyError => new BpyError('RuntimeError', `Operator bpy.ops.${op}.poll() ${why}`);

/** The active object, without which the operator says what is missing */
export function activeObject(s: Session, op: string, why = 'Context missing active object'): Obj {
  const o = s.blend.viewLayer.active;
  if (!o) throw pollFailed(op, why);
  return o;
}

/** A mesh in edit mode, and the object by which it is */
export interface Edited {
  o: Obj;
  me: Mesh;
  bm: BMesh;
}
/** The meshes in edit mode, which the operators of that mode work on: the active object's first */
export function editedMeshes(s: Session, op: string): Edited[] {
  const all = objectsInMode(s.blend).flatMap((o) => (o.data instanceof Mesh && o.data.edit ? [{ o, me: o.data, bm: o.data.edit }] : []));
  if (s.blend.mode !== 'EDIT' || !all.length) throw pollFailed(op);
  return all;
}

/** Where an operator that adds something puts it */
export function placed(s: Session, args: OpArgs): Mat4 {
  args.enum('align', ['WORLD', 'VIEW', 'CURSOR'], 'WORLD', ['WORLD']);
  return mul(translation(args.vec('location', s.blend.cursor)), eulerToMat(args.vec('rotation', [0, 0, 0])));
}

/** Adds an object as the operators that add one do: deselects all, links it to the active collection, makes it active and selected */
export function addObject(s: Session, name: string, data: ObjectData, args: OpArgs): unknown {
  const b = s.blend;
  const editing = b.mode === 'EDIT' ? b.viewLayer.active : null;
  if (editing?.data instanceof Armature) setMode(b, editing, 'OBJECT');
  else if (editing) throw pollFailed(args.op);
  const o = b.newObject(name, data);
  b.link(b.activeCollection, o);
  for (const x of b.sceneObjects()) b.viewLayer.selected.delete(x);
  b.viewLayer.selected.add(o);
  b.viewLayer.active = o;
  o.location = f32v(args.vec('location', b.cursor));
  o.rotationEuler = f32v(args.vec('rotation', [0, 0, 0]));
  // Blender takes no notice of it but for a mesh, which has it in its vertices
  args.any('scale');
  args.enum('align', ['WORLD', 'VIEW', 'CURSOR'], 'WORLD', ['WORLD']);
  if (args.bool('enter_editmode', false)) {
    if (!(data instanceof Armature || data instanceof Mesh)) throw unsupported('enter_editmode=True', 'Change obj.data from object mode.');
    setMode(b, o, 'EDIT');
  }
  return FINISHED;
}
