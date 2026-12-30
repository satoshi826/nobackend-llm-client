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

/** Something the file sets that the editor shows and does not change: its name as the file has it, and its value as text */
export interface Fact {
  name: string;
  value: string;
}

export const LIGHT_KINDS = ['point', 'spot', 'directional'] as const;
/** A light on an object (KHR_lights_punctual): it shines from the object's place, down its -Z */
export interface LightValues {
  kind: (typeof LIGHT_KINDS)[number];
  color: Vec3;
  /** Candela for a point or a spot, lux for a directional light */
  intensity: number;
  /** Metres from it at which its light ends; 0: nowhere */
  range: number;
  /** A spot's cone, in degrees from its axis: whole up to `innerCone`, none past `outerCone` */
  innerCone: number;
  outerCone: number;
}

/** The lens of a camera on an object (not the shot's camera) */
export type LensValues =
  | { kind: 'perspective'; /** Vertical, in degrees */ fovY: number; near: number; /** 0: no end */ far: number }
  | { kind: 'orthographic'; /** Half the width and the height of what it sees, in metres */ halfWidth: number; halfHeight: number; near: number; far: number };

/** What moves an object's mesh as a skeleton does */
export interface SkinFact {
  name: string;
  /** The objects that are its joints, by id (by name, one that is no object of the editor) */
  joints: readonly string[];
}

/** What an object's own mesh is made of */
export interface GeometryFact {
  /** The mesh's own name ('' for none) */
  name: string;
  vertices: number;
  triangles: number;
  /** The kinds of its parts that are not triangles */
  lines: boolean;
  points: boolean;
  uvSets: number;
  colors: boolean;
  /** How often it is drawn (EXT_mesh_gpu_instancing); 0: once, as an object is */
  instances: number;
}

export interface SceneObject {
  name: string;
  /** The object it hangs under in its model, null at the top */
  parent: string | null;
  /** For one at the top (among the roots): what it is fixed to instead of the scene, the shot's camera or the sun, and is placed relative to */
  fixedTo: 'camera' | 'sun' | null;
  children: readonly string[];
  /** Where it is relative to its parent, or to what it is fixed to */
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
  /** The materials of its own mesh (not of its children's) */
  materials: readonly string[];
  /** Whether it holds a mesh (not only a group of others, or a lamp) */
  mesh: boolean;
  /** Whether it is drawn, with all under it (KHR_node_visibility) */
  visible: boolean;
  light: LightValues | null;
  lens: LensValues | null;
  /** How much of each morph target its mesh has (glTF's weights), and the targets' names */
  weights: readonly number[];
  morphs: readonly string[];
  skin: SkinFact | null;
  geometry: GeometryFact | null;
  /** What else the file sets on it, its mesh, light, camera or skin */
  facts: readonly Fact[];
}

/** An object with nothing but its place */
export const PLAIN_OBJECT: SceneObject = {
  name: '',
  parent: null,
  fixedTo: null,
  children: [],
  translation: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  materials: [],
  mesh: false,
  visible: true,
  light: null,
  lens: null,
  weights: [],
  morphs: [],
  skin: null,
  geometry: null,
  facts: []
};

export const ALPHA_MODES = ['opaque', 'mask', 'blend'] as const;
/** What the opacity does: nothing; cut out where it is under the cutoff; the share of the surface that is there */
export type AlphaMode = (typeof ALPHA_MODES)[number];

/** A picture laid on a material, which the editor shows and does not change */
export interface TextureFact {
  /** Which value it is for, as the file names it ('baseColorTexture') */
  slot: string;
  name: string;
  /** Of the picture: '1024 × 512' ('' where it cannot be told), its type, its bytes and a sum of them */
  size: string;
  type: string;
  bytes: number;
  sum: number;
  /** The set of uvs it is laid by, and where it is laid (KHR_texture_transform; rotation in degrees) */
  uv: number;
  offset: readonly [number, number];
  rotation: number;
  scale: readonly [number, number];
  /** What the values read from it are multiplied by (a normal map's scale, an occlusion map's strength) */
  strength: number;
  /** Past its edges, across and down */
  wrap: readonly [TextureWrap, TextureWrap];
  /** Drawn as squares when seen close (NEAREST) */
  pixelated: boolean;
}
export type TextureWrap = 'repeat' | 'mirror' | 'clamp';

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
  /** The base colour's alpha, what it does (alphaMode), and, for 'mask', the least that is drawn */
  opacity: number;
  alphaMode: AlphaMode;
  alphaCutoff: number;
  /** Seen from behind too */
  doubleSided: boolean;
  /** KHR_materials_unlit: its colour as it is, whatever the light */
  unlit: boolean;
  /** Shown, not changed here */
  textures: readonly TextureFact[];
  facts: readonly Fact[];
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
  /**
   * The object the focus follows: the plane kept sharp goes through the middle of its box, worked out wherever it
   * and the camera are (each frame of an animation); null: focusDistance holds
   */
  focusOn: string | null;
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

