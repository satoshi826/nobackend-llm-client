// What a data path names on an ID, as Python finds it there. The session knows the types' properties and gives the way
import type { Animated } from './scene';

/** A property that takes keys or a driver, as numbers */
export interface Held {
  get(): number[];
  set(i: number, v: number): void;
  /** One of whole numbers, or one that only steps from value to value, as a switch does */
  whole?: 'INT' | 'STEP';
  /** Blender lets nothing move it */
  still?: boolean;
  /** Blender has it and this bpy does not, so that nothing comes of moving it here */
  lacking?: boolean;
}
export const LACKING: Held = { get: () => [], set: () => undefined, lacking: true };
export const rna = { reach: (_o: Animated, _path: string): Held | undefined => undefined };
