// Turns a scene description into the buffers both renderers trace: the CPU reference reads them as they are, and the
// GPU renderer uploads them as they are, so what the tests check on the CPU is what the shader is given.
//
// Four buffers, all read-only while rendering (a device's default limit is 8 storage buffers for a shader stage; the
// GPU renderer has the attributes after the tables in one buffer, and adds five of its own: gpu/wgsl/bindings.ts):
//   nodes       the tree over the instances (root: node 0), then one tree for each mesh over its triangles
//   triangles   corners in the mesh's space, in the order the mesh's tree holds the triangles
//   attributes  what shading reads at a hit, for each triangle in the same order (the corners' normals and uvs)
//   tables      a header, then the instances (in their tree's order), the materials, the lights, the textures'
//               records and what else changes when a thing moves (the head); then what the scene's parts alone
//               decide: what the microfacets send back (albedo.ts), the sky's table, the pictures (writeTables)
// Every record is a multiple of four 32-bit words; layout.ts says what each holds. The textures' pixels are apart, one
// layer for each texture, all layers as large as the largest texture (a texture fills its layer from the top left).
//
// In this file: what is made and the stages that make it (prepareScene), the FEATURE_ bits and what decides each
// (sceneFeatures), what a material's numbers say, then the stages in their order, and last how the tables are read
// back. The first three buffers are made in geometry.ts.
import { ALBEDO_SIZE, ALBEDO_WORDS, albedoTable, glassTable } from './albedo.ts';
import { environmentTable, pictureOf, pictureTable } from './environment.ts';
import { joinMeshes, type MeshPart, type Placed, placeMeshes, type Placing, prepareMeshes, type PreparedMesh, worldTriangles } from './geometry.ts';
import { BACKDROP, BACKDROP_WORDS, BALLS, BALL_WORDS, EMITTER, EXTRA_WORDS, FOG, FOG_WORDS, HEADER, HEADER_WORDS, INSTANCE, INSTANCE_WORDS, LIGHT_WORDS, MATERIAL, MATERIAL_WORDS, PUNCTUAL, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS, put } from './layout.ts';
import type { AreaLight, Material, PunctualLight, Rotation, Scene, Texture, Wrap } from './scene.ts';
import { add, at, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec.ts';

export interface PreparedScene {
  nodes: ArrayBuffer;
  triangles: Float32Array;
  /** The triangles where they are at rest, where the scene says it (Mesh.rest) */
  rest?: Float32Array;
  attributes: Float32Array;
  tables: ArrayBuffer;
  /** The bytes of the tables, from their start, that hold what changes when a thing moves, a light or a material changes */
  head: number;
  textures: TexturePixels;
  /** The FEATURE_ bits of what the scene uses */
  features: number;
  /** Balls around the surfaces that are links (causticLink): the centre and radius of each; none without FEATURE_CAUSTICS */
  links: [number, number, number, number][];
  /** Whether a render may choose to go on without the light's kernel (RenderOptions.caustics): CAUSTIC_TRIED_ANGLE */
  tried: boolean;
  /** The box around the solids a path may be within (FEATURE_WITHIN): its least corner, then its greatest; none without */
  solids?: number[];
}

/** The textures' pixels: `layers` images of width × height, r, g, b, a bytes, one after the other (at least one) */
export interface TexturePixels {
  width: number;
  height: number;
  layers: number;
  data: Uint8Array;
}

/**
 * What a scene's meshes and pictures give, wherever its things are: all of a scene's making ready that takes long.
 * The sky's table and the background's picture where the scene has them (environmentMap, backgroundMap).
 */
export interface SceneParts {
  meshes: PreparedMesh[];
  sky?: SkyTable;
  picture?: ArrayBuffer;
}

export function sceneParts(scene: Scene): SceneParts {
  return { meshes: prepareMeshes(scene.meshes), ...skyParts(scene) };
}

/** What a scene's sky and its background's picture give; `sky`, `picture`: those at hand, which are the scene's */
export function skyParts(scene: Scene, sky = scene.environmentMap && environmentTable(scene.environmentMap), picture?: ArrayBuffer): Pick<SceneParts, 'sky' | 'picture'> {
  // (a background that is the sky's own map has the texels of its table)
  const seen = picture ?? (scene.backgroundMap && (sky && scene.backgroundMap === scene.environmentMap ? pictureOf(sky.table) : pictureTable(scene.backgroundMap)));
  return { ...(sky ? { sky } : {}), ...(seen ? { picture: seen } : {}) };
}

/**
 * What of a prepared scene changes when its things move, its lights or its materials change (`nodes`: the tree over
 * the instances alone): the meshes' trees, the triangles, their attributes and the textures' pixels stay, but those
 * of the meshes that are posed otherwise (`posed`: their parts of the scene's buffers)
 */
export type PlacedScene = Omit<PreparedScene, 'triangles' | 'rest' | 'attributes' | 'textures'> & { posed?: MeshPart[] };

/** The bytes of the tables of a scene that was placed, and of their head (PreparedScene.head) */
export interface TablesKept {
  bytes: number;
  head: number;
}

/**
 * That of a scene whose parts are at hand: of the scene only what its meshes' arrays, its textures' pixels and its
 * pictures do not hold is read, so a scene without them serves (preparing.ts). kept: the tables of a scene placed
 * over the same parts, which the caller still has; where these come out as long, with as long a head, they are
 * the same after the head, and `tables` is the head alone.
 */
export function placeScene(scene: Scene, parts: SceneParts, kept?: TablesKept): PlacedScene {
  checkScene(scene, parts.meshes);
  const placing = placeMeshes(parts.meshes, scene.instances);
  const emitters = emittingTriangles(placing.instances, scene.materials, scene.areaLights ?? []);
  const links = findLinks(scene, placing.asListed, emitters, parts.sky);
  const features = sceneFeatures(scene, parts, placing.instances, links);
  const tables = writeTables(scene, parts, placing, emitters, links, features, kept);
  const solids = (features & FEATURE_WITHIN) !== 0 ? solidsBox(scene, placing.asListed) : undefined;
  return { nodes: placing.top, ...tables, features, links: links.balls, tried: links.tried, ...(solids ? { solids } : {}) };
}

export function prepareScene(scene: Scene, parts: SceneParts = sceneParts(scene)): PreparedScene {
  const placed = placeScene(scene, parts);
  return { ...placed, ...joinMeshes(parts.meshes, placed.nodes), textures: texturePixels(scene.textures ?? []) };
}

// ---- The features: what a scene can use that costs shader code. The renderer leaves out what the scene does not
// use. One bit each, here in the bits' order; 8388608 is free. What a render adds by its camera and its
// options is not among them (gpu/wgsl/storage.ts RENDER).

/** A material has a normal texture, a texture of roughness (with metallic or alone) or an emissive texture */
export const FEATURE_MAPS = 1;
export const FEATURE_SPECULAR = 2;
export const FEATURE_METAL = 4;
/** Shading normals that are not the triangles' own: smooth meshes and normal textures */
export const FEATURE_NORMALS = 8;
export const FEATURE_TRANSMISSION = 16;
export const FEATURE_ENVIRONMENT = 32;
/** Point, spot and directional lights */
export const FEATURE_PUNCTUAL = 64;
export const FEATURE_SIDES = 128;
/** The dielectric's layer with a colour or an index of refraction of its own */
export const FEATURE_TINT = 256;
export const FEATURE_COAT = 512;
export const FEATURE_AREA = 1024;
export const FEATURE_SHEEN = 2048;
export const FEATURE_BLEND = 4096;
export const FEATURE_IRIDESCENCE = 8192;
export const FEATURE_UV_TRANSFORM = 16384;
export const FEATURE_ANISOTROPY = 32768;
/**
 * The scene has links (causticLink) and a lamp the light's kernel covers (gpu/wgsl/light.ts): that kernel finds
 * the light that meets a link first, and the path's kernel leaves it its share; it leaves photons at the first rough
 * surface after links, which the paths that see that surface through links gather. The lamps it covers: every point,
 * spot and directional light, and with FEATURE_CAUSTIC_LAMPS the surfaces that emit. Not among ALL_FEATURES: a scene without
 * links has nothing for them.
 */
export const FEATURE_CAUSTICS = 65536;
export const FEATURE_CAUSTIC_LAMPS = 131072;
/**
 * A solid takes from the light that crosses it (Material.attenuationColor) without scattering it: a path keeps which
 * such solid it is within, so what lies in a liquid is seen through the liquid (gpu/wgsl/media.ts within)
 */
export const FEATURE_WITHIN = 262144;
/** A material that emits is not there everywhere (an alpha cutoff, or partly there) */
export const FEATURE_LIGHT_HOLES = 524288;
/**
 * The links are in more than one ball (FEATURE_CAUSTICS): the light's kernel aims at each by what its paths brought
 * the picture (gpu/aims.ts). Not among ALL_FEATURES, as FEATURE_CAUSTICS.
 */
export const FEATURE_AIMS = 8388608;
/** A texture is read with the second set of uvs */
export const FEATURE_UV2 = 1048576;
/** A mesh has colours at its vertices */
export const FEATURE_COLORS = 2097152;
/**
 * A material has a texture for one of its layers (the coat, sheen, specular, transmission, iridescence, anisotropy)
 * or a texture of roughness or of metallic alone
 */
export const FEATURE_LAYER_MAPS = 4194304;
/** Camera rays see a background that is not the environment (Scene.background, Scene.backgroundMap) */
export const FEATURE_BACKGROUND = 16777216;
/** The environment map is turned (Scene.environmentRotation) */
export const FEATURE_SKY_TURN = 33554432;
/** A clear coat has a normal of its own: that of its normal texture, or the surface's without its normal texture */
export const FEATURE_COAT_NORMAL = 67108864;
/**
 * Some of a surface's light leaves on its far side spread as the diffuse part spreads it: diffuse transmission, and
 * a thin wall of glass that scatters (Material.scatterColor)
 */
export const FEATURE_DIFFUSE_TRANSMISSION = 134217728;
/** Glass scatters: a thin wall as FEATURE_DIFFUSE_TRANSMISSION says, a solid inside (Material.scatterColor) */
export const FEATURE_SCATTER = 268435456;
/** Solid glass bends colours apart (Material.dispersion) */
export const FEATURE_DISPERSION = 536870912;
/** Fog fills the scene (Scene.fog) */
export const FEATURE_FOG = 1073741824;
/**
 * The scene has panes (paneOf): paths, ways to a light and the light's kernel cross a pane as though it were not
 * there, by the share it lets through
 */
export const FEATURE_PANES = 2 ** 31;
/** As a u32: FEATURE_PANES is the top bit, which JavaScript's bitwise operators give a minus sign */
export const ALL_FEATURES =
  (FEATURE_MAPS | FEATURE_SPECULAR | FEATURE_METAL | FEATURE_NORMALS | FEATURE_TRANSMISSION | FEATURE_WITHIN | FEATURE_ENVIRONMENT | FEATURE_PUNCTUAL | FEATURE_SIDES | FEATURE_TINT | FEATURE_COAT | FEATURE_AREA | FEATURE_SHEEN | FEATURE_BLEND | FEATURE_IRIDESCENCE | FEATURE_UV_TRANSFORM | FEATURE_ANISOTROPY | FEATURE_LIGHT_HOLES | FEATURE_UV2 | FEATURE_COLORS | FEATURE_LAYER_MAPS | FEATURE_BACKGROUND | FEATURE_SKY_TURN | FEATURE_COAT_NORMAL | FEATURE_DIFFUSE_TRANSMISSION | FEATURE_SCATTER | FEATURE_DISPERSION | FEATURE_FOG | FEATURE_PANES) >>> 0;

/** Whether a path keeps that it is within this material (FEATURE_WITHIN): clear glass with a body that takes from the light */
const isSolid = (material: Material): boolean =>
  (material.transmission ?? 0) > 0 && !thinOf(material) && scatterStrength(material) === 0 && Number.isFinite(material.attenuationDistance ?? Infinity) && (material.attenuationColor ?? [1, 1, 1]).some((c) => c < 1);

/**
 * Which of an instance's triangles are of the materials `wanted`, as a key: by its mesh's own materials and, for the
 * triangles that name none, by the instance's
 */
const wantedKey = ({ mesh, material }: Placed, wanted: boolean[]): string => `${wanted[material] ? 1 : 0}${mesh.ownMaterials ? wanted.slice(0, mesh.lastMaterial + 1).map(Number).join('') : ''}`;

/** An instance of the same mesh where the mesh is: its triangles in the mesh's own space */
const unmoved = (instance: Placed): Placed => ({ ...instance, toWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] });

