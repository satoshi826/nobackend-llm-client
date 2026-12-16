// Turns a scene description into the buffers both renderers trace: the CPU reference reads them as they are, and the
// GPU renderer uploads them as they are, so what the tests check on the CPU is what the shader is given.
//
// Four buffers, all read-only while rendering (a device's default limit is 8 storage buffers for a shader stage; the
// renderer adds two of its own):
//   nodes       the tree over the instances (root: node 0), then one tree for each mesh over its triangles
//   triangles   corners in the mesh's space, in the order the mesh's tree holds the triangles
//   attributes  what shading reads at a hit, for each triangle in the same order (the corners' normals and uvs)
//   tables      a header, then the instances (in their tree's order), the materials, the lights, the textures and
//               what the microfacets send back (albedo.ts)
// Every record is a multiple of four 32-bit words. The textures' pixels are apart, one layer for each texture, all
// layers as large as the largest texture (a texture fills its layer from the top left).
import { environmentTable, pictureTable } from './environment.ts';
import { ALBEDO_SIZE, ALBEDO_WORDS, albedoTable, glassTable } from './albedo.ts';
import { buildBvh, type Clip, NODE_WORDS } from './bvh.ts';
import type { Material, Mesh, Rotation, Scene, Wrap } from './scene.ts';
import { add, scale } from './vec.ts';
import { at, cross, dot, length, normalize, sub, type Vec3 } from './vec.ts';

/**
 * Words of a triangle's corners: three of (x, y, z, w). The second w is the triangle's own material + 1 as an
 * integer (0: the instance's); the two others are unused.
 */
export const TRIANGLE_WORDS = 12;
/**
 * Words of a triangle's attributes: the three normals, with the uvs in the words left over:
 * n0 xyz, u0 | n1 xyz, v0 | n2 xyz, u1 | v1, u2, v2, unused
 */
export const ATTRIBUTE_WORDS = 16;
/** Words of an instance: world-to-object (3 rows of 4), object-to-world (3 rows of 4), BLAS root, material, 2 unused */
export const INSTANCE_WORDS = 28;
/**
 * Words of a material: base color, metallic | emission, roughness | the base color texture's number + 1 (0: none),
 * alpha cutoff (0: the surface is whole), alpha, specular | the numbers + 1 of the normal, the metallic-roughness
 * and the emissive texture, the normal texture's scale | what solid glass takes from light for each unit of length
 * (r, g, b), transmission | the index of refraction, 1 for a thin wall and 2 for a pane (an integer), the one side it has (1: the
 * front, −1: the back, 0: both), the sides emission leaves (an integer; 1: the front, 2: the back, added) | the
 * specular colour, the clear coat's strength | the clear coat's roughness, the sheen's colour | the sheen's
 * roughness, 1 where alpha is the share of rays the surface is there for (an integer), iridescence, the film's
 * index of refraction | the film's thickness, anisotropy, its direction's angle, the scattering's anisotropy | the
 * numbers + 1 of the textures of the clear coat, the clear coat's roughness, the sheen's colour, the sheen's
 * roughness | of specular, the specular colour, transmission, iridescence | of the film's thickness, anisotropy, the
 * film's least thickness, the number + 1 of a metallic texture of its own | 1 where the metallic-roughness texture
 * gives roughness only (an integer), the number + 1 of the clear coat's normal texture, its scale, half of n_F − n_C
 * (dispersionSpread; 0: none) | the
 * colour of what leaves on the far side, the share of the diffuse part that does (diffuse transmission) | the
 * numbers + 1 of the textures of that share and that colour, of the scattering's colour and of its strength | the
 * colour after many scatterings, the strength of the scattering (0: none)
 */
export const MATERIAL_WORDS = 68;
/** What a scene can use that costs shader code: the renderer leaves out what the scene does not use */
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
/** A material that emits is not there everywhere (an alpha cutoff, or partly there) */
export const FEATURE_LIGHT_HOLES = 524288;
/** A texture is read with the second set of uvs */
export const FEATURE_UV2 = 1048576;
/** A mesh has colours at its vertices */
export const FEATURE_COLORS = 2097152;
/** A material has a texture for one of its layers (the coat, sheen, specular, transmission, iridescence, anisotropy) or a metallic texture of its own */
export const FEATURE_LAYER_MAPS = 4194304;
/**
 * The camera has a lens (Camera.lensRadius): the renderer sets it from the camera, not prepareScene from the scene.
 * Not among ALL_FEATURES.
 */
export const FEATURE_LENS = 8388608;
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
/** Solid glass bends red, green and blue apart (Material.dispersion) */
export const FEATURE_DISPERSION = 536870912;
/** Fog fills the scene (Scene.fog) */
export const FEATURE_FOG = 1073741824;
/**
 * The scene has panes (paneOf): paths, ways to a light and the light's kernel cross a pane as though it were not
 * there, by the share it lets through
 */
export const FEATURE_PANES = 2 ** 31;
/**
 * Words of what a triangle has beyond its attributes, in a scene where a mesh has any of it (after the other tables):
 * the second uvs of its corners (u0, v0, u1, v1 | u2, v2, 2 unused), then r, g, b, alpha of each corner (1 where the
 * mesh has no colours)
 */
export const EXTRA_WORDS = 20;
/**
 * The scene has links (causticLink) and a lamp the light's kernel covers (gpu/shader.ts LIGHT): that kernel finds
 * the light that meets a link first, and the path's kernel leaves it its share; it leaves photons at the first rough
 * surface after links, which the paths that see that surface through links gather. The lamps it covers: every point,
 * spot and directional light, and with FEATURE_CAUSTIC_LAMPS the surfaces that emit. Not among ALL_FEATURES: a scene without
 * links has nothing for them.
 */
export const FEATURE_CAUSTICS = 65536;
export const FEATURE_CAUSTIC_LAMPS = 131072;
/**
 * The render keeps the light that leaves rough surfaces, cell by cell of space, and a path that has scattered
 * widely ends at such a surface with the cell's light (RenderOptions.cache). Not among ALL_FEATURES: it changes the
 * image.
 */
export const FEATURE_CACHE = 262144;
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
/** Below this roughness a metal or clear glass is a link (causticLink) */
export const CAUSTIC_ROUGHNESS = 0.25;
/** The most balls the links are gathered in: the light's kernel aims at each */
export const CAUSTIC_BALLS = 8;
/**
 * Whether light that meets the material is followed from the lamp's side: a smooth metal or clear glass, by the
 * material's own numbers and not its textures (the shader's causticLink is the same test)
 */
