// bpy.ops.wm, and the import and export of glTF
import type { Session } from '../api';
import { DEFAULT_EXPORT, LIGHTING_MODES } from '../gltf';
import { readGltf } from '../gltfread';
import { SHADINGS } from '../import-mesh';
import { importGltf } from '../importer';
import { openMain } from '../mainfile';
import { exportOp, saveMain } from '../roundtrip';
import { BpyError } from '../scene';
import { factorySettings } from '../startup';
import { fromBase64, isRecord } from '../values';
import { OpArgs } from './args';
import { isBlend, isBlendName, lostFrom, openBlendFile, saveBlendFile } from './blend-file';
import { FINISHED, type OpFn } from './operator';

/** Starts again from the factory settings */
function restart(s: Session, a: OpArgs): string[] {
  s.blend = factorySettings(a.bool('use_empty', false));
  s.mainfile = '';
  s.openBlend = undefined;
  return FINISHED;
}

function save(s: Session, a: OpArgs, need: string, copy = false): string[] {
  const { mainfile } = s;
  const path = a.str('filepath', s.mainfile);
  a.bool('check_existing', true);
  const compress = a.bool('compress', true);
  a.bool('relative_remap', true);
  if (!path) throw new BpyError('RuntimeError', `Error: Cannot save: ${need}`);
  if (isBlendName(path)) {
    saveBlendFile(s, path, compress, copy);
    s.dirty = false;
  } else {
    saveMain(s, path);
    s.messages.push(...lostFrom(s, path));
  }
  s.mainfile = copy ? mainfile : path;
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
    const bytes = files.get(path);
    if (isBlend(bytes)) openBlendFile(s, path, bytes);
    else {
      const { blend, notes } = openMain(path, files);
      s.blend = blend;
      s.openBlend = undefined;
      s.messages.push(...notes);
    }
    s.mainfile = path;
    s.dirty = false;
    return FINISHED;
  },
  'import_scene.gltf': (s, a) => {
    const path = a.str('filepath', '');
    a.any('directory');
    a.onlyDefault('files', [], 'Call it once for each file: filepath="…".');
    a.any('filter_glob');
    a.onlyDefault('merge_vertices', false, 'Leave merge_vertices out; bmesh.ops.remove_doubles merges vertices afterwards.');
    // How it brings bones and points, KTX images, which it says it leaves out, and what only the user sees
    for (const k of ['loglevel', 'import_pack_images', 'import_webp_texture', 'import_ktx_texture', 'bone_heuristic', 'guess_original_bind_pose', 'disable_bone_shape', 'bone_shape_scale_factor', 'import_point_as_pointcloud']) a.any(k);
    // As in Blender, objects that do not come as the scene's are not selected
    const asScene = a.bool('import_scene_as_collection', true);
    const opt = {
      lighting: a.enum('export_import_convert_lighting_mode', LIGHTING_MODES, DEFAULT_EXPORT.lighting),
      shading: a.enum('import_shading', SHADINGS, 'NORMALS'),
      unusedMaterials: a.bool('import_unused_materials', false),
      mergeSlots: a.bool('import_merge_material_slots', true),
      sceneExtras: a.bool('import_scene_extras', true),
      select: a.bool('import_select_created_objects', true) && asScene
    };
    const files = filesArg(a);
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: ${path} could not be opened: No such file or directory`);
    s.messages.push(...importGltf(s.blend, readGltf(path, files), opt).notes);
    return FINISHED;
  },
  'wm.save_as_mainfile': (s, a) => save(s, a, 'give a filepath', a.bool('copy', false))
};

/** The files the Python side read for an operator that opens one, by path */
const filesArg = (a: OpArgs): Map<string, Uint8Array> => filesOf(a.take('_files'));
export function filesOf(v: unknown): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out.set(k, fromBase64(x));
  return out;
}
