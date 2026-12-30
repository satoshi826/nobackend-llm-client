// The scene editor's saved format: glTF 2.0 (GLB), read and written with glTF-Transform. A person, the editor and an
// LLM writing glTF by hand all meet in this one format, so what a file means is fixed here.
//
// Units: metres, +Y up, colours linear, angles in the file's extras in degrees (glTF's own angles in radians).
//
// Objects: the nodes of the default scene (else the first scene), in their hierarchy, with the node's own translation,
// rotation and scale. A node's materials are those of its own mesh's primitives. The ids are `${asset}/n${i}` and
// `${asset}/m${i}`, i the index of the node or material in the file; the editor keeps each model as GLB bytes whose
// indices are these, so three.js reading the same bytes finds its objects by glTF index.
//
// Saving changes only what was changed in the editor since the file was read. What a file does not say has a value in
// the editor (EMPTY_SCENE's; the camera frames the model), which goes into the file once the user changes it; what it
// says stays as it was written: names, order, extras, the nodes that are no objects of the editor, the file's other
// scenes, what it holds unused, and extensions nobody here knows (gltf-keep.ts). What it says that the editor has no
// value for is shown as it is written (gltf-facts.ts).
//
// Camera: the first node (depth first) holding a perspective camera is the editor's camera, not an object (nor is
// anything under it). It keeps its node, name and place; one the file did not have is written first among the scene's
// nodes as `Camera` (the sun as `Sun`), so another camera or light kept as an object stays one. It looks down the node's world -Z from the node's world position; yfov is fovY
// (between 0 and 180°, else 35°). The camera's
// extras hold the lens: `fStop` (number >= 0, 0: everything sharp), `focusDistance` (metres, > 0), `target`
// ([x, y, z], the point it turns around). Where `target` is missing it is the point focusDistance away along the
// view (else the distance to the middle of the model, else 3 m); where `focusDistance` is missing it is the
// distance to the target.
//
// Sun: the first node holding a KHR_lights_punctual directional light is the editor's sun (on), not an object. The
// light shines down its node's -Z, so the direction towards the sun is the node's world +Z: elevation is asin(y) and
// azimuth atan2(x, z) of it, in degrees (sunDirection in model.ts is the inverse). Intensity and colour are the
// light's; the light's extras `angularDiameter` (degrees) is the width of the disc, 0.53 where missing. Other
// lights, and other cameras, are values of the objects that hold them. A sun that is off has no node: the scene's extras `sun`
// hold its values, and no light is read as the sun.
//
// The scene's extras:
//   environment: { type: 'sky' | 'studio' | 'image' | 'color', intensity, rotation (degrees), image (file name, for
//                'image'), color ([r, g, b], the light from every direction, for 'color') }
//   background:  { type: 'environment' } | { type: 'color', color: [r, g, b] }
//   render:      { width, height, samples, bounces, exposure, suited, toneMapping: 'neutral' | 'agx' | 'aces' }
//   sun:         { azimuth, elevation, angularDiameter, intensity, color } (a sun that is off)
// Each is read field by field: a missing or malformed field is as if the file did not say it, and a render setting
// out of its range (RENDER_RANGES) is brought into it. An exposure the file does not say is the scene's light's
// (exposureOf in model.ts), and is not written; `suited` is what a file with another light than this app's says
// suits it, which a view takes and a picture made of the file does not.
//
// Materials: pbrMetallicRoughness and emissiveFactor, and KHR_materials_transmission, _ior, _volume (thickness,
// attenuation; glTF's infinite distance is 0 here), _dispersion, _clearcoat, _sheen, _specular, _anisotropy,
// _iridescence (the film's thickness is its maximum, which it has without a texture), _diffuse_transmission, the
// draft _scatter (scatter.ts), _emissive_strength and _unlit; alphaMode, alphaCutoff, doubleSided, and the base
// colour's alpha as the opacity.
//
// Objects also hold their morph targets' weights (the node's own, else its mesh's) and KHR_node_visibility.
//
// What the model of a .blend says beyond glTF (src/lib/bpy/own.ts) is in extras too, which the editor keeps as they
// are written and the views draw by (sandbox/view-3d.js): a light's `radius` (metres: a point or spot lamp's, which
// softens its shadows) and `area` ({ shape, size, sizeY, normalize }: an area light, on the spot that stands for it),
// and a material's `subsurface` ({ weight, radius: [r, g, b] in metres, anisotropy }: the light under its surface).
//
// Animation: gltf-animation.ts. The camera's extras `focusOn` is the index of the node the focus follows (an object):
// the plane kept sharp goes through the middle of its box, wherever it and the camera are.
import {
  Document,
  ExtensionProperty,
  ImageUtils,
  Logger,
  Material,
  Node,
  PlatformIO,
  Scene,
  type Animation,
  type Camera,
  type GLTF,
  type JSONDocument,
  type Property
} from '@gltf-transform/core';
import {
  ALL_EXTENSIONS,
  KHRLightsPunctual,
  KHRMaterialsAnisotropy,
  KHRMaterialsClearcoat,
  KHRMaterialsDiffuseTransmission,
  KHRMaterialsDispersion,
  KHRMaterialsEmissiveStrength,
  KHRMaterialsIOR,
  KHRMaterialsIridescence,
  KHRMaterialsSheen,
  KHRMaterialsSpecular,
  KHRMaterialsTransmission,
  KHRMaterialsUnlit,
  KHRMaterialsVolume,
  KHRNodeVisibility,
  type Anisotropy,
  type Clearcoat,
  type DiffuseTransmission,
  type Dispersion,
  type EmissiveStrength,
  type IOR,
  type InstancedMesh,
  type Iridescence,
  type Light,
  type Sheen,
  type Specular,
  type Transmission,
  type Unlit,
  type Visibility,
  type Volume
} from '@gltf-transform/extensions';
import { fieldsOf, finiteOf, isOneOf, isRecord, listOf, stringOf } from '../parse';
import {
  DEFAULT_CAMERA,
  DEFAULT_ENVIRONMENT,
  DEFAULT_SUN,
  DEFAULT_RENDER,
  ENVIRONMENTS,
  RENDER_RANGES,
  TONE_MAPPINGS,
  reachable,
  sunDirection,
  type AnimationState,
  morphAt,
  type BackgroundState,
  type CameraState,
  type EnvironmentState,
  type FileFacts,
  type GeometryFact,
  type LensValues,
  type LightValues,
  type MaterialPath,
  type MaterialValues,
  type Quat,
  type RenderSettings,
  type SceneObject,
  type SceneState,
  type SunState,
  type TrackTarget,
  type Vec3
} from './model';
import { playTogether } from './clips';
import { readFacts } from './gltf-facts';
import { KeptParts, dropPointless, extensionNames, isEndless, keep, restore, setEndless } from './gltf-keep';
import { same } from './merge';
import { partsOf, type ModelPart } from './named-parts';
import { MATERIAL_DEFAULTS } from './presets';
import { copyInto, dropUnused } from './parts';
import { KHRMaterialsScatter, type Scatter } from './scatter';

/** One file the user picked: a .glb, or a .gltf with the .bin and images it names (by their file names) */
export interface PickedFile {
  name: string;
  bytes: Uint8Array;
}

/** What a file says of its light, what is behind the scene and how the picture is finished, where it says it */
export type LightSettings = Partial<Pick<SceneState, 'sun' | 'environment' | 'background' | 'render'>>;

/** What a model file holds, read into the editor's terms */
export interface ReadModel {
  /** The model as normalized GLB bytes (a .gltf and its resources become one GLB) */
  asset: Uint8Array;
  objects: Record<string, SceneObject>;
  roots: string[];
  materials: Record<string, MaterialValues>;
  /** What the file says of the editor's settings, where it says it (a scene this editor saved, or one an LLM wrote) */
  settings: LightSettings & Partial<Pick<SceneState, 'camera'>>;
  /** Whether the file says how far away its camera looks: else that is the middle of the model, which moves with it */
  aimed: boolean;
  /** Box of the model's meshes in world space (for framing it); null when it has none */
  bounds: { min: Vec3; max: Vec3 } | null;
  /** The nodes that are the editor's camera and sun, by the ids they would have as objects */
  fixed: { camera?: string; sun?: string };
  /** What the file sets beside its objects and materials */
  file: FileFacts;
  /** The file's animations, where it has any (its camera's tracks among them) */
  animation?: AnimationState;
}

