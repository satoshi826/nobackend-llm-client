// A material's tree as renders see it: groups are in place of the nodes that show them, and reroutes, muted nodes and
// muted links are gone
import { NodeGroup, outputIn, type Material, type NodeLink, type ShaderNode, type SocketType, type SocketValue } from './scene';

/** What each type of output takes from a muted node's inputs, the best first; the others it does not take */
const TAKES: Record<string, string[] | undefined> = {
  VALUE: ['VALUE', 'INT', 'BOOLEAN', 'RGBA', 'VECTOR'],
  INT: ['INT', 'VALUE', 'BOOLEAN', 'RGBA', 'VECTOR'],
  BOOLEAN: ['BOOLEAN', 'INT', 'VALUE', 'RGBA', 'VECTOR'],
  RGBA: ['RGBA', 'VALUE', 'INT', 'BOOLEAN'],
  VECTOR: ['VECTOR', 'VALUE', 'INT', 'BOOLEAN'],
  SHADER: ['SHADER']
};
/** The nodes of which not every input goes through when they are muted, with those that do */
const THROUGH: Record<string, string[] | undefined> = {
  Bevel: ['Normal'], Bump: ['Normal'], Displacement: ['Normal'], FloatCurve: ['Value'], HueSaturation: ['Color'], Invert: ['Color'], RGBCurve: ['Color'],
  VectorCurve: ['Vector'], MixRGB: ['Color1', 'Color2'], Mix: ['A_Float', 'B_Float', 'A_Vector', 'B_Vector', 'A_Color', 'B_Color', 'A_Rotation', 'B_Rotation'],
  TexBrick: ['Color1', 'Color2'], TexChecker: ['Color1', 'Color2'], TexIES: ['Strength'], TexGabor: ['Scale', 'Frequency', 'Anisotropy', 'Orientation 2D', 'Orientation 3D'],
  RadialTiling: [], TexEnvironment: [], TexGradient: [], TexImage: [], TexMagic: [], TexNoise: [], TexVoronoi: [], TexWave: []
};
/** The input of a muted node that an output passes on: a linked one before others, then the one of the nearest type */
function passedOn(node: ShaderNode, output: string, linked: (id: string) => boolean): SocketType | undefined {
  const { inputs, outputs } = node.kind;
  const takes = TAKES[outputs.find((o) => o.id === output)?.t ?? ''] ?? [];
  const only = THROUGH[node.idname.replace('ShaderNode', '')];
  const rank = (s: SocketType): number => (linked(s.id) ? 0 : takes.length) + takes.indexOf(s.t);
  return inputs.filter((s) => takes.includes(s.t) && (!only || only.includes(s.id)) && node.isOn(s)).reduce<SocketType | undefined>((best, s) => (best && rank(best) <= rank(s) ? best : s), undefined);
}

const isNumber = (t: string): boolean => t === 'VALUE' || t === 'INT' || t === 'BOOLEAN';
/** A socket's value as one of another type takes it: of a color its light, of a vector its mean */
export function asType(v: SocketValue | undefined, from: string, to: string): SocketValue | undefined {
  if (from === to || v === undefined) return v;
  if (to === 'INT') return Math.trunc(Number(asType(v, from, 'VALUE')));
  if (to === 'BOOLEAN') return Number(asType(v, from, 'VALUE')) > 0;
  if (Array.isArray(v) && to === 'VALUE') return from === 'RGBA' ? (v[0] ?? 0) * 0.2126 + (v[1] ?? 0) * 0.7152 + (v[2] ?? 0) * 0.0722 : ((v[0] ?? 0) + (v[1] ?? 0) + (v[2] ?? 0)) / 3;
  if (!Array.isArray(v) && isNumber(from) && (to === 'RGBA' || to === 'VECTOR')) return [Number(v), Number(v), Number(v), ...(to === 'RGBA' ? [1] : [])];
  if (Array.isArray(v) && from === 'VECTOR' && to === 'RGBA') return [...v.slice(0, 3), 1];
  return v;
}

