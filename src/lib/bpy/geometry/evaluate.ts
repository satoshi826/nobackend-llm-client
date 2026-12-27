// Works out a geometry node tree: each node once, and only those the output needs. A node's inputs are asked for when
// it reads them, so a Switch works out one side only
import { doing } from '../doing';
import { at } from '../math';
import { BpyError, NodeGroup, unsupported, type GroupSocket, type NodeLink, type ShaderNode, type SocketType } from '../scene';
import { Closure, Thing, type NodeCall, type Out, type Value } from './node';
import { attributeField, constant, convert, Field, ID as OWN_ID, INDEX, POSITION } from './field';
import { OWN_TRANSFORM } from './nodes/change';
import { NODES } from './nodes/index';
import { normals } from './nodes/input';
import { changed, store } from './nodes/util';
import { domainsOf, Geo, type Bundle, type InstanceRef, type Kind } from './set';
import { shownBy } from './shown';
import { kindOf, socketValue } from './socket';
import type { Env } from './tree';

/** Whether nodes of a type can be worked out in a geometry node tree */
export const isWorkedOut = (idname: string): boolean => NODES[idname] !== undefined || ['GeometryNodeGroup', 'NodeReroute', 'NodeGroupInput', 'NodeGroupOutput', 'NodeFrame', 'GeometryNodeRepeatInput', 'GeometryNodeRepeatOutput', 'NodeClosureInput', 'NodeClosureOutput'].includes(idname);

export { kindOf, socketValue } from './socket';

/** The nodes whose geometry does not take the bundle of the one they were given */
const UNLADEN = new Set(['GeometryNodeGetGeometryBundle', 'GeometryNodeSetGeometryBundle', 'GeometryNodeGeometryToInstance']);
const asField = (v: Value): Field => (v instanceof Field ? v : constant('INT', [0]));

/** What all the trees of one evaluation share */
export interface Root {
  env: Env;
  /** The number of the next attribute a node keeps for its own outputs */
  anonymous: number;
}

/** The field an input of a group reads where nothing is linked or given to it, when it is not its value */
export function fieldDefault(s: GroupSocket): Field | undefined {
  const from = s.props.get('default_input');
  return from === 'INDEX' ? INDEX : from === 'ID_OR_INDEX' ? OWN_ID : from === 'POSITION' ? POSITION : from === 'NORMAL' ? normals(false) : from === 'INSTANCE_TRANSFORM' ? OWN_TRANSFORM : from === 'HANDLE_LEFT' ? attributeField('handle_left', 'VECTOR') : from === 'HANDLE_RIGHT' ? attributeField('handle_right', 'VECTOR') : undefined;
}

/** One tree being worked out, with the values its inputs are given */
export class Run {
  readonly tree: NodeGroup;
  readonly root: Root;
  private readonly given: (id: string) => Value | undefined;
  private readonly depth: number;
  private readonly made = new Map<ShaderNode, Record<string, Out>>();
  private readonly busy = new Set<ShaderNode>();
  /** The bundle each node met first on its first geometry input, or on what an instance shows */
  readonly carried = new Map<ShaderNode, Bundle>();
  private readonly into: Map<ShaderNode, Map<string, NodeLink[]>>;
  /** One round of a zone: the nodes after its input are worked out anew, the others once, by the run around */
  private readonly round?: { around: Run; within: ReadonlySet<ShaderNode> };

  constructor(tree: NodeGroup, given: (id: string) => Value | undefined, root: Root, depth = 0, round?: Run['round']) {
    this.tree = tree;
    this.given = given;
    this.root = root;
    this.depth = depth;
    this.round = round;
    this.into = round?.around.into ?? new Map<ShaderNode, Map<string, NodeLink[]>>();
    if (depth > 64) throw new BpyError('RuntimeError', `Error: The node group "${tree.name}" contains itself`);
    if (round) return;
    for (const l of tree.links) {
      const of = this.into.get(l.to) ?? new Map<string, NodeLink[]>();
      // Blender reads the links into one input from the last made to the first
      if (!l.mute) of.set(l.toSocket, [l, ...(of.get(l.toSocket) ?? [])]);
      this.into.set(l.to, of);
    }
  }