const EXTENSIONS = [...ALL_EXTENSIONS, KHRMaterialsScatter];
const KNOWN = new Set(EXTENSIONS.map((e) => e.EXTENSION_NAME));

/** Reads and writes in memory (a .gltf's resources arrive with it, so nothing is fetched), with what glTF-Transform leaves out */
class MemoryIO extends PlatformIO {
  constructor() {
    super();
    this.setLogger(new Logger(Logger.Verbosity.SILENT));
    this.registerExtensions([...EXTENSIONS, KeptParts]);
  }
  override async readJSON(file: JSONDocument): Promise<Document> {
    // An extension used and not listed is read too; one unknown is no reason to refuse the file
    const named = [...extensionNames(file.json)].filter((n) => KNOWN.has(n));
    const json: GLTF.IGLTF = { ...file.json, extensionsUsed: [...new Set([...(file.json.extensionsUsed ?? []), ...named])], extensionsRequired: (file.json.extensionsRequired ?? []).filter((n) => KNOWN.has(n)) };
    const doc = await super.readJSON({ ...file, json });
    keep(doc, file.json, KNOWN);
    return doc;
  }
  override async writeJSON(doc: Document, options?: Parameters<PlatformIO['writeJSON']>[1]): Promise<JSONDocument> {
    return restore(doc, await super.writeJSON(doc, options));
  }
  protected readURI(uri: string): Promise<never> {
    return Promise.reject(new Error(`${uri} is not among the picked files`));
  }
  protected resolve(_base: string, path: string): string {
    return path;
  }
  protected dirname(): string {
    return '';
  }
}

const io = new MemoryIO();

// ---- vectors ----

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const tuple = (a: number[]): Vec3 => [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const DEG = 180 / Math.PI;
/** glTF-Transform's tuples are mutable, ours are not */
const mutable = (v: Vec3): [number, number, number] => [v[0], v[1], v[2]];
const mutable4 = (q: Quat): [number, number, number, number] => [q[0], q[1], q[2], q[3]];

/** The rotation that turns +Z into z (a unit vector), +Y staying up as far as it can */
function lookQuat(z: Vec3): Quat {
  const side = cross([0, 1, 0], z);
  const x: Vec3 = length(side) > 1e-6 ? unit(side) : [1, 0, 0];
  const y = cross(z, x);
  const trace = x[0] + y[1] + z[2];
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    return [(y[2] - z[1]) * s, (z[0] - x[2]) * s, (x[1] - y[0]) * s, 0.25 / s];
  }
  if (x[0] > y[1] && x[0] > z[2]) {
    const s = 2 * Math.sqrt(1 + x[0] - y[1] - z[2]);
    return [0.25 * s, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  }
  if (y[1] > z[2]) {
    const s = 2 * Math.sqrt(1 + y[1] - x[0] - z[2]);
    return [(y[0] + x[1]) / s, 0.25 * s, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  }
  const s = 2 * Math.sqrt(1 + z[2] - x[0] - y[1]);
  return [(z[0] + x[2]) / s, (z[1] + y[2]) / s, 0.25 * s, (x[1] - y[0]) / s];
}

/** A node's world +Z axis (its world matrix' third column), unit length */
const worldZ = (node: Node): Vec3 => {
  const m = node.getWorldMatrix();
  return unit([m[8], m[9], m[10]]);
};

// ---- reading ----

const vec3Of = (v: unknown): Vec3 | undefined => {
  const [x, y, z, ...rest] = listOf(v);
  const a = finiteOf(x);
  const b = finiteOf(y);
  const c = finiteOf(z);
  return a === undefined || b === undefined || c === undefined || rest.length > 0 ? undefined : [a, b, c];
};

function readEnvironment(v: unknown): EnvironmentState | undefined {
  if (!isRecord(v)) return undefined;
  const image = stringOf(v.image);
  const color = vec3Of(v.color);
  return {
    type: isOneOf([...ENVIRONMENTS, 'color'] as const, v.type) ? v.type : DEFAULT_ENVIRONMENT.type,
    ...(image === undefined ? {} : { image }),
    ...(color ? { color } : {}),
    intensity: finiteOf(v.intensity) ?? DEFAULT_ENVIRONMENT.intensity,
    rotation: finiteOf(v.rotation) ?? DEFAULT_ENVIRONMENT.rotation
  };
}

function readBackground(v: unknown): BackgroundState | undefined {
  const { type, color } = fieldsOf(v);
  if (type === 'environment') return { type };
  const rgb = vec3Of(color);
  return type === 'color' && rgb ? { type, color: rgb } : undefined;
}

/** A number of the file within [least, most], whole unless `exact`; the default where it is missing */
const within = (v: unknown, [least, most]: readonly [number, number], missing: number, exact = false): number => {
  const n = finiteOf(v);
  return n === undefined ? missing : Math.min(most, Math.max(least, exact ? n : Math.round(n)));
};

/** The stops a file's light may ask for: Blender's sky asks for more than a scene's exposure takes */
const SUITED = [-20, 20] as const;
function readRender(v: unknown): RenderSettings | undefined {
  if (!isRecord(v)) return undefined;
  const d = DEFAULT_RENDER;
  const r = RENDER_RANGES;
  return {
    width: within(v.width, r.side, d.width),
    height: within(v.height, r.side, d.height),
    samples: within(v.samples, r.samples, d.samples),
    bounces: within(v.bounces, r.bounces, d.bounces),
    exposure: finiteOf(v.exposure) === undefined ? d.exposure : within(v.exposure, r.exposure, 0, true),
    ...(finiteOf(v.suited) !== undefined && { suited: within(v.suited, SUITED, 0, true) }),
    toneMapping: isOneOf(TONE_MAPPINGS, v.toneMapping) ? v.toneMapping : d.toneMapping
  };
}

/** A sun that is off, from the scene's extras */
function readSunOff(v: unknown): SunState | undefined {
  if (!isRecord(v)) return undefined;
  const d = DEFAULT_SUN;
  return {
    on: false,
    azimuth: finiteOf(v.azimuth) ?? d.azimuth,
    elevation: finiteOf(v.elevation) ?? d.elevation,
    angularDiameter: finiteOf(v.angularDiameter) ?? d.angularDiameter,
    intensity: finiteOf(v.intensity) ?? d.intensity,
    color: vec3Of(v.color) ?? d.color
  };
}

const ALPHA_MODE: Record<GLTF.MaterialAlphaMode, MaterialValues['alphaMode']> = { OPAQUE: 'opaque', MASK: 'mask', BLEND: 'blend' };
const ALPHA: Record<MaterialValues['alphaMode'], GLTF.MaterialAlphaMode> = { opaque: 'OPAQUE', mask: 'MASK', blend: 'BLEND' };

function readMaterial(material: Material, index: number): Omit<MaterialValues, 'textures' | 'facts'> {
  const d = MATERIAL_DEFAULTS;
  const [r, g, b] = material.getBaseColorFactor();
  const transmission = material.getExtension<Transmission>(KHRMaterialsTransmission.EXTENSION_NAME);
  const ior = material.getExtension<IOR>(KHRMaterialsIOR.EXTENSION_NAME);
  const volume = material.getExtension<Volume>(KHRMaterialsVolume.EXTENSION_NAME);
  const dispersion = material.getExtension<Dispersion>(KHRMaterialsDispersion.EXTENSION_NAME);
  const clearcoat = material.getExtension<Clearcoat>(KHRMaterialsClearcoat.EXTENSION_NAME);
  const sheen = material.getExtension<Sheen>(KHRMaterialsSheen.EXTENSION_NAME);
  const emissiveStrength = material.getExtension<EmissiveStrength>(KHRMaterialsEmissiveStrength.EXTENSION_NAME);
  const specular = material.getExtension<Specular>(KHRMaterialsSpecular.EXTENSION_NAME);
  const anisotropy = material.getExtension<Anisotropy>(KHRMaterialsAnisotropy.EXTENSION_NAME);
  const iridescence = material.getExtension<Iridescence>(KHRMaterialsIridescence.EXTENSION_NAME);
  const diffuseTransmission = material.getExtension<DiffuseTransmission>(KHRMaterialsDiffuseTransmission.EXTENSION_NAME);
  const scatter = material.getExtension<Scatter>(KHRMaterialsScatter.EXTENSION_NAME);
  const distance = volume?.getAttenuationDistance();
  return {
    name: material.getName() || `Material ${index + 1}`,
    baseColor: [r, g, b],
    metallic: material.getMetallicFactor(),
    roughness: material.getRoughnessFactor(),
    transmission: transmission?.getTransmissionFactor() ?? d.transmission,
    ior: ior?.getIOR() ?? d.ior,
    thickness: volume?.getThicknessFactor() ?? d.thickness,
    attenuationColor: volume ? volume.getAttenuationColor() : d.attenuationColor,
    attenuationDistance: distance === undefined || !Number.isFinite(distance) ? 0 : distance,
    dispersion: dispersion?.getDispersion() ?? d.dispersion,
    clearcoat: clearcoat?.getClearcoatFactor() ?? d.clearcoat,
    clearcoatRoughness: clearcoat?.getClearcoatRoughnessFactor() ?? d.clearcoatRoughness,
    sheenColor: sheen ? sheen.getSheenColorFactor() : d.sheenColor,
    sheenRoughness: sheen?.getSheenRoughnessFactor() ?? d.sheenRoughness,
    specular: specular?.getSpecularFactor() ?? d.specular,
    specularColor: specular ? specular.getSpecularColorFactor() : d.specularColor,
    anisotropy: anisotropy?.getAnisotropyStrength() ?? d.anisotropy,
    anisotropyRotation: anisotropy?.getAnisotropyRotation() ?? d.anisotropyRotation,
    iridescence: iridescence?.getIridescenceFactor() ?? d.iridescence,
    iridescenceIor: iridescence?.getIridescenceIOR() ?? d.iridescenceIor,
    iridescenceThickness: iridescence?.getIridescenceThicknessMaximum() ?? d.iridescenceThickness,
    diffuseTransmission: diffuseTransmission?.getDiffuseTransmissionFactor() ?? d.diffuseTransmission,
    diffuseTransmissionColor: diffuseTransmission ? diffuseTransmission.getDiffuseTransmissionColorFactor() : d.diffuseTransmissionColor,
    scatter: scatter?.getStrength() ?? d.scatter,
    scatterColor: scatter ? scatter.getColor() : d.scatterColor,
    scatterAnisotropy: scatter?.getAnisotropy() ?? d.scatterAnisotropy,
    emissive: material.getEmissiveFactor(),
    emissiveStrength: emissiveStrength?.getEmissiveStrength() ?? d.emissiveStrength,
    opacity: material.getAlpha(),
    alphaMode: ALPHA_MODE[material.getAlphaMode()],
    alphaCutoff: material.getAlphaCutoff(),
    doubleSided: material.getDoubleSided(),
    unlit: material.getExtension(KHRMaterialsUnlit.EXTENSION_NAME) !== null
  };
}

const isGlb = (b: Uint8Array): boolean => b.byteLength >= 12 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46;
/** A .glb's first part is its JSON, its length at byte 12 */
const glbJson = (glb: Uint8Array): string => new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true)));
const isGltf = (v: unknown): v is GLTF.IGLTF => isRecord(v) && isRecord(v.asset);

