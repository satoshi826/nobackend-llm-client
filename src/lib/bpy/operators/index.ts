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
import { DUPLICATE_OPS } from './duplicate';
import { FILE_OPS } from './file';
import { MESH_OPS } from './mesh';
import { METABALL_OPS } from './metaball';
import { OBJECT_OPS } from './object';
import { NLA_OPS } from './nla-bake';
import { pollFailed, type OpFn } from './operator';
import { ORIGIN_OPS } from './origin';
import { POSE_OPS } from './pose';
import { PRIMITIVE_OPS } from './primitive';
import { SELECT_OPS } from './select';
import { FILL_OPS } from './fill';
import { JOIN_OPS } from './join';
import { flushMode } from '../select';
import { separateOp } from './separate';
import { SHARE_OPS } from './share';
import { BIND_OPS } from './bind';
import { TRANSFER_OPS } from './transfer';
import { SLOT_OPS } from './slots';
import { TRANSFORM_OPS } from './transform';
import { UV_OPS } from './uv';
import { VERTEX_GROUP_OPS } from './vertex-groups';

const OPERATORS: Record<string, OpFn | undefined> = { ...OBJECT_OPS, ...DUPLICATE_OPS, ...ORIGIN_OPS, ...SLOT_OPS, ...SHARE_OPS, ...BIND_OPS, ...TRANSFER_OPS, ...VERTEX_GROUP_OPS, ...MESH_OPS, ...PRIMITIVE_OPS, ...SELECT_OPS, ...JOIN_OPS, ...FILL_OPS, 'mesh.separate': separateOp, ...TRANSFORM_OPS, ...UV_OPS, ...FILE_OPS, ...CURVE_OPS, ...METABALL_OPS, ...CONSTRAINT_OPS, ...POSE_OPS, ...NLA_OPS, ...BAKE_OPS };
/** Operators Blender runs in object mode only */
const OBJECT_MODE_ONLY = new Set(['object.select_all', 'object.shade_smooth', 'object.shade_flat', 'object.shade_smooth_by_angle', 'object.shade_auto_smooth', 'object.transform_apply', 'object.delete']);
/** Operators that change nothing of bpy.data, or set whether it is saved themselves */
const LEAVES_CLEAN = new Set(['export_scene.gltf', 'wm.save_mainfile', 'wm.save_as_mainfile', 'wm.open_mainfile']);
const KNOWN_OP_MODULES = new Set(['object', 'mesh', 'wm', 'export_scene', 'import_scene', 'transform', 'uv', 'curve', 'material', 'scene', 'view3d', 'node', 'render', 'collection', 'outliner', 'world', 'screen', 'ed', 'file', 'sculpt', 'paint', 'anim', 'armature', 'pose', 'image', 'texture', 'geometry', 'cycles', 'constraint', 'nla', 'font']);

/** What does the same as an edit mode operator */
const IN_BMESH: Record<string, string> = {
  fill: 'triangle_fill(bm, edges=…)',
  loopcut_slide: 'subdivide_edges(bm, edges=…, cuts=…) with the edges the cut runs across'
};