  /** What the group gives at one of its outputs */
  result(id: string): Value {
    const out = this.tree.nodes.find((n) => n.idname === 'NodeGroupOutput' && n.props.get('is_active_output') !== false) ?? this.tree.nodes.find((n) => n.idname === 'NodeGroupOutput');
    const s = this.tree.outputs.find((x) => x.id === id);
    const socket = out?.kind.inputs.find((x) => x.id === id);
    if (!out || !socket) return socketValue(s?.t ?? 'GEOMETRY', s?.d);
    return this.input(out, socket);
  }

  links(node: ShaderNode, id: string): NodeLink[] {
    return this.into.get(node)?.get(id) ?? [];
  }

  /** What an input reads: the output linked to it, or its own value */
  input(node: ShaderNode, socket: SocketType): Value {
    const [link] = this.links(node, socket.id);
    return link ? this.output(link) : socketValue(socket.t, node.inputs.get(socket.id) ?? socket.d);
  }

  output(link: NodeLink): Value {
    const { from, fromSocket } = link;
    if (this.round && !this.round.within.has(from)) return this.round.around.output(link);
    if (from.idname === 'NodeReroute') {
      const [socket] = from.kind.inputs;
      return socket ? this.input(from, socket) : new Geo();
    }
    if (from.idname === 'NodeGroupInput') {
      const s = this.tree.inputs.find((x) => x.id === fromSocket);
      return this.given(fromSocket) ?? (s && fieldDefault(s)) ?? socketValue(s?.t ?? 'GEOMETRY', s?.d);
    }
    if (from.mute) {
      // A muted node passes on its first input of the output's type
      const t = from.kind.outputs.find((o) => o.id === fromSocket)?.t;
      const through = from.kind.inputs.find((i) => i.t === t && from.isOn(i));
      return through ? this.input(from, through) : socketValue(t ?? 'GEOMETRY', undefined);
    }
    const all = this.made.get(from) ?? this.run(from);
    const given = all[fromSocket];
    if (given === undefined) throw unsupported(`The output "${from.kind.outputs.find((o) => o.id === fromSocket)?.n ?? fromSocket}" of the geometry node "${from.name}" (${from.idname})`, 'Use another node in its place.');
    const made = typeof given === 'function' ? given() : given;
    // The bundle of the geometry a node was given goes on with what it makes of it
    const bundle = made instanceof Geo && !made.bundle && !UNLADEN.has(from.idname) ? this.carried.get(from) : undefined;
    const v = bundle && made instanceof Geo ? made.with({ bundle }) : made;
    all[fromSocket] = v;
    return v;
  }

  private run(node: ShaderNode): Record<string, Out> {
    const fn = NODES[node.idname];
    if (node.idname === 'GeometryNodeGroup') return this.keep(node, groupNode(new Call(this, node)));
    if (node.idname === 'GeometryNodeRepeatOutput') return this.keep(node, this.repeated(node));
    if (node.idname === 'NodeClosureOutput') return this.keep(node, { Closure: this.closure(node) });
    if (!fn) throw unsupported(`The geometry node "${node.name}" (${node.idname})`, `Use other nodes in its place, or build the shape with bmesh. Supported: ${Object.keys(NODES).sort().join(', ')}.`);
    if (this.busy.has(node)) throw new BpyError('RuntimeError', `Error: The nodes of the group "${this.tree.name}" run in a circle through "${node.name}"`);
    this.busy.add(node);
    const out = doing(`the geometry node "${node.name}" of "${this.tree.name}"`, () => fn(new Call(this, node)));
    this.busy.delete(node);
    return this.keep(node, out);
  }
  private keep(node: ShaderNode, out: Record<string, Out>): Record<string, Out> {
    this.made.set(node, out);
    return out;
  }