/** m (3 rows of 4) applied to the point at `from` of `points`, into `to` at `at` */
function moveInto(m: ArrayLike<number>, points: Float64Array, from: number, to: Float64Array, at: number): void {
  const x = points[from] ?? 0;
  const y = points[from + 1] ?? 0;
  const z = points[from + 2] ?? 0;
  to[at] = (m[0] ?? 0) * x + (m[1] ?? 0) * y + (m[2] ?? 0) * z + (m[3] ?? 0);
  to[at + 1] = (m[4] ?? 0) * x + (m[5] ?? 0) * y + (m[6] ?? 0) * z + (m[7] ?? 0);
  to[at + 2] = (m[8] ?? 0) * x + (m[9] ?? 0) * y + (m[10] ?? 0) * z + (m[11] ?? 0);
}

// A mesh's box around its triangles of solid materials, in its own space (the eight corners; none: no such
// triangle), found once for the mesh and for which of its materials are solid
const solidCorners = new WeakMap<PreparedMesh, Map<string, Float64Array | null>>();

/**
 * The box around the triangles of such materials: only a camera in it can be within one (gpu/kernels.ts
 * paramsBlock). Around each mesh's own box as its instance places it, which may be a little more.
 */
function solidsBox(scene: Scene, instances: Placed[]): number[] {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const solid = scene.materials.map(isSolid);
  const point = new Float64Array(3);
  for (const instance of instances) {
    const key = wantedKey(instance, solid);
    const known = solidCorners.get(instance.mesh) ?? new Map<string, Float64Array | null>();
    let corners = known.get(key);
    if (corners === undefined) {
      const own = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const triangle of worldTriangles(unmoved(instance), solid)) {
        for (const corner of triangle.corners) {
          corner.forEach((v, k) => {
            own[k] = Math.min(own[k] ?? 0, v);
            own[3 + k] = Math.max(own[3 + k] ?? 0, v);
          });
        }
      }
      corners = at(own, 0) <= at(own, 3) ? Float64Array.from({ length: 24 }, (_, i) => at(own, (i % 3) + ((Math.floor(i / 3) >> (i % 3)) & 1 ? 3 : 0))) : null;
      known.set(key, corners);
      solidCorners.set(instance.mesh, known);
    }
    if (!corners) continue;
    for (let c = 0; c < 24; c += 3) {
      moveInto(instance.toWorld, corners, c, point, 0);
      point.forEach((v, k) => {
        box[k] = Math.min(box[k] ?? 0, v);
        box[3 + k] = Math.max(box[3 + k] ?? 0, v);
      });
    }
  }
  return box;
}