function opHint(op: string): string {
  if (op.startsWith('object.skin_') || op === 'transform.skin_resize') return 'Set mesh.skin_vertices[0].data[i].radius and .use_root on the vertices.';
  if (op.startsWith('mesh.')) {
    const same = IN_BMESH[op.slice('mesh.'.length)];
    return `Edit meshes with bmesh instead (bmesh.new(), bm.from_mesh(obj.data), ${same ? `bmesh.ops.${same}` : 'bmesh.ops'}, bm.to_mesh(obj.data)).`;
  }
  if (op.startsWith('constraint.') || op === 'pose.constraints_clear' || op === 'pose.ik_add') return 'Use the constraints of the object or of the posed bone: owner.constraints.new(type), .remove(c), .move(from, to), .copy(c), .clear().';
  if (op.startsWith('font.')) return 'Set the text itself: curve.body, curve.font = bpy.data.fonts.load(path), curve.body_format[i].use_bold and the like.';
  if (op.startsWith('pose.')) return 'Set the pose on the bones: rig.pose.bones[name].rotation_euler, location and scale.';
  if (op.startsWith('armature.')) return 'Make and change the bones in edit mode: bones = rig.data.edit_bones; b = bones.new(name); b.head, b.tail, b.parent.';
  if (op.startsWith('object.vertex_group_')) return "Fill the groups yourself: g = obj.vertex_groups.new(name='…'); g.add([v.index for v in obj.data.vertices if …], 1.0, 'REPLACE').";
  if (op.startsWith('uv.')) return "Use bpy.ops.uv.unwrap or uv.smart_project in edit mode, keep the primitive's own UVs, or set them per corner through bmesh (bm.loops.layers.uv).";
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

/** What comes nearest to the bmesh operators that are missing here */
const NEAREST: Record<string, string> = {
  average_vert_facedata: 'Set the UVs and colors of the corners yourself: for l in v.link_loops: l[layer].uv = ….',
  bisect_edges: 'Use bmesh.utils.edge_split(edge, vert, factor) for each cut, or bmesh.ops.subdivide_edges(bm, edges=…, cuts=…) for even ones.',
  bmesh_to_mesh: 'Use bm.to_mesh(mesh).',
  circularize: 'Set v.co on a circle around the middle of the vertices.',
  collapse_uvs: 'Set the same UV on the corners yourself: loop[layer].uv = ….',
  connect_verts_concave: 'Use bmesh.ops.triangulate(bm, faces=…) and then bmesh.ops.join_triangles(bm, faces=…).',
  connect_verts_nonplanar: 'Use bmesh.ops.triangulate(bm, faces=…), or bmesh.ops.planar_faces(bm, faces=…, iterations=…, factor=…) to flatten them.',
  create_monkey: "Its shape is Blender's own data, which is not part of this bpy. Build a head from create_uvsphere, or import a model.",
  create_quadsphere: 'Subdivide a cube and set v.co = v.co.normalized() * radius on its vertices.',
  curve_edge_loops_between_selected: 'Set v.co along the curve you want.',
  edgenet_prepare: 'Join the parts of the outline with bm.edges.new, then use bmesh.ops.edgenet_fill or triangle_fill.',
  face_attribute_fill: 'Use bmesh.ops.recalc_face_normals(bm, faces=…), and set f.material_index and f.smooth yourself.',
  fit_edge_loops_to_annotation: 'Set v.co along the line you want.',
  flatten: 'Move the vertices onto a plane yourself: v.co -= normal * (v.co - middle).dot(normal), or use bmesh.ops.planar_faces.',
  flip_quad_tessellation: 'Use bmesh.ops.triangulate(bm, faces=…, quad_method=…) to choose the diagonal.',
  mesh_to_bmesh: 'Use bm.from_mesh(mesh).',
  object_load_bmesh: 'Use bm.to_mesh(obj.data).',
  pointmerge_facedata: 'Set the UVs and colors of the corners yourself: loop[layer].uv = ….',
  region_extend: 'Walk along v.link_edges and f.edges to the elements beside.',
  relax_edge_loops: 'Use bmesh.ops.smooth_vert(bm, verts=…, factor=…).',
  reverse_colors: 'Set the colors of the corners yourself: loop[layer] = ….',
  reverse_uvs: 'Set the UVs of the corners yourself: loop[layer].uv = ….',
  rotate_colors: 'Set the colors of the corners yourself: loop[layer] = ….',
  rotate_uvs: 'Set the UVs of the corners yourself: loop[layer].uv = ….',
  smooth_laplacian_vert: 'Use bmesh.ops.smooth_vert(bm, verts=…, factor=…) or the Laplacian Smooth modifier.',
  space_edge_loops_evenly: 'Set v.co at even steps along the loop.'
};

/** The bmesh operators after which an edge whose ends are selected is not selected too, as it is after all others */
const LEAVES_SELECTION = new Set(['translate', 'rotate', 'scale', 'transform', 'smooth_vert', 'create_vert', 'reverse_faces', 'recalc_face_normals', 'find_doubles', 'extrude_face_region', 'extrude_discrete_faces', 'extrude_edge_only', 'inset_individual']);

export function runBmeshOp(s: Session, op: string, kw: Record<string, unknown>): unknown {
  const fn = BMESH_OPS[op];
  if (!fn) throw isBlenderBmeshOp(op) ? unsupported(`bmesh.ops.${op}`, NEAREST[op] ?? `The supported bmesh.ops are ${Object.keys(BMESH_OPS).join(', ')}.`) : new BpyError('AttributeError', `BMeshOpsModule: operator "${op}" doesn't exist`);
  const bm = s.arg(kw.bm);
  if (!(bm instanceof BMesh)) throw new BpyError('TypeError', `bmesh.ops.${op}: keyword "bm" expected a BMesh`);
  bm.check();
  checkArgs(`bmesh.ops.${op}`, kw, ARGS.bmesh[op]);
  const args = new OpArgs(`bmesh.ops.${op}`, kw, s);
  const out = fn(s, bm, args);
  args.done();
  if (!LEAVES_SELECTION.has(op)) flushMode(bm);
  bm.index();
  bm.normalUpdate();
  return out;
}
