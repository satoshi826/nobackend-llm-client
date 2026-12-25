// bpy.ops and bmesh.ops by name: what running one does around the operator itself
import type { Session } from '../api';
import { BMesh } from '../bmesh';
import { isBlenderBmeshOp, isBlenderOp } from '../rna';
import { BpyError, unsupported } from '../scene';
import { ARGS, checkArgs, OpArgs } from './args';
import { BAKE_OPS } from './bake';
import { BMESH_OPS } from './bmesh';
import { CONSTRAINT_OPS } from './constraint';
import { CURVE_OPS } from './curve';
import { FILE_OPS } from './file';
import { MESH_OPS } from './mesh';
import { METABALL_OPS } from './metaball';
import { OBJECT_OPS } from './object';
import { pollFailed, type OpFn } from './operator';

const OPERATORS: Record<string, OpFn | undefined> = { ...OBJECT_OPS, ...MESH_OPS, ...FILE_OPS, ...CURVE_OPS, ...METABALL_OPS, ...CONSTRAINT_OPS, ...BAKE_OPS };
/** Operators Blender runs in object mode only */
const OBJECT_MODE_ONLY = new Set(['object.select_all', 'object.shade_smooth', 'object.shade_flat', 'object.shade_smooth_by_angle', 'object.shade_auto_smooth', 'object.transform_apply']);
/** Operators that change nothing of bpy.data, or set whether it is saved themselves */
const LEAVES_CLEAN = new Set(['export_scene.gltf', 'wm.save_mainfile', 'wm.save_as_mainfile', 'wm.open_mainfile']);
const KNOWN_OP_MODULES = new Set(['object', 'mesh', 'wm', 'export_scene', 'import_scene', 'transform', 'uv', 'curve', 'material', 'scene', 'view3d', 'node', 'render', 'collection', 'outliner', 'world', 'screen', 'ed', 'file', 'sculpt', 'paint', 'anim', 'armature', 'pose', 'image', 'texture', 'geometry', 'cycles', 'constraint', 'nla']);

/** What does the same as an edit mode operator */
const IN_BMESH: Record<string, string> = {
  normals_make_consistent: 'recalc_face_normals(bm, faces=bm.faces)',
  flip_normals: 'reverse_faces(bm, faces=…)',
  bevel: 'bevel(bm, geom=…, offset=…, segments=…, affect=…)',
  inset: 'inset_region(bm, faces=…, thickness=…) or inset_individual',
  bridge_edge_loops: 'bridge_loops(bm, edges=…)',
  fill: 'contextual_create(bm, geom=…)',
  fill_grid: 'grid_fill(bm, edges=…)',
  fill_holes: 'holes_fill(bm, edges=…, sides=…)',
  dissolve_limited: 'dissolve_limit(bm, angle_limit=…, verts=bm.verts, edges=bm.edges)',
  dissolve_verts: 'dissolve_verts(bm, verts=…)',
  dissolve_edges: 'dissolve_edges(bm, edges=…)',
  dissolve_faces: 'dissolve_faces(bm, faces=…)',
  quads_convert_to_tris: 'triangulate(bm, faces=bm.faces)',
  beautify_fill: 'beautify_fill(bm, faces=…, edges=…)',
  symmetrize: "symmetrize(bm, input=[*bm.verts, *bm.edges, *bm.faces], direction='X')",
  bisect: 'bisect_plane(bm, geom=…, plane_co=…, plane_no=…)',
  spin: 'spin(bm, geom=…, angle=…, steps=…, axis=…, cent=…)',
  merge: 'weld_verts(bm, targetmap={v: into, …}) or remove_doubles(bm, verts=…, dist=…)',
  vertices_smooth: 'smooth_vert(bm, verts=…, factor=…, use_axis_x=True, use_axis_y=True, use_axis_z=True)',
  vert_connect_path: 'connect_verts(bm, verts=…)',
  vert_connect: 'connect_verts(bm, verts=…)',
  convex_hull: 'convex_hull(bm, input=bm.verts)',
  poke: 'poke(bm, faces=…)',
  edge_split: 'split_edges(bm, edges=…)',
  duplicate: 'duplicate(bm, geom=…)',
  duplicate_move: 'duplicate(bm, geom=…), then translate',
  solidify: 'solidify(bm, geom=bm.faces, thickness=…)',
  loopcut_slide: 'subdivide_edges(bm, edges=…, cuts=…) with the edges the cut runs across'
};