/** The FEATURE_ bits of what a scene uses */
function sceneFeatures(scene: Scene, parts: SceneParts, instances: Placed[], links: Links): number {
  const textures = scene.textures ?? [];
  let features = 0;
  // What lights the scene and what the camera sees
  if (parts.sky) features |= FEATURE_ENVIRONMENT;
  if (scene.lights?.length) features |= FEATURE_PUNCTUAL;
  if (scene.areaLights?.length) features |= FEATURE_AREA;
  if (scene.background || parts.picture) features |= FEATURE_BACKGROUND;
  if (parts.sky && scene.environmentRotation && scene.environmentRotation.some((x, i) => x !== UNTURNED[i])) features |= FEATURE_SKY_TURN;
  if ((scene.fog?.density ?? 0) > 0) features |= FEATURE_FOG;
  // The materials, the meshes that have an instance, the textures
  for (const material of scene.materials) features |= materialFeatures(material, textures);
  if (instances.some((instance) => instance.mesh.smooth)) features |= FEATURE_NORMALS;
  if (instances.some((instance) => instance.mesh.colored)) features |= FEATURE_COLORS;
  if (textures.some((texture) => texture.set === 1)) features |= FEATURE_UV2;
  // The links, where the light's kernel covers a lamp (findLinks)
  if (links.balls.length > 0) features |= FEATURE_CAUSTICS | (links.lamps ? FEATURE_CAUSTIC_LAMPS : 0) | (links.balls.length > 1 ? FEATURE_AIMS : 0);
  return features;
}

/** The FEATURE_ bits one material asks for */
function materialFeatures(material: Material, textures: Texture[]): number {
  const has = (...named: (number | undefined)[]): boolean => named.some((texture) => texture !== undefined);
  let features = 0;
  if (has(material.normalTexture, material.metallicRoughnessTexture, material.roughnessTexture, material.emissiveTexture)) features |= FEATURE_MAPS;
  if (has(...layerTextures(material), material.roughnessTexture, material.metallicTexture)) features |= FEATURE_LAYER_MAPS;
  if (texturesOf(material).some((texture) => textures[texture]?.transform)) features |= FEATURE_UV_TRANSFORM;
  if (material.normalTexture !== undefined) features |= FEATURE_NORMALS;
  if (material.metallic > 0) features |= FEATURE_METAL;
  if ((material.transmission ?? 0) > 0) features |= FEATURE_TRANSMISSION;
  if (isSolid(material)) features |= FEATURE_WITHIN;
  if (material.side || material.emitsBothWays) features |= FEATURE_SIDES;
  if (material.specularColor || material.specularColorTexture !== undefined || (material.ior ?? 1.5) !== 1.5) features |= FEATURE_TINT;
  if ((material.clearcoat ?? 0) > 0) features |= FEATURE_COAT;
  if ((material.clearcoat ?? 0) > 0 && has(material.normalTexture, material.clearcoatNormalTexture)) features |= FEATURE_COAT_NORMAL;
  if (material.sheenColor && Math.max(...material.sheenColor) > 0) features |= FEATURE_SHEEN;
  if ((material.specular ?? 1) > 0 && (material.metallic < 1 || has(material.metallicRoughnessTexture, material.metallicTexture))) features |= FEATURE_SPECULAR;
  if ((material.alphaCutoff !== undefined || material.blend) && luminance(material.emission) > 0) features |= FEATURE_LIGHT_HOLES;
  if (material.blend) features |= FEATURE_BLEND;
  if ((material.iridescence ?? 0) > 0) features |= FEATURE_IRIDESCENCE;
  if ((material.anisotropy ?? 0) > 0) features |= FEATURE_ANISOTROPY;
  if ((material.diffuseTransmission ?? 0) > 0) features |= FEATURE_DIFFUSE_TRANSMISSION;
  if (scatterStrength(material) > 0) features |= FEATURE_SCATTER | (thinOf(material) ? FEATURE_DIFFUSE_TRANSMISSION : 0);
  if (dispersionSpread(material) > 0) features |= FEATURE_DISPERSION;
  if (paneOf(material)) features |= FEATURE_PANES;
  return features;
}

// ---- What a material's numbers say

/** How bright a colour is (linear sRGB) */
export const luminance = (c: Vec3): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** The textures of a material's layers */
const layerTextures = (material: Material): (number | undefined)[] => [
  material.clearcoatTexture,
  material.clearcoatRoughnessTexture,
  material.sheenColorTexture,
  material.sheenRoughnessTexture,
  material.specularTexture,
  material.specularColorTexture,
  material.transmissionTexture,
  material.iridescenceTexture,
  material.iridescenceThicknessTexture,
  material.anisotropyTexture
];
/** The textures of what leaves on the far side */
const farTextures = (material: Material): (number | undefined)[] => [material.diffuseTransmissionTexture, material.diffuseTransmissionColorTexture, material.scatterColorTexture, material.scatterStrengthTexture];
/** Every texture a material names */
const texturesOf = (material: Material): number[] =>
  [material.baseColorTexture, material.normalTexture, material.clearcoatNormalTexture, material.metallicRoughnessTexture, material.roughnessTexture, material.metallicTexture, material.emissiveTexture, ...layerTextures(material), ...farTextures(material)].filter(
    (texture) => texture !== undefined
  );

/** The sides emission leaves: 1 for the front, 2 for the back, added; 4 more where the vertices' colours multiply it */
const emittingSides = (material: Material): number => {
  const sides = luminance(material.emission) > 0 ? (material.side !== 'back' ? 1 : 0) | (material.emitsBothWays && material.side !== 'front' ? 2 : 0) : 0;
  return sides && material.emissionColored ? sides | 4 : sides;
};
/**
 * Whether glass is a thin wall: light leaves it where it came in. At an index of 1 light does not bend: a thin wall
 * is the same, and has no direction that divides by zero.
 */
const thinOf = (material: Material): boolean => material.thinWalled === true || (material.ior ?? 1.5) < 1.0001;
/**
 * Whether glass is a pane: a smooth thin wall with nothing on it that bends or scatters light, so that what crosses
 * it keeps its direction and only takes its colour and what it reflects (FEATURE_PANES). Its base colour may have a
 * texture.
 */
const paneOf = (material: Material): boolean =>
  thinOf(material) &&
  (material.transmission ?? 0) > 0 &&
  material.roughness * material.roughness <= LEAST_ALPHA &&
  [material.normalTexture, material.metallicRoughnessTexture, material.roughnessTexture, material.metallicTexture, material.transmissionTexture].every((texture) => texture === undefined) &&
  !((material.clearcoat ?? 0) > 0 || (material.sheenColor !== undefined && Math.max(...material.sheenColor) > 0) || (material.iridescence ?? 0) > 0 || (material.anisotropy ?? 0) > 0 || (material.diffuseTransmission ?? 0) > 0) &&
  luminance(material.emission) === 0 &&
  scatterStrength(material) === 0 &&
  material.alphaCutoff === undefined &&
  !material.blend;
/**
 * The strength of a material's scattering: 0 where it has none (no colour, a black one, or no glass). Glass that
 * scatters inside is not a link: the light's kernel has no medium.
 */
const scatterStrength = (material: Material): number => (material.scatterColor && Math.max(...material.scatterColor) > 0 && (material.transmission ?? 0) > 0 ? (material.scatterStrength ?? 1) : 0);
/**
 * Half of n_F − n_C of solid glass, by glTF's dispersion: (ior − 1) / Abbe number, the Abbe number 20 / dispersion;
 * 0 for none. The index at a wavelength is ior + 2 × this × where the wavelength puts it (spectrum.ts).
 */
const dispersionSpread = (material: Material): number => ((material.transmission ?? 0) > 0 && !thinOf(material) && (material.dispersion ?? 0) > 0 ? ((material.ior ?? 1.5) - 1) * 0.025 * (material.dispersion ?? 0) : 0);
/** The least alpha of a surface's facets: a roughness under its root (0.032) is drawn with it */
export const LEAST_ALPHA = 1e-3;
/**
 * At the least alpha no facet leans further from the surface than this many alphas (0.57°). GGX has 1 in 101 of its
 * facets beyond, as far as 90°, which no smooth surface has: a path that took one of them and then reached a small
 * lamp or the sun by way of further smooth surfaces was a single bright pixel, since no other path finds that light.
 */
