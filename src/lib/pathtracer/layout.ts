// How the scene's buffers hold their records (prepare.ts): each record's layout is stated here once, by field name.
// prepare.ts and geometry.ts write by these names, the CPU reference reads by them, and the shader's reads are made
// from them (gpu/wgsl/storage.ts: f32, u32, vec3f and the like). A layout one module makes is stated there, in the same
// way: the trees' nodes (bvh.ts), the environment map's table (environment.ts), the microfacets' tables (albedo.ts), the
// uniform block and the paths' counters (gpu/wgsl/storage.ts).
//
// A record is a plain object: for each field the word (32 bits) it starts at, counted from the record's start, or a
// list of them where the record has one for each corner or row. A field is 32-bit floats unless it is said to be an
// integer; a texture is named by its number + 1, an integer (0: none). Words no field names are unused. The shader
// reads four words at a time (a vec4f), so what it reads as one vector lies within four words that start at a
// multiple of four.
import { at } from './vec.ts';

/** A triangle's corners in the mesh's space (the triangles' buffer) */
export const TRIANGLE_WORDS = 12;
export const TRIANGLE = {
  // x, y, z of each corner
  corners: [0, 4, 8],
  // The triangle's own material + 1, an integer (0: the instance's)
  material: 7
} as const;

/** What shading reads of a triangle (the attributes' buffer): the corners' normals, with the uvs in the words left over */
export const ATTRIBUTE_WORDS = 16;
export const ATTRIBUTE = {
  // x, y, z of each corner's normal
  normals: [0, 4, 8],
  // u0, v0, u1, v1, u2, v2
  uvs: [3, 7, 11, 12, 13, 14]
} as const;

/** What a triangle has beyond its attributes, in a scene where a mesh has any of it (HEADER.extras) */
export const EXTRA_WORDS = 20;
export const EXTRA = {
  // The second uvs: u0, v0, u1, v1, u2, v2
  uvs: [0, 1, 2, 3, 4, 5],
  // r, g, b, alpha of each corner (1 where the mesh has no colours)
  colors: [8, 12, 16]
} as const;

/** An instance of a mesh, in the order the instances' tree holds them */
export const INSTANCE_WORDS = 28;
export const INSTANCE = {
  // World to object and object to world: the three rows of each, four numbers a row
  toObject: [0, 4, 8],
  toWorld: [12, 16, 20],
  // Integers: the node its mesh's tree starts at, the number of its material, and its own number as the scene lists
  // the instances that have triangles (the same wherever it is: its place in the tree's order is not)
  root: 24, material: 25, listed: 26
} as const;

/** A material: its numbers, and the textures that go with them */
export const MATERIAL_WORDS = 68;
export const MATERIAL = {
  baseColor: 0, metallic: 3,
  emission: 4, roughness: 7,
  // alphaCutoff 0: the surface is whole
  baseColorTexture: 8, alphaCutoff: 9, alpha: 10, specular: 11,
  // metallicRoughnessTexture: also a texture of roughness alone (roughnessAlone)
  normalTexture: 12, metallicRoughnessTexture: 13, emissiveTexture: 14, normalScale: 15,
  // attenuation: what solid glass takes from light for each unit of length (r, g, b)
  attenuation: 16, transmission: 19,
  // ior: the index of refraction. thin, an integer: 1 for a thin wall, 2 for a pane. side: the one side the surface
  // has (1: the front, −1: the back, 0: both). emittingSides, an integer: the sides emission leaves (1: the front,
  // 2: the back, added), and 4 added where the vertices' colours multiply it
  ior: 20, thin: 21, side: 22, emittingSides: 23,
  // clearcoat: the clear coat's strength
  specularColor: 24, clearcoat: 27,
  clearcoatRoughness: 28, sheenColor: 29,
  // blend, an integer: 1 where alpha is the share of rays the surface is there for. iridescenceIor: the film's index
  // of refraction
  sheenRoughness: 32, blend: 33, iridescence: 34, iridescenceIor: 35,
  // iridescenceThickness: the film's. anisotropyRotation: its direction's angle. scatterAnisotropy: the scattering's
  iridescenceThickness: 36, anisotropy: 37, anisotropyRotation: 38, scatterAnisotropy: 39,
  clearcoatTexture: 40, clearcoatRoughnessTexture: 41, sheenColorTexture: 42, sheenRoughnessTexture: 43,
  specularTexture: 44, specularColorTexture: 45, transmissionTexture: 46, iridescenceTexture: 47,
  // iridescenceThicknessMinimum: the film's least thickness. metallicTexture: a metallic texture of its own
  iridescenceThicknessTexture: 48, anisotropyTexture: 49, iridescenceThicknessMinimum: 50, metallicTexture: 51,
  // roughnessAlone, an integer: 1 where the metallic-roughness texture gives roughness only. dispersionSpread: half
  // of n_F − n_C (0: none)
  roughnessAlone: 52, clearcoatNormalTexture: 53, clearcoatNormalScale: 54, dispersionSpread: 55,
  // The colour of what leaves on the far side, and the share of the diffuse part that does
  diffuseTransmissionColor: 56, diffuseTransmission: 59,
  diffuseTransmissionTexture: 60, diffuseTransmissionColorTexture: 61, scatterColorTexture: 62, scatterStrengthTexture: 63,
  // The colour after many scatterings, and the strength of the scattering (0: none)
  scatterColor: 64, scatterStrength: 67
} as const;

