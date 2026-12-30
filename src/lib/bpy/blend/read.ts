// A .blend file as bpy.data: the IDs bpy has kinds for, in the order of their names
import { Action, Armature, Blend, Camera, Collection, Curve, f32v, Image, isWorkedOut, Lattice, Light, Material, Mesh, MetaBall, Movable, NodeGroup, nodesOf, Obj, retype, Scene, SELECT_MODES, TextCurve, Texture, VectorFont, World, type ID } from './core';
import { readAction, readAnimation } from './action';
import { readArmature } from './armature';
import { beyond, beyondMoves } from './beyond';
import { BrokenFile, OldFile } from './bytes';
import { isSurface, isText, readCurve, readFace } from './curve';
import { readBlend } from './file';
import { readPicture } from './image';
import { readKeys, readMesh } from './mesh';
import { readLattice } from './lattice';
import { readMetaBall } from './metaball';
import { readGroup, readRamp, readTree, type Reading } from './nodes';
import { materialOf, readObject } from './object';
import { readProps } from './props';
import { Records, type Rec } from './rec';
import { readRender } from './render';
import { isSmoothGroup, nameOf, readSmooth } from './smooth';
import { freshOne, getProps, rnaPlaces, smooth, texturePlaces } from './tables';
import type { Known } from './writer';
import { BASE, CAMERA, LIGHT, LIGHT_PARTS, MATERIAL, SCENE, UNIT_SYSTEMS } from './write';

/** Meshes are attributes by name since then; Blender itself brings older files up to it */
const OLDEST = 500;
const FAKE_USER = 512;
/** The source of the images Blender renders to, which every session has */
const RENDERED = 5;

/** What bpy has no kind for and a person made: the rest of a file is Blender's window, its brushes and the like */
const UNKNOWN: Record<string, string | undefined> = { NT: 'the group of nodes', ID: 'from another file,', GD: 'the drawing', CU: 'the surface', GP: 'the drawing', CV: 'the hair', PT: 'the point cloud', VO: 'the volume', PA: 'the particles', SK: 'the speaker', LP: 'the light probe', TX: 'the text', SO: 'the sound', MC: 'the movie clip', MS: 'the mask' };
const newOf = (code: string, r: Rec): ID | undefined => {
  switch (code) {
    case 'OB': return new Obj(null);
    case 'AC': return new Action();
    case 'IM': return r.num('source') === RENDERED ? undefined : new Image();
    case 'ME': return new Mesh();
    case 'MB': return new MetaBall();
    case 'LT': return new Lattice();
    case 'CU': return isSurface(r) ? undefined : isText(r) ? new TextCurve() : new Curve();
    case 'AR': return new Armature();
    case 'VF': return new VectorFont();
    case 'MA': return new Material();
    case 'CA': return new Camera();
    case 'LA': return new Light('POINT');
    case 'WO': return new World();
    case 'TE': return new Texture();
    case 'NT': return ['ShaderNodeTree', 'GeometryNodeTree'].includes(r.text('idname')) && !isSmoothGroup(r) ? new NodeGroup() : undefined;
    case 'GR': return new Collection();
    case 'SC': return new Scene();
    default: return undefined;
  }
};
const assign = <T extends object>(o: T, table: readonly (readonly [keyof T, string])[], props: Map<string, unknown>) => {
  for (const [k, name] of table) if (props.get(name) !== undefined) Reflect.set(o, k, props.get(name));
};

