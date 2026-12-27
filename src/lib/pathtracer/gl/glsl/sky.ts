// The environment map (environment.ts; gpu/wgsl/sky.ts)
import { ENVIRONMENT, ENVIRONMENT_HEADER } from '../../environment.ts';
import { BACKDROP, HEADER } from '../../layout.ts';
import { FEATURE_SKY_TURN } from '../../prepare.ts';
import { has, plus, u32, vec3f } from './storage.ts';

/** The size of the picture whose table starts at `table` (an expression of the shader, in words) */
const pictureSize = (table: string): string => `uvec2(tableWord(${plus(table, ENVIRONMENT.width)}), tableWord(${plus(table, ENVIRONMENT.height)}))`;

export const SKY = /* glsl */ `
vec3 pictureAt(uvec2 size, uint texels, vec3 d);

// ---- a path (cpu/render.ts)

float powerHeuristic(float a, float b) { return a * a / (a * a + b * b); }

// ---- the environment map (environment.ts); sky: where its table starts, in words

vec3 skyTexel(uint texels, uvec2 size, int x, uint y) {
  uint column = uint((x + int(size.x)) % int(size.x));
  uint word = tableWord(texels + y * size.x + column);
  // 2 to the power of the exponent - 24, by its bits as a float (103: 127 - 24)
  return vec3(uvec3(word, word >> 9u, word >> 18u) & uvec3(0x1ffu)) * uintBitsToFloat(((word >> 27u) + 103u) << 23u);
}

// Where a direction falls in the picture: both numbers 0 to 1
vec2 skyPlace(vec3 d) {
  // Straight up and straight down have no angle around: atan(0, 0) is not a number on every GPU
  float around = 0.0;
  if (d.x != 0.0 || d.z != 0.0) { around = atan(d.z, d.x); }
  return vec2(around / (2.0 * PI) + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

// The environment map's radiance from a direction (in the picture's frame: skyward)
vec3 skyRadiance(uint sky, vec3 d) {
  uvec2 size = ${pictureSize('sky')};
  return pictureAt(size, sky + ${ENVIRONMENT_HEADER}u + size.y + size.x * size.y, d);
}

// A picture's radiance from a direction, weighed from the four texels around: its size, and where its texels start
vec3 pictureAt(uvec2 size, uint texels, vec3 d) {
  vec2 at = skyPlace(d) * vec2(size) - 0.5;
  float y = clamp(at.y, 0.0, float(size.y - 1u));
  float x0 = floor(at.x);
  float y0 = min(floor(y), float(size.y - 2u));
  float fx = at.x - x0;
  float fy = y - y0;
  vec3 top = skyTexel(texels, size, int(x0), uint(y0)) * (1.0 - fx) + skyTexel(texels, size, int(x0) + 1, uint(y0)) * fx;
  vec3 bottom = skyTexel(texels, size, int(x0), uint(y0) + 1u) * (1.0 - fx) + skyTexel(texels, size, int(x0) + 1, uint(y0) + 1u) * fx;
  return top * (1.0 - fy) + bottom * fy;
}

// A direction in the scene as the environment map's picture has it, and back (FEATURE_SKY_TURN; prepare.ts
// BACKDROP_WORDS)
vec3 skyward(vec3 d) {
  if (!(${has(FEATURE_SKY_TURN)})) { return d; }
  uint r = tableWord(${HEADER.backdrop}u) >> 2u;
  if (r == 0u) { return d; }
  return vec3(dot(${vec3f('r', BACKDROP.skyTurn[0])}, d), dot(${vec3f('r', BACKDROP.skyTurn[1])}, d), dot(${vec3f('r', BACKDROP.skyTurn[2])}, d));
}
vec3 fromSky(vec3 p) {
  if (!(${has(FEATURE_SKY_TURN)})) { return p; }
  uint r = tableWord(${HEADER.backdrop}u) >> 2u;
  if (r == 0u) { return p; }
  return ${vec3f('r', BACKDROP.skyTurn[0])} * p.x + ${vec3f('r', BACKDROP.skyTurn[1])} * p.y + ${vec3f('r', BACKDROP.skyTurn[2])} * p.z;
}

// What the camera's rays see where they leave the scene (FEATURE_BACKGROUND): the background's colour, times its
// picture, turned, where it has one
vec3 backgroundAt(vec3 d) {
  uint r = tableWord(${HEADER.backdrop}u) >> 2u;
  vec3 colour = ${vec3f('r', BACKDROP.color)};
  uint picture = ${u32('r', BACKDROP.picture)};
  if (picture == 0u) { return colour; }
  vec3 p = vec3(dot(${vec3f('r', BACKDROP.backgroundTurn[0])}, d), dot(${vec3f('r', BACKDROP.backgroundTurn[1])}, d), dot(${vec3f('r', BACKDROP.backgroundTurn[2])}, d));
  return colour * pictureAt(${pictureSize('picture')}, picture + ${ENVIRONMENT_HEADER}u, p);
}

float tableFloat(uint at) { return F(uTables, at >> 2u)[at & 3u]; }

// The chance of the entry 'index' of the running sums that start at 'first'
float skyChance(uint first, uint index) {
  float before = 0.0;
  if (index > 0u) { before = tableFloat(first + index - 1u); }
  return tableFloat(first + index) - before;
}

// The density (per solid angle) with which skySample picks a direction
float skyPdf(uint sky, vec3 d) {
  uvec2 size = ${pictureSize('sky')};
  uint rows = sky + ${ENVIRONMENT_HEADER}u;
  // At least 0: rounding may leave an angle's end just below, and a uint of that is not defined
  vec2 at = max(skyPlace(d) * vec2(size), vec2(0.0));
  uint x = min(uint(at.x), size.x - 1u);
  uint y = min(uint(at.y), size.y - 1u);
  float sine = sqrt(max(0.0, 1.0 - d.y * d.y));
  if (!(sine > 0.0)) { return 0.0; }
  return skyChance(rows, y) * skyChance(rows + size.y + y * size.x, x) * float(size.x) * float(size.y) / (2.0 * PI * PI * sine);
}

// The first entry of 'count' running sums from 'first' on that is above u (x), its chance (y), and how far u is into
// it, 0 to 1 (z)
vec3 skyFind(uint first, uint count, float u) {
  uint lo = 0u;
  uint hi = count - 1u;
  for (uint halving = 0u; halving < 32u && lo < hi; halving++) {
    uint mid = (lo + hi) >> 1u;
    if (u < tableFloat(first + mid)) { hi = mid; } else { lo = mid + 1u; }
  }
  float before = 0.0;
  if (lo > 0u) { before = tableFloat(first + lo - 1u); }
  float share = tableFloat(first + lo) - before;
  float into = 0.0;
  if (share > 0.0) { into = min((u - before) / share, 0.999999); }
  return vec3(float(lo), share, into);
}

// A direction picked by two random numbers (xyz) and its density (w); density 0 when there is none
vec4 skySample(uint sky, float u1, float u2) {
  uvec2 size = ${pictureSize('sky')};
  uint rows = sky + ${ENVIRONMENT_HEADER}u;
  vec3 row = skyFind(rows, size.y, u1);
  vec3 column = skyFind(rows + size.y + uint(row.x) * size.x, size.x, u2);
  float theta = PI * (row.x + row.z) / float(size.y);
  float phi = 2.0 * PI * ((column.x + column.z) / float(size.x) - 0.5);
  float sine = sin(theta);
  if (!(sine > 0.0 && row.y > 0.0 && column.y > 0.0)) { return vec4(0.0, 1.0, 0.0, 0.0); }
  return vec4(sine * cos(phi), cos(theta), sine * sin(phi), row.y * column.y * float(size.x) * float(size.y) / (2.0 * PI * PI * sine));
}
`;
