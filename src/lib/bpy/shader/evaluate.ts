// Works out a material's nodes at the points of a surface
import { BpyError, unsupported, type Material, type NodeLink, type ShaderNode } from '../scene';
import { BSDFS, type Shading } from './bsdf';
import { COLOR_NODES } from './color';
import { CURVE_NODES } from './curves';
import { INPUT_NODES } from './input';
import { MATH_NODES } from './math';
import type { NodeCall, NodeFn, Outputs } from './node';
import { NOISE_NODES } from './noise';
import { PATTERN_NODES } from './pattern';
import { filled, type Column, type Columns, type Points } from './points';

const NODES: Record<string, NodeFn | undefined> = { ...INPUT_NODES, ...MATH_NODES, ...COLOR_NODES, ...CURVE_NODES, ...PATTERN_NODES, ...NOISE_NODES };
export const canBake = (n: ShaderNode): boolean => n.idname in NODES || n.idname in BSDFS;

const isColumns = (v: Column | Columns): v is Columns => Array.isArray(v);

/** A material's nodes at one batch of points: each is worked out once */
export class Evaluation {
  readonly material: Material;
  readonly points: Points;
  private readonly made = new Map<ShaderNode, Outputs>();
  private readonly busy = new Set<ShaderNode>();
  private readonly moves = new Map<string, Evaluation>();
  /** The link into each input, by node and identifier */
  private readonly into: Map<ShaderNode, Map<string, NodeLink>>;

  constructor(material: Material, points: Points, into = linksInto(material)) {
    this.material = material;
    this.points = points;
    this.into = into;
  }

  private moved(x: number, y: number): Evaluation {
    const key = `${x},${y}`;
    const have = this.moves.get(key) ?? new Evaluation(this.material, this.points.moved(x, y), this.into);
    this.moves.set(key, have);
    return have;
  }

  link(n: ShaderNode, id: string): NodeLink | undefined {
    return this.into.get(n)?.get(id);
  }

  /** What an input is given: as a number the light of a color or the mean of a vector, as a vector the number three times */
  number(node: ShaderNode, id: string): Column {
    const link = this.link(node, id);
    if (!link) {
      const v = node.inputs.get(id);
      return filled(this.points.n, typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : 0);
    }
    const v = this.output(link);
    if (!isColumns(v)) return v;
    const [x, y, z] = v;
    const [r, g, b] = socketKind(link) === 'RGBA' ? [0.2126391, 0.7151691, 0.0721927] : [1 / 3, 1 / 3, 1 / 3];
    return x.map((a, i) => a * r + (y[i] ?? 0) * g + (z[i] ?? 0) * b);
  }
  vector(node: ShaderNode, id: string): Columns {
    const link = this.link(node, id);
    if (!link) {
      const v = node.inputs.get(id);
      const { n } = this.points;
      return Array.isArray(v) ? [filled(n, v[0] ?? 0), filled(n, v[1] ?? 0), filled(n, v[2] ?? 0)] : [filled(n, 0), filled(n, 0), filled(n, 0)];
    }
    const v = this.output(link);
    return isColumns(v) ? v : [v, v, v];
  }

  private output({ from, fromSocket }: NodeLink): Column | Columns {
    const all = this.made.get(from) ?? this.run(from);
    const given = all[fromSocket];
    const v = typeof given === 'function' ? given() : given;
    if (v) all[fromSocket] = v;
    else throw unsupported(`Baking the output "${from.kind.outputs.find((o) => o.id === fromSocket)?.n ?? fromSocket}" of the node "${from.name}" (${from.idname})`, 'Use another node in its place.');
    return v;
  }

  private run(node: ShaderNode): Outputs {
    const fn = NODES[node.idname];
    if (!fn) throw cannot(node);
    if (this.busy.has(node)) throw new BpyError('RuntimeError', `Error: The nodes of the material "${this.material.name}" run in a circle through "${node.name}"`);
    this.busy.add(node);
    const out = fn(this.call(node));
    this.busy.delete(node);
    this.made.set(node, out);
    return out;
  }

  call(node: ShaderNode): NodeCall {
    return {
      n: this.points.n,
      node,
      points: this.points,
      number: (id) => this.number(node, id),
      vector: (id) => this.vector(node, id),
      linked: (id) => this.link(node, id) !== undefined,
      place: () => (this.link(node, 'Vector') ? this.vector(node, 'Vector') : this.points.generated()),
      moved: (x, y) => this.moved(x, y).call(node)
    };
  }

  /** What the material's surface does with light */
  surface(): Shading | undefined {
    const out = this.material.output;
    return out && this.shading(out, 'Surface');
  }
  /** What the shader linked to an input does with light; nothing linked: nothing */
  shading(node: ShaderNode, id: string): Shading | undefined {
    const link = this.link(node, id);
    if (!link) return undefined;
    const { from } = link;
    const fn = BSDFS[from.idname];
    if (fn) return fn(this.call(from), (input) => this.shading(from, input));
    if (socketKind(link) === 'SHADER') throw cannot(from);
    // A color in a shader's place shines as it is
    return { emission: () => this.vector(node, id) };
  }
}

export const cannot = (node: ShaderNode): BpyError => unsupported(`Baking the node "${node.name}" (${node.idname})`, 'Use other nodes in its place, or leave it out of what is baked.');
const socketKind = ({ from, fromSocket }: NodeLink): string | undefined => from.kind.outputs.find((o) => o.id === fromSocket)?.t;

function linksInto({ links }: Material): Map<ShaderNode, Map<string, NodeLink>> {
  const into = new Map<ShaderNode, Map<string, NodeLink>>();
  for (const l of links) {
    const of = into.get(l.to) ?? new Map<string, NodeLink>();
    of.set(l.toSocket, l);
    into.set(l.to, of);
  }
  return into;
}
