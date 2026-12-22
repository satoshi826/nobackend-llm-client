// glTF export as Blender 5.3's exporter (io_scene_gltf2) writes it with the options the survey's scripts use: the
// same nodes, transforms (+Z up to +Y up), meshes split by material, corner normals, UV maps, materials from the
// Principled BSDF, cameras, KHR_lights_punctual lights and extras from custom properties
import { at, decompose, f32, invert as decomposeInvert, mul, quatToMat, type Mat4, type Quat, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { evaluatedMesh } from './modifiers';
import { triangulate } from './polyfill';
import { curveToMesh } from './curve-mesh';
import { Camera, Curve, Light, linkedInput, Material, Mesh, type Blend, type Obj } from './scene';

export interface ExportOptions {
  format: 'GLB' | 'GLTF_SEPARATE' | 'GLTF_EMBEDDED';
  useSelection: boolean;
  useVisible: boolean;
  applyModifiers: boolean;
  yUp: boolean;
  cameras: boolean;
  lights: boolean;
  extras: boolean;
  materials: 'EXPORT' | 'PLACEHOLDER' | 'NONE';
  normals: boolean;
  texcoords: boolean;
  lighting: LightingMode;
}

/** Blender's export_import_convert_lighting_mode: glTF's lux and candela, the same without 683 lm/W, or Blender's numbers */
export type LightingMode = 'SPEC' | 'COMPAT' | 'RAW';
export const LIGHTING_MODES: LightingMode[] = ['SPEC', 'COMPAT', 'RAW'];

/** A light's glTF intensity per unit of its energy in Blender */
export function lightUnit(type: Light['type'], mode: LightingMode): number {
  return (mode === 'SPEC' ? 683 : 1) / (mode === 'RAW' || type === 'SUN' ? 1 : 4 * Math.PI);
}

export const DEFAULT_EXPORT: ExportOptions = {
  format: 'GLB',
  useSelection: false,
  useVisible: false,
  applyModifiers: false,
  yUp: true,
  cameras: false,
  lights: false,
  extras: false,
  materials: 'EXPORT',
  normals: true,
  texcoords: true,
  // Not Blender's default (SPEC): a sun of 3 would be 2049 lux, which viewers without exposure control show as white
  lighting: 'COMPAT'
};

type Json = Record<string, unknown>;

/** Blender's round_if_near: a value within 1e-6 of the target becomes it */
const near = (v: number, t: number) => (Math.abs(v - t) < 1e-6 ? t : v);
const SQ = Math.SQRT1_2;
/** The rotation the exporter adds to cameras and lights for +Y up: -90° about X */
const CORRECTION: Quat = [SQ, -SQ, 0, 0];

/** Blender's own custom properties keep out of extras; values that are not JSON are left out */
function extrasOf(props: Map<string, unknown>): Json | undefined {
  const out: Json = {};
  for (const [k, v] of props) {
    if (k.startsWith('_') || k === 'cycles') continue;
    out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

class Writer {
  bin: number[] = [];
  chunks: Uint8Array[] = [];
  length = 0;
  accessors: Json[] = [];
  bufferViews: Json[] = [];

  private view(bytes: Uint8Array, target?: number): number {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) {
      this.chunks.push(new Uint8Array(pad));
      this.length += pad;
    }
    const v: Json = { buffer: 0, byteLength: bytes.byteLength, byteOffset: this.length };
    if (target) v.target = target;
    this.chunks.push(bytes);
    this.length += bytes.byteLength;
    this.bufferViews.push(v);
    return this.bufferViews.length - 1;
  }

  floats(data: number[], type: 'VEC2' | 'VEC3', minMax = false): number {
    const n = type === 'VEC2' ? 2 : 3;
    const a = new Float32Array(data);
    const acc: Json = { bufferView: this.view(new Uint8Array(a.buffer), 34962), componentType: 5126, count: data.length / n, type };
    if (minMax) {
      const min = Array.from({ length: n }, () => Infinity);
      const max = Array.from({ length: n }, () => -Infinity);
      for (let i = 0; i < a.length; i++) {
        const k = i % n;
        min[k] = Math.min(at(min, k), at(a, i));
        max[k] = Math.max(at(max, k), at(a, i));
      }
      acc.min = min;
      acc.max = max;
    }
    this.accessors.push(acc);
    return this.accessors.length - 1;
  }

  indices(data: number[], vertCount: number): number {
    const a = vertCount < 65536 ? new Uint16Array(data) : new Uint32Array(data);
    this.accessors.push({ bufferView: this.view(new Uint8Array(a.buffer), 34963), componentType: a instanceof Uint16Array ? 5123 : 5125, count: data.length, type: 'SCALAR' });
    return this.accessors.length - 1;
  }

  buffer(): Uint8Array {
    const out = new Uint8Array(this.length + ((4 - (this.length % 4)) % 4));
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.byteLength;
    }
    return out;
  }
}

const swizzle = (v: Vec3, yUp: boolean): Vec3 => (yUp ? [v[0], v[2], -v[1]] : v);

export interface ExportedFile {
  /** '' for the main file, '.bin' for the separate buffer */
  suffix: '' | '.bin';
  bytes: Uint8Array;
}

/** Exports the scene; the main file's name is given for the separate buffer's URI, and what evaluates an object's modifiers */
export function exportGltf(blend: Blend, opt: ExportOptions, binName: string, evaluate = evaluatedMesh): ExportedFile[] {
  const w = new Writer();
  // A camera or light is left out when cameras or lights are not exported, as Blender's exporter does: its children
  // become roots
  const objects = blend
    .sceneObjects()
    .filter((o) => (!opt.useSelection || blend.viewLayer.selected.has(o)) && (!opt.useVisible || (!o.hidden && !o.hideViewport)))
    .filter((o) => !(o.type === 'CAMERA' && !opt.cameras) && !(o.type === 'LIGHT' && !opt.lights));
  const exported = new Set(objects);
  const nodes: Json[] = [];
  const meshes: Json[] = [];
  const materials: Json[] = [];
  const cameras: Json[] = [];
  const lights: Json[] = [];
  const used = new Set<string>();
  const materialIndex = new Map<Material, number>();
  const meshCache = new Map<string, number>();
  const worldMatrix = (o: Obj): Mat4 => {
    let m = o.matrixWorld;
    if ((o.type === 'CAMERA' && opt.cameras) || (o.type === 'LIGHT' && opt.lights)) m = mul(m, opt.yUp ? quatToMat(CORRECTION) : quatToMat([1, 0, 0, 0]));
    return m;
  };
  /** The nearest exported ancestor: a node's parent in the file */
  const exportedParent = (o: Obj): Obj | null => {
    let p = o.parent;
    while (p && !exported.has(p)) p = p.parent;
    return p;
  };

  const material = (m: Material): number => {
    const have = materialIndex.get(m);
    if (have !== undefined) return have;
    const json = materialJson(m, opt, used);
    materials.push(json);
    materialIndex.set(m, materials.length - 1);
    return materials.length - 1;
  };

  const mesh = (o: Obj, me: Mesh): number | undefined => {
    const slots = Array.from({ length: Math.max(o.slotCount, 0) }, (_, i) => o.slotMaterialAt(i));
    const mods = opt.applyModifiers && o.modifiers.some((m) => m.showViewport);
    const key = `${blend.meshes.indexOf(me)}|${slots.map((s) => (s ? blend.materials.indexOf(s) : -1)).join(',')}|${mods ? blend.objects.indexOf(o) : ''}`;
    const have = meshCache.get(key);
    if (have !== undefined) return have;
    const data = mods ? evaluate(o, me) : me.data;
    const prims = primitives(data, slots, opt, w, material);
    if (!prims.length) return undefined;
    const json: Json = { name: me.name, primitives: prims };
    const ex = opt.extras ? extrasOf(me.props) : undefined;
    if (ex) json.extras = ex;
    meshes.push(json);
    meshCache.set(key, meshes.length - 1);
    return meshes.length - 1;
  };

  const nodeOf = new Map<Obj, number>();
  const makeNode = (o: Obj): number => {
    const node: Json = { name: o.name };
    const parent = exportedParent(o);
    const local = parent ? mul(invertSafe(worldMatrix(parent)), worldMatrix(o)) : worldMatrix(o);
    const { t, r, s } = decompose(local);
    const q = normalizeQ(r);
    const T = swizzle(t, opt.yUp).map((x) => near(x, 0));
    const R = (opt.yUp ? [q[0], q[1], q[3], -q[2]] : q).map((x, i) => near(x, i === 0 ? 1 : 0));
    const S = (opt.yUp ? [s[0], s[2], s[1]] : s).map((x) => near(x, 1));
    if (o.data instanceof Mesh) {
      const mi = mesh(o, o.data);
      if (mi !== undefined) node.mesh = mi;
    }
    // A curve goes out as the mesh it makes, named after the curve, as Blender's exporter does
    if (o.data instanceof Curve) {
      const slots = Array.from({ length: Math.max(o.slotCount, 0) }, (_, i) => o.slotMaterialAt(i));
      const prims = primitives(curveToMesh(o.data), slots, opt, w, material);
      if (prims.length) {
        meshes.push({ name: o.data.name, primitives: prims });
        node.mesh = meshes.length - 1;
      }
    }
    if (o.data instanceof Camera && opt.cameras) {
      cameras.push(cameraJson(o.data, blend, opt));
      node.camera = cameras.length - 1;
    }
    if (o.data instanceof Light && opt.lights) {
      const l = lightJson(o.data, opt.lighting);
      if (l) {
        lights.push(l);
        node.extensions = { KHR_lights_punctual: { light: lights.length - 1 } };
        used.add('KHR_lights_punctual');
      }
    }
    if (R.some((x, i) => x !== (i === 0 ? 1 : 0))) node.rotation = [R[1], R[2], R[3], R[0]];
    if (S.some((x) => x !== 1)) node.scale = S;
    if (T.some((x) => x !== 0)) node.translation = T;
    const ex = opt.extras ? extrasOf(o.props) : undefined;
    if (ex) node.extras = ex;
    nodes.push(node);
    const index = nodes.length - 1;
    nodeOf.set(o, index);
    const kids = objects.filter((c) => exportedParent(c) === o).sort(byName);
    if (kids.length) node.children = kids.map(makeNode);
    return index;
  };
  const roots = objects.filter((o) => !exportedParent(o)).sort(byName).map(makeNode);

  const scene: Json = { name: blend.scene.name, nodes: roots };
  const sx = opt.extras ? extrasOf(blend.scene.props) : undefined;
  if (sx) scene.extras = sx;
  const gltf: Json = { asset: { generator: 'Khronos glTF Blender I/O v5.3.43', version: '2.0' } };
  if (used.size) gltf.extensionsUsed = [...used];
  if (lights.length) gltf.extensions = { KHR_lights_punctual: { lights } };
  gltf.scene = 0;
  gltf.scenes = [scene];
  gltf.nodes = nodes;
  if (cameras.length) gltf.cameras = cameras;
  if (materials.length) gltf.materials = materials;
  if (meshes.length) gltf.meshes = meshes;
  const bin = w.buffer();
  if (w.accessors.length) {
    gltf.accessors = w.accessors;
    gltf.bufferViews = w.bufferViews;
    const uri = opt.format === 'GLTF_EMBEDDED' ? `data:application/octet-stream;base64,${toBase64(bin)}` : binName;
    gltf.buffers = [opt.format === 'GLB' ? { byteLength: bin.byteLength } : { byteLength: bin.byteLength, uri }];
  }
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  if (opt.format === 'GLTF_EMBEDDED') return [{ suffix: '', bytes: json }];
  if (opt.format === 'GLTF_SEPARATE') return w.accessors.length ? [{ suffix: '', bytes: json }, { suffix: '.bin', bytes: bin }] : [{ suffix: '', bytes: json }];
  return [{ suffix: '', bytes: glb(json, w.accessors.length ? bin : undefined) }];
}

const byName = (a: Obj, b: Obj) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const normalizeQ = (q: Quat): Quat => {
  const l = Math.hypot(...q) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};

function invertSafe(m: Mat4): Mat4 {
  return decomposeInvert(m);
}

export function glb(json: Uint8Array, bin?: Uint8Array): Uint8Array {
  const jpad = (4 - (json.byteLength % 4)) % 4;
  const jl = json.byteLength + jpad;
  const bl = bin ? bin.byteLength : 0;
  const total = 12 + 8 + jl + (bin ? 8 + bl : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jl, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  out.fill(0x20, 20 + json.byteLength, 20 + jl);
  if (bin) {
    dv.setUint32(20 + jl, bl, true);
    dv.setUint32(24 + jl, 0x004e4942, true);
    out.set(bin, 28 + jl);
  }
  return out;
}

/** The mesh's primitives, one per material slot used, its corners shared where position, normal and UVs agree */
function primitives(me: MeshData, slots: (Material | null)[], opt: ExportOptions, w: Writer, material: (m: Material) => number): Json[] {
  if (!me.faceCount) return [];
  const normals = opt.normals ? me.cornerNormals() : [];
  const uvLayers = opt.texcoords ? me.uvLayers : [];
  const groups = new Map<number, number[]>();
  for (let f = 0; f < me.faceCount; f++) {
    // A face's material index past the last slot takes the last one, as Blender draws it
    const mi = slots.length ? Math.min(Math.max(at(me.materialIndex, f), 0), slots.length - 1) : 0;
    const g = groups.get(mi);
    if (g) g.push(f);
    else groups.set(mi, [f]);
  }
  const out: Json[] = [];
  for (const [mi, faces] of [...groups].sort((a, b) => a[0] - b[0])) {
    const pos: number[] = [];
    const nrm: number[] = [];
    const uvs: number[][] = uvLayers.map(() => []);
    const index: number[] = [];
    // A corner's floats, and their bits as a string to find an equal corner by
    const row = new Float32Array(3 + (opt.normals ? 3 : 0) + uvLayers.length * 2);
    const bits = new Uint16Array(row.buffer);
    const seen = new Map<string, number>();
    for (const f of faces) for (const l of triangulate(me, f)) {
      const p = swizzle(me.vert(at(me.loopVert, l)), opt.yUp);
      const n = normals[l] ? swizzle(normals[l], opt.yUp) : undefined;
      const t = uvLayers.map((u) => [at(u.uv, l * 2), 1 - at(u.uv, l * 2 + 1)]);
      let i = 0;
      // Adding 0 makes −0 the 0 it equals
      for (const part of n ? [p, n, ...t] : [p, ...t]) for (const x of part) row[i++] = x + 0;
      const key = String.fromCharCode(...bits);
      let k = seen.get(key);
      if (k === undefined) {
        k = pos.length / 3;
        seen.set(key, k);
        pos.push(...p);
        if (n) nrm.push(...n);
        t.forEach((uv, i) => uvs[i]?.push(...uv));
      }
      index.push(k);
    }
    const attributes: Json = { POSITION: w.floats(pos, 'VEC3', true) };
    if (opt.normals) attributes.NORMAL = w.floats(nrm, 'VEC3');
    uvs.forEach((u, i) => (attributes[`TEXCOORD_${i}`] = w.floats(u, 'VEC2')));
    const prim: Json = { attributes, indices: w.indices(index, pos.length / 3) };
    const m = slots[mi];
    if (m && opt.materials === 'EXPORT') prim.material = material(m);
    out.push(prim);
  }
  return out;
}

/** A Principled BSDF input's value; none when a link feeds it, which the exporter then leaves to glTF's default */
function socket(m: Material, name: string): number | number[] | boolean | undefined {
  const bsdf = m.surfaceBsdf();
  if (!bsdf || linkedInput(m, bsdf, name)) return undefined;
  const v = bsdf.inputs.get(name);
  return typeof v === 'string' ? undefined : v;
}
const num = (v: unknown, d: number) => (typeof v === 'number' ? v : d);
const vec = (v: unknown, d: number[]) => (Array.isArray(v) ? v.map((x) => num(x, 0)) : d);

/** A material as the exporter turns a Principled BSDF's unlinked inputs into glTF's PBR and its extensions */
function materialJson(m: Material, opt: ExportOptions, used: Set<string>): Json {
  const json: Json = {};
  const bsdf = m.surfaceBsdf();
  const emitter = m.surfaceNode('ShaderNodeEmission');
  if (!bsdf && emitter) {
    // An Emission shader as the surface: emissive only, on black
    if (!m.useBackfaceCulling) json.doubleSided = true;
    const color = linkedInput(m, emitter, 'Color') ? [1, 1, 1] : vec(emitter.inputs.get('Color'), [1, 1, 1, 1]).slice(0, 3);
    const strength = linkedInput(m, emitter, 'Strength') ? 1 : num(emitter.inputs.get('Strength'), 1);
    json.emissiveFactor = strength > 1 ? color : color.map((c) => c * strength);
    if (strength > 1) {
      json.extensions = { KHR_materials_emissive_strength: { emissiveStrength: strength } };
      used.add('KHR_materials_emissive_strength');
    }
    json.name = m.name;
    json.pbrMetallicRoughness = { baseColorFactor: [0, 0, 0, 1] };
    return json;
  }
  if (!bsdf) {
    json.name = m.name;
    return json;
  }
  // A linked input has no value here: its factor is left out, glTF's default (1)
  const base = vec(socket(m, 'Base Color'), [1, 1, 1, 1]);
  const alpha = num(socket(m, 'Alpha'), 1);
  const metallic = num(socket(m, 'Metallic'), 1);
  const roughness = num(socket(m, 'Roughness'), 1);
  const emission = vec(socket(m, 'Emission Color'), [1, 1, 1, 1]);
  const strength = num(socket(m, 'Emission Strength'), 0);
  const ext: Json = {};
  if (alpha < 1) json.alphaMode = 'BLEND';
  if (!m.useBackfaceCulling) json.doubleSided = true;
  if (strength > 0 && (at(emission, 0) || at(emission, 1) || at(emission, 2))) {
    json.emissiveFactor = strength > 1 ? [at(emission, 0), at(emission, 1), at(emission, 2)] : [at(emission, 0) * strength, at(emission, 1) * strength, at(emission, 2) * strength];
    if (strength > 1) ext.KHR_materials_emissive_strength = { emissiveStrength: strength };
  }
  const coat = num(socket(m, 'Coat Weight'), 0);
  if (coat > 0) {
    const c: Json = { clearcoatFactor: coat };
    const cr = num(socket(m, 'Coat Roughness'), 0.03);
    // The exporter leaves out the coat roughness at its Blender default, 0.03
    if (cr !== f32(0.03)) c.clearcoatRoughnessFactor = cr;
    ext.KHR_materials_clearcoat = c;
  }
  const trans = num(socket(m, 'Transmission Weight'), 0);
  if (trans > 0) ext.KHR_materials_transmission = { transmissionFactor: trans };
  const sheen = num(socket(m, 'Sheen Weight'), 0);
  const specLevel = num(socket(m, 'Specular IOR Level'), 0.5);
  const specTint = vec(socket(m, 'Specular Tint'), [1, 1, 1, 1]);
  if (specLevel !== 0.5 || specTint.slice(0, 3).some((x) => x !== 1)) {
    const f = specLevel * 2;
    ext.KHR_materials_specular = { specularColorFactor: [at(specTint, 0) * f, at(specTint, 1) * f, at(specTint, 2) * f] };
  }
  if (sheen > 0) {
    const tint = vec(socket(m, 'Sheen Tint'), [1, 1, 1, 1]);
    ext.KHR_materials_sheen = { sheenColorFactor: [at(tint, 0), at(tint, 1), at(tint, 2)], sheenRoughnessFactor: num(socket(m, 'Sheen Roughness'), 0.5) };
  }
  const ior = num(socket(m, 'IOR'), 1.5);
  // The exporter writes the IOR only beside an extension that uses it
  const usesIor = ext.KHR_materials_transmission !== undefined || ext.KHR_materials_volume !== undefined || ext.KHR_materials_specular !== undefined;
  if (usesIor && Math.fround(ior) !== Math.fround(1.5)) ext.KHR_materials_ior = { ior };
  if (Object.keys(ext).length) {
    json.extensions = ext;
    for (const k of Object.keys(ext)) used.add(k);
  }
  json.name = m.name;
  const pbr: Json = {};
  const bc = [at(base, 0), at(base, 1), at(base, 2), alpha];
  if (bc.some((x) => x !== 1)) pbr.baseColorFactor = bc;
  if (metallic !== 1) pbr.metallicFactor = metallic;
  if (roughness !== 1) pbr.roughnessFactor = roughness;
  json.pbrMetallicRoughness = pbr;
  const ex = opt.extras ? extrasOf(m.props) : undefined;
  if (ex) json.extras = ex;
  return json;
}

function cameraJson(c: Camera, blend: Blend, opt: ExportOptions): Json {
  const s = blend.scene;
  const width = s.pixelAspectX * s.resolutionX;
  const height = s.pixelAspectY * s.resolutionY;
  const json: Json = { name: c.name };
  if (c.type === 'ORTHO') {
    const sq = Math.max(width, height);
    json.orthographic = { xmag: (c.orthoScale * (width / sq)) / 2, ymag: (c.orthoScale * (height / sq)) / 2, zfar: c.clipEnd, znear: c.clipStart };
    json.type = 'orthographic';
  } else {
    json.perspective = { aspectRatio: width / height, yfov: yfov(c, width, height), zfar: c.clipEnd, znear: c.clipStart };
    json.type = 'perspective';
  }
  const ex = opt.extras ? extrasOf(c.props) : undefined;
  if (ex) json.extras = ex;
  return json;
}

/** The exporter's yfov_blender_to_gltf */
function yfov(c: Camera, width: number, height: number): number {
  const aspect = width / height;
  const fit = c.sensorFit === 'AUTO' ? (width >= height ? 'HORIZONTAL' : 'VERTICAL') : c.sensorFit;
  const sensor = c.sensorFit === 'AUTO' || c.sensorFit === 'HORIZONTAL' ? c.sensorWidth : c.sensorHeight;
  const angle = 2 * Math.atan(sensor / 2 / c.lens);
  return fit === 'HORIZONTAL' ? 2 * Math.atan(Math.tan(angle * 0.5) / aspect) : angle;
}

function lightJson(l: Light, mode: LightingMode): Json | undefined {
  if (l.type === 'AREA') return undefined;
  const type = l.type === 'SUN' ? 'directional' : l.type === 'SPOT' ? 'spot' : 'point';
  const intensity = l.energy * lightUnit(l.type, mode) * 2 ** l.exposure;
  const json: Json = { color: [...l.color], intensity };
  if (l.type === 'SPOT') {
    const outer = l.spotSize / 2;
    json.spot = { innerConeAngle: outer - outer * l.spotBlend, outerConeAngle: outer };
  }
  json.type = type;
  if (l.useCustomDistance && l.type !== 'SUN') json.range = l.cutoffDistance;
  json.name = l.name;
  return json;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
