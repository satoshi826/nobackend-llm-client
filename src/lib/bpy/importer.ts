// import_scene.gltf: a glTF's nodes become objects in the active collection, as Blender's importer makes them
// (its rotations as quaternions)
import { boneLength, type Bone } from './bones';
import { arr, isJson, numOr, obj, type GltfFile, type Json } from './gltfread';
import { areaGain, DEFAULT_EXPORT, lightUnit, type LightingMode } from './gltf';
import { nodeMatrix } from './gltf-node';
import { TO_BLENDER, TO_GLTF } from './gltf-skin';
import { Materials } from './import-material';
import { importMesh, type MeshOptions } from './import-mesh';
import { importAnimations, type Placing } from './import-animation';
import { Skeletons, type Rig } from './import-skin';
import { f32, f32v, mul, quatToMat, translation, type Mat4 } from './math';
import { newModifier } from './modifiers';
import { BpyError, Camera, Light, LIGHT_SHAPES, type Blend, type Collection, type Mesh, type Obj, type ObjectData } from './scene';

const SQ = Math.SQRT1_2;
/** The exporter's camera and light correction, undone */
export const UNCORRECT: Mat4 = quatToMat([SQ, SQ, 0, 0]);


export interface ImportOptions extends MeshOptions {
  lighting: LightingMode;
  /** Whether materials no mesh has are taken too */
  unusedMaterials: boolean;
  /** Whether what the file says beside its scene becomes the scene's custom properties */
  sceneExtras: boolean;
  /** Whether the new objects are the selected ones, and one of them the active */
  select: boolean;
  /** Only these nodes and what is under them, into the active collection */
  nodes?: number[];
}
export const WHOLE: ImportOptions = { lighting: DEFAULT_EXPORT.lighting, shading: 'NORMALS', unusedMaterials: true, mergeSlots: true, sceneExtras: false, select: true };

