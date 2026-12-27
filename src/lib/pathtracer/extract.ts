// From a three.js scene to the scene description. Nothing of three.js is imported, not even its types: what is read
// of its objects is written down here, so the path tracer does not depend on a version of it.
//
// Read: meshes (positions, normals, uvs, the colours of vertices, the index, material groups;
// a skinned or morphed mesh as it is posed now; an InstancedMesh's copies and their colours), world matrices, and of a
// material its color, metalness, roughness, emissive color and intensity, specularIntensity and specularColor, ior, clearcoat and its roughness, sheen with its colour and roughness, iridescence with its film's index and thickness, anisotropy and its rotation, dispersion, the volume (thickness, attenuation), alphaTest, opacity and
// the maps for color, normal, roughness and metalness, emission and each of those layers (the clear coat's normal
// map too), and its side; diffuse transmission and scattering as gltf-plugins.ts leaves them in userData; an unlit
// material (MeshBasicMaterial) as a surface that only emits its colour, times its vertices'; point, spot and directional
// lights (a point or spot light's decay is taken as 2, which is three.js's default, and its `radius`, where it
// has one, as its size; a directional light is given the
// sun's size, ExtractOptions.sunAngle) and rectangular area lights.
//
// Of a three.js Scene: its environment (an equirectangular texture, also one whose mapping is still the UVMapping that
// three.js's loaders leave, or a cube texture, of floats, half floats or bytes, RGB or RGBA, times
// environmentIntensity, turned by environmentRotation), its background (a colour, or such a texture
// times backgroundIntensity, turned by backgroundRotation) and its fog (FogExp2 only). A cube texture is made an
// equirectangular picture. A picture of one colour becomes that colour. A scene without a background shows the
// environment (three.js shows the renderer's clear colour, which the scene does not hold).
//
// Of a camera: three-gpu-pathtracer's PhysicalCamera's lens (bokehSize, focusDistance), round whatever its blades
// and anamorphic ratio; a plain PerspectiveCamera has no lens (its `focus` is for stereo only).
//
// Refused: a material that reads more than two sets of uvs. A mesh has room for two (scene.ts): the two that its
// material reads, of three.js's four.
//
// Left out, and told to onLeftOut:
// - points and lines: they have no size in the scene
// - sprites; ambient and hemisphere lights and light probes (light from nowhere: the environment is the scene's)
// - a bump map, a displacement map and an alpha map
// - a texture whose image cannot be read
// - an environment or a background whose picture cannot be read, such as a render target (a PMREM's), which lives on
//   the GPU only. Without the environment's the scene is lit by the `environment` colour given to extractScene; without
//   the background's the camera sees the environment
// - a background with UVMapping that is not the environment too: three.js shows it flat behind the scene, not as a sky
// - backgroundBlurriness: the background is sharp
// - a linear Fog (near, far): it has no physical counterpart
// Not needed, and not told: an occlusion map and a light map (the paths find both), a material's own envMap.
import type { AreaLight, Camera, EnvironmentMap, Instance, Material, Mesh, PunctualLight, Rotation, Scene, Texture, Wrap } from './scene.ts';
import { at, type Vec3 } from './vec.ts';

interface AttributeLike {
  count: number;
  getX(index: number): number;
  getY(index: number): number;
  getZ(index: number): number;
  getW?(index: number): number;
  /** Numbers for each vertex */
  itemSize?: number;
  /** Counted up when its numbers change (three.js: needsUpdate) */
  version?: number;
}

interface GeometryLike {
  attributes: Record<string, AttributeLike | undefined>;
  index?: AttributeLike | null;
  groups?: { start: number; count: number; materialIndex?: number }[];
  /** Morph targets: for each, what is added to a vertex's position or normal (or, not relative, what it becomes) */
  morphAttributes?: Record<string, AttributeLike[] | undefined>;
  morphTargetsRelative?: boolean;
}

/** A geometry as a mesh poses it now (posed): its own attributes but where the vertices are and how they face */
interface PosedGeometry extends GeometryLike {
  pose: { of: GeometryLike; positions: Float32Array; normals?: Float32Array };
}

interface MatrixLike {
  elements: ArrayLike<number>;
}

// What was made of an object of three.js when it was last read is given again, the very object, as long as
// something still holds it and the source says it has not changed: a scene read again after a thing has moved then
// has the meshes, textures and pictures it had, and is made ready without them (preparing.ts).
type Read<M extends object> = WeakMap<object, Map<string, { stamp: unknown[]; made: WeakRef<M> }>>;
const meshesRead: Read<Mesh> = new WeakMap();
const texturesRead: Read<Texture> = new WeakMap();
const skiesRead: Read<EnvironmentMap> = new WeakMap();
// A geometry's own mesh, held for as long as a pose of it holds where it is at rest: the poses that follow are then
// of the same mesh, though nothing else holds it
const posedOf = new WeakMap<Float32Array, Mesh>();

/**
 * What `make` makes of `source` (`key`: which of the things made of it), or what it made before where `stamp` is as
 * it was then. A stamp with a version that is not a number tells nothing: made anew
 */
function readOnce<M extends object>(read: Read<M>, source: object, key: string, stamp: unknown[], make: () => M | null): M | null {
  const told = stamp.every((value) => value !== undefined);
  const known = told ? read.get(source)?.get(key) : undefined;
  const before = known && known.stamp.length === stamp.length && known.stamp.every((value, i) => value === stamp[i]) ? known.made.deref() : undefined;
  if (before) return before;
  const made = make();
  if (made && told) {
    const all = read.get(source) ?? new Map<string, { stamp: unknown[]; made: WeakRef<M> }>();
    all.set(key, { stamp, made: new WeakRef(made) });
    read.set(source, all);
  }
  return made;
}

/** Three numbers for each vertex, as an attribute */
const baked = (values: Float32Array): AttributeLike => ({
  count: values.length / 3,
  itemSize: 3,
  getX: (i) => values[i * 3] ?? 0,
  getY: (i) => values[i * 3 + 1] ?? 0,
  getZ: (i) => values[i * 3 + 2] ?? 0
});

/** a × b, of 4 × 4 matrices held column by column as three.js holds them */
function product(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = Array.from({ length: 16 }, () => 0);
  for (let column = 0; column < 4; column++)
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[k * 4 + row] ?? 0) * (b[column * 4 + k] ?? 0);
      out[column * 4 + row] = sum;
    }
  return out;
}

/**
 * The geometry of a mesh as it is posed now: its morph targets weighed by the mesh's influences, then its vertices
 * carried by the bones (three.js's skinning). The geometry itself where the mesh has neither.
 */
