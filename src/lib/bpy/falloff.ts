// How a Hook or Warp modifier's effect fades with the distance from its center, as Blender 5.3 has each falloff_type
import type { Settings } from './modifiers';
import { unsupported } from './scene';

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

/** The share a place at a distance gets; NONE gives all of it, also past the radius */
export function falloffWeight(s: Settings, of: string): (distance: number, radius: number) => number {
  const type = s.str('falloff_type');
  if (type === 'NONE') return () => 1;
  const shape = SHAPES[type];
  // A file may hold a curve drawn by hand, which this bpy does not read
  if (!shape) throw unsupported(`${of}Modifier.falloff_type '${type}'`, 'Use LINEAR, SMOOTH or another falloff_type.');
  return (distance, radius) => (distance < radius ? shape(1 - distance / radius) : 0);
}
