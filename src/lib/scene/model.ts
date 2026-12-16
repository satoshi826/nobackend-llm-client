// A scene as the scene editor edits it: plain values only, never changed in place (an edit makes a new SceneState),
// so undo keeps old states and every view compares by identity. Nothing here knows how the scene is drawn: the
// preview and the path tracer each read a SceneState and the models' geometry (the assets) their own way.
//
// The geometry, the textures and everything else of a model that the editor does not change stay in its asset: the
// model's bytes as a GLB (gltf.ts). An object and a material name their place in an asset by their ids:
// `${asset}/n${index}` for the node at that index of the asset's nodes, `${asset}/m${index}` for a material.
//
// Units are glTF's: metres, +Y up, angles in the editor in degrees, colours linear sRGB.

export type Vec3 = readonly [number, number, number];
/** A rotation as a unit quaternion x, y, z, w (glTF's) */
export type Quat = readonly [number, number, number, number];

export interface SceneObject {
  name: string;
  /** The object it hangs under in its model, null at the top */
  parent: string | null;
  children: readonly string[];
  /** Where it is relative to its parent */
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
  /** The materials of its own mesh (not of its children's) */
  materials: readonly string[];
  /** Whether it holds a mesh (not only a group of others, or a lamp) */
  mesh: boolean;
}

/**
 * The values of a glTF material the editor changes (pbrMetallicRoughness and the KHR_materials_* extensions it
 * names). Each multiplies the material's texture for it, where it has one, as in glTF.
 */
export interface MaterialValues {
  name: string;
  baseColor: Vec3;
  metallic: number;
  roughness: number;
  /** KHR_materials_transmission: how much light goes through (glass) */
  transmission: number;
  /** KHR_materials_ior */
  ior: number;
  /** KHR_materials_volume: 0 for a thin wall; above 0 the mesh bounds a solid, and light bends going in */
  thickness: number;
  /** The colour white light has left after attenuationDistance inside the solid; distance 0: it takes nothing */
  attenuationColor: Vec3;
  attenuationDistance: number;
  /** KHR_materials_dispersion: 20 over the Abbe number (0: none) */
  dispersion: number;
  /** KHR_materials_clearcoat */
  clearcoat: number;
  clearcoatRoughness: number;
  /** KHR_materials_sheen (black: none) */
  sheenColor: Vec3;
  sheenRoughness: number;
  /** KHR_materials_specular: how much the dielectric reflects, as a share of what its index gives, and in what colour */
  specular: number;
  specularColor: Vec3;
  /**
   * KHR_materials_anisotropy: 0 to 1, how far highlights are drawn out along one direction (brushed metal, brushed
   * across it); that direction's angle from the texture's u, in radians
   */
  anisotropy: number;
  anisotropyRotation: number;
  /** KHR_materials_iridescence: how much of a thin film there is (0: none), the film's index, and its thickness in nm */
  iridescence: number;
  iridescenceIor: number;
  iridescenceThickness: number;
  /** KHR_materials_diffuse_transmission: the share of the diffuse light that leaves on the far side (wax, leaves), and its colour */
  diffuseTransmission: number;
  diffuseTransmissionColor: Vec3;
  /**
   * KHR_materials_scatter (a draft): glass that scatters light inside (jade, milk), 0 to 1 (0: none); the colour
   * seen after many scatterings; which way it scatters, -1 (back) to 1 (on)
   */
  scatter: number;
  scatterColor: Vec3;
  scatterAnisotropy: number;
  /** emissiveFactor, and KHR_materials_emissive_strength */
  emissive: Vec3;
  emissiveStrength: number;
}

export interface CameraState {
  position: Vec3;
  /** The point the camera looks at and turns around */
  target: Vec3;
  /** Vertical field of view, in degrees */
  fovY: number;
  /** The lens' f-number on a full-frame (36 × 24 mm) sensor; 0: no depth of field, everything sharp */
  fStop: number;
  /** The distance from the camera, along its view, of the plane kept sharp, in metres */
  focusDistance: number;
}

export interface SunState {
  on: boolean;
  /** Where the sun is: degrees around +Y from +Z towards +X, and degrees above the horizon */
  azimuth: number;
  elevation: number;
  /** How wide the sun's disc looks, in degrees (the real sun: 0.53); wider casts softer shadows */
  angularDiameter: number;
  /** What arrives on a surface facing it (glTF's lux) */
  intensity: number;
  color: Vec3;
}

export const ENVIRONMENTS = ['sky', 'studio', 'image'] as const;
/** sky: a clear day's sky; studio: an even grey room, lighter above; image: an HDR picture of the surroundings */
export type EnvironmentType = (typeof ENVIRONMENTS)[number];

export interface EnvironmentState {
  type: EnvironmentType;
  /** The picture's file name, for type 'image' */
  image?: string;
  /** What the environment's light is multiplied by */
  intensity: number;
  /** Degrees around +Y */
  rotation: number;
}

