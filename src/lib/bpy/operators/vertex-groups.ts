// bpy.ops.object.vertex_group_*
import type { Session } from '../api';
import type { BMesh } from '../bmesh';
import { BpyError, Lattice, Mesh, numbered, unsupported } from '../scene';
import { flushSelect } from '../select';
import { namedGroups, removeGroup, weigh, weightIn } from '../vertex-groups';
import { activeObject, CANCELLED, FINISHED, pollFailed, type OpFn } from './operator';

/** The mesh of the active object, which is the only one these work on */
function grouped(s: Session, op: string): Mesh {
  const { data } = activeObject(s, op, 'No active editable object');
  if (data instanceof Lattice) throw unsupported('Vertex groups on a lattice', 'Give the groups to the meshes it bends.');
  if (!(data instanceof Mesh)) throw pollFailed(op, 'Object type does not support vertex groups');
  return data;
}

/** The same in edit mode, with the index of its active group (-1: it has none) */
function weighted(s: Session, op: string): { bm: BMesh; count: number; active: number; locked: boolean } {
  const me = grouped(s, op);
  if (!me.edit) throw pollFailed(op);
  const groups = namedGroups(me);
  const active = groups.findIndex((g) => g.id === me.data.activeGroup);
  return { bm: me.edit, count: groups.length, active, locked: groups[active]?.locked === true };
}
const LOCKED = 'The active vertex group is locked';

/** Selects or deselects the vertices of the active group, and what they make */
const choose = (on: boolean): OpFn => (s, a) => {
  const { bm, active } = weighted(s, a.op);
  for (const v of bm.verts.all) if (!v.hide && weightIn(v, active) !== undefined) v.select = on;
  flushSelect(bm, on);
  return FINISHED;
};

export const VERTEX_GROUP_OPS: Record<string, OpFn> = {
  'object.vertex_group_add': (s, a) => {
    const { data } = grouped(s, a.op);
    data.activeGroup = data.addGroup(numbered('Group', (n) => data.groups.some((g) => g.name === n))).id;
    return FINISHED;
  },
  'object.vertex_group_remove': (s, a) => {
    const me = grouped(s, a.op);
    const groups = namedGroups(me);
    if (!groups.length) throw pollFailed(a.op, 'Object has no vertex groups');
    const all = a.bool('all', false);
    const unlocked = a.bool('all_unlocked', false);
    const { activeGroup } = me.data;
    for (const g of groups.filter((x) => all || (unlocked ? !x.locked : x.id === activeGroup))) removeGroup(me, g);
    return FINISHED;
  },
  'object.vertex_group_assign': (s, a) => {
    const { bm, active, locked } = weighted(s, a.op);
    if (locked) throw pollFailed(a.op, LOCKED);
    if (active < 0) throw new BpyError('RuntimeError', 'Error: No active vertex group to operate on');
    for (const v of bm.verts.all) if (v.select) weigh(v, active, s.blend.scene.vertexGroupWeight);
    return FINISHED;
  },
  'object.vertex_group_remove_from': (s, a) => {
    const { bm, count, active, locked } = weighted(s, a.op);
    if (locked) throw pollFailed(a.op, LOCKED);
    const ofAll = a.bool('use_all_groups', false);
    // Of all groups it takes the selected vertices only
    const every = a.bool('use_all_verts', false) && !ofAll;
    if (active < 0) return CANCELLED;
    for (const v of bm.verts.all) if (v.select || every) for (const i of ofAll ? Array.from({ length: count }, (_, k) => k) : [active]) weigh(v, i);
    return FINISHED;
  },
  'object.vertex_group_select': choose(true),
  'object.vertex_group_deselect': choose(false)
};