export const SMOOTH_TAIL = 10;
/** Below this roughness a metal or clear glass is a link (causticLink) */
export const CAUSTIC_ROUGHNESS = 0.25;
/**
 * Whether light that meets the material is followed from the lamp's side: a smooth metal or clear glass, by the
 * material's own numbers and not its textures (the shader's causticLink is the same test)
 */
export const causticLink = (material: Material): boolean => material.roughness < CAUSTIC_ROUGHNESS && (material.metallic > 0.5 || ((material.transmission ?? 0) > 0.5 && !(scatterStrength(material) > 0 && !thinOf(material))));

// ---- The check

/**
 * Throws where the scene names a mesh, a material or a texture it does not have, and where a material has two
 * textures of roughness or of metallic, or an index of refraction below 1
 */
function checkScene(scene: Scene, meshes: PreparedMesh[]): void {
  const textures = scene.textures ?? [];
  scene.instances.forEach((instance, i) => {
    if (!meshes[instance.mesh] || !scene.materials[instance.material]) throw new Error(`Instance ${i} names a mesh or a material the scene does not have`);
  });
  meshes.forEach((mesh, i) => {
    if (mesh.lastMaterial >= scene.materials.length) throw new Error(`Mesh ${i} names a material the scene does not have`);
  });
  scene.materials.forEach((material, i) => {
    if (material.metallicRoughnessTexture !== undefined && (material.roughnessTexture !== undefined || material.metallicTexture !== undefined)) throw new Error(`Material ${i} has a metallic-roughness texture and one of roughness or metallic alone`);
    if (texturesOf(material).some((texture) => !textures[texture])) throw new Error(`Material ${i} names a texture the scene does not have`);
    if (!((material.ior ?? 1.5) >= 1)) throw new Error(`Material ${i} has an index of refraction below 1`);
  });
}

// ---- The surfaces that emit

/** A triangle that emits, in world space: one of a mesh's, or half of a rectangle of light */
interface Emitter {
  corner: Vec3;
  /** From that corner to the two others */
  edge1: Vec3;
  edge2: Vec3;
  area: number;
  emission: Vec3;
  /** Luminance × area of this one and of all before it */
  sum: number;
  /** The triangle's number among the scene's; 0 for a rectangle's, which is in no mesh */
  triangle: number;
  /** The number of its material: a rectangle has one of its own after the scene's (rectangleMaterial) */
  material: number;
}

/**
 * The emitting triangles in the order of their records: the meshes', instance by instance as given and triangle by
 * triangle, then the rectangles' two each
 */
function emittingTriangles(instances: Placed[], materials: Material[], rectangles: AreaLight[]): Emitter[] {
  const emitters: Emitter[] = [];
  let sum = 0;
  const emits = materials.map((material) => emittingSides(material) > 0);
  for (const instance of instances) {
    for (const { triangle, material, corners } of worldTriangles(instance, emits)) {
      const emission = materials[material]?.emission;
      const edge1 = sub(corners[1], corners[0]);
      const edge2 = sub(corners[2], corners[0]);
      const area = length(cross(edge1, edge2)) / 2;
      if (!emission || !(area > 0)) continue;
      sum += luminance(emission) * area;
      emitters.push({ corner: corners[0], edge1, edge2, area, emission, sum, triangle: instance.firstTriangle + triangle, material });
    }
  }
  rectangles.forEach((light, i) => {
    const diagonal = add(light.halfU, light.halfV);
    const area = length(cross(light.halfU, light.halfV)) * 2;
    if (!(area > 0 && luminance(light.radiance) > 0)) throw new Error(`Area light ${i} has no size or no light`);
    for (const sign of [1, -1]) {
      sum += luminance(light.radiance) * area;
      emitters.push({ corner: add(light.centre, scale(diagonal, -sign)), edge1: scale(light.halfU, 2 * sign), edge2: scale(light.halfV, 2 * sign), area, emission: light.radiance, sum, triangle: 0, material: materials.length + i });
    }
  });
  return emitters;
}

/** The material of a rectangle of light: it only emits */
const rectangleMaterial = (light: AreaLight): Material => ({ baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: light.radiance });

// ---- The links, and the lamps the light's kernel covers

/**
 * The surfaces that emit are covered when, seen from the middle of the links, they fill no more than this solid
 * angle (steradians): larger lamps the paths from the eye find well, and the light's kernel only costs (measured:
 * scripts/pathtracer/scoreboard.md).
 */
export const CAUSTIC_LAMP_ANGLE = 0.25;
/**
 * The environment map is a lamp of the light's kernel when its brightest texels are at least this many times its
 * mean: a sun in the picture throws caustics through the links. The rest of a sky the paths from the eye find well.
 */
export const SKY_LAMP_PEAK = 100;
/**
 * A render can choose whether the light's kernel stays (RenderOptions.caustics) where each light that kernel covers
 * fills at least this solid angle (steradians): the emitting surfaces of one material together, seen from the middle
 * of the links, and a directional light's disc. A smaller light the eye's paths meet through a link so seldom that
 * the few samples the choice is made from do not show what they would add (measured:
 * scripts/pathtracer/scoreboard.md), and the kernel always stays: so too with a point or spot light, and with a sun
 * in the environment map.
 */
export const CAUSTIC_TRIED_ANGLE = 0.01;
/** The most balls the links are gathered in: the light's kernel aims at each */
export const CAUSTIC_BALLS = 8;

type SkyTable = ReturnType<typeof environmentTable>;

/** What the light's kernel is given */
interface Links {
  /** Balls around the links: the centre and radius of each. None where the scene has no link, or no lamp that kernel covers. */
  balls: [number, number, number, number][];
  /** Whether that kernel covers the surfaces that emit (CAUSTIC_LAMP_ANGLE) */
  lamps: boolean;
  /** Whether it covers the environment map (SKY_LAMP_PEAK) */
  skyLamp: boolean;
  /** Whether every light it covers is large enough for a render to choose by (CAUSTIC_TRIED_ANGLE) */
  tried: boolean;
}

// A mesh's triangles of link materials: their corners in the mesh's own space (nine numbers a triangle) and the
// group each is in (cutInGroups), found once for the mesh and for which of its materials are links
interface LinkGroups {
  corners: Float64Array;
  groupOf: Uint8Array;
  groups: number;
}
const linkGroups = new WeakMap<PreparedMesh, Map<string, LinkGroups>>();

function linkGroupsOf(instance: Placed, isLink: boolean[]): LinkGroups {
  const key = wantedKey(instance, isLink);
  const known = linkGroups.get(instance.mesh) ?? new Map<string, LinkGroups>();
  let groups = known.get(key);
  if (!groups) {
    // The corners in room that doubles
    let corners = new Float64Array(9 * 1024);
    let held = 0;
    for (const triangle of worldTriangles(unmoved(instance), isLink)) {
      if (held + 9 > corners.length) {
        const more = new Float64Array(corners.length * 2);
        more.set(corners);
        corners = more;
      }
      for (const point of triangle.corners) for (let k = 0; k < 3; k++) corners[held++] = point[k] ?? 0;
    }
    corners = corners.slice(0, held);
    groups = { corners, ...cutInGroups(corners, 3) };
    known.set(key, groups);
    linkGroups.set(instance.mesh, known);
  }
  return groups;
}

// The links as they were last placed, by which meshes' links are where: a scene whose links stay where they are,
// while other things move, finds them here
let placedLinks: { key: string; box: number[]; balls: () => [number, number, number, number][] } | undefined;
const meshNumbers = new WeakMap<PreparedMesh, number>();
let meshesNumbered = 0;

/**
 * The box around the links (min x y z, max x y z; least above greatest: none) and, when asked, the balls around
 * their groups. Each mesh's links are cut into groups once, in its own space; where more than one instance has
 * links, the scene's groups are cut from those, each by its box as it is placed. So no triangle is sorted again
 * when a thing moves. `instances`: in the order the scene lists them (cutInGroups settles cuts that gain the same
 * by the order).
 */
