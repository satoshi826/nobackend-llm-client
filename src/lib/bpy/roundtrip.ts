// export_scene.gltf as Blender's exporter takes its arguments, and the main file: the session's data saved as glTF
// (the evaluated meshes, as every reader of glTF sees them) with what bpy needs to go on in extras
import type { OpArgs, Session } from './api';
import { DEFAULT_EXPORT, exportGltf, glb as packGlb, type ExportOptions } from './gltf';
import { readGltf } from './gltfread';
import { addSnapshot } from './mainfile';
import { evalNotes } from './eval-notes';
import { at, cross, dot, transformPoint } from './math';
import type { MeshData } from './mesh';
import { evaluatedMesh } from './modifiers';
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
  evalNotes.clear();
  writeExport(s, path, opt);
  s.messages.push(...evalNotes);
  evalNotes.clear();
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
  const shape: Record<'flipped' | 'inward' | 'fan', Obj[]> = { flipped: [], inward: [], fan: [] };
  for (const o of meshes) {
    if (!(o.data instanceof Mesh)) continue;
    const me = opt.applyModifiers ? evaluatedMesh(o, o.data) : o.data.data;
    const g = shapeOf(me);
    if (g.flipped) shape.flipped.push(o);
    else if (g.inward) shape.inward.push(o);
    if (g.fan) shape.fan.push(o);
    const stretched = o.modifiers.find((m) => m.type === 'BEVEL' || m.type === 'SOLIDIFY');
    const sc = o.scale.map(Math.abs);
    if (stretched && Math.max(...sc) > Math.min(...sc) * 1.01) out.push(`Warning: the ${stretched.name} width on ${o.name} is stretched by its scale (${o.scale.map((x) => +x.toFixed(3)).join(', ')}). Apply the scale first: bpy.ops.object.transform_apply(scale=True).`);
    const zs = Array.from({ length: me.vertCount }, (_, i) => transformPoint(o.matrixWorld, me.vert(i))[2]);
    const lo = Math.min(...zs);
    const hi = Math.max(...zs);
    if (lo < -1e-4 && hi > 0 && -lo < 0.1 * (hi - lo)) out.push(`Warning: ${o.name} sinks ${+(-lo).toFixed(4)} below the ground (z = 0).`);
  }
  if (shape.flipped.length) out.push(`Warning: ${names(shape.flipped)}: some faces point the other way from their neighbours. bmesh.ops.recalc_face_normals fixes them.`);
  if (shape.inward.length) out.push(`Warning: ${names(shape.inward)}: the faces point inward. bmesh.ops.recalc_face_normals or reverse_faces fixes them.`);
  if (shape.fan.length) out.push(`Warning: ${names(shape.fan)}: edges shared by more than two faces (overlapping or doubled faces).`);
  return out;
}

/** How a mesh's faces meet: neighbours facing opposite ways, a closed mesh facing inward, edges of three faces or more */
function shapeOf(me: MeshData): { flipped: boolean; inward: boolean; fan: boolean } {
  const uses = new Map<string, number[]>();
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((a, i) => {
      const b = at(vs, (i + 1) % vs.length);
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      const l = uses.get(k);
      const dir = a < b ? 1 : -1;
      if (l) l.push(dir);
      else uses.set(k, [dir]);
    });
  }
  let flipped = false;
  let fan = false;
  let closed = me.faceCount > 0;
  for (const l of uses.values()) {
    if (l.length > 2) fan = true;
    if (l.length !== 2) closed = false;
    else if (l[0] === l[1]) flipped = true;
  }
  let volume = 0;
  if (closed && !flipped) for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f).map((v) => me.vert(v));
    for (let i = 1; i + 1 < vs.length; i++) volume += dot(vs[0] ?? [0, 0, 0], cross(vs[i] ?? [0, 0, 0], vs[i + 1] ?? [0, 0, 0])) / 6;
  }
  return { flipped, inward: volume < 0, fan };
}

function writeExport(s: Session, path: string, opt: ExportOptions): void {
  const base = path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
  for (const f of exportGltf(s.blend, opt, `${base}.bin`)) s.written.push({ path: f.suffix ? path.replace(/\.[^./]*$/, '') + f.suffix : path, bytes: f.bytes });
}

/** One line on the scene, for the end of a blender run: its objects, their faces and bounds, and the files written */
export function sceneSummary(s: Session, written: string[]): string {
  const objects = s.blend.sceneObjects();
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let faces = 0;
  for (const o of objects) {
    if (!(o.data instanceof Mesh)) continue;
    const me = evaluatedMesh(o, o.data);
    faces += me.faceCount;
    for (let i = 0; i < me.vertCount; i++) {
      const p = transformPoint(o.matrixWorld, me.vert(i));
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(at(lo, k), at(p, k));
        hi[k] = Math.max(at(hi, k), at(p, k));
      }
    }
  }
  const shown = objects.slice(0, 6).map((o) => o.name).join(', ') + (objects.length > 6 ? `, and ${objects.length - 6} more` : '');
  const parts = [`Scene: ${objects.length} object${objects.length === 1 ? '' : 's'}${objects.length ? ` (${shown})` : ''}`];
  if (faces) parts.push(`${faces} faces, bounds ${['x', 'y', 'z'].map((a, k) => `${a} ${at(lo, k).toFixed(2)}..${at(hi, k).toFixed(2)}`).join(' ')}`);
  parts.push(written.length ? `wrote ${[...new Set(written)].join(', ')}` : 'wrote no file');
  return `${parts.join('; ')}.`;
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