export const causticLink = (material: Material): boolean => material.roughness < CAUSTIC_ROUGHNESS && (material.metallic > 0.5 || ((material.transmission ?? 0) > 0.5 && !(scatterStrength(material) > 0 && !thinOf(material))));
/**
 * Half of n_F − n_C of solid glass, by glTF's dispersion: (ior − 1) / Abbe number, the Abbe number 20 / dispersion;
 * 0 for none. The index at a wavelength is ior + 2 × this × where the wavelength puts it (spectrum.ts).
 */
const dispersionSpread = (material: Material): number => ((material.transmission ?? 0) > 0 && !thinOf(material) && (material.dispersion ?? 0) > 0 ? ((material.ior ?? 1.5) - 1) * 0.025 * (material.dispersion ?? 0) : 0);
/** Whether glass is a thin wall: light leaves it where it came in */
const thinOf = (material: Material): boolean => material.thinWalled === true || (material.ior ?? 1.5) < 1.0001;
/**
 * Whether glass is a pane: a smooth thin wall with nothing on it that bends or scatters light, so that what crosses
 * it keeps its direction and only takes its colour and what it reflects (FEATURE_PANES). Its base colour may have a
 * texture.
 */
const paneOf = (material: Material): boolean =>
  thinOf(material) &&
  (material.transmission ?? 0) > 0 &&
  material.roughness * material.roughness <= 1e-3 &&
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
 * The share of the light one scattering passes on, from the share the solid shows after many (the multiscatter
 * colour times the strength) and the anisotropy: KHR_materials_scatter's inversion, after Kulla and Conty 2017
 * (gpu/shader.ts singleScatter)
 */
export function singleScatterAlbedo(albedo: number, anisotropy: number): number {
  if (!(albedo > 0)) return 0;
  const s = Math.min(Math.max(4.09712 + 4.20863 * albedo - Math.sqrt(9.59217 + 41.6808 * albedo + 17.7126 * albedo * albedo), 0), 1);
  return (1 - s * s) / (1 - anisotropy * s * s);
}
/** As a u32: FEATURE_PANES is the top bit, which JavaScript's bitwise operators give a minus sign */
export const ALL_FEATURES =
  (FEATURE_MAPS | FEATURE_SPECULAR | FEATURE_METAL | FEATURE_NORMALS | FEATURE_TRANSMISSION | FEATURE_ENVIRONMENT | FEATURE_PUNCTUAL | FEATURE_SIDES | FEATURE_TINT | FEATURE_COAT | FEATURE_AREA | FEATURE_SHEEN | FEATURE_BLEND | FEATURE_IRIDESCENCE | FEATURE_UV_TRANSFORM | FEATURE_ANISOTROPY | FEATURE_LIGHT_HOLES | FEATURE_UV2 | FEATURE_COLORS | FEATURE_LAYER_MAPS | FEATURE_BACKGROUND | FEATURE_SKY_TURN | FEATURE_COAT_NORMAL | FEATURE_DIFFUSE_TRANSMISSION | FEATURE_SCATTER | FEATURE_DISPERSION | FEATURE_FOG | FEATURE_PANES) >>> 0;

/** The textures of a material's layers, in the order of their words in its record */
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
/** The textures of what leaves on the far side, in the order of their words in its record */
const farTextures = (material: Material): (number | undefined)[] => [material.diffuseTransmissionTexture, material.diffuseTransmissionColorTexture, material.scatterColorTexture, material.scatterStrengthTexture];

/** The sides emission leaves: 1 for the front, 2 for the back, added */
const emittingSides = (material: Material): number =>
  luminance(material.emission) > 0 ? (material.side !== 'back' ? 1 : 0) | (material.emitsBothWays && material.side !== 'front' ? 2 : 0) : 0;
/**
 * Words of a texture: width, height, and how it goes on outside 0..1 along u and along v (0 repeat, 1 clamp,
 * 2 mirror) | its transform's a, b, c, d | e, f, the set of uvs it is read with (0 or 1), 1 unused
 */
export const TEXTURE_WORDS = 12;
/**
 * Words of a light (one emitting triangle, in world space): corner, cdf | edge 1, area | edge 2, the triangle's
 * number | the material's emission, where the material's record starts (in words).
 * A rectangle of light is two such triangles, the last of them, each with a material of its own after the scene's.
 * The point, spot and directional lights follow the emitting triangles, each as long: position, 1 unused | the way
 * it shines, its range (0: none) | the cosines of the cone's half angle and of the angle the light is whole inside (a
 * point light: both −2; a directional light: 1 − the cosine of its disc's half angle, 0 without a size, and 1 unused),
 * 1 unused, 2 for a directional light and 1 for the others | intensity (directional: irradiance), 1 unused
 */
export const LIGHT_WORDS = 16;
/**
 * Words of what camera rays see and how the skies are turned, where the scene has a background or a turned
 * environment map: the three rows of the turn that takes a direction in the scene to where the environment map's
 * picture has it (the transpose of Scene.environmentRotation), each with 1 unused | the same for the background's
 * picture | the background's colour (white where it has a picture only), where the background's picture starts (0:
 * none; width, height, 2 unused, then the texels as environment.ts packs them)
 */
export const BACKDROP_WORDS = 28;
/**
 * Words of the tables' header: where the instances, the materials and the lights start (in words) and the number of
 * emitting triangles; their total power, epsilon, the chance that a point on a light is looked for in the
 * environment map, the number of point, spot and directional lights; the environment's radiance, the number of rectangles of
 * light; where the textures start, where the albedo table starts, where
 * the glass's table starts (0: the scene has no glass), where the environment map's starts (0: it has none); where
 * the triangles' extras start (EXTRA_WORDS; 0: the scene has none), where the backdrop starts (BACKDROP_WORDS; 0:
 * the scene has none), where the fog's words start (FOG_WORDS; 0: the scene has none), where the links' balls start
 * (0: the scene has no FEATURE_CAUSTICS): their number, the power the light's kernel picks its lamps by, the
 * environment map's part of it (SKY_LAMP_PEAK; 0: none), 1 unused, then the centre and radius of each
 */
export const HEADER_WORDS = 20;
/**
 * Words of the fog: the least corner of the box it fills, what it takes from light for each unit of length | the
 * greatest corner, 1 unused | the share of what it takes that it scatters on (r, g, b), 1 unused. The box is the
 * scene's surfaces' box grown on each side by a hundredth of its diagonal: rays that leave it see the sky.
 */
export const FOG_WORDS = 12;

export interface PreparedScene {
  nodes: ArrayBuffer;
  triangles: Float32Array;
  attributes: Float32Array;
  tables: ArrayBuffer;
  textures: TexturePixels;
  /** The FEATURE_ bits of what the scene uses */
  features: number;
  /** Balls around the surfaces that are links (causticLink): the centre and radius of each; none without FEATURE_CAUSTICS */
  links: [number, number, number, number][];
}