/** A resource's path from its .gltf, which may write it %-encoded */
const resourcePath = (uri: string): string => {
  try {
    return decodeURIComponent(uri).replace(/^(?:\.\/)+/, '');
  } catch {
    // as written
    return uri;
  }
};

/** glTF-Transform's failure, told in what the user can act on */
async function parsed(read: Promise<Document>, name: string): Promise<Document> {
  try {
    return await read;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/draco|meshopt/i.test(message)) throw new Error('The model is compressed with Draco or Meshopt, which this editor does not read: export it without compression');
    throw new Error(`${name} could not be read as glTF: ${message}`);
  }
}

async function readDocument(main: PickedFile, files: readonly PickedFile[]): Promise<Document> {
  if (isGlb(main.bytes)) return parsed(io.readBinary(main.bytes), main.name);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(main.bytes));
  } catch {
    throw new Error(`${main.name} is neither a .glb nor a .gltf`);
  }
  if (!isGltf(json)) throw new Error(`${main.name} is not a glTF model`);
  const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
  const uris = [...listOf(json.buffers), ...listOf(json.images)].flatMap((item) => stringOf(fieldsOf(item).uri) ?? []).filter((uri) => !/^data:/i.test(uri));
  const paths = new Set(uris.map(resourcePath));
  for (const uri of uris) {
    const path = resourcePath(uri);
    // A file the user picked has no folder in its name: taken by its name alone, unless that is another resource's path
    const name = path.slice(path.search(/[^/\\]*$/));
    const file = files.find((f) => f !== main && f.name === path) ?? (paths.has(name) ? undefined : files.find((f) => f !== main && f.name === name));
    if (!file) throw new Error(`${main.name} names ${uri}, which was not picked: pick it together with the .gltf`);
    resources[uri] = new Uint8Array(file.bytes);
  }
  return parsed(io.readJSON({ json, resources }), main.name);
}

const lightOf = (n: Node): Light | null => n.getExtension<Light>(KHRLightsPunctual.EXTENSION_NAME);

function readLight(n: Node): LightValues | null {
  const light = lightOf(n);
  return (
    light && {
      kind: light.getType(),
      color: light.getColor(),
      intensity: light.getIntensity(),
      range: light.getRange() ?? 0,
      innerCone: light.getInnerConeAngle() * DEG,
      outerCone: light.getOuterConeAngle() * DEG
    }
  );
}

function readLens(n: Node): LensValues | null {
  const camera = n.getCamera();
  if (!camera) return null;
  const [near, far] = [camera.getZNear(), camera.getZFar()];
  return camera.getType() === 'perspective'
    ? { kind: 'perspective', fovY: camera.getYFov() * DEG, near, far: isEndless(camera) ? 0 : far }
    : { kind: 'orthographic', halfWidth: camera.getXMag(), halfHeight: camera.getYMag(), near, far };
}

/** How many morph targets a node's mesh has, and how much of each */
function weightsOf(n: Node): number[] {
  const mesh = n.getMesh();
  const count = Math.max(0, ...(mesh?.listPrimitives() ?? []).map((p) => p.listTargets().length));
  const set = n.getWeights().length > 0 ? n.getWeights() : (mesh?.getWeights() ?? []);
  return Array.from({ length: count }, (_, i) => set[i] ?? 0);
}

const isVisible = (n: Node): boolean => n.getExtension<Visibility>(KHRNodeVisibility.EXTENSION_NAME)?.getVisible() ?? true;

function readGeometry(n: Node): GeometryFact | null {
  const mesh = n.getMesh();
  if (!mesh) return null;
  const parts = mesh.listPrimitives();
  const modes = parts.map((p) => p.getMode());
  const semantics = parts.map((p) => p.listSemantics());
  const triangles = parts.map((p, i) => {
    const count = p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0;
    return modes[i] === 4 ? Math.floor(count / 3) : modes[i] === 5 || modes[i] === 6 ? Math.max(0, count - 2) : 0;
  });
  const copies = n.getExtension<InstancedMesh>('EXT_mesh_gpu_instancing')?.listAttributes()[0]?.getCount() ?? 0;
  return {
    name: mesh.getName(),
    vertices: [...new Set(parts.map((p) => p.getAttribute('POSITION')))].reduce((sum, a) => sum + (a?.getCount() ?? 0), 0),
    triangles: triangles.reduce((sum, t) => sum + t, 0),
    lines: modes.some((m) => m >= 1 && m <= 3),
    points: modes.includes(0),
    uvSets: Math.max(0, ...semantics.map((s) => s.filter((x) => x.startsWith('TEXCOORD_')).length)),
    colors: semantics.some((s) => s.includes('COLOR_0')),
    instances: copies
  };
}

/** The node's light, if it is directional: one the sun is read from */
const sunOf = (n: Node): Light | undefined => {
  const light = lightOf(n);
  return light?.getType() === 'directional' ? light : undefined;
};
const cameraOf = (n: Node): Camera | undefined => (n.getCamera()?.getType() === 'perspective' ? (n.getCamera() ?? undefined) : undefined);
const mainScene = (doc: Document): Scene | undefined => doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];

/** The nodes of a scene that are the editor's camera and sun, not objects */
function settingNodes(scene: Scene | undefined): { camera?: Node; sun?: Node } {
  const found: { camera?: Node; sun?: Node } = {};
  const sunOff = readSunOff(scene?.getExtras().sun);
  scene?.traverse((n) => {
    if (!found.camera && cameraOf(n)) found.camera = n;
    if (!found.sun && !sunOff && sunOf(n)) found.sun = n;
  });
  return found;
}

