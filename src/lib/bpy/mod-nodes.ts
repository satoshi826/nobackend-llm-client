// The Geometry Nodes modifier: its group worked out on the object's mesh. The mesh it leaves goes on down the stack;
// the instances, points and curves it leaves stay beside the mesh, as in Blender, and the glTF file shows the instances
import { evaluateTree, fieldDefault, kindOf, socketValue } from './geometry/evaluate';
import { attributeField } from './geometry/field';
import type { Value } from './geometry/node';
import { Geo, meshIn, meshOut, type InstanceRef, type Instances } from './geometry/set';
import { shownBy } from './geometry/shown';
import type { Env } from './geometry/tree';
import { identity, mul, type Mat4 } from './math';
import { menuOf, startIn } from './menus';
import { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { ID, NodeGroup, type GroupSocket, type Obj, type SocketValue } from './scene';
import { isRecord } from './values';

export const isSocketValue = (v: unknown): v is SocketValue => v === null || v instanceof ID || ['number', 'boolean', 'string'].includes(typeof v) || (Array.isArray(v) && v.every((x) => typeof x === 'number'));
/** What a modifier gives its group's inputs, by their identifiers */
export const inputsOf = (settings: { get: (k: string) => unknown }): Map<string, SocketValue> => {
  const made = new Map<string, SocketValue>();
  const have = settings.get('inputs');
  if (have instanceof Map) for (const [k, v] of have) if (typeof k === 'string' && isSocketValue(v)) made.set(k, v);
  return made;
};
/** Gives a modifier a value of its own for each input its group has: what the group says of one later changes nothing in it */
export function fillInputs(settings: Map<string, unknown>): void {
  const group = settings.get('node_group');
  if (!(group instanceof NodeGroup)) return;
  const have = inputsOf(settings);
  const start = ({ id, t, d }: GroupSocket): SocketValue | undefined => (t === 'MENU' ? startIn(menuOf(group, id), d) : Array.isArray(d) ? [...d] : d);
  settings.set('inputs', new Map(group.inputs.flatMap((s): [string, SocketValue][] => {
    const v = have.get(s.id) ?? start(s);
    return v === undefined ? [] : [[s.id, v]];
  })));
}

/** The attribute a socket of a modifier's group is told: on for an input that takes its value from it */
export interface SocketAttribute {
  name: string;
  on: boolean;
}
/** Those of a modifier, by the identifiers of its group's sockets: where inputs read, and outputs are stored */
export const attributesOf = (settings: { get: (k: string) => unknown }): Map<string, SocketAttribute> => {
  const made = new Map<string, SocketAttribute>();
  const have = settings.get('attributes');
  if (have instanceof Map) for (const [k, v] of have) if (typeof k === 'string' && isRecord(v) && typeof v.name === 'string') made.set(k, { name: v.name, on: v.on === true });
  return made;
};

/** The geometry a modifier's group makes of what it is given: with the values of its inputs, and the attributes they and the outputs name */
export function groupOn(geometry: Geo, group: NodeGroup, settings: { get: (k: string) => unknown }, env: Env): Geo {
  const [given, attributes] = [inputsOf(settings), attributesOf(settings)];
  const values = new Map<string, Value>();
  for (const socket of group.inputs) {
    const [v, from, kind] = [given.get(socket.id), attributes.get(socket.id), kindOf(socket.t)];
    if (from?.on && kind) values.set(socket.id, attributeField(from.name, kind));
    else if (v !== undefined && !fieldDefault(socket)) values.set(socket.id, socketValue(socket.t, v));
  }
  return evaluateTree(group, geometry, values, env, attributes);
}

export function nodesModifier(me: MeshData, s: Settings, ctx: EvalContext): MeshData {
  const group = s.get('node_group');
  if (!(group instanceof NodeGroup)) {
    // Smooth by Angle, the one bpy.ops.object.shade_auto_smooth adds
    if (typeof s.get('angle') === 'number') me.smoothByAngle(s.num('angle'));
    return me;
  }
  // What a curve or text object gives is beside, with no mesh
  const out = groupOn((ctx.beside ?? new Geo()).with(me.vertCount || !ctx.beside ? { mesh: meshIn(me, ctx.slotsOf(me)) } : {}), group, s, ctx.env);
  ctx.beside = out.points || out.curves || out.instances ? out.with({ mesh: undefined }) : undefined;
  return out.mesh ? meshOut(out.mesh) : new MeshData();
}

/** The instances an evaluated mesh has beside it, with those inside what they show: each shows one of the meshes */
export interface Instanced {
  /** Each with its own material slots. object: the one whose mesh it is, as its modifiers leave it */
  meshes: { mesh: MeshData; object?: Obj }[];
  all: { mesh: number; matrix: Mat4 }[];
}
const BESIDE = new WeakMap<MeshData, { geo: Geo; env: Env }>();
export const keepBeside = (me: MeshData, geo: Geo, env: Env): void => void BESIDE.set(me, { geo, env });
export const besideOf = (me: MeshData): Geo | undefined => BESIDE.get(me)?.geo;
export function instancedBeside(me: MeshData): Instanced | undefined {
  const kept = BESIDE.get(me);
  if (!kept?.geo.instances?.n) return undefined;
  const out: Instanced = { meshes: [], all: [] };
  const seen = new Map<InstanceRef, { geo: Geo; mesh?: number }>();
  const shownOf = (ref: InstanceRef): { geo: Geo; mesh?: number } => {
    const have = seen.get(ref);
    if (have) return have;
    const geo = shownBy(kept.env, ref);
    const made = { geo, ...(geo.mesh && { mesh: out.meshes.push({ mesh: meshOut(geo.mesh), ...(geo.mesh.of && { object: geo.mesh.of }) }) - 1 }) };
    seen.set(ref, made);
    return made;
  };
  // Points and curves among them are not drawn
  const walk = ({ refs, index, transforms, n }: Instances, from: Mat4): void => {
    for (let i = 0; i < n; i++) {
      const ref = refs[index[i] ?? -1];
      if (!ref) continue;
      const matrix = mul(from, Array.from({ length: 16 }, (_, k) => transforms[i * 16 + k] ?? 0));
      const { geo, mesh } = shownOf(ref);
      if (mesh !== undefined) out.all.push({ mesh, matrix });
      if (geo.instances) walk(geo.instances, matrix);
    }
  };
  walk(kept.geo.instances, identity());
  return out;
}