function placeLinks(instances: Placed[], isLink: boolean[]): { box: number[]; balls: () => [number, number, number, number][] } {
  const linked = instances.flatMap((instance) => {
    const groups = linkGroupsOf(instance, isLink);
    return groups.groups > 0 ? [{ instance, ...groups }] : [];
  });
  const key = linked
    .map(({ instance }) => {
      const number = meshNumbers.get(instance.mesh) ?? meshesNumbered++;
      meshNumbers.set(instance.mesh, number);
      return `${number} ${wantedKey(instance, isLink)} ${Array.from(instance.toWorld).join(' ')}`;
    })
    .join('|');
  if (placedLinks?.key === key) return placedLinks;

  // The links' corners in world space, nine numbers a triangle, and the group each triangle is in: its mesh's
  // groups, counted on from instance to instance. Each group's box, and the box of all.
  const corners = new Float64Array(linked.reduce((sum, { corners: own }) => sum + own.length, 0));
  let groupOf = new Uint32Array(corners.length / 9);
  let groups = linked.reduce((sum, { groups: count }) => sum + count, 0);
  const boxes = new Float64Array(groups * 6);
  for (let g = 0; g < groups; g++) for (let k = 0; k < 6; k++) boxes[g * 6 + k] = k < 3 ? Infinity : -Infinity;
  let held = 0;
  let first = 0;
  for (const { instance, corners: own, groupOf: within, groups: count } of linked) {
    // (this loop and ballsOf's are all that grows with the triangles when a link moves: written out, no calls)
    const m = Float64Array.from(instance.toWorld);
    const [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11] = [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, m[3] ?? 0, m[4] ?? 0, m[5] ?? 0, m[6] ?? 0, m[7] ?? 0, m[8] ?? 0, m[9] ?? 0, m[10] ?? 0, m[11] ?? 0];
    for (let t = 0; t < within.length; t++) {
      const g = (first + (within[t] ?? 0)) * 6;
      groupOf[held / 9 + t] = g / 6;
      for (let c = t * 9; c < t * 9 + 9; c += 3) {
        const x = own[c] ?? 0;
        const y = own[c + 1] ?? 0;
        const z = own[c + 2] ?? 0;
        const wx = m0 * x + m1 * y + m2 * z + m3;
        const wy = m4 * x + m5 * y + m6 * z + m7;
        const wz = m8 * x + m9 * y + m10 * z + m11;
        corners[held + c] = wx;
        corners[held + c + 1] = wy;
        corners[held + c + 2] = wz;
        if (wx < (boxes[g] ?? 0)) boxes[g] = wx;
        if (wy < (boxes[g + 1] ?? 0)) boxes[g + 1] = wy;
        if (wz < (boxes[g + 2] ?? 0)) boxes[g + 2] = wz;
        if (wx > (boxes[g + 3] ?? 0)) boxes[g + 3] = wx;
        if (wy > (boxes[g + 4] ?? 0)) boxes[g + 4] = wy;
        if (wz > (boxes[g + 5] ?? 0)) boxes[g + 5] = wz;
      }
    }
    held += own.length;
    first += count;
  }
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let g = 0; g < groups; g++) {
    for (let k = 0; k < 3; k++) {
      box[k] = Math.min(box[k] ?? 0, boxes[g * 6 + k] ?? 0);
      box[3 + k] = Math.max(box[3 + k] ?? 0, boxes[g * 6 + 3 + k] ?? 0);
    }
  }
  let joinedBoxes = boxes;
  if (linked.length > 1) {
    // The groups of the groups: each by the eight corners of its box
    const points = Float64Array.from({ length: groups * 24 }, (_, i) => boxes[Math.floor(i / 24) * 6 + (i % 3) + ((Math.floor((i % 24) / 3) >> (i % 3)) & 1 ? 3 : 0)] ?? 0);
    const joined = cutInGroups(points, 8);
    joinedBoxes = new Float64Array(joined.groups * 6);
    for (let g = 0; g < joined.groups; g++) for (let k = 0; k < 6; k++) joinedBoxes[g * 6 + k] = k < 3 ? Infinity : -Infinity;
    for (let g = 0; g < groups; g++) {
      const to = (joined.groupOf[g] ?? 0) * 6;
      for (let k = 0; k < 3; k++) {
        joinedBoxes[to + k] = Math.min(joinedBoxes[to + k] ?? 0, boxes[g * 6 + k] ?? 0);
        joinedBoxes[to + 3 + k] = Math.max(joinedBoxes[to + 3 + k] ?? 0, boxes[g * 6 + 3 + k] ?? 0);
      }
    }
    groupOf = groupOf.map((g) => joined.groupOf[g] ?? 0);
    groups = joined.groups;
  }
  // (the corners are let go once the balls are made)
  let grouped: { corners: Float64Array; groupOf: Uint32Array } | undefined = { corners, groupOf };
  let balls: [number, number, number, number][] = [];
  placedLinks = {
    key,
    box,
    balls: () => {
      if (grouped) balls = ballsOf(grouped.corners, grouped.groupOf, joinedBoxes);
      grouped = undefined;
      return balls;
    }
  };
  return placedLinks;
}

/**
 * The triangles whose material is a link (causticLink), in balls (placeLinks), where the light's kernel covers a
 * lamp: a point, spot or directional light, the surfaces that emit or the environment map
 */
function findLinks(scene: Scene, instances: Placed[], emitters: Emitter[], sky: SkyTable | undefined): Links {
  const { box, balls } = placeLinks(instances, scene.materials.map(causticLink));
  const half = [0, 1, 2].map((k) => (at(box, 3 + k) - at(box, k)) / 2);
  const middle: Vec3 = [at(box, 0) + at(half, 0), at(box, 1) + at(half, 1), at(box, 2) + at(half, 2)];
  // The solid angle the emitting triangles of each material fill from there: each one's area, turned and at its
  // distance
  const angles = new Map<number, number>();
  for (const { corner, edge1, edge2, material } of emitters) {
    const to = sub(middle, add(corner, scale(add(edge1, edge2), 1 / 3)));
    const distance = length(to);
    angles.set(material, (angles.get(material) ?? 0) + (distance > 0 ? Math.abs(dot(cross(edge1, edge2), to)) / (2 * distance ** 3) : Infinity));
  }
  const lampAngles = [...angles.values()];
  const lampAngle = lampAngles.reduce((sum, angle) => sum + angle, 0);
  const lamps = emitters.length > 0 && lampAngle <= CAUSTIC_LAMP_ANGLE;
  const skyLamp = !!sky && sky.peak >= SKY_LAMP_PEAK && sky.picked > 0 && luminance(scene.environment) > 0;
  const covered = at(box, 0) <= at(box, 3) && (lamps || (scene.lights?.length ?? 0) > 0 || skyLamp);
  const discs = (scene.lights ?? []).map((light) => (light.kind === 'directional' ? 2 * Math.PI * (1 - Math.cos((light.angle ?? 0) / 2)) : 0));
  const tried = !skyLamp && [...(lamps ? lampAngles : []), ...discs].every((angle) => angle >= CAUSTIC_TRIED_ANGLE);
  return { balls: covered ? balls() : [], lamps, skyLamp, tried };
}

/**
 * Balls around triangles (nine numbers each: the three corners), at most CAUSTIC_BALLS: around each of the groups
 * they are cut into (cutInGroups)
 */
export function ballsAround(corners: Float64Array): [number, number, number, number][] {
  const { groupOf, groups } = cutInGroups(corners, 3);
  const boxes = new Float64Array(groups * 6);
  for (let g = 0; g < groups; g++) for (let k = 0; k < 6; k++) boxes[g * 6 + k] = k < 3 ? Infinity : -Infinity;
  for (let c = 0; c < corners.length; c++) {
    const g = (groupOf[Math.floor(c / 9)] ?? 0) * 6;
    boxes[g + (c % 3)] = Math.min(boxes[g + (c % 3)] ?? 0, corners[c] ?? 0);
    boxes[g + 3 + (c % 3)] = Math.max(boxes[g + 3 + (c % 3)] ?? 0, corners[c] ?? 0);
  }
  return ballsOf(corners, groupOf, boxes);
}