/** What a scene says of its light, what is behind it and how it is finished, each where it says it */
function lightSettings(scene: Scene | undefined, sunNode: Node | undefined): LightSettings {
  const extras = scene?.getExtras() ?? {};
  const light = sunNode?.getExtension<Light>(KHRLightsPunctual.EXTENSION_NAME);
  const d = sunNode && worldZ(sunNode);
  const lit: SunState | undefined =
    light && d
      ? {
          on: true,
          azimuth: Math.atan2(d[0], d[2]) * DEG,
          elevation: Math.asin(Math.max(-1, Math.min(1, d[1]))) * DEG,
          angularDiameter: finiteOf(light.getExtras().angularDiameter) ?? DEFAULT_SUN.angularDiameter,
          intensity: light.getIntensity(),
          color: light.getColor()
        }
      : undefined;
  const sun = readSunOff(extras.sun) ?? lit;
  const environment = readEnvironment(extras.environment);
  const background = readBackground(extras.background);
  const render = readRender(extras.render);
  return { ...(sun ? { sun } : {}), ...(environment ? { environment } : {}), ...(background ? { background } : {}), ...(render ? { render } : {}) };
}

/**
 * What a look at a model takes, from its JSON alone, however large it is or with resources missing: its own light, its
 * animations' names in the file's order ('' for one without) and whether they can play together, and its parts
 */
export async function readForLook(bytes: Uint8Array): Promise<{ settings: LightSettings; clips: string[]; together: boolean; parts: ModelPart[] }> {
  const { json, settings } = await ownLight(bytes);
  const animations = listOf(json.animations).map(fieldsOf);
  const moved = (channel: unknown) => {
    const target = fieldsOf(fieldsOf(channel).target);
    return stringOf(fieldsOf(fieldsOf(target.extensions).KHR_animation_pointer).pointer) ?? `/nodes/${finiteOf(target.node)}/${stringOf(target.path)}`;
  };
  return { settings, clips: animations.map((a) => stringOf(a.name) ?? ''), together: playTogether(animations.map((a) => listOf(a.channels).map(moved))), parts: partsOf(json) };
}

/**
 * What a still of a model takes, from its JSON alone: its own light and finish, and whether a camera of it blurs what
 * is out of focus, which is drawn from the scene as the editor reads it (readModel)
 */
export async function readForStill(bytes: Uint8Array): Promise<{ settings: LightSettings; blurs: boolean }> {
  const { json, settings } = await ownLight(bytes);
  return { settings, blurs: (json.nodes ?? []).some((n) => n.camera !== undefined && (finiteOf(fieldsOf(n.extras).fStop) ?? 0) > 0) };
}

/** A model's JSON, and its own light read from it without its meshes */
async function ownLight(bytes: Uint8Array) {
  const json: unknown = JSON.parse(isGlb(bytes) ? glbJson(bytes) : new TextDecoder().decode(bytes));
  if (!isGltf(json)) throw new Error('not a glTF model');
  const lights = [KHRLightsPunctual.EXTENSION_NAME];
  const nodes = (json.nodes ?? []).map(({ mesh: _mesh, skin: _skin, camera: _camera, weights: _weights, ...node }) => node);
  const { asset, scene, scenes, extensions } = json;
  const doc = await io.readJSON({ json: { asset, scene, scenes, nodes, extensions, extensionsUsed: lights }, resources: {} });
  const own = mainScene(doc);
  return { json, settings: lightSettings(own, settingNodes(own).sun) };
}

/** Reads a model file (and, for a .gltf, the resources among `files`) into the editor's terms */
export async function readModel(files: PickedFile[], assetId: string): Promise<ReadModel> {
  const main = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
  if (!main) throw new Error('Pick a .glb file, or a .gltf with the .bin and images it names');
  const doc = await readDocument(main, files);
  const root = doc.getRoot();
  const nodeIndex = new Map(root.listNodes().map((n, i) => [n, i]));
  const materialList = root.listMaterials();
  const materialIndex = new Map(materialList.map((m, i) => [m, i]));
  const scene = mainScene(doc);
  const top = scene ? scene.listChildren() : [];
  const { camera: cameraNode, sun: sunNode } = settingNodes(scene);

  // Its facts are read from the file as it is kept, whose indices are the document's
  const asset = await io.writeBinary(oneBuffer(doc));
  const sceneAt = scene ? root.listScenes().indexOf(scene) : -1;
  const at = (n: Node | undefined) => (n ? (nodeIndex.get(n) ?? -1) : -1);
  const facts = readFacts(doc, (await io.binaryToJSON(asset)).json, { scene: sceneAt, camera: at(cameraNode), sun: at(sunNode) });

  const objects: Record<string, SceneObject> = {};
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const grow = (node: Node) => {
    const m = node.getWorldMatrix();
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const position = prim.getAttribute('POSITION');
      if (!position) continue;
      const lo = position.getMin([0, 0, 0]);
      const hi = position.getMax([0, 0, 0]);
      for (let corner = 0; corner < 8; corner++) {
        const x = corner & 1 ? hi[0] : lo[0];
        const y = corner & 2 ? hi[1] : lo[1];
        const z = corner & 4 ? hi[2] : lo[2];
        for (let k = 0; k < 3; k++) {
          const v = (m[k] ?? 0) * (x ?? 0) + (m[4 + k] ?? 0) * (y ?? 0) + (m[8 + k] ?? 0) * (z ?? 0) + (m[12 + k] ?? 0);
          min[k] = Math.min(min[k] ?? v, v);
          max[k] = Math.max(max[k] ?? v, v);
        }
      }
    }
  };
  const idOf = (node: Node): string => `${assetId}/n${nodeIndex.get(node) ?? 0}`;
  // A camera or a sun is a setting; what hangs under one is at the top, fixed to it
  const isObject = (node: Node): boolean => node !== cameraNode && node !== sunNode;
  const inScene = new Set<Node>();
  scene?.traverse((n) => isObject(n) && inScene.add(n));
  const take = (node: Node, parent: string | null, fixedTo: SceneObject['fixedTo'] = null): string[] => {
    if (!isObject(node)) return [];
    const i = nodeIndex.get(node) ?? 0;
    const id = idOf(node);
    const mesh = node.getMesh();
    const used = new Set<Material>();
    for (const prim of mesh?.listPrimitives() ?? []) {
      const m = prim.getMaterial();
      if (m) used.add(m);
    }
    if (!fixedTo) grow(node);
    const kids = node.listChildren().filter(isObject);
    const skin = node.getSkin();
    const weights = weightsOf(node);
    objects[id] = {
      name: node.getName() || mesh?.getName() || `Object ${i + 1}`,
      parent,
      fixedTo,
      children: kids.map(idOf),
      translation: node.getTranslation(),
      rotation: node.getRotation(),
      scale: node.getScale(),
      materials: [...used].map((m) => `${assetId}/m${materialIndex.get(m) ?? 0}`),
      mesh: mesh !== null,
      visible: isVisible(node),
      light: readLight(node),
      lens: readLens(node),
      weights,
      morphs: weights.map((_, i) => stringOf(listOf(mesh?.getExtras().targetNames)[i]) ?? String(i)),
      skin: skin && { name: skin.getName(), joints: skin.listJoints().map((j) => (inScene.has(j) ? idOf(j) : j.getName())) },
      geometry: readGeometry(node),
      facts: facts.object(i)
    };
    kids.forEach((c) => take(c, id));
    return [id];
  };
  const fixedTo = (node: Node | undefined, what: 'camera' | 'sun') => (node?.listChildren() ?? []).flatMap((n) => take(n, null, what));
  const roots = [...top.flatMap((n) => take(n, null)), ...fixedTo(cameraNode, 'camera'), ...fixedTo(sunNode, 'sun')];
  const bounds = min[0] <= max[0] ? { min: tuple(min), max: tuple(max) } : null;

  /** The object a node index names, if it is one */
  const focusOnOf = (v: unknown): string | null => {
    const i = finiteOf(v);
    const id = `${assetId}/n${i}`;
    return i !== undefined && objects[id] ? id : null;
  };
  const settings: ReadModel['settings'] = {};
  let aimed = false;
  const lens = cameraNode?.getCamera();
  if (cameraNode && lens) {
    const position = cameraNode.getWorldTranslation();
    const forward = scale(worldZ(cameraNode), -1);
    const extras = lens.getExtras();
    // A target where the camera stands gives no direction
    const named = vec3Of(extras.target);
    const given = named && length(sub(named, position)) > 0 ? named : undefined;
    const focus = finiteOf(extras.focusDistance);
    const centre = bounds ? scale(add(bounds.min, bounds.max), 0.5) : undefined;
    const target =
      given ?? add(position, scale(forward, focus && focus > 0 ? focus : centre ? length(sub(centre, position)) : 3));
    aimed = !!given || (focus ?? 0) > 0;
    const fStop = finiteOf(extras.fStop);
    settings.camera = {
      position,
      target,
      fovY: lens.getYFov() > 0 && lens.getYFov() < Math.PI ? lens.getYFov() * DEG : DEFAULT_CAMERA.fovY,
      fStop: fStop !== undefined && fStop >= 0 ? fStop : 0,
      focusDistance: focus && focus > 0 ? focus : length(sub(target, position)),
      focusOn: focusOnOf(extras.focusOn)
    };
  }
  Object.assign(settings, lightSettings(scene, sunNode));
  const camera = settings.camera;
  const materials = Object.fromEntries(materialList.map((m, i) => [`${assetId}/m${i}`, { ...readMaterial(m, i), ...facts.material(i) }]));
  const animation = root.listAnimations().length + listOf(fieldsOf(scene?.getExtras().animation).unplayed).length > 0
    ? (await import('./gltf-animation')).readAnimation(doc, scene?.getExtras().animation, {
        objectOf: (n) => {
          const object = isObject(n) ? objects[idOf(n)] : undefined;
          return object && { id: idOf(n), weights: object.weights };
        },
        materialOf: (m) => {
          const id = `${assetId}/m${materialIndex.get(m)}`;
          const values = materials[id];
          return values && { id, values };
        },
        camera: cameraNode && camera ? { node: cameraNode, reach: length(sub(camera.target, camera.position)) } : undefined,
        sun: sunNode && settings.sun ? { node: sunNode, values: settings.sun } : undefined
      })
    : undefined;

  return {
    asset,
    objects,
    roots,
    materials,
    file: facts.file,
    fixed: { ...(cameraNode ? { camera: idOf(cameraNode) } : {}), ...(sunNode ? { sun: idOf(sunNode) } : {}) },
    settings,
    aimed,
    bounds,
    ...(animation && animation.clips.length > 0 ? { animation } : {})
  };
}