/** One tree among those a material shows, and the node that shows it */
class Shown {
  readonly nodes: ShaderNode[];
  readonly by?: { node: ShaderNode; tree: Shown };
  private readonly into = new Map<ShaderNode, Map<string, NodeLink>>();
  private readonly inner = new Map<ShaderNode, Shown>();
  constructor({ nodes, links }: Material | NodeGroup, by?: Shown['by']) {
    this.nodes = nodes;
    this.by = by;
    for (const l of links) if (!l.mute) this.into.set(l.to, (this.into.get(l.to) ?? new Map<string, NodeLink>()).set(l.toSocket, l));
  }
  link(node: ShaderNode, id: string): NodeLink | undefined {
    return this.into.get(node)?.get(id);
  }
  /** The tree a node shows, with what this node gives it */
  within(node: ShaderNode, group: NodeGroup): Shown {
    const have = this.inner.get(node) ?? new Shown(group, { node, tree: this });
    this.inner.set(node, have);
    return have;
  }
}

/** Where an input gets what it has: from a node, or a value in a group */
type Source = { node: ShaderNode; tree: Shown; socket: string } | { v: SocketValue; t: string };
/** What a group's socket of a type makes of what goes through it: what a node gives goes on as it is, and a value becomes one of that type */
function through(from: Source | undefined, t: string): Source | undefined {
  if (!from || 'node' in from) return from;
  const v = asType(from.v, from.t, t);
  return v === undefined ? undefined : { v, t };
}
const typeOf = (sockets: SocketType[], id: string): string => sockets.find((s) => s.id === id)?.t ?? '';
/** What reaches an input; nothing when it has its own value */
function sourceOf(tree: Shown, node: ShaderNode, id: string): Source | undefined {
  // Reroutes may run in a circle
  const seen = new Set<NodeLink>();
  const input = (at: Shown, to: ShaderNode, socket: string): Source | undefined => {
    const link = at.link(to, socket);
    if (!link || seen.has(link)) return undefined;
    seen.add(link);
    const { from, fromSocket } = link;
    const group = from.props.get('node_tree');
    if (from.mute) {
      const way = passedOn(from, fromSocket, (i) => at.link(from, i) !== undefined);
      return way && input(at, from, way.id);
    }
    if (from.idname === 'NodeReroute') return input(at, from, from.kind.inputs[0]?.id ?? '');
    if (from.idname === 'NodeGroupInput') return at.by && inputOr(at.by.tree, at.by.node, fromSocket);
    if (!(group instanceof NodeGroup)) return { node: from, tree: at, socket: fromSocket };
    const inside = at.within(from, group);
    const out = outputIn(inside.nodes, 'NodeGroupOutput');
    return out && inputOr(inside, out, fromSocket);
  };
  /** What reaches an input, or its own value */
  const inputOr = (at: Shown, to: ShaderNode, socket: string): Source | undefined => {
    const [v, t] = [to.inputs.get(socket), typeOf(to.kind.inputs, socket)];
    return through(input(at, to, socket), t) ?? (v === undefined ? undefined : { v, t });
  };
  return input(tree, node, id);
}

/** A copy that shares all but what is given */
function like<T extends object>(x: T, given: Partial<T>): T {
  const copy = { ...x, ...given };
  Reflect.setPrototypeOf(copy, Reflect.getPrototypeOf(x));
  return copy;
}

/** A material with every node it shows in one tree, linked straight to each other; its own nodes stay as they are */
export function flat(m: Material): Material {
  if (!m.nodes.some((n) => n.mute || n.idname === 'NodeReroute' || n.props.get('node_tree') instanceof NodeGroup) && !m.links.some((l) => l.mute)) return m;
  const nodes: ShaderNode[] = [];
  const links: NodeLink[] = [];
  const copies = new Map<Shown, Map<ShaderNode, ShaderNode>>();
  const copyOf = (tree: Shown, node: ShaderNode): ShaderNode => {
    const of = copies.get(tree) ?? new Map<ShaderNode, ShaderNode>();
    copies.set(tree, of);
    const have = of.get(node);
    if (have) return have;
    const copy = like(node, { inputs: new Map(node.inputs) });
    of.set(node, copy);
    nodes.push(copy);
    for (const { id, t } of node.kind.inputs) {
      const from = sourceOf(tree, node, id);
      if (!from) continue;
      if ('node' in from) links.push({ from: copyOf(from.tree, from.node), fromSocket: from.socket, to: copy, toSocket: id });
      else {
        const v = asType(from.v, from.t, t);
        if (v !== undefined) copy.inputs.set(id, v);
      }
    }
    return copy;
  };
  const top = new Shown(m);
  for (const n of m.nodes) if (!n.mute && n.idname !== 'NodeReroute') copyOf(top, n);
  return like(m, { nodes, links });
}
