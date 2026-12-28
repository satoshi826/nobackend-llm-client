// export_scene.gltf as Blender's exporter takes its arguments, and the main file: the session's data saved as glTF
// (the evaluated meshes, as every reader of glTF sees them) with what bpy needs to go on in extras
import type { Session } from './api';
import type { OpArgs } from './operators/args';
import { everyCurve, keepValues, movesBetween, movesOver } from './animation';
import { driversOf } from './drivers';
import { atFrame } from './clock';
import type { Constraint } from './constraints';
import type { AnimationOptions } from './gltf-animation';
import { DEFAULT_EXPORT, exportGltf, LIGHTING_MODES, type ExportOptions } from './gltf';
import { flat } from './flat';
import { lost } from './gltf-material';
import { readGltf } from './gltfread';
import { glb as packGlb } from './gltf-buffer';
import { addSnapshot } from './mainfile';
import { jpegQuality } from './image-file';
import { evalNotes } from './eval-notes';
import { at, cross, dot, transformPoint } from './math';
import type { MeshData } from './mesh';
import { Edges } from './rows';
import { settleEdits, switchMode } from './mode';
import { evaluatedShapes, evaluatedSurface, materialSlots } from './modifiers';
import { placeOf } from './placed';
import { type Animated, Armature, Curve, type FCurve, type Image, Material, Mesh, type Modifier, Movable, nodesOf, Obj, OwnNodes, Scene, unsupported, World } from './scene';
import { skinBones } from './skin';

/** Blender's exporter arguments that change nothing this bpy writes (UI state, kinds of data it does not have, how fast Blender goes, or nothing in Blender 5.3 either): taken in silence */
const SILENT = ['check_existing', 'filter_glob', 'ui_tab', 'will_save_settings', 'gltf_export_id', 'export_loglevel', 'use_active_scene', 'export_gn_mesh', 'export_pointclouds', 'export_nla_strips', 'export_optimize_disable_viewport', 'export_jpeg_quality'];

/** Blender's exporter arguments that would change the file but this bpy does not do: taken, with a line saying so when set */
const NOTED: [name: string, plain: unknown][] = [
  ['use_renderable', false],
  ['collection_center_mode', 'WORLD_ORIGIN'],
  ['collection_center_object', ''],
  ['export_image_add_compressed_images', false],
  ['export_compressed_images_type', 'WEBP'],
  ['export_compressed_images_fallback', false],
  ['export_texture_dir', ''],
  ['export_keep_originals', false],
  ['export_unused_images', false],
  ['export_unused_textures', false],
  ['export_original_specular', false],
  ['export_shared_accessors', false],
  ['export_gpu_instances', false],
  ['export_hierarchy_flatten_objs', false],
  ['export_hierarchy_full_collections', false],
  ['export_morph_tangent', false],
  ['export_morph_reset_sk_data', true],
  ['export_try_omit_sparse_sk', false],
  ['export_attributes', false],
  ['use_active_collection', false],
  ['use_active_collection_with_nested', true],
  ['collection', ''],
  ['export_force_sampling', true],
  ['export_sampling_interpolation_fallback', 'LINEAR'],
  ['export_optimize_animation_keep_anim_object', false],
  ['export_bake_animation', false],
  ['export_action_filter', false],
  ['export_extra_animations', false],
  ['export_convert_animation_pointer', false],
  ['export_pointer_animation', false],
  ['use_mesh_edges', false],
  ['use_mesh_vertices', false],
  ['export_leaf_bone', false],
  ['export_hierarchy_flatten_bones', false],
  ['export_armature_object_remove', false],
  ['export_reset_pose_bones', true],
  ['export_anim_single_armature', true],
  ['export_optimize_animation_keep_anim_armature', true],
  ['export_tangents', false],
  ['export_draco_mesh_compression_enable', false],
  ['export_draco_mesh_compression_level', 6],
  ['export_draco_position_quantization', 14],
  ['export_draco_normal_quantization', 10],
  ['export_draco_texcoord_quantization', 12],
  ['export_draco_color_quantization', 10],
  ['export_draco_generic_quantization', 12],
  ['export_meshopt_compression_enable', false],
  ['export_meshopt_extension', 'EXT_meshopt_compression'],
  ['export_use_gltfpack', false],
  ['export_use_ktx_compression', false],
  ['export_ktx_zstd_level', 1]
];