function posed(object: ObjectLike, geometry: GeometryLike): GeometryLike | PosedGeometry {
  const position = geometry.attributes.position;
  if (!position) return geometry;
  const influences = object.morphTargetInfluences ?? [];
  const targets = geometry.morphAttributes?.position ?? [];
  const morphed = targets.length > 0 && influences.some((x) => x !== 0);
  const { skinIndex, skinWeight } = geometry.attributes;
  const skeleton = object.isSkinnedMesh ? object.skeleton : undefined;
  const skinned = skeleton && skinIndex && skinWeight;
  if (!morphed && !skinned) return geometry;
  const { normal } = geometry.attributes;
  const positions = new Float32Array(position.count * 3);
  const normals = normal ? new Float32Array(position.count * 3) : undefined;
  const total = influences.reduce((sum, x) => sum + x, 0);
  const morph = (base: AttributeLike, deltas: AttributeLike[], out: Float32Array): void => {
    const keep = morphed && !geometry.morphTargetsRelative ? 1 - total : 1;
    const used = morphed ? deltas.flatMap((delta, k) => ((influences[k] ?? 0) !== 0 ? [{ delta, weight: influences[k] ?? 0 }] : [])) : [];
    for (let i = 0; i < position.count; i++) {
      let [x, y, z] = [base.getX(i) * keep, base.getY(i) * keep, base.getZ(i) * keep];
      for (const { delta, weight } of used) {
        x += delta.getX(i) * weight;
        y += delta.getY(i) * weight;
        z += delta.getZ(i) * weight;
      }
      out[i * 3] = x;
      out[i * 3 + 1] = y;
      out[i * 3 + 2] = z;
    }
  };
  morph(position, targets, positions);
  if (normal && normals) morph(normal, geometry.morphAttributes?.normal ?? [], normals);
  if (skinned) {
    // Each bone's matrix: where the bone is now, after where the vertex was for the bone when it was bound
    const bind = object.bindMatrix?.elements ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const back = object.bindMatrixInverse?.elements ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    // (with the mesh's own bind matrices around it: a vertex's matrix is the bones' weighed, which they stay through)
    const bones = skeleton.bones.map((bone, i) => product(back, product(product(bone.matrixWorld.elements, skeleton.boneInverses[i]?.elements ?? []), bind)));
    const m = new Float64Array(16);
    const weights = [0, 0, 0, 0];
    const joints = [0, 0, 0, 0];
    for (let i = 0; i < position.count; i++) {
      [weights[0], weights[1], weights[2], weights[3]] = [skinWeight.getX(i), skinWeight.getY(i), skinWeight.getZ(i), skinWeight.getW?.(i) ?? 0];
      // A vertex no bone holds stays where it is
      if (weights[0] === 0 && weights[1] === 0 && weights[2] === 0 && weights[3] === 0) continue;
      [joints[0], joints[1], joints[2], joints[3]] = [skinIndex.getX(i), skinIndex.getY(i), skinIndex.getZ(i), skinIndex.getW?.(i) ?? 0];
      m.fill(0);
      for (let k = 0; k < 4; k++) {
        const weight = weights[k] ?? 0;
        const bone = bones[joints[k] ?? 0];
        if (weight !== 0 && bone) for (let e = 0; e < 15; e++) m[e] = (m[e] ?? 0) + weight * (bone[e] ?? 0);
      }
      const at = (e: number): number => m[e] ?? 0;
      const [x, y, z] = [positions[i * 3] ?? 0, positions[i * 3 + 1] ?? 0, positions[i * 3 + 2] ?? 0];
      positions[i * 3] = at(0) * x + at(4) * y + at(8) * z + at(12);
      positions[i * 3 + 1] = at(1) * x + at(5) * y + at(9) * z + at(13);
      positions[i * 3 + 2] = at(2) * x + at(6) * y + at(10) * z + at(14);
      if (normals) {
        const [nx, ny, nz] = [normals[i * 3] ?? 0, normals[i * 3 + 1] ?? 0, normals[i * 3 + 2] ?? 0];
        normals[i * 3] = at(0) * nx + at(4) * ny + at(8) * nz;
        normals[i * 3 + 1] = at(1) * nx + at(5) * ny + at(9) * nz;
        normals[i * 3 + 2] = at(2) * nx + at(6) * ny + at(10) * nz;
      }
    }
  }
  return { ...geometry, attributes: { ...geometry.attributes, position: baked(positions), normal: normals ? baked(normals) : undefined }, pose: { of: geometry, positions, ...(normals ? { normals } : {}) } };
}

interface ColorLike {
  r: number;
  g: number;
  b: number;
}

interface TextureLike {
  name?: string;
  image?: unknown;
  /** Counted up when the image changes (three.js: needsUpdate) */
  version?: number;
  wrapS?: number;
  wrapT?: number;
  flipY?: boolean;
  /** The set of uvs it is read with: its place in UV_SETS */
  channel?: number;
  /** Where it is read for a (u, v): by offset, repeat, rotation and center, or by `matrix` when three.js is told not to make that from them */
  offset?: { x: number; y: number };
  repeat?: { x: number; y: number };
  rotation?: number;
  center?: { x: number; y: number };
  matrixAutoUpdate?: boolean;
  matrix?: { elements: ArrayLike<number> };
}

/** The attributes three.js keeps a geometry's sets of uvs in, by a texture's channel */
const UV_SETS = ['uv', 'uv1', 'uv2', 'uv3'];

/** The channels a mesh's first and second set of uvs are taken from */
type UvPair = readonly [number, number];

/** The two sets of uvs that hold every channel a material reads; the first two where those do */
function uvPair(channels: Set<number>): UvPair {
  const read = [...channels].sort((a, b) => a - b);
  const unknown = read.find((channel) => UV_SETS[channel] === undefined);
  if (unknown !== undefined) throw new Error(`A texture read with the uvs of set ${unknown} is not supported: three.js has the sets 0 to ${UV_SETS.length - 1}`);
  if (read.length > 2) throw new Error(`A material that reads the uvs of sets ${read.join(', ')} is not supported: it can read two sets`);
  const [first = 0, second] = read;
  if (second === undefined) return first > 1 ? [0, first] : [0, 1];
  return [first, second];
}

/** A texture's transform as three.js makes it (Matrix3.setUvTransform), or none when it changes nothing */
function uvTransform(source: TextureLike): Texture['transform'] {
  let made: NonNullable<Texture['transform']>;
  if (source.matrixAutoUpdate === false && source.matrix) {
    const e = (i: number): number => source.matrix?.elements[i] ?? 0;
    made = [e(0), e(3), e(6), e(1), e(4), e(7)];
  } else {
    const [tx, ty] = [source.offset?.x ?? 0, source.offset?.y ?? 0];
    const [sx, sy] = [source.repeat?.x ?? 1, source.repeat?.y ?? 1];
    const [cx, cy] = [source.center?.x ?? 0, source.center?.y ?? 0];
    const c = Math.cos(source.rotation ?? 0);
    const s = Math.sin(source.rotation ?? 0);
    made = [sx * c, sx * s, -sx * (c * cx + s * cy) + cx + tx, -sy * s, sy * c, -sy * (-s * cx + c * cy) + cy + ty];
  }
  return made.every((x, i) => x === (i === 0 || i === 4 ? 1 : 0)) ? undefined : made;
}

/**
 * Whether two maps read the same picture at the same places. (three.js's glTF loader makes a texture object of its
 * own for each map that has a transform, so one picture of roughness and metalness comes as two objects.)
 */
function sameTexture(a: TextureLike | null | undefined, b: TextureLike | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a === b) return true;
  const [ta, tb] = [uvTransform(a), uvTransform(b)];
  const placed = ta === undefined || tb === undefined ? ta === tb : ta.every((x, i) => x === tb[i]);
  return placed && a.image === b.image && (a.wrapS ?? 1001) === (b.wrapS ?? 1001) && (a.wrapT ?? 1001) === (b.wrapT ?? 1001) && (a.flipY ?? false) === (b.flipY ?? false) && (a.channel ?? 0) === (b.channel ?? 0);
}

/** Maps a material may have that are not read */
const UNREAD_MAPS = ['bumpMap', 'displacementMap', 'alphaMap'] as const;

