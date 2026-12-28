// Data paths: what of an ID one names, found as Python finds it by the types' tables, and where in an ID a reference leads
import { bonePath, constraintPath, shapePath } from '../held';
import type { Session } from '../api';
import { CONSTRAINT_RNA } from '../constraints';
import { MODIFIER_RNA } from '../modifiers';
import { LACKING, type Held } from '../reach';
import { blenderHas, isAnimatable, isFloat } from '../rna';
import { Armature, BpyError, Mesh, Movable, nodesOf, NodeGroup, OwnNodes, ShaderNode, type Animated, type Blend } from '../scene';
import { isRecord, plain, refOf, type Ref } from '../values';
import type { Place, Prop } from './struct';

/** What a path is made of: names, keys in quotes and places in a row */
type Step = { name: string } | { key: string } | { at: number };
function stepsOf(path: string): Step[] | undefined {
  const steps: Step[] = [];
  const next = /\.?([A-Za-z_]\w*)|\["((?:[^"\\]|\\.)*)"\]|\[(\d+)\]/y;
  while (next.lastIndex < path.length) {
    const m = next.exec(path);
    if (!m) return undefined;
    steps.push(m[1] !== undefined ? { name: m[1] } : m[2] !== undefined ? { key: m[2].replace(/\\(.)/g, '$1') } : { at: Number(m[3]) });
  }
  return steps;
}
const numbers = (v: unknown): number[] | undefined => {
  const row = isRecord(v) && '$m' in v && v.$m !== 'Matrix' ? v.v : v;
  const all = Array.isArray(row) ? row.flat() : [row];
  return all.every((x) => typeof x === 'number' || typeof x === 'boolean') ? all.map(Number) : undefined;
};

/** A modifier's settings are not in the lists of the types' numbers, and what its nodes are given marks its floats (`decimal`) */
const isWholeNumber = (type: string, name: string, of: object, place: Place, v: unknown): boolean => {
  if (place.ref.t === 'GeometryNodesInterfaceInput') return Number.isInteger(v);
  const rna = 'settings' in of && 'type' in of ? (MODIFIER_RNA[String(of.type)] ?? CONSTRAINT_RNA[String(of.type)])?.[name] : undefined;
  return rna ? rna.t === 'int' : type.startsWith('NodeSocket') ? type.startsWith('NodeSocketInt') : !isFloat(type, name);
};

/** What a session reads and sets by a path: a number, a row of them, a switch */
export function reachFrom(s: Session, from: Ref, path: string): Held | undefined {
  const steps = stepsOf(path);
  let at: Ref | undefined = from;
  for (let i = 0; steps && at && i < steps.length; i++) {
    const [step, next] = [steps[i], steps[i + 1]];
    const last: boolean = i === steps.length - 1;
    if (!step) return undefined;
    if ('at' in step) return undefined;
    const name = 'name' in step ? step.name : step.key;
    if ('name' in step && next && !('name' in next) && s.hasList(at, name)) {
      const list = s.list(at, name);
      const n: number = 'at' in next ? next.at : Array.from({ length: list.size }, (_, k) => list.key?.(k)).indexOf('key' in next ? next.key : '');
      if (n < 0 || n >= list.size) return undefined;
      at = refOf(list.item(n));
      i++;
      continue;
    }
    const found: { prop: Prop<unknown>; target: object; place: Place; type: string } | undefined = s.found(at, name);
    if (!found) return blenderHas(s.typeOf(at), name) ? LACKING : undefined;
    const { prop, target, place, type } = found;
    const read = () => plain(prop.get(target, place));
    if (!last) {
      at = refOf(read());
      continue;
    }
    const shown = prop.get(target, place);
    const now = plain(shown);
    const all = numbers(now);
    // A choice moves by the number each has in Blender
    if (!all) return LACKING;
    const row = Array.isArray(now) || isRecord(now);
    const isWhole = typeof now === 'boolean' ? 'STEP' : isWholeNumber(type, name, target, place, shown) ? 'INT' : undefined;
    const as = (v: number): unknown => (typeof now === 'boolean' ? v >= 1 : isWhole ? Math.trunc(v) : v);
    const get = (): number[] => numbers(read()) ?? [];
    const set = (k: number, v: number) => prop.set?.(target, row ? get().map((x, j) => (j === k ? v : x)) : as(v), place);
    return { get, set, ...(isWhole && { whole: isWhole }), ...((!prop.set || !isAnimatable(type, name)) && { still: true }) };
  }
  return undefined;
}

