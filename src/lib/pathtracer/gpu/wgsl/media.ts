// Fog, and solids that scatter inside
import { EMITTER, FOG, HEADER, INSTANCE, LIGHT_WORDS, MATERIAL, PUNCTUAL, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_SIDES, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

/**
 * The most scatterings in a row inside a solid (FEATURE_SCATTER) between two surfaces: they do not count against
 * maxBounces, roulette ends almost every path well before this, and a path that gets here ends
 */
export const MEDIUM_EVENTS = 1024;

export const MEDIA = /* wgsl */ `
// ---- fog (FEATURE_FOG)

// The lights as a point in the fog looks for them: advance looks for them from a surface by the same steps, written
// out there (as functions of their own those steps would not give a surface's light to the same bits).
// A point on an emitting triangle, the triangle picked by u (by power) and the point by su and sv, as seen from pos:
// the way to it, how far, its radiance, and the density of picking it over directions (0 where it does not shine
// towards pos)
struct LampPoint { wi: vec3f, dist: f32, radiance: vec3f, pdf: f32 }
fn lampPoint(u: f32, su0: f32, sv: f32, pos: vec3f) -> LampPoint {
  let lights = tableWord(${HEADER.lights}u) >> 2u;
  var lo = 0u;
  var hi = tableWord(${HEADER.lightCount}u) - 1u;
  for (var halving = 0u; halving < 32u && lo < hi; halving++) {
    let mid = (lo + hi) >> 1u;
    if (u < ${f32(`lights + mid * ${LIGHT_WORDS / 4}u`, EMITTER.cdf)}) { hi = mid; } else { lo = mid + 1u; }
  }
  let lb = lights + lo * ${LIGHT_WORDS / 4}u;
  let le1 = ${vec3f('lb', EMITTER.edge1)};
  let le2 = ${vec3f('lb', EMITTER.edge2)};
  let su = sqrt(su0);
  let radiance = lampAt(${u32('lb', EMITTER.material)} >> 2u, ${u32('lb', EMITTER.triangle)}, su * (1.0 - sv), su * sv);
  let toLight = ${vec3f('lb', EMITTER.corner)} + le1 * (su * (1.0 - sv)) + le2 * (su * sv) - pos;
  let dist = length(toLight);
  let wi = toLight / dist;
  var cosLight = -dot(normalize(cross(le1, le2)), wi);
  if (${has(FEATURE_SIDES)}) {
    // Seen from behind, a light that emits both ways is as bright; one that does not emit on the side seen is dark
    let sides = ${u32(`(${u32('lb', EMITTER.material)} >> 2u)`, MATERIAL.emittingSides)};
    if (cosLight < 0.0) { cosLight = select(0.0, -cosLight, (sides & 2u) != 0u); } else if ((sides & 1u) == 0u) { cosLight = 0.0; }
  }
  var out = LampPoint(wi, dist, radiance, 0.0);
  if (cosLight > 0.0) { out.pdf = luminance(${vec3f('lb', EMITTER.emission)}) * dist * dist / (${f32('', HEADER.totalPower)} * cosLight); }
  return out;
}

// A point, spot or directional light, picked by what each sends to pos: the light, 1 over the chance of picking it (0:
// none), and for a sun with a size 1 − the cosine of its half angle (0: none)
struct PunctualPick { light: Arriving, scale: f32, disc: f32 }
fn punctualPick(pos: vec3f, pick0: f32) -> PunctualPick {
  let first = (tableWord(${HEADER.lights}u) >> 2u) + tableWord(${HEADER.lightCount}u) * ${LIGHT_WORDS / 4}u;
  var pick = pick0;
  var total = 0.0;
  var chosen = 0.0;
  var light: Arriving;
  var disc = 0.0;
  for (var i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
    let lb = first + i * ${LIGHT_WORDS / 4}u;
    let one = punctualAt(lb, pos);
    let weight = luminance(one.irradiance);
    if (!(weight > 0.0)) { continue; }
    total += weight;
    let share = weight / total;
    if (pick < share) {
      light = one;
      chosen = weight;
      disc = select(0.0, ${f32('lb', PUNCTUAL.disc)}, one.dist == INF);
      pick /= share;
    } else {
      pick = (pick - share) / (1.0 - share);
    }
  }
  var out = PunctualPick(light, 0.0, disc);
  if (chosen > 0.0) { out.scale = total / chosen; }
  return out;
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
  let n = direction;
  let sgn = select(-1.0, 1.0, n.z >= 0.0);
  let fa = -1.0 / (sgn + n.z);
  let fb = n.x * n.y * fa;
  return vec3f(1.0 + sgn * n.x * n.x * fa, sgn * fb, -sgn * n.x) * (sine * cos(phi)) + vec3f(fb, sgn + n.y * n.y * fa, -n.y) * (sine * sin(phi)) + n * cosine;
}
`;
