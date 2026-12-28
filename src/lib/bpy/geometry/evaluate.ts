// Works out a geometry node tree: each node once, and only those the output needs. A node's inputs are asked for when
// it reads them, so a Switch works out one side only
import { doing } from '../doing';
import { at } from '../math';
import { nameIn } from '../menus';
import { endOf, NODE_MENUS } from '../node-items';
import { BpyError, NodeGroup, outputIn, unsupported, type GroupSocket, type NodeLink, type ShaderNode, type SocketType } from '../scene';
import { Closure, List, Thing, type NodeCall, type NodeFn, type Out, type Value } from './node';
import { attributeField, constant, convert, Field, ID as OWN_ID, INDEX, number, pick, POSITION, valuesOn, type Vals } from './field';
import { elementsOf, together, withValues } from './for-each';
import { OWN_TRANSFORM } from './nodes/change';
import { NODES } from './nodes/index';
import { normals } from './nodes/input';
import { itemsField, noItem, onPlaces } from './nodes/lists';
import { NeverMade } from './nodes/near';
import { changed, domainOf, store } from './nodes/util';
import { joinable } from './ops';
import { domainsOf, Geo, WIDTH, type Bundle, type InstanceRef, type Kind } from './set';
import { shownBy } from './shown';
import { kindOf, socketValue } from './socket';
import type { Env } from './tree';
import { GIVES_ON, LOOKS_AT, Zeros } from './zeros';

/** The nodes that end the zones that are worked out */
const ZONES = ['GeometryNodeRepeatOutput', 'NodeClosureOutput', 'GeometryNodeForeachGeometryElementOutput'];
/** Whether nodes of a type can be worked out in a geometry node tree */
export const isWorkedOut = (idname: string): boolean => NODES[idname] !== undefined || ['GeometryNodeGroup', 'NodeReroute', 'NodeGroupInput', 'NodeGroupOutput', 'NodeFrame', ...ZONES].includes(idname) || ZONES.includes(endOf(idname) ?? '');

export { kindOf, socketValue } from './socket';

/** The nodes whose geometry does not take the bundle of the one they were given */
const UNLADEN = new Set(['GeometryNodeGetGeometryBundle', 'GeometryNodeSetGeometryBundle', 'GeometryNodeGeometryToInstance']);
/** A function that does its work the first time it is called */
const once = <T>(work: () => T): (() => T) => {
  let made: { v: T } | undefined;
  return () => (made ??= { v: work() }).v;
};
/** The value of a field at one element, as a value that is the same everywhere */
const single = (all: Vals, i: number): Field => constant(all.t, Array.from({ length: WIDTH[all.t] }, (_, k) => pick(all, i, k)));
const WORKS_OUT = /^(Function|Shader)Node/;
const asField = (v: Value): Field => (v instanceof Field ? v : constant('INT', [0]));

/** What all the trees of one evaluation share */
export interface Root {
  env: Env;
  /** The number of the next attribute a node keeps for its own outputs */
  anonymous: number;
  zones: Map<ShaderNode, Zone>;
}
/** The node a zone begins with, and those it reaches: the ones worked out anew each round */
interface Zone {
  start: ShaderNode;
  within: ReadonlySet<ShaderNode>;
}
const own = (sockets: SocketType[]): SocketType[] => sockets.filter((s) => !s.id.startsWith('__extend__'));

/** Whether a node is a reroute nothing leads into, by way of others too: what it is linked to is as if it were not. One with a
 * muted link counts, and gives its own value */
