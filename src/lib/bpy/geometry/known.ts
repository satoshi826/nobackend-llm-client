// The names that mean something to Blender
import type { Attr, Comp, Domain, Kind } from './set';

/** The attributes Blender knows by name, which are of one type on one domain of a part only */
export const KNOWN: Record<Comp['k'], Record<string, readonly [Kind, Domain, Attr['as']?] | undefined>> = {
  MESH: { position: ['VECTOR', 'POINT'], material_index: ['INT', 'FACE'], sharp_face: ['BOOLEAN', 'FACE'], sharp_edge: ['BOOLEAN', 'EDGE'] },
  POINTCLOUD: { position: ['VECTOR', 'POINT'], radius: ['VALUE', 'POINT'] },
  CURVE: {
    position: ['VECTOR', 'POINT'],
    radius: ['VALUE', 'POINT'],
    tilt: ['VALUE', 'POINT'],
    handle_left: ['VECTOR', 'POINT'],
    handle_right: ['VECTOR', 'POINT'],
    nurbs_weight: ['VALUE', 'POINT'],
    custom_normal: ['VECTOR', 'POINT'],
    handle_type_left: ['INT', 'POINT', 'INT8'],
    handle_type_right: ['INT', 'POINT', 'INT8'],
    material_index: ['INT', 'CURVE'],
    cyclic: ['BOOLEAN', 'CURVE'],
    resolution: ['INT', 'CURVE'],
    curve_type: ['INT', 'CURVE', 'INT8'],
    nurbs_order: ['INT', 'CURVE', 'INT8'],
    knots_mode: ['INT', 'CURVE', 'INT8'],
    normal_mode: ['INT', 'CURVE', 'INT8']
  },
  INSTANCES: {}
};
/** Whether a part can have an attribute of a type on a domain under a name: one that Blender knows only as it knows it */
export function fits(part: Comp['k'], name: string, { t, as }: Pick<Attr, 't' | 'as'>, domain: Domain): boolean {
  const known = KNOWN[part][name];
  // Vertex groups are plain values
  return !known || (known[0] === t && known[1] === domain && known[2] === (as === 'GROUP' ? undefined : as));
}
