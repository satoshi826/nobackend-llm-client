// Small nodes that belong to no family of their own
import { unsupported } from '../../scene';
import type { NodeCall, NodeFn } from '../node';
import type { Geo } from '../set';
import { FORMAT_NODES } from './format-string';
import { HASH_NODES } from './hash-value';
import { RENAME_NODES } from './rename';
import { SORT_NODES } from './sort';
import { STRING_NODES } from './strings';
import { SVD_NODES } from './svd';
import { changed, everywhere, store } from './util';

/** Set Mesh Normal: which edges and faces are sharp, in place of those that were */
function sharpened(c: NodeCall): Geo {
  if (c.prop('mode') !== 'SHARPNESS') throw unsupported(`The geometry node "${c.node.name}" with mode = '${c.prop('mode')}'`, "Use 'SHARPNESS'.");
  return everywhere(c, c.geo('Mesh'), (g) =>
    changed(g, (comp) => {
      if (comp.k !== 'MESH') return;
      if (c.bool('Remove Custom')) comp.mesh.attrs.delete('custom_normal');
      store(comp, 'sharp_edge', 'BOOLEAN', 'EDGE', c.field('Edge Sharpness'));
      store(comp, 'sharp_face', 'BOOLEAN', 'FACE', c.field('Face Sharpness'));
    }, ['MESH'])
  );
}

export const SMALL_NODES: Record<string, NodeFn> = {
  ...HASH_NODES,
  ...SORT_NODES,
  ...RENAME_NODES,
  ...FORMAT_NODES,
  ...STRING_NODES,
  ...SVD_NODES,
  GeometryNodeSetMeshNormal: (c) => ({ Mesh: () => sharpened(c) }),
  // It says something to the user of Blender's interface; what it gives is only whether it does
  GeometryNodeWarning: (c) => ({ Show: c.field('Show') })
};
