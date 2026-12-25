// A .blend file as bpy.data: the IDs bpy has kinds for, in the order of their names
import { SELECT_MODES } from '../bmesh';
import { f32v } from '../math';
import { Action, Armature, Blend, BpyError, Camera, Collection, Curve, Image, Light, Material, Mesh, NodeGroup, Obj, Scene, TextCurve, Texture, World, type ID } from '../scene';
import { readAction, readAnimation } from './action';
import { readArmature } from './armature';
import { isText, readCurve } from './curve';
import { readBlend } from './file';
import { readPicture } from './image';
import { readKeys, readMesh } from './mesh';
import { readGroup, readTree } from './nodes';
import { materialOf, readObject } from './object';
import { readProps } from './props';
import { Records, type Rec } from './rec';
import { readSmooth } from './smooth';
import { getProps, rnaPlaces, smooth } from './tables';
import type { Known } from './writer';
import { BASE, CAMERA, LIGHT, LIGHT_PARTS, MATERIAL, SCENE, TEXTURE, UNIT_SYSTEMS } from './write';

/** Meshes are attributes by name since then; Blender itself brings older files up to it */
const OLDEST = 500;
const FAKE_USER = 512;
/** The source of the images Blender renders to, which every session has */
const RENDERED = 5;

const newOf = (code: string, r: Rec): ID | undefined => {
  switch (code) {
    case 'OB': return new Obj(null);
    case 'AC': return new Action();
    case 'IM': return r.num('source') === RENDERED ? undefined : new Image();
    case 'ME': return new Mesh();
    case 'CU': return isText(r) ? new TextCurve() : new Curve();
    case 'AR': return new Armature();
    case 'MA': return new Material();
    case 'CA': return new Camera();
    case 'LA': return new Light('POINT');
    case 'WO': return new World();
    case 'TE': return new Texture();
    case 'NT': return r.text('idname') === 'ShaderNodeTree' ? new NodeGroup() : undefined;
    case 'GR': return new Collection();
    case 'SC': return new Scene();
    default: return undefined;
  }
};
const assign = <T extends object>(o: T, table: readonly (readonly [keyof T, string])[], props: Map<string, unknown>) => {
  for (const [k, name] of table) if (props.get(name) !== undefined) Reflect.set(o, k, props.get(name));
};

/** known: where each ID is in the file. left: what of the file bpy does not have */
export function readBlendFile(bytes: Uint8Array): { blend: Blend; known: Known; left: string[] } {
  const file = readBlend(bytes);
  if (file.version < OLDEST) throw new BpyError('RuntimeError', `Error: the file was saved by Blender ${Math.floor(file.version / 100)}.${file.version % 100}. Save it again in Blender 5 to open it here.`);
  const records = new Records(file);
  const b = new Blend();
  b.scenes.length = 0;
  const left = new Set<string>();
  const ids = new Map<bigint, ID>();
  const of = new Map<ID, Rec>();
  const known: Known = { ids: new Map(), keys: new Map(), taken: new Set(file.blocks.map((r) => r.address)) };
  for (const r of records.ids) {
    const id = newOf(records.codeOf(r), r);
    if (!id) continue;
    const head = r.inner('id');
    id.name = head.text('name').slice(2);
    id.useFakeUser = (head.num('flag') & FAKE_USER) !== 0;
    id.props = readProps(head.to('properties'));
    ids.set(r.home, id);
    known.ids.set(id, r.home);
    of.set(id, r);
  }
  const idOf = (r: Rec | undefined): ID | null => (r && ids.get(r.home)) ?? null;
  const objectOf = (r: Rec | undefined) => {
    const o = idOf(r);
    return o instanceof Obj ? o : null;
  };
  // What others are told by comes before them: an object's kind is that of its data, a node's inputs those of its group
  const order = (id: ID) => (id instanceof NodeGroup || id instanceof Armature ? 0 : id instanceof Obj ? 2 : 1);
  for (const [id, r] of [...of].sort(([a], [c]) => order(a) - order(c))) {
    if (id instanceof Scene) b.scenes.push(id);
    else b.place(id);
    if (id instanceof Mesh) {
      for (const name of readMesh(r, id)) left.add(`the attribute ${name} of the mesh ${id.name}`);
      id.materials = r.ids('mat').map((m) => materialOf(idOf(m)));
      const key = r.id('key');
      if (key) {
        readKeys(key, id);
        known.keys.set(id, key.home);
        id.animation = readAnimation(key.to('adt'), idOf);
      }
    } else if (id instanceof Curve) {
      readCurve(r, id, idOf);
      id.materials = r.ids('mat').map((m) => materialOf(idOf(m)));
    } else if (id instanceof Obj) readObject(r, id, idOf, left);
    else if (id instanceof Material || id instanceof World) {
      const tree = r.to('nodetree');
      if (tree) Object.assign(id, readTree(tree, idOf, left));
      if (id instanceof Material) {
        assign(id, MATERIAL, getProps([r], rnaPlaces('Material')));
        id.diffuseColor = ['r', 'g', 'b', 'a'].map((c) => r.num(c));
      } else id.color = [r.num('horr'), r.num('horg'), r.num('horb')];
    } else if (id instanceof Camera) assign(id, CAMERA, getProps([r], rnaPlaces('Camera')));
    else if (id instanceof Light) {
      assign(id, LIGHT, getProps([r], rnaPlaces('Light')));
      for (const [part, table] of LIGHT_PARTS) assign<Light>(id, table, getProps([r], rnaPlaces(part)));
      id.color = [r.num('r'), r.num('g'), r.num('b')];
    } else if (id instanceof Image) {
      if (!readPicture(r, id)) left.add(`the picture of the image ${id.name}`);
    } else if (id instanceof Texture) {
      const props = getProps([r], rnaPlaces('Voronoi'));
      assign(id, TEXTURE, new Map([...props, ...getProps([r], rnaPlaces('Clouds'))]));
      id.weights = [r.num('vn_w1'), r.num('vn_w2'), r.num('vn_w3'), r.num('vn_w4')];
    } else if (id instanceof NodeGroup) readGroup(r, id);
    else if (id instanceof Action) readAction(r, id);
    else if (id instanceof Armature) readArmature(r, id);
    else if (id instanceof Collection) readCollection(r, id, idOf);
  }
  for (const s of b.scenes) {
    const r = of.get(s);
    if (r) readScene(r, s, idOf, objectOf);
  }
  const nodes = records.ids.flatMap((r) => (r.has('modifiers') ? r.list('modifiers') : [])).find((m) => m.has('node_group') && readSmooth(m) !== undefined);
  if (nodes) known.ids.set(smooth, nodes.pointer('node_group'));
  const main = records.ids.find((r) => records.codeOf(r) === 'GLOB');
  const current = idOf(main?.id('curscene'));
  b.scene = current instanceof Scene ? current : (b.scenes[0] ?? b.newScene('Scene'));
  readView(of.get(b.scene), b, idOf, objectOf);
  const font = records.ids.find((r) => records.codeOf(r) === 'VF');
  return { blend: b, known: { ...known, ...(font && { font: font.home }) }, left: [...left] };
}