/** The textures' pixels: `layers` images of width × height, r, g, b, a bytes, one after the other (at least one) */
export interface TexturePixels {
  width: number;
  height: number;
  layers: number;
  data: Uint8Array;
}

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
  /** What the triangles have beyond their attributes (EXTRA_WORDS each); 0 without any */
  extras: number;
  /** The chance that a point on a light is looked for in the environment map and not on an emitting triangle */
  skyChance: number;
  lightCount: number;
  /** Point, spot and directional lights: their records follow the emitting triangles' */
  punctualCount: number;
  /** Rectangles of light: two triangles each, the last of the emitting triangles */
  areaCount: number;
  /**
   * Sum over the lights of luminance × area, over the chance that a triangle is looked at: a light is chosen in
   * proportion to its share
   */
  totalPower: number;
  /** Hits nearer than this to a ray's start are not hits */
  epsilon: number;
  environment: Vec3;
}

export function readTables(tables: ArrayBuffer): Tables {
  const floats = new Float32Array(tables);
  const words = new Uint32Array(tables);
  return {
    floats,
    words,
    instances: at(words, 0),
    materials: at(words, 1),
    lights: at(words, 2),
    textures: at(words, 12),
    albedo: at(words, 13),
    glass: at(words, 14),
    sky: at(words, 15),
    extras: at(words, 16),
    skyChance: at(floats, 6),
    lightCount: at(words, 3),
    punctualCount: at(words, 7),
    areaCount: at(words, 11),
    totalPower: at(floats, 4),
    epsilon: at(floats, 5),
    environment: [at(floats, 8), at(floats, 9), at(floats, 10)]
  };
}

export const luminance = (c: Vec3): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
const UNTURNED: Rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** The rows of a turn's transpose, each with a fourth word: what takes a direction to where the turned picture has it */
const lookup = (r: Rotation): number[] => [0, 1, 2].flatMap((i) => [at(r, i), at(r, 3 + i), at(r, 6 + i), 0]);

/** m (3 rows of 4) applied to a point */
function transformPoint(m: ArrayLike<number>, p: Vec3): Vec3 {
  return [
    at(m, 0) * p[0] + at(m, 1) * p[1] + at(m, 2) * p[2] + at(m, 3),
    at(m, 4) * p[0] + at(m, 5) * p[1] + at(m, 6) * p[2] + at(m, 7),
    at(m, 8) * p[0] + at(m, 9) * p[1] + at(m, 10) * p[2] + at(m, 11)
  ];
}

function invert(m: ArrayLike<number>): Float32Array {
  const a: Vec3 = [at(m, 0), at(m, 4), at(m, 8)];
  const b: Vec3 = [at(m, 1), at(m, 5), at(m, 9)];
  const c: Vec3 = [at(m, 2), at(m, 6), at(m, 10)];
  const r0 = cross(b, c);
  const r1 = cross(c, a);
  const r2 = cross(a, b);
  const det = a[0] * r0[0] + a[1] * r0[1] + a[2] * r0[2];
  if (!(Math.abs(det) > 0)) throw new Error('An instance has a transform that cannot be inverted');
  const t: Vec3 = [at(m, 3), at(m, 7), at(m, 11)];
  const out = new Float32Array(12);
  [r0, r1, r2].forEach((row, i) => {
    out[i * 4] = row[0] / det;
    out[i * 4 + 1] = row[1] / det;
    out[i * 4 + 2] = row[2] / det;
    out[i * 4 + 3] = -(row[0] * t[0] + row[1] * t[1] + row[2] * t[2]) / det;
  });
  return out;
}

/** Where u0, v0, u1, v1, u2, v2 are in a triangle's attributes */
export const UV_WORDS = [3, 7, 11, 12, 13, 14] as const;
const WRAPS: Record<Wrap, number> = { repeat: 0, clamp: 1, mirror: 2 };

/** A mesh's own part: its tree, and its triangles and their attributes in the tree's order */
interface PreparedMesh {
  count: number;
  /** min x y z, max x y z */
  box: number[];
  /** The tree's nodes, numbered from 0 as are the triangles they hold */
  nodes: Uint32Array;
  triangles: Float32Array;
  attributes: Float32Array;
  /** Whether triangles name their own materials, and the largest they name */
  ownMaterials: boolean;
  lastMaterial: number;
  /** Whether a corner's normal is not its triangle's own */
  smooth: boolean;
  /** EXTRA_WORDS for each triangle, where the mesh has second uvs or colours */
  extras?: Float32Array;
  colored: boolean;
}

/** Where a triangle's material starts in the tables: its own, or else its instance's (instance: where its record starts) */
export function materialAt(tables: Tables, triangleWords: Uint32Array, instance: number, triangle: number): number {
  const own = at(triangleWords, triangle * TRIANGLE_WORDS + 7);
  return tables.materials + (own > 0 ? own - 1 : at(tables.words, instance + 25)) * MATERIAL_WORDS;
}

/** A buffer of 32-bit floats read as integers */
export const asWords = (floats: Float32Array): Uint32Array => new Uint32Array(floats.buffer, floats.byteOffset, floats.length);

/** For the tree's builder: the box of the part of a triangle (nine numbers each in `corners`) between two planes */
function triangleClip(corners: Float64Array): Clip {
  // The triangle cut by two planes has at most five corners; each cut reads one list and writes the other
  const a = new Float64Array(24);
  const b = new Float64Array(24);
  /** Keeps what of the polygon is on the plane's side `sign`; the corners it has then */
  const cut = (from: Float64Array, count: number, to: Float64Array, axis: number, plane: number, sign: number): number => {
    let made = 0;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const di = sign * (at(from, i * 3 + axis) - plane);
      const dj = sign * (at(from, j * 3 + axis) - plane);
      if (di >= 0) {
        for (let k = 0; k < 3; k++) to[made * 3 + k] = at(from, i * 3 + k);
        made++;
      }
      if (di >= 0 !== dj >= 0) {
        const t = di / (di - dj);
        for (let k = 0; k < 3; k++) to[made * 3 + k] = k === axis ? plane : at(from, i * 3 + k) + t * (at(from, j * 3 + k) - at(from, i * 3 + k));
        made++;
      }
    }
    return made;
  };
  return (item, axis, low, high, out) => {
    for (let k = 0; k < 9; k++) a[k] = at(corners, item * 9 + k);
    let count = 3;
    if (low > -Infinity) count = cut(a, count, b, axis, low, 1);
    else for (let k = 0; k < 9; k++) b[k] = at(a, k);
    if (high < Infinity) count = cut(b, count, a, axis, high, -1);
    else for (let k = 0; k < count * 3; k++) a[k] = at(b, k);
    if (count === 0) return false;
    out[0] = out[1] = out[2] = Infinity;
    out[3] = out[4] = out[5] = -Infinity;
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        out[k] = Math.min(at(out, k), at(a, i * 3 + k));
        out[3 + k] = Math.max(at(out, 3 + k), at(a, i * 3 + k));
      }
    }
    return true;
  };
}