/**
 * Things, each `per` points (three numbers a point), in at most CAUSTIC_BALLS groups: the group of each. They are
 * cut in two by their middles along an axis, again and again where that makes the squares of the boxes' half
 * diagonals add up to less: from afar the solid angle a ball fills goes with its radius squared.
 */
function cutInGroups(points: Float64Array, per: number): { groupOf: Uint8Array; groups: number } {
  const each = per * 3;
  const count = points.length / each;
  if (count === 0) return { groupOf: new Uint8Array(0), groups: 0 };
  // The things in the order of their middles along each axis (by the points' sum: so many times the middle)
  const sums = new Float64Array(count);
  const orders = [0, 1, 2].map((k) => {
    for (let t = 0; t < count; t++) {
      let sum = 0;
      for (let c = k; c < each; c += 3) sum += points[t * each + c] ?? 0;
      sums[t] = sum;
    }
    return inOrder(sums);
  });
  // The group each thing is in; and for the group being cut, its things in an axis' order, and the square of the
  // box of the first i + 1 of them, for each i
  const groupOf = new Uint8Array(count);
  const members = new Uint32Array(count);
  const before = new Float64Array(count);
  const box = new Float64Array(6);
  const empty = (): void => {
    box[0] = box[1] = box[2] = Infinity;
    box[3] = box[4] = box[5] = -Infinity;
  };
  const grow = (t: number): void => {
    for (let k = 0; k < 3; k++) {
      for (let c = k; c < each; c += 3) {
        const v = points[t * each + c] ?? 0;
        box[k] = Math.min(box[k] ?? 0, v);
        box[3 + k] = Math.max(box[3 + k] ?? 0, v);
      }
    }
  };
  const squared = (): number => (((box[3] ?? 0) - (box[0] ?? 0)) ** 2 + ((box[4] ?? 0) - (box[1] ?? 0)) ** 2 + ((box[5] ?? 0) - (box[2] ?? 0)) ** 2) / 4;
  // A group's best cut: what it takes from the sum, and the things that go to a new group
  const bestCut = (group: number): { gain: number; moved: Uint32Array } => {
    let best = 0;
    let moved = new Uint32Array(0);
    for (const order of orders) {
      let size = 0;
      for (let i = 0; i < count; i++) {
        const t = order[i] ?? 0;
        if (groupOf[t] === group) members[size++] = t;
      }
      empty();
      for (let i = 0; i < size; i++) {
        grow(members[i] ?? 0);
        before[i] = squared();
      }
      // The box of the rest, from the end
      empty();
      let from = 0;
      for (let i = size - 1; i > 0; i--) {
        grow(members[i] ?? 0);
        const gain = (before[size - 1] ?? 0) - (before[i - 1] ?? 0) - squared();
        if (gain > best) {
          best = gain;
          from = i;
        }
      }
      if (from > 0) moved = members.slice(from, size);
    }
    return { gain: best, moved };
  };
  const cuts = [bestCut(0)];
  while (cuts.length < CAUSTIC_BALLS) {
    let chosen = -1;
    cuts.forEach((cut, g) => {
      if (cut.gain > (cuts[chosen]?.gain ?? 0)) chosen = g;
    });
    const cut = cuts[chosen];
    if (!cut) break;
    for (const t of cut.moved) groupOf[t] = cuts.length;
    cuts[chosen] = bestCut(chosen);
    cuts.push(bestCut(cuts.length));
  }
  return { groupOf, groups: cuts.length };
}

/**
 * A ball around each group of triangles (nine numbers each; groupOf: each one's group; boxes: each group's box, min
 * x y z, max x y z): its centre is its box's, its radius the distance to the farthest corner
 */
function ballsOf(corners: Float64Array, groupOf: ArrayLike<number>, boxes: Float64Array): [number, number, number, number][] {
  const groups = boxes.length / 6;
  const centres = Float64Array.from({ length: groups * 3 }, (_, i) => ((boxes[Math.floor(i / 3) * 6 + (i % 3)] ?? 0) + (boxes[Math.floor(i / 3) * 6 + 3 + (i % 3)] ?? 0)) / 2);
  // The square of the distance to the farthest corner
  const farthest = new Float64Array(groups);
  for (let t = 0; t < groupOf.length; t++) {
    const g = groupOf[t] ?? 0;
    const cx = centres[g * 3] ?? 0;
    const cy = centres[g * 3 + 1] ?? 0;
    const cz = centres[g * 3 + 2] ?? 0;
    let far = farthest[g] ?? 0;
    for (let c = t * 9; c < t * 9 + 9; c += 3) {
      const x = (corners[c] ?? 0) - cx;
      const y = (corners[c + 1] ?? 0) - cy;
      const z = (corners[c + 2] ?? 0) - cz;
      const d = x * x + y * y + z * z;
      if (d > far) far = d;
    }
    farthest[g] = far;
  }
  return Array.from({ length: groups }, (_, g) => [centres[g * 3] ?? 0, centres[g * 3 + 1] ?? 0, centres[g * 3 + 2] ?? 0, Math.sqrt(farthest[g] ?? 0) * 1.0001]);
}

/** The places of `keys` from the least key to the greatest, those of equal keys in their own order */
function inOrder(keys: Float64Array): Uint32Array {
  // Sorted as numbers, which no function of ours is called for; a key then goes to the first place its value has
  // there, or to the next one free after it
  const sorted = keys.slice().sort();
  const taken = new Uint32Array(keys.length);
  const order = new Uint32Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] ?? 0;
    let low = 0;
    for (let high = keys.length; low < high; ) {
      const mid = (low + high) >>> 1;
      if ((sorted[mid] ?? 0) < key) low = mid + 1;
      else high = mid;
    }
    order[low + (taken[low] ?? 0)] = i;
    taken[low] = (taken[low] ?? 0) + 1;
  }
  return order;
}

// ---- The tables: every record in them is written here

