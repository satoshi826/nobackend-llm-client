// bpy.ops.object.bake
import type { Session } from '../api';
import { AXES, BAKE_TYPES, bakeInto, open, spread, type Baked, type BakeType } from '../bake';
import { Others, type Shown } from '../bake-from';
import { doing } from '../doing';
import { flat } from '../flat';
import { evaluatedMesh, materialSlots } from '../modifiers';
import { RENDER_RNA } from '../render-settings';
import { BpyError, Image, Material, Mesh, unsupported, type Obj } from '../scene';
import { shownMesh } from '../structs/object';
import { Surface } from '../shader/points';
import { enumOf } from '../values';
import type { OpArgs } from './args';
import { CANCELLED, FINISHED, pollFailed, type OpFn } from './operator';

const TYPES = ['COMBINED', 'AO', 'SHADOW', 'POSITION', 'NORMAL', 'UV', 'ROUGHNESS', 'EMIT', 'ENVIRONMENT', 'DIFFUSE', 'GLOSSY', 'TRANSMISSION'] as const;
const PASSES = ['NONE', 'EMIT', 'DIRECT', 'INDIRECT', 'COLOR', 'DIFFUSE', 'GLOSSY', 'TRANSMISSION'] as const;
const failed = (text: string): BpyError => new BpyError('RuntimeError', `Error: ${text}`);

/** What is baked, when this can bake it: the colors, not the light on them */
function bakeType(s: Session, a: OpArgs): BakeType {
  const type = a.enum('type', TYPES, 'COMBINED');
  const { bake } = s.blend.scene;
  const passes = a.kw.pass_filter === undefined ? new Set(PASSES.filter((p) => p !== 'NONE' && bake.get(`use_pass_${p.toLowerCase()}`) !== false)) : a.flags('pass_filter', PASSES);
  if (type === 'DIFFUSE' || type === 'GLOSSY' || type === 'TRANSMISSION') {
    const parts = (['DIRECT', 'INDIRECT', 'COLOR'] as const).filter((p) => passes.has(p));
    if (!parts.length) throw failed('Bake pass requires Direct, Indirect, or Color contributions to be enabled');
    if (type === 'DIFFUSE' && parts.length > 1) throw unsupported("Baking type='DIFFUSE' with the light on it", "Bake the color alone: bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}).");
    if (type === 'DIFFUSE' && !passes.has('COLOR')) throw unsupported("Baking the light of type='DIFFUSE'", "Bake the color: pass_filter={'COLOR'}. Light is not baked here.");
  }
  const known = BAKE_TYPES.find((t) => t === type);
  if (!known) throw unsupported(`bpy.ops.object.bake(type='${type}')`, "Light is not baked here. Bake the material: 'DIFFUSE' with pass_filter={'COLOR'}, 'ROUGHNESS', 'NORMAL' or 'EMIT'. Any value of the nodes, such as Metallic, goes through 'EMIT': link it to an Emission node and that to the output.");
  return known;
}

/** The image a material is baked into: that of the texture node made active last, or of its first one */
function imageOf(m: Material): Image | undefined {
  const node = m.activeTexture && m.nodes.includes(m.activeTexture) ? m.activeTexture : m.nodes.find((n) => n.isTexture);
  const image = node?.select && node.idname === 'ShaderNodeTexImage' ? node.props.get('image') : undefined;
  return image instanceof Image ? image : undefined;
}

/** An argument, or what bpy.context.scene.render.bake has when it is left out */
const setting = (s: Session, name: string): unknown => s.blend.scene.bake.get(name) ?? RENDER_RNA.BakeSettings?.[name]?.d;

/** The mesh of a cage, whose faces are those of the object baked */
function cageOf(cage: Obj | undefined, baked: Baked[]): Surface {
  if (!(cage?.data instanceof Mesh)) throw failed('No valid cage object');
  const surface = new Surface(cage, evaluatedMesh(cage, cage.data));
  if (baked.some(({ me }) => me.faceCount !== surface.me.faceCount || me.loopCount !== surface.me.loopCount)) throw failed('Invalid cage object, the cage mesh must have the same number of faces as the active object');
  return surface;
}

