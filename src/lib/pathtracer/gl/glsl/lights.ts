// The lights as a point looks for them: emitting triangles, and the lights without a size (punctual.ts;
// gpu/wgsl/lights.ts)
import { EMITTER, HEADER, LIGHT_WORDS, MATERIAL, PUNCTUAL } from '../../layout.ts';
import { FEATURE_SIDES } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

export const LIGHTS = /* glsl */ `
vec3 around(vec3 n, vec3 local);

// ---- emitting triangles

// Where the record of the emitting triangle picked by u starts (in texels): each is as likely as it is bright
uint lampPick(float u) {
  uint lights = tableWord(${HEADER.lights}u) >> 2u;
  uint lo = 0u;
  uint hi = tableWord(${HEADER.lightCount}u) - 1u;
  for (uint halving = 0u; halving < 32u && lo < hi; halving++) {
    uint mid = (lo + hi) >> 1u;
    if (u < ${f32(`lights + mid * ${LIGHT_WORDS / 4}u`, EMITTER.cdf)}) { hi = mid; } else { lo = mid + 1u; }
  }
  return lights + lo * ${LIGHT_WORDS / 4}u;
}

// A point on an emitting triangle, the triangle picked by u and the point by su and sv, as seen from pos: the way to
// it and how far, its radiance, and the density of picking the point over directions from pos (0 where it does not
// shine there)
struct LampPoint {
  vec3 wi;
  float dist;
  vec3 radiance;
  float pdf;
};
LampPoint lampPoint(float u, float su0, float sv, vec3 pos) {
  uint lb = lampPick(u);
  vec3 le1 = ${vec3f('lb', EMITTER.edge1)};
  vec3 le2 = ${vec3f('lb', EMITTER.edge2)};
  float su = sqrt(su0);
  vec3 radiance = lampAt(${u32('lb', EMITTER.material)} >> 2u, ${u32('lb', EMITTER.triangle)}, su * (1.0 - sv), su * sv);
  vec3 on = ${vec3f('lb', EMITTER.corner)} + le1 * (su * (1.0 - sv)) + le2 * (su * sv);
  vec3 toLight = on - pos;
  float dist = length(toLight);
  vec3 wi = toLight / dist;
  float cosLight = -dot(normalize(cross(le1, le2)), wi);
  if (${has(FEATURE_SIDES)}) {
    // Seen from behind, a light that emits both ways is as bright; one that does not emit on the side seen is dark
    uint sides = ${u32(`(${u32('lb', EMITTER.material)} >> 2u)`, MATERIAL.emittingSides)};
    if (cosLight < 0.0) { cosLight = (sides & 2u) != 0u ? -cosLight : 0.0; } else if ((sides & 1u) == 0u) { cosLight = 0.0; }
  }
  float emitted = luminance(${vec3f('lb', EMITTER.emission)});
  float pdf = 0.0;
  if (cosLight > 0.0) { pdf = emitted * dist * dist / (${f32('', HEADER.totalPower)} * cosLight); }
  return LampPoint(wi, dist, radiance, pdf);
}

// ---- lights without a size (punctual.ts)

struct Arriving {
  // Towards the light, and how far it is
  vec3 wi;
  float dist;
  // What arrives on a surface that faces the light
  vec3 irradiance;
};

// What the light whose record starts at lb (in texels) sends to a point
Arriving punctualAt(uint lb, vec3 pos) {
  vec4 axis = ${vec4f('lb', PUNCTUAL.direction)};
  vec4 cone = ${vec4f('lb', PUNCTUAL.cosOuter)};
  vec3 color = ${vec3f('lb', PUNCTUAL.intensity)};
  if (${u32('lb', PUNCTUAL.kind)} == 2u) { return Arriving(-axis.xyz, INF, color); }
  vec3 to = ${vec3f('lb', PUNCTUAL.position)} - pos;
  float dist = length(to);
  vec3 wi = to / dist;
  float share = 1.0 / max(dist * dist, 0.01);
  if (axis.w > 0.0) {
    float fade = clamp(1.0 - pow(dist / axis.w, 4.0), 0.0, 1.0);
    share *= fade * fade;
  }
  float cosine = -dot(wi, axis.xyz);
  if (cone.y > cone.x) { share *= smoothstep(cone.x, cone.y, cosine); } else if (!(cosine > cone.x)) { share = 0.0; }
  return Arriving(wi, dist, color * share);
}

// A point, spot or directional light, picked by what each sends to pos, on a surface that faces ng unless light from
// its far side counts too (farSide; a point in the fog takes light from every side): the light, 1 over the chance of
// picking it (0: none), and for a sun with a size 1 − the cosine of its half angle (0: none). One is picked by what
// it sends there: a chance by its power alone would seldom pick the lamp that lights the point most.
struct PunctualPick {
  Arriving light;
  float scale;
  float disc;
  // Of a point or spot light with a size: its ball's radius (0: none)
  float radius;
};
PunctualPick punctualPick(vec3 pos, vec3 ng, bool farSide, float pick0) {
  uint first = (tableWord(${HEADER.lights}u) >> 2u) + tableWord(${HEADER.lightCount}u) * ${LIGHT_WORDS / 4}u;
  float pick = pick0;
  float total = 0.0;
  // scale: what the light picked sends, until the last line
  PunctualPick picked = PunctualPick(Arriving(vec3(0.0), 0.0, vec3(0.0)), 0.0, 0.0, 0.0);
  for (uint i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
    uint lb = first + i * ${LIGHT_WORDS / 4}u;
    Arriving one = punctualAt(lb, pos);
    // A sun's disc that rises above the surface counts, though its middle may not
    float w = one.dist == INF ? ${f32('lb', PUNCTUAL.disc)} : 0.0;
    float weight = luminance(one.irradiance);
    if (!farSide) { weight *= max(dot(one.wi, ng) + sqrt(w * (2.0 - w)), 0.0); }
    if (!(weight > 0.0)) { continue; }
    total += weight;
    float share = weight / total;
    if (pick < share) {
      picked = PunctualPick(one, weight, w, one.dist == INF ? 0.0 : ${f32('lb', PUNCTUAL.radius)});
      pick /= share;
    } else {
      pick = (pick - share) / (1.0 - share);
    }
  }
  if (picked.scale > 0.0) { picked.scale = total / picked.scale; }
  return picked;
}

// From the middle of a lamp with a size to a point of it, every one alike on the disc of its ball that faces 'facing'
vec3 lampDisc(vec3 facing, float radius, float u1, float u2) {
  float r = radius * sqrt(u1);
  float phi = 2.0 * PI * u2;
  return around(facing, vec3(r * cos(phi), r * sin(phi), 0.0));
}

// The direction and the distance (w) to a point of the lamp picked, where it has a size: else to its middle
vec4 lampSeen(PunctualPick picked, float u1, float u2) {
  if (!(picked.radius > 0.0)) { return vec4(picked.light.wi, picked.light.dist); }
  vec3 to = picked.light.wi * picked.light.dist + lampDisc(picked.light.wi, picked.radius, u1, u2);
  return vec4(normalize(to), length(to));
}

// A direction to a sun with a size, every one in its disc alike: 'towards' its middle, w 1 − the cosine of its half
// angle. Its density over solid angle is 1 / (2π w). (Written after Cycles' sun had been read: NOTICE.txt.)
vec3 sunPoint(vec3 towards, float w, float u1, float u2) {
  float t = u1 * w;
  float sine = sqrt(t * (2.0 - t));
  float phi = 2.0 * PI * u2;
  return normalize(around(towards, vec3(sine * cos(phi), sine * sin(phi), 1.0 - t)));
}
`;
