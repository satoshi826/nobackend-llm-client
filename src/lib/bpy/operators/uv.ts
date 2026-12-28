// bpy.ops.uv, and the UV maps of a mesh by bpy.ops.mesh
import type { BMesh, BMFace } from '../bmesh';
import type { Session } from '../api';
import { at, f32, length, sub, transformDir, type Vec3 } from '../math';
import type { MeshData } from '../mesh';
import { settleEdits } from '../mode';
import { Image, Mesh, unsupported, type Material, type Obj } from '../scene';
import { removeUv } from '../structs/attribute';
import { addUv } from '../structs/mesh';
import { smartProject } from '../uv-smart';
import { unwrap } from '../uv-unwrap';
import type { OpArgs } from './args';
import { CANCELLED, editedMeshes, FINISHED, pollFailed, type OpFn } from './operator';

const MOST_MAPS = 8;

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

interface Box {
  /** The least and greatest along each axis */
  box: [number, number][];
  middle: Vec3;
}

/** Lays the selected faces out by where they are: `place` gives the UVs of each, in the square from 0 to 1 */
function project(s: Session, a: OpArgs, place: (faces: BMFace[], box: Box, o: Obj, first: boolean) => number[][]): string[] {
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
    const [x, y, z] = [range(cos.map((c) => c[0])), range(cos.map((c) => c[1])), range(cos.map((c) => c[2]))];
    const middle: Vec3 = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2];
    const uvs = place(faces, { box: [x, y, z], middle }, o, !i).map((uv, n) => {
      const wide = correct ? aspect(o.slotMaterialAt(faces[n]?.materialIndex ?? 0)) : 1;
      return uv.map((c, k) => (c - 0.5) * Math.min(1, k % 2 ? wide : 1 / wide) + 0.5);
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
}

/** Projects from the axis of a sphere or cylinder: across by the turn about it, up as `height` says of a place seen from the middle */
function around(s: Session, a: OpArgs, height: (p: Vec3) => number): string[] {
  const direction = a.enum('direction', ['VIEW_ON_EQUATOR', 'VIEW_ON_POLES', 'ALIGN_TO_OBJECT'], 'VIEW_ON_EQUATOR');
  const zy = a.enum('align', ['POLAR_ZX', 'POLAR_ZY'], 'POLAR_ZX') === 'POLAR_ZY';
  const fan = a.enum('pole', ['PINCH', 'FAN'], 'PINCH') === 'FAN';
  if (a.bool('seam', false)) throw unsupported(`${a.op}(seam=True)`, 'Leave it out: without it, too, a face that crosses the back is kept whole.');
  const start = (direction === 'ALIGN_TO_OBJECT' ? 0.25 : 0.5) + (zy && direction !== 'VIEW_ON_EQUATOR' ? 0.25 : 0);
  return project(s, a, (faces, { middle }, o) => {
    // Without a window the view looks down the world's z
    const seen = (co: Vec3): Vec3 => {
      const p = sub(co, middle);
      if (direction === 'ALIGN_TO_OBJECT') return p;
      const [x, y, z] = transformDir(o.matrixWorld, p);
      return direction === 'VIEW_ON_POLES' ? [x, y, z] : zy ? [z, y, -x] : [z, x, y];
    };
    return faces.map((f) => {
      const ps = f.verts.map((v) => seen(v.co));
      const poles = ps.map((p) => Math.hypot(p[0], p[1]) <= 4e-6 * length(p));
      const turns = ps.map(([x, y], i) => {
        const u = f32(start + f32(Math.atan2(y, x) / 2 / Math.PI));
        return poles[i] ? 0.5 : f32(u - Math.floor(u));
      });
      const us = joined(turns);
      // Fanned, a corner on the axis is between those beside it
      if (fan) {
        const n = us.length;
        poles.forEach((pole, i) => {
          const beside = pole ? [(i + n - 1) % n, (i + 1) % n].filter((j) => !poles[j]).map((j) => at(us, j)) : [];
          if (beside.length) us[i] = beside.reduce((sum, u) => sum + u) / beside.length;
        });
      }
      return ps.flatMap((p, i) => [at(us, i), height(p)]);
    });
  });
}

/**
 * The turns of a face's corners, from 0 to 1, brought together where it crosses the end of the turn: some go on past 1,
 * so that the face stays whole on the map. Those are the corners more than half a turn before the middle of the ones
 * that lie within half a turn of the last
 */
function joined(turns: number[]): number[] {
  const last = Math.max(...turns);
  const middle = (last + Math.min(...turns.filter((u) => last - u <= 0.5))) / 2;
  return turns.map((u) => (middle - u > 0.5 ? u + 1 : u));
}

/** The active object's mesh, which has any UV maps a script gave it through a bmesh of edit mode */
function mapped(s: Session, op: string): Mesh {
  const me = s.blend.viewLayer.active?.data;
  if (!(me instanceof Mesh)) throw pollFailed(op);
  if (me.edit) settleEdits(s.blend);
  return me;
}

export const UV_OPS: Record<string, OpFn> = {
  'mesh.uv_texture_add': (s, a) => {
    const me = mapped(s, a.op);
    if (me.data.uvLayers.length >= MOST_MAPS) {
      s.messages.push(`Warning: Cannot add more than ${MOST_MAPS} UV maps`);
      return CANCELLED;
    }
    const { renderUv } = me.data;
    const none = !me.edit && (!me.data.uvLayers.length || renderUv < 0);
    addUv(me, 'UVMap', true);
    // As in Blender, renders do not take the first one until something else on the mesh is changed
    if (none) me.data.renderUv = -1;
    me.data.activeUv = me.data.uvLayers.length - 1;
    return FINISHED;
  },
  'mesh.uv_texture_remove': (s, a) => {
    const me = mapped(s, a.op);
    if (!me.data.uvLayers.length) throw pollFailed(a.op);
    removeUv(me, me.data.activeUv);
    return FINISHED;
  },
  'uv.cube_project': (s, a) => {
    const given = a.num('cube_size', 1, 0);
    return project(s, a, (faces, { box, middle }, _, first) => {
      // Left out, it is the size of what is projected: only of the first mesh, as in Blender
      const size = (a.kw.cube_size === undefined && first ? Math.max(...box.map(([l, h]) => h - l)) : given) || 1;
      const place = (co: Vec3, x: number): number => (at(co, x) - at(middle, x)) / size + 0.5;
      return faces.map((f) => {
        const axis = facing(f.normal);
        return f.verts.flatMap(({ co }) => [place(co, axis === 0 ? 1 : 0), place(co, axis === 2 ? 1 : 2)]);
      });
    });
  },
  'uv.sphere_project': (s, a) => around(s, a, ([x, y, z]) => 1 - Math.acos(Math.max(-1, Math.min(1, z / (Math.hypot(x, y, z) || 1)))) / Math.PI),
  'uv.cylinder_project': (s, a) => {
    // As in Blender, along the object's own axis no radius has an effect
    const radius = a.num('radius', 1, 0) && a.kw.direction !== 'ALIGN_TO_OBJECT' ? a.num('radius', 1, 0) : 1;
    return around(s, a, ([, , z]) => (z / radius + 1) / 2);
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