// ---- writing ----

const silent = new Logger(Logger.Verbosity.SILENT);

/** The material's extension, made only when something needs it */
function extension<P extends ExtensionProperty>(material: Material, name: string, needed: boolean, make: () => P): P | null {
  const have = material.getExtension<P>(name);
  if (have) return have;
  if (!needed) return null;
  const made = make();
  material.setExtension(name, made);
  return made;
}

/** The values on the material. animated: those a clip animates, which have to be in the file for it to point at */
function applyMaterial(doc: Document, material: Material, v: MaterialValues, animated: ReadonlySet<MaterialPath>): void {
  const d = MATERIAL_DEFAULTS;
  /** Whether one of the values is not glTF's default, or is animated */
  const set = (...keys: (keyof typeof MATERIAL_DEFAULTS & MaterialPath)[]) => keys.some((k) => animated.has(k) || JSON.stringify(v[k]) !== JSON.stringify(d[k]));
  material
    .setName(v.name)
    .setBaseColorFactor([v.baseColor[0], v.baseColor[1], v.baseColor[2], v.opacity])
    .setAlphaMode(ALPHA[v.alphaMode])
    .setAlphaCutoff(v.alphaCutoff)
    .setDoubleSided(v.doubleSided)
    .setMetallicFactor(v.metallic)
    .setRoughnessFactor(v.roughness)
    .setEmissiveFactor(mutable(v.emissive));
  extension(material, KHRMaterialsTransmission.EXTENSION_NAME, set('transmission'), () =>
    doc.createExtension(KHRMaterialsTransmission).createTransmission()
  )?.setTransmissionFactor(v.transmission);
  extension(material, KHRMaterialsIOR.EXTENSION_NAME, set('ior'), () => doc.createExtension(KHRMaterialsIOR).createIOR())?.setIOR(v.ior);
  extension(
    material,
    KHRMaterialsVolume.EXTENSION_NAME,
    set('thickness', 'attenuationDistance', 'attenuationColor'),
    () => doc.createExtension(KHRMaterialsVolume).createVolume()
  )
    ?.setThicknessFactor(v.thickness)
    .setAttenuationColor(mutable(v.attenuationColor))
    .setAttenuationDistance(v.attenuationDistance > 0 ? v.attenuationDistance : Infinity);
  extension(material, KHRMaterialsDispersion.EXTENSION_NAME, set('dispersion'), () =>
    doc.createExtension(KHRMaterialsDispersion).createDispersion()
  )?.setDispersion(v.dispersion);
  extension(
    material,
    KHRMaterialsClearcoat.EXTENSION_NAME,
    set('clearcoat', 'clearcoatRoughness'),
    () => doc.createExtension(KHRMaterialsClearcoat).createClearcoat()
  )
    ?.setClearcoatFactor(v.clearcoat)
    .setClearcoatRoughnessFactor(v.clearcoatRoughness);
  extension(
    material,
    KHRMaterialsSheen.EXTENSION_NAME,
    set('sheenColor', 'sheenRoughness'),
    () => doc.createExtension(KHRMaterialsSheen).createSheen()
  )
    ?.setSheenColorFactor(mutable(v.sheenColor))
    .setSheenRoughnessFactor(v.sheenRoughness);
  extension(material, KHRMaterialsSpecular.EXTENSION_NAME, set('specular', 'specularColor'), () =>
    doc.createExtension(KHRMaterialsSpecular).createSpecular()
  )
    ?.setSpecularFactor(v.specular)
    .setSpecularColorFactor(mutable(v.specularColor));
  extension(material, KHRMaterialsAnisotropy.EXTENSION_NAME, set('anisotropy', 'anisotropyRotation'), () =>
    doc.createExtension(KHRMaterialsAnisotropy).createAnisotropy()
  )
    ?.setAnisotropyStrength(v.anisotropy)
    .setAnisotropyRotation(v.anisotropyRotation);
  extension(
    material,
    KHRMaterialsIridescence.EXTENSION_NAME,
    set('iridescence', 'iridescenceIor', 'iridescenceThickness'),
    () => doc.createExtension(KHRMaterialsIridescence).createIridescence()
  )
    ?.setIridescenceFactor(v.iridescence)
    .setIridescenceIOR(v.iridescenceIor)
    .setIridescenceThicknessMaximum(v.iridescenceThickness);
  extension(
    material,
    KHRMaterialsDiffuseTransmission.EXTENSION_NAME,
    set('diffuseTransmission', 'diffuseTransmissionColor'),
    () => doc.createExtension(KHRMaterialsDiffuseTransmission).createDiffuseTransmission()
  )
    ?.setDiffuseTransmissionFactor(v.diffuseTransmission)
    .setDiffuseTransmissionColorFactor(mutable(v.diffuseTransmissionColor));
  extension(
    material,
    KHRMaterialsScatter.EXTENSION_NAME,
    set('scatter', 'scatterColor', 'scatterAnisotropy'),
    () => doc.createExtension(KHRMaterialsScatter).createScatter()
  )
    ?.setStrength(v.scatter)
    .setColor(mutable(v.scatterColor))
    .setAnisotropy(v.scatterAnisotropy);
  extension(material, KHRMaterialsEmissiveStrength.EXTENSION_NAME, set('emissiveStrength'), () =>
    doc.createExtension(KHRMaterialsEmissiveStrength).createEmissiveStrength()
  )?.setEmissiveStrength(v.emissiveStrength);
  if (v.unlit !== (material.getExtension<Unlit>(KHRMaterialsUnlit.EXTENSION_NAME) !== null))
    material.setExtension(KHRMaterialsUnlit.EXTENSION_NAME, v.unlit ? doc.createExtension(KHRMaterialsUnlit).createUnlit() : null);
}