function animationOptions(a: OpArgs): AnimationOptions | null {
  const mode = a.enum('export_animation_mode', ['ACTIONS', 'ACTIVE_ACTIONS', 'BROADCAST', 'NLA_TRACKS', 'SCENE'], 'ACTIONS');
  if (mode === 'BROADCAST') throw unsupported(`export_animation_mode='${mode}'`, "Use 'ACTIONS', 'NLA_TRACKS' or 'SCENE'.");
  const merge = a.enum('export_merge_animation', ['NLA_TRACK', 'ACTION', 'NONE'], 'ACTION');
  if (merge === 'NONE') throw unsupported("export_merge_animation='NONE'", "Use 'ACTION' or 'NLA_TRACK'.");
  const options: AnimationOptions = {
    mode,
    split: a.bool('export_anim_scene_split_object', true),
    sceneRange: a.bool('export_frame_range', false),
    step: a.int('export_frame_step', 1, 1, 120),
    negative: a.enum('export_negative_frame', ['SLIDE', 'CROP'], 'SLIDE'),
    fromZero: a.bool('export_anim_slide_to_zero', false),
    optimize: a.bool('export_optimize_animation_size', true),
    byTrack: merge === 'NLA_TRACK',
    merged: a.str('export_nla_strips_merged_animation_name', 'Animation'),
    morph: a.bool('export_morph_animation', true)
  };
  return a.bool('export_animations', true) ? options : null;
}

/** How many bones may move a vertex in the file */
function influences(a: OpArgs): number {
  const n = a.int('export_influence_nb', 4, 1);
  return a.bool('export_all_influences', false) ? Infinity : n;
}

export function exportOp(s: Session, a: OpArgs): string[] {
  // An export leaves edit mode, as Blender's does
  const { active } = s.blend.viewLayer;
  if (active?.mode === 'EDIT') switchMode(s.blend, active, 'OBJECT');
  settleEdits(s.blend);
  const format = a.enum('export_format', ['GLB', 'GLTF_SEPARATE', 'GLTF_EMBEDDED'], 'GLB');
  let path = a.str('filepath', '');
  if (!path) throw unsupported('export_scene.gltf without a filepath', 'Give filepath="...glb".');
  const ext = format === 'GLB' ? '.glb' : '.gltf';
  if (!path.toLowerCase().endsWith(ext)) path += ext;
  const ignored: string[] = [];
  const materials = a.enum('export_materials', ['EXPORT', 'PLACEHOLDER', 'VIEWPORT', 'NONE'], 'EXPORT');
  if (materials === 'PLACEHOLDER' || materials === 'VIEWPORT') ignored.push(`export_materials='${materials}' (written as 'EXPORT')`);
  const images = a.enum('export_image_format', ['AUTO', 'JPEG', 'WEBP', 'NONE'], 'AUTO');
  if (images === 'WEBP') ignored.push("export_image_format='WEBP' (written as 'JPEG', and as PNG with alpha)");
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
    copyright: a.str('export_copyright', ''),
    materials: materials === 'NONE' ? 'NONE' : 'EXPORT',
    images: { format: images === 'WEBP' ? 'JPEG' : images, quality: jpegQuality(a.int('export_image_quality', 75, 0, 100)) },
    normals: a.bool('export_normals', true),
    texcoords: a.bool('export_texcoords', true),
    lighting: a.enum('export_import_convert_lighting_mode', LIGHTING_MODES, DEFAULT_EXPORT.lighting),
    currentFrame: a.bool('export_current_frame', false),
    animation: animationOptions(a),
    skin: {
      on: a.bool('export_skins', true),
      deforming: a.bool('export_def_bones', false),
      rest: a.bool('export_rest_position_armature', true),
      most: influences(a)
    },
    morph: { on: a.bool('export_morph', true), normals: a.bool('export_morph_normal', true), sparse: a.bool('export_try_sparse_sk', true), whole: false },
    colors: {
      mode: a.enum('export_vertex_color', ['MATERIAL', 'ACTIVE', 'NAME', 'NONE'], 'MATERIAL'),
      name: a.str('export_vertex_color_name', 'Color'),
      all: a.bool('export_all_vertex_colors', true),
      bare: a.bool('export_active_vertex_color_when_no_material', true)
    }
  };
  for (const [k, plain] of NOTED) {
    const v = a.take(k);
    if (v !== undefined && v !== null && JSON.stringify(v) !== JSON.stringify(plain)) ignored.push(`${k}=${JSON.stringify(v)}`);
  }
  for (const k of a.remaining()) if (k.startsWith('export_gltfpack_')) a.any(k);
  for (const k of SILENT) a.any(k);
  a.done();
  // Not Blender's: an option that would change the file but is not done here is named, so the model knows
  if (ignored.length) s.messages.push(`Warning: export_scene.gltf ignored ${ignored.join(', ')}; the file is written without them.`);
  // Each object's modifiers are evaluated once, for the file and for the warnings
  const evaluated = new Map<Obj, MeshData>();
  const evaluate = (o: Obj, d: Mesh | Curve, posed = !opt.skin.on): MeshData => {
    // Without export_current_frame Blender evaluates the modifiers at frame 0
    // Not Blender's, whose file has the mesh once: shape keys go on moving where the modifiers leave each the same faces
    const work = () => (opt.morph.on && d instanceof Mesh && d.data.shapes.length > 1 ? evaluatedShapes(o, d, posed) : undefined) ?? evaluatedSurface(o, d, posed);
    const data = evaluated.get(o) ?? (opt.currentFrame ? work() : atFrame(0, work));
    evaluated.set(o, data);
    return data;
  };
  evalNotes.clear();
  const base = path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
  const files = exportGltf(s.blend, opt, `${base}.bin`, evaluate);
  s.messages.push(...exportWarnings(s, opt, evaluate), ...evalNotes);
  s.write(files.map((f) => ({ path: f.suffix ? path.replace(/\.[^./]*$/, '') + f.suffix : path, bytes: f.bytes })));
  evalNotes.clear();
  s.exported.push(path);
  return ['FINISHED'];
}

