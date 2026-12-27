// The Geometry Nodes modifier: its group worked out on the object's mesh. The mesh it leaves goes on down the stack;
// the instances, points and curves it leaves stay beside the mesh, as in Blender, and the glTF file shows the instances
import { evaluateTree, kindOf, realizedIn, socketValue } from './geometry/evaluate';
import { attributeField } from './geometry/field';
import type { Value } from './geometry/node';
import { Geo, meshIn, meshOut } from './geometry/set';
import { instancesOf } from './geometry/shown';
import type { Env } from './geometry/tree';
import { identity } from './math';
import { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { ID, NodeGroup, type SocketValue } from './scene';

const isSocketValue = (v: unknown): v is SocketValue => v === null || v instanceof ID || ['number', 'boolean', 'string'].includes(typeof v) || (Array.isArray(v) && v.every((x) => typeof x === 'number'));
/** What a modifier gives its group's inputs, by their identifiers */
export const inputsOf = (settings: Map<string, unknown>): Map<string, SocketValue> => {
  const made = new Map<string, SocketValue>();
  const have: unknown = settings.get('inputs');
  if (have instanceof Map) for (const [k, v] of have) if (typeof k === 'string' && isSocketValue(v)) made.set(k, v);
  return made;
};

/** The attribute a socket of a modifier's group goes by: an input reads it when it is on, an output is kept as it */
export interface ByAttribute {
  name: string;
  on: boolean;
}
export const attributesOf = (settings: Map<string, unknown>): Map<string, ByAttribute> => {
  const made = new Map<string, ByAttribute>();
  const have: unknown = settings.get('attributes');
  if (have instanceof Map) for (const [k, v] of have) if (typeof k === 'string' && isByAttribute(v)) made.set(k, v);
  return made;
};
const isByAttribute = (v: unknown): v is ByAttribute => typeof v === 'object' && v !== null && 'name' in v && typeof v.name === 'string' && 'on' in v && typeof v.on === 'boolean';

export function nodesModifier(me: MeshData, s: Settings, ctx: EvalContext): MeshData {
  const group = s.get('node_group');
  if (!(group instanceof NodeGroup)) {
    // Smooth by Angle, the one bpy.ops.object.shade_auto_smooth adds
    if (typeof s.get('angle') === 'number') me.smoothByAngle(s.num('angle'));
    return me;
  }
  const given = s.get('inputs');
  const named = attributesOf(new Map([['attributes', s.get('attributes')]]));
  const values = new Map<string, Value>();
  for (const socket of group.inputs) {
    const v: unknown = given instanceof Map ? given.get(socket.id) : undefined;
    const [by, kind] = [named.get(socket.id), kindOf(socket.t)];
    if (by?.on && by.name && kind) values.set(socket.id, attributeField(by.name, kind));
    else if (v !== undefined) values.set(socket.id, socketValue(socket.t, v));
  }
  const kept = new Map(group.outputs.flatMap((o): [string, string][] => (named.get(o.id)?.name ? [[o.id, named.get(o.id)?.name ?? '']] : [])));
  const out = evaluateTree(group, (ctx.beside ?? new Geo()).with(me.vertCount || !ctx.beside ? { mesh: meshIn(me, ctx.slotsOf(me)) } : {}), values, ctx.env, kept);
  ctx.beside = out.points || out.curves || out.instances ? out.with({ mesh: undefined }) : undefined;
  return out.mesh ? meshOut(out.mesh) : new MeshData();
}

/** The instances an evaluated mesh has beside it: a mesh for each thing shown, and which one each instance shows where */
export interface Instanced {
  /** Each with its own material slots */
  meshes: MeshData[];
  index: ArrayLike<number>;
  /** 16 numbers for each, row by row */
  transforms: ArrayLike<number>;
}
const BESIDE = new WeakMap<MeshData, { geo: Geo; env: Env }>();
export const keepBeside = (me: MeshData, geo: Geo, env: Env): void => void BESIDE.set(me, { geo, env });
export const besideOf = (me: MeshData): Geo | undefined => BESIDE.get(me)?.geo;
export function instancedBeside(me: MeshData): Instanced | undefined {
  const kept = BESIDE.get(me);
  const instances = kept?.geo.instances;
  if (!kept || !instances?.n) return undefined;
  // What a reference shows is made real: instances inside it become its mesh, and its points and curves are not drawn
  const meshes = instances.refs.map((ref) => {
    const { mesh } = realizedIn(new Geo({ instances: instancesOf([ref], Int32Array.of(0), Float32Array.from(identity())) }), kept.env);
    return mesh ? meshOut(mesh) : new MeshData();
  });
  return { meshes, index: instances.index, transforms: instances.transforms };
}