function bake(s: Session, a: OpArgs): string[] {
  const { blend } = s;
  const { scene } = blend;
  const active = blend.viewLayer.active;
  if (!(active?.data instanceof Mesh) || active.hideViewport) throw pollFailed('object.bake');
  const type = bakeType(s, a);
  const flag = (name: string): boolean => a.bool(name, setting(s, name) === true);
  const number = (name: string): number => a.int(name, Number(setting(s, name)), 0);
  const choice = <T extends string>(name: string, items: readonly T[]): T => a.enum(name, items, enumOf(setting(s, name), items, name));
  if (choice('target', ['IMAGE_TEXTURES', 'VERTEX_COLORS']) === 'VERTEX_COLORS') throw unsupported("Baking with target='VERTEX_COLORS'", "Bake into an image, or set the color attribute's data yourself.");
  if (choice('save_mode', ['INTERNAL', 'EXTERNAL']) === 'EXTERNAL') throw unsupported("Baking with save_mode='EXTERNAL'", 'Bake into the image: export_scene.gltf writes it into the file.');
  const toActive = flag('use_selected_to_active');
  const [hull, extrusion, reach] = [flag('use_cage'), a.num('cage_extrusion', Number(setting(s, 'cage_extrusion')), 0), a.num('max_ray_distance', Number(setting(s, 'max_ray_distance')), 0)];
  const cageName = a.str('cage_object', '');
  const cage = cageName ? blend.objects.find((o) => o.name === cageName) : scene.bakeCage;
  // Only for baking into files
  for (const k of ['filepath', 'width', 'height', 'use_split_materials', 'use_automatic_name']) a.any(k);
  const [clears, margin] = [flag('use_clear'), number('margin')];
  // Blender fills this one with what the face over the edge has; here it goes on from the edge, as far
  const adjacent = choice('margin_type', ['ADJACENT_FACES', 'EXTEND']) === 'ADJACENT_FACES';
  const space = choice('normal_space', ['OBJECT', 'TANGENT']);
  const axes = ['normal_r', 'normal_g', 'normal_b'].map((k) => choice(k, AXES));
  const uv = a.str('uv_layer', '');
  a.done();
  if (scene.engine !== 'CYCLES') throw failed('Current render engine does not support baking');

  const objects = blend.selectedObjects();
  if (!objects.length) throw failed('No valid selected objects');
  const from = toActive ? objects.filter((o) => o !== active).map((object): Shown => {
    const me = shownMesh(blend, object);
    if (!me) throw failed(`Object "${object.name}" is not a mesh or cannot be converted to a mesh (Curve, Text, Surface or Metaball)`);
    return { object, me, slots: materialSlots(object, me).map((m) => m && flat(m)) };
  }) : [];
  if (toActive && !from.length) throw failed('No valid selected objects');
  const baked = (toActive ? [active] : objects).map((object): Baked => {
    if (!(object.data instanceof Mesh)) throw failed(`Object "${object.name}" is not a mesh`);
    if (object.hideRender) throw failed(`Object "${object.name}" is not enabled for rendering`);
    const me = evaluatedMesh(object, object.data);
    const slots = materialSlots(object, me);
    if (!me.uvLayers.length) throw failed(`No active UV layer found in the object "${object.name}"`);
    if (uv && !me.uvLayers.some((l) => l.name === uv)) throw failed(`No UV layer named "${uv}" found in the object "${object.name}"`);
    if (!slots.length) throw failed('No active image found, add a material or bake to an external file');
    const images = slots.map((m, i) => {
      const image = m ? imageOf(m) : undefined;
      if (!image) s.messages.push(m ? `Info: No active and selected image texture node found in material "${m.name}" (${i}) for object "${object.name}"` : `Info: No active image found in material slot (${i}) for object "${object.name}"`);
      return image;
    });
    return { object, me, slots: slots.map((m) => m && flat(m)), images };
  });
  if (!baked.some(({ images }) => images.some(Boolean))) return CANCELLED;

  const drawn = new Map<Image, Uint8Array>();
  const smooth = scene.cycles.get('samples') !== 1;
  const others = toActive ? new Others(from, { extrusion, reach: reach || Infinity, hull, ...(hull && cage !== null && { cage: cageOf(cage, baked) }) }) : undefined;
  for (const one of baked) for (const image of new Set(one.images)) {
    if (!image) continue;
    if (!drawn.has(image)) open(image, type === 'NORMAL' && space === 'TANGENT', clears);
    const layer = uv || (one.me.uvLayers[one.me.activeUv] ?? one.me.uvLayers[0])?.name || '';
    const now = doing(`the bake of "${one.object.name}" into "${image.name}"`, () => bakeInto(image, one, { type, smooth, space, axes, uv: layer, ...(others && { others }) }));
    const all = drawn.get(image);
    drawn.set(image, all ? all.map((x, i) => x | (now[i] ?? 0)) : now);
  }
  for (const [image, mask] of drawn) if (margin) spread(image, mask, adjacent ? margin + 1 : margin, adjacent);
  for (const { images } of baked) if (images.some(Boolean)) s.messages.push('Info: Baking map saved to internal image, save it externally or pack it');
  return FINISHED;
}

export const BAKE_OPS: Record<string, OpFn> = { 'object.bake': bake };