/** A texture: how its layer of the textures' pixels is read */
export const TEXTURE_WORDS = 12;
export const TEXTURE = {
  // Integers. wrapU, wrapV: how it goes on outside 0..1 along u and along v (0 repeat, 1 clamp, 2 mirror)
  width: 0, height: 1, wrapU: 2, wrapV: 3,
  // Its transform's a, b, c, d, e, f
  transform: 4,
  // An integer: the set of uvs it is read with (0 or 1)
  set: 10
} as const;

/**
 * A light: one emitting triangle, in world space. A rectangle of light is two such triangles, the last of them, each
 * with a material of its own after the scene's. The point, spot and directional lights follow, each as long (PUNCTUAL).
 */
export const LIGHT_WORDS = 16;
export const EMITTER = {
  // cdf: the chance of this light or one before it
  corner: 0, cdf: 3,
  edge1: 4, area: 7,
  // triangle, an integer: the triangle's number
  edge2: 8, triangle: 11,
  // The material's emission, and where the material's record starts (an integer, in words)
  emission: 12, material: 15
} as const;
/** A point, spot or directional light (LIGHT_WORDS) */
export const PUNCTUAL = {
  // radius: of the ball its light leaves (0: a point; a directional light has disc)
  position: 0, radius: 3,
  // The way it shines, and its range (0: none)
  direction: 4, range: 7,
  // The cosines of the cone's half angle and of the angle the light is whole inside (a point light: both −2). For a
  // directional light disc is in cosOuter's place: 1 − the cosine of its disc's half angle (0 without a size). kind,
  // an integer: 2 for a directional light and 1 for the others
  cosOuter: 8, disc: 8, cosInner: 9, kind: 11,
  // (directional: irradiance)
  intensity: 12
} as const;

/**
 * What camera rays see and how the skies are turned, where the scene has a background or a turned environment map
 * (HEADER.backdrop)
 */
export const BACKDROP_WORDS = 28;
export const BACKDROP = {
  // The three rows of the turn that takes a direction in the scene to where the environment map's picture has it
  // (the transpose of Scene.environmentRotation), and the same for the background's picture
  skyTurn: [0, 4, 8],
  backgroundTurn: [12, 16, 20],
  // The background's colour (white where it has a picture only), and where its picture starts, an integer (0: none;
  // width, height, 2 unused, then the texels as environment.ts packs them)
  color: 24, picture: 27
} as const;

