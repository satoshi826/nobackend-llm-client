// import_scene.gltf: a glTF's nodes become objects in the active collection, as Blender's importer makes them
// (one vertex per glTF vertex, triangles, the file's normals as custom normals, rotations as quaternions)
import { UvLayer } from './columns';
import { arr, isJson, numOr, obj, type GltfFile, type Json } from './gltfread';
import { DEFAULT_EXPORT, lightUnit, type LightingMode } from './gltf';
import { TO_GLTF } from './gltf-skin';
import { cross, f32, f32v, length, mul, normalize, quatToMat, scaling, sub, translation, UP, type Mat4, type Quat, type Vec3 } from './math';
import { MeshData } from './mesh';
import { BpyError, Camera, Light, Material, Mesh, Obj, type Blend } from './scene';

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

/** What a glTF has that importGltf leaves out, as a warning, or nothing. A compressed file, which it cannot read, fails */
export function leftOut({ json }: GltfFile): string[] {
  const packed = arr(json.extensionsRequired).find((x) => x === 'KHR_draco_mesh_compression' || x === 'EXT_meshopt_compression' || x === 'KHR_meshopt_compression');
  if (packed !== undefined) throw new BpyError('NotImplementedError', `import_scene.gltf does not read ${String(packed)}. Use a copy of the file without compression.`);
  const primitives = arr(json.meshes).flatMap((m) => arr(obj(m).primitives)).map(obj);
  const has = (key: string) => primitives.some((p) => obj(p.attributes)[key] !== undefined);
  const out = [
    ...(arr(json.textures).length ? ['textures'] : []),
    ...(has('COLOR_0') ? ['vertex colors'] : []),
    ...(has('TEXCOORD_1') ? ['UV maps after the first'] : []),
    ...(primitives.some((p) => arr(p.targets).length) ? ['shape keys'] : []),
    ...(primitives.some((p) => numOr(p.mode, 4) !== 4) ? ['points, lines, triangle strips and fans'] : []),
    ...(arr(json.skins).length ? ['skins'] : []),
    ...(arr(json.animations).length ? ['animations'] : [])
  ];
  return out.length ? [`Warning: the glTF file was imported without its ${out.join(', ')}; this bpy does not import them yet.`] : [];
}

export const SHADINGS = ['NORMALS', 'FLAT', 'SMOOTH'] as const;

export interface ImportOptions {
  lighting: LightingMode;
  /** Faces as the file's normals have them, or all of them flat or smooth without those */
  shading: (typeof SHADINGS)[number];
  /** Whether materials no mesh has are taken too */
  unusedMaterials: boolean;
  /** Whether parts of a mesh with one material share a slot */
  mergeSlots: boolean;
  /** Whether what the file says beside its scene becomes the scene's custom properties */
  sceneExtras: boolean;
  /** Whether the new objects are the selected ones, and one of them the active */
  select: boolean;
}
export const WHOLE: ImportOptions = { lighting: DEFAULT_EXPORT.lighting, shading: 'NORMALS', unusedMaterials: true, mergeSlots: true, sceneExtras: false, select: true };

