// How a Hook or Warp modifier's effect fades with the distance from its center, as Blender 5.3 has each falloff_type
import { isMapping, readersOf } from './curve-mapping';
import type { Settings } from './modifiers';

/** By how near a place is: 1 at the center, 0 at the radius */
const SHAPES: Record<string, ((t: number) => number) | undefined> = {
  SMOOTH: (t) => t * t * (3 - 2 * t),
  SPHERE: (t) => Math.sqrt(t * (2 - t)),
  ROOT: (t) => Math.sqrt(t),
  INVERSE_SQUARE: (t) => t * (2 - t),
  SHARP: (t) => t * t,
  LINEAR: (t) => t,
  CONSTANT: () => 1
};

/** A curve drawn by hand */
export const drawn = (curve: unknown): ((t: number) => number) | undefined => (isMapping(curve) ? readersOf(curve)[0]?.at : undefined);

/** The share a place gets, by how near it is; without one all of it, also past the radius */
export const falloffOf = (s: Settings): ((near: number) => number) | undefined => {
  const type = s.str('falloff_type');
  return type === 'CURVE' ? drawn(s.get('falloff_curve')) : SHAPES[type];
};
