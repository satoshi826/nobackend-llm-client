// The camera's rays
import { FEATURE_LENS } from '../../prepare.ts';
import * as rng from '../../rng.ts';
import { has } from './storage.ts';

export const CAMERA = /* wgsl */ `
// Where a camera's ray starts, and its direction
struct Ray { origin: vec3f, direction: vec3f }

// A point of the lens, from its centre (FEATURE_LENS): even over the disc for two random numbers
fn lensPoint(u1: f32, u2: f32) -> vec3f {
  let r = params.lens * sqrt(u1);
  let phi = 2.0 * PI * u2;
  return normalize(params.camRight) * (r * cos(phi)) + normalize(params.camUp) * (r * sin(phi));
}

fn cameraRay(pixel: u32, key: u32, index: u32) -> Ray {
  let x = (f32(pixel % params.width) + random(key, index, ${rng.DIM_PIXEL_X}u)) / f32(params.width);
  let y = (f32(pixel / params.width) + random(key, index, ${rng.DIM_PIXEL_Y}u)) / f32(params.height);
  let film = params.camForward + params.camRight * (2.0 * x - 1.0) + params.camUp * (1.0 - 2.0 * y);
  if (${has(FEATURE_LENS)}) {
    // A thin lens: from a point of it through the point the pinhole's ray meets in the plane kept sharp
    let offset = lensPoint(random(key, index, ${rng.DIM_LENS_U}u), random(key, index, ${rng.DIM_LENS_V}u));
    return Ray(params.camPos + offset, normalize(film * params.focus - offset));
  }
  return Ray(params.camPos, normalize(film));
}
`;