/** What an object holds beside its place, where it differs from what its node says */
function applyObject(doc: Document, node: Node, { light, lens, weights, visible }: SceneObject): void {
  const has = lightOf(node);
  if (has && light && !same(light, readLight(node))) {
    owned(has, (l) => node.setExtension(KHRLightsPunctual.EXTENSION_NAME, l))
      .setColor(mutable(light.color))
      .setIntensity(light.intensity)
      .setRange(light.range > 0 ? light.range : null)
      .setInnerConeAngle(light.innerCone / DEG)
      .setOuterConeAngle(light.outerCone / DEG);
  }
  const camera = node.getCamera();
  if (camera && lens && !same(lens, readLens(node))) {
    const own = owned(camera, (c) => node.setCamera(c)).setZNear(lens.near);
    if (lens.kind === 'perspective') {
      setEndless(doc, own, lens.far === 0);
      own.setYFov(lens.fovY / DEG);
      if (lens.far > 0) own.setZFar(lens.far);
    } else own.setZFar(lens.far).setXMag(lens.halfWidth).setYMag(lens.halfHeight);
  }
  if (!same(weights, weightsOf(node))) node.setWeights([...weights]);
  if (visible !== isVisible(node)) node.setExtension(KHRNodeVisibility.EXTENSION_NAME, doc.createExtension(KHRNodeVisibility).createVisibility().setVisible(visible));
}

/** A camera node's translation and rotation for a camera: it looks down its -Z at the target */
function cameraTRS(camera: Pick<CameraState, 'position' | 'target'>): Pose {
  const toTarget = sub(camera.target, camera.position);
  return { translation: camera.position, rotation: lookQuat(scale(length(toTarget) > 0 ? unit(toTarget) : [0, 0, -1], -1)) };
}

/** The document with its data in one buffer, as GLB holds */
function oneBuffer(doc: Document): Document {
  const root = doc.getRoot();
  const [buffer = doc.createBuffer(), ...others] = root.listBuffers();
  root.listAccessors().forEach((a) => a.setBuffer(buffer));
  others.forEach((b) => b.dispose());
  return doc;
}

/**
 * The scene as one GLB: every asset's objects still in the scene, with the state's values. read: the scene as the file
 * was read (its first asset is the file), of which what the state did not change is written as the file had it;
 * EMPTY_SCENE for a scene that comes from no file
 */
export async function writeScene(state: SceneState, assets: ReadonlyMap<string, Uint8Array>, read: SceneState): Promise<Uint8Array<ArrayBuffer>> {
  return io.writeBinary(await sceneDocument(state, assets, read));
}

/**
 * What was changed in a scene since its file was read, for what puts it into a file this app does not write itself: the
 * scene as it was read and as it is, both as writeScene gives them, but the first without its geometry and pictures,
 * which are most of its bytes: neither is changed in one that was read
 */
export async function writeChanges(state: SceneState, assets: ReadonlyMap<string, Uint8Array>, read: SceneState): Promise<{ was: Uint8Array<ArrayBuffer>; now: Uint8Array<ArrayBuffer> }> {
  const before = await sceneDocument(read, assets, read);
  const root = before.getRoot();
  const moves = new Set(root.listAnimations().flatMap((a) => a.listSamplers()).flatMap((s) => [s.getInput(), s.getOutput()]));
  for (const a of root.listAccessors()) if (!moves.has(a)) a.dispose();
  for (const t of root.listTextures()) t.setImage(NO_PICTURE);
  return { was: await io.writeBinary(before), now: await writeScene(state, assets, read) };
}
const NO_PICTURE = new Uint8Array(1);

/**
 * The scene as a .gltf named `name` ('scene.gltf'): its JSON, laid out to read and edit as text, and the files it
 * names beside it: its data in `<base>.bin`, each image under the name it came with, or `<base>-<n>.<ext>`
 */
export async function writeSceneFiles(state: SceneState, assets: ReadonlyMap<string, Uint8Array>, read: SceneState, name: string): Promise<{ json: string; resources: Record<string, Uint8Array> }> {
  const doc = await sceneDocument(state, assets, read);
  const base = name.replace(/\.gltf$/i, '');
  doc.getRoot().listBuffers()[0]?.setURI(`${base}.bin`);
  doc.getRoot().listTextures().forEach((t, i) => {
    if (!t.getURI()) t.setURI(`${base}-${i}.${ImageUtils.mimeTypeToExtension(t.getMimeType()) || 'png'}`);
  });
  const { json, resources } = await io.writeJSON(doc);
  return { json: `${JSON.stringify(json, null, 2)}\n`, resources };
}

/** What the file said, with what changed since it was read */
const patched = (said: unknown, was: object, now: object): Record<string, unknown> => ({
  ...fieldsOf(said),
  ...Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, Reflect.get(was, k))))
});

/** A vector turned by a unit quaternion's inverse */
function turnedBack(q: readonly number[], v: Vec3): Vec3 {
  const [x = 0, y = 0, z = 0, w = 1] = q;
  const axis: Vec3 = [-x, -y, -z];
  const t = scale(cross(axis, v), 2);
  return add(add(v, scale(t, w)), cross(axis, t));
}

/** Two rotations as one, the first undone: a⁻¹ × b */
function rotationFrom(a: readonly number[], b: readonly number[]): Quat {
  const [x = 0, y = 0, z = 0, w = 1] = a;
  const [bx = 0, by = 0, bz = 0, bw = 1] = b;
  return [w * bx - x * bw - y * bz + z * by, w * by + x * bz - y * bw - z * bx, w * bz - x * by + y * bx - z * bw, w * bw + x * bx + y * by + z * bz];
}

interface Pose {
  translation: Vec3;
  rotation: Quat;
}

/** A place in the world as the node's own translation and rotation, under the nodes it hangs from */
function localPose(node: Node, world: Pose): { translation: [number, number, number]; rotation: [number, number, number, number] } {
  const above: Node[] = [];
  for (let p = node.getParentNode(); p; p = p.getParentNode()) above.unshift(p);
  let { translation, rotation } = world;
  for (const p of above) {
    const s = p.getScale();
    const back = turnedBack(p.getRotation(), sub(translation, p.getTranslation()));
    translation = [back[0] / (s[0] || 1), back[1] / (s[1] || 1), back[2] / (s[2] || 1)];
    rotation = rotationFrom(p.getRotation(), rotation);
  }
  return { translation: mutable(translation), rotation: mutable4(rotation) };
}

const worldPose = (node: Node): Pose => ({ translation: node.getWorldTranslation(), rotation: node.getWorldRotation() });

/** The part a node holds (its camera, its light), to change: a copy of its own where other nodes hold the same one */
function owned<P extends Property>(part: P, hold: (part: P) => unknown): P {
  if (part.listParents().filter((p) => p instanceof Node).length < 2) return part;
  const own = part.clone();
  hold(own);
  return own;
}

