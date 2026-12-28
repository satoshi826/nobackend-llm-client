// The lights as a point looks for them: emitting triangles, and the lights without a size (punctual.ts)
import { EMITTER, HEADER, LIGHT_WORDS, MATERIAL, PUNCTUAL } from '../../layout.ts';
import { FEATURE_SIDES } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

export const LIGHTS = /* wgsl */ `
// ---- emitting triangles

// Where the record of the emitting triangle picked by u starts (in vec4s): each is as likely as it is bright
fn lampPick(u: f32) -> u32 {
  let lights = tableWord(${HEADER.lights}u) >> 2u;
  var lo = 0u;
  var hi = tableWord(${HEADER.lightCount}u) - 1u;
  for (var halving = 0u; halving < 32u && lo < hi; halving++) {
    let mid = (lo + hi) >> 1u;
    if (u < ${f32(`lights + mid * ${LIGHT_WORDS / 4}u`, EMITTER.cdf)}) { hi = mid; } else { lo = mid + 1u; }
  }
  return lights + lo * ${LIGHT_WORDS / 4}u;
}

// A point on an emitting triangle, the triangle picked by u and the point by su and sv, as seen from pos: the point,
// the way to it and how far, its radiance, the cosine at which it shines towards pos (0 where it does not), what its
// material emits (which the triangle is picked by), and the density of picking the point over directions from pos (0
// where it does not shine there)
struct LampPoint {
  on: vec3f,
  wi: vec3f,
  dist: f32,
  radiance: vec3f,
  cosine: f32,
  emitted: f32,
  pdf: f32,
}
fn lampPoint(u: f32, su0: f32, sv: f32, pos: vec3f) -> LampPoint {
  let lb = lampPick(u);
  let le1 = ${vec3f('lb', EMITTER.edge1)};
  let le2 = ${vec3f('lb', EMITTER.edge2)};
  let su = sqrt(su0);
  let radiance = lampAt(${u32('lb', EMITTER.material)} >> 2u, ${u32('lb', EMITTER.triangle)}, su * (1.0 - sv), su * sv);
  let on = ${vec3f('lb', EMITTER.corner)} + le1 * (su * (1.0 - sv)) + le2 * (su * sv);
  let toLight = on - pos;
  let dist = length(toLight);
  let wi = toLight / dist;
  var cosLight = -dot(normalize(cross(le1, le2)), wi);
  if (${has(FEATURE_SIDES)}) {
    // Seen from behind, a light that emits both ways is as bright; one that does not emit on the side seen is dark
    let sides = ${u32(`(${u32('lb', EMITTER.material)} >> 2u)`, MATERIAL.emittingSides)};
    if (cosLight < 0.0) { cosLight = select(0.0, -cosLight, (sides & 2u) != 0u); } else if ((sides & 1u) == 0u) { cosLight = 0.0; }
  }
  let emitted = luminance(${vec3f('lb', EMITTER.emission)});
  var pdf = 0.0;
  if (cosLight > 0.0) { pdf = emitted * dist * dist / (${f32('', HEADER.totalPower)} * cosLight); }
  return LampPoint(on, wi, dist, radiance, cosLight, emitted, pdf);
}

// ---- lights without a size (punctual.ts)

struct Arriving {
  // Towards the light, and how far it is
  wi: vec3f,
  dist: f32,
  // What arrives on a surface that faces the light
  irradiance: vec3f,
}

// What the light whose record starts at lb (in vec4s) sends to a point
fn punctualAt(lb: u32, pos: vec3f) -> Arriving {
  let axis = ${vec4f('lb', PUNCTUAL.direction)};
  let cone = ${vec4f('lb', PUNCTUAL.cosOuter)};
  let color = ${vec3f('lb', PUNCTUAL.intensity)};
  if (bitcast<u32>(cone.w) == 2u) { return Arriving(-axis.xyz, INF, color); }
  let to = ${vec3f('lb', PUNCTUAL.position)} - pos;
  let dist = length(to);
  let wi = to / dist;
  var share = 1.0 / max(dist * dist, 0.01);
  if (axis.w > 0.0) {
    let fade = clamp(1.0 - pow(dist / axis.w, 4.0), 0.0, 1.0);
    share *= fade * fade;
  }
  let cosine = -dot(wi, axis.xyz);
  if (cone.y > cone.x) { share *= smoothstep(cone.x, cone.y, cosine); } else if (!(cosine > cone.x)) { share = 0.0; }
  return Arriving(wi, dist, color * share);
}

// A point, spot or directional light, picked by what each sends to pos, on a surface that faces ng unless light from
// its far side counts too (farSide; a point in the fog takes light from every side): the light, where its record
// starts, 1 over the chance of picking it (0: none), and for a sun with a size 1 − the cosine of its half angle (0:
// none). One is picked by what it sends there: a chance by its power alone would seldom pick the lamp that lights the
// point most.
struct PunctualPick {
  light: Arriving,
  at: u32,
  scale: f32,
  disc: f32,
  // Of a point or spot light with a size: its ball's radius (0: none)
  radius: f32,
}
fn punctualPick(pos: vec3f, ng: vec3f, farSide: bool, pick0: f32) -> PunctualPick {
  let first = (tableWord(${HEADER.lights}u) >> 2u) + tableWord(${HEADER.lightCount}u) * ${LIGHT_WORDS / 4}u;
  var pick = pick0;
  var total = 0.0;
  // scale: what the light picked sends, until the last line
  var out: PunctualPick;
  for (var i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
    let lb = first + i * ${LIGHT_WORDS / 4}u;
    let one = punctualAt(lb, pos);
    // A sun's disc that rises above the surface counts, though its middle may not
    let w = select(0.0, ${f32('lb', PUNCTUAL.disc)}, one.dist == INF);
    var weight = luminance(one.irradiance);
    if (!farSide) { weight *= max(dot(one.wi, ng) + sqrt(w * (2.0 - w)), 0.0); }
    if (!(weight > 0.0)) { continue; }
    total += weight;
    let share = weight / total;
    if (pick < share) {
      out = PunctualPick(one, lb, weight, w, select(${f32('lb', PUNCTUAL.radius)}, 0.0, one.dist == INF));
      pick /= share;
    } else {
      pick = (pick - share) / (1.0 - share);
    }
  }
  if (out.scale > 0.0) { out.scale = total / out.scale; }
  return out;
}

// From the middle of a lamp with a size to a point of it, every one alike on the disc of its ball that faces 'facing'
fn lampDisc(facing: vec3f, radius: f32, u1: f32, u2: f32) -> vec3f {
  let r = radius * sqrt(u1);
  let phi = 2.0 * PI * u2;
  return around(facing, vec3f(r * cos(phi), r * sin(phi), 0.0));
}

// The direction and the distance (w) to a point of the lamp picked, where it has a size: else to its middle
fn lampSeen(picked: PunctualPick, u1: f32, u2: f32) -> vec4f {
  if (!(picked.radius > 0.0)) { return vec4f(picked.light.wi, picked.light.dist); }
  let to = picked.light.wi * picked.light.dist + lampDisc(picked.light.wi, picked.radius, u1, u2);
  return vec4f(normalize(to), length(to));
}

// A direction to a sun with a size, every one in its disc alike: 'towards' its middle, w 1 − the cosine of its half
// angle. Its density over solid angle is 1 / (2π w). (Written after Cycles' sun had been read: NOTICE.txt.)
fn sunPoint(towards: vec3f, w: f32, u1: f32, u2: f32) -> vec3f {
  let t = u1 * w;
  let sine = sqrt(t * (2.0 - t));
  let phi = 2.0 * PI * u2;
  return normalize(around(towards, vec3f(sine * cos(phi), sine * sin(phi), 1.0 - t)));
}
`;