/** What a constraint that is on looks at */
const followed = (c: Constraint): Obj[] => (c.mute || !c.influence ? [] : ['target', 'pole_target'].flatMap((k) => (c.settings.get(k) instanceof Obj ? [c.settings.get(k)] : [])).concat(c.targets?.map((t) => t.target) ?? []).filter((x) => x instanceof Obj));
/** Whether keys move an object, or what it hangs on or follows */
const goes = (o: Animated, seen = new Set<Animated>()): boolean => {
  if (seen.has(o)) return false;
  seen.add(o);
  return everyCurve(o).length > 0 || driversOf(o).some((c) => leads(c, seen)) || (o instanceof Obj && [...(o.parent ? [o.parent] : []), ...o.constraints.flatMap(followed)].some((x) => goes(x, seen)));
};
/** Whether what a driver looks at changes over time */
const leads = ({ driver }: FCurve, seen?: Set<Animated>): boolean => !!driver && ((driver.type === 'SCRIPTED' && /\bframe\b/.test(driver.expression)) || driver.variables.some((v) => v.targets.some(({ id, kind, path }) => {
  if (id instanceof Scene && (path || v.type === 'CONTEXT_PROP') && path.startsWith('frame_')) return true;
  const of = kind === 'NODETREE' && (id instanceof Material || id instanceof World) ? nodesOf(id) : id;
  return (of instanceof Movable || of instanceof Mesh || of instanceof OwnNodes) && goes(of, seen);
})));

/** What of an object a glTF file can move: its place, which constraints have a part in, and its bones */
const PLACED = /^(location|rotation_|scale|delta_|constraints|pose\.bones)/;
/** What moves in Blender and not in a glTF file: materials, lights, cameras, modifiers and the like */
function notMoving(animated: readonly Animated[], objects: Obj[]): string[] {
  const shown = new Set<unknown>(objects.flatMap((o) => [o, o.data, ...(o.data instanceof Mesh ? materialSlots(o, o.data.data) : [])]));
  const still = animated.flatMap((o) => {
    const [of, name] = o instanceof OwnNodes ? [o.owner, `the nodes of ${o.owner.name}`] : [o, o.name];
    if (!shown.has(of) || o instanceof Mesh) return [];
    const paths = new Set([...everyCurve(o).filter(movesOver), ...driversOf(o).filter((c) => leads(c))].flatMap((c) => ( !(o instanceof Obj && PLACED.test(c.path)) && !(o instanceof Curve && c.path === 'eval_time') ? [c.path] : [])));
    return paths.size ? [`${name} (${[...paths].slice(0, 3).join(', ')}${paths.size > 3 ? ' and more' : ''})`] : [];
  });
  return still.length ? [`Warning: what moves in ${still.slice(0, 5).join('; ')}${still.length > 5 ? ` and ${still.length - 5} more` : ''} stands still in the file, as in Blender: glTF holds the movement of objects, bones and shape keys only.`] : [];
}

