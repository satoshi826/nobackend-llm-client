// What the nodes of a geometry node tree read of the scene
import type { Mat4 } from '../math';
import type { Collection, Obj } from '../scene';
import type { Geo } from './set';

/** What the nodes read of the scene */
export interface Env {
  /** The object the modifier is on */
  self: Obj | null;
  /** An object's evaluated geometry, in its own space */
  geometryOf(o: Obj): Geo;
  /** Where an object stands in the world */
  matrixOf(o: Obj): Mat4;
  /** The objects of a collection and of those in it */
  objectsOf(c: Collection): Obj[];
  /** The frame the scene is at, where the evaluation knows it */
  time?: { frame: number; fps: number };
}
