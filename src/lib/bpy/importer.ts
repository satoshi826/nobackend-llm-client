// import_scene.gltf: a glTF's nodes become objects in the active collection, as Blender's importer makes them
// (its rotations as quaternions)
import { arr, isJson, numOr, obj, type GltfFile, type Json } from './gltfread';
import { DEFAULT_EXPORT, lightUnit, type LightingMode } from './gltf';
import { TO_GLTF } from './gltf-skin';
import { Materials } from './import-material';
import { importMesh, type MeshOptions } from './import-mesh';
import { f32, f32v, mul, quatToMat, scaling, translation, type Mat4, type Quat } from './math';
import { BpyError, type Blend, type Camera, type Collection, type Light, type Mesh, type Obj } from './scene';

/** Blender's +Z up from glTF's +Y up: (x, y, z) in glTF is (x, -z, y) in Blender */
const TO_BLENDER: Mat4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
const SQ = Math.SQRT1_2;
/** The exporter's camera and light correction, undone */
export const UNCORRECT: Mat4 = quatToMat([SQ, SQ, 0, 0]);

/** A node's local matrix in glTF's axes */
export function nodeMatrix(n: Json): Mat4 {
  const m = n.matrix;
  if (Array.isArray(m) && m.length === 16) return Array.from({ length: 16 }, (_, i) => numOr(m[(i % 4) * 4 + Math.floor(i / 4)], 0));
  const t = arr(n.translation).map((x) => numOr(x, 0));
  const r = arr(n.rotation).map((x) => numOr(x, 0));
  const s = arr(n.scale).map((x) => numOr(x, 1));
  const q: Quat = r.length === 4 ? [r[3] ?? 1, r[0] ?? 0, r[1] ?? 0, r[2] ?? 0] : [1, 0, 0, 0];
  return mul(mul(translation(t.length === 3 ? [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0] : [0, 0, 0]), quatToMat(q)), scaling(s.length === 3 ? [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1] : [1, 1, 1]));
}

/** A glTF matrix in Blender's axes */
export const toBlender = (m: Mat4): Mat4 => mul(mul(TO_BLENDER, m), TO_GLTF);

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
  const meshCache = new Map<number, Mesh>();
  const lights = arr(obj(obj(j.extensions).KHR_lights_punctual).lights);
  const nodes = arr(j.nodes);
  const objects = new Map<number, Obj>();
  /** Makes a node and what is under it, in a collection; one that is made already is linked there too */
  const visit = (index: number, parent: Obj | null, collection: Collection) => {
    const have = objects.get(index);
    if (have) {
      blend.link(collection, have);
      for (const c of arr(obj(nodes[index]).children)) if (typeof c === 'number') visit(c, have, collection);
      return;
    }
    const n = obj(nodes[index]);
    let data: Mesh | Camera | Light | null = null;
    let corrected = false;
    if (typeof n.mesh === 'number') {
      let me = meshCache.get(n.mesh);
      if (!me) {
        me = importMesh(blend, file, n.mesh, arr(n.weights), materials, opt, left);
        meshCache.set(n.mesh, me);
      }
      data = me;
    } else if (typeof n.camera === 'number') {
      data = importCamera(blend, obj(arr(j.cameras)[n.camera]));
      corrected = true;
    } else {
      const li = obj(obj(n.extensions).KHR_lights_punctual).light;
      if (typeof li === 'number') {
        data = importLight(blend, obj(lights[li]), opt.lighting);
        corrected = true;
      }
    }
    const o = blend.newObject(typeof n.name === 'string' ? n.name : (data?.name ?? `Node_${index}`), data);
    objects.set(index, o);
    blend.link(collection, o);
    o.rotationMode = 'QUATERNION';
    let local = toBlender(nodeMatrix(n));
    if (corrected) local = mul(local, UNCORRECT);
    o.parent = parent;
    o.matrixBasis = local;
    if (isJson(n.extras)) for (const [k, v] of Object.entries(n.extras)) o.props.set(k, v);
    made.push(o);
    for (const c of arr(n.children)) if (typeof c === 'number') visit(c, o, collection);
  };
  const under = blend.activeCollection;
  const roots = (scene: unknown, collection: Collection) => {
    for (const r of arr(obj(scene).nodes)) if (typeof r === 'number') visit(r, null, collection);
  };
  const inside = (name: string): Collection => {
    const c = blend.newCollection(name);
    under.children.push(c);
    return c;
  };
  const scenes = arr(j.scenes);
  const scene = obj(scenes[numOr(j.scene, 0)]);
  let shown = made;
  if (opt.nodes) roots(opt, under);
  else {
    // Several scenes are a collection each, and what is in none has one of its own
    const into = scenes.map(obj).map(({ name }, i) => (scenes.length > 1 ? inside(typeof name === 'string' ? name : `Scene ${i}`) : under));
    const [first] = into;
    scenes.forEach((x, i) => roots(x, into[i] ?? under));
    const children = new Set(nodes.flatMap((n) => arr(obj(n).children)));
    const orphans = nodes.flatMap((_, i) => (objects.has(i) || children.has(i) ? [] : [i]));
    const inScene = made.length;
    if (orphans.length) roots({ nodes: orphans }, inside('Orphan Nodes'));
    if (first && typeof j.scene === 'number') {
      const c = into[j.scene] ?? under;
      shown = scenes.length > 1 ? made.filter((o) => c.objects.includes(o)) : made.slice(0, inScene);
    }
  }
  if (opt.unusedMaterials) materials.rest();
  if (opt.sceneExtras) for (const [k, v] of Object.entries(obj(scene.extras))) blend.scene.props.set(k, v);
  if (opt.select) {
    blend.viewLayer.selected.clear();
    for (const o of shown) blend.viewLayer.selected.add(o);
    blend.viewLayer.active = shown[0] ?? blend.viewLayer.active;
  }
  if (arr(j.skins).length) left.add('skins');
  if (arr(j.animations).length) left.add('animations');
  return { made, notes: left.size ? [`Warning: the glTF file was imported without its ${[...left].join(', ')}.`] : [] };
}

function importCamera(blend: Blend, c: Json): Camera {
  const cam = blend.newCamera(typeof c.name === 'string' ? c.name : 'Camera');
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
  cam.clipEnd = f32(numOr(p.zfar, 1000));
  return cam;
}

function importLight(blend: Blend, l: Json, lighting: LightingMode): Light {
  const type = l.type === 'directional' ? 'SUN' : l.type === 'spot' ? 'SPOT' : 'POINT';
  const light = blend.newLight(typeof l.name === 'string' ? l.name : type === 'SUN' ? 'Sun' : type === 'SPOT' ? 'Spot' : 'Point', type);
  const c = arr(l.color).map((x) => numOr(x, 1));
  if (c.length === 3) light.color = f32v([c[0] ?? 1, c[1] ?? 1, c[2] ?? 1]);
  light.energy = f32(numOr(l.intensity, 1) / lightUnit(type, lighting));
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