/** known: where each ID is in the file. left: what of the file bpy does not have. files: the images and fonts that hold none */
export function readBlendFile(bytes: Uint8Array): { blend: Blend; known: Known; left: string[]; files: (Image | VectorFont)[] } {
  const file = readBlend(bytes);
  const version = `${Math.floor(file.version / 100)}.${file.version % 100}`;
  if (file.version < OLDEST) throw new OldFile(version, `Blender ${version} saved it, and only files of Blender 5.0 and later can be opened here; saved again in Blender 5, it opens`);
  const records = new Records(file, freshOne);
  const b = new Blend();
  b.scenes.length = 0;
  const left = new Set<string>();
  const files: (Image | VectorFont)[] = [];
  const ids = new Map<bigint, ID>();
  const of = new Map<ID, Rec>();
  const known: Known = { ids: new Map(), keys: new Map(), taken: new Set(file.blocks.map((r) => r.address)) };
  for (const r of records.ids) {
    const id = newOf(records.codeOf(r), r);
    if (!id) {
      // The keys of a mesh are its own here
      if (records.codeOf(r) === 'KE') for (const what of beyondMoves(r, 'KE')) left.add(what);
      const what = UNKNOWN[records.codeOf(r)];
      if (what && !isSmoothGroup(r)) left.add(`${what} ${nameOf(r)}`);
      continue;
    }
    const head = r.inner('id');
    id.name = head.text('name').slice(2);
    id.useFakeUser = (head.num('flag') & FAKE_USER) !== 0;
    id.props = readProps(head.to('properties'));
    ids.set(r.home, id);
    known.ids.set(id, r.home);
    for (const what of [...beyond(r, records.codeOf(r)), ...beyondMoves(r, records.codeOf(r))]) left.add(what);
    of.set(id, r);
  }
  const idOf = (r: Rec | undefined): ID | null => (r && ids.get(r.home)) ?? null;
  const objectOf = (r: Rec | undefined) => {
    const o = idOf(r);
    return o instanceof Obj ? o : null;
  };
  const reading: Reading = { idOf, left, unknown: new Set() };
  known.unknown = reading.unknown;
  // What others are told by comes before them: an object's kind is that of its data, a node's inputs those of its group
  const order = (id: ID) => (id instanceof NodeGroup || id instanceof Armature ? 0 : id instanceof Obj ? 2 : 1);
  for (const [id, r] of [...of].sort(([a], [c]) => order(a) - order(c))) {
    if (id instanceof Scene) b.scenes.push(id);
    else b.place(id);
    if (id instanceof Movable) id.animation = readAnimation(r.to('adt'), idOf);
    if (id instanceof Mesh) {
      for (const name of readMesh(r, id)) left.add(`${name} of the mesh ${id.name}`);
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
    } else if (id instanceof Lattice) {
      for (const what of readLattice(r, id)) left.add(`${what} of the lattice ${id.name}`);
    } else if (id instanceof MetaBall) {
      readMetaBall(r, id);
      id.materials = r.ids('mat').map((m) => materialOf(idOf(m)));
    } else if (id instanceof Obj) readObject(r, id, idOf, left);
    else if (id instanceof Material || id instanceof World) {
      const tree = r.to('nodetree');
      if (tree) {
        known.ids.set(nodesOf(id), tree.home);
        Object.assign(id, readTree(tree, reading), { nodesName: nameOf(tree), nodeAnimation: readAnimation(tree.to('adt'), idOf) });
      }
      if (id instanceof Material) {
        assign(id, MATERIAL, getProps([r], rnaPlaces('Material')));
        id.diffuseColor = ['r', 'g', 'b', 'a'].map((c) => r.num(c));
      } else id.color = [r.num('horr'), r.num('horg'), r.num('horb')];
    } else if (id instanceof Camera) {
      assign(id, CAMERA, getProps([r], rnaPlaces('Camera')));
      const dof = r.inner('dof');
      Object.assign(id, { useDof: (dof.num('flag') & 1) !== 0, focusObject: objectOf(dof.id('focus_object')), focusDistance: dof.num('focus_distance'), fStop: dof.num('aperture_fstop') });
    }
    else if (id instanceof Light) {
      assign(id, LIGHT, getProps([r], rnaPlaces('Light')));
      for (const [part, table] of LIGHT_PARTS) assign<Light>(id, table, getProps([r], rnaPlaces(part)));
      id.color = [r.num('r'), r.num('g'), r.num('b')];
    } else if (id instanceof Image) {
      if (!readPicture(r, id)) files.push(id);
    } else if (id instanceof VectorFont) {
      if (!readFace(r, id)) files.push(id);
    } else if (id instanceof Texture) {
      retype(id, String(getProps([r], rnaPlaces('Texture')).get('type')));
      for (const places of texturePlaces(id.type)) for (const [k, v] of getProps([r], places, (x, f) => idOf(x.id(f)))) if (k !== 'type') id.settings.set(k, v);
      const ramp = r.to('coba');
      if (ramp) id.ramp = readRamp(ramp);
    } else if (id instanceof NodeGroup) readGroup(r, id, idOf);
    else if (id instanceof Action) readAction(r, id);
    else if (id instanceof Armature) readArmature(r, id);
    else if (id instanceof Collection) readCollection(r, id, idOf);
  }
  // When all have their sockets, which nodes in them show
  for (const g of b.node_groups) {
    const r = of.get(g);
    if (r) Object.assign(g, readTree(r, reading, g));
  }
  for (const g of b.node_groups) {
    const beyond = new Set(g.idname === 'GeometryNodeTree' ? g.nodes.map((n) => n.idname).filter((t) => !isWorkedOut(t)) : []);
    if (beyond.size) left.add(`the geometry node${beyond.size > 1 ? 's' : ''} ${[...beyond].join(', ')} of ${g.name}`);
  }
  if (round(b.node_groups, (g) => g.nodes.flatMap((n) => { const shown = n.props.get('node_tree'); return shown instanceof NodeGroup ? [shown] : []; }))) throw new BrokenFile('its groups of nodes hang on one another in a circle');
  if (round(b.objects, (o) => (o.parent ? [o.parent] : [])) || round<Collection | Obj>(b.collections, (x) => (x instanceof Collection ? [...x.children, ...x.objects] : x.instanceCollection ? [x.instanceCollection] : []))) throw new BrokenFile('its objects or collections hang on one another in a circle');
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
  return { blend: b, known, left: [...left], files };
}

