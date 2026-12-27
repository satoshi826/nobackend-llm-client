// The camera's rays (gpu/wgsl/camera.ts)
import * as rng from '../../rng.ts';
import { RENDER, renders } from './storage.ts';

export const CAMERA = /* glsl */ `
// Where a camera's ray starts, and its direction
struct Ray { vec3 origin; vec3 direction; };

// A point of the lens, from its centre (RENDER.lens): even over the disc for two random numbers
vec3 lensPoint(float u1, float u2) {
  float r = params.lens * sqrt(u1);
  float phi = 2.0 * PI * u2;
  return normalize(params.camRight) * (r * cos(phi)) + normalize(params.camUp) * (r * sin(phi));
}

Ray cameraRay(uint pixel, uint key, uint index) {
  float x = (float(pixel % params.width) + random(key, index, ${rng.DIM_PIXEL_X}u)) / float(params.width);
  float y = (float(pixel / params.width) + random(key, index, ${rng.DIM_PIXEL_Y}u)) / float(params.height);
  vec3 film = params.camForward + params.camRight * (2.0 * x - 1.0) + params.camUp * (1.0 - 2.0 * y);
  if (${renders(RENDER.lens)}) {
    // A thin lens: from a point of it through the point the pinhole's ray meets in the plane kept sharp
    vec3 offset = lensPoint(random(key, index, ${rng.DIM_LENS_U}u), random(key, index, ${rng.DIM_LENS_V}u));
    return Ray(params.camPos + offset, normalize(film * params.focus - offset));
  }
  return Ray(params.camPos, normalize(film));
}
`;
