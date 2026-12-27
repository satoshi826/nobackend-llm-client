// bpy.ops.mesh: the operators of edit mode that select
import { SELECT_MODES } from '../bmesh';
import { changeMode, ofMode, selectOnly } from '../select';
import { edit, everything } from './mesh';
import { CANCELLED, editedMeshes, FINISHED, type OpFn } from './operator';

export const SELECT_OPS: Record<string, OpFn> = {
  'mesh.select_all': edit((bm, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    if (action === 'INVERT') {
      selectOnly(bm, ofMode(bm).filter((x) => !x.select));
      return;
    }
    const on = action === 'TOGGLE' ? !bm.verts.all.some((v) => v.select) : action === 'SELECT';
    for (const x of everything(bm)) x.select = on;
  }),
  'mesh.select_mode': (s, a) => {
    const all = editedMeshes(s, a.op);
    const type = a.enum('type', SELECT_MODES, 'VERT');
    a.onlyDefault('use_expand', false, 'Leave it off, and select what is wanted in the new mode.');
    a.enum('action', ['DISABLE', 'ENABLE', 'TOGGLE'], 'TOGGLE', ['ENABLE', 'TOGGLE']);
    const now = s.blend.selectMode;
    const to = a.bool('use_extend', false) ? SELECT_MODES.filter((m) => m === type || now.includes(m)) : [type];
    if (to.join() === now.join()) return CANCELLED;
    for (const { bm } of all) changeMode(bm, to);
    s.blend.selectMode = to;
    return FINISHED;
  }
};
