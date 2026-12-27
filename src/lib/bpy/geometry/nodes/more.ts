// The nodes beyond the first set: values and matrices, changes to a part's attributes, what a mesh says of itself,
// values read elsewhere, and what remakes a mesh
import type { NodeFn } from '../node';
import { BOOLEAN_NODES } from './boolean';
import { CHANGE_NODES } from './change';
import { ELEMENT_NODES } from './elements';
import { EXTRUDE_NODES } from './extrude';
import { HULL_NODES } from './hull';
import { MESH_FIELDS } from './mesh-fields';
import { MESH_OPS } from './mesh-ops';
import { SAMPLE_NODES } from './sample';
import { SCALE_NODES } from './scale-elements';
import { SUBDIVIDE_NODES } from './subdivide';
import { VALUE_NODES } from './values';

export const MORE_NODES: Record<string, NodeFn> = { ...VALUE_NODES, ...CHANGE_NODES, ...MESH_FIELDS, ...SAMPLE_NODES, ...MESH_OPS, ...ELEMENT_NODES, ...SUBDIVIDE_NODES, ...EXTRUDE_NODES, ...SCALE_NODES, ...HULL_NODES, ...BOOLEAN_NODES };