interface MaterialLike {
  bumpMap?: unknown;
  displacementMap?: unknown;
  alphaMap?: unknown;
  /** Unlit (glTF's KHR_materials_unlit): color times map, whatever the light */
  isMeshBasicMaterial?: boolean;
  /** three.js's numbers: 0 the front only, 1 the back only, 2 both. Without it: both. */
  side?: number;
  color?: ColorLike;
  metalness?: number;
  roughness?: number;
  emissive?: ColorLike;
  emissiveIntensity?: number;
  map?: TextureLike | null;
  alphaTest?: number;
  opacity?: number;
  /** With it the opacity (times the map's alpha) is the share of the surface that is there */
  transparent?: boolean;
  /** MeshPhysicalMaterial's; a material without it has the full shiny layer */
  specularIntensity?: number;
  normalMap?: TextureLike | null;
  normalScale?: { x: number; y: number };
  roughnessMap?: TextureLike | null;
  metalnessMap?: TextureLike | null;
  emissiveMap?: TextureLike | null;
  /** MeshPhysicalMaterial's glass: thickness 0 with no attenuation distance is a thin wall */
  transmission?: number;
  ior?: number;
  specularColor?: ColorLike;
  clearcoat?: number;
  clearcoatRoughness?: number;
  anisotropy?: number;
  anisotropyRotation?: number;
  iridescence?: number;
  iridescenceIOR?: number;
  /** The film's thickness in nm without a map of it (with one, the most it is) */
  iridescenceThicknessMaximum?: number;
  /** The sheen is `sheen` times `sheenColor` */
  sheen?: number;
  sheenColor?: ColorLike;
  sheenRoughness?: number;
  thickness?: number;
  attenuationColor?: ColorLike;
  attenuationDistance?: number;
  // The layers' maps, in the channels glTF keeps them in
  clearcoatMap?: TextureLike | null;
  clearcoatRoughnessMap?: TextureLike | null;
  sheenColorMap?: TextureLike | null;
  sheenRoughnessMap?: TextureLike | null;
  specularIntensityMap?: TextureLike | null;
  specularColorMap?: TextureLike | null;
  transmissionMap?: TextureLike | null;
  iridescenceMap?: TextureLike | null;
  iridescenceThicknessMap?: TextureLike | null;
  /** The film's thickness in nm where the map's green is 0 (where it is 1: iridescenceThicknessMaximum) */
  iridescenceThicknessMinimum?: number;
  /** The same two, as three.js had them before r187 */
  iridescenceThicknessRange?: number[];
  anisotropyMap?: TextureLike | null;
  clearcoatNormalMap?: TextureLike | null;
  clearcoatNormalScale?: { x: number; y: number };
  /** 20 over the glass's Abbe number (glTF's dispersion) */
  dispersion?: number;
  /** The colours of the geometry's vertices multiply the colour */
  vertexColors?: boolean;
  /**
   * Where gltf-plugins.ts leaves what three.js does not read: diffuseTransmission, diffuseTransmissionColor ([r, g,
   * b]), diffuseTransmissionMap, diffuseTransmissionColorMap; scatterColor ([r, g, b]), scatterStrength,
   * scatterColorMap, scatterStrengthMap, scatterAnisotropy. Anything else in it is not read.
   */
  userData?: Record<string, unknown>;
}

export interface ObjectLike {
  name?: string;
  visible?: boolean;
  isMesh?: boolean;
  isPoints?: boolean;
  isSprite?: boolean;
  isAmbientLight?: boolean;
  isHemisphereLight?: boolean;
  isLightProbe?: boolean;
  /** Of a Line, a LineSegments and a LineLoop */
  isLine?: boolean;
  geometry?: GeometryLike;
  material?: MaterialLike | MaterialLike[];
  matrixWorld: MatrixLike;
  /** Whether three.js's renderer brings the world matrices under the object up to date before it draws */
  matrixWorldAutoUpdate?: boolean;
  updateMatrixWorld?(): void;
  children: ObjectLike[];
  /** How much of each morph target of the geometry the mesh has now */
  morphTargetInfluences?: number[];
  // Of a mesh carried by bones
  isSkinnedMesh?: boolean;
  skeleton?: { bones: { matrixWorld: MatrixLike }[]; boneInverses: MatrixLike[] };
  bindMatrix?: MatrixLike;
  bindMatrixInverse?: MatrixLike;
  // Of a mesh drawn `count` times, each by a matrix of its own (16 numbers each) after the mesh's, and with a colour
  // of its own that multiplies the material's
  isInstancedMesh?: boolean;
  count?: number;
  instanceMatrix?: { array: ArrayLike<number> };
  instanceColor?: AttributeLike | null;
  // Of a light
  isPointLight?: boolean;
  isSpotLight?: boolean;
  isDirectionalLight?: boolean;
  /** A rectangle of light `width` by `height` that shines down its own -z; its intensity is its radiance */
  isRectAreaLight?: boolean;
  width?: number;
  height?: number;
  color?: ColorLike;
  intensity?: number;
  /** Where a point or spot light's light ends; 0: nowhere */
  distance?: number;
  /** A point or spot light's size (three-gpu-pathtracer's PhysicalSpotLight has it; three.js's own lights have none) */
  radius?: number;
  /** A spot light's half angle, and the part of it over which the light fades out at the edge */
  angle?: number;
  penumbra?: number;
  /** What a spot or directional light shines towards */
  target?: { matrixWorld: { elements: ArrayLike<number> } };
  // Of a three.js Scene
  environment?: SkyTextureLike | null;
  environmentIntensity?: number;
  environmentRotation?: EulerLike;
  /** A colour, or a texture */
  background?: (SkyTextureLike & { isColor?: boolean; r?: number; g?: number; b?: number }) | null;
  backgroundIntensity?: number;
  backgroundRotation?: EulerLike;
  backgroundBlurriness?: number;
  /** FogExp2 (isFogExp2) is read; a linear Fog (isFog) is not */
  fog?: { name?: string; isFog?: boolean; isFogExp2?: boolean; density?: number; color: ColorLike } | null;
}

/** three.js's Euler: turned about x, y and z by these angles, in this order (as Matrix4.makeRotationFromEuler has it) */
interface EulerLike {
  x: number;
  y: number;
  z: number;
  order?: string;
}

/** A texture as a sky or a background */
interface SkyTextureLike {
  name?: string;
  isTexture?: boolean;
  isCubeTexture?: boolean;
  isRenderTargetTexture?: boolean;
  /** A DataTexture's { data, width, height }, or a decoded image; a cube texture's six of them, or six DataTextures */
  image?: unknown;
  version?: number;
  mapping?: number;
  flipY?: boolean;
  colorSpace?: string;
}

// three.js's UVMapping, a texture's where nothing else is said: that of a picture its loaders give
const UV_MAPPING = 300;
// Those of a picture that is taken as equirectangular: this one, EquirectangularReflectionMapping and EquirectangularRefractionMapping
const EQUIRECTANGULAR = [UV_MAPPING, 303, 304];

/** Linear values of sRGB-encoded bytes */
const SRGB = Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));

/** A float of 16 bits (three.js keeps HalfFloatType data in a Uint16Array) */
function fromHalf(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

/**
 * The picture of an equirectangular or a cube texture of three.js as EnvironmentMap has it, or null where it is not
 * such a texture or its image cannot be read
 */
function skyPicture(source: SkyTextureLike, pixels: (image: unknown) => ImagePixels | null): EnvironmentMap | null {
  return readOnce(skiesRead, source, '', [source.version, source.image, source.flipY ?? null, source.colorSpace ?? null, source.mapping ?? null], () => {
    if (!source.isTexture || source.isRenderTargetTexture) return null;
    if (source.isCubeTexture) return cubeRead(source, pixels);
    // three.js puts the first row of the image (turned over first where flipY) at the bottom of the sky
    return EQUIRECTANGULAR.includes(source.mapping ?? UV_MAPPING) ? linearRead(source.image, source.colorSpace === 'srgb', !source.flipY, pixels) : null;
  });
}

/** The largest number a Float32Array holds */
const LARGEST_FLOAT = (2 - 2 ** -23) * 2 ** 127;

/**
 * An image as linear r, g, b, its rows turned over where `over`: negative and NaN values as 0, an infinite one as the
 * largest number there is, so that it can be weighed with others. Null where it cannot be read
 */
function linearRead(image: unknown, srgb: boolean, over: boolean, pixels: (image: unknown) => ImagePixels | null): EnvironmentMap | null {
  let read: { width: number; height: number; data: ArrayLike<number>; value: (stored: number) => number } | null = null;
  if (typeof image === 'object' && image !== null && 'data' in image && 'width' in image && 'height' in image && typeof image.width === 'number' && typeof image.height === 'number') {
    const { data, width, height } = image;
    if (data instanceof Float32Array) read = { width, height, data, value: (v) => v };
    else if (data instanceof Uint16Array) read = { width, height, data, value: fromHalf };
    else if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) read = { width, height, data, value: (v) => (srgb ? (SRGB[v] ?? 0) : v / 255) };
  } else {
    const decoded = pixels(image);
    if (decoded) read = { ...decoded, value: (v) => (srgb ? (SRGB[v] ?? 0) : v / 255) };
  }
  if (!read || read.width <= 0 || read.height <= 0) return null;
  const { width, height, data, value } = read;
  const channels = data.length / (width * height);
  if (channels !== 3 && channels !== 4) return null;
  const out = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const from = over ? height - 1 - y : y;
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 3; c++) {
        const v = value(data[(from * width + x) * channels + c] ?? 0);
        out[(y * width + x) * 3 + c] = v > 0 ? Math.min(v, LARGEST_FLOAT) : 0;
      }
  }
  return { width, height, data: out };
}