/** The header, then each table where the header says it starts */
function writeTables(scene: Scene, { sky, picture }: SceneParts, geometry: Placing, emitters: Emitter[], links: Links, features: number, kept?: TablesKept): { tables: ArrayBuffer; head: number } {
  const textures = scene.textures ?? [];
  const punctual = scene.lights ?? [];
  const rectangles = scene.areaLights ?? [];
  const materials = [...scene.materials, ...rectangles.map(rectangleMaterial)];
  const glass = (features & FEATURE_TRANSMISSION) !== 0 ? glassTable() : undefined;
  const { triangleCount } = geometry;

  // Where each table starts, in words: what the header says (0: the scene has no such table). The tables follow the
  // header one after the other, in this order.
  let end = HEADER_WORDS;
  const room = (words: number): number => {
    const start = end;
    end += words;
    return start;
  };
  /** The same from a multiple of four words on: the environment map's table and the background's picture may end between two */
  const alignedRoom = (words: number): number => {
    end = Math.ceil(end / 4) * 4;
    return room(words);
  };
  // First what the placing decides (the head: all that changes when a thing moves, a light or a material changes),
  // then what the scene's parts alone decide, which is most of the bytes
  const head = {
    instances: room(geometry.instances.length * INSTANCE_WORDS),
    materials: room(materials.length * MATERIAL_WORDS),
    lights: room((emitters.length + punctual.length) * LIGHT_WORDS),
    textures: room(textures.length * TEXTURE_WORDS),
    fog: (features & FEATURE_FOG) !== 0 ? alignedRoom(FOG_WORDS) : 0,
    // What camera rays see and how the skies are turned
    backdrop: (features & (FEATURE_BACKGROUND | FEATURE_SKY_TURN)) !== 0 ? alignedRoom(BACKDROP_WORDS) : 0,
    balls: links.balls.length > 0 ? alignedRoom(BALLS.first + links.balls.length * BALL_WORDS) : 0
  };
  const headWords = end;
  const where = {
    ...head,
    albedo: alignedRoom(ALBEDO_SIZE * ALBEDO_SIZE * ALBEDO_WORDS),
    glass: glass ? room(glass.length) : 0,
    sky: sky ? room(sky.table.byteLength / 4) : 0,
    // What the triangles have beyond their attributes, where a mesh has any
    extras: geometry.extras.length > 0 ? alignedRoom(triangleCount * EXTRA_WORDS) : 0
  };
  // The background's picture, which the backdrop names
  const pictureAt = picture ? alignedRoom(picture.byteLength / 4) : 0;
  // (as it was before: the rest is where it was and holds what it held)
  const headOnly = kept?.bytes === end * 4 && kept.head === headWords * 4;
  const tables = new ArrayBuffer((headOnly ? headWords : end) * 4);
  const floats = new Float32Array(tables);
  const words = new Uint32Array(tables);

  const { box } = geometry;
  const extent = length([at(box, 3) - at(box, 0), at(box, 4) - at(box, 1), at(box, 5) - at(box, 2)]);
  const totalPower = emitters.at(-1)?.sum ?? 0;
  // The sky against the emitting triangles, by the light each sends into the scene: the sky through the disc the
  // scene's sphere shows it (in the units of the triangles' luminance × area)
  const skyPower = sky ? (luminance(scene.environment) * sky.picked * Math.PI * extent * extent) / 4 : 0;
  const skyChance = skyPower > 0 ? skyPower / (skyPower + totalPower) : 0;
  put(words, 0, HEADER, { ...where, lightCount: emitters.length, punctualCount: punctual.length, areaCount: rectangles.length });
  put(floats, 0, HEADER, { totalPower: totalPower + skyPower, extent, skyChance, environment: scene.environment });

  geometry.instances.forEach((instance, i) => {
    const b = where.instances + i * INSTANCE_WORDS;
    put(floats, b, INSTANCE, { toObject: instance.toObject, toWorld: instance.toWorld });
    put(words, b, INSTANCE, { root: instance.root, material: instance.material, listed: instance.listed });
  });
  materials.forEach((material, i) => putMaterial(floats, words, where.materials + i * MATERIAL_WORDS, material));
  emitters.forEach((emitter, i) => {
    const b = where.lights + i * LIGHT_WORDS;
    // The running sums become chances; the last is exactly 1, so a random number below 1 always finds a light
    const cdf = i === emitters.length - 1 ? 1 : emitter.sum / totalPower;
    put(floats, b, EMITTER, { corner: emitter.corner, cdf, edge1: emitter.edge1, area: emitter.area, edge2: emitter.edge2, emission: emitter.emission });
    put(words, b, EMITTER, { triangle: emitter.triangle, material: where.materials + emitter.material * MATERIAL_WORDS });
  });
  punctual.forEach((light, i) => putPunctual(floats, words, where.lights + (emitters.length + i) * LIGHT_WORDS, light));
  textures.forEach((texture, i) => {
    const b = where.textures + i * TEXTURE_WORDS;
    put(words, b, TEXTURE, { width: texture.width, height: texture.height, wrapU: WRAPS[texture.wrapU ?? 'repeat'], wrapV: WRAPS[texture.wrapV ?? 'repeat'], set: texture.set ?? 0 });
    put(floats, b, TEXTURE, { transform: texture.transform ?? [1, 0, 0, 0, 1, 0] });
  });
  if (!headOnly) {
    floats.set(albedoTable(), where.albedo);
    if (glass) floats.set(glass, where.glass);
    if (sky) words.set(new Uint32Array(sky.table), where.sky);
    if (where.extras > 0) {
      floats.fill(1, where.extras, where.extras + triangleCount * EXTRA_WORDS);
      for (const { values, firstTriangle } of geometry.extras) floats.set(values, where.extras + firstTriangle * EXTRA_WORDS);
    }
    if (picture) words.set(new Uint32Array(picture), pictureAt);
  }
  if (where.fog > 0 && scene.fog) {
    const grow = extent * 0.01;
    put(floats, where.fog, FOG, { lo: [0, 1, 2].map((k) => at(box, k) - grow), density: scene.fog.density, hi: [3, 4, 5].map((k) => at(box, k) + grow), color: scene.fog.color });
  }
  if (where.backdrop > 0) {
    put(floats, where.backdrop, BACKDROP, {
      skyTurn: lookup((features & FEATURE_SKY_TURN) !== 0 ? (scene.environmentRotation ?? UNTURNED) : UNTURNED),
      backgroundTurn: lookup(scene.backgroundRotation ?? UNTURNED),
      color: scene.background ?? [1, 1, 1]
    });
    words[where.backdrop + BACKDROP.picture] = pictureAt;
  }
  if (where.balls > 0) {
    // As the shader's lampPower has it: a point or spot light by what it sends all round, the sun by the disc the
    // scene shows it; the emitting triangles where they are covered
    const lampPower = punctual.reduce((sum, light) => sum + (light.kind === 'directional' ? (luminance(light.irradiance) * Math.PI * extent * extent) / 4 : luminance(light.intensity) * 4 * Math.PI), 0);
    // The sky's picture by what it sends through that disc from all round
    const skyLampPower = links.skyLamp ? 4 * Math.PI * skyPower : 0;
    words[where.balls + BALLS.count] = links.balls.length;
    put(floats, where.balls, BALLS, { power: lampPower + (links.lamps ? Math.PI * totalPower : 0) + skyLampPower, skyPower: skyLampPower });
    floats.set(links.balls.flat(), where.balls + BALLS.first);
  }
  return { tables, head: headWords * 4 };
}

/** A texture as a material's record names it: its number + 1 (0: none) */
const numbered = (texture: number | undefined): number => (texture === undefined ? 0 : texture + 1);

function putMaterial(floats: Float32Array, words: Uint32Array, b: number, material: Material): void {
  // Beer's law: the colour left after the distance, as what is taken for each unit of length
  const distance = material.attenuationDistance ?? Infinity;
  put(floats, b, MATERIAL, {
    baseColor: material.baseColor, metallic: material.metallic, emission: material.emission, roughness: material.roughness,
    alphaCutoff: material.alphaCutoff ?? 0, alpha: material.alpha ?? 1, specular: material.specular ?? 1, normalScale: material.normalScale ?? 1,
    attenuation: (material.attenuationColor ?? [1, 1, 1]).map((c) => (Number.isFinite(distance) ? -Math.log(Math.max(c, 1e-6)) / distance : 0)),
    transmission: material.transmission ?? 0, ior: material.ior ?? 1.5, side: material.side === 'front' ? 1 : material.side === 'back' ? -1 : 0,
    specularColor: material.specularColor ?? [1, 1, 1], clearcoat: material.clearcoat ?? 0, clearcoatRoughness: material.clearcoatRoughness ?? 0,
    sheenColor: material.sheenColor ?? [0, 0, 0], sheenRoughness: material.sheenRoughness ?? 0,
    iridescence: material.iridescence ?? 0, iridescenceIor: material.iridescenceIor ?? 1.3, iridescenceThickness: material.iridescenceThickness ?? 400,
    anisotropy: material.anisotropy ?? 0, anisotropyRotation: material.anisotropyRotation ?? 0, scatterAnisotropy: material.scatterAnisotropy ?? 0,
    iridescenceThicknessMinimum: material.iridescenceThicknessMinimum ?? 100, clearcoatNormalScale: material.clearcoatNormalScale ?? 1, dispersionSpread: dispersionSpread(material),
    diffuseTransmissionColor: material.diffuseTransmissionColor ?? [1, 1, 1], diffuseTransmission: material.diffuseTransmission ?? 0,
    scatterColor: material.scatterColor ?? [0, 0, 0], scatterStrength: scatterStrength(material)
  });
  put(words, b, MATERIAL, {
    baseColorTexture: numbered(material.baseColorTexture), normalTexture: numbered(material.normalTexture), emissiveTexture: numbered(material.emissiveTexture),
    metallicRoughnessTexture: numbered(material.metallicRoughnessTexture ?? material.roughnessTexture),
    roughnessAlone: material.metallicRoughnessTexture === undefined && material.roughnessTexture !== undefined ? 1 : 0,
    metallicTexture: numbered(material.metallicTexture), clearcoatNormalTexture: numbered(material.clearcoatNormalTexture),
    thin: paneOf(material) ? 2 : thinOf(material) ? 1 : 0,
    emittingSides: emittingSides(material), blend: material.blend ? 1 : 0,
    clearcoatTexture: numbered(material.clearcoatTexture), clearcoatRoughnessTexture: numbered(material.clearcoatRoughnessTexture),
    sheenColorTexture: numbered(material.sheenColorTexture), sheenRoughnessTexture: numbered(material.sheenRoughnessTexture),
    specularTexture: numbered(material.specularTexture), specularColorTexture: numbered(material.specularColorTexture),
    transmissionTexture: numbered(material.transmissionTexture), iridescenceTexture: numbered(material.iridescenceTexture),
    iridescenceThicknessTexture: numbered(material.iridescenceThicknessTexture), anisotropyTexture: numbered(material.anisotropyTexture),
    diffuseTransmissionTexture: numbered(material.diffuseTransmissionTexture), diffuseTransmissionColorTexture: numbered(material.diffuseTransmissionColorTexture),
    scatterColorTexture: numbered(material.scatterColorTexture), scatterStrengthTexture: numbered(material.scatterStrengthTexture)
  });
}

