// The nodes beyond the first set: values and matrices, changes to a part's attributes, what a mesh says of itself,
// values read elsewhere, and what remakes a mesh
import type { NodeFn } from '../node';
import { BLUR_NODES } from './blur';
import { BOOLEAN_NODES } from './boolean';
import { BUNDLE_NODES } from './bundles';
import { CHANGE_NODES } from './change';
import { CLUSTER_NODES } from './cluster';
import { CURVE_NODES } from './curve-mapping';
import { DUAL_NODES } from './dual-mesh';
import { PATH_CURVE_NODES } from './edge-paths-to-curves';
import { PATH_SELECTION_NODES } from './edge-paths-to-selection';
import { ELEMENT_NODES } from './elements';
import { EXTRUDE_NODES } from './extrude';
import { FIELD_STATS } from './field-stats';
import { HULL_NODES } from './hull';
import { IMAGE_NODES } from './image';
import { INDEX_OF_NEAREST } from './index-of-nearest';
import { INTERPOLATE_NODES } from './interpolate';
import { LIST_NODES } from './lists';
import { MESH_FIELDS } from './mesh-fields';
import { MESH_OPS } from './mesh-ops';
import { NEAR_NODES } from './near';
import { POINTS_TO_CURVES } from './points-to-curves';
import { SAMPLE_NODES } from './sample';
import { SCALE_NODES } from './scale-elements';
import { SHORTEST_PATH_NODES } from './shortest-edge-paths';
import { SMALL_NODES } from './small';
import { SPLIT_TO_INSTANCES } from './split-to-instances';
import { SUBDIVIDE_NODES } from './subdivide';
import { TEXT_NODES } from './text';
import { TOPOLOGY_NODES } from './topology';
import { TRANSFER_NODES } from './transfer';
import { VALUE_NODES } from './values';

export const MORE_NODES: Record<string, NodeFn> = { ...VALUE_NODES, ...CHANGE_NODES, ...MESH_FIELDS, ...SAMPLE_NODES, ...MESH_OPS, ...ELEMENT_NODES, ...SUBDIVIDE_NODES, ...EXTRUDE_NODES, ...SCALE_NODES, ...HULL_NODES, ...BOOLEAN_NODES, ...TOPOLOGY_NODES, ...SMALL_NODES, ...FIELD_STATS, ...BLUR_NODES, ...NEAR_NODES, ...CLUSTER_NODES, ...TRANSFER_NODES, ...INTERPOLATE_NODES, ...IMAGE_NODES, ...BUNDLE_NODES, ...LIST_NODES, ...CURVE_NODES, ...TEXT_NODES, ...DUAL_NODES, ...POINTS_TO_CURVES, ...SPLIT_TO_INSTANCES, ...INDEX_OF_NEAREST, ...SHORTEST_PATH_NODES, ...PATH_CURVE_NODES, ...PATH_SELECTION_NODES };
