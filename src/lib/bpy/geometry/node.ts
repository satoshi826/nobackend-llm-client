// What a geometry node is given and what it gives
import type { Collection, Image, Material, Obj, VectorFont } from '../scene';
import type { Field } from './field';
import type { Bundle, Geo, InstanceRef, Kind } from './set';
import type { ShaderNode } from '../scene';
import type { Env } from './tree';

/** A value that is neither a geometry nor a field: a text, a material, an object, a collection, an image, a font, or nothing */
export class Thing {
  readonly v: string | Material | Obj | Collection | Image | VectorFont | null;
  constructor(v: Thing['v']) {
    this.v = v;
  }
}
/** A part of a tree given on as a value: Evaluate Closure works it out with inputs of its own, by their names */
export class Closure {
  /** Without it, a closure nothing was linked for: Evaluate Closure passes its inputs on to the outputs of their names */
  readonly call?: (given: (name: string) => Value | undefined) => (name: string) => Value | undefined;
  constructor(call?: Closure['call']) {
    this.call = call;
  }
}
/** Values in a row. A node that works out numbers or texts does so for each of them; any other takes a list as nothing */
export class List {
  readonly items: readonly Value[];
  constructor(items: readonly Value[]) {
    this.items = items;
  }
}
export type Value = Geo | Field | Thing | Bundle | Closure | List;
/** What a node gives for an output: the value, or a function that works it out when a link asks for it */
export type Out = Value | (() => Value);
export type NodeFn = (c: NodeCall) => Record<string, Out>;

/** One node being worked out: its inputs as the kind asked for, its settings, and the scene. An input is named by its
 * identifier, or by its name where several of a name differ by which is on */
export interface NodeCall {
  readonly node: ShaderNode;
  readonly env: Env;
  has(id: string): boolean;
  linked(id: string): boolean;
  /** A setting of the node that is a word */
  prop(name: string): string;
  /** A setting that is a switch */
  on(name: string): boolean;
  raw(id: string): Value;
  /** The same node with a geometry input given, in place of what is linked to it */
  given(id: string, g: Geo): NodeCall;
  geo(id: string): Geo;
  /** Every geometry linked to an input that takes several */
  geos(id: string): Geo[];
  /** Every text linked to an input that takes several, in the same order */
  texts(id: string): string[];
  /** Everything linked to an input that takes several, in the same order */
  raws(id: string): Value[];
  /** What an input that takes a field makes of a list: a float of zeros, whatever its socket's kind; none: it is no list */
  zeros(id: string): Field | undefined;
  /** An input as a field of its socket's kind, or of the kind asked for */
  field(id: string, as?: Kind): Field;
  /** An input that takes no field: its numbers */
  values(id: string, as?: Kind): number[];
  num(id: string): number;
  int(id: string): number;
  bool(id: string): boolean;
  vec(id: string): [number, number, number];
  thing(id: string): Thing['v'];
  /** A text, or the name of what a menu of the node's own has chosen */
  text(id: string): string;
  /** A name for an attribute only this evaluation sees */
  anonymous(): string;
  /** What an instance shows, as geometry in the instance's space */
  shown(ref: InstanceRef): Geo;
}
