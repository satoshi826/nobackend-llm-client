// bpy.data as a .blend file, as Blender 5.3 writes one: the IDs, and the scene with its collections and view layer. It
// holds no windows: Blender keeps those it has open
import { Camera, Curve, Light, Material, Movable, SELECT_MODES, ShaderNode, type Blend, type Collection, type ID, type IdKind, type Mesh, type MetaBall, type Scene, type SelectMode, type World } from './core';
import { writeAction, writeAnimation } from './action';
import type { Block, BlendFile } from './file';
import { writeArmature } from './armature';
import { writeCurve, writeFont } from './curve';
import { writeImage } from './image';
import { writeKeys, writeMesh } from './mesh';
import { writeLattice } from './lattice';
import { writeMetaBall } from './metaball';
import { EMBEDDED, writeGroup, writeRamp, writeTree } from './nodes';
import { writeObject } from './object';
import { writeProps } from './props';
import { isFields, type Fields, type Rec } from './rec';
import { writeRender } from './render';
import { smoothGroup } from './smooth';
import { blenderDna, newOne, rnaPlaces, setProps, smooth, texturePlaces, VERSION } from './tables';
import { BlendWriter, listOf, type Known } from './writer';

/** The two letters each kind of ID goes by in a file */
export const CODES: Record<IdKind, string> = { objects: 'OB', actions: 'AC', images: 'IM', meshes: 'ME', curves: 'CU', metaballs: 'MB', lattices: 'LT', armatures: 'AR', fonts: 'VF', materials: 'MA', cameras: 'CA', lights: 'LA', worlds: 'WO', textures: 'TE', node_groups: 'NT', collections: 'GR', scenes: 'SC' };
const FAKE_USER = 512;
/** The flag of a camera that blurs what is out of focus */
const DOF = 1;
const FILE_CODE = 'GLOB';
export const BASE = { selected: 1, shown: 214, hidden: 448 };

/** Fields by their names in Blender's interface */
export const CAMERA: [keyof Camera, string][] = [
  ['type', 'type'], ['lens', 'lens'], ['sensorWidth', 'sensor_width'], ['sensorHeight', 'sensor_height'], ['sensorFit', 'sensor_fit'], ['clipStart', 'clip_start'], ['clipEnd', 'clip_end'], ['orthoScale', 'ortho_scale'], ['shiftX', 'shift_x'], ['shiftY', 'shift_y'], ['lensUnit', 'lens_unit']
];
export const LIGHT: [keyof Light, string][] = [['type', 'type'], ['energy', 'energy'], ['shape', 'shape'], ['size', 'size'], ['sizeY', 'size_y'], ['useCustomDistance', 'use_custom_distance'], ['cutoffDistance', 'cutoff_distance'], ['exposure', 'exposure'], ['normalize', 'normalize'], ['spread', 'spread']];
export const LIGHT_PARTS = [['PointLight', [['shadowSoftSize', 'shadow_soft_size']]], ['SpotLight', [['spotSize', 'spot_size'], ['spotBlend', 'spot_blend']]], ['SunLight', [['angle', 'angle']]]] as const;
export const MATERIAL: [keyof Material, string][] = [['metallic', 'metallic'], ['roughness', 'roughness'], ['useBackfaceCulling', 'use_backface_culling'], ['surfaceRenderMethod', 'surface_render_method']];
export const SCENE: ['Scene' | 'RenderSettings' | 'UnitSettings', [keyof Scene, string][]][] = [
  ['Scene', [['frameStart', 'frame_start'], ['frameEnd', 'frame_end'], ['frameStep', 'frame_step']]],
  ['RenderSettings', [['resolutionX', 'resolution_x'], ['resolutionY', 'resolution_y'], ['resolutionPercentage', 'resolution_percentage'], ['pixelAspectX', 'pixel_aspect_x'], ['pixelAspectY', 'pixel_aspect_y'], ['fps', 'fps'], ['fpsBase', 'fps_base']]],
  ['UnitSettings', [['unitSystem', 'system'], ['unitScale', 'scale_length'], ['unitRotation', 'system_rotation'], ['lengthUnit', 'length_unit'], ['massUnit', 'mass_unit'], ['unitSeparate', 'use_separate']]]
];
/** The numbers of the unit systems, whose units change with them in Blender */
export const UNIT_SYSTEMS = ['NONE', 'METRIC', 'IMPERIAL'];
const propsOf = <T extends object>(o: T, table: readonly (readonly [keyof T, string])[]): [string, unknown][] => table.map(([k, name]) => [name, o[k]]);