  /** The nodes a zone's input reaches: those worked out anew each round */
  private after(start: ShaderNode): Set<ShaderNode> {
    const within = new Set<ShaderNode>([start]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const l of this.tree.links) if (within.has(l.from) && !within.has(l.to)) grew = !!within.add(l.to);
    }
    return within;
  }

  /** A Closure zone as a value: each call works out the nodes after its input with the values given by name */
  private closure(end: ShaderNode): Closure {
    const start = this.tree.nodes.find((n) => n.idname === 'NodeClosureInput' && n.props.get('paired_output') === end.name);
    if (!start) throw unsupported(`The geometry node "${end.name}" (Closure Output) without its Closure Input`, 'Pair them with pair_with_output().');
    const within = this.after(start);
    return new Closure((given) => {
      const round = new Run(this.tree, this.given, this.root, this.depth + 1, { around: this, within });
      round.made.set(start, Object.fromEntries(start.kind.outputs.filter((s) => s.id !== '__extend__').map((s): [string, Out] => [s.id, () => given(s.n) ?? socketValue(s.t, s.d)])));
      return (name) => {
        const s = end.kind.inputs.find((x) => x.n === name && x.id !== '__extend__');
        return s && round.input(end, s);
      };
    });
  }

  /** A Repeat zone: what its output node gives after the rounds, each starting from what the one before left */
  private repeated(end: ShaderNode): Record<string, Out> {
    const start = this.tree.nodes.find((n) => n.idname === 'GeometryNodeRepeatInput' && n.props.get('paired_output') === end.name);
    if (!start) throw unsupported(`The geometry node "${end.name}" (Repeat Output) without its Repeat Input`, 'Pair them with pair_with_output().');
    const items = end.kind.inputs.filter((s) => s.id !== '__extend__');
    const within = this.after(start);
    let all: Map<string, Value> | undefined;
    const rounds = (): Map<string, Value> => {
      if (all) return all;
      const count = start.kind.inputs.find((s) => s.id === 'Iterations');
      const times = count ? at(convert(asField(this.input(start, count)), 'INT').value, 0) : 0;
      let state = new Map(items.map((s): [string, Value] => [s.id, this.input(start, start.kind.inputs.find((x) => x.id === s.id) ?? s)]));
      for (let i = 0; i < times; i++) {
        const round = new Run(this.tree, this.given, this.root, this.depth, { around: this, within });
        round.made.set(start, { Iteration: constant('INT', [i]), ...Object.fromEntries(state) });
        state = new Map(items.map((s): [string, Value] => [s.id, round.input(end, s)]));
      }
      return (all = state);
    };
    return Object.fromEntries(items.map((s) => [s.id, () => rounds().get(s.id) ?? socketValue(s.t, s.d)]));
  }

  /** A Group node's tree, worked out with the node's inputs */
  inner(tree: NodeGroup, given: (id: string) => Value | undefined): Run {
    return new Run(tree, given, this.root, this.depth + 1);
  }
}

const groupNode = (c: Call): Record<string, Out> => {
  const tree = c.node.props.get('node_tree');
  const { inputs, outputs } = c.node.kind;
  if (!(tree instanceof NodeGroup)) return Object.fromEntries(outputs.map((o) => [o.id, socketValue(o.t, o.d)]));
  const run = c.run.inner(tree, (id) => {
    const socket = inputs.find((s) => s.id === id);
    const inner = tree.inputs.find((s) => s.id === id);
    if (inner && fieldDefault(inner) && socket && !c.run.links(c.node, socket.id).length) return undefined;
    return socket && c.run.input(c.node, socket);
  });
  return Object.fromEntries(outputs.map((o) => [o.id, () => run.result(o.id)]));
};