/** Whether one of them leads back to itself */
function round<T>(all: T[], next: (x: T) => T[]): boolean {
  const done = new Set<T>();
  const within = new Set<T>();
  const go = (x: T): boolean => {
    if (within.has(x)) return true;
    if (done.has(x)) return false;
    within.add(x);
    const found = next(x).some(go);
    within.delete(x);
    done.add(x);
    return found;
  };
  return all.some(go);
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
  c.instanceOffset = [r.num('dupli_ofs'), r.num('dupli_ofs', 1), r.num('dupli_ofs', 2)];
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
  const view = r.inner('view_settings');
  s.viewTransform = view.text('view_transform');
  s.viewExposure = view.num('exposure');
  s.vertexGroupWeight = r.to('toolsettings')?.num('vgroup_weight') ?? 1;
  readRender(r, s, objectOf);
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
  const layers = (list: Rec[]): void => {
    for (const l of list) {
      const c = idOf(l.id('collection'));
      const props = getProps([l], rnaPlaces('LayerCollection'));
      if (c instanceof Collection && props.get('exclude') === true) b.viewLayer.excluded.add(c);
      if (c instanceof Collection && props.get('hide_viewport') === true) b.viewLayer.hidden.add(c);
      layers(l.list('layer_collections'));
    }
  };
  layers(layer.list('layer_collections'));
  b.viewLayer.active = objectOf(layer.to('basact')?.id('object'));
  const active = idOf(layer.to('active_collection')?.id('collection'));
  if (active instanceof Collection) b.activeCollection = active;
  const cursor = r.inner('cursor');
  b.cursor = f32v([cursor.num('location'), cursor.num('location', 1), cursor.num('location', 2)]);
}