function bareIn(tree: NodeGroup): (n: ShaderNode) => boolean {
  const before = new Map(tree.links.flatMap((l) => (l.to.idname === 'NodeReroute' ? [[l.to, l.from]] : [])));
  return (n) => {
    // Reroutes may run in a circle
    const seen = new Set<ShaderNode>();
    let at: ShaderNode | undefined = n;
    for (; at?.idname === 'NodeReroute' && !seen.has(at); at = before.get(at)) seen.add(at);
    return !at;
  };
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
    const bare = bareIn(tree);
    for (const l of tree.links) {
      const of = this.into.get(l.to) ?? new Map<string, NodeLink[]>();
      const [from, to] = [l.from.kind.outputs.find((s) => s.id === l.fromSocket)?.t, l.to.kind.inputs.find((s) => s.id === l.toSocket)?.t];
      // Blender reads the links into one input from the last made to the first
      if (!l.mute && !bare(l.from) && (!from || !to || joinable(from, to))) of.set(l.toSocket, [l, ...(of.get(l.toSocket) ?? [])]);
      this.into.set(l.to, of);
    }
  }

  /** What the group gives at one of its outputs */
  result(id: string): Value {
    const out = outputIn(this.tree.nodes, 'NodeGroupOutput');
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
    const own = typeof given === 'function' ? given() : given;
    // Where there is nothing to look at, a node gives a single value of its own
    const on = own instanceof Field && !own.single ? GIVES_ON[from.idname] : undefined;
    const made = (on?.to.includes(fromSocket) ? new Call(this, from).zeros(on.from) : undefined) ?? own;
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
    if (node.idname === 'GeometryNodeForeachGeometryElementOutput') return this.keep(node, this.forEach(node));
    if (node.idname === 'NodeClosureOutput') return this.keep(node, { Closure: this.closure(node) });
    if (!fn) throw unsupported(`The geometry node "${node.name}" (${node.idname})`, `Use other nodes in its place, or build the shape with bmesh. Supported: ${Object.keys(NODES).sort().join(', ')}.`);
    if (this.busy.has(node)) throw new BpyError('RuntimeError', `Error: The nodes of the group "${this.tree.name}" run in a circle through "${node.name}"`);
    this.busy.add(node);
    try {
      return this.keep(node, doing(`the geometry node "${node.name}" of "${this.tree.name}"`, () => this.itemByItem(node, fn) ?? fn(new Call(this, node))));
    } finally {
      this.busy.delete(node);
    }
  }
  /** What a node that works out numbers or texts gives for lists: a list, worked out at each place. A shorter list starts
   * anew, a field is worked out by the number of the place */
  private itemByItem(node: ShaderNode, fn: NodeFn): Record<string, Out> | undefined {
    const looks = LOOKS_AT[node.idname];
    if ((!looks && !WORKS_OUT.test(node.idname)) || node.idname === 'FunctionNodeSplitString' || !this.into.has(node)) return undefined;
    const { inputs, outputs } = node.kind;
    const given = inputs.flatMap((s) => (this.links(node, s.id).length && node.isOn(s) && (!looks || looks.includes(s.id)) ? [{ s, v: this.input(node, s) }] : []));
    const lengths = given.flatMap(({ v }) => (v instanceof List ? [v.items.length] : []));
    if (!lengths.length) return undefined;
    // Blender 5.3 stops at a list in most of these places, and at one together with a field
    if (looks && (this.links(node, 'Attribute').length || given.some(({ s, v }) => (v instanceof List ? s.id !== 'Source Position' : v instanceof Field && !v.single)))) throw unsupported(`The geometry node "${node.name}" (${node.idname}) with a list for where it looks`, 'Give it a field there, or work it out for each item in a Repeat zone.');
    const n = Math.max(...lengths);
    // Blender finds nothing near the items of a list
    if (node.idname === 'GeometryNodeProximity') return Object.fromEntries(outputs.map((o) => [o.id, new List(Array.from({ length: n }, () => noItem(o.t)))]));
    const places = onPlaces(n);
    const work = (of: (v: List | Field, t: string) => Value): Record<string, Out> =>
      fn(new Call(this, node, new Map(given.map(({ s, v }) => [s.id, v instanceof List || (v instanceof Field && !v.single) ? of(v, s.t) : v]))));
    // Texts are worked out one after another, numbers all at once
    const texts = outputs.some((o) => !kindOf(o.t)) || given.some(({ s, v }) => v instanceof List && !kindOf(s.t));
    const rounds = once(() => (texts
      ? Array.from({ length: n }, (_, i) => work((v, t) => (v instanceof List ? (v.items[i % v.items.length] ?? noItem(t)) : single(valuesOn(v, ...places), i))))
      : [work((v, t) => (v instanceof List ? itemsField(v, t) : v))]));
    const made = (o: SocketType, i: number): Value => {
      const v = rounds()[i]?.[o.id];
      return (typeof v === 'function' ? v() : v) ?? noItem(o.t);
    };
    return Object.fromEntries(outputs.map((o) => [o.id, () => {
      const all = texts ? undefined : made(o, 0);
      return new List(Array.from({ length: n }, (_, i) => (all instanceof Field ? single(valuesOn(all, ...places), i) : made(o, i))));
    }]));
  }
  private keep(node: ShaderNode, out: Record<string, Out>): Record<string, Out> {
    this.made.set(node, out);
    return out;
  }

  private zone(end: ShaderNode): Zone {
    const have = this.root.zones.get(end);
    if (have) return have;
    const start = this.tree.nodes.find((n) => n.pair === end);
    if (!start) throw unsupported(`The geometry node "${end.name}" (${end.idname}) without the node its zone begins with`, 'Pair them with pair_with_output().');
    const within = new Set<ShaderNode>([start]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const l of this.tree.links) if (within.has(l.from) && !within.has(l.to)) grew = !!within.add(l.to);
    }
    const zone = { start, within };
    this.root.zones.set(end, zone);
    return zone;
  }
  /** One round of a zone, with what its first node gives there */
  private roundOf({ start, within }: Zone, given: Record<string, Out>, depth = this.depth): Run {
    const round = new Run(this.tree, this.given, this.root, depth, { around: this, within });
    round.made.set(start, given);
    return round;
  }

  /** A Closure zone as a value: each call works out the nodes after its input with the values given by name */
  private closure(end: ShaderNode): Closure {
    const zone = this.zone(end);
    return new Closure((given) => {
      const round = this.roundOf(zone, Object.fromEntries(own(zone.start.kind.outputs).map((s): [string, Out] => [s.id, () => given(s.n) ?? socketValue(s.t, s.d)])), this.depth + 1);
      return (name) => {
        const s = own(end.kind.inputs).find((x) => x.n === name);
        return s && round.input(end, s);
      };
    });
  }

  /** A Repeat zone: what its output node gives after the rounds, each starting from what the one before left */
  private repeated(end: ShaderNode): Record<string, Out> {
    const zone = this.zone(end);
    const { start } = zone;
    const items = own(end.kind.inputs);
    const rounds = once((): Map<string, Value> => {
      const count = start.kind.inputs.find((s) => s.id === 'Iterations');
      const times = count ? at(convert(asField(this.input(start, count)), 'INT').value, 0) : 0;
      let state = new Map(items.map((s): [string, Value] => [s.id, this.input(start, start.kind.inputs.find((x) => x.id === s.id) ?? s)]));
      for (let i = 0; i < times; i++) {
        const round = this.roundOf(zone, { Iteration: constant('INT', [i]), ...Object.fromEntries(state) });
        state = new Map(items.map((s): [string, Value] => [s.id, round.input(end, s)]));
      }
      return state;
    });
    return Object.fromEntries(items.map((s) => [s.id, () => rounds().get(s.id) ?? socketValue(s.t, s.d)]));
  }

  /** A For Each zone: a round for each selected element. What it gives for a main item goes back to the element; what
   * it makes becomes one geometry with what the others make */
  private forEach(end: ShaderNode): Record<string, Out> {
    const zone = this.zone(end);
    const [from, to] = [new Call(this, zone.start), new Call(this, end)];
    const domain = domainOf(to);
    const elements = once(() => elementsOf(from.geo('Geometry'), domain, from.field('Selection')));
    const rounds = once(() => new Map(elements().map((part) => {
      const items = own(zone.start.kind.inputs).filter((s) => s.id.startsWith('Input_')).map(({ id, t }) => ({ id, all: kindOf(t) && valuesOn(from.field(id), part.comp, domain) }));
      return [part, part.which.map((p, i) => this.roundOf(zone, {
        Index: constant('INT', [p]),
        Element: () => part.geometry(i),
        ...Object.fromEntries(items.map(({ id, all }) => [id, () => (all ? single(all, p) : from.raw(id))]))
      }))] as const;
    })));
    const given = (round: Run | undefined, s: SocketType): Value => round?.input(end, s) ?? socketValue(s.t, s.d);
    const sockets = own(end.kind.inputs);
    const fields = sockets.flatMap((s) => {
      const t = kindOf(s.t);
      return t ? [{ s, t, name: to.anonymous(), of: (round: Run | undefined): Field => convert(asField(given(round, s)), t) }] : [];
    });
    const out: Record<string, Out> = {
      Geometry: () => {
        // As in Blender 5.3, each part of the geometry reads the rounds from the first one on, those of the parts before it too
        const all = [...rounds().values()].flat();
        return withValues(from.geo('Geometry'), elements(), fields.flatMap(({ s, t, name, of }) => (s.id.startsWith('Main_') ? [{ name, t, of: (i) => of(all[i]).value }] : [])));
      }
    };
    for (const { s, t, name } of fields) out[s.id] = attributeField(name, t);
    // A field is of the geometry before it in the list
    const domains = new Map(end.items?.get('generation_items')?.all.map((x) => [`Generation_${x.id}`, x.props.get('domain')]));
    const made = sockets.filter((s) => s.id.startsWith('Generation_'));
    made.forEach((s, k) => {
      if (s.t !== 'GEOMETRY') return;
      const next = made.findIndex((x, j) => j > k && x.t === 'GEOMETRY');
      const its = new Set(made.slice(k + 1, next < 0 ? undefined : next));
      out[s.id] = () => together([...rounds()].flatMap(([part, all]) => all.map((round, i) => {
        const g = given(round, s);
        return { part, i, made: g instanceof Geo ? g : new Geo(), fields: fields.flatMap(({ s: x, t, name, of }) => (its.has(x) ? [{ name, t, domain: domains.get(x.id), v: of(round) }] : [])) };
      })), (ref) => to.shown(ref), from.geo('Geometry').bundle);
    });
    return out;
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
  /** Inputs given in place of what is linked: one of the things its instances show, an item of a list */
  private readonly held: ReadonlyMap<string, Value>;
  constructor(run: Run, node: ShaderNode, held: ReadonlyMap<string, Value> = new Map()) {
    this.run = run;
    this.node = node;
    this.held = held;
  }
  given(id: string, g: Geo): NodeCall {
    return new Call(this.run, this.node, new Map([...this.held, [this.socket(id).id, g]]));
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
    const s = this.socket(id);
    return this.held.get(s.id) ?? this.run.input(this.node, s);
  }
  geo(id: string): Geo {
    const v = this.raw(id);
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
  zeros(id: string): Zeros | undefined {
    const v = this.raw(id);
    return v instanceof List ? new Zeros(kindOf(this.socket(id).t) ?? 'VALUE') : v instanceof Zeros ? v : undefined;
  }
  /** An input as a field of its socket's kind, or of the kind asked for */
  field(id: string, as?: Kind): Field {
    const socket = this.socket(id);
    const own = kindOf(socket.t);
    const kind = as ?? own ?? 'VALUE';
    const zeros = this.zeros(id);
    const v = zeros ?? this.raw(id);
    // A node that works out numbers, a switch that picks by a field and a link to another type read past the one float:
    // what lies there is chance
    if (zeros && WIDTH[zeros.of] > 1 && (own !== zeros.of || WORKS_OUT.test(this.node.idname) || this.node.idname.endsWith('Switch') || LOOKS_AT[this.node.idname]?.includes(socket.id))) throw unsupported(`The input "${socket.n}" of the geometry node "${this.node.name}" (${this.node.idname}) with a list of ${zeros.of} where a field is wanted`, 'Give it a field, or one item of the list (Get List Item).');
    return v instanceof Field ? convert(own ? convert(v, own) : v, kind) : convert(number(0), kind);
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
    const s = this.socket(id);
    if (s.t === 'MENU') return nameIn(new Map(Object.entries(NODE_MENUS[this.node.idname]?.[s.id] ?? {})), at(this.values(id), 0));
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

/** What work gives, or none where it asks for a value Blender never makes */
function orNone<T>(work: () => T, none: () => T): T {
  try {
    return work();
  } catch (e) {
    if (e instanceof NeverMade) return none();
    throw e;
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
  const root: Root = { env, anonymous: 0, zones: new Map() };
  const run = new Run(tree, (id) => (id === first?.id ? geometry : values.get(id)), root);
  const made = orNone(() => run.result(out.id), () => new Geo());
  if (!(made instanceof Geo)) return new Geo();
  // An attribute that is never made, or of a list, is one of zeros: a float whatever its socket's type
  const zeros = { kind: 'VALUE', v: number(0) } as const;
  const stored = tree.outputs.flatMap((s) => {
    const [name, own] = [names.get(s.id)?.name, kindOf(s.t)];
    if (!name || !own) return [];
    const { kind, v } = orNone(() => {
      const v = run.result(s.id);
      return v instanceof List || v instanceof Zeros ? zeros : { kind: own, v };
    }, () => zeros);
    return v instanceof Field ? [{ name, kind, domain: s.props.get('attribute_domain') ?? 'POINT', v }] : [];
  });
  if (!stored.length) return made;
  return changed(made, (comp) => {
    for (const { name, kind, domain, v } of stored) for (const d of domainsOf(comp)) if (d === domain) orNone(() => store(comp, name, kind, d, v), () => store(comp, name, zeros.kind, d, zeros.v));
  });
}

