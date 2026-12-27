// bpy.ops.uv
import type { BMesh } from '../bmesh';
import type { MeshData } from '../mesh';
import type { Mesh } from '../scene';
import { smartProject } from '../uv-smart';
import { editedMeshes, FINISHED, type OpFn } from './operator';

/** What works on the UVs of a whole mesh, on one that is edited */
function onMesh(me: Mesh, bm: BMesh, run: (m: MeshData) => void): void {
  const m = Object.assign(bm.toMesh(), { activeUv: me.data.activeUv });
  run(m);
  bm.uvLayers = m.uvLayers.map((l) => l.name);
  bm.faces.all.forEach((f) => {
    for (const { name, uv } of m.uvLayers) f.uv.set(name, [...uv.subarray(f.loopStart * 2, (f.loopStart + f.verts.length) * 2)]);
  });
}

export const UV_OPS: Record<string, OpFn> = {
  'uv.smart_project': (s, a) => {
    const all = editedMeshes(s, a.op);
    const angleLimit = a.num('angle_limit', (66 * Math.PI) / 180, 0, Math.PI / 2);
    const other = [
      a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED') !== 'SCALED' && 'margin_method',
      a.enum('rotate_method', ['AXIS_ALIGNED', 'AXIS_ALIGNED_X', 'AXIS_ALIGNED_Y'], 'AXIS_ALIGNED_Y') !== 'AXIS_ALIGNED_Y' && 'rotate_method',
      a.num('area_weight', 0, 0, 1) > 0 && 'area_weight',
      !a.bool('correct_aspect', true) && 'correct_aspect',
      a.bool('scale_to_bounds', false) && 'scale_to_bounds'
    ].filter(Boolean);
    // Not Blender's: the layout is our own, and has none of these
    if (other.length) s.messages.push(`Warning: uv.smart_project ignored ${other.join(', ')}: it lays the islands out in its own way.`);
    const margin = a.num('island_margin', 0, 0, 1);
    for (const { me, bm } of all) onMesh(me, bm, (m) => smartProject(m, { angleLimit, margin }));
    return FINISHED;
  }
};