/**
 * What a script most likely did not mean, which Blender's exporter passes over in silence: one line each, none when
 * all is well. Not Blender's: it is there so the model sees the mistake in the run's output.
 */
function exportWarnings(s: Session, opt: ExportOptions, evaluate: (o: Obj, me: Mesh) => MeshData): string[] {
  const shown = s.blend.visibleObjects();
  const objects = s.blend.sceneObjects().filter((o) => (!opt.useSelection || s.blend.viewLayer.selected.has(o)) && (!opt.useVisible || shown.includes(o)));
  const meshes = objects.filter((o) => o.data instanceof Mesh);
  const names = (os: Obj[]): string => os.slice(0, 5).map((o) => o.name).join(', ') + (os.length > 5 ? ` and ${os.length - 5} more` : '');
  const out: string[] = [];
  if (!objects.length) out.push(`Warning: nothing was exported${opt.useSelection ? ': no object is selected (use_selection=True)' : ''}.`);
  const skinning = (m: Modifier): boolean => opt.skin.on && m.type === 'ARMATURE';
  const modified = meshes.filter((o) => o.modifiers.some((m) => !skinning(m)));
  if (!opt.applyModifiers && modified.length) out.push(`Warning: the modifiers of ${names(modified)} are not in the file. Pass export_apply=True to export them.`);
  for (const [type, what] of [['CAMERA', 'camera'], ['LIGHT', 'light']] as const) {
    const left = opt[`${what}s`] ? [] : objects.filter((o) => o.type === type);
    if (left.length) out.push(`Warning: the ${what}${left.length > 1 ? 's' : ''} ${names(left)} ${left.length > 1 ? 'are' : 'is'} not in the file. Pass export_${what}s=True to export ${left.length > 1 ? 'them' : 'it'}.`);
  }
  const melted = objects.filter((o) => o.type === 'META');
  if (melted.length) out.push(`Warning: the metaball${melted.length > 1 ? 's' : ''} ${names(melted)} ${melted.length > 1 ? 'are' : 'is'} not in the file, as in Blender. Convert ${melted.length > 1 ? 'them' : 'it'} first: select ${melted.length > 1 ? 'them' : 'it'} and call bpy.ops.object.convert(target='MESH').`);
  out.push(...rigWarnings(objects, opt));
  const now = s.blend.scene.frameCurrent;
  const elsewhere = opt.currentFrame || (opt.animation && opt.skin.rest) ? [] : objects.filter((o) => (!opt.skin.rest || !(o.data instanceof Armature)) && [o, ...(o.data instanceof Mesh ? [o.data] : [])].some((x) => movesBetween(x, 0, now)));
  if (elsewhere.length) out.push(`Warning: the file has ${names(elsewhere)} as at frame 0, not as at the current frame ${now}, as in Blender. Pass export_current_frame=True for frame ${now}.`);
  if (opt.animation) out.push(...notMoving(s.blend.animated, objects));
  const { mode } = opt.animation ?? {};
  const led = mode && mode !== 'SCENE' ? objects.filter((o) => !everyCurve(o).length && (driversOf(o).some((c) => leads(c)) || o.constraints.some((c) => followed(c).some((x) => x !== o && goes(x))))) : [];
  if (led.length) out.push(`Warning: ${names(led)} ${led.length > 1 ? 'follow' : 'follows'} what moves by constraints or drivers, but ${led.length > 1 ? 'have no keys of their own and do' : 'has no key of its own and does'} not move in the file, as in Blender. Pass export_animation_mode='SCENE', or key ${led.length > 1 ? 'them' : 'it'} too.`);
  // Those of what hangs on an armature are in its animations
  const driven = mode && mode !== 'SCENE' && opt.morph.on ? meshes.filter((o) => o.data instanceof Mesh && !(o.parent?.data instanceof Armature && everyCurve(o.parent).length) && !everyCurve(o.data).length && driversOf(o.data).some((c) => leads(c))) : [];
  if (driven.length) out.push(`Warning: drivers move the shape keys of ${names(driven)}, but not in the file, as in Blender: they have no keys, and their object is no child of an armature that has. Pass export_animation_mode='SCENE', or key them too.`);
  const moving = opt.morph.on ? meshes.filter((o) => o.data instanceof Mesh && o.data.data.shapes.length > 1) : [];
  const flat = opt.applyModifiers ? moving.filter((o) => modified.includes(o) && o.data instanceof Mesh && !evaluate(o, o.data).shapes.length) : [];
  if (flat.length) out.push(`Warning: the shape keys of ${names(flat)} do not move in the file: the modifiers make other faces from some of them. Apply the modifiers before adding shape keys (bpy.ops.object.modifier_apply).`);
  const partial = moving.filter((o) => !(opt.applyModifiers && modified.includes(o)) && o.data instanceof Mesh && o.data.data.shapes.some((k, i, [first]) => i > 0 && (k.vertexGroup || k.relative !== first?.id)));
  if (partial.length) out.push(`Warning: the shape keys of ${names(partial)} are in the file without their vertex_group and relative_key, as in Blender: write the places they give into the keys' data.`);
  const empty = meshes.filter((o) => o.data instanceof Mesh && !o.data.data.faceCount);
  if (empty.length) out.push(`Warning: ${names(empty)} ${empty.length > 1 ? 'have' : 'has'} no faces.`);
  const bare = opt.materials === 'NONE' ? [] : meshes.filter((o) => o.data instanceof Mesh && o.data.data.faceCount && !o.data.materials.some((m, i) => (o.slotMaterialAt(i) ?? m) !== null));
  if (bare.length && bare.length < meshes.length) out.push(`Warning: ${names(bare)} ${bare.length > 1 ? 'have' : 'has'} no material and will show plain white.`);
  const shape: Record<'unused' | 'flipped' | 'inward' | 'fan', Obj[]> = { unused: [], flipped: [], inward: [], fan: [] };
  for (const o of meshes) {
    if (!(o.data instanceof Mesh)) continue;
    const me = opt.applyModifiers ? evaluate(o, o.data) : o.data.data;
    const slots = materialSlots(o, me);
    if (opt.materials !== 'NONE' && me.faceCount && slots.some(Boolean) && me.materialIndex.every((i) => slots[i] === null)) shape.unused.push(o);
    const g = shapeOf(me);
    if (g.flipped) shape.flipped.push(o);
    else if (g.inward) shape.inward.push(o);
    if (g.fan) shape.fan.push(o);
    const stretched = o.modifiers.find((m) => m.type === 'BEVEL' || m.type === 'SOLIDIFY');
    const sc = o.scale.map(Math.abs);
    if (stretched && Math.max(...sc) > Math.min(...sc) * 1.01) out.push(`Warning: the ${stretched.name} width on ${o.name} is stretched by its scale (${o.scale.map((x) => +x.toFixed(3)).join(', ')}). Apply the scale first: bpy.ops.object.transform_apply(scale=True).`);
    const world = o.matrixWorld;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < me.vertCount; i++) {
      const z = transformPoint(world, me.vert(i))[2];
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
    if (lo < -1e-4 && hi > 0 && -lo < 0.1 * (hi - lo)) out.push(`Warning: ${o.name} sinks ${+(-lo).toFixed(4)} below the ground (z = 0).`);
  }
  if (opt.materials !== 'NONE') out.push(...drawnByNodes(meshes));
  if (shape.unused.length) out.push(`Warning: ${names(shape.unused)}: the faces use an empty material slot, not the slot that has a material. A Boolean gives a mesh without material an empty slot 0: append the material before it, or set data.materials[0].`);
  if (shape.flipped.length) out.push(`Warning: ${names(shape.flipped)}: some faces point the other way from their neighbours. bmesh.ops.recalc_face_normals fixes them.`);
  if (shape.inward.length) out.push(`Warning: ${names(shape.inward)}: the faces point inward. bmesh.ops.recalc_face_normals or reverse_faces fixes them.`);
  if (shape.fan.length) out.push(`Warning: ${names(shape.fan)}: edges shared by more than two faces (overlapping or doubled faces).`);
  return out;
}

