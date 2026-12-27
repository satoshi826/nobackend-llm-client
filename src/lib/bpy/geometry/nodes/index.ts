// Every geometry node there is a function for, by Blender's name of its type
import type { NodeFn } from '../node';
import { CURVE_NODES } from './curves';
import { FUNCTION_NODES } from './fn';
import { GEOMETRY_NODES } from './geometry';
import { INPUT_NODES } from './input';
import { MESH_NODES } from './mesh';
import { MORE_NODES } from './more';
import { POINT_NODES } from './points';
import { SHARED_NODES } from './shared';

export const NODES: Record<string, NodeFn | undefined> = { ...SHARED_NODES, ...INPUT_NODES, ...FUNCTION_NODES, ...GEOMETRY_NODES, ...POINT_NODES, ...MESH_NODES, ...CURVE_NODES, ...MORE_NODES };