export type BackgroundState = { type: 'environment' } | { type: 'color'; color: Vec3 };

export const TONE_MAPPINGS = ['neutral', 'agx', 'aces'] as const;
/** How light is turned into the picture's colours: Khronos PBR Neutral, AgX, ACES filmic (three.js's formulas) */
export type ToneMapping = (typeof TONE_MAPPINGS)[number];

export interface RenderSettings {
  width: number;
  height: number;
  /** Samples for each pixel */
  samples: number;
  /** The most surfaces a path scatters at */
  bounces: number;
  /** Exposure in stops: light is multiplied by 2^exposure before tone mapping */
  exposure: number;
  toneMapping: ToneMapping;
}

export interface SceneState {
  /** The assets the objects come from, in the order they were added */
  assets: readonly string[];
  objects: Readonly<Record<string, SceneObject>>;
  /** The objects at the top of the scene; an object not reached from these is not in the scene (deleted) */
  roots: readonly string[];
  materials: Readonly<Record<string, MaterialValues>>;
  camera: CameraState;
  sun: SunState;
  environment: EnvironmentState;
  background: BackgroundState;
  render: RenderSettings;
}

export const DEFAULT_SUN: SunState = { on: true, azimuth: 35, elevation: 40, angularDiameter: 0.53, intensity: 3, color: [1, 0.96, 0.9] };
export const DEFAULT_ENVIRONMENT: EnvironmentState = { type: 'sky', intensity: 1, rotation: 0 };
export const DEFAULT_RENDER: RenderSettings = { width: 1280, height: 960, samples: 256, bounces: 12, exposure: 0, toneMapping: 'neutral' };
/** The range of each render setting, [least, most]; whole numbers but for the exposure */
export const RENDER_RANGES = { side: [16, 4096], samples: [1, 65536], bounces: [1, 64], exposure: [-5, 5] } as const;
export const DEFAULT_CAMERA: CameraState = { position: [1.6, 1.2, 2.4], target: [0, 0.4, 0], fovY: 35, fStop: 0, focusDistance: 3 };

export const EMPTY_SCENE: SceneState = {
  assets: [],
  objects: {},
  roots: [],
  materials: {},
  camera: DEFAULT_CAMERA,
  sun: DEFAULT_SUN,
  environment: DEFAULT_ENVIRONMENT,
  background: { type: 'environment' },
  render: DEFAULT_RENDER
};

/** The objects in the scene: those reached from its roots, each before its children */
export function reachable(state: SceneState): string[] {
  const out: string[] = [];
  const visit = (id: string) => {
    const object = state.objects[id];
    if (!object) return;
    out.push(id);
    object.children.forEach(visit);
  };
  state.roots.forEach(visit);
  return out;
}

/** The materials of an object and of everything under it, each once */
export function materialsUnder(state: SceneState, id: string): string[] {
  const out = new Set<string>();
  const visit = (at: string) => {
    const object = state.objects[at];
    if (!object) return;
    object.materials.forEach((m) => out.add(m));
    object.children.forEach(visit);
  };
  visit(id);
  return [...out];
}

/** The scene without an object: taken from its parent's children or from the roots (it stays in `objects` for undo) */
export function withoutObject(state: SceneState, id: string): SceneState {
  const object = state.objects[id];
  if (!object) return state;
  const parent = object.parent === null ? undefined : state.objects[object.parent];
  if (!parent) return { ...state, roots: state.roots.filter((r) => r !== id) };
  return { ...state, objects: { ...state.objects, [object.parent ?? '']: { ...parent, children: parent.children.filter((c) => c !== id) } } };
}

/** The asset an id belongs to */
export const assetOf = (id: string): string => id.slice(0, id.lastIndexOf('/'));

/** Direction towards the sun, from its azimuth and elevation */
export function sunDirection(sun: Pick<SunState, 'azimuth' | 'elevation'>): Vec3 {
  const a = (sun.azimuth * Math.PI) / 180;
  const e = (sun.elevation * Math.PI) / 180;
  return [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
}

/** Height of a full-frame sensor, in metres: the f-number is read against it */
const SENSOR_HEIGHT = 0.024;

/** The radius of the lens' opening, in metres, for the camera's field of view and f-number (0: none) */
export function lensRadius(camera: Pick<CameraState, 'fovY' | 'fStop'>): number {
  if (!(camera.fStop > 0)) return 0;
  const focalLength = SENSOR_HEIGHT / 2 / Math.tan((camera.fovY * Math.PI) / 360);
  return focalLength / (2 * camera.fStop);
}

/** The focal length in millimetres on a full-frame sensor, for a vertical field of view */
export const focalLength = (fovY: number): number => (SENSOR_HEIGHT * 1000) / 2 / Math.tan((fovY * Math.PI) / 360);