async function sceneDocument(state: SceneState, assets: ReadonlyMap<string, Uint8Array>, read: SceneState): Promise<Document> {
  const doc = new Document().setLogger(silent);
  const root = doc.getRoot();
  const nodes = new Map<string, Node>();
  const materials = new Map<string, Material>();
  /** The file's own scene and animations */
  let own: Scene | undefined;
  /** Its nodes outside that scene, and what it holds unused */
  const spare = new Set<Property>();
  const ownAnimations = new Set<Animation>();
  for (const asset of state.assets) {
    const bytes = assets.get(asset);
    if (!bytes) throw new Error(`The model ${asset} is missing`);
    const source = await io.readBinary(bytes);
    const before = new Set(root.listAnimations());
    const counterpart = copyInto(doc, source);
    source.getRoot().listNodes().forEach((n, i) => {
      const copy = counterpart.get(n);
      if (copy instanceof Node) nodes.set(`${asset}/n${i}`, copy);
    });
    source.getRoot().listMaterials().forEach((m, i) => {
      const copy = counterpart.get(m);
      if (copy instanceof Material) materials.set(`${asset}/m${i}`, copy);
    });
    if (asset !== read.assets[0]) continue;
    const from = mainScene(source);
    const copy = from && counterpart.get(from);
    if (copy instanceof Scene) own = copy;
    const inScene = new Set<Node>();
    own?.traverse((n) => inScene.add(n));
    root.listNodes().forEach((n) => !inScene.has(n) && spare.add(n));
    for (const p of counterpart.values()) if (p !== root && !(p instanceof Node) && p.listParents().every((q) => q === root)) spare.add(p);
    root.listScenes().forEach((s) => spare.add(s));
    for (const extension of source.getRoot().listExtensions()) {
      const part = counterpart.get(extension);
      if (part instanceof ExtensionProperty) root.setExtension(part.extensionName, part);
    }
    root.listAnimations().forEach((a) => !before.has(a) && ownAnimations.add(a));
    root.setExtras(source.getRoot().getExtras());
    Object.assign(root.getAsset(), source.getRoot().getAsset());
  }
  const scene = own ?? doc.createScene('Scene');
  root.setDefaultScene(scene);
  // The other assets' scenes, cameras and suns give way to the file's
  root.listScenes().forEach((s) => s !== scene && !spare.has(s) && s.dispose());

  const live = reachable(state).flatMap((id) => {
    const node = nodes.get(id);
    const object = state.objects[id];
    return node && object ? [{ node, object }] : [];
  });
  const keep = new Set(live.map((l) => l.node));
  /** The node an object is written as, if it is in the scene */
  const written = (id: string): Node | undefined => {
    const node = nodes.get(id);
    return node && keep.has(node) ? node : undefined;
  };

  // The file's camera and sun stay where they are among its nodes
  const { camera, sun } = state;
  let { camera: cameraNode, sun: sunNode } = settingNodes(own);
  const settings = [cameraNode, sunNode].flatMap((node) => (node ? [{ node, was: worldPose(node) }] : []));
  const fixed = new Set(settings.map((s) => s.node));
  const held = new Map([scene, ...keep, ...fixed].map((n) => [n, n.listChildren()]));
  /** An object's children (or the scene's) in the file's order, those new to it after them */
  const place = (parent: Scene | Node, ids: readonly string[]) => {
    const now = new Set(ids.flatMap((id) => written(id) ?? []));
    const before = held.get(parent) ?? [];
    for (const n of [...before.filter((n) => now.has(n) || fixed.has(n)), ...[...now].filter((n) => !before.includes(n))]) parent.addChild(n);
  };
  for (const [parent, children] of held) children.forEach((c) => parent.removeChild(c));
  for (const { node, object } of live) {
    node.setTranslation(mutable(object.translation)).setRotation(mutable4(object.rotation)).setScale(mutable(object.scale));
    applyObject(doc, node, object);
    place(node, object.children);
  }
  /** The objects at the top fixed to the camera, to the sun, or to neither */
  const top = (what: SceneObject['fixedTo']) => state.roots.filter((id) => state.objects[id]?.fixedTo === what);
  // What was fixed to a sun that is off and has no node is left in the scene
  place(scene, [...top(null), ...(sunNode || sun.on ? [] : top('sun'))]);
  if (cameraNode) place(cameraNode, top('camera'));
  if (sunNode) place(sunNode, top('sun'));
  /** Put first among the scene's nodes, where a reader finds it before any other of its kind */
  const putFirst = (node: Node) => {
    const others = scene.listChildren().filter((n) => n !== node);
    others.forEach((n) => scene.removeChild(n));
    [node, ...others].forEach((n) => scene.addChild(n));
  };
  // Of an object deleted, the camera or sun that hung under it is left
  for (const { node } of [...settings].reverse()) {
    const parent = node.getParentNode();
    if (parent && !keep.has(parent) && !fixed.has(parent)) putFirst(node);
  }
  // What another scene of the file shows stays there
  const elsewhere = new Set<Node>();
  root.listScenes().forEach((s) => s !== scene && s.traverse((n) => elsewhere.add(n)));
  root.listNodes().forEach((n) => {
    if (!keep.has(n) && !fixed.has(n) && !elsewhere.has(n) && !spare.has(n)) n.dispose();
  });
  /** Where the file had it in the world, whatever it hangs under was moved to */
  const stay = (node: Node | undefined) => {
    const was = settings.find((x) => x.node === node)?.was;
    if (!node || !was) return;
    const now = worldPose(node);
    if (!same(now.translation, was.translation) || !same(now.rotation, was.rotation)) {
      const { translation, rotation } = localPose(node, was);
      node.setTranslation(translation).setRotation(rotation);
    }
  };

  // The file's animations stay as written while the state has them as read, all they move is there and what they are
  // written with is as it was (a light taken apart from another's, the other half of a colour and its alpha); else
  // the state's clips take their place, by their names. What they move that is no value of the editor's stays, while it does
  const { clips } = state.animation;
  const worn = new Set(live.flatMap((l) => l.object.materials));
  const elsewhereWorn = new Set([...spare, ...elsewhere].flatMap((n) => (n instanceof Node && !n.isDisposed() ? (n.getMesh()?.listPrimitives() ?? []).map((p) => p.getMaterial()) : [])));
  /** The material an id is written as: one an object wears, or that the file holds elsewhere or unused */
  const writtenMaterial = (id: string): Material | undefined => {
    const material = materials.get(id);
    return material && (worn.has(id) || spare.has(material) || elsewhereWorn.has(material)) ? material : undefined;
  };
  const targets = clips.flatMap((c) => c.tracks.map((t) => t.target));
  const lightsDiffer = () => !same(sun, read.sun) || Object.entries(read.objects).some(([id, was]) => written(id) && !same(state.objects[id]?.light, was.light));
  const stale = (t: TrackTarget): boolean => {
    if ('object' in t) return !written(t.object) || (morphAt(t.path) !== undefined && !same(state.objects[t.object]?.weights, read.objects[t.object]?.weights)) || (t.path.startsWith('light.') && lightsDiffer());
    if ('sun' in t) return lightsDiffer();
    if (!('material' in t)) return false;
    const [now, was] = [state.materials[t.material], read.materials[t.material]];
    return !writtenMaterial(t.material) || ((t.path === 'baseColor' || t.path === 'opacity') && !same([now?.baseColor, now?.opacity], [was?.baseColor, was?.opacity]));
  };
  const animated = !same(state.animation, read.animation) || targets.some(stale);
  const animating = animated && clips.length + root.listAnimations().length > 0 ? await import('./gltf-animation') : null;
  const moves = (s: SceneState, what: 'camera' | 'sun') => s.animation.clips.some((c) => c.tracks.some((t) => what in t.target));
  const [shotMoves, sunMoves] = [moves(state, 'camera') || moves(read, 'camera'), moves(state, 'sun') || moves(read, 'sun')];
  const spoken = new Set<Property>([...Object.keys(state.objects).flatMap((id) => nodes.get(id) ?? []), ...materials.values(), ...(sunNode ? [sunNode] : [])]);
  for (const animation of root.listAnimations()) {
    if (ownAnimations.has(animation) && !animated) continue;
    for (const channel of animation.listChannels()) {
      const node = channel.getTargetNode();
      const path = channel.getTargetPath();
      const held = node
        ? node === sunNode
          ? sunMoves && path === 'rotation'
          : node === cameraNode
            ? shotMoves && path !== 'scale'
            : // Weights of a mesh without morph targets are none of the editor's
              spoken.has(node) && (path !== 'weights' || weightsOf(node).length > 0)
        : animating?.isPointedValue(channel, (of) => spoken.has(of));
      if (held) channel.dispose();
    }
  }

  for (const [id, material] of materials) {
    const values = state.materials[id];
    const moved = new Set(animated ? targets.flatMap((t) => ('material' in t && t.material === id ? [t.path] : [])) : []);
    if (values && writtenMaterial(id) && (moved.size > 0 || (worn.has(id) && !same(values, read.materials[id])))) applyMaterial(doc, material, values, moved);
  }

  const objectNodes = live.map((l) => l.node);
  const moved = !same(camera.position, read.camera.position) || !same(camera.target, read.camera.target);
  stay(cameraNode);
  const made = !cameraNode && (!same(camera, read.camera) || (animated && moves(state, 'camera')) || top('camera').length > 0 || objectNodes.some(cameraOf));
  if (made) {
    cameraNode = doc.createNode('Camera').setCamera(doc.createCamera('Camera').setType('perspective').setZNear(0.01).setZFar(1000));
    putFirst(cameraNode);
    writeCamera(cameraNode, state, null, true);
    place(cameraNode, top('camera'));
  } else if (cameraNode) writeCamera(cameraNode, state, read, moved);

  stay(sunNode);
  if (!sunNode && sun.on && (!same(sun, read.sun) || (animated && moves(state, 'sun')) || top('sun').length > 0 || objectNodes.some(sunOf))) {
    const light = doc.createExtension(KHRLightsPunctual).createLight('Sun').setType('directional');
    sunNode = doc.createNode('Sun').setExtension(KHRLightsPunctual.EXTENSION_NAME, light);
    putFirst(sunNode);
    if (made && cameraNode) putFirst(cameraNode);
    writeSun(sunNode, sun, null);
    place(sunNode, top('sun'));
  } else if (sunNode && sun.on) writeSun(sunNode, sun, read.sun);
  else if (sunNode) {
    // Off, it is no light; its node stays only for what else it holds
    if (sunNode.getMesh() || sunNode.listChildren().length > 0) sunNode.setExtension(KHRLightsPunctual.EXTENSION_NAME, null);
    else sunNode.dispose();
  }

  const extras: Record<string, unknown> = { ...scene.getExtras() };
  if (animated) {
    const camera = cameraNode;
    const shown =
      animating && clips.length > 0
        ? animating.writeAnimation(doc, state, {
            nodeOf: written,
            materialOf: writtenMaterial,
            own: [...ownAnimations],
            unplayed: fieldsOf(extras.animation).unplayed,
            ...(camera ? { camera: { node: camera, trs: (c) => localPose(camera, cameraTRS(c)) } } : {}),
            ...(sunNode && sun.on ? { sun: { node: sunNode, rotation: sunRotation(sunNode) } } : {})
          })
        : { fps: state.animation.fps, active: 0, unplayed: [] };
    const { unplayed, ...settings } = shown;
    const { unplayed: _, ...was } = fieldsOf(extras.animation);
    const said = { ...patched(was, read.animation, settings), ...(unplayed.length > 0 ? { unplayed } : {}) };
    if (Object.keys(said).length > 0) extras.animation = said;
    else delete extras.animation;
  }
  if (sun.on) delete extras.sun;
  else if (!same(sun, read.sun)) {
    const { on: _, ...off } = sun;
    extras.sun = { ...fieldsOf(extras.sun), ...off };
  }
  if (!same(state.environment, read.environment)) extras.environment = { ...state.environment };
  if (!same(state.background, read.background)) extras.background = { ...state.background };
  if (!same(state.render, read.render)) {
    const said = patched(extras.render, read.render, state.render);
    // Left to the scene's light, the exposure is not said
    if (state.render.exposure === null) delete said.exposure;
    extras.render = said;
  }
  scene.setExtras(extras);
  root.listAnimations().forEach(dropPointless);
  dropUnused(doc, spare);
  oneBuffer(doc);

  // The node's index as written: the root's list is the file's
  const lens = cameraNode?.getCamera();
  if (lens && (camera.focusOn !== null || read.camera.focusOn !== null)) {
    const { focusOn: _, ...rest } = lens.getExtras();
    const focused = camera.focusOn === null ? undefined : written(camera.focusOn);
    lens.setExtras(focused ? { ...rest, focusOn: root.listNodes().indexOf(focused) } : rest);
  }
  return doc;
}

