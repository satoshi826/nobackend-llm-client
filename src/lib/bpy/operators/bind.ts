// bpy.ops.object: what binds a modifier to the mesh as it is now, and lets it go again
import { givenTo } from '../modifiers';
import { Mesh, unsupported, type Modifier } from '../scene';
import type { OpArgs } from './args';
import { CANCELLED, FINISHED, pollFailed, type OpFn } from './operator';
import type { Session } from '../api';

/** The active mesh object's modifier that the operator names. A bound one it has let go of already */
function named(s: Session, a: OpArgs, type: string): { m: Modifier; let: boolean } | undefined {
  const o = s.blend.viewLayer.active;
  if (!o || !(o.data instanceof Mesh)) throw pollFailed(a.op);
  const name = a.str('modifier', '');
  const m = o.modifiers.find((x) => x.name === name && x.type === type);
  return m && { m, let: m.settings.delete('bound') };
}
const onlyInBlender = (type: string, then: string): OpFn => (s, a) => {
  const found = named(s, a, type);
  if (!found) return CANCELLED;
  if (!found.let) throw unsupported(a.op, then);
  return FINISHED;
};

export const BIND_OPS: Record<string, OpFn> = {
  'object.correctivesmooth_bind': (s, a) => {
    const found = named(s, a, 'CORRECTIVE_SMOOTH');
    const o = s.blend.viewLayer.active;
    if (!found || !(o?.data instanceof Mesh)) return CANCELLED;
    // By another rest it has nothing to bind
    if (!found.let && found.m.settings.get('rest_source') === 'BIND') found.m.settings.set('bound', givenTo(o, o.data, found.m).co.slice());
    return FINISHED;
  },
  'object.surfacedeform_bind': onlyInBlender('SURFACE_DEFORM', 'Give the mesh the weights of its target with bpy.ops.object.data_transfer, and the same Armature modifier.'),
  'object.meshdeform_bind': onlyInBlender('MESH_DEFORM', 'Use a Lattice modifier instead.')
};