/** The widest picture a cube texture is made into */
const CUBE_WIDTH = 2048;

/**
 * The six faces of a cube texture as one equirectangular picture, four faces wide (at most CUBE_WIDTH). three.js looks
 * up a cube texture with x turned around, as cube maps are left-handed: the second image (nx) is seen towards +x, the
 * first towards -x. Within a face a direction is where WebGL's table for cube maps has it.
 */
function cubeRead(source: SkyTextureLike, pixels: (image: unknown) => ImagePixels | null): EnvironmentMap | null {
  if (!Array.isArray(source.image) || source.image.length !== 6) return null;
  const faces: Float32Array[] = [];
  let size = 0;
  for (const image of source.image.map((face: unknown) => (typeof face === 'object' && face !== null && 'image' in face ? face.image : face))) {
    const face = linearRead(image, source.colorSpace === 'srgb', source.flipY ?? false, pixels);
    if (!face || face.width !== face.height || (size > 0 && face.width !== size)) return null;
    size = face.width;
    faces.push(face.data);
  }
  const width = Math.min(size * 4, CUBE_WIDTH);
  const height = width / 2;
  const data = new Float32Array(width * height * 3);
  // Where the faces are finer than the picture, a texel is the mean of `along` × `along` places in it
  const along = Math.ceil((size * 4) / width);
  const angles = Float64Array.from({ length: width * along }, (_, i) => ((i + 0.5) / (width * along) - 0.5) * 2 * Math.PI);
  const cos = angles.map(Math.cos);
  const sin = angles.map(Math.sin);
  for (let row = 0; row < height * along; row++) {
    const angle = ((row + 0.5) / (height * along)) * Math.PI;
    const y = Math.cos(angle);
    const level = Math.sin(angle);
    for (let column = 0; column < width * along; column++) {
      const x = -level * at(cos, column);
      const z = level * at(sin, column);
      const ax = Math.abs(x);
      const ay = Math.abs(y);
      const az = Math.abs(z);
      // The face the direction meets, how far it goes along that face's axis, and where on the face it is (from -1 to
      // 1, times that)
      let face = z > 0 ? 4 : 5;
      let reach = az;
      let s = z > 0 ? x : -x;
      let t = -y;
      if (ax >= ay && ax >= az) {
        face = x > 0 ? 0 : 1;
        reach = ax;
        s = x > 0 ? -z : z;
      } else if (ay >= az) {
        face = y > 0 ? 2 : 3;
        reach = ay;
        s = x;
        t = y > 0 ? z : -z;
      }
      const from = faces[face];
      if (!from) return null;
      // Weighed from the four texels around it, within the face
      const u = Math.min(Math.max(((s / reach + 1) / 2) * size - 0.5, 0), size - 1);
      const v = Math.min(Math.max(((t / reach + 1) / 2) * size - 0.5, 0), size - 1);
      const u0 = Math.floor(u);
      const v0 = Math.floor(v);
      const right = u0 < size - 1 ? 3 : 0;
      const down = v0 < size - 1 ? size * 3 : 0;
      const first = (v0 * size + u0) * 3;
      const to = (Math.floor(row / along) * width + Math.floor(column / along)) * 3;
      for (let c = 0; c < 3; c++) {
        const a = at(from, first + c);
        const b = at(from, first + down + c);
        const above = a + (at(from, first + right + c) - a) * (u - u0);
        const below = b + (at(from, first + down + right + c) - b) * (u - u0);
        data[to + c] = at(data, to + c) + (above + (below - above) * (v - v0)) / (along * along);
      }
    }
  }
  return { width, height, data };
}

/** The one colour of a picture that is that colour everywhere */
function oneColour({ data }: EnvironmentMap): Vec3 | undefined {
  const [r, g, b] = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
  for (let i = 3; i < data.length; i += 3) if (data[i] !== r || data[i + 1] !== g || data[i + 2] !== b) return undefined;
  return [r, g, b];
}

/** The matrix of three.js's Matrix4.makeRotationFromEuler, row by row; none where the angles are 0 */
function rotationOf(euler: EulerLike | undefined): Rotation | undefined {
  if (!euler || (euler.x === 0 && euler.y === 0 && euler.z === 0)) return undefined;
  const [a, b] = [Math.cos(euler.x), Math.sin(euler.x)];
  const [c, d] = [Math.cos(euler.y), Math.sin(euler.y)];
  const [e, f] = [Math.cos(euler.z), Math.sin(euler.z)];
  switch (euler.order ?? 'XYZ') {
    case 'YXZ': {
      const [ce, cf, de, df] = [c * e, c * f, d * e, d * f];
      return [ce + df * b, de * b - cf, a * d, a * f, a * e, -b, cf * b - de, df + ce * b, a * c];
    }
    case 'ZXY': {
      const [ce, cf, de, df] = [c * e, c * f, d * e, d * f];
      return [ce - df * b, -a * f, de + cf * b, cf + de * b, a * e, df - ce * b, -a * d, b, a * c];
    }
    case 'ZYX': {
      const [ae, af, be, bf] = [a * e, a * f, b * e, b * f];
      return [c * e, be * d - af, ae * d + bf, c * f, bf * d + ae, af * d - be, -d, b * c, a * c];
    }
    case 'YZX': {
      const [ac, ad, bc, bd] = [a * c, a * d, b * c, b * d];
      return [c * e, bd - ac * f, bc * f + ad, f, a * e, -b * e, -d * e, ad * f + bc, ac - bd * f];
    }
    case 'XZY': {
      const [ac, ad, bc, bd] = [a * c, a * d, b * c, b * d];
      return [c * e, -f, d * e, ac * f + bd, a * e, ad * f - bc, bc * f - ad, b * e, bd * f + ac];
    }
    default: {
      // 'XYZ'
      const [ae, af, be, bf] = [a * e, a * f, b * e, b * f];
      return [c * e, -c * f, d, af + be * d, ae - bf * d, -b * c, bf - ae * d, be + af * d, a * c];
    }
  }
}

const sameRotation = (p: Rotation | undefined, q: Rotation | undefined): boolean => (p && q ? p.every((x, i) => x === q[i]) : p === q);

/**
 * The environment, background and fog of a three.js Scene (the head of this file says what is read), over a scene
 * whose `environment` is the colour to keep where `root` has no environment that is read
 */