/** The materials the objects show, with what their nodes make that a glTF cannot hold */
export const lostOf = (objects: Obj[]): { name: string; drawn: string[]; shaders: string[] }[] =>
  [...new Set(objects.flatMap((o) => (o.data instanceof Mesh ? materialSlots(o, o.data.data) : [])))].flatMap((m) => (m ? [{ name: m.name, ...lost(flat(m)) }] : []));

/** What is told of them */
function drawnByNodes(objects: Obj[]): string[] {
  const all = lostOf(objects);
  const told = (kind: 'drawn' | 'shaders'): string => {
    const those = all.filter((x) => x[kind].length).map((x) => `${x.name} (${x[kind].join(', ')})`);
    return those.slice(0, 5).join(', ') + (those.length > 5 ? ` and ${those.length - 5} more` : '');
  };
  const [drawn, shaders] = [told('drawn'), told('shaders')];
  return [
    ...(drawn ? [`Warning: what the nodes of these materials draw is not in the file, as in Blender, since glTF has images only: ${drawn}. Bake it: give the mesh UVs and the material an Image Texture node with a new image, make it nodes.active, bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}) with scene.render.engine = 'CYCLES' ('ROUGHNESS' and 'NORMAL' into Non-Color images), then link the images in place of the nodes.`] : []),
    ...(shaders ? [`Warning: these shaders are not in the file, as in Blender, since a glTF material is one Principled BSDF or one Emission: ${shaders}. Make the surface with one Principled BSDF: Metallic 1 for a Glossy BSDF, Transmission Weight 1 for a Glass BSDF, and what mixes in a Transparent BSDF linked to its Alpha.`] : [])
  ];
}