/** Those the editor offers. sky: a clear day's sky; studio: an even grey room, lighter above; image: an HDR picture of the surroundings */
export const ENVIRONMENTS = ['sky', 'studio', 'image'] as const;
/** color: one colour all around, which a file may say (a .blend's world of one colour is this) */
export type EnvironmentType = (typeof ENVIRONMENTS)[number] | 'color';

export interface EnvironmentState {
  type: EnvironmentType;
  /** The picture's file name, for type 'image' */
  image?: string;
  /** The light from every direction (linear), for type 'color'; white without it */
  color?: Vec3;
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
  /** Exposure in stops: light is multiplied by 2^exposure before tone mapping. null: what the scene's light asks for (exposureOf) */
  exposure: number | null;
  /**
   * Said by a file whose light is not this app's (a .blend) and that sets no exposure: the stops that suit its light. A
   * view takes them (exposureOf); a picture made of the file keeps the file's own exposure, 0 (madeExposureOf)
   */
  suited?: number;
  toneMapping: ToneMapping;
}

/** The values of an object's node a track animates (a glTF channel's path) */
export const NODE_PATHS = ['translation', 'rotation', 'scale'] as const;
export type NodePath = (typeof NODE_PATHS)[number];
/** An object's light's (LightValues) */
export const LIGHT_PATHS = ['color', 'intensity', 'range', 'innerCone', 'outerCone'] as const;
export type LightPath = (typeof LIGHT_PATHS)[number];
/** How much of one of its morph targets, by the target's place */
export type MorphPath = `morph.${number}`;
export const morphPath = (i: number): MorphPath => `morph.${i}`;
/** The place of the morph target a path names; undefined for another path */
export const morphAt = (path: string): number | undefined => (path.startsWith('morph.') ? Number(path.slice('morph.'.length)) : undefined);
export type ObjectPath = NodePath | MorphPath | `light.${LightPath}`;
/** A material's (MaterialValues) */
export const MATERIAL_PATHS = [
  'baseColor', 'metallic', 'roughness', 'transmission', 'ior', 'thickness', 'attenuationColor', 'attenuationDistance', 'dispersion', 'clearcoat', 'clearcoatRoughness', 'sheenColor', 'sheenRoughness',
  'specular', 'specularColor', 'anisotropy', 'anisotropyRotation', 'iridescence', 'iridescenceIor', 'iridescenceThickness', 'diffuseTransmission', 'diffuseTransmissionColor',
  'scatter', 'scatterColor', 'scatterAnisotropy', 'emissive', 'emissiveStrength', 'opacity', 'alphaCutoff'
] as const satisfies (keyof MaterialValues)[];
/** Where one of its textures is laid, and its strength (TextureFact), by the texture's slot: 'baseColorTexture.offset' */
export const TEXTURE_VALUES = ['offset', 'rotation', 'scale', 'strength'] as const;
export type TextureValue = (typeof TEXTURE_VALUES)[number];
export type MaterialPath = (typeof MATERIAL_PATHS)[number] | `${string}.${TextureValue}`;
/** The sun's */
export const SUN_PATHS = ['azimuth', 'elevation', 'angularDiameter', 'intensity', 'color'] as const;
export type SunPath = (typeof SUN_PATHS)[number];
/** The shot camera's values a track animates */
export const CAMERA_PATHS = ['position', 'target', 'fovY', 'fStop', 'focusDistance'] as const;
export type CameraPath = (typeof CAMERA_PATHS)[number];

/** What a track animates: a value of an object, a material, the shot's camera or the sun */
export type TrackTarget = { object: string; path: ObjectPath } | { material: string; path: MaterialPath } | { camera: CameraPath } | { sun: SunPath };

/** The value at a time: a vector (a rotation as a quaternion), or one number in a list of one */
export interface Key {
  /** Seconds from the clip's start */
  time: number;
  value: readonly number[];
  /** How it goes on to the next key */
  ease: Ease;
  /** Where a spline of the file's own comes to the key and leaves it: the tangents (glTF's CUBICSPLINE), in the value's units per second */
  tangents?: { in: readonly number[]; out: readonly number[] };
}

/** The ways from a key to the next to choose from: straight (a rotation by the shortest turn), held, starting slowly, ending slowly, both */
export const EASES = ['linear', 'step', 'in', 'out', 'inOut'] as const;
/** One of them, or a curve a file brings that is none of them, by the tangents at its two ends */
export type Ease = (typeof EASES)[number] | 'spline';

export interface Track {
  target: TrackTarget;
  /** In time order, no two at one time */
  keys: readonly Key[];
}

/** The ways a track goes between its keys, each once (the last key goes nowhere yet) */
export const easesOf = ({ keys }: Track): Ease[] => [...new Set((keys.length > 1 ? keys.slice(0, -1) : keys).map((k) => k.ease))];

/** A track of the file's for something the editor does not animate: shown, and kept as it is */
export interface OtherTrack {
  /** Whose value it is, and which, as the file names it */
  of: string;
  path: string;
  interpolation: Extract<Ease, 'linear' | 'step' | 'spline'>;
  times: readonly number[];
}

/** One of the clips, by its place, or all of them as one */
export type Shown = number | 'all';