/**
 * A point, spot or directional light's record. They are not among the lights a chance picks by their power, since
 * what one sends depends on where the point is: the shader weighs them at each point.
 */
function putPunctual(floats: Float32Array, words: Uint32Array, b: number, light: PunctualLight): void {
  if (light.kind === 'directional') {
    // (1 − cos as 2 sin², which keeps its digits for a small disc)
    put(floats, b, PUNCTUAL, { direction: normalize(light.direction), disc: 2 * Math.sin(Math.min(Math.max(light.angle ?? 0, 0), Math.PI) / 4) ** 2, intensity: light.irradiance });
  } else {
    // A point light shines every way: its cone has no edge
    const spot = light.kind === 'spot' ? light : undefined;
    put(floats, b, PUNCTUAL, { position: light.position, radius: Math.max(light.radius ?? 0, 0), direction: spot ? normalize(spot.direction) : [0, 0, 1], range: light.range ?? 0, cosOuter: spot ? spot.cosOuter : -2, cosInner: spot ? spot.cosInner : -2, intensity: light.intensity });
  }
  words[b + PUNCTUAL.kind] = light.kind === 'directional' ? 2 : 1;
}

const WRAPS: Record<Wrap, number> = { repeat: 0, clamp: 1, mirror: 2 };
const UNTURNED: Rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** The rows of a turn's transpose, each with a fourth word: what takes a direction to where the turned picture has it */
const lookup = (r: Rotation): number[] => [0, 1, 2].flatMap((i) => [at(r, i), at(r, 3 + i), at(r, 6 + i), 0]);

// ---- The textures' pixels

/** One layer for each texture, which fills it from the top left; throws where a texture does not hold its pixels */
function texturePixels(textures: Texture[]): TexturePixels {
  const width = Math.max(1, ...textures.map((t) => t.width));
  const height = Math.max(1, ...textures.map((t) => t.height));
  const layers = Math.max(1, textures.length);
  const data = new Uint8Array(width * height * 4 * layers);
  textures.forEach((texture, i) => {
    if (texture.data.length !== texture.width * texture.height * 4 || texture.width < 1 || texture.height < 1) throw new Error(`Texture ${i} does not hold width × height pixels`);
    for (let y = 0; y < texture.height; y++) data.set(texture.data.subarray(y * texture.width * 4, (y + 1) * texture.width * 4), (i * height + y) * width * 4);
  });
  return { width, height, layers, data };
}

// ---- Reading the tables back

/**
 * A ray that starts this near a triangle's plane, as a share of how far the start is from the origin along the axis
 * it is furthest on, starts on that plane as far as the numbers tell, 32 times what a float keeps of a position: it
 * leaves the surface the triangle is of, and does not meet it. Beside the triangle a ray starts on, left out by its
 * number, these are the others of the same flat surface, which the start may lie behind by a rounding. No hit is
 * left out for being near, so a gap however thin between two surfaces stays a gap in a scene of any size.
 */
export const ON_PLANE = 2e-6;
/**
 * A hit is held against its triangle's plane (ON_PLANE) only when it is nearer than this many times that distance: a
 * ray that starts on a plane and meets it further off lies flatter in it than one in a thousand million does, and
 * the test for every other hit cost 4% of a render.
 */
export const ON_PLANE_NEAR = 1024;

/**
 * Two hits along a ray whose distances are this share of each other apart, or less, are at one place: faces of two
 * things that touch (a liquid's side in its vessel's face). The ray meets the one it comes to from the front: it
 * enters that thing, and the back of the thing it leaves, which lies in the same plane, is left out then (ON_PLANE).
 * Only in a scene with glass (FEATURE_TRANSMISSION), where which of the two is met first decides what the ray is in:
 * the test cost up to 4% of a render.
 */
export const SAME_PLACE = 4e-6;

/** The tables as the CPU reads them */
export interface Tables {
  floats: Float32Array;
  words: Uint32Array;
  /** Where each table starts, in words */
  instances: number;
  materials: number;
  lights: number;
  textures: number;
  albedo: number;
  glass: number;
  /** The environment map's table (environment.ts); 0 without a map */
  sky: number;
  /** What the triangles have beyond their attributes (EXTRA); 0 without any */
  extras: number;
  /** The chance that a point on a light is looked for in the environment map and not on an emitting triangle */
  skyChance: number;
  lightCount: number;
  /** Point, spot and directional lights: their records follow the emitting triangles' */
  punctualCount: number;
  /** Rectangles of light: two triangles each, the last of the emitting triangles */
  areaCount: number;
  /** The emitting triangles' luminance × area, summed, and the sky's power: a triangle is picked by its share of it */
  totalPower: number;
  /** The scene's size: the length of its box from corner to corner */
  extent: number;
  environment: Vec3;
}

export function readTables(tables: ArrayBuffer): Tables {
  const floats = new Float32Array(tables);
  const words = new Uint32Array(tables);
  return {
    floats,
    words,
    instances: at(words, HEADER.instances),
    materials: at(words, HEADER.materials),
    lights: at(words, HEADER.lights),
    textures: at(words, HEADER.textures),
    albedo: at(words, HEADER.albedo),
    glass: at(words, HEADER.glass),
    sky: at(words, HEADER.sky),
    extras: at(words, HEADER.extras),
    skyChance: at(floats, HEADER.skyChance),
    lightCount: at(words, HEADER.lightCount),
    punctualCount: at(words, HEADER.punctualCount),
    areaCount: at(words, HEADER.areaCount),
    totalPower: at(floats, HEADER.totalPower),
    extent: at(floats, HEADER.extent),
    environment: [at(floats, HEADER.environment), at(floats, HEADER.environment + 1), at(floats, HEADER.environment + 2)]
  };
}

/** Where a triangle's material starts in the tables: its own, or else its instance's (instance: where its record starts) */
export function materialAt(tables: Tables, triangleWords: Uint32Array, instance: number, triangle: number): number {
  const own = at(triangleWords, triangle * TRIANGLE_WORDS + TRIANGLE.material);
  return tables.materials + (own > 0 ? own - 1 : at(tables.words, instance + INSTANCE.material)) * MATERIAL_WORDS;
}

/** A buffer of 32-bit floats read as integers */
export const asWords = (floats: Float32Array): Uint32Array => new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
