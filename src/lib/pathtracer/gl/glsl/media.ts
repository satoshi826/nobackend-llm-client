// Fog, and solids that scatter inside (gpu/wgsl/media.ts)
import { FOG, HEADER, INSTANCE, MATERIAL, MATERIAL_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_TRANSMISSION, FEATURE_WITHIN } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

/**
 * The most scatterings in a row inside a solid (FEATURE_SCATTER) between two surfaces: they do not count against
 * maxBounces, roulette ends almost every path well before this, and a path that gets here ends
 */
export const MEDIUM_EVENTS = 1024;

export const MEDIA = /* glsl */ `
vec3 around(vec3 n, vec3 local);

// ---- fog (FEATURE_FOG)

// A direction, every one alike: where the fog sends light (1 / 4π for each unit of solid angle)
vec3 everyWay(float u1, float u2) {
  float z = 1.0 - 2.0 * u1;
  float r = sqrt(max(0.0, 1.0 - z * z));
  float phi = 2.0 * PI * u2;
  return vec3(r * cos(phi), r * sin(phi), z);
}

// Where a way from o along d is inside the fog's box (the fog's words start at f): from x to y, empty where x >= y
vec2 fogSpan(uint f, vec3 o, vec3 d) {
  vec3 inv = 1.0 / d;
  vec3 ta = (${vec3f('f', FOG.lo)} - o) * inv;
  vec3 tb = (${vec3f('f', FOG.hi)} - o) * inv;
  vec3 near = min(ta, tb);
  vec3 far = max(ta, tb);
  return vec2(max(max(near.x, near.y), max(near.z, 0.0)), min(far.x, min(far.y, far.z)));
}

// What the fog lets through of light that goes from o along d for dist
float fogThrough(vec3 o, vec3 d, float dist) {
  uint f = tableWord(${HEADER.fog}u) >> 2u;
  vec2 span = fogSpan(f, o, d);
  return exp(-${f32('f', FOG.density)} * max(min(span.y, dist) - span.x, 0.0));
}

// Whether a ray's hit is on the inside of solid glass: the way to it ran inside the glass, where there is no fog
bool insideGlass(Hit hit, vec3 direction) {
  if (!(${has(FEATURE_TRANSMISSION)}) || hit.instance == NONE) { return false; }
  uint ib = instanceAt(hit.instance);
  uint tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  // To world space by object-to-world's rows, as surfaceAt does
  mat3 toWorld = transpose(mat3(${vec4f('ib', INSTANCE.toWorld[0])}.xyz, ${vec4f('ib', INSTANCE.toWorld[1])}.xyz, ${vec4f('ib', INSTANCE.toWorld[2])}.xyz));
  vec3 a = ${vec3f('tb', TRIANGLE.corners[0], 'triangles')};
  vec3 face = cross(toWorld * (${vec3f('tb', TRIANGLE.corners[1], 'triangles')} - a), toWorld * (${vec3f('tb', TRIANGLE.corners[2], 'triangles')} - a));
  uint material = materialAt(ib, hit.triangle);
  return ${f32('material', MATERIAL.transmission)} > 0.0 && ${u32('material', MATERIAL.thin)} == 0u && dot(face, direction) > 0.0;
}

// ---- within a solid that takes from light (FEATURE_WITHIN)
//
// A path keeps which solid it is within, as a number (the solid's material's + 1; 0: none known), from where it goes
// into the solid until it comes out: whatever it meets on the way, the solid has taken from its light by the way's
// length. A camera in a solid starts within it. Where a path knows none (it came out of a solid that lay in another,
// or its solid's material is past the 254 a number holds), the glass whose back it meets has taken from it, as
// without the feature. The number rides in the path's instance, above the 24 bits that leaves the instance.

uint leaving(uint instance) {
  if (!(${has(FEATURE_WITHIN)})) { return instance; }
  uint low = instance & 0xffffffu;
  return low >= 0xfffffeu ? low | 0xff000000u : low;
}
uint within(uint instance) { return ${has(FEATURE_WITHIN)} ? instance >> 24u : 0u; }
uint leavingWithin(uint instance, uint solid) { return ${has(FEATURE_WITHIN)} ? (instance & 0xffffffu) | (solid << 24u) : instance; }

// The number of the solid a material is of (its record at 'material'): 0 where it lets no light in, is a thin wall,
// takes nothing or scatters inside (FEATURE_SCATTER has its own way)
uint solidOf(uint material) {
  vec3 sigma = ${vec3f('material', MATERIAL.attenuation)};
  uint number = ((material << 2u) - tableWord(${HEADER.materials}u)) / ${MATERIAL_WORDS}u;
  if (!(${f32('material', MATERIAL.transmission)} > 0.0) || ${u32('material', MATERIAL.thin)} != 0u || !(max(sigma.x, max(sigma.y, sigma.z)) > 0.0) || ${f32('material', MATERIAL.scatterStrength)} > 0.0 || number >= 254u) { return 0u; }
  return number + 1u;
}

// The solid a path is within after it went through a surface that is not a thin wall, of that material: into the
// surface's solid from its front; from its back, out of that solid, or still within another that reaches into it
uint across(uint solid, uint material, bool front) {
  uint entered = solidOf(material);
  return front ? entered : (entered == solid ? 0u : solid);
}

// What a solid leaves of light over a way of that length within it (Beer's law)
vec3 leftWithin(uint solid, float far) {
  uint material = (tableWord(${HEADER.materials}u) + (solid - 1u) * ${MATERIAL_WORDS}u) >> 2u;
  return exp(-${vec3f('material', MATERIAL.attenuation)} * far);
}

// The solid a point is in: the one whose surface is above it, seen from inside
uint solidAround(vec3 at) {
  vec3 up = vec3(0.0, 1.0, 0.0);
  Hit hit = closest(at, up, INF, NONE, NONE);
  if (hit.instance == NONE) { return 0u; }
  uint ib = instanceAt(hit.instance);
  uint tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  mat3 toWorld = transpose(mat3(${vec4f('ib', INSTANCE.toWorld[0])}.xyz, ${vec4f('ib', INSTANCE.toWorld[1])}.xyz, ${vec4f('ib', INSTANCE.toWorld[2])}.xyz));
  vec3 a = ${vec3f('tb', TRIANGLE.corners[0], 'triangles')};
  vec3 face = cross(toWorld * (${vec3f('tb', TRIANGLE.corners[1], 'triangles')} - a), toWorld * (${vec3f('tb', TRIANGLE.corners[2], 'triangles')} - a));
  if (!(dot(face, up) > 0.0)) { return 0u; }
  return solidOf(materialAt(ib, hit.triangle));
}

// ---- inside solids that scatter (FEATURE_SCATTER)

// The share of the light one scattering passes on, from the share the solid shows after many (the multiscatter colour
// times the strength) and the anisotropy: KHR_materials_scatter's inversion, after Kulla and Conty 2017; none for none
vec3 singleScatter(vec3 albedo, float g) {
  vec3 s = clamp(4.09712 + 4.20863 * albedo - sqrt(9.59217 + 41.6808 * albedo + 17.7126 * albedo * albedo), vec3(0.0), vec3(1.0));
  vec3 s2 = mix(s * s, vec3(1.0), lessThanEqual(albedo, vec3(0.0)));
  return (vec3(1.0) - s2) / (vec3(1.0) - g * s2);
}

// A direction scattered from 'direction' by the Henyey-Greenstein phase function of anisotropy g (above 0: onwards)
vec3 phaseSample(vec3 direction, float g, float u1, float u2) {
  float cosine = 1.0 - 2.0 * u1;
  if (abs(g) > 1e-3) {
    float k = (1.0 - g * g) / (1.0 - g + 2.0 * g * u1);
    cosine = clamp((1.0 + g * g - k * k) / (2.0 * g), -1.0, 1.0);
  }
  float sine = sqrt(max(0.0, 1.0 - cosine * cosine));
  float phi = 2.0 * PI * u2;
  return around(direction, vec3(sine * cos(phi), sine * sin(phi), cosine));
}
`;