/** What of armatures and the meshes they move is not in the file, though it was made */
function rigWarnings(objects: Obj[], opt: ExportOptions): string[] {
  if (!opt.skin.on) return [];
  return objects.flatMap((o) => {
    const { data } = o;
    if (data instanceof Armature && opt.skin.rest && !(opt.animation && everyCurve(o).length)) {
      const posed = data.bones.filter((b) => o.pose.some((p) => p.bone === b.id && placeOf(p).some((x, i) => Math.abs(x - (i % 5 ? 0 : 1)) > 1e-4)));
      if (posed.length) return [`Warning: the pose of ${o.name} is not in the file, which has the bones at rest: key it (bone.keyframe_insert), or pass export_rest_position_armature=False${everyCurve(o).length && !opt.currentFrame ? ' and export_current_frame=True' : ''}.`];
    }
    if (!(data instanceof Mesh)) return [];
    const by = o.modifiers.flatMap((m) => (m.type === 'ARMATURE' ? [m.settings.get('object')] : [])).find((x) => x instanceof Obj);
    if (!by) return [];
    if (!objects.includes(by)) return [`Warning: ${o.name} is in the file without ${by.name}, which moves it: select both.`];
    if (by.data instanceof Armature && !skinBones(data.data, by.data).length) return [`Warning: ${by.name} does not move ${o.name}: it has no vertex group with the name of a bone. bpy.ops.object.parent_set(type='ARMATURE_AUTO') makes them.`];
    return everyCurve(o).length ? [`Warning: the animation of ${o.name} is not in the file: its bones move it. Key ${by.name} instead.`] : [];
  });
}

/** How a mesh's faces meet: neighbours facing opposite ways, a closed mesh facing inward, edges of three faces or more */
function shapeOf(me: MeshData): { flipped: boolean; inward: boolean; fan: boolean } {
  const { loopVert, loopStart, loopTotal } = me;
  // Of each edge, how many faces have it, and how many of them go along it from its lower vertex
  const numbers = new Edges(loopVert.length / 2);
  const uses = new Int32Array(loopVert.length);
  const up = new Int32Array(loopVert.length);
  for (let f = 0; f < loopStart.length; f++) {
    const s = loopStart[f] ?? 0;
    const end = s + (loopTotal[f] ?? 0);
    for (let l = s; l < end; l++) {
      const [a, b] = [loopVert[l] ?? 0, loopVert[l + 1 === end ? s : l + 1] ?? 0];
      const e = numbers.of(a, b);
      uses[e] = (uses[e] ?? 0) + 1;
      if (a < b) up[e] = (up[e] ?? 0) + 1;
    }
  }
  const each = uses.subarray(0, numbers.count);
  const fan = each.some((n) => n > 2);
  const closed = me.faceCount > 0 && each.every((n) => n === 2);
  const flipped = each.some((n, e) => n === 2 && up[e] !== 1);
  let volume = 0;
  if (closed && !flipped) for (let f = 0; f < me.faceCount; f++) {
    const vs = me.facePoints(f);
    for (let i = 1; i + 1 < vs.length; i++) volume += dot(vs[0] ?? [0, 0, 0], cross(vs[i] ?? [0, 0, 0], vs[i + 1] ?? [0, 0, 0])) / 6;
  }
  return { flipped, inward: volume < 0, fan };
}

