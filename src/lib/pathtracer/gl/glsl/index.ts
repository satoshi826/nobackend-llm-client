// The path tracer in GLSL ES 3.00, for WebGL2: the WebGPU shader's modules (gpu/wgsl), function for function, and a
// fragment shader that takes each of a pixel's paths from the camera to its end in one go.
//
// Left out (storage.ts LEFT_OUT): the paths from the lights, and the colours glass bends apart. The light kept cell
// by cell of space (RenderOptions.cache) is left out too.
import { FEATURE_WITHIN } from '../../prepare.ts';
import { BSDF } from './bsdf.ts';
import { CAMERA } from './camera.ts';
import { LIGHTS } from './lights.ts';
import { MEDIA } from './media.ts';
import { PATH } from './path.ts';
import { RANDOM } from './random.ts';
import { SHADING } from './shading.ts';
import { SKY } from './sky.ts';
import { has, HEAD, storage } from './storage.ts';
import { SURFACE } from './surface.ts';
import { TEXTURES } from './textures.ts';
import { TRAVERSE } from './traverse.ts';

const MAIN = /* glsl */ `
// The sums the samples before left: the light (a: its luminance squared), the first surface's colour (a: 1 where
// it is a lamp), its normal (w: how far along the path it is)
uniform sampler2D uLight;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
// Pixels in blocks of this many a side take the same path, as a power of two (0: each its own). Only to measure
// what a device loses when neighbours go different ways.
uniform int uBlock;

layout(location = 0) out vec4 oLight;
layout(location = 1) out vec4 oAlbedo;
layout(location = 2) out vec4 oNormal;

// The segments of a path at most: the surfaces it scatters at, the panes it crosses, and its scatterings inside
// solids come to fewer
const uint SEGMENTS = 4096u;

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  // Pixels are numbered row by row from the top left
  ivec2 from = (ivec2(here.x, int(params.height) - 1 - here.y) >> uBlock) << uBlock;
  uint pixel = uint(from.y) * params.width + uint(from.x);
  uint key = pixelKey(params.seed, params.frame, pixel);
  steps = 0u;
  cutoffs = 0u;
  rayKey = 0u;
  allThere = false;
  rayStart = 0.0;
  passPanes = false;
  passed = vec3(1.0);
  passClear = false;
  passedDepth = vec3(0.0);
  hitFront = false;
  vec4 light = vec4(0.0);
  vec4 firstColor = vec4(0.0);
  vec4 firstNormal = vec4(0.0);
  for (uint taken = 0u; taken < params.count; taken++) {
    uint index = params.first + taken;
    Ray ray = cameraRay(pixel, key, index);
    uint instance = NONE;
    if (${has(FEATURE_WITHIN)}) {
      // Within no solid, but where the camera may be in one (params.submerged): then the one a ray upwards finds
      uint solid = 0u;
      if (params.submerged != 0u) {
        rayKey = hash32(key ^ 0x77697468u) & 0xfffffffcu;
        solid = solidAround(ray.origin);
      }
      instance = leavingWithin(NONE, solid);
    }
    Path path = Path(ray.origin, 0u, ray.direction, -1.0, vec3(1.0), instance, vec3(0.0), NONE);
    looking = true;
    lookTint = vec3(1.0);
    lookReach = 0.0;
    seenColor = vec4(1.0, 1.0, 1.0, 0.0);
    seenNormal = vec4(0.0, 0.0, 0.0, 1.0e30);
    for (uint segment = 0u; segment < SEGMENTS; segment++) {
      Hit hit = nearest(path, key, index);
      Shadow lamps[2] = Shadow[2](Shadow(vec3(0.0), 0.0, vec3(0.0), 0u), Shadow(vec3(0.0), 0.0, vec3(0.0), 0u));
      bool on = advance(path, key, index, hit, lamps);
      // (what the ways to a light bring counts where the path has ended too)
      lit(path, lamps);
      if (!on) { break; }
    }
    // Mirrors facing mirrors: what is seen there is only their tint
    if (looking) { seenColor = vec4(lookTint, 0.0); }
    // (a sample that is not a number is left out)
    if (finite(path.radiance)) {
      float y = luminance(path.radiance);
      light += vec4(path.radiance, y * y);
    }
    firstColor += seenColor;
    firstNormal += seenNormal;
  }
  oLight = texelFetch(uLight, here, 0) + light;
  oAlbedo = texelFetch(uAlbedo, here, 0) + firstColor;
  oNormal = texelFetch(uNormal, here, 0) + firstNormal;
}
`;