// A mesh that stays the same object between frames is prepared once: only what moves is made again
const preparedMeshes = new WeakMap<Mesh, PreparedMesh>();

function prepareMesh(mesh: Mesh): PreparedMesh {
  const known = preparedMeshes.get(mesh);
  if (known) return known;
  const count = (mesh.indices ? mesh.indices.length : mesh.positions.length / 3) / 3;
  const corner = (triangle: number, k: number): Vec3 => {
    const v = mesh.indices ? at(mesh.indices, triangle * 3 + k) : triangle * 3 + k;
    return [at(mesh.positions, v * 3), at(mesh.positions, v * 3 + 1), at(mesh.positions, v * 3 + 2)];
  };
  const boxes = new Float64Array(count * 6);
  const corners = new Float64Array(count * 9);
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const { positions, indices } = mesh;
  for (let t = 0; t < count; t++) {
    const a = (indices ? (indices[t * 3] ?? 0) : t * 3) * 3;
    const b = (indices ? (indices[t * 3 + 1] ?? 0) : t * 3 + 1) * 3;
    const c = (indices ? (indices[t * 3 + 2] ?? 0) : t * 3 + 2) * 3;
    for (let k = 0; k < 3; k++) {
      corners[t * 9 + k] = positions[a + k] ?? 0;
      corners[t * 9 + 3 + k] = positions[b + k] ?? 0;
      corners[t * 9 + 6 + k] = positions[c + k] ?? 0;
      const lo = Math.min(positions[a + k] ?? 0, positions[b + k] ?? 0, positions[c + k] ?? 0);
      const hi = Math.max(positions[a + k] ?? 0, positions[b + k] ?? 0, positions[c + k] ?? 0);
      boxes[t * 6 + k] = lo;
      boxes[t * 6 + 3 + k] = hi;
      box[k] = Math.min(box[k] ?? 0, lo);
      box[3 + k] = Math.max(box[3 + k] ?? 0, hi);
    }
  }
  const triangles = new Float32Array(count * TRIANGLE_WORDS);
  const triangleWords = asWords(triangles);
  const attributes = new Float32Array(count * ATTRIBUTE_WORDS);
  const extras = mesh.uvs2 || mesh.colors ? new Float32Array(count * EXTRA_WORDS).fill(1) : undefined;
  const bvh = count > 0 ? buildBvh(boxes, triangleClip(corners)) : null;
  let lastMaterial = 0;
  let smooth = false;
  for (let i = 0; i < count; i++) {
    const source = at(bvh?.order ?? [], i);
    if (mesh.materials) {
      triangleWords[i * TRIANGLE_WORDS + 7] = at(mesh.materials, source) + 1;
      lastMaterial = Math.max(lastMaterial, at(mesh.materials, source));
    }
    const c0 = corner(source, 0);
    const flat = cross(sub(corner(source, 1), c0), sub(corner(source, 2), c0));
    for (let k = 0; k < 3; k++) {
      triangles.set(corner(source, k), i * TRIANGLE_WORDS + k * 4);
      const v = mesh.indices ? at(mesh.indices, source * 3 + k) : source * 3 + k;
      attributes.set(mesh.normals ? mesh.normals.subarray(v * 3, v * 3 + 3) : flat, i * ATTRIBUTE_WORDS + k * 4);
      if (mesh.normals && !smooth) {
        const n: Vec3 = [at(mesh.normals, v * 3), at(mesh.normals, v * 3 + 1), at(mesh.normals, v * 3 + 2)];
        smooth = length(flat) > 0 && !(Math.abs(dot(n, flat)) > (1 - 1e-6) * length(n) * length(flat));
      }
      if (mesh.uvs) {
        attributes[i * ATTRIBUTE_WORDS + at(UV_WORDS, k * 2)] = at(mesh.uvs, v * 2);
        attributes[i * ATTRIBUTE_WORDS + at(UV_WORDS, k * 2 + 1)] = at(mesh.uvs, v * 2 + 1);
      }
      if (extras) {
        extras[i * EXTRA_WORDS + k * 2] = mesh.uvs2 ? at(mesh.uvs2, v * 2) : 0;
        extras[i * EXTRA_WORDS + k * 2 + 1] = mesh.uvs2 ? at(mesh.uvs2, v * 2 + 1) : 0;
        if (mesh.colors) extras.set(mesh.colors.subarray(v * 4, v * 4 + 4), i * EXTRA_WORDS + 8 + k * 4);
      }
    }
  }
  const prepared = { count, box, nodes: new Uint32Array(bvh?.nodes ?? new ArrayBuffer(0)), triangles, attributes, ownMaterials: !!mesh.materials, lastMaterial, smooth, extras, colored: !!mesh.colors };
  preparedMeshes.set(mesh, prepared);
  return prepared;
}

/**
 * Balls around triangles (nine numbers each: the three corners), at most CAUSTIC_BALLS. The triangles are cut in two
 * by their middles along an axis, again and again where that makes the squares of the boxes' half diagonals add up to
 * less: from afar the solid angle a ball fills goes with its radius squared. A ball's centre is its box's, its radius
 * the distance to the farthest corner.
 */
export function ballsAround(corners: Float64Array): [number, number, number, number][] {
  const count = corners.length / 9;
  const middles = new Float64Array(count * 3);
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) middles[t * 3 + k] = at(corners, t * 9 + k) + at(corners, t * 9 + 3 + k) + at(corners, t * 9 + 6 + k);
  }
  // The triangles in the order of their middles along each axis, and the group each is in
  const orders = [0, 1, 2].map((k) => Array.from({ length: count }, (_, t) => t).sort((a, b) => at(middles, a * 3 + k) - at(middles, b * 3 + k) || a - b));
  const groupOf = new Uint8Array(count);
  const empty = (): number[] => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const grow = (box: number[], t: number): void => {
    for (let c = 0; c < 9; c++) {
      const v = at(corners, t * 9 + c);
      box[c % 3] = Math.min(at(box, c % 3), v);
      box[3 + (c % 3)] = Math.max(at(box, 3 + (c % 3)), v);
    }
  };
  const squared = (box: number[]): number => ((at(box, 3) - at(box, 0)) ** 2 + (at(box, 4) - at(box, 1)) ** 2 + (at(box, 5) - at(box, 2)) ** 2) / 4;
  // A group's best cut: what it takes from the sum, and the triangles that go to a new group
  const bestCut = (group: number): { gain: number; moved: number[] } => {
    let best: { gain: number; moved: number[] } = { gain: 0, moved: [] };
    for (const order of orders) {
      const members = order.filter((t) => groupOf[t] === group);
      // The box of the first i + 1 members, for each i; then the box of the rest, from the end
      const before: number[] = [];
      const box = empty();
      for (const t of members) {
        grow(box, t);
        before.push(squared(box));
      }
      const after = empty();
      for (let i = members.length - 1; i > 0; i--) {
        grow(after, at(members, i));
        const gain = at(before, members.length - 1) - at(before, i - 1) - squared(after);
        if (gain > best.gain) best = { gain, moved: members.slice(i) };
      }
    }
    return best;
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
  return cuts.map((_, g) => {
    const box = empty();
    for (let t = 0; t < count; t++) if (groupOf[t] === g) grow(box, t);
    const centre: Vec3 = [(at(box, 0) + at(box, 3)) / 2, (at(box, 1) + at(box, 4)) / 2, (at(box, 2) + at(box, 5)) / 2];
    let radius = 0;
    for (let t = 0; t < count; t++) {
      if (groupOf[t] !== g) continue;
      for (let c = 0; c < 9; c += 3) radius = Math.max(radius, length(sub([at(corners, t * 9 + c), at(corners, t * 9 + c + 1), at(corners, t * 9 + c + 2)], centre)));
    }
    return [...centre, radius * 1.0001];
  });
}