function readBackdrop(root: ObjectLike, scene: Scene, pixels: (image: unknown) => ImagePixels | null, leaveOut: LeaveOut): void {
  const sky = root.environment ? skyPicture(root.environment, pixels) : null;
  if (root.environment && !sky) leaveOut('environment', root.environment);
  const intensity = root.environmentIntensity ?? 1;
  const turn = rotationOf(root.environmentRotation);
  if (sky) {
    const one = oneColour(sky);
    if (one) scene.environment = [one[0] * intensity, one[1] * intensity, one[2] * intensity];
    else {
      scene.environment = [intensity, intensity, intensity];
      scene.environmentMap = sky;
      if (turn) scene.environmentRotation = turn;
    }
  }
  // A colour the camera would see anyway is left out
  const shown = (colour: Vec3): void => {
    if (scene.environmentMap || colour.some((v, i) => v !== scene.environment[i])) scene.background = colour;
  };
  const background = root.background;
  if (background?.isColor) {
    // three.js clears to the colour as it is: backgroundIntensity is for textures only
    shown([background.r ?? 0, background.g ?? 0, background.b ?? 0]);
  } else if (background) {
    const strength = root.backgroundIntensity ?? 1;
    const backgroundTurn = rotationOf(root.backgroundRotation);
    const own = background === root.environment;
    // The environment's own picture, as bright and turned as the environment, is what the camera sees without a background
    const seen = own && scene.environmentMap === sky && strength === intensity && sameRotation(backgroundTurn, turn);
    // Of another with UVMapping three.js fills the image, whichever way the camera looks: that is no sky
    const flat = !background.isCubeTexture && (background.mapping ?? UV_MAPPING) === UV_MAPPING;
    const picture = own ? sky : flat ? null : skyPicture(background, pixels);
    const one = picture && oneColour(picture);
    if (!picture) leaveOut('background', background);
    else if (one) shown([one[0] * strength, one[1] * strength, one[2] * strength]);
    else {
      if ((root.backgroundBlurriness ?? 0) > 0) leaveOut('backgroundBlurriness', background);
      if (!seen) {
        scene.background = [strength, strength, strength];
        scene.backgroundMap = picture;
        if (backgroundTurn) scene.backgroundRotation = backgroundTurn;
      }
    }
  }
  // three.js's FogExp2 lets through exp(−(density·d)²) of what lies d away, a medium of extinction σ lets through
  // exp(−σ·d): with σ = density both let through 1/e at the distance 1/density. The fog's colour, which three.js
  // blends towards, is the share of the light the medium scatters on.
  const fog = root.fog;
  if (fog?.isFogExp2 && (fog.density ?? 0) > 0) scene.fog = { density: fog.density ?? 0, color: [fog.color.r, fog.color.g, fog.color.b] };
  else if (fog?.isFog) leaveOut('linearFog', fog);
}

/** r, g, b and alpha of a vertex; alpha 1 where the attribute has three numbers */
const colorOf = (color: AttributeLike, i: number): [number, number, number, number] => [color.getX(i), color.getY(i), color.getZ(i), color.itemSize === 4 && color.getW ? color.getW(i) : 1];

export interface CameraLike {
  /** Vertical field of view, in degrees, which its `zoom` narrows (a PerspectiveCamera's) */
  fov: number;
  zoom?: number;
  matrixWorld: { elements: ArrayLike<number> };
  parent?: object | null;
  matrixWorldAutoUpdate?: boolean;
  updateMatrixWorld?(): void;
  /**
   * three-gpu-pathtracer's PhysicalCamera: the lens' diameter in mm (its focal length over its f-number), and the
   * distance along the view that it keeps sharp, in the scene's units
   */
  bokehSize?: number;
  focusDistance?: number;
}

/** An image's pixels: r, g, b, a bytes, rows from the top */
export interface ImagePixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

// three.js's numbers for RepeatWrapping, ClampToEdgeWrapping and MirroredRepeatWrapping
const WRAPS: Record<number, Wrap> = { 1000: 'repeat', 1001: 'clamp', 1002: 'mirror' };

const isPixels = (image: object): image is ImagePixels =>
  'width' in image && typeof image.width === 'number' && 'height' in image && typeof image.height === 'number' && 'data' in image && (image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray);

/** The WebGL 2 context images are read with: made on first use, again if it is lost; null where there is none */
let reader: WebGL2RenderingContext | null | undefined;

/**
 * The bytes of a decoded image as WebGL 2 is given them, without multiplying colour by alpha or converting colour
 * spaces. An ImageBitmap gives its bytes as it was made (three.js's loaders make them so, unmultiplied).
 */
function readByWebgl(image: TexImageSource, width: number, height: number): ImagePixels | null {
  if (reader === undefined || reader?.isContextLost()) reader = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('webgl2');
  const gl = reader;
  if (!gl) return null;
  const largest = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
  if (width > largest || height > largest) return null;
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    // The texture's first row is the image's top row, and readPixels starts from it
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return gl.getError() === gl.NO_ERROR ? { width, height, data } : null;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
  }
}

/**
 * The pixels of a texture's image: of raw data as it is, of a decoded image by WebGL 2 (in a page or a worker), as
 * the bytes of the image. Where WebGL 2 is not there, by drawing it on a canvas, which rounds the colour of pixels
 * that are partly transparent and loses it where they are not there at all.
 */
export function readImage(image: unknown): ImagePixels | null {
  if (typeof image !== 'object' || image === null) return null;
  if (isPixels(image)) return image;
  const drawable =
    (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) ||
    (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) ||
    (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) ||
    (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas);
  if (!drawable) return null;
  // An image's own size, not the size it is shown at in a page
  const [width, height] = typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] : [image.width, image.height];
  const exact = readByWebgl(image, width, height);
  if (exact) return exact;
  const context = new OffscreenCanvas(width, height).getContext('2d', { colorSpace: 'srgb' });
  if (!context) return null;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, width, height, { colorSpace: 'srgb' });
}

/**
 * The camera where it is now: its world matrix is brought up to date as three.js's renderer does it, which leaves one
 * with a parent to its scene (extractScene)
 */
export function extractCamera(camera: CameraLike): Camera {
  if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld?.();
  // (to a caller without types an OrthographicCamera looks like one: it would be drawn as nothing, without a word)
  if (typeof camera.fov !== 'number') throw new Error('The camera has no field of view: only a perspective camera is drawn through');
  const e = (i: number): number => camera.matrixWorld.elements[i] ?? 0;
  const position: Vec3 = [e(12), e(13), e(14)];
  const zoom = camera.zoom ?? 1;
  const fovY = zoom === 1 ? camera.fov : (Math.atan(Math.tan((camera.fov * Math.PI) / 360) / zoom) * 360) / Math.PI;
  // A three.js camera looks down its own -z, with +y up
  const made: Camera = { position, target: [position[0] - e(8), position[1] - e(9), position[2] - e(10)], up: [e(4), e(5), e(6)], fovY };
  // As three-gpu-pathtracer takes it: the diameter in mm as metres of the scene, halved, carried by the camera's
  // matrix (its scale too)
  const bokeh = camera.bokehSize ?? 0;
  if (bokeh > 0 && Number.isFinite(bokeh) && camera.focusDistance !== undefined) {
    made.lensRadius = bokeh * 0.5 * 1e-3 * Math.hypot(e(0), e(1), e(2));
    made.focusDistance = camera.focusDistance;
  }
  return made;
}

/** Something of a three.js scene that is not in the scene made of it (the head of this file says why) */
export interface LeftOut {
  kind: 'points' | 'line' | 'sprite' | 'ambientLight' | 'map' | 'texture' | 'environment' | 'background' | 'backgroundBlurriness' | 'linearFog';
  /** The name of the object, the texture or the fog, where it has one */
  name?: string;
}

type LeaveOut = (kind: LeftOut['kind'], source: { name?: string }) => void;

export interface ExtractOptions {
  /** A texture's image as bytes (readImage without it); a texture whose image it cannot give is left out */
  pixels?: (image: unknown) => ImagePixels | null;
  /** Called for each thing that is left out, each time the scene is read */
  onLeftOut?: (left: LeftOut) => void;
  /**
   * Keep each object an instance of its mesh, to move it later without preparing the scene again. Without it the
   * whole scene becomes one mesh in world space under one tree, which rays cross about three times as fast
   * (measured on Sponza: a tree over 103 overlapping objects, each with its own tree, against one tree).
   */
  instances?: boolean;
  /** The angle a directional light's disc spans, in radians: the sun's by default (SUN_ANGLE), 0 for none */
  sunAngle?: number;
}

/** The angle the sun's disc spans from the earth: 0.53° */
export const SUN_ANGLE = (0.53 * Math.PI) / 180;

/**
 * The scene under `root` (its world matrices are brought up to date first, where three.js's renderer does so), lit by
 * the environment `root` has where it is a three.js Scene with one that is read, else by `environment` (radiance from
 * every direction)
 */