// The same a segment at a time: each draw takes every pixel's path one segment further, its state kept in six
// texels of integers between draws (a float's bits as they are): the Path (storage.ts) in four; the samples the pixel
// has finished and whether a path is on its way; the finished samples' sum, and that of their luminance squared. A
// path that has ended starts the pixel's next sample in the same draw, up to params.count samples, so no pixel waits
// for a neighbour whose path is longer. A pixel whose paths are short so has more samples than one whose paths are
// long, unless the count ends them: the draws are the same for all.
const SEGMENT = /* glsl */ `
uniform highp usampler2D uState[6];
layout(location = 0) out uvec4 oOrigin;
layout(location = 1) out uvec4 oDirection;
layout(location = 2) out uvec4 oThroughput;
layout(location = 3) out uvec4 oRadiance;
layout(location = 4) out uvec4 oCount;
layout(location = 5) out uvec4 oSum;

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  uvec4 origin = texelFetch(uState[0], here, 0);
  uvec4 direction = texelFetch(uState[1], here, 0);
  uvec4 throughput = texelFetch(uState[2], here, 0);
  uvec4 radiance = texelFetch(uState[3], here, 0);
  uvec4 count = texelFetch(uState[4], here, 0);
  uvec4 sum = texelFetch(uState[5], here, 0);
  oOrigin = origin;
  oDirection = direction;
  oThroughput = throughput;
  oRadiance = radiance;
  oCount = count;
  oSum = sum;
  uint index = count.x;
  // (the pixel has its samples)
  if (count.y == 0u && index >= params.count) { return; }
  // Pixels are numbered row by row from the top left
  uint pixel = uint(int(params.height) - 1 - here.y) * params.width + uint(here.x);
  uint key = pixelKey(params.seed, params.frame, pixel);
  steps = 0u;
  cutoffs = 0u;
  rayKey = 0u;
  allThere = false;
  rayStart = 0.0;
  passPanes = false;
  passed = vec3(1.0);
  passClear = false;
  passedDepth = vec3(0.0);
  hitFront = false;
  looking = false;
  Path path = Path(uintBitsToFloat(origin.xyz), origin.w, uintBitsToFloat(direction.xyz), uintBitsToFloat(direction.w), uintBitsToFloat(throughput.xyz), throughput.w, uintBitsToFloat(radiance.xyz), radiance.w);
  if (count.y == 0u) {
    Ray ray = cameraRay(pixel, key, index);
    uint instance = NONE;
    if (${has(FEATURE_WITHIN)}) {
      // Within no solid, but where the camera may be in one (params.submerged): then the one a ray upwards finds
      uint solid = 0u;
      if (params.submerged != 0u) {
        rayKey = hash32(key ^ 0x77697468u) & 0xfffffffcu;
        solid = solidAround(ray.origin);
      }
      instance = leavingWithin(NONE, solid);
    }
    path = Path(ray.origin, 0u, ray.direction, -1.0, vec3(1.0), instance, vec3(0.0), NONE);
  }
  Hit hit = nearest(path, key, index);
  Shadow lamps[2] = Shadow[2](Shadow(vec3(0.0), 0.0, vec3(0.0), 0u), Shadow(vec3(0.0), 0.0, vec3(0.0), 0u));
  bool on = advance(path, key, index, hit, lamps);
  // (what the ways to a light bring counts where the path has ended too)
  lit(path, lamps);
  if (!on) {
    // (a sample that is not a number is left out)
    if (finite(path.radiance)) {
      float y = luminance(path.radiance);
      oSum = floatBitsToUint(uintBitsToFloat(sum) + vec4(path.radiance, y * y));
    }
    index++;
  }
  oOrigin = uvec4(floatBitsToUint(path.origin), path.status);
  oDirection = uvec4(floatBitsToUint(path.direction), floatBitsToUint(path.lastPdf));
  oThroughput = uvec4(floatBitsToUint(path.throughput), path.instance);
  oRadiance = uvec4(floatBitsToUint(path.radiance), path.triangle);
  oCount = uvec4(index, on ? 1u : 0u, 0u, 0u);
}
`;

const FUNCTIONS = RANDOM + TEXTURES + TRAVERSE + BSDF + MEDIA + SKY + LIGHTS + CAMERA + SURFACE + SHADING + PATH;

/** The samples' shader for a scene's features (prepare.ts), what the render adds (RENDER), and the samples' numbers */
export const path = (features: number, render: number, independent: boolean): string => HEAD + storage(features, render, independent) + FUNCTIONS + MAIN;

/** The shader that takes the paths a segment further, for the same */
export const segment = (features: number, render: number, independent: boolean): string => HEAD + storage(features, render, independent) + FUNCTIONS + SEGMENT;