/** One line on the scene, for the end of a blender run: its objects, their faces and bounds, and the files written */
export function sceneSummary(s: Session, written: string[]): string {
  const objects = s.blend.sceneObjects();
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let faces = 0;
  for (const o of objects) {
    if (!(o.data instanceof Mesh)) continue;
    const me = evaluatedSurface(o, o.data);
    const world = o.matrixWorld;
    faces += me.faceCount;
    for (let i = 0; i < me.vertCount; i++) {
      const p = transformPoint(world, me.vert(i));
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(at(lo, k), at(p, k));
        hi[k] = Math.max(at(hi, k), at(p, k));
      }
    }
  }
  const shown = objects.slice(0, 6).map((o) => o.name).join(', ') + (objects.length > 6 ? `, and ${objects.length - 6} more` : '');
  const parts = [`Scene: ${objects.length} object${objects.length === 1 ? '' : 's'}${objects.length ? ` (${shown})` : ''}`];
  if (faces) parts.push(`${faces} faces, bounds (Z up) ${['x', 'y', 'z'].map((a, k) => `${a} ${at(lo, k).toFixed(2)}..${at(hi, k).toFixed(2)}`).join(' ')}`);
  parts.push(written.length ? `wrote ${[...new Set(written)].join(', ')}` : 'wrote no file');
  return `${parts.join('; ')}.`;
}

/** The whole scene as it shows at the current frame */
export const AS_IT_STANDS: ExportOptions = { ...DEFAULT_EXPORT, applyModifiers: true, metaballs: true, cameras: true, lights: true, currentFrame: true, skin: { ...DEFAULT_EXPORT.skin, rest: false } };

/**
 * save_mainfile: the session as glTF (cameras, lights, extras, the evaluated meshes), with all of bpy.data in the
 * root's extras.bpy so that opening it again goes on where this left off
 */
export function saveMain(s: Session, path: string): void {
  const glb = path.toLowerCase().endsWith('.glb');
  const base = path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
  settleEdits(s.blend);
  // Saving leaves the objects as the script has them
  const drawn = new Map<Image, number>();
  const restore = keepValues(s.blend.animated.filter((o) => everyCurve(o).length));
  const out = exportGltf(s.blend, { ...AS_IT_STANDS, format: glb ? 'GLB' : 'GLTF_SEPARATE', extras: true, copies: true, morph: { ...DEFAULT_EXPORT.morph, whole: true } }, `${base}.bin`, (o, d, posed) => {
    const data = d instanceof Mesh ? evaluatedShapes(o, d, posed) : evaluatedSurface(o, d);
    if (!data) s.messages.push(`Warning: the shape keys of ${o.name} do not move in the saved file: its modifiers make another number of faces from some of them. Apply the modifiers before adding shape keys.`);
    return data ?? evaluatedSurface(o, d, posed);
  }, drawn);
  restore();
  s.messages.push(...drawnByNodes(s.blend.sceneObjects()));
  const files = new Map(out.map((f) => [f.suffix ? `/${base}${f.suffix}` : '/main', f.bytes]));
  const file = readGltf('/main', files);
  addSnapshot(s.blend, file.json, file, drawn);
  const bin = files.get(`/${base}.bin`) ?? binChunk(out[0]?.bytes);
  const json = new TextEncoder().encode(JSON.stringify(file.json));
  const written = glb ? [{ suffix: '', bytes: packGlb(json, bin) }] : [{ suffix: '', bytes: json }, ...(bin ? [{ suffix: '.bin', bytes: bin }] : [])];
  s.write(written.map((f) => ({ path: f.suffix ? path.replace(/\.[^./]*$/, '') + f.suffix : path, bytes: f.bytes })));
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
