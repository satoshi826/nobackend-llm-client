// What the operators of every module share
import type { Session } from '../api';
import { setMode } from '../armature';
import { f32v } from '../math';
import { Armature, BpyError, Mesh, unsupported, type ObjectData } from '../scene';
import type { OpArgs } from './args';

export type OpFn = (s: Session, a: OpArgs) => unknown;
export const FINISHED = ['FINISHED'];
export const CANCELLED = ['CANCELLED'];

export const pollFailed = (op: string): BpyError => new BpyError('RuntimeError', `Operator bpy.ops.${op}.poll() failed, context is incorrect`);

/** The mesh in edit mode, which the operators of that mode work on */
export function editedMesh(s: Session, op: string): Mesh {
  const me = s.blend.viewLayer.active?.data;
  if (s.blend.mode !== 'EDIT' || !(me instanceof Mesh)) throw pollFailed(op);
  return me;
}

/** Adds an object as the primitive operators do: deselects all, links it to the active collection, makes it active and selected */
export function addObject(s: Session, name: string, data: ObjectData, args: OpArgs): unknown {
  const b = s.blend;
  const editing = b.mode === 'EDIT' ? b.viewLayer.active : null;
  if (editing?.data instanceof Armature) setMode(b, editing, 'OBJECT');
  else if (editing) throw unsupported('Adding primitives in edit mode', 'Switch to object mode first: bpy.ops.object.mode_set(mode="OBJECT").');
  const o = b.newObject(name, data);
  b.link(b.activeCollection, o);
  for (const x of b.sceneObjects()) b.viewLayer.selected.delete(x);
  b.viewLayer.selected.add(o);
  b.viewLayer.active = o;
  o.location = f32v(args.vec('location', b.cursor));
  o.rotationEuler = f32v(args.vec('rotation', [0, 0, 0]));
  const sc = args.vec('scale', [0, 0, 0]);
  // Blender takes no notice of it for other objects
  if (data instanceof Mesh && (sc[0] || sc[1] || sc[2])) o.scale = f32v(sc);
  args.enum('align', ['WORLD', 'VIEW', 'CURSOR'], 'WORLD', ['WORLD']);
  const edit = args.bool('enter_editmode', false);
  if (edit && data instanceof Armature) setMode(b, o, 'EDIT');
  else if (edit) throw unsupported('enter_editmode=True', 'Edit the mesh with bmesh instead (bmesh.new(), bm.from_mesh(obj.data)).');
  return FINISHED;
}
