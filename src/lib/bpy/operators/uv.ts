// bpy.ops.uv
import type { BMesh } from '../bmesh';
import type { Session } from '../api';
import { at, type Vec3 } from '../math';
import type { MeshData } from '../mesh';
import { Image, type Material, type Mesh } from '../scene';
import { smartProject } from '../uv-smart';
import { unwrap } from '../uv-unwrap';
import { editedMeshes, FINISHED, type OpFn } from './operator';

/** The first UV map a mesh gets is its active one */
function readyForUvs(me: Mesh, bm: BMesh): void {
  if (!bm.uvLayers.length) me.data.activeUv = me.data.renderUv = 0;
}

/** What works on the UVs of a whole mesh, on one that is edited */
function onMesh(me: Mesh, bm: BMesh, run: (m: MeshData) => void): void {
  readyForUvs(me, bm);
  const m = Object.assign(bm.toMesh(), { activeUv: me.data.activeUv });
  run(m);
  bm.uvLayers = m.uvLayers.map((l) => l.name);
  bm.faces.all.forEach((f) => {
    for (const { name, uv } of m.uvLayers) f.uv.set(name, [...uv.subarray(f.loopStart * 2, (f.loopStart + f.verts.length) * 2)]);
  });
}

/** How much wider than high the picture is that a material's active node shows */
function aspect(m: Material | null): number {
  const image = m?.activeTexture?.props.get('image');
  return image instanceof Image && image.width && image.height ? image.width / image.height : 1;
}

/** The least and greatest of some numbers */
const range = (n: number[]): [number, number] => n.reduce<[number, number]>(([l, h], x) => [Math.min(l, x), Math.max(h, x)], [Infinity, -Infinity]);

/** The axis a face looks along the most; between two alike the later one */
const facing = (n: Vec3): number => {
  const [x, y, z] = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
  return z >= x && z >= y ? 2 : y >= x ? 1 : 0;
};

/** The layouts are our own, and have none of these */
const ignored = (s: Session, op: string, names: (string | false)[]): void => {
  const given = names.filter(Boolean);
  if (given.length) s.messages.push(`Warning: ${op.replace('bpy.ops.', '')} ignored ${given.join(', ')}: it lays the islands out in its own way.`);
};

export const UV_OPS: Record<string, OpFn> = {
  'uv.cube_project': (s, a) => {
    const given = a.num('cube_size', 1, 0);
    const correct = a.bool('correct_aspect', true);
    const clip = a.bool('clip_to_bounds', false);
    const fit = a.bool('scale_to_bounds', false);
    editedMeshes(s, a.op).forEach(({ o, me, bm }, i) => {
      const faces = bm.faces.all.filter((f) => f.select);
      if (!faces.length) return;
      readyForUvs(me, bm);
      const layer = bm.uvLayers[me.data.activeUv] ?? bm.uvLayers[0] ?? 'UVMap';
      if (!bm.uvLayers.length) bm.uvLayers.push(layer);
      const cos = faces.flatMap((f) => f.verts.map((v) => v.co));
      const box = [0, 1, 2].map((x) => range(cos.map((c) => at(c, x))));
      // Left out, it is the size of what is projected: only of the first mesh, as in Blender
      const size = (a.kw.cube_size === undefined && !i ? Math.max(...box.map(([l, h]) => h - l)) : given) || 1;
      const middle = box.map(([l, h]) => (l + h) / 2);
      const uvs = faces.map((f) => {
        const axis = facing(f.normal);
        const wide = correct ? aspect(o.slotMaterialAt(f.materialIndex)) : 1;
        const place = (co: Vec3, x: number, by: number): number => ((at(co, x) - at(middle, x)) / size) * by + 0.5;
        return f.verts.flatMap(({ co }) => [place(co, axis === 0 ? 1 : 0, Math.min(1, 1 / wide)), place(co, axis === 2 ? 1 : 2, Math.min(1, wide))]);
      });
      const bounds = [0, 1].map((k) => range(uvs.flat().filter((_, n) => n % 2 === k)));
      const kept = (c: number, n: number): number => {
        const [l, h] = bounds[n % 2] ?? [0, 1];
        if (fit) return (c - l) / (h - l || 1);
        return clip ? Math.min(1, Math.max(0, c)) : c;
      };
      faces.forEach((f, n) => f.uv.set(layer, (uvs[n] ?? []).map(kept)));
    });
    return FINISHED;
  },
  'uv.smart_project': (s, a) => {
    const all = editedMeshes(s, a.op);
    const angleLimit = a.num('angle_limit', (66 * Math.PI) / 180, 0, Math.PI / 2);
    const other = [
      a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED') !== 'SCALED' && 'margin_method',
      a.enum('rotate_method', ['AXIS_ALIGNED', 'AXIS_ALIGNED_X', 'AXIS_ALIGNED_Y'], 'AXIS_ALIGNED_Y') !== 'AXIS_ALIGNED_Y' && 'rotate_method',
      a.num('area_weight', 0, 0, 1) > 0 && 'area_weight',
      !a.bool('correct_aspect', true) && 'correct_aspect',
      a.bool('scale_to_bounds', false) && 'scale_to_bounds'
    ];
    ignored(s, a.op, other);
    const margin = a.num('island_margin', 0, 0, 1);
    for (const { me, bm } of all) onMesh(me, bm, (m) => smartProject(m, { angleLimit, margin }));
    return FINISHED;
  },
  'uv.unwrap': (s, a) => {
    const all = editedMeshes(s, a.op);
    const kind = a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED');
    const other = [
      a.enum('method', ['ANGLE_BASED', 'CONFORMAL', 'MINIMUM_STRETCH'], 'ANGLE_BASED') === 'MINIMUM_STRETCH' && "method='MINIMUM_STRETCH'",
      kind === 'ADD' && "margin_method='ADD'",
      !a.bool('correct_aspect', true) && 'correct_aspect',
      a.bool('use_subsurf_data', false) && 'use_subsurf_data',
      a.bool('use_original_bounds', false) && 'use_original_bounds',
      a.bool('no_flip', false) && 'no_flip',
      a.bool('use_weights', false) && 'use_weights'
    ];
    ignored(s, a.op, other);
    // Scaled, a margin comes out about a fifth as wide in Blender
    const margin = a.num('margin', 0.001, 0, 1) * (kind === 'FRACTION' ? 1 : 0.2);
    let cut = 0;
    for (const { me, bm } of all) onMesh(me, bm, (m) => (cut += unwrap(m, margin)));
    if (cut) s.messages.push(`Warning: uv.unwrap cut ${cut} ${cut === 1 ? 'piece that does' : 'pieces that do'} not lie flat into patches. Mark seams (bpy.ops.mesh.mark_seam) to say where to cut.`);
    return FINISHED;
  }
};