function readCollection(r: Rec, c: Collection, idOf: (r: Rec | undefined) => ID | null): void {
  c.objects = r.list('gobject').flatMap((x) => {
    const o = idOf(x.id('ob'));
    return o instanceof Obj ? [o] : [];
  });
  c.children = r.list('children').flatMap((x) => {
    const child = idOf(x.id('collection'));
    return child instanceof Collection ? [child] : [];
  });
  const props = getProps([r], rnaPlaces('Collection'));
  c.hideViewport = props.get('hide_viewport') === true;
  c.hideRender = props.get('hide_render') === true;
}
function readScene(r: Rec, s: Scene, idOf: (r: Rec | undefined) => ID | null, objectOf: (r: Rec | undefined) => Obj | null): void {
  const master = r.to('master_collection');
  if (master) readCollection(master, s.collection, idOf);
  s.camera = objectOf(r.id('camera'));
  const world = idOf(r.id('world'));
  s.world = world instanceof World ? world : null;
  for (const [type, table] of SCENE) assign(s, table, getProps([r], rnaPlaces(type)));
  s.unitSystem = UNIT_SYSTEMS[r.inner('unit').num('system')] ?? 'METRIC';
  const render = r.inner('r');
  s.frameCurrent = render.num('cfra');
  s.subframe = render.num('subframe');
  s.engine = render.text('engine');
}
/** What is selected, active and hidden in the scene's first view layer */
function readView(r: Rec | undefined, b: Blend, idOf: (r: Rec | undefined) => ID | null, objectOf: (r: Rec | undefined) => Obj | null): void {
  const layer = r?.list('view_layers')[0];
  const modes = r?.to('toolsettings')?.num('selectmode') ?? 0;
  if (modes) b.selectMode = SELECT_MODES.filter((_, i) => modes & (1 << i));
  b.activeCollection = b.scene.collection;
  if (!r || !layer) return;
  b.viewLayer.name = layer.text('name');
  for (const base of layer.list('object_bases')) {
    const o = objectOf(base.id('object'));
    if (!o) continue;
    if (base.num('flag') & BASE.selected) b.viewLayer.selected.add(o);
    o.hidden = (base.num('flag') & BASE.hidden & ~BASE.shown) !== 0;
  }
  b.viewLayer.active = objectOf(layer.to('basact')?.id('object'));
  const active = idOf(layer.to('active_collection')?.id('collection'));
  if (active instanceof Collection) b.activeCollection = active;
  const cursor = r.inner('cursor');
  b.cursor = f32v([cursor.num('location'), cursor.num('location', 1), cursor.num('location', 2)]);
}