/** One animation (a glTF animation): its tracks over its length */
export interface Clip {
  name: string;
  /** Seconds; the timeline runs from 0 to here */
  length: number;
  tracks: readonly Track[];
  others: readonly OtherTrack[];
}

export interface AnimationState {
  /** Frames a second: keys made in the editor sit on frames */
  fps: number;
  clips: readonly Clip[];
  /** The clip shown and edited (an index into clips), or all as one (clips.ts) */
  active: Shown;
}

export const EMPTY_ANIMATION: AnimationState = { fps: 24, clips: [], active: 0 };

export const FILE_THINGS = ['material', 'mesh', 'camera', 'light', 'skin', 'texture', 'node'] as const;
/** What the file sets that belongs to no object or material of the scene; shown, and kept as it is */
export interface FileFacts {
  /** The file's scenes but the one edited, each with the names of what stands in it */
  scenes: readonly { name: string; nodes: readonly string[] }[];
  /** What the file holds and nothing uses */
  unused: readonly { kind: (typeof FILE_THINGS)[number]; name: string }[];
  /** Of the shot's camera and of the sun: what the editor has no value for */
  camera: readonly Fact[];
  sun: readonly Fact[];
  /** Of the file as a whole, its scene and its clips */
  facts: readonly Fact[];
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
  animation: AnimationState;
  file: FileFacts;
}

export const DEFAULT_SUN: SunState = { on: true, azimuth: 35, elevation: 40, angularDiameter: 0.53, intensity: 3, color: [1, 0.96, 0.9] };
export const DEFAULT_ENVIRONMENT: EnvironmentState = { type: 'sky', intensity: 1, rotation: 0 };
export const DEFAULT_RENDER: RenderSettings = { width: 1280, height: 960, samples: 64, bounces: 12, exposure: null, toneMapping: 'neutral' };
/** The range of each render setting, [least, most]; whole numbers but for the exposure */
export const RENDER_RANGES = { side: [16, 4096], samples: [1, 65536], bounces: [1, 64], exposure: [-5, 5] } as const;
export const DEFAULT_CAMERA: CameraState = { position: [1.6, 1.2, 2.4], target: [0, 0.4, 0], fovY: 35, fStop: 0, focusDistance: 3, focusOn: null };

/** The sun's heights, in degrees, at and above which the day's exposure is DAY_EXPOSURE, and at and below which it is EVENING_EXPOSURE */
const DAY_HEIGHT = 40;
const EVENING_HEIGHT = 7;
const DAY_EXPOSURE = 0.5;
const EVENING_EXPOSURE = 1;

/**
 * The exposure in stops of a scene that sets none, by its light. Under the day's sky (atmosphere.ts) a camera opens up
 * as the sun goes down: half a stop with the sun high, a whole one with it low, and smoothly with its height between.
 * Any other light (the studio, a picture, lamps alone where the sky gives no light) is shown as it is: 0
 */
function lightExposure({ environment, sun }: Pick<SceneState, 'environment' | 'sun'>): number {
  if (environment.type !== 'sky' || !(sun.intensity > 0) || !(sun.on || environment.intensity > 0)) return 0;
  const low = Math.min(1, Math.max(0, (DAY_HEIGHT - sun.elevation) / (DAY_HEIGHT - EVENING_HEIGHT)));
  return DAY_EXPOSURE + (EVENING_EXPOSURE - DAY_EXPOSURE) * low * low * (3 - 2 * low);
}

/** The exposure a scene is seen with, in stops: the one it sets, or its light's */
export const exposureOf = (state: Pick<SceneState, 'render' | 'environment' | 'sun'>): number => state.render.exposure ?? state.render.suited ?? lightExposure(state);
/** The exposure of a picture made of a scene, in stops: as it is seen, but a file that only says what would suit its light keeps its own, 0 */
export const madeExposureOf = (state: Pick<SceneState, 'render' | 'environment' | 'sun'>): number => (state.render.exposure === null && state.render.suited !== undefined ? 0 : exposureOf(state));

export const EMPTY_SCENE: SceneState = {
  assets: [],
  objects: {},
  roots: [],
  materials: {},
  camera: DEFAULT_CAMERA,
  sun: DEFAULT_SUN,
  environment: DEFAULT_ENVIRONMENT,
  background: { type: 'environment' },
  render: DEFAULT_RENDER,
  animation: EMPTY_ANIMATION,
  file: { scenes: [], unused: [], camera: [], sun: [], facts: [] }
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

/** How far a point is from the camera along its view (straight to it where the camera has no direction) */
export function alongView(camera: Pick<CameraState, 'position' | 'target'>, point: Vec3): number {
  const { position, target } = camera;
  const forward = [target[0] - position[0], target[1] - position[1], target[2] - position[2]];
  const length = Math.hypot(forward[0] ?? 0, forward[1] ?? 0, forward[2] ?? 0);
  const to = [point[0] - position[0], point[1] - position[1], point[2] - position[2]];
  if (length === 0) return Math.hypot(to[0] ?? 0, to[1] ?? 0, to[2] ?? 0);
  return to.reduce((sum, v, i) => sum + (v * (forward[i] ?? 0)) / length, 0);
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