/** What was made of bpy.data. left: what the file does not have, for the script's output */
export interface Written {
  file: BlendFile;
  known: Known;
  left: string[];
}
/** known: where the IDs were in the file they came from (keep.ts) */
export function writeBlendFile(b: Blend, known?: Known): Written {
  // A scene's own collection is a part of it, with no users
  const w = new BlendWriter(blenderDna(), new Set([...b.used(), ...b.scenes.map((s) => s.collection)]), known);
  const left = new Set<string>();
  const head = (id: ID, code: string): Fields => ({ name: code + id.name, flag: id.useFakeUser ? FAKE_USER : 0, properties: writeProps(w, id.props) });
  const layers = new Map(b.scenes.map((s) => [s, w.address()]));
  w.id(FILE_CODE, w.one('FileGlobal', { curscene: w.of(b.scene), cur_view_layer: layers.get(b.scene) ?? 0n }));
  const put = <T extends ID>(all: T[], make: (id: T, head: Fields) => Rec) => {
    for (const id of all.filter(w.saves)) {
      const code = CODES[id.kind];
      w.begin(w.of(id));
      const rec = make(id, head(id, code));
      if (id instanceof Movable) rec.set({ adt: writeAnimation(w, id.animation, code) });
      w.id(code, rec, w.of(id));
    }
  };
  put(b.scenes, (s, id) => writeScene(w, b, s, id, layers.get(s) ?? 0n));
  put(b.collections, (c, id) => writeCollection(w, c, { id }));
  put(b.objects, (o, id) => writeObject(w, o, id, left));
  put(b.meshes, (m, id) => writeMesh(w, m, id).set(slots(w, m)));
  for (const m of b.meshes.filter((x) => x.data.shapes.length && w.saves(x))) {
    w.begin(w.keysOf(m));
    w.id('KE', writeKeys(w, m, { name: `KE${m.keyName}` }, writeAnimation(w, m.animation, 'KE')), w.keysOf(m));
  }
  put(b.curves, (c, id) => writeCurve(w, c, id).set(slots(w, c)));
  put(b.fonts, (f, id) => writeFont(w, f, id));
  put(b.metaballs, (m, id) => writeMetaBall(w, m, id).set(slots(w, m)));
  put(b.lattices, (l, id) => writeLattice(w, l, id));
  put(b.armatures, (a, id) => writeArmature(w, a, id));
  put(b.materials, (m, id) => {
    const [r, g, bl, a] = m.diffuseColor;
    const rec = w.one('Material', { id, r, g, b: bl, a, nodetree: writeTree(w, m, m, m.nodesName, left) });
    setProps([rec], rnaPlaces('Material'), propsOf(m, MATERIAL));
    return rec;
  });
  put(b.worlds, (o, id) => writeWorld(w, o, id, left));
  put(b.cameras, (c, id) => {
    const rec = w.one('Camera', { id });
    setProps([rec], rnaPlaces('Camera'), propsOf(c, CAMERA));
    rec.inner('dof').set({ flag: c.useDof ? DOF : 0, focus_object: w.of(c.focusObject), focus_distance: c.focusDistance, aperture_fstop: c.fStop });
    return rec;
  });
  put(b.lights, (l, id) => writeLight(w, l, id, left));
  put(b.images, (i, id) => writeImage(w, i, id));
  put(b.textures, (t, id) => {
    const rec = w.one('Tex', { id, coba: t.ramp ? w.data([writeRamp(w.one('ColorBand'), t.ramp)]) : 0n });
    for (const places of texturePlaces(t.type)) setProps([rec], places, [['type', t.type], ...t.settings], w.of);
    return rec;
  });
  put(b.node_groups, (g, id) => writeGroup(w, g, id, left));
  if (w.has(smooth) && !known?.ids.has(smooth)) {
    w.begin(w.of(smooth));
    w.id('NT', smoothGroup(w), w.of(smooth));
  }
  put(b.actions, (a, id) => writeAction(w, a, id));
  const file = w.file(VERSION);
  return { file, known: { ...w.now(), taken: takenIn(file.blocks) }, left: [...left] };
}
export const takenIn = (blocks: Block[]): Set<bigint> => new Set(blocks.map((b) => b.address));
const slots = (w: BlendWriter, { materials }: Mesh | Curve | MetaBall): Fields => ({ mat: w.pointers(materials.map(w.of)), totcol: materials.length });