/** Imports a glTF into the blend: the objects it made, roots first, and what it left out, as a warning if any */
export function importGltf(blend: Blend, file: GltfFile, opt: ImportOptions = WHOLE, left = new Set<string>(), materials = new Materials(blend, file, left)): { made: Obj[]; notes: string[] } {
  const j = file.json;
  const packed = arr(j.extensionsRequired).find((x) => x === 'KHR_draco_mesh_compression' || x === 'EXT_meshopt_compression' || x === 'KHR_meshopt_compression');
  if (packed !== undefined) throw new BpyError('NotImplementedError', `import_scene.gltf does not read ${String(packed)}. Use a copy of the file without compression.`);
  const made: Obj[] = [];
  const skeletons = new Skeletons(blend, file, left);
  const meshes = new Map<string, Mesh>();
  const shown = new Map<number, Mesh>();
  /** Nodes whose weights move, or are their own: their mesh is too */
  const weighted = new Set(arr(j.animations).flatMap((a) => arr(obj(a).channels).flatMap((c) => (obj(obj(c).target).path === 'weights' ? [obj(obj(c).target).node] : []))));
  const lights = arr(obj(obj(j.extensions).KHR_lights_punctual).lights);
  const nodes = arr(j.nodes).map(obj);
  const objects = new Map<number, Obj>();
  /** What an object hangs on: another, or a bone of an armature */
  interface Place {
    parent: Obj | null;
    bone?: Bone;
    collection: Collection;
  }
  const placed = new Map<number, Placing>();
  /** Makes an object there, m beside what it hangs on in glTF's axes */
  const make = (name: string, data: ObjectData, m: Mat4, { parent, bone, collection }: Place, node?: number): Obj => {
    const o = blend.newObject(name, data);
    blend.link(collection, o);
    o.rotationMode = 'QUATERNION';
    o.parent = parent;
    if (bone) Object.assign(o, { parentType: 'BONE', parentBone: bone.name });
    // A bone's children are told from its end
    const before = bone ? translation([0, -boneLength(bone), 0]) : TO_BLENDER;
    const after = data instanceof Camera || data instanceof Light ? mul(TO_GLTF, UNCORRECT) : TO_GLTF;
    o.matrixBasis = mul(mul(before, m), after);
    made.push(o);
    if (node !== undefined) placed.set(node, { o, before, after });
    return o;
  };
  const rigOf = (n: Json): Rig | undefined => (typeof n.skin === 'number' && typeof n.mesh === 'number' ? skeletons.rigOf(n.skin) : undefined);
  const meshOf = (index: number): Mesh => {
    const n = nodes[index] ?? {};
    const rig = rigOf(n);
    const key = `${numOr(n.mesh, 0)} ${rig ? numOr(n.skin, 0) : ''} ${weighted.has(index) || n.weights ? index : ''}`;
    const me = meshes.get(key) ?? importMesh(blend, file, numOr(n.mesh, 0), arr(n.weights), materials, opt, left, rig && skeletons.binding(numOr(n.skin, 0), rig));
    meshes.set(key, me);
    shown.set(index, me);
    return me;
  };
  /** What a node shows */
  const dataOf = (index: number): Mesh | Camera | Light | null => {
    const n = nodes[index] ?? {};
    if (typeof n.mesh === 'number') return meshOf(index);
    if (typeof n.camera === 'number') return importCamera(blend, obj(arr(j.cameras)[n.camera]));
    const li = obj(obj(n.extensions).KHR_lights_punctual).light;
    return typeof li === 'number' ? importLight(blend, obj(lights[li]), opt.lighting) : null;
  };
  /** What bones move waits for its armature */
  const skinned: { o: Obj; by: Rig }[] = [];
  /** Makes a node and what is under it; one that is made already is linked to the collection too */
  const visit = (index: number, place: Place) => {
    const { collection } = place;
    const n = nodes[index] ?? {};
    const under = (parent: Obj | null, bone?: Bone) => {
      for (const c of arr(n.children)) if (typeof c === 'number') visit(c, { parent, ...(bone && { bone }), collection });
    };
    const have = objects.get(index);
    if (have) {
      blend.link(collection, have);
      under(have);
      return;
    }
    const m = nodeMatrix(n);
    const still = nodeMatrix({});
    const data = dataOf(index);
    const by = rigOf(n);
    const beside = (at: Omit<Place, 'collection'>) => {
      if (!data) return;
      const o = make(data.name, data, still, { ...at, collection });
      if (by) skinned.push({ o, by });
    };
    const rig = skeletons.boneOf(index);
    if (rig) {
      const parent = rig.object ?? null;
      const bone = rig.bones.get(index);
      beside({ parent, ...(bone && { bone }) });
      under(parent, bone);
      return;
    }
    const itself = skeletons.at(index);
    // An armature stands by itself, and so does what a mesh moved by bones has under it
    const alone = itself !== undefined || (by !== undefined && arr(n.children).length > 0);
    const o = make(typeof n.name === 'string' ? n.name : (data?.name ?? `Node_${index}`), itself ? skeletons.armature(itself) : alone ? null : data, m, place, by && !alone ? undefined : index);
    objects.set(index, o);
    if (itself) skeletons.pose(itself, o);
    if (alone) beside({ parent: itself ? o : null });
    else if (by) skinned.push({ o, by });
    if (isJson(n.extras)) for (const [k, v] of Object.entries(n.extras)) o.props.set(k, v);
    under(o);
  };
  const under = blend.activeCollection;
  // Bones under no node are of an armature that everything else hangs on, as in Blender
  const loose = skeletons.at(undefined);
  const roots = (scene: unknown, collection: Collection) => {
    const all = arr(obj(scene).nodes).filter((r) => typeof r === 'number');
    if (loose && !loose.object && all.length) skeletons.pose(loose, make('Armature', skeletons.armature(loose), nodeMatrix({}), { parent: null, collection }));
    for (const r of all) visit(r, { parent: loose?.object ?? null, collection });
  };
  const inside = (name: string): Collection => {
    const c = blend.newCollection(name);
    under.children.push(c);
    return c;
  };
  const scenes = arr(j.scenes);
  const scene = obj(scenes[numOr(j.scene, 0)]);
  let first: Collection | undefined;
  if (opt.nodes) roots(opt, under);
  else {
    // Several scenes are a collection each, and what is in none has one of its own
    const into = scenes.map(obj).map(({ name }, i) => (scenes.length > 1 ? inside(typeof name === 'string' ? name : `Scene ${i}`) : under));
    scenes.forEach((x, i) => roots(x, into[i] ?? under));
    const children = new Set(nodes.flatMap((n) => arr(n.children)));
    const orphans = nodes.flatMap((_, i) => (objects.has(i) || skeletons.boneOf(i)?.object || children.has(i) ? [] : [i]));
    if (orphans.length) roots({ nodes: orphans }, inside('Orphan Nodes'));
    if (typeof j.scene === 'number') first = into[j.scene];
  }
  objects.forEach((o, i) => {
    const { focusOn } = obj(obj(arr(j.cameras)[numOr(nodes[i]?.camera, -1)]).extras);
    if (o.data instanceof Camera && typeof focusOn === 'number') o.data.focusObject = objects.get(focusOn) ?? null;
  });
  for (const { o, by } of skinned) {
    if (!by.object) {
      left.add('skins');
      continue;
    }
    // Only the bones place it
    Object.assign(o, { parent: by.object, parentType: 'OBJECT', parentBone: '' });
    o.matrixBasis = nodeMatrix({});
    newModifier(o, 'Armature', 'ARMATURE').settings.set('object', by.object);
  }
  if (opt.unusedMaterials) materials.rest();
  if (opt.sceneExtras) for (const [k, v] of Object.entries(obj(scene.extras))) blend.scene.props.set(k, v);
  if (opt.select) {
    const chosen = first ? made.filter((o) => first.objects.includes(o)) : made;
    blend.viewLayer.selected.clear();
    for (const o of chosen) blend.viewLayer.selected.add(o);
    blend.viewLayer.active = chosen[0] ?? blend.viewLayer.active;
  }
  const moving = new Map([...placed, ...skeletons.placed()]);
  if (!opt.nodes) importAnimations(blend, file, moving, shown, left);
  else if (arr(j.animations).some((a) => arr(obj(a).channels).some((c) => moving.has(numOr(obj(obj(c).target).node, -1))))) left.add('animations');
  return { made, notes: left.size ? [`Warning: the glTF file was imported without its ${[...left].join(', ')}.`] : [] };
}

