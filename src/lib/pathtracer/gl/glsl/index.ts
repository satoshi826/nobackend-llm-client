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

/** The samples' shader for a scene's features (prepare.ts), what the render adds (RENDER), and the samples' numbers */
export const path = (features: number, render: number, independent: boolean): string =>
  HEAD + storage(features, render, independent) + RANDOM + TEXTURES + TRAVERSE + BSDF + MEDIA + SKY + LIGHTS + CAMERA + SURFACE + SHADING + PATH + MAIN;