export function extractScene(root: ObjectLike, environment: Vec3, { pixels = readImage, onLeftOut, instances = false, sunAngle = SUN_ANGLE }: ExtractOptions = {}): Scene {
  if (root.matrixWorldAutoUpdate) root.updateMatrixWorld?.();
  const scene: Scene = { meshes: [], materials: [], instances: [], textures: [], environment };
  const leaveOut: LeaveOut = (kind, { name }) => onLeftOut?.(name ? { kind, name } : { kind });
  readBackdrop(root, scene, pixels, leaveOut);
  const textures = scene.textures ?? [];
  // What was made of an object of three.js, so that what is shared there is shared here
  const meshesOf = new Map<GeometryLike, Map<string, number>>();
  // A material for each colour its InstancedMesh's copies multiply it by ('' for none)
  const materialOf = new Map<MaterialLike, Map<string, number>>();
  // A texture for each of a mesh's two sets of uvs it is read with
  const textureOf = [new Map<TextureLike, number | undefined>(), new Map<TextureLike, number | undefined>()] as const;
  /** The two sets of uvs each material reads, by its number */
  const uvPairs: UvPair[] = [];

  const textureIn = (source: TextureLike, pair: UvPair): number | undefined => {
    const set = (source.channel ?? 0) === pair[1] ? 1 : 0;
    if (textureOf[set].has(source)) return textureOf[set].get(source);
    const transform = uvTransform(source);
    const entry = readOnce(texturesRead, source, `${set}`, [source.version, source.image, source.flipY ?? null, source.wrapS ?? null, source.wrapT ?? null, set, JSON.stringify(transform ?? null)], (): Texture | null => {
      const image = pixels(source.image);
      if (!image || image.width <= 0 || image.height <= 0) return null;
      const row = image.width * 4;
      const data = new Uint8Array(row * image.height);
      // Our v runs down from the image's top row; with flipY three.js's runs up from its bottom row
      for (let y = 0; y < image.height; y++) data.set(image.data.subarray(y * row, (y + 1) * row), (source.flipY ? image.height - 1 - y : y) * row);
      return { width: image.width, height: image.height, data, wrapU: WRAPS[source.wrapS ?? 1001] ?? 'clamp', wrapV: WRAPS[source.wrapT ?? 1001] ?? 'clamp', ...(transform ? { transform } : {}), ...(set === 1 ? { set: 1 } : {}) };
    });
    if (!entry) leaveOut('texture', source);
    const made = entry ? textures.push(entry) - 1 : undefined;
    textureOf[set].set(source, made);
    return made;
  };

  /** What `source` is, its colour multiplied by r, g and b, with the numbers `texture` gives the maps it reads */
  const described = (source: MaterialLike, [r, g, b]: Vec3, texture: (map: TextureLike) => number | undefined): Material => {
    const color = source.color ?? { r: 1, g: 1, b: 1 };
    const colour: Vec3 = [color.r * r, color.g * g, color.b * b];
    const emissive = source.emissive ?? { r: 0, g: 0, b: 0 };
    const intensity = source.emissiveIntensity ?? 1;
    // glTF keeps roughness and metalness in one texture; where three.js has two, or one of the two, each is read from its own
    const together = sameTexture(source.roughnessMap, source.metalnessMap);
    const optional = (map: TextureLike | null | undefined): number | undefined => (map ? texture(map) : undefined);
    const shared = {
      baseColorTexture: optional(source.map),
      alpha: source.opacity ?? 1,
      alphaCutoff: source.alphaTest ? source.alphaTest : undefined,
      blend: source.transparent ? true : undefined
    };
    // An unlit surface shows its colour whatever the light: it emits it and reflects nothing; the map's alpha still
    // cuts it
    const made: Material = source.isMeshBasicMaterial
      ? { baseColor: [0, 0, 0], metallic: 0, roughness: 1, specular: 0, emission: colour, emissiveTexture: shared.baseColorTexture, ...(source.vertexColors ? { emissionColored: true } : {}), ...shared }
      : {
          baseColor: colour,
          metallic: source.metalness ?? 0,
          roughness: source.roughness ?? 1,
          emission: [emissive.r * intensity, emissive.g * intensity, emissive.b * intensity],
          ...shared,
          specular: source.specularIntensity ?? 1,
          metallicRoughnessTexture: together ? optional(source.roughnessMap) : undefined,
          roughnessTexture: together ? undefined : optional(source.roughnessMap),
          metallicTexture: together ? undefined : optional(source.metalnessMap),
          normalTexture: optional(source.normalMap),
          // GLTFLoader turns y around for three.js's own convention; ours is glTF's
          normalScale: source.normalMap ? (source.normalScale?.x ?? 1) : undefined,
          emissiveTexture: optional(source.emissiveMap)
        };
    const tint = source.specularColor;
    if (tint && (tint.r !== 1 || tint.g !== 1 || tint.b !== 1)) made.specularColor = [tint.r, tint.g, tint.b];
    made.specularTexture = optional(source.specularIntensityMap);
    made.specularColorTexture = optional(source.specularColorMap);
    if (source.ior !== undefined && source.ior !== 1.5) made.ior = source.ior;
    if ((source.clearcoat ?? 0) > 0) {
      made.clearcoat = source.clearcoat;
      made.clearcoatRoughness = source.clearcoatRoughness ?? 0;
      made.clearcoatTexture = optional(source.clearcoatMap);
      made.clearcoatRoughnessTexture = optional(source.clearcoatRoughnessMap);
      if (source.clearcoatNormalMap) {
        made.clearcoatNormalTexture = texture(source.clearcoatNormalMap);
        // As normalScale: GLTFLoader turns y around for three.js's own convention
        made.clearcoatNormalScale = source.clearcoatNormalScale?.x ?? 1;
      }
    }
    if ((source.anisotropy ?? 0) > 0) {
      made.anisotropy = source.anisotropy;
      made.anisotropyRotation = source.anisotropyRotation ?? 0;
      made.anisotropyTexture = optional(source.anisotropyMap);
    }
    if ((source.iridescence ?? 0) > 0) {
      made.iridescence = source.iridescence;
      made.iridescenceIor = source.iridescenceIOR ?? 1.3;
      made.iridescenceThickness = source.iridescenceThicknessMaximum ?? source.iridescenceThicknessRange?.[1] ?? 400;
      made.iridescenceTexture = optional(source.iridescenceMap);
      if (source.iridescenceThicknessMap) {
        made.iridescenceThicknessTexture = texture(source.iridescenceThicknessMap);
        made.iridescenceThicknessMinimum = source.iridescenceThicknessMinimum ?? source.iridescenceThicknessRange?.[0] ?? 100;
      }
    }
    const sheen = source.sheen ?? 0;
    if (sheen > 0 && source.sheenColor) {
      made.sheenColor = [source.sheenColor.r * sheen, source.sheenColor.g * sheen, source.sheenColor.b * sheen];
      made.sheenRoughness = source.sheenRoughness ?? 1;
      made.sheenColorTexture = optional(source.sheenColorMap);
      made.sheenRoughnessTexture = optional(source.sheenRoughnessMap);
    }
    // What gltf-plugins.ts leaves in userData
    const data = source.userData ?? {};
    const amount = (key: string): number | undefined => {
      const value = data[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    };
    const colourOf = (key: string): Vec3 | undefined => {
      const value = data[key];
      return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number') ? [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0] : undefined;
    };
    const mapOf = (key: string): number | undefined => {
      const value = data[key];
      return typeof value === 'object' && value !== null && 'image' in value ? texture(value) : undefined;
    };
    const diffuseTransmission = amount('diffuseTransmission') ?? 0;
    if (diffuseTransmission > 0) {
      made.diffuseTransmission = diffuseTransmission;
      const tinted = colourOf('diffuseTransmissionColor');
      if (tinted?.some((v) => v !== 1)) made.diffuseTransmissionColor = tinted;
      made.diffuseTransmissionTexture = mapOf('diffuseTransmissionMap');
      made.diffuseTransmissionColorTexture = mapOf('diffuseTransmissionColorMap');
    }
    const scatterColor = colourOf('scatterColor');
    if (scatterColor) {
      made.scatterColor = scatterColor;
      const strength = amount('scatterStrength');
      if (strength !== undefined && strength !== 1) made.scatterStrength = strength;
      made.scatterColorTexture = mapOf('scatterColorMap');
      made.scatterStrengthTexture = mapOf('scatterStrengthMap');
      const anisotropy = amount('scatterAnisotropy');
      if (anisotropy) made.scatterAnisotropy = anisotropy;
    }
    if ((source.transmission ?? 0) > 0) {
      made.transmission = source.transmission;
      made.transmissionTexture = optional(source.transmissionMap);
      made.ior = source.ior ?? 1.5;
    }
    if ((source.dispersion ?? 0) > 0) made.dispersion = source.dispersion;
    // The volume, of what lets light through to the far side: without a thickness or an attenuation, a thin wall
    const through = (made.transmission ?? 0) > 0 || diffuseTransmission > 0;
    if (through) {
      const attenuates = Number.isFinite(source.attenuationDistance ?? Infinity);
      made.thinWalled = !((source.thickness ?? 0) > 0) && !attenuates;
      if (source.attenuationColor && attenuates) {
        made.attenuationColor = [source.attenuationColor.r, source.attenuationColor.g, source.attenuationColor.b];
        made.attenuationDistance = source.attenuationDistance;
      }
    }
    // A solid keeps both sides whatever three.js's side is: light has to come out of it (three-gpu-pathtracer does
    // the same for glass)
    const solid = through && !made.thinWalled;
    if (source.side === 1) made.side = 'back';
    else if (source.side === 0 && !solid) made.side = 'front';
    // A surface of three.js emits on every side it has
    if ((source.side === 1 || source.side === 2 || (source.side === 0 && solid)) && made.emission.some((v) => v > 0)) made.emitsBothWays = true;
    return made;
  };

  /** The material of `source`, its colour multiplied by `by` (an InstancedMesh's copy's colour) */
  const material = (source: MaterialLike, by: Vec3 = [1, 1, 1]): number => {
    const key = by.some((c) => c !== 1) ? by.join(' ') : '';
    const known = materialOf.get(source)?.get(key);
    if (known !== undefined) return known;
    // First only to see which sets of uvs it reads; anisotropy runs along the first set's u, whatever its texture
    const channels = new Set<number>();
    const seen = described(source, by, (map) => {
      channels.add(map.channel ?? 0);
      return undefined;
    });
    if (seen.anisotropy) channels.add(0);
    const pair = uvPair(channels);
    const index = scene.materials.push(described(source, by, (map) => textureIn(map, pair))) - 1;
    uvPairs[index] = pair;
    const tints = materialOf.get(source) ?? new Map<string, number>();
    tints.set(key, index);
    materialOf.set(source, tints);
    return index;
  };

  /** The sets of uvs of a geometry that a material reads */
  const uvsFor = (geometry: GeometryLike, material: number): (AttributeLike | undefined)[] => (uvPairs[material] ?? [0, 1]).map((channel) => geometry.attributes[UV_SETS[channel] ?? '']);

  /** The part of a geometry from index `start` on, `count` long, as a mesh for a material (the whole geometry: group -1) */
  const mesh = (given: GeometryLike | PosedGeometry, group: number, start: number, count: number, colored: boolean, material: number): number | undefined => {
    const key = `${group} ${colored} ${uvPairs[material]?.join(' ')}`;
    const known = meshesOf.get(given)?.get(key);
    if (known !== undefined) return known;
    // A posed geometry is its own geometry's mesh (read once, as any) with the vertices where the pose has them:
    // every pose of it has the very arrays of what a pose does not change, and where it is at rest
    const pose = 'pose' in given ? given.pose : undefined;
    const geometry = pose?.of ?? given;
    const position = geometry.attributes.position;
    if (!position) return undefined;
    const { normal } = geometry.attributes;
    const [uv, uv2] = uvsFor(geometry, material);
    const color = colored ? geometry.attributes.color : undefined;
    const index = geometry.index;
    const stamp = [position, normal, uv, uv2, color, index].flatMap((attribute) => (attribute ? [attribute, attribute.version] : [null])).concat(start, count);
    const made = readOnce(meshesRead, geometry, key, stamp, (): Mesh => {
      const made: Mesh = { positions: new Float32Array(position.count * 3) };
      for (let i = 0; i < position.count; i++) made.positions.set([position.getX(i), position.getY(i), position.getZ(i)], i * 3);
      if (normal) {
        made.normals = new Float32Array(position.count * 3);
        for (let i = 0; i < position.count; i++) made.normals.set([normal.getX(i), normal.getY(i), normal.getZ(i)], i * 3);
      }
      if (uv) {
        made.uvs = new Float32Array(position.count * 2);
        // three.js's v is ours: both count from the row the image's data starts with, once flipY is undone above
        for (let i = 0; i < position.count; i++) made.uvs.set([uv.getX(i), uv.getY(i)], i * 2);
      }
      if (uv2) {
        made.uvs2 = new Float32Array(position.count * 2);
        for (let i = 0; i < position.count; i++) made.uvs2.set([uv2.getX(i), uv2.getY(i)], i * 2);
      }
      if (color) {
        made.colors = new Float32Array(position.count * 4);
        for (let i = 0; i < position.count; i++) made.colors.set(colorOf(color, i), i * 4);
      }
      const end = Math.min(start + count, index ? index.count : position.count);
      const triangles = Math.max(0, Math.floor((end - start) / 3));
      made.indices = new Uint32Array(triangles * 3);
      for (let i = 0; i < triangles * 3; i++) made.indices[i] = index ? index.getX(start + i) : start + i;
      return made;
    });
    if (!made) return undefined;
    if (pose) posedOf.set(made.positions, made);
    const at = scene.meshes.push(pose ? { ...made, positions: pose.positions, ...(pose.normals ? { normals: pose.normals } : {}), rest: made.positions } : made) - 1;
    const parts = meshesOf.get(given) ?? new Map<string, number>();
    parts.set(key, at);
    meshesOf.set(given, parts);
    return at;
  };

  /** What the scene holds: a part of a geometry, its material, and where it is (three.js's matrix, column by column) */
  const placed: { geometry: GeometryLike; group: number; start: number; count: number; material: number; colored: boolean; matrix: ArrayLike<number> }[] = [];
  const lights: PunctualLight[] = [];
  const areaLights: AreaLight[] = [];
  const placeOf = (matrix: { elements: ArrayLike<number> }): Vec3 => [matrix.elements[12] ?? 0, matrix.elements[13] ?? 0, matrix.elements[14] ?? 0];
  const visit = (object: ObjectLike): void => {
    if (object.visible === false) return;
    const power = object.intensity ?? 1;
    // (a light that sends nothing is none: one switched off by its intensity costs no ray)
    if (object.color && power > 0 && (object.isPointLight || object.isSpotLight || object.isDirectionalLight)) {
      const color: Vec3 = [object.color.r * power, object.color.g * power, object.color.b * power];
      const position = placeOf(object.matrixWorld);
      const towards = object.target ? placeOf(object.target.matrixWorld) : position;
      const direction: Vec3 = [towards[0] - position[0], towards[1] - position[1], towards[2] - position[2]];
      const range = { ...(object.distance ? { range: object.distance } : {}), ...(object.radius && object.radius > 0 ? { radius: object.radius } : {}) };
      if (object.isPointLight) lights.push({ kind: 'point', position, intensity: color, ...range });
      else if (object.isSpotLight) {
        const angle = object.angle ?? Math.PI / 3;
        lights.push({ kind: 'spot', position, direction, intensity: color, cosOuter: Math.cos(angle), cosInner: Math.cos(angle * (1 - (object.penumbra ?? 0))), ...range });
      } else lights.push({ kind: 'directional', direction, irradiance: color, ...(sunAngle > 0 ? { angle: sunAngle } : {}) });
    }
    if (object.isRectAreaLight && object.color && power > 0) {
      // In its own space the rectangle lies along x and y and shines down -z
      const e = (i: number): number => object.matrixWorld.elements[i] ?? 0;
      const [w, h] = [(object.width ?? 10) / 2, (object.height ?? 10) / 2];
      areaLights.push({
        centre: placeOf(object.matrixWorld),
        halfU: [e(0) * w, e(1) * w, e(2) * w],
        halfV: [-e(4) * h, -e(5) * h, -e(6) * h],
        radiance: [object.color.r * power, object.color.g * power, object.color.b * power]
      });
    }
    if (object.isPoints) leaveOut('points', object);
    if (object.isSprite) leaveOut('sprite', object);
    if (object.isAmbientLight || object.isHemisphereLight || object.isLightProbe) leaveOut('ambientLight', object);
    if (object.isLine) leaveOut('line', object);
    if (object.isMesh && object.geometry && object.material) {
      const geometry = posed(object, object.geometry);
      for (const source of [object.material].flat()) for (const map of UNREAD_MAPS) if (source[map]) leaveOut('map', { name: map });
      // An InstancedMesh is drawn once for each of its matrices, after its own
      const copies = object.isInstancedMesh && object.instanceMatrix ? object.instanceMatrix.array : undefined;
      const colors = copies ? object.instanceColor : undefined;
      const drawn = copies
        ? Array.from({ length: object.count ?? 0 }, (_, i) => ({
            matrix: product(object.matrixWorld.elements, Array.from({ length: 16 }, (_, k) => copies[i * 16 + k] ?? 0)),
            tint: colors ? ([colors.getX(i), colors.getY(i), colors.getZ(i)] satisfies Vec3) : undefined
          }))
        : [{ matrix: object.matrixWorld.elements, tint: undefined }];
      for (const { matrix, tint } of drawn) {
        if (Array.isArray(object.material)) {
          const materials = object.material;
          (geometry.groups ?? []).forEach((group, i) => {
            const source = materials[group.materialIndex ?? 0];
            if (source) placed.push({ geometry, group: i, start: group.start, count: group.count, material: material(source, tint), colored: !!source.vertexColors, matrix });
          });
        } else {
          placed.push({ geometry, group: -1, start: 0, count: Infinity, material: material(object.material, tint), colored: !!object.material.vertexColors, matrix });
        }
      }
    }
    object.children.forEach(visit);
  };
  visit(root);
  if (lights.length > 0) scene.lights = lights;
  if (areaLights.length > 0) scene.areaLights = areaLights;

  if (instances) {
    for (const { geometry, group, start, count, material: materialIndex, colored, matrix: e } of placed) {
      const meshIndex = mesh(geometry, group, start, count, colored, materialIndex);
      if (meshIndex === undefined) continue;
      // three.js holds a matrix column by column; ours is the upper three rows, row by row
      const instance: Instance = { mesh: meshIndex, material: materialIndex, transform: Float32Array.from({ length: 12 }, (_, i) => e[(i % 4) * 4 + Math.floor(i / 4)] ?? 0) };
      scene.instances.push(instance);
    }
    return scene;
  }

  // One mesh in world space: three vertices for each triangle, each triangle naming its material
  const parts = placed.flatMap((part) => {
    const position = part.geometry.attributes.position;
    if (!position) return [];
    const index = part.geometry.index;
    const end = Math.min(part.start + part.count, index ? index.count : position.count);
    return [{ ...part, position, index, triangles: Math.max(0, Math.floor((end - part.start) / 3)) }];
  });
  const total = parts.reduce((sum, part) => sum + part.triangles, 0);
  const whole: Mesh & { positions: Float32Array; normals: Float32Array; uvs: Float32Array; materials: Uint32Array } = { positions: new Float32Array(total * 9), normals: new Float32Array(total * 9), uvs: new Float32Array(total * 6), materials: new Uint32Array(total) };
  const uvs2 = parts.some((part) => uvsFor(part.geometry, part.material)[1]) ? new Float32Array(total * 6) : undefined;
  const colors = parts.some((part) => part.colored && part.geometry.attributes.color) ? new Float32Array(total * 12).fill(1) : undefined;
  if (uvs2) whole.uvs2 = uvs2;
  if (colors) whole.colors = colors;
  const { positions, normals, uvs, materials } = whole;
  // A triangle's corners in world space, before they are rounded into the mesh
  const world = new Float64Array(9);
  let triangle = 0;
  for (const { geometry, position, index, start, triangles, material: materialIndex, colored, matrix } of parts) {
    const e = (i: number): number => matrix[i] ?? 0;
    const [e0, e1, e2, e4, e5, e6, e8, e9, e10, e12, e13, e14] = [e(0), e(1), e(2), e(4), e(5), e(6), e(8), e(9), e(10), e(12), e(13), e(14)];
    // Normals go to world space by the matrix of cofactors (the inverse transposed, but for a factor)
    const [c0, c1, c2] = [e5 * e10 - e6 * e9, e6 * e8 - e4 * e10, e4 * e9 - e5 * e8];
    const [c3, c4, c5] = [e2 * e9 - e1 * e10, e0 * e10 - e2 * e8, e1 * e8 - e0 * e9];
    const [c6, c7, c8] = [e1 * e6 - e2 * e5, e2 * e4 - e0 * e6, e0 * e5 - e1 * e4];
    // A matrix that mirrors turns a triangle's front to its back: two corners change places to keep it
    const mirrors = e0 * c0 + e1 * c1 + e2 * c2 < 0;
    const sign = mirrors ? -1 : 1;
    const { normal } = geometry.attributes;
    const [uv, uv2] = uvsFor(geometry, materialIndex);
    const color = colored ? geometry.attributes.color : undefined;
    // (the arrays are written a number at a time: this loop is the page's own thread for every triangle of the scene)
    for (let t = 0; t < triangles; t++, triangle++) {
      materials[triangle] = materialIndex;
      for (let k = 0; k < 3; k++) {
        const corner = mirrors && k > 0 ? 3 - k : k;
        const v = index ? index.getX(start + t * 3 + corner) : start + t * 3 + corner;
        const x = position.getX(v);
        const y = position.getY(v);
        const z = position.getZ(v);
        const at = triangle * 9 + k * 3;
        positions[at] = world[k * 3] = e0 * x + e4 * y + e8 * z + e12;
        positions[at + 1] = world[k * 3 + 1] = e1 * x + e5 * y + e9 * z + e13;
        positions[at + 2] = world[k * 3 + 2] = e2 * x + e6 * y + e10 * z + e14;
        if (uv) {
          uvs[triangle * 6 + k * 2] = uv.getX(v);
          uvs[triangle * 6 + k * 2 + 1] = uv.getY(v);
        }
        if (uv2 && uvs2) {
          uvs2[triangle * 6 + k * 2] = uv2.getX(v);
          uvs2[triangle * 6 + k * 2 + 1] = uv2.getY(v);
        }
        if (color && colors) colors.set(colorOf(color, v), triangle * 12 + k * 4);
        if (normal) {
          const nx = normal.getX(v);
          const ny = normal.getY(v);
          const nz = normal.getZ(v);
          normals[at] = sign * (c0 * nx + c3 * ny + c6 * nz);
          normals[at + 1] = sign * (c1 * nx + c4 * ny + c7 * nz);
          normals[at + 2] = sign * (c2 * nx + c5 * ny + c8 * nz);
        }
      }
      if (!normal) {
        // No normals: the triangle's own, so that it is shaded flat
        const [ax, ay, az] = [(world[3] ?? 0) - (world[0] ?? 0), (world[4] ?? 0) - (world[1] ?? 0), (world[5] ?? 0) - (world[2] ?? 0)];
        const [bx, by, bz] = [(world[6] ?? 0) - (world[0] ?? 0), (world[7] ?? 0) - (world[1] ?? 0), (world[8] ?? 0) - (world[2] ?? 0)];
        const [fx, fy, fz] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
        for (let k = 0; k < 3; k++) {
          normals[triangle * 9 + k * 3] = fx;
          normals[triangle * 9 + k * 3 + 1] = fy;
          normals[triangle * 9 + k * 3 + 2] = fz;
        }
      }
    }
  }
  if (total > 0) {
    scene.meshes.push(whole);
    scene.instances.push({ mesh: 0, material: 0 });
  }
  return scene;
}
