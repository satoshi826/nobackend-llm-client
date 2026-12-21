// export_scene.gltf as Blender's exporter takes its arguments, and the main file: the session's data saved as glTF
// (the evaluated meshes, as every reader of glTF sees them) with what bpy needs to go on in extras
import type { OpArgs, Session } from './api';
import { DEFAULT_EXPORT, exportGltf, glb as packGlb, type ExportOptions } from './gltf';
import { readGltf } from './gltfread';
import { addSnapshot } from './mainfile';
import { Mesh, type Obj, unsupported } from './scene';

/** Blender's exporter arguments that only matter for what this bpy cannot make (animations, skins, textures...) */
const IGNORED_BOOLS = ['check_existing', 'export_animations', 'export_frame_range', 'export_force_sampling', 'export_skins', 'export_morph', 'export_morph_normal', 'export_morph_tangent', 'export_def_bones', 'export_optimize_animation_size', 'export_anim_single_armature', 'export_reset_pose_bones', 'export_current_frame', 'export_rest_position_armature', 'export_nla_strips', 'export_all_influences', 'export_bake_animation', 'export_anim_slide_to_zero', 'export_negative_frame', 'export_try_sparse_sk', 'export_try_omit_sparse_sk', 'export_gpu_instances', 'export_hierarchy_flatten_bones', 'export_hierarchy_flatten_objs', 'export_shared_accessors', 'export_original_specular', 'export_unused_images', 'export_unused_textures', 'will_save_settings', 'use_active_scene', 'export_keep_originals', 'export_jpeg_quality', 'export_leaf_bone'];

export function exportOp(s: Session, a: OpArgs): string[] {
  const format = a.enum('export_format', ['GLB', 'GLTF_SEPARATE', 'GLTF_EMBEDDED'], 'GLB', ['GLB', 'GLTF_SEPARATE']) === 'GLB' ? 'GLB' : 'GLTF_SEPARATE';
  let path = a.str('filepath', '');
  if (!path) throw unsupported('export_scene.gltf without a filepath', 'Give filepath="...glb".');
  const ext = format === 'GLB' ? '.glb' : '.gltf';
  if (!path.toLowerCase().endsWith(ext)) path += ext;
  const opt: ExportOptions = {
    ...DEFAULT_EXPORT,
    format,
    useSelection: a.bool('use_selection', false),
    useVisible: a.bool('use_visible', false),
    applyModifiers: a.bool('export_apply', false),
    yUp: a.bool('export_yup', true),
    cameras: a.bool('export_cameras', false),
    lights: a.bool('export_lights', false),
    extras: a.bool('export_extras', false),
    materials: a.enum('export_materials', ['EXPORT', 'PLACEHOLDER', 'VIEWPORT', 'NONE'], 'EXPORT', ['EXPORT', 'NONE']) === 'NONE' ? 'NONE' : 'EXPORT',
    normals: a.bool('export_normals', true),
    texcoords: a.bool('export_texcoord', true)
  };
  a.bool('use_renderable', false);
  a.onlyDefault('use_active_collection', false, 'Leave use_active_collection out; select the objects and pass use_selection=True instead.');
  a.onlyDefault('export_tangents', false, 'Leave export_tangents out.');
  a.onlyDefault('export_draco_mesh_compression_enable', false, 'Leave Draco compression out.');
  a.onlyDefault('export_import_convert_lighting_mode', 'SPEC', 'Leave export_import_convert_lighting_mode out.');
  a.str('export_copyright', '');
  a.str('export_image_format', 'AUTO');
  a.str('export_texture_dir', '');
  a.bool('export_attributes', false);
  a.bool('export_active_vertex_color_when_no_material', false);
  a.str('export_vertex_color', 'MATERIAL');
  for (const k of IGNORED_BOOLS) a.any(k);
  a.done();
  s.messages.push(...exportWarnings(s, opt));
  writeExport(s, path, opt);
  return ['FINISHED'];
}

/**
 * What a script most likely did not mean, which Blender's exporter passes over in silence: one line each, none when
 * all is well. Not Blender's: it is there so the model sees the mistake in the run's output.
 */
function exportWarnings(s: Session, opt: ExportOptions): string[] {
  const objects = s.blend.sceneObjects().filter((o) => (!opt.useSelection || s.blend.viewLayer.selected.has(o)) && (!opt.useVisible || (!o.hidden && !o.hideViewport)));
  const meshes = objects.filter((o) => o.data instanceof Mesh);
  const names = (os: Obj[]): string => os.slice(0, 5).map((o) => o.name).join(', ') + (os.length > 5 ? ` and ${os.length - 5} more` : '');
  const out: string[] = [];
  if (!objects.length) out.push(`Warning: nothing was exported${opt.useSelection ? ': no object is selected (use_selection=True)' : ''}.`);
  const modified = meshes.filter((o) => o.modifiers.length);
  if (!opt.applyModifiers && modified.length) out.push(`Warning: the modifiers of ${names(modified)} are not in the file. Pass export_apply=True to export them.`);
  const empty = meshes.filter((o) => o.data instanceof Mesh && !o.data.data.faceCount);
  if (empty.length) out.push(`Warning: ${names(empty)} ${empty.length > 1 ? 'have' : 'has'} no faces.`);
  const bare = opt.materials === 'NONE' ? [] : meshes.filter((o) => o.data instanceof Mesh && o.data.data.faceCount && !o.data.materials.some((m, i) => (o.slotMaterialAt(i) ?? m) !== null));
  if (bare.length && bare.length < meshes.length) out.push(`Warning: ${names(bare)} ${bare.length > 1 ? 'have' : 'has'} no material and will show plain white.`);
  return out;
}

function writeExport(s: Session, path: string, opt: ExportOptions): void {
  const base = path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
  for (const f of exportGltf(s.blend, opt, `${base}.bin`)) s.written.push({ path: f.suffix ? path.replace(/\.[^./]*$/, '') + f.suffix : path, bytes: f.bytes });
}

/**
 * save_mainfile: the session as glTF (cameras, lights, extras, the evaluated meshes), with all of bpy.data in the
 * root's extras.bpy so that opening it again goes on where this left off
 */
export function saveMain(s: Session, path: string): void {
  const glb = path.toLowerCase().endsWith('.glb');
  const base = path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
  const out = exportGltf(s.blend, { ...DEFAULT_EXPORT, format: glb ? 'GLB' : 'GLTF_SEPARATE', applyModifiers: true, cameras: true, lights: true, extras: true }, `${base}.bin`);
  const files = new Map(out.map((f) => [f.suffix ? `/${base}${f.suffix}` : '/main', f.bytes]));
  const file = readGltf('/main', files);
  addSnapshot(s.blend, file.json, file);
  const bin = files.get(`/${base}.bin`) ?? binChunk(out[0]?.bytes);
  const json = new TextEncoder().encode(JSON.stringify(file.json));
  const written = glb ? [{ suffix: '', bytes: packGlb(json, bin) }] : [{ suffix: '', bytes: json }, ...(bin ? [{ suffix: '.bin', bytes: bin }] : [])];
  for (const f of written) s.written.push({ path: f.suffix ? path.replace(/\.[^./]*$/, '') + f.suffix : path, bytes: f.bytes });
  s.mainfile = path;
  s.dirty = false;
}

/** The binary chunk of a .glb */
function binChunk(b: Uint8Array | undefined): Uint8Array | undefined {
  if (!b) return undefined;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const jl = dv.getUint32(12, true);
  return b.byteLength > 28 + jl ? b.subarray(28 + jl, 28 + jl + dv.getUint32(20 + jl, true)) : undefined;
}