export function prepareScene(scene: Scene): PreparedScene {
  const meshes = scene.meshes.map(prepareMesh);
  scene.instances.forEach((instance, i) => {
    if (!meshes[instance.mesh] || !scene.materials[instance.material]) throw new Error(`Instance ${i} names a mesh or a material the scene does not have`);
  });
  meshes.forEach((mesh, i) => {
    if (mesh.lastMaterial >= scene.materials.length) throw new Error(`Mesh ${i} names a material the scene does not have`);
  });
  const emits = scene.materials.map((material) => emittingSides(material) > 0);
  const sceneTextures = scene.textures ?? [];
  let features = (scene.environmentMap ? FEATURE_ENVIRONMENT : 0) | (scene.lights?.length ? FEATURE_PUNCTUAL : 0) | (scene.areaLights?.length ? FEATURE_AREA : 0);
  if (scene.background || scene.backgroundMap) features |= FEATURE_BACKGROUND;
  if (scene.environmentMap && scene.environmentRotation && scene.environmentRotation.some((x, i) => x !== UNTURNED[i])) features |= FEATURE_SKY_TURN;
  if ((scene.fog?.density ?? 0) > 0) features |= FEATURE_FOG;
  scene.materials.forEach((material, i) => {
    const maps = [material.normalTexture, material.metallicRoughnessTexture ?? material.roughnessTexture, material.emissiveTexture].filter((texture) => texture !== undefined);
    const layers = [...layerTextures(material), material.metallicTexture].filter((texture) => texture !== undefined);
    const far = farTextures(material).filter((texture) => texture !== undefined);
    if (material.metallicRoughnessTexture !== undefined && (material.roughnessTexture !== undefined || material.metallicTexture !== undefined)) throw new Error(`Material ${i} has a metallic-roughness texture and one of roughness or metallic alone`);
    if ([material.baseColorTexture, material.clearcoatNormalTexture, ...maps, ...layers, ...far].some((texture) => texture !== undefined && !sceneTextures[texture])) throw new Error(`Material ${i} names a texture the scene does not have`);
    if (maps.length > 0) features |= FEATURE_MAPS;
    if (layers.length > 0 || material.roughnessTexture !== undefined) features |= FEATURE_LAYER_MAPS;
    if ([material.baseColorTexture, material.clearcoatNormalTexture, ...maps, ...layers, ...far].some((texture) => texture !== undefined && sceneTextures[texture]?.transform)) features |= FEATURE_UV_TRANSFORM;
    if (material.normalTexture !== undefined) features |= FEATURE_NORMALS;
    if (material.metallic > 0) features |= FEATURE_METAL;
    if ((material.transmission ?? 0) > 0) features |= FEATURE_TRANSMISSION;
    if (material.side || material.emitsBothWays) features |= FEATURE_SIDES;
    if (material.specularColor || material.specularColorTexture !== undefined || (material.ior ?? 1.5) !== 1.5) features |= FEATURE_TINT;
    if ((material.clearcoat ?? 0) > 0) features |= FEATURE_COAT;
    if ((material.clearcoat ?? 0) > 0 && (material.normalTexture !== undefined || material.clearcoatNormalTexture !== undefined)) features |= FEATURE_COAT_NORMAL;
    if (material.sheenColor && Math.max(...material.sheenColor) > 0) features |= FEATURE_SHEEN;
    if (!((material.ior ?? 1.5) >= 1)) throw new Error(`Material ${i} has an index of refraction below 1`);
    if ((material.specular ?? 1) > 0 && (material.metallic < 1 || material.metallicRoughnessTexture !== undefined)) features |= FEATURE_SPECULAR;
    if ((material.alphaCutoff !== undefined || material.blend) && luminance(material.emission) > 0) features |= FEATURE_LIGHT_HOLES;
    if (material.blend) features |= FEATURE_BLEND;
    if ((material.iridescence ?? 0) > 0) features |= FEATURE_IRIDESCENCE;
    if ((material.anisotropy ?? 0) > 0) features |= FEATURE_ANISOTROPY;
    if ((material.diffuseTransmission ?? 0) > 0) features |= FEATURE_DIFFUSE_TRANSMISSION;
    if (scatterStrength(material) > 0) features |= FEATURE_SCATTER | (thinOf(material) ? FEATURE_DIFFUSE_TRANSMISSION : 0);
    if (dispersionSpread(material) > 0) features |= FEATURE_DISPERSION;
    if (paneOf(material)) features |= FEATURE_PANES;
  });
  // An instance of a mesh without triangles is left out
  const placed = scene.instances.filter((instance) => (meshes[instance.mesh]?.count ?? 0) > 0);
  if (placed.length === 0) throw new Error('The scene has no triangles');
  if (placed.some((instance) => meshes[instance.mesh]?.smooth)) features |= FEATURE_NORMALS;
  if (placed.some((instance) => meshes[instance.mesh]?.colored)) features |= FEATURE_COLORS;
  if (sceneTextures.some((texture) => texture.set === 1)) features |= FEATURE_UV2;

  // The instances' boxes in world space: the corners of the mesh's box, transformed, and a little more, since the
  // renderers take rays into the mesh's space with 32-bit floats
  const worldBoxes = new Float64Array(placed.length * 6).fill(Infinity);
  const sceneBox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  placed.forEach((instance, i) => {
    const box = meshes[instance.mesh]?.box ?? [];
    for (let k = 3; k < 6; k++) worldBoxes[i * 6 + k] = -Infinity;
    for (let corner = 0; corner < 8; corner++) {
      const p = transformPoint(instance.transform ?? IDENTITY, [at(box, corner & 1 ? 3 : 0), at(box, corner & 2 ? 4 : 1), at(box, corner & 4 ? 5 : 2)]);
      for (let k = 0; k < 3; k++) {
        worldBoxes[i * 6 + k] = Math.min(at(worldBoxes, i * 6 + k), at(p, k));
        worldBoxes[i * 6 + 3 + k] = Math.max(at(worldBoxes, i * 6 + 3 + k), at(p, k));
      }
    }
    for (let k = 0; k < 3; k++) {
      const lo = at(worldBoxes, i * 6 + k);
      const hi = at(worldBoxes, i * 6 + 3 + k);
      const pad = 1e-5 * Math.max(Math.abs(lo), Math.abs(hi), hi - lo);
      worldBoxes[i * 6 + k] = lo - pad;
      worldBoxes[i * 6 + 3 + k] = hi + pad;
      sceneBox[k] = Math.min(at(sceneBox, k), lo);
      sceneBox[3 + k] = Math.max(at(sceneBox, 3 + k), hi);
    }
  });
  const tlas = buildBvh(worldBoxes);

  // Nodes: the instances' tree first, then each mesh's, their links moved to where they land
  let nodeCount = tlas.nodeCount;
  let triangleCount = 0;
  const placement = meshes.map((m) => {
    const where = { root: nodeCount, firstTriangle: triangleCount };
    nodeCount += m.nodes.length / NODE_WORDS;
    triangleCount += m.count;
    return where;
  });
  const nodes = new ArrayBuffer(nodeCount * NODE_WORDS * 4);
  const nodeWords = new Uint32Array(nodes);
  nodeWords.set(new Uint32Array(tlas.nodes), 0);
  const triangles = new Float32Array(triangleCount * TRIANGLE_WORDS);
  const attributes = new Float32Array(triangleCount * ATTRIBUTE_WORDS);
  meshes.forEach((m, i) => {
    const { root, firstTriangle } = placement[i] ?? { root: 0, firstTriangle: 0 };
    nodeWords.set(m.nodes, root * NODE_WORDS);
    for (let node = root; node < root + m.nodes.length / NODE_WORDS; node++) {
      // A leaf names one triangle or two (bvh.ts), a node its children
      const count = at(nodeWords, node * NODE_WORDS + 7);
      nodeWords[node * NODE_WORDS + 3] = at(nodeWords, node * NODE_WORDS + 3) + (count > 0 ? firstTriangle : root);
      if (count > 1) nodeWords[node * NODE_WORDS + 7] = count + firstTriangle;
    }
    triangles.set(m.triangles, firstTriangle * TRIANGLE_WORDS);
    attributes.set(m.attributes, firstTriangle * ATTRIBUTE_WORDS);
  });

  // Tables: header, instances, materials, lights
  const instanceRecords = new ArrayBuffer(placed.length * INSTANCE_WORDS * 4);
  const instanceFloats = new Float32Array(instanceRecords);
  const instanceWords = new Uint32Array(instanceRecords);
  const instancesAt = HEADER_WORDS;
  const materialsAt = instancesAt + placed.length * INSTANCE_WORDS;
  const lightList: number[] = [];
  // For each light: its triangle's number and where its material's record starts
  const lightOwners: number[] = [];
  let totalPower = 0;
  tlas.order.forEach((source, i) => {
    const instance = placed[source];
    const m = instance && meshes[instance.mesh];
    const where = instance && placement[instance.mesh];
    if (!instance || !m || !where) return;
    const toWorld = instance.transform ?? IDENTITY;
    instanceFloats.set(invert(toWorld), i * INSTANCE_WORDS);
    instanceFloats.set(toWorld, i * INSTANCE_WORDS + 12);
    instanceWords[i * INSTANCE_WORDS + 24] = where.root;
    instanceWords[i * INSTANCE_WORDS + 25] = instance.material;
    if (!m.ownMaterials && !emits[instance.material]) return;
    const own = asWords(m.triangles);
    for (let t = 0; t < m.count; t++) {
      const named = at(own, t * TRIANGLE_WORDS + 7);
      const materialIndex = named > 0 ? named - 1 : instance.material;
      const material = scene.materials[materialIndex];
      if (!material || emittingSides(material) === 0) continue;
      const corner = (k: number): Vec3 =>
        transformPoint(toWorld, [at(m.triangles, t * TRIANGLE_WORDS + k * 4), at(m.triangles, t * TRIANGLE_WORDS + k * 4 + 1), at(m.triangles, t * TRIANGLE_WORDS + k * 4 + 2)]);
      const v0 = corner(0);
      const e1 = sub(corner(1), v0);
      const e2 = sub(corner(2), v0);
      const area = length(cross(e1, e2)) / 2;
      if (!(area > 0)) continue;
      totalPower += luminance(material.emission) * area;
      lightList.push(...v0, totalPower, ...e1, area, ...e2, 0, ...material.emission, 0);
      lightOwners.push(where.firstTriangle + t, materialsAt + materialIndex * MATERIAL_WORDS);
    }
  });
  // The rectangles of light: two triangles each that are in no mesh, with a material that only emits
  const area = scene.areaLights ?? [];
  const materials: Material[] = [...scene.materials, ...area.map((light) => ({ baseColor: [0, 0, 0] as const, metallic: 0, roughness: 1, emission: light.radiance }))];
  area.forEach((light, i) => {
    const diagonal = add(light.halfU, light.halfV);
    const size = length(cross(light.halfU, light.halfV)) * 2;
    if (!(size > 0 && luminance(light.radiance) > 0)) throw new Error(`Area light ${i} has no size or no light`);
    for (const sign of [1, -1]) {
      totalPower += luminance(light.radiance) * size;
      lightList.push(...add(light.centre, scale(diagonal, -sign)), totalPower, ...scale(light.halfU, 2 * sign), size, ...scale(light.halfV, 2 * sign), 0, ...light.radiance, 0);
      lightOwners.push(0, materialsAt + (scene.materials.length + i) * MATERIAL_WORDS);
    }
  });
  const lightCount = lightList.length / LIGHT_WORDS;
  // The running sums become chances; the last is exactly 1, so a random number below 1 always finds a light
  for (let i = 0; i < lightCount; i++) lightList[i * LIGHT_WORDS + 3] = i === lightCount - 1 ? 1 : at(lightList, i * LIGHT_WORDS + 3) / totalPower;
  // The point, spot and directional lights: not among the lights a chance picks by their power, since what one sends
  // depends on where the point is. The shader weighs them at each point.
  const punctual = scene.lights ?? [];
  for (const light of punctual) {
    // (1 − cos as 2 sin², which keeps its digits for a small disc)
    if (light.kind === 'directional') lightList.push(0, 0, 0, 0, ...normalize(light.direction), 0, 2 * Math.sin(Math.min(Math.max(light.angle ?? 0, 0), Math.PI) / 4) ** 2, 0, 0, 0, ...light.irradiance, 0);
    else {
      const [axis, cosOuter, cosInner] = light.kind === 'spot' ? [normalize(light.direction), light.cosOuter, light.cosInner] : [[0, 0, 1], -2, -2];
      lightList.push(...light.position, 0, ...axis, light.range ?? 0, cosOuter, cosInner, 0, 0, ...light.intensity, 0);
    }
    lightOwners.push(light.kind === 'directional' ? 2 : 1, 0);
  }

  // The links: the triangles with a material that is one, in balls
  const linkBox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const linkCorners: number[] = [];
  const isLink = scene.materials.map(causticLink);
  placed.forEach((instance) => {
    const m = meshes[instance.mesh];
    if (!m || !(m.ownMaterials ? isLink.slice(0, m.lastMaterial + 1).some(Boolean) : isLink[instance.material])) return;
    const own = asWords(m.triangles);
    for (let t = 0; t < m.count; t++) {
      const named = at(own, t * TRIANGLE_WORDS + 7);
      if (!isLink[named > 0 ? named - 1 : instance.material]) continue;
      for (let corner = 0; corner < 3; corner++) {
        const point = transformPoint(instance.transform ?? IDENTITY, [at(m.triangles, t * TRIANGLE_WORDS + corner * 4), at(m.triangles, t * TRIANGLE_WORDS + corner * 4 + 1), at(m.triangles, t * TRIANGLE_WORDS + corner * 4 + 2)]);
        linkCorners.push(...point);
        for (let k = 0; k < 3; k++) {
          linkBox[k] = Math.min(at(linkBox, k), at(point, k));
          linkBox[3 + k] = Math.max(at(linkBox, 3 + k), at(point, k));
        }
      }
    }
  });
  const half = [0, 1, 2].map((k) => (at(linkBox, 3 + k) - at(linkBox, k)) / 2);
  const middle: Vec3 = [at(linkBox, 0) + at(half, 0), at(linkBox, 1) + at(half, 1), at(linkBox, 2) + at(half, 2)];
  // The solid angle the emitting triangles fill from there: each one's area, turned and at its distance
  let lampAngle = 0;
  for (let i = 0; i < lightCount; i++) {
    const [corner, e1, e2] = [0, 4, 8].map((k): Vec3 => [at(lightList, i * LIGHT_WORDS + k), at(lightList, i * LIGHT_WORDS + k + 1), at(lightList, i * LIGHT_WORDS + k + 2)]);
    if (!corner || !e1 || !e2) continue;
    const to = sub(middle, add(corner, scale(add(e1, e2), 1 / 3)));
    const distance = length(to);
    lampAngle += distance > 0 ? Math.abs(dot(cross(e1, e2), to)) / (2 * distance ** 3) : Infinity;
  }
  const lamps = lightCount > 0 && lampAngle <= CAUSTIC_LAMP_ANGLE;
  const sky = scene.environmentMap && environmentTable(scene.environmentMap);
  const skyLamp = !!sky && sky.peak >= SKY_LAMP_PEAK && sky.picked > 0 && luminance(scene.environment) > 0;
  // (the light's kernel has no fog)
  const caustics = at(linkBox, 0) <= at(linkBox, 3) && (lamps || punctual.length > 0 || skyLamp) && (features & FEATURE_FOG) === 0;
  const links = caustics ? ballsAround(Float64Array.from(linkCorners)) : [];
  if (caustics) features |= FEATURE_CAUSTICS | (lamps ? FEATURE_CAUSTIC_LAMPS : 0);

  const lightsAt = materialsAt + materials.length * MATERIAL_WORDS;
  const texturesAt = lightsAt + (lightCount + punctual.length) * LIGHT_WORDS;
  const albedoAt = texturesAt + sceneTextures.length * TEXTURE_WORDS;
  const glassAt = albedoAt + ALBEDO_SIZE * ALBEDO_SIZE * ALBEDO_WORDS;
  const glass = (features & FEATURE_TRANSMISSION) !== 0 ? glassTable() : new Float32Array(0);
  const skyAt = glassAt + glass.length;
  // What the triangles have beyond their attributes, where a mesh has any: from a multiple of four words on
  const extrasAt = meshes.some((m) => m.extras) ? Math.ceil((skyAt + (sky?.table.byteLength ?? 0) / 4) / 4) * 4 : 0;
  // Then what camera rays see and how the skies are turned, where the scene has it, and the background's picture
  const extrasEnd = extrasAt > 0 ? extrasAt + triangleCount * EXTRA_WORDS : skyAt + (sky?.table.byteLength ?? 0) / 4;
  const fogAt = (features & FEATURE_FOG) !== 0 ? Math.ceil(extrasEnd / 4) * 4 : 0;
  const fogEnd = fogAt > 0 ? fogAt + FOG_WORDS : extrasEnd;
  const picture = scene.backgroundMap && pictureTable(scene.backgroundMap);
  const backdropAt = (features & (FEATURE_BACKGROUND | FEATURE_SKY_TURN)) !== 0 ? Math.ceil(fogEnd / 4) * 4 : 0;
  const backdropEnd = backdropAt > 0 ? backdropAt + BACKDROP_WORDS + (picture?.byteLength ?? 0) / 4 : fogEnd;
  const ballsAt = links.length > 0 ? Math.ceil(backdropEnd / 4) * 4 : 0;
  const tables = new ArrayBuffer((ballsAt > 0 ? ballsAt + 4 + links.length * 4 : backdropEnd) * 4);
  const floats = new Float32Array(tables);
  const words = new Uint32Array(tables);
  const extent = length([at(sceneBox, 3) - at(sceneBox, 0), at(sceneBox, 4) - at(sceneBox, 1), at(sceneBox, 5) - at(sceneBox, 2)]);
  // The sky against the emitting triangles, by the light each sends into the scene: the sky through the disc the
  // scene's sphere shows it (in the units of the triangles' luminance × area)
  const skyPower = sky ? (luminance(scene.environment) * sky.picked * Math.PI * extent * extent) / 4 : 0;
  const skyChance = skyPower > 0 ? skyPower / (skyPower + totalPower) : 0;
  words.set([instancesAt, materialsAt, lightsAt, lightCount]);
  floats.set([totalPower / (1 - skyChance), extent * 1e-5, skyChance], 4);
  words[7] = punctual.length;
  words[11] = area.length;
  if (sky) {
    words[15] = skyAt;
    words.set(new Uint32Array(sky.table), skyAt);
  }
  floats.set(scene.environment, 8);
  words.set([texturesAt, albedoAt], 12);
  floats.set(albedoTable(), albedoAt);
  if (extrasAt > 0) {
    words[16] = extrasAt;
    floats.fill(1, extrasAt);
    meshes.forEach((m, i) => {
      if (m.extras) floats.set(m.extras, extrasAt + (placement[i]?.firstTriangle ?? 0) * EXTRA_WORDS);
    });
  }
  if (glass.length > 0) {
    words[14] = glassAt;
    floats.set(glass, glassAt);
  }
  if (fogAt > 0 && scene.fog) {
    words[18] = fogAt;
    const grow = extent * 0.01;
    floats.set([...[0, 1, 2].map((k) => at(sceneBox, k) - grow), scene.fog.density, ...[3, 4, 5].map((k) => at(sceneBox, k) + grow), 0, ...scene.fog.color, 0], fogAt);
  }
  if (backdropAt > 0) {
    words[17] = backdropAt;
    floats.set([...lookup((features & FEATURE_SKY_TURN) !== 0 ? (scene.environmentRotation ?? UNTURNED) : UNTURNED), ...lookup(scene.backgroundRotation ?? UNTURNED), ...(scene.background ?? [1, 1, 1])], backdropAt);
    if (picture) {
      words[backdropAt + 27] = backdropAt + BACKDROP_WORDS;
      words.set(new Uint32Array(picture), backdropAt + BACKDROP_WORDS);
    }
  }
  if (ballsAt > 0) {
    words[19] = ballsAt;
    words[ballsAt] = links.length;
    // As the shader's lampPower has it: a point or spot light by what it sends all round, the sun by the disc the
    // scene shows it; the emitting triangles where they are covered
    const lampPower = punctual.reduce((sum, light) => sum + (light.kind === 'directional' ? (luminance(light.irradiance) * Math.PI * extent * extent) / 4 : luminance(light.intensity) * 4 * Math.PI), 0);
    // The sky's picture by what it sends through that disc from all round
    const skyLampPower = skyLamp ? 4 * Math.PI * skyPower : 0;
    floats[ballsAt + 1] = lampPower + ((features & FEATURE_CAUSTIC_LAMPS) !== 0 ? Math.PI * totalPower : 0) + skyLampPower;
    floats[ballsAt + 2] = skyLampPower;
    floats.set(links.flat(), ballsAt + 4);
  }
  words.set(instanceWords, instancesAt);
  materials.forEach((material, i) => {
    const b = materialsAt + i * MATERIAL_WORDS;
    floats.set([...material.baseColor, material.metallic, ...material.emission, material.roughness], b);
    words[b + 8] = material.baseColorTexture === undefined ? 0 : material.baseColorTexture + 1;
    floats.set([material.alphaCutoff ?? 0, material.alpha ?? 1, material.specular ?? 1], b + 9);
    words.set([material.normalTexture, material.metallicRoughnessTexture ?? material.roughnessTexture, material.emissiveTexture].map((texture) => (texture === undefined ? 0 : texture + 1)), b + 12);
    words[b + 52] = material.metallicRoughnessTexture === undefined && material.roughnessTexture !== undefined ? 1 : 0;
    words[b + 53] = material.clearcoatNormalTexture === undefined ? 0 : material.clearcoatNormalTexture + 1;
    floats[b + 54] = material.clearcoatNormalScale ?? 1;
    floats[b + 55] = dispersionSpread(material);
    floats[b + 15] = material.normalScale ?? 1;
    // Beer's law: the colour left after the distance, as what is taken for each unit of length
    const distance = material.attenuationDistance ?? Infinity;
    const taken = (material.attenuationColor ?? [1, 1, 1]).map((c) => (Number.isFinite(distance) ? -Math.log(Math.max(c, 1e-6)) / distance : 0));
    const ior = material.ior ?? 1.5;
    floats.set([...taken, material.transmission ?? 0, ior], b + 16);
    // At an index of 1 light does not bend: a thin wall is the same, and has no direction that divides by zero
    words[b + 21] = (features & FEATURE_PANES) !== 0 && paneOf(material) ? 2 : material.thinWalled || ior < 1.0001 ? 1 : 0;
    floats[b + 22] = material.side === 'front' ? 1 : material.side === 'back' ? -1 : 0;
    words[b + 23] = emittingSides(material);
    words[b + 33] = material.blend ? 1 : 0;
    words.set(layerTextures(material).map((texture) => (texture === undefined ? 0 : texture + 1)), b + 40);
    floats[b + 50] = material.iridescenceThicknessMinimum ?? 100;
    words[b + 51] = material.metallicTexture === undefined ? 0 : material.metallicTexture + 1;
    floats.set([material.iridescence ?? 0, material.iridescenceIor ?? 1.3, material.iridescenceThickness ?? 400, material.anisotropy ?? 0, material.anisotropyRotation ?? 0, material.scatterAnisotropy ?? 0], b + 34);
    floats.set([...(material.scatterColor ?? [0, 0, 0]), scatterStrength(material)], b + 64);
    floats.set([...(material.diffuseTransmissionColor ?? [1, 1, 1]), material.diffuseTransmission ?? 0], b + 56);
    words.set(farTextures(material).map((texture) => (texture === undefined ? 0 : texture + 1)), b + 60);
    floats.set([...(material.specularColor ?? [1, 1, 1]), material.clearcoat ?? 0, material.clearcoatRoughness ?? 0, ...(material.sheenColor ?? [0, 0, 0]), material.sheenRoughness ?? 0], b + 24);
  });
  floats.set(lightList, lightsAt);
  for (let i = 0; i < lightCount + punctual.length; i++) {
    words[lightsAt + i * LIGHT_WORDS + 11] = at(lightOwners, i * 2);
    words[lightsAt + i * LIGHT_WORDS + 15] = at(lightOwners, i * 2 + 1);
  }

  const width = Math.max(1, ...sceneTextures.map((t) => t.width));
  const height = Math.max(1, ...sceneTextures.map((t) => t.height));
  const layers = Math.max(1, sceneTextures.length);
  const data = new Uint8Array(width * height * 4 * layers);
  sceneTextures.forEach((texture, i) => {
    if (texture.data.length !== texture.width * texture.height * 4 || texture.width < 1 || texture.height < 1) throw new Error(`Texture ${i} does not hold width × height pixels`);
    words.set([texture.width, texture.height, WRAPS[texture.wrapU ?? 'repeat'], WRAPS[texture.wrapV ?? 'repeat']], texturesAt + i * TEXTURE_WORDS);
    floats.set(texture.transform ?? [1, 0, 0, 0, 1, 0], texturesAt + i * TEXTURE_WORDS + 4);
    words[texturesAt + i * TEXTURE_WORDS + 10] = texture.set ?? 0;
    for (let y = 0; y < texture.height; y++) data.set(texture.data.subarray(y * texture.width * 4, (y + 1) * texture.width * 4), ((i * height + y) * width) * 4);
  });
  return { nodes, triangles, attributes, tables, textures: { width, height, layers, data }, features, links };
}