/** One node being worked out: its inputs as the kind asked for, its settings, and the scene */
class Call implements NodeCall {
  readonly run: Run;
  readonly node: ShaderNode;
  /** Geometry inputs given in place of what is linked: one of the things its instances show */
  private readonly held: Map<string, Geo>;
  constructor(run: Run, node: ShaderNode, held = new Map<string, Geo>()) {
    this.run = run;
    this.node = node;
    this.held = held;
  }
  given(id: string, g: Geo): NodeCall {
    return new Call(this.run, this.node, new Map([...this.held, [id, g]]));
  }
  get env(): Env {
    return this.run.root.env;
  }
  private socket(id: string): SocketType {
    // By identifier, or by name where the type of its data says which of the same name is there
    const { node } = this;
    const all = node.kind.inputs;
    const s = all.find((x) => x.id === id && node.isOn(x)) ?? all.find((x) => x.n === id && node.isOn(x)) ?? all.find((x) => x.id === id);
    if (!s) throw new BpyError('RuntimeError', `Error: The node "${this.node.name}" (${this.node.idname}) has no input "${id}"`);
    return s;
  }
  has(id: string): boolean {
    return this.node.kind.inputs.some((x) => x.id === id);
  }
  linked(id: string): boolean {
    return this.run.links(this.node, this.socket(id).id).length > 0;
  }
  /** A setting of the node */
  prop(name: string): string {
    const v = this.node.props.get(name);
    return typeof v === 'string' ? v : '';
  }
  on(name: string): boolean {
    return this.node.props.get(name) === true;
  }
  raw(id: string): Value {
    return this.run.input(this.node, this.socket(id));
  }
  geo(id: string): Geo {
    const v = this.held.get(id) ?? this.raw(id);
    return v instanceof Geo ? this.met(v, id) : new Geo();
  }
  /** Notes the bundle of a geometry read from the node's first geometry input */
  private met(g: Geo, id?: string): Geo {
    const first = this.node.kind.inputs.find((s) => s.t === 'GEOMETRY' && this.node.isOn(s));
    if (g.bundle && !this.run.carried.has(this.node) && (id === undefined || this.socket(id) === first)) this.run.carried.set(this.node, g.bundle);
    return g;
  }
  /** Every geometry linked to an input that takes several, the first linked last, as Blender joins them */
  geos(id: string): Geo[] {
    return this.raws(id).flatMap((v) => (v instanceof Geo ? [this.met(v, id)] : []));
  }
  texts(id: string): string[] {
    return this.raws(id).flatMap((v) => (v instanceof Thing && typeof v.v === 'string' ? [v.v] : []));
  }
  raws(id: string): Value[] {
    const s = this.socket(id);
    return this.run.links(this.node, s.id).map((l) => this.run.output(l));
  }
  /** An input as a field of its socket's kind, or of the kind asked for */
  field(id: string, as?: Kind): Field {
    const s = this.socket(id);
    const kind = as ?? kindOf(s.t) ?? 'VALUE';
    const v = this.run.input(this.node, s);
    return v instanceof Field ? convert(v, kind) : constant(kind, []);
  }
  /** An input that takes no field: its numbers */
  values(id: string, as?: Kind): number[] {
    return this.field(id, as).value;
  }
  num(id: string): number {
    return at(this.values(id, 'VALUE'), 0);
  }
  int(id: string): number {
    return at(this.values(id, 'INT'), 0);
  }
  bool(id: string): boolean {
    return at(this.values(id, 'BOOLEAN'), 0) !== 0;
  }
  vec(id: string): [number, number, number] {
    const v = this.values(id, 'VECTOR');
    return [at(v, 0), at(v, 1), at(v, 2)];
  }
  thing(id: string): Thing['v'] {
    const v = this.raw(id);
    return v instanceof Thing ? v.v : null;
  }
  text(id: string): string {
    const v = this.thing(id);
    return typeof v === 'string' ? v : '';
  }
  /** A name for an attribute only this evaluation sees */
  anonymous(): string {
    return `.a_${this.run.root.anonymous++}`;
  }
  /** What an instance shows, as geometry in the instance's space */
  shown(ref: InstanceRef): Geo {
    return this.met(shownBy(this.env, ref));
  }
}

/**
 * The geometry a modifier's group makes of an object's geometry: its first geometry output, given the first geometry
 * input. names: the attributes to store other outputs as, by their identifiers
 */
export function evaluateTree(tree: NodeGroup, geometry: Geo, values: Map<string, Value>, env: Env, names: ReadonlyMap<string, { name: string }> = new Map()): Geo {
  const first = tree.inputs.find((s) => s.t === 'GEOMETRY');
  const out = tree.outputs.find((s) => s.t === 'GEOMETRY');
  if (!out) return geometry;
  const root: Root = { env, anonymous: 0 };
  const run = new Run(tree, (id) => (id === first?.id ? geometry : values.get(id)), root);
  const made = run.result(out.id);
  if (!(made instanceof Geo)) return new Geo();
  const stored = tree.outputs.flatMap((s) => {
    const [name, kind] = [names.get(s.id)?.name, kindOf(s.t)];
    const v = name && kind ? run.result(s.id) : undefined;
    return name && kind && v instanceof Field ? [{ name, kind, domain: s.props.get('attribute_domain') ?? 'POINT', v }] : [];
  });
  if (!stored.length) return made;
  return changed(made, (comp) => {
    for (const { name, kind, domain, v } of stored) for (const d of domainsOf(comp)) if (d === domain) store(comp, name, kind, d, v);
  });
}

