// What geometry nodes that take no lists make of one
import { Field, type Vals } from './field';
import type { Kind } from './set';

const ZERO: Vals = { t: 'VALUE', n: 1, a: new Float32Array(1) };
/** What Blender makes of a list where it wants a field: one float of zeros, though the socket it came by is of another kind */
export class Zeros extends Field {
  readonly of: Kind;
  constructor(of: Kind) {
    super('VALUE', () => ZERO, ZERO);
    this.of = of;
  }
}
/** The nodes that work out a field elsewhere or together with its neighbours, by the input it comes in at and the outputs
 * it leaves by: a list leaves as the zeros it is read as */
export const GIVES_ON: Record<string, { from: string; to: string[] } | undefined> = {
  GeometryNodeFieldAtIndex: { from: 'Value', to: ['Value'] },
  GeometryNodeFieldOnDomain: { from: 'Value', to: ['Value'] },
  GeometryNodeSampleNearestSurface: { from: 'Value', to: ['Value'] },
  GeometryNodeSampleUVSurface: { from: 'Value', to: ['Value'] },
  GeometryNodeSampleCurve: { from: 'Value', to: ['Value'] },
  GeometryNodeRaycast: { from: 'Attribute', to: ['Attribute'] },
  GeometryNodeBlurAttribute: { from: 'Value', to: ['Value'] },
  GeometryNodeAccumulateField: { from: 'Value', to: ['Leading', 'Trailing', 'Total'] },
  GeometryNodeFieldAverage: { from: 'Value', to: ['Mean', 'Median'] },
  GeometryNodeFieldMinAndMax: { from: 'Value', to: ['Min', 'Max'] },
  GeometryNodeFieldVariance: { from: 'Value', to: ['Standard Deviation', 'Variance'] }
};
/** The inputs that say where a geometry is looked at, which Blender reads as it does those of a node that works out numbers */
export const LOOKS_AT: Record<string, string[] | undefined> = {
  GeometryNodeProximity: ['Source Position', 'Sample Group ID'],
  GeometryNodeRaycast: ['Source Position', 'Ray Direction', 'Ray Length'],
  GeometryNodeSampleNearest: ['Sample Position'],
  GeometryNodeSampleNearestSurface: ['Sample Position', 'Sample Group ID'],
  GeometryNodeSampleUVSurface: ['Sample UV'],
  GeometryNodeSampleIndex: ['Index'],
  GeometryNodeSampleCurve: ['Factor', 'Length', 'Curve Index']
};