/** Imports a glTF into the blend: the objects it made, roots first */
export function importGltf(blend: Blend, file: GltfFile, opt: ImportOptions = WHOLE): Obj[] {
  const j = file.json;
  const made: Obj[] = [];
  const used = new Set(arr(j.meshes).flatMap((m) => arr(obj(m).primitives)).map((p) => obj(p).material));
  const materials = arr(j.materials).map((m, i) => (opt.unusedMaterials || used.has(i) ? importMaterial(blend, obj(m), i) : undefined));
  const meshCache = new Map<number, Mesh>();
  const lights = arr(obj(obj(j.extensions).KHR_lights_punctual).lights);
  const scene = obj(arr(j.scenes)[numOr(j.scene, 0)]);
  const nodes = arr(j.nodes);
  const visit = (index: number, parent: Obj | null) => {
    const n = obj(nodes[index]);
    let data: Mesh | Camera | Light | null = null;
    let corrected = false;
    if (typeof n.mesh === 'number') {
      let me = meshCache.get(n.mesh);
      if (!me) {
        me = importMesh(blend, file, obj(arr(j.meshes)[n.mesh]), materials, opt);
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
    const o = blend.newObject(typeof n.name === 'string' ? n.name : data ? data.name : 'Empty', data);
    blend.link(blend.activeCollection, o);
    o.rotationMode = 'QUATERNION';
    let local = toBlender(nodeMatrix(n));
    if (corrected) local = mul(local, UNCORRECT);
    o.parent = parent;
    o.matrixBasis = local;
    if (isJson(n.extras)) for (const [k, v] of Object.entries(n.extras)) o.props.set(k, v);
    made.push(o);
    for (const c of arr(n.children)) if (typeof c === 'number') visit(c, o);
  };
  for (const r of arr(scene.nodes)) if (typeof r === 'number') visit(r, null);
  if (opt.sceneExtras) for (const [k, v] of Object.entries(obj(scene.extras))) blend.scene.props.set(k, v);
  if (opt.select) {
    blend.viewLayer.selected.clear();
    for (const o of made) blend.viewLayer.selected.add(o);
    blend.viewLayer.active = made[0] ?? blend.viewLayer.active;
  }
  return made;
}

function importMesh(blend: Blend, file: GltfFile, m: Json, materials: (Material | undefined)[], opt: ImportOptions): Mesh {
  const me = blend.newMesh(typeof m.name === 'string' ? m.name : 'Mesh');
  const d = new MeshData();
  const uv: number[] = [];
  const normals: Vec3[] = [];
  let hasUv = false;
  for (const p of arr(m.primitives)) {
    const prim = obj(p);
    if (numOr(prim.mode, 4) !== 4) continue;
    const at = obj(prim.attributes);
    const pos = file.accessor(at.POSITION);
    const nrm = at.NORMAL === undefined ? [] : file.accessor(at.NORMAL);
    const tex = at.TEXCOORD_0 === undefined ? [] : file.accessor(at.TEXCOORD_0);
    if (tex.length) hasUv = true;
    const idx = prim.indices === undefined ? pos.map((_, i) => i) : file.accessor(prim.indices).map((x) => x[0] ?? 0);
    const base = d.vertCount;
    for (const v of pos) d.addVert(v[0] ?? 0, -(v[2] ?? 0), v[1] ?? 0);
    let slot = -1;
    if (typeof prim.material === 'number') {
      const mat = materials[prim.material];
      if (mat) {
        slot = opt.mergeSlots ? me.materials.indexOf(mat) : -1;
        if (slot < 0) {
          me.materials.push(mat);
          slot = me.materials.length - 1;
        }
      }
    }
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const tri = [idx[t] ?? 0, idx[t + 1] ?? 0, idx[t + 2] ?? 0];
      d.addFaces([tri.map((i) => i + base)]);
      d.materialIndex[d.faceCount - 1] = Math.max(0, slot);
      const own: Vec3[] = [];
      for (const i of tri) {
        const n = nrm[i];
        own.push(n ? [f32(n[0] ?? 0), f32(-(n[2] ?? 0)), f32(n[1] ?? 0)] : [0, 0, 0]);
        const u = tex[i];
        uv.push(f32(u?.[0] ?? 0), f32(1 - (u?.[1] ?? 0)));
      }
      const [p, q, r] = tri.map((i) => d.vert(i + base));
      const face = p && q && r ? normalize(cross(sub(q, p), sub(r, p))) : UP;
      // A face whose corners look its own way is a flat one
      d.sharpFace[d.faceCount - 1] = Number(opt.shading === 'FLAT' || (opt.shading === 'NORMALS' && own.every((n) => !length(n) || length(sub(normalize(n), face)) < 3e-4)));
      normals.push(...own);
    }
  }
  if (opt.shading === 'NORMALS' && normals.some((n) => n.some(Boolean))) d.setNormals(normals);
  if (hasUv) d.uvLayers = [new UvLayer('UVMap', uv)];
  d.calcEdges();
  me.data = d;
  return me;
}

function importMaterial(blend: Blend, m: Json, i: number): Material {
  const mat = blend.newMaterial(typeof m.name === 'string' ? m.name : `Material_${i}`);
  const bsdf = mat.surfaceBsdf();
  const pbr = obj(m.pbrMetallicRoughness);
  const ext = obj(m.extensions);
  const set = (k: string, v: number | number[]) => bsdf?.inputs.set(k, typeof v === 'number' ? f32(v) : f32v(v));
  const bc = arr(pbr.baseColorFactor).map((x) => numOr(x, 1));
  if (bc.length === 4) {
    set('Base Color', [bc[0] ?? 1, bc[1] ?? 1, bc[2] ?? 1, 1]);
    set('Alpha', bc[3] ?? 1);
  } else set('Base Color', [1, 1, 1, 1]);
  set('Metallic', numOr(pbr.metallicFactor, 1));
  set('Roughness', numOr(pbr.roughnessFactor, 1));
  const em = arr(m.emissiveFactor).map((x) => numOr(x, 0));
  if (em.some((x) => x > 0)) {
    set('Emission Color', [em[0] ?? 0, em[1] ?? 0, em[2] ?? 0, 1]);
    set('Emission Strength', numOr(obj(ext.KHR_materials_emissive_strength).emissiveStrength, 1));
  }
  const tr = obj(ext.KHR_materials_transmission);
  if (tr.transmissionFactor !== undefined) set('Transmission Weight', numOr(tr.transmissionFactor, 0));
  const ior = obj(ext.KHR_materials_ior);
  if (ior.ior !== undefined) set('IOR', numOr(ior.ior, 1.5));
  const cc = obj(ext.KHR_materials_clearcoat);
  if (cc.clearcoatFactor !== undefined) {
    set('Coat Weight', numOr(cc.clearcoatFactor, 0));
    set('Coat Roughness', numOr(cc.clearcoatRoughnessFactor, 0));
  }
  const sh = obj(ext.KHR_materials_sheen);
  const sc = arr(sh.sheenColorFactor).map((x) => numOr(x, 0));
  if (sc.length === 3) {
    set('Sheen Weight', 1);
    set('Sheen Tint', [sc[0] ?? 0, sc[1] ?? 0, sc[2] ?? 0, 1]);
    set('Sheen Roughness', numOr(sh.sheenRoughnessFactor, 0));
  }
  const sp = obj(ext.KHR_materials_specular);
  const spc = arr(sp.specularColorFactor).map((x) => numOr(x, 1));
  if (spc.length === 3) {
    const level = Math.max(...spc) / 2;
    set('Specular IOR Level', level);
    if (level > 0) set('Specular Tint', [(spc[0] ?? 0) / (2 * level), (spc[1] ?? 0) / (2 * level), (spc[2] ?? 0) / (2 * level), 1]);
  }
  mat.useBackfaceCulling = m.doubleSided !== true;
  if (m.alphaMode === 'BLEND') {
    mat.surfaceRenderMethod = 'BLENDED';
  }
  return mat;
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