/** The tables' header. Where a table starts is an integer, in words. */
export const HEADER_WORDS = 20;
export const HEADER = {
  // lightCount, an integer: the number of emitting triangles
  instances: 0, materials: 1, lights: 2, lightCount: 3,
  // totalPower: the emitting triangles' and the environment map's, which a triangle is picked by its share of.
  // skyChance: the chance that a point on a light is looked for in the environment map. punctualCount, an integer:
  // the number of point, spot and directional lights
  totalPower: 4, extent: 5, skyChance: 6, punctualCount: 7,
  // The environment's radiance. areaCount, an integer: the number of rectangles of light
  environment: 8, areaCount: 11,
  // glass, sky (the environment map's table): 0 where the scene has none
  textures: 12, albedo: 13, glass: 14, sky: 15,
  // 0 where the scene has none: the triangles' extras, the backdrop, the fog, the links' balls (FEATURE_CAUSTICS)
  extras: 16, backdrop: 17, fog: 18, balls: 19
} as const;

/**
 * The fog (HEADER.fog). Its box is the scene's surfaces' box grown on each side by a hundredth of its diagonal: rays
 * that leave it see the sky.
 */
export const FOG_WORDS = 12;
export const FOG = {
  // The least corner of the box it fills, and what it takes from light for each unit of length
  lo: 0, density: 3,
  // The greatest corner
  hi: 4,
  // The share of what it takes that it scatters on (r, g, b)
  color: 8
} as const;

/** The links' balls (HEADER.balls): these words, then each ball (BALL) */
export const BALLS = {
  // count, an integer. power: what the light's kernel picks its lamps by. skyPower: the environment map's part of it
  // (SKY_LAMP_PEAK; 0: none)
  count: 0, power: 1, skyPower: 2,
  // Where the first ball starts
  first: 4
} as const;
export const BALL_WORDS = 4;
export const BALL = { centre: 0, radius: 3 } as const;

/** The values for fields of a record: a number each, or the numbers of a field of several words */
type Fields<L> = { [K in keyof L]?: number | ArrayLike<number> };

/** Writes fields of the record that starts at `base`, by their names in its layout (a list's from its first on) */
export function put<L extends Record<string, number | readonly number[]>>(into: Float32Array | Uint32Array | number[], base: number, layout: L, fields: Fields<L>): void {
  for (const name in fields) {
    const value: number | ArrayLike<number> | undefined = fields[name];
    if (value === undefined) continue;
    const start: number | readonly number[] = layout[name] ?? 0;
    const first = base + (typeof start === 'number' ? start : at(start, 0));
    if (typeof value === 'number') into[first] = value;
    else for (let k = 0; k < value.length; k++) into[first + k] = at(value, k);
  }
}

/** A record of so many words: the fields given, and 0 in the others */
export function record<L extends Record<string, number | readonly number[]>>(words: number, layout: L, fields: Fields<L>): number[] {
  const made = Array.from({ length: words }, () => 0);
  put(made, 0, layout, fields);
  return made;
}

// A record the shader declares as a struct is stated as its fields in order, each with its type in WGSL: the
// struct's text and the word each field starts at both come from that.

type FieldType = 'u32' | 'f32' | 'atomic<u32>' | 'vec3f' | 'vec4f';

/** The fields as the struct's members in WGSL */
export const members = (fields: Record<string, FieldType>): string =>
  Object.entries(fields)
    .map(([name, type]) => `${name}: ${type}`)
    .join(', ');

/** The word each field starts at, as WGSL lays a struct out: a vector starts at a multiple of four words */
export function offsets<T extends Record<string, FieldType>>(fields: T): { [K in keyof T]: number } {
  let next = 0;
  const starts: { [K in keyof T]?: number } = {};
  for (const name in fields) {
    const words = fields[name] === 'vec3f' ? 3 : fields[name] === 'vec4f' ? 4 : 1;
    if (words > 1) next = Math.ceil(next / 4) * 4;
    starts[name] = next;
    next += words;
  }
  const whole = (given: { [K in keyof T]?: number }): given is { [K in keyof T]: number } => Object.keys(fields).every((name) => name in given);
  if (!whole(starts)) throw new Error('A field without a place');
  return starts;
}
