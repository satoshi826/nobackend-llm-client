// The environment map and the lights without a size (environment.ts, punctual.ts)
import { ENVIRONMENT, ENVIRONMENT_HEADER } from '../../environment.ts';
import { BACKDROP, HEADER, PUNCTUAL } from '../../layout.ts';
import { FEATURE_SKY_TURN } from '../../prepare.ts';
import { has, plus, vec3f, vec4f } from './storage.ts';

/** The size of the picture whose table starts at `table` (an expression of the shader, in words) */
const pictureSize = (table: string): string => `vec2u(tableWord(${plus(table, ENVIRONMENT.width)}), tableWord(${plus(table, ENVIRONMENT.height)}))`;

export const SKY = /* wgsl */ `
// ---- a path (cpu/render.ts)

fn powerHeuristic(a: f32, b: f32) -> f32 { return a * a / (a * a + b * b); }

// ---- the environment map (environment.ts); sky: where its table starts, in words

fn skyTexel(texels: u32, size: vec2u, x: i32, y: u32) -> vec3f {
  let column = u32((x + i32(size.x)) % i32(size.x));
  let word = tableWord(texels + y * size.x + column);
  return vec3f(vec3u(word, word >> 9u, word >> 18u) & vec3u(0x1ffu)) * ldexp(1.0, i32(word >> 27u) - 24);
}

// Where a direction falls in the picture: both numbers 0 to 1
fn skyPlace(d: vec3f) -> vec2f {
  // Straight up and straight down have no angle around: atan2(0, 0) is not a number on every GPU
  var around = 0.0;
  if (d.x != 0.0 || d.z != 0.0) { around = atan2(d.z, d.x); }
  return vec2f(around / (2.0 * PI) + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

// The environment map's radiance from a direction (in the picture's frame: skyward)
fn skyRadiance(sky: u32, d: vec3f) -> vec3f {
  let size = ${pictureSize('sky')};
  return pictureAt(size, sky + ${ENVIRONMENT_HEADER}u + size.y + size.x * size.y, d);
}

// A picture's radiance from a direction, weighed from the four texels around: its size, and where its texels start
fn pictureAt(size: vec2u, texels: u32, d: vec3f) -> vec3f {
  let at = skyPlace(d) * vec2f(size) - 0.5;
  let y = clamp(at.y, 0.0, f32(size.y - 1u));
  let x0 = floor(at.x);
  let y0 = min(floor(y), f32(size.y - 2u));
  let fx = at.x - x0;
  let fy = y - y0;
  let top = skyTexel(texels, size, i32(x0), u32(y0)) * (1.0 - fx) + skyTexel(texels, size, i32(x0) + 1, u32(y0)) * fx;
  let bottom = skyTexel(texels, size, i32(x0), u32(y0) + 1u) * (1.0 - fx) + skyTexel(texels, size, i32(x0) + 1, u32(y0) + 1u) * fx;
  return top * (1.0 - fy) + bottom * fy;
}

// A direction in the scene as the environment map's picture has it, and back (FEATURE_SKY_TURN; prepare.ts
// BACKDROP_WORDS)
fn skyward(d: vec3f) -> vec3f {
  if (!(${has(FEATURE_SKY_TURN)})) { return d; }
  let r = tableWord(${HEADER.backdrop}u) >> 2u;
  if (r == 0u) { return d; }
  return vec3f(dot(${vec3f('r', BACKDROP.skyTurn[0])}, d), dot(${vec3f('r', BACKDROP.skyTurn[1])}, d), dot(${vec3f('r', BACKDROP.skyTurn[2])}, d));
}
fn fromSky(p: vec3f) -> vec3f {
  if (!(${has(FEATURE_SKY_TURN)})) { return p; }
  let r = tableWord(${HEADER.backdrop}u) >> 2u;
  if (r == 0u) { return p; }
  return ${vec3f('r', BACKDROP.skyTurn[0])} * p.x + ${vec3f('r', BACKDROP.skyTurn[1])} * p.y + ${vec3f('r', BACKDROP.skyTurn[2])} * p.z;
}

// What the camera's rays see where they leave the scene (FEATURE_BACKGROUND): the background's colour, times its
// picture, turned, where it has one
fn backgroundAt(d: vec3f) -> vec3f {
  let r = tableWord(${HEADER.backdrop}u) >> 2u;
  let colour = ${vec4f('r', BACKDROP.color)};
  let picture = bitcast<u32>(colour.w);
  if (picture == 0u) { return colour.xyz; }
  let p = vec3f(dot(${vec3f('r', BACKDROP.backgroundTurn[0])}, d), dot(${vec3f('r', BACKDROP.backgroundTurn[1])}, d), dot(${vec3f('r', BACKDROP.backgroundTurn[2])}, d));
  return colour.xyz * pictureAt(${pictureSize('picture')}, picture + ${ENVIRONMENT_HEADER}u, p);
}

fn tableFloat(at: u32) -> f32 { return tables[at >> 2u][at & 3u]; }

// The chance of the entry 'index' of the running sums that start at 'first'
fn skyChance(first: u32, index: u32) -> f32 {
  var before = 0.0;
  if (index > 0u) { before = tableFloat(first + index - 1u); }
  return tableFloat(first + index) - before;
}

// The density (per solid angle) with which skySample picks a direction
fn skyPdf(sky: u32, d: vec3f) -> f32 {
  let size = ${pictureSize('sky')};
  let rows = sky + ${ENVIRONMENT_HEADER}u;
  let at = skyPlace(d) * vec2f(size);
  let x = min(u32(at.x), size.x - 1u);
  let y = min(u32(at.y), size.y - 1u);
  let sine = sqrt(max(0.0, 1.0 - d.y * d.y));
  if (!(sine > 0.0)) { return 0.0; }
  return skyChance(rows, y) * skyChance(rows + size.y + y * size.x, x) * f32(size.x) * f32(size.y) / (2.0 * PI * PI * sine);
}

// The first entry of 'count' running sums from 'first' on that is above u (x), its chance (y), and how far u is into
// it, 0 to 1 (z)
fn skyFind(first: u32, count: u32, u: f32) -> vec3f {
  var lo = 0u;
  var hi = count - 1u;
  for (var halving = 0u; halving < 32u && lo < hi; halving++) {
    let mid = (lo + hi) >> 1u;
    if (u < tableFloat(first + mid)) { hi = mid; } else { lo = mid + 1u; }
  }
  var before = 0.0;
  if (lo > 0u) { before = tableFloat(first + lo - 1u); }
  let share = tableFloat(first + lo) - before;
  var into = 0.0;
  if (share > 0.0) { into = min((u - before) / share, 0.999999); }
  return vec3f(f32(lo), share, into);
}

// A direction picked by two random numbers (xyz) and its density (w); density 0 when there is none
fn skySample(sky: u32, u1: f32, u2: f32) -> vec4f {
  let size = ${pictureSize('sky')};
  let rows = sky + ${ENVIRONMENT_HEADER}u;
  let row = skyFind(rows, size.y, u1);
  let column = skyFind(rows + size.y + u32(row.x) * size.x, size.x, u2);
  let theta = PI * (row.x + row.z) / f32(size.y);
  let phi = 2.0 * PI * ((column.x + column.z) / f32(size.x) - 0.5);
  let sine = sin(theta);
  if (!(sine > 0.0 && row.y > 0.0 && column.y > 0.0)) { return vec4f(0.0, 1.0, 0.0, 0.0); }
  return vec4f(sine * cos(phi), cos(theta), sine * sin(phi), row.y * column.y * f32(size.x) * f32(size.y) / (2.0 * PI * PI * sine));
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
`;