function opHint(op: string): string {
  if (op.startsWith('object.skin_') || op === 'transform.skin_resize') return 'Set mesh.skin_vertices[0].data[i].radius and .use_root on the vertices.';
  if (op.startsWith('mesh.')) {
    const same = IN_BMESH[op.slice('mesh.'.length)];
    return `Edit meshes with bmesh instead (bmesh.new(), bm.from_mesh(obj.data), ${same ? `bmesh.ops.${same}` : 'bmesh.ops'}, bm.to_mesh(obj.data)).`;
  }
  if (op === 'object.duplicate' || op === 'object.duplicate_move') return 'Copy it in data: new = obj.copy(); new.data = obj.data.copy(); bpy.context.collection.objects.link(new).';
  if (op === 'object.origin_set') return "Move the mesh against the object: obj.data.transform(Matrix.Translation(-p)); obj.location = obj.matrix_world @ p, where p is the new origin in the object's own space (for an object without a parent).";
  if (op.startsWith('constraint.') || op === 'pose.constraints_clear' || op === 'pose.ik_add') return 'Use the constraints of the object or of the posed bone: owner.constraints.new(type), .remove(c), .move(from, to), .copy(c), .clear().';
  if (op === 'nla.bake') return 'Leave the constraints as they are: bpy.ops.export_scene.gltf writes the movement they make into the animation.';
  if (op.startsWith('pose.')) return 'Set the pose on the bones: rig.pose.bones[name].rotation_euler, location and scale.';
  if (op.startsWith('armature.')) return 'Make and change the bones in edit mode: bones = rig.data.edit_bones; b = bones.new(name); b.head, b.tail, b.parent.';
  if (op.startsWith('object.vertex_group_')) return "Fill the groups yourself: g = obj.vertex_groups.new(name='…'); g.add([v.index for v in obj.data.vertices if …], 1.0, 'REPLACE').";
  if (op.startsWith('uv.')) return "Use bpy.ops.uv.smart_project in edit mode, keep the primitive's own UVs, or set them per corner through bmesh (bm.loops.layers.uv).";
  if (op.startsWith('transform.')) return 'Set obj.location, obj.rotation_euler and obj.scale instead, or move vertices with bmesh.ops.translate.';
  if (op === 'object.quadriflow_remesh') return 'Use bpy.ops.object.voxel_remesh() with obj.data.remesh_voxel_size.';
  return 'Use bpy.data and bmesh to do the same.';
}

export function runOperator(s: Session, op: string, kw: Record<string, unknown>): unknown {
  const fn = OPERATORS[op];
  if (!fn) throw (isBlenderOp(op) ?? KNOWN_OP_MODULES.has(op.split('.')[0] ?? '')) ? unsupported(`bpy.ops.${op}`, opHint(op)) : new BpyError('AttributeError', `Calling operator "bpy.ops.${op}" error, could not be found`);
  checkArgs(op, kw, ARGS.ops[op]);
  if (OBJECT_MODE_ONLY.has(op) && s.blend.mode !== 'OBJECT') throw pollFailed(op);
  const args = new OpArgs(op, kw, s);
  const said = s.messages.length;
  let result: unknown;
  try {
    result = fn(s, args);
    args.done();
  } catch (e) {
    // A failed operator reports only its error
    s.messages.length = said;
    throw e;
  }
  if (op === 'wm.read_factory_settings' || op === 'wm.read_homefile') s.dirty = false;
  else if (!LEAVES_CLEAN.has(op)) s.touch();
  return result;
}

export function runBmeshOp(s: Session, op: string, kw: Record<string, unknown>): unknown {
  const fn = BMESH_OPS[op];
  if (!fn) throw isBlenderBmeshOp(op) ? unsupported(`bmesh.ops.${op}`, `The supported bmesh.ops are ${Object.keys(BMESH_OPS).join(', ')}.`) : new BpyError('AttributeError', `BMeshOpsModule: operator "${op}" doesn't exist`);
  const bm = s.arg(kw.bm);
  if (!(bm instanceof BMesh)) throw new BpyError('TypeError', `bmesh.ops.${op}: keyword "bm" expected a BMesh`);
  bm.check();
  checkArgs(`bmesh.ops.${op}`, kw, ARGS.bmesh[op]);
  const args = new OpArgs(`bmesh.ops.${op}`, kw, s);
  const out = fn(s, bm, args);
  args.done();
  bm.index();
  bm.normalUpdate();
  return out;
}
