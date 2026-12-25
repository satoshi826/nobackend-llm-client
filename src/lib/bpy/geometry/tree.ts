// A geometry node tree as the evaluator reads one, and what the scene gives it
import type { Mat4 } from '../math';
import type { Collection, Obj, RampStop } from '../scene';
import type { Geo } from './set';

export interface GeoSocket {
  id: string;
  name: string;
  /** Blender's socket type: GEOMETRY, VALUE, INT, BOOLEAN, VECTOR, RGBA, ROTATION, MATRIX, STRING, OBJECT, COLLECTION, MATERIAL, IMAGE, MENU */
  t: string;
  /** What an input has when nothing is linked to it */
  v?: unknown;
  off?: boolean;
  /** It takes several links */
  multi?: boolean;
}
export interface GeoNode {
  name: string;
  idname: string;
  props: Map<string, unknown>;
  inputs: GeoSocket[];
  outputs: GeoSocket[];
  mute?: boolean;
  ramp?: { stops: RampStop[]; interpolation: string; colorMode: string };
}
export interface GeoLink {
  from: GeoNode;
  fromSocket: string;
  to: GeoNode;
  toSocket: string;
  /** Its place among the links into an input that takes several */
  order: number;
}
/** A socket of the group itself: an input a modifier or a Group node gives a value, or an output */
export interface GroupSocket {
  id: string;
  name: string;
  t: string;
  output: boolean;
  v?: unknown;
}
export interface GeoTree {
  name: string;
  nodes: GeoNode[];
  links: GeoLink[];
  sockets: GroupSocket[];
}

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
  frame: number;
  fps: number;
}
