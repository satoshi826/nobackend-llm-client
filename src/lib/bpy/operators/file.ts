// bpy.ops.wm, and the import and export of glTF
import type { Session } from '../api';
import { DEFAULT_EXPORT, LIGHTING_MODES } from '../gltf';
import { readGltf } from '../gltfread';
import { importGltf, leftOut } from '../importer';
import { openMain } from '../mainfile';
import { exportOp, saveMain } from '../roundtrip';
import { BpyError } from '../scene';
import { factorySettings } from '../startup';
import { fromBase64, isRecord } from '../values';
import { OpArgs } from './args';
import { FINISHED, type OpFn } from './operator';

/** Starts again from the factory settings */
function restart(s: Session, a: OpArgs): string[] {
  s.blend = factorySettings(a.bool('use_empty', false));
  s.mainfile = '';
  return FINISHED;
}

function save(s: Session, a: OpArgs, need: string): string[] {
  const path = a.str('filepath', s.mainfile);
  a.bool('check_existing', true);
  a.bool('compress', false);
  a.bool('relative_remap', true);
  if (!path) throw new BpyError('RuntimeError', `Error: Cannot save: ${need}`);
  saveMain(s, path);
  return FINISHED;
}

export const FILE_OPS: Record<string, OpFn> = {
  'wm.read_factory_settings': (s, a) => {
    a.onlyDefault('app_template', '', 'Leave app_template out.');
    return restart(s, a);
  },
  'wm.read_homefile': (s, a) => {
    a.bool('use_factory_startup', false);
    a.bool('load_ui', true);
    return restart(s, a);
  },
  'export_scene.gltf': exportOp,
  'wm.save_mainfile': (s, a) => save(s, a, 'no file was opened; give a filepath'),
  'wm.open_mainfile': (s, a) => {
    const path = a.str('filepath', '');
    a.bool('load_ui', true);
    a.bool('use_scripts', false);
    a.bool('display_file_selector', true);
    a.any('state');
    const files = filesArg(a);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot read file "": No such file or directory');
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: Cannot read file "${path}": No such file or directory`);
    const { blend, notes } = openMain(path, files);
    s.blend = blend;
    s.mainfile = path;
    s.dirty = false;
    s.messages.push(...notes);
    return FINISHED;
  },
  'import_scene.gltf': (s, a) => {
    const path = a.str('filepath', '');
    a.any('files');
    a.any('directory');
    a.any('filter_glob');
    a.onlyDefault('merge_vertices', false, 'Leave merge_vertices out; bmesh.ops.remove_doubles merges vertices afterwards.');
    for (const k of ['loglevel', 'import_pack_images', 'import_shading', 'bone_heuristic', 'guess_original_bind_pose', 'import_webp_texture', 'import_select_created_objects', 'import_scene_extras', 'import_scene_as_collection', 'import_merge_material_slots', 'disable_bone_shape', 'bone_shape_scale_factor', 'import_unused_materials', 'import_vertex_color', 'import_shading']) a.any(k);
    const lighting = a.enum('export_import_convert_lighting_mode', LIGHTING_MODES, DEFAULT_EXPORT.lighting);
    const files = filesArg(a);
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: ${path} could not be opened: No such file or directory`);
    const file = readGltf(path, files);
    s.messages.push(...leftOut(file));
    importGltf(s.blend, file, lighting);
    return FINISHED;
  },
  'wm.save_as_mainfile': (s, a) => {
    a.bool('copy', false);
    return save(s, a, 'give a filepath');
  }
};

/** The files the Python side read for an operator that opens one, by path */
function filesArg(a: OpArgs): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const v = a.take('_files');
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out.set(k, fromBase64(x));
  return out;
}
