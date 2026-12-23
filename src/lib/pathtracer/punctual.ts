// Point, spot and directional lights: what one sends to a point (from a sun with a size, as from its disc's middle).
// The shader has the same in WGSL (gpu/wgsl/lights.ts), read from the record prepare.ts writes.
import type { PunctualLight } from './scene.ts';
import { dot, length, normalize, scale, sub, type Vec3 } from './vec.ts';

export interface Arriving {
  /** Towards the light */
  direction: Vec3;
  distance: number;
  /** What arrives on a surface that faces the light */
  irradiance: Vec3;
}

/** How much of a spot's light a direction gets: none outside the cone, all of it inside the inner one */
export function spotShare(cosOuter: number, cosInner: number, cosine: number): number {
  if (!(cosInner > cosOuter)) return cosine > cosOuter ? 1 : 0;
  const t = Math.min(Math.max((cosine - cosOuter) / (cosInner - cosOuter), 0), 1);
  return t * t * (3 - 2 * t);
}

export function punctualAt(light: PunctualLight, point: Vec3): Arriving {
  if (light.kind === 'directional') return { direction: scale(normalize(light.direction), -1), distance: Infinity, irradiance: light.irradiance };
  const to = sub(light.position, point);
  const distance = length(to);
  const direction = scale(to, 1 / distance);
  // As three.js and three-gpu-pathtracer have it: the square of the distance is never taken under 0.01, and a
  // range fades the light out towards its end
  let share = 1 / Math.max(distance * distance, 0.01);
  if (light.range) share *= Math.min(Math.max(1 - (distance / light.range) ** 4, 0), 1) ** 2;
  if (light.kind === 'spot') share *= spotShare(light.cosOuter, light.cosInner, -dot(direction, normalize(light.direction)));
  return { direction, distance, irradiance: scale(light.intensity, share) };
}