function writeWorld(w: BlendWriter, o: World, id: Fields, left: Set<string>): Rec {
  const [horr, horg, horb] = o.color;
  return w.one('World', { id, horr, horg, horb, nodetree: writeTree(w, o, o, o.nodesName, left) });
}
/** With the nodes Blender gives a new light: bpy has none */
function writeLight(w: BlendWriter, l: Light, id: Fields, left: Set<string>): Rec {
  const [r, g, b] = l.color;
  const [from, to] = [new ShaderNode('Emission', 'ShaderNodeEmission'), new ShaderNode('Light Output', 'ShaderNodeOutputLight')];
  from.inputs.set('Color', [1, 1, 1, 1]);
  from.location = [-200, 100];
  to.location = [200, 100];
  const rec = w.one('Lamp', { id, r, g, b, nodetree: writeTree(w, { nodes: [from, to], links: [{ from, fromSocket: 'Emission', to, toSocket: 'Surface' }], activeNode: null, activeTexture: null }, l, 'Shader Nodetree', left) });
  setProps([rec], rnaPlaces('Light'), propsOf(l, LIGHT));
  for (const [part, table] of LIGHT_PARTS) setProps([rec], rnaPlaces(part), propsOf<Light>(l, table));
  return rec;
}

const writeCollection = (w: BlendWriter, c: Collection, fields: Fields): Rec => {
  const rec = w.one('Collection', { ...fields, gobject: w.listed('CollectionObject', c.objects.map((o) => ({ ob: w.of(o) }))), children: w.listed('CollectionChild', c.children.map((x) => ({ collection: w.of(x) }))) });
  setProps([rec], rnaPlaces('Collection'), [['hide_viewport', c.hideViewport], ['hide_render', c.hideRender], ['instance_offset', c.instanceOffset]]);
  return rec;
};

/** The tools' settings of a new scene, with what edit mode selects and what it weighs in vertex groups */
function tools(modes: SelectMode[], weight: number): Fields {
  const [start, ...more] = several(newOne('Scene').toolsettings);
  return { $: 'ToolSettings', of: [{ ...start, selectmode: SELECT_MODES.reduce((n, m, i) => n | (modes.includes(m) ? 1 << i : 0), 0), vgroup_weight: weight }, ...more] };
}
const several = (hung: unknown): Fields[] => (isFields(hung) && Array.isArray(hung.of) ? hung.of.filter(isFields) : []);

function writeScene(w: BlendWriter, b: Blend, s: Scene, id: Fields, layer: bigint): Rec {
  const master = w.of(s.collection);
  w.data([writeCollection(w, s.collection, { id: { name: 'GRScene Collection', flag: EMBEDDED }, owner_id: w.of(s) })], [], master);
  const current = s === b.scene;
  const view = current ? b.viewLayer : undefined;
  const tree = (c: Collection): Fields => w.list(c.children.map((x) => {
    const rec = w.one('LayerCollection', { collection: w.of(x), layer_collections: tree(x) });
    setProps([rec], rnaPlaces('LayerCollection'), [['exclude', view?.excluded.has(x)], ['hide_viewport', view?.hidden.has(x)]]);
    return rec;
  }), c.children.map((x) => layerOf(x)));
  // A collection may be in several others: the active one is shown where it is met last
  const shown = new Map<Collection, bigint>();
  const layerOf = (c: Collection) => {
    const a = w.address();
    shown.set(c, a);
    return a;
  };
  const objects = s === b.scene ? b.layerObjects() : s.collection.allObjects();
  const bases = objects.map(() => w.address());
  const root = w.data('LayerCollection', { collection: master, layer_collections: tree(s.collection) }, layerOf(s.collection));
  w.data('ViewLayer', {
    name: b.viewLayer.name,
    object_bases: w.listed('Base', objects.map((object) => ({ object: w.of(object), flag: (object.hidden ? BASE.hidden : BASE.shown) | (view?.selected.has(object) ? BASE.selected : 0) })), bases),
    basact: view?.active ? (bases[objects.indexOf(view.active)] ?? 0n) : 0n, layer_collections: listOf([root]), active_collection: (current ? shown.get(b.activeCollection) : undefined) ?? root
  }, layer);
  const rec = w.one('Scene', { toolsettings: tools(current ? b.selectMode : ['VERT'], s.vertexGroupWeight) }).set({ id, camera: w.of(s.camera), world: w.of(s.world), master_collection: master, view_layers: listOf([layer]), r: { cfra: s.frameCurrent, subframe: s.subframe, engine: s.engine }, cursor: { location: current ? b.cursor : [0, 0, 0] } });
  for (const [type, table] of SCENE) setProps([rec], rnaPlaces(type), propsOf(s, table));
  rec.inner('unit').set({ system: UNIT_SYSTEMS.indexOf(s.unitSystem) });
  writeRender(w, rec, s);
  return rec;
}