/** The state's camera on its node: what changed since it was read (all of it, for one not read). moved: it stands or looks elsewhere */
function writeCamera(node: Node, { camera, render }: SceneState, read: SceneState | null, moved: boolean): void {
  if (moved) {
    const { translation, rotation } = localPose(node, cameraTRS(camera));
    node.setTranslation(translation).setRotation(rotation);
  }
  const { fStop, focusDistance, target, focusOn, fovY } = camera;
  const was = read?.camera;
  const turned = !was || !same(fovY, was.fovY);
  const sized = !read || render.width / render.height !== read.render.width / read.render.height;
  // The target and the distances are read by one another, so they are written together
  const focused = moved || !was || !same([fStop, focusDistance], [was.fStop, was.focusDistance]);
  const followed = !!was && focusOn !== was.focusOn;
  const lens = node.getCamera();
  if (!lens || !(turned || sized || focused || followed)) return;
  const own = owned(lens, (c) => node.setCamera(c));
  if (turned) own.setYFov(fovY / DEG);
  if (sized) own.setAspectRatio(render.width / render.height);
  if (focused) own.setExtras({ ...own.getExtras(), fStop, focusDistance, target: [...target] });
}

/** The rotation of the sun's node for a sun */
const sunRotation = (node: Node) => (sun: SunState) => localPose(node, { translation: [0, 0, 0], rotation: lookQuat(sunDirection(sun)) }).rotation;

/** The state's sun on its node: what changed since it was read (all of it, for one not read) */
function writeSun(node: Node, sun: SunState, was: SunState | null): void {
  if (!was || !same([sun.azimuth, sun.elevation], [was.azimuth, was.elevation])) node.setRotation(sunRotation(node)(sun));
  const light = node.getExtension<Light>(KHRLightsPunctual.EXTENSION_NAME);
  if (!light || (was && same({ ...sun, azimuth: 0, elevation: 0 }, { ...was, azimuth: 0, elevation: 0 }))) return;
  const own = owned(light, (l) => node.setExtension(KHRLightsPunctual.EXTENSION_NAME, l));
  own.setIntensity(sun.intensity).setColor(mutable(sun.color));
  if (!was || !same(sun.angularDiameter, was.angularDiameter)) own.setExtras({ ...own.getExtras(), angularDiameter: sun.angularDiameter });
}

// ---- shapes ----

interface Mesh3 {
  position: number[];
  normal: number[];
  uv: number[];
  index: number[];
}

const SPHERE_COLUMNS = 32;
const SPHERE_ROWS = 16;

function shapeMesh(kind: 'plane' | 'box' | 'sphere'): Mesh3 {
  const mesh: Mesh3 = { position: [], normal: [], uv: [], index: [] };
  const quad = (corners: Vec3[], n: Vec3) => {
    const first = mesh.position.length / 3;
    corners.forEach((c, k) => {
      mesh.position.push(...c);
      mesh.normal.push(...n);
      mesh.uv.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 0 : 1);
    });
    mesh.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  };
  if (kind === 'plane') {
    quad([[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 0, -0.5], [-0.5, 0, -0.5]], [0, 1, 0]);
  } else if (kind === 'box') {
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [1, -1]) {
        // u × v = the face's normal, so the corners run counter-clockwise seen from outside
        const e = (k: number): Vec3 => (k % 3 === 0 ? [1, 0, 0] : k % 3 === 1 ? [0, 1, 0] : [0, 0, 1]);
        const n = scale(e(axis), sign);
        const u = e(sign > 0 ? axis + 1 : axis + 2);
        const v = e(sign > 0 ? axis + 2 : axis + 1);
        const at = (a: number, b: number): Vec3 => add(add(scale(n, 0.5), scale(u, a * 0.5)), add(scale(v, b * 0.5), [0, 0.5, 0]));
        quad([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], n);
      }
    }
  } else {
    for (let i = 0; i <= SPHERE_ROWS; i++) {
      const theta = (i / SPHERE_ROWS) * Math.PI;
      for (let j = 0; j <= SPHERE_COLUMNS; j++) {
        const phi = (j / SPHERE_COLUMNS) * 2 * Math.PI;
        const n: Vec3 = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
        mesh.position.push(n[0] * 0.5, n[1] * 0.5 + 0.5, n[2] * 0.5);
        mesh.normal.push(...n);
        mesh.uv.push(j / SPHERE_COLUMNS, i / SPHERE_ROWS);
      }
    }
    for (let i = 0; i < SPHERE_ROWS; i++) {
      for (let j = 0; j < SPHERE_COLUMNS; j++) {
        const a = i * (SPHERE_COLUMNS + 1) + j;
        const b = a + SPHERE_COLUMNS + 1;
        mesh.index.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  return mesh;
}

/** A simple shape as a model of its own (GLB bytes), for the user to place */
export async function makeShape(kind: 'plane' | 'box' | 'sphere'): Promise<Uint8Array> {
  const name = kind === 'plane' ? 'Plane' : kind === 'box' ? 'Box' : 'Sphere';
  const { position, normal, uv, index } = shapeMesh(kind);
  const doc = new Document().setLogger(silent);
  const buffer = doc.createBuffer();
  const accessor = (type: 'VEC3' | 'VEC2', array: Float32Array<ArrayBuffer>) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', new Float32Array(position)))
    .setAttribute('NORMAL', accessor('VEC3', new Float32Array(normal)))
    .setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array(uv)))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(index)).setBuffer(buffer))
    .setMaterial(doc.createMaterial(name).setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(0.5));
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(primitive));
  doc.getRoot().setDefaultScene(doc.createScene('Scene').addChild(node));
  return io.writeBinary(doc);
}