/** Where the paths of something that moves begin */
export const rootOf = (s: Session, o: Animated): Ref | undefined => refOf(o instanceof OwnNodes ? s.ref(o.owner, 'NodeTree') : o instanceof Mesh ? s.ref(o, 'Key') : s.id(o));

/** The ID a reference leads into and the path in it, for what actions and drivers may move */
export function whereIs(b: Blend, { t, i = 0, j = 0 }: Ref, target: unknown): { o: Animated; path: string } | undefined {
  if (target instanceof Mesh) {
    const key = target.data.shapes.find((k) => k.id === i);
    return t === 'Key' ? { o: target, path: '' } : t === 'ShapeKey' && key ? { o: target, path: shapePath(key.name) } : undefined;
  }
  if (target instanceof Movable) {
    if (t === 'NodeTree' && 'nodeAnimation' in target) return treeOf(b, target);
    if (t === 'PoseBone' || t === 'Bone') {
      const data = 'pose' in target && 'data' in target ? target.data : target;
      const name = data instanceof Armature ? data.bones.find((x) => x.id === i)?.name : undefined;
      return name === undefined ? undefined : { o: target, path: t === 'Bone' ? bonePath(name).replace('pose.', '') : bonePath(name) };
    }
    const points = { BezierSplinePoint: 'bezier_points', SplinePoint: 'points' }[t];
    return { o: target, path: points ? `splines[${i}].${points}[${j}]` : t === 'Spline' ? `splines[${i}]` : (PARTS[t] ?? '') };
  }
  if (target instanceof ShaderNode) {
    const tree = b.trees().find((x) => x.nodes.includes(target));
    const of = tree && treeOf(b, tree);
    const node = `nodes[${JSON.stringify(target.name)}]`;
    const more: Record<string, string | undefined> = { ShaderNode: '', NodeSocket: `.${j ? 'outputs' : 'inputs'}[${i}]`, ColorRamp: '.color_ramp', ColorRampElement: `.color_ramp.elements[${i}]` };
    const part = more[t] ?? (t.startsWith('ShaderNode') || t.startsWith('GeometryNode') || t.startsWith('FunctionNode') ? '' : undefined);
    return of && part !== undefined ? { o: of.o, path: node + part } : undefined;
  }
  for (const [name, all] of [['elements', b.metaballs.map((o) => ({ o, parts: o.elements }))], ['points', b.lattices.map((o) => ({ o, parts: o.points }))]] as const) for (const { o, parts } of all) {
    const n = parts.findIndex((x) => x === target);
    if (n >= 0) return { o, path: `${name}[${n}]` };
  }
  for (const o of b.objects) {
    const m = o.modifiers.find((x) => x === target);
    if (m) {
      // What a modifier gives its nodes is named by the socket of its group
      const group = m.settings.get('node_group');
      const input = t === 'GeometryNodesInterfaceInput' && group instanceof NodeGroup ? group.sockets[i]?.id : undefined;
      return { o, path: `modifiers[${JSON.stringify(m.name)}]${input === undefined ? '' : `.properties.inputs.${input}`}` };
    }
    const c = o.constraints.find((x) => x === target || x.targets?.some((t) => t === target));
    const bone = c?.bone !== undefined && o.data instanceof Armature ? o.data.bones.find((x) => x.id === c.bone)?.name : undefined;
    if (c) return { o, path: (bone === undefined ? '' : `${bonePath(bone)}.`) + constraintPath(c.name) + (c === target ? '' : `.targets[${c.targets?.findIndex((x) => x === target) ?? 0}]`) };
  }
  return undefined;
}
const PARTS: Record<string, string | undefined> = { RenderSettings: 'render', CyclesRenderSettings: 'cycles', UnitSettings: 'unit_settings' };
const treeOf = (b: Blend, tree: Movable): { o: Animated; path: string } | undefined => {
  const own = [...b.materials, ...b.worlds].find((x) => x === tree);
  return own ? { o: nodesOf(own), path: '' } : tree instanceof NodeGroup ? { o: tree, path: '' } : undefined;
};
/** The same, or the error for what nothing moves */
export function placeOf(b: Blend, ref: Ref, target: unknown, fn: string): { o: Animated; path: string } {
  const place = whereIs(b, ref, target);
  if (!place) throw new BpyError('TypeError', `${fn} struct "${ref.t}" is not animatable here`);
  return place;
}