export function importCamera(blend: Blend, c: Json): Camera {
  const cam = blend.newCamera(typeof c.name === 'string' ? c.name : 'Camera');
  takeFocus(cam, obj(c.extras));
  if (c.type === 'orthographic') {
    const o = obj(c.orthographic);
    cam.type = 'ORTHO';
    cam.orthoScale = f32(2 * Math.max(numOr(o.xmag, 1), numOr(o.ymag, 1)));
    cam.clipStart = f32(numOr(o.znear, 0.1));
    cam.clipEnd = f32(numOr(o.zfar, 100));
    return cam;
  }
  const p = obj(c.perspective);
  cam.sensorFit = 'VERTICAL';
  cam.lens = f32(cam.sensorHeight / (2 * Math.tan(numOr(p.yfov, 0.8) / 2)));
  cam.clipStart = f32(numOr(p.znear, 0.1));
  cam.clipEnd = f32(numOr(p.zfar, 1e12));
  return cam;
}

/** What the app's own glTF says in a camera's extras of what it keeps sharp; 0: all of it */
export function takeFocus(cam: Camera, { fStop, focusDistance }: Json): void {
  if (typeof fStop === 'number') {
    cam.useDof = fStop > 0;
    if (fStop > 0) cam.fStop = f32(fStop);
  }
  if (typeof focusDistance === 'number') cam.focusDistance = f32(focusDistance);
}

export function importLight(blend: Blend, l: Json, lighting: LightingMode): Light {
  const { angularDiameter, area } = obj(l.extras);
  const type = l.type === 'directional' ? 'SUN' : l.type === 'spot' ? (isJson(area) ? 'AREA' : 'SPOT') : 'POINT';
  const light = blend.newLight(typeof l.name === 'string' ? l.name : type === 'SUN' ? 'Sun' : type === 'SPOT' ? 'Spot' : 'Point', type);
  const c = arr(l.color).map((x) => numOr(x, 1));
  if (c.length === 3) light.color = f32v([c[0] ?? 1, c[1] ?? 1, c[2] ?? 1]);
  if (type === 'AREA') {
    const { shape, size, sizeY, normalize } = obj(area);
    const spread = f32(2 * numOr(obj(l.spot).outerConeAngle, Math.PI / 2));
    Object.assign(light, { shape: LIGHT_SHAPES.find((x) => x === shape) ?? light.shape, size: f32(numOr(size, light.size)), sizeY: f32(numOr(sizeY, light.sizeY)), normalize: normalize !== false, spread });
  }
  light.energy = f32(numOr(l.intensity, 1) / lightUnit(type, lighting) / ((type === 'AREA' && areaGain(light)) || 1));
  if (type === 'SUN' && typeof angularDiameter === 'number') light.angle = f32((angularDiameter * Math.PI) / 180);
  if (type === 'SPOT') {
    const s = obj(l.spot);
    const outer = numOr(s.outerConeAngle, Math.PI / 4);
    const inner = numOr(s.innerConeAngle, 0);
    light.spotSize = f32(outer * 2);
    light.spotBlend = f32(outer > 0 ? (outer - inner) / outer : 0);
  }
  if (typeof l.range === 'number') {
    light.useCustomDistance = true;
    light.cutoffDistance = f32(l.range);
  }
  return light;
}

