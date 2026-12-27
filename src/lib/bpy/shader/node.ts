// What a shader node is given and what it gives, a batch of points at a time
import type { ShaderNode } from '../scene';
import type { Column, Columns, Points } from './points';

export type { Column, Columns } from './points';

/** One node being worked out: its inputs at every point, turned to the kind asked for. The columns are shared: none is written to */
export interface NodeCall {
  readonly n: number;
  readonly node: ShaderNode;
  readonly points: Points;
  /** An input by its identifier: as a number, or as a vector or color */
  number(id: string): Column;
  vector(id: string): Columns;
  linked(id: string): boolean;
  /** Where a texture is read: its Vector, or the generated coordinates when nothing is linked to it */
  place(): Columns;
  /** The same node at the points moved by so much of a pixel */
  moved(x: number, y: number): NodeCall;
}

/** The node's outputs by their identifiers, a column for a number and three for a vector or color; a function gives one that is worked out only when a link asks for it */
export type Outputs = Record<string, Column | Columns | (() => Column | Columns)>;
export type NodeFn = (c: NodeCall) => Outputs;
