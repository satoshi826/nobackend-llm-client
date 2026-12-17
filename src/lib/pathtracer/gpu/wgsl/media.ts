// Fog, and solids that scatter inside
import { FOG, HEADER, INSTANCE, MATERIAL, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_TRANSMISSION } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

/**
 * The most scatterings in a row inside a solid (FEATURE_SCATTER) between two surfaces: they do not count against
 * maxBounces, roulette ends almost every path well before this, and a path that gets here ends
 */
export const MEDIUM_EVENTS = 1024;

export const MEDIA = /* wgsl */ `
// ---- fog (FEATURE_FOG)

// A direction, every one alike: where the fog sends light (1 / 4π for each unit of solid angle)
fn everyWay(u1: f32, u2: f32) -> vec3f {
  let z = 1.0 - 2.0 * u1;
  let r = sqrt(max(0.0, 1.0 - z * z));
  let phi = 2.0 * PI * u2;
  return vec3f(r * cos(phi), r * sin(phi), z);
}

// Where a way from o along d is inside the fog's box (the fog's words start at f): from x to y, empty where x >= y
fn fogSpan(f: u32, o: vec3f, d: vec3f) -> vec2f {
  let inv = 1.0 / d;
  let ta = (${vec3f('f', FOG.lo)} - o) * inv;
  let tb = (${vec3f('f', FOG.hi)} - o) * inv;
  let near = min(ta, tb);
  let far = max(ta, tb);
  return vec2f(max(max(near.x, near.y), max(near.z, 0.0)), min(far.x, min(far.y, far.z)));
}

// What the fog lets through of light that goes from o along d for dist
fn fogThrough(o: vec3f, d: vec3f, dist: f32) -> f32 {
  let f = tableWord(${HEADER.fog}u) >> 2u;
  let span = fogSpan(f, o, d);
  return exp(-${f32('f', FOG.density)} * max(min(span.y, dist) - span.x, 0.0));
}

// Whether a ray's hit is on the inside of solid glass: the way to it ran inside the glass, where there is no fog
fn insideGlass(hit: Hit, direction: vec3f) -> bool {
  if (!(${has(FEATURE_TRANSMISSION)}) || hit.instance == NONE) { return false; }
  let ib = instanceAt(hit.instance);
  let tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  // To world space by object-to-world's rows, as surfaceAt does
  let toWorld = transpose(mat3x3f(${vec4f('ib', INSTANCE.toWorld[0])}.xyz, ${vec4f('ib', INSTANCE.toWorld[1])}.xyz, ${vec4f('ib', INSTANCE.toWorld[2])}.xyz));
  let a = ${vec3f('tb', TRIANGLE.corners[0], 'triangles')};
  let face = cross(toWorld * (${vec3f('tb', TRIANGLE.corners[1], 'triangles')} - a), toWorld * (${vec3f('tb', TRIANGLE.corners[2], 'triangles')} - a));
  let material = materialAt(ib, hit.triangle);
  return ${f32('material', MATERIAL.transmission)} > 0.0 && ${u32('material', MATERIAL.thin)} == 0u && dot(face, direction) > 0.0;
}

// ---- inside solids that scatter (FEATURE_SCATTER)

// The share of the light one scattering passes on, from the share the solid shows after many (the multiscatter colour
// times the strength) and the anisotropy: KHR_materials_scatter's inversion, after Kulla and Conty 2017; none for none
fn singleScatter(albedo: vec3f, g: f32) -> vec3f {
  let s = clamp(4.09712 + 4.20863 * albedo - sqrt(9.59217 + 41.6808 * albedo + 17.7126 * albedo * albedo), vec3f(0.0), vec3f(1.0));
  let s2 = select(s * s, vec3f(1.0), albedo <= vec3f(0.0));
  return (vec3f(1.0) - s2) / (vec3f(1.0) - g * s2);
}

// A direction scattered from 'direction' by the Henyey-Greenstein phase function of anisotropy g (above 0: onwards)
fn phaseSample(direction: vec3f, g: f32, u1: f32, u2: f32) -> vec3f {
  var cosine = 1.0 - 2.0 * u1;
  if (abs(g) > 1e-3) {
    let k = (1.0 - g * g) / (1.0 - g + 2.0 * g * u1);
    cosine = clamp((1.0 + g * g - k * k) / (2.0 * g), -1.0, 1.0);
  }
  let sine = sqrt(max(0.0, 1.0 - cosine * cosine));
  let phi = 2.0 * PI * u2;
  return around(direction, vec3f(sine * cos(phi), sine * sin(phi), cosine));
}
`;
