// The trees of nodes that materials, worlds and lights have, and the groups of shader and geometry nodes
import { writeAnimation } from './action';
import { type CurveMapping, menuAt, menuOf, nameIn, onward, holderOf, ID, Image, itemKind, Material, newItem, NODE_TYPES, NodeGroup, nodesOf, ShaderNode, socketClass, World, type GroupSocket, type NodeItems, type NodeLink, type Ramp, type NodeTree, type Sockets, type SocketType, type SocketValue, typesOf } from './core';
import { isFields, type Fields, type Rec } from './rec';
import { getProps, nodeKind, rnaPlaces, setProps, socketKind, socketType } from './tables';
import type { BlendWriter } from './writer';

const SOCKET = { plain: 64, unavailable: 8, many: 2048, input: 1, output: 2, manyLinks: 4095 };
const LINK = { valid: 2, muted: 16 };
const NODE = { selected: 1, hidden: 8, active: 16, muted: 512, activeTexture: 16384, colored: 32768 };
const MAPPING = { clipped: 1, extended: 16, filmlike: 2 };
const CURVE_POINT = { selected: 1, vector: 2, clamped: 4 };
/** The socket that takes a link to make a new one of */
const EXTEND = '__extend__';
/** A menu that has chosen nothing, or gives what is chosen elsewhere */
const NO_CHOICE = -1;
/** The node whose setting is the choice of a menu elsewhere */
const INPUT_MENU = 'FunctionNodeInputMenu';
/** The largest number a float holds */
const WIDEST = (2 - 2 ** -23) * 2 ** 127;
/** An ID in another, as a material's tree is */
export const EMBEDDED = 1024;
/** What tells a tree of geometry nodes, and how one is offered */
const GEOMETRY = { idname: 'GeometryNodeTree', type: 3, tool: 1, modifier: 64 };
/** The nodes whose outputs hold a value: the others' are worked out */
const HELD = new Set(['ShaderNodeValue', 'ShaderNodeRGB', 'ShaderNodeNormal']);

function valueOf(w: BlendWriter, idname: string, v: SocketValue | undefined, range: { min?: number; max?: number } = {}): bigint {
  const { struct, own } = socketKind(idname);
  if (!struct) return 0n;
  if (idname === 'NodeSocketRotation') return w.data(struct, { value_euler: Array.isArray(v) ? v : [0, 0, 0] });
  // Blender gives the range of a node's sockets again as it opens the file
  const [min, max] = struct.endsWith('Float') || struct.endsWith('Vector') ? [-WIDEST, WIDEST] : struct.endsWith('Int') ? [-0x80000000, 0x7fffffff] : [];
  return w.data(struct, { value: v instanceof ID || v === null ? w.of(v) : v, ...(min !== undefined && { min: range.min ?? min, max: range.max ?? max }), ...own });
}

/** Where a node keeps the items of a list: in what it holds, or in a part of that */
function itemsAt(storage: Rec, list: string): { holder: Rec; field: string; struct: string; count: string } | undefined {
  const part = [list, 'enum_definition'].find((k) => storage.has(k) && !storage.struct.fields.get(k)?.pointer);
  const holder = part ? storage.inner(part) : storage;
  for (const [field, f] of holder.struct.fields) if (f.pointer && f.type.endsWith('Item')) return { holder, field, struct: f.type, count: holder.has(`${field}_num`) ? `${field}_num` : 'items_num' };
  return undefined;
}
/** What a new node holds but for its items */
const withoutItems = (all: Fields): Fields => Object.fromEntries(Object.entries(all).flatMap(([k, v]): [string, Fields[string]][] => (!isFields(v) ? [[k, v]] : v.$ === undefined ? [[k, withoutItems(v)]] : typeof v.$ === 'string' && v.$.endsWith('Item') ? [] : [[k, v]])));
/** The settings of items that are bits of their flag, in a list with this one alone */
const ITEM_BITS = new Set(['is_attribute', 'auto_remove']);
function writeItems(w: BlendWriter, storage: Rec, idname: string, items: ReadonlyMap<string, NodeItems>): void {
  for (const [name, { all, count }] of items) {
    const [kind, place] = [itemKind(idname, name), itemsAt(storage, name)];
    if (!kind || !place) continue;
    const types = typesOf(kind);
    const made = all.map((x): Fields => ({
      identifier: x.id, ...(kind.apart !== undefined && { name: w.raw(x.name) }), ...(kind.type && { [kind.type]: types.get(x.type)?.n ?? 0 }),
      ...Object.fromEntries([...x.props].map(([k, v]) => (ITEM_BITS.has(k) ? ['flag', v === true ? 1 : 0] : [k, typeof v === 'string' ? (kind.props?.[k]?.of?.[v] ?? textOf(w, v)) : 0n])))
    }));
    place.holder.set({ [place.field]: made.length ? w.data(place.struct, made) : 0n, [place.count]: made.length, next_identifier: count.next });
  }
}
/** Takes a node's items from its file: nothing where bpy does not know one of their types */
function readItems(storage: Rec, n: ShaderNode): void {
  for (const [name, list] of n.items ?? []) {
    const [kind, place] = [itemKind(n.idname, name), itemsAt(storage, name)];
    if (!kind || !place) continue;
    const { holder, field, count } = place;
    const types = new Map([...typesOf(kind)].map(([t, x]) => [x.n, t]));
    list.all = holder.many(field).slice(0, holder.num(count)).map((r) => {
      const item = newItem(kind, r.num('identifier'), kind.apart === undefined ? '' : r.line('name'), kind.type ? (types.get(r.num(kind.type)) ?? '') : '');
      for (const [k, { of }] of Object.entries(kind.props ?? {})) item.props.set(k, ITEM_BITS.has(k) ? (r.num('flag') & 1) !== 0 : of ? Object.keys(of).find((x) => of[x] === r.num(k)) : r.line(k));
      return item;
    });
    list.count.next = Math.max(holder.num('next_identifier'), ...(holderOf(n.idname)?.together ? [list.count.next] : []));
  }
}

/** The colors of a Color Ramp node or a texture, in a ColorBand */
export function writeRamp(band: Rec, { stops, interpolation, colorMode }: Ramp): Rec {
  band.set({ tot: stops.length, data: stops.map(({ position, color: [r, g, b, a] }) => ({ r, g, b, a, pos: position })) });
  setProps([band], rnaPlaces('ColorRamp'), [['interpolation', interpolation], ['color_mode', colorMode]]);
  return band;
}
export function readRamp(band: Rec): Ramp {
  const props = getProps([band], rnaPlaces('ColorRamp'));
  return {
    stops: Array.from({ length: Math.min(32, band.num('tot')) }, (_, k) => band.inner('data', k)).map((s) => ({ position: s.num('pos'), color: ['r', 'g', 'b', 'a'].map((c) => s.num(c)) })),
    interpolation: String(props.get('interpolation')),
    colorMode: String(props.get('color_mode'))
  };
}

/** The curves of a node or a modifier. Blender works the curves out as it opens the file */
export const mappingFields = ({ curves, useClip, clip: [xmin, ymin, xmax, ymax], extend, tone, black, white }: CurveMapping): Fields => ({
  flag: (useClip ? MAPPING.clipped : 0) | (extend === 'EXTRAPOLATED' ? MAPPING.extended : 0), clipr: { xmin, ymin, xmax, ymax }, tone: tone === 'FILMLIKE' ? MAPPING.filmlike : 0, black, white,
  cm: curves.map((ps): Fields => ({ totpoint: ps.length, curve: { $: 'CurveMapPoint', of: ps.map(({ x, y, handle, select }) => ({ x, y, flag: (select ? CURVE_POINT.selected : 0) | (handle === 'VECTOR' ? CURVE_POINT.vector : handle === 'AUTO_CLAMPED' ? CURVE_POINT.clamped : 0) })) } }))
});
export function readMapping(r: Rec, { curves }: CurveMapping): CurveMapping {
  const flag = r.num('flag');
  const clip = r.inner('clipr');
  return {
    curves: curves.map((_, i) => r.inner('cm', i).many('curve').map((p) => {
      const has = (bit: number): boolean => (p.num('flag') & bit) !== 0;
      return { x: p.num('x'), y: p.num('y'), handle: has(CURVE_POINT.vector) ? 'VECTOR' : has(CURVE_POINT.clamped) ? 'AUTO_CLAMPED' : 'AUTO', select: has(CURVE_POINT.selected) };
    })),
    useClip: (flag & MAPPING.clipped) !== 0, clip: [clip.num('xmin'), clip.num('ymin'), clip.num('xmax'), clip.num('ymax')], extend: flag & MAPPING.extended ? 'EXTRAPOLATED' : 'HORIZONTAL',
    tone: r.num('tone') === MAPPING.filmlike ? 'FILMLIKE' : 'STANDARD', black: r.nums('black'), white: r.nums('white')
  };
}

/** left: takes the nodes that cannot be written, of which bpy has only what a file said */
function treeOf(w: BlendWriter, tree: NodeTree, where: string, left: Set<string>): Fields {
  const { activeNode, activeTexture } = tree;
  const nodes = tree.nodes.filter((n) => {
    // One in the file that is saved over keeps there what bpy does not know of it, as what its own sockets are for
    const can = w.unknown.has(n) || (n.isKnown && (!n.sockets || !isOpen(n)));
    if (!can) left.add(`the node ${n.name} of ${where}`);
    return can;
  });
  const links = tree.links.filter((l) => nodes.includes(l.from) && nodes.includes(l.to));
  // Those that are new have the next free ones
  const uids = new Set<number>();
  let last = 0;
  const uidOf = nodes.map(({ uid }) => (uid > 0 && !uids.has(uid) ? uids.add(uid) && uid : 0)).map((uid) => {
    if (uid) return uid;
    do last++; while (uids.has(last));
    return last;
  });
  const socketAt = new Map<string, bigint>();
  const at = nodes.map((n) => w.of(n));
  const number = new Map(nodes.map((n, i) => [n, i]));
  const key = (n: ShaderNode, side: 'in' | 'out', id: string) => `${number.get(n)} ${side} ${id}`;
  const linkAt = links.map(() => w.address());
  // Its place among those of an input that takes many
  const into = new Map<string, number>();
  const orders = links.map((l) => {
    const to = key(l.to, 'in', l.toSocket);
    const i = into.get(to) ?? 0;
    into.set(to, i + 1);
    return i;
  });
  const linkTo = new Map(links.map((l, i) => [key(l.to, 'in', l.toSocket), linkAt[i]]));
  const recs = nodes.map((n, i) => {
    const type = n.kind;
    const sockets = (side: 'in' | 'out', list: SocketType[]): Fields => {
      const places = list.map((s) => {
        const a = w.address();
        socketAt.set(key(n, side, s.id), a);
        return a;
      });
      return w.listed('bNodeSocket', list.map((s): Fields => {
        const idname = socketClass(s);
        const v = side === 'in' ? n.inputs.get(s.id) : n.outputValue(s.id);
        return {
          identifier: s.id, name: s.n, type: socketKind(idname).type, idname, flag: SOCKET.plain | (n.isOn(s) ? 0 : SOCKET.unavailable) | (s.many ? SOCKET.many : 0), limit: side === 'in' ? 1 : SOCKET.manyLinks, in_out: side === 'in' ? SOCKET.input : SOCKET.output,
          default_value: valueOf(w, idname, s.t !== 'MENU' ? v : side === 'out' ? NO_CHOICE : typeof v === 'string' ? (menuAt(tree, n, s.id)?.get(v) ?? NO_CHOICE) : v), ...(side === 'in' && { link: linkTo.get(key(n, side, s.id)) ?? 0n })
        };
      }), places);
    };
    const kind = nodeKind(n.idname);
    const id = n.props.get('image') ?? n.props.get('node_tree');
    const storage = kind?.struct ? w.fill(w.one(kind.struct), n.items ? withoutItems(kind.data) : { ...kind.data, ...(n.mapping && mappingFields(n.mapping)) }) : undefined;
    const rec = w.fill(w.one('bNode', { inputs: sockets('in', type.inputs), outputs: sockets('out', type.outputs) }), kind?.own ?? {});
    const flags: [number, boolean][] = [[NODE.selected, n.select], [NODE.hidden, n.hide], [NODE.active, n === activeNode], [NODE.muted, n.mute], [NODE.activeTexture, n === activeTexture], [NODE.colored, n.hasColor]];
    rec.set({
      flag: flags.reduce((f, [bit, on]) => (on ? f | bit : f & ~bit), rec.num('flag')), name: n.name, label: n.label, idname: n.idname, identifier: uidOf[i], ui_order: i, location: n.location, width: n.width, color: n.color,
      parent: n.parent && number.has(n.parent) ? w.of(n.parent) : 0n, id: id instanceof ID ? w.of(id) : 0n
    });
    if (kind) setProps(storage ? [rec, storage] : [rec], kind.places, n.props, w.of, (s) => w.raw(s));
    if (n.idname === INPUT_MENU) storage?.set({ value: onward(tree, n)?.get(String(n.props.get('value'))) ?? NO_CHOICE });
    if (n.ramp && storage) writeRamp(storage, n.ramp);
    if (n.items && storage) writeItems(w, storage, n.idname, n.items);
    if (n.end && storage) storage.set({ output_node_id: (n.pair && uidOf[number.get(n.pair) ?? -1]) ?? 0 });
    if (storage?.struct.name === 'NodeReroute') storage.set({ type_idname: type.inputs.map(socketClass)[0] });
    if (storage) rec.set({ storage: w.data([storage]) });
    return rec;
  });
  return {
    nodes: w.list(recs, at),
    links: w.listed('bNodeLink', links.map((l, i) => ({ fromnode: w.of(l.from), tonode: w.of(l.to), fromsock: socketAt.get(key(l.from, 'out', l.fromSocket)) ?? 0n, tosock: socketAt.get(key(l.to, 'in', l.toSocket)) ?? 0n, flag: LINK.valid | (l.mute ? LINK.muted : 0), multi_input_socket_index: orders[i] })), linkAt)
  };
}

export const writeTree = (w: BlendWriter, tree: NodeTree, owner: ID, name: string, left: Set<string>): bigint => w.data('bNodeTree', { id: { name: `NT${name}`, flag: EMBEDDED }, owner_id: w.of(owner), adt: writeAnimation(w, owner instanceof Material || owner instanceof World ? owner.nodeAnimation : null, 'NT'), ...treeOf(w, tree, owner.name, left) }, owner instanceof Material || owner instanceof World ? w.of(nodesOf(owner)) : undefined);

const textOf = (w: BlendWriter, v: unknown): bigint => (typeof v === 'string' && v ? w.raw(v) : 0n);
const numberOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
export function writeGroup(w: BlendWriter, g: NodeGroup, id: Fields, left: Set<string>): Rec {
  const socket = (s: GroupSocket): bigint => {
    const idname = socketClass(s);
    const rec = w.one('bNodeTreeInterfaceSocket', {
      item: { item_type: 1 }, name: w.raw(s.n), socket_type: w.raw(idname), flag: s.out ? SOCKET.output : SOCKET.input, identifier: w.raw(s.id), description: textOf(w, s.props.get('description')), default_attribute_name: textOf(w, s.props.get('default_attribute_name')),
      socket_data: valueOf(w, idname, s.t === 'MENU' && typeof s.d === 'string' ? (menuOf(g, s.id)?.get(s.d) ?? NO_CHOICE) : s.d, { min: numberOf(s.props.get('min_value')), max: numberOf(s.props.get('max_value')) })
    });
    setProps([rec], rnaPlaces('Interface'), s.props);
    return w.data([rec]);
  };
  const items = (panel?: number): Fields => {
    const all = [
      ...g.sockets.filter((s) => s.panel === panel).map(socket),
      ...g.panels.filter((p) => p.panel === panel).map((p) => {
        const rec = w.one('bNodeTreeInterfacePanel', { name: w.raw(p.name), description: textOf(w, p.description), identifier: p.id, ...items(p.id) });
        setProps([rec], rnaPlaces('Panel'), [['default_closed', p.closed]]);
        return w.data([rec]);
      })
    ];
    return { items_array: w.pointers(all), items_num: all.length };
  };
  const offered = (g.isTool ? GEOMETRY.tool : 0) | (g.isModifier ? GEOMETRY.modifier : 0);
  return w.one('bNodeTree', {
    id, idname: g.idname, ...(g.idname === GEOMETRY.idname && { type: GEOMETRY.type }), ...(offered && { geometry_node_asset_traits: w.data('GeometryNodeAssetTraits', { flag: offered }) }),
    tree_interface: { root_panel: items(), next_uid: g.next }, ...treeOf(w, g, g.name, left)
  });
}

// Reading ----------------------------------------------------------------------------------------------------------

/** What reading a tree needs of the rest of the file. left takes the types of shader nodes bpy does not have, unknown the nodes of any such type */
export interface Reading {
  idOf: (r: Rec | undefined) => ID | null;
  left: Set<string>;
  unknown: Set<ShaderNode>;
}

function readValue(socket: Rec, field: string, idOf: Reading['idOf']): SocketValue | undefined {
  const v = socket.to(field);
  if (!v) return undefined;
  if (v.has('value_euler')) return v.nums('value_euler');
  const f = v.struct.fields.get('value');
  if (!f) return undefined;
  if (f.pointer) return idOf(v.id('value'));
  if (f.type === 'char' && f.count > 1) return v.text('value');
  if (v.struct.name.endsWith('Vector')) return v.nums('value').slice(0, v.num('dimensions') || 3);
  return f.count > 1 ? v.nums('value') : v.struct.name.endsWith('Boolean') ? v.num('value') !== 0 : v.num('value');
}
/** A socket of a file, for a node whose type does not say which it has */
function readSocket(s: Rec, idOf: Reading['idOf']): SocketType {
  const [c, d] = [s.text('idname'), readValue(s, 'default_value', idOf)];
  const t = socketType(s.num('type'));
  return { n: s.text('name'), id: s.text('identifier'), t, ...(d !== undefined && { d }), ...(socketClass({ t }) !== c && { c }), ...(s.num('flag') & SOCKET.unavailable && { off: true }), ...(s.num('flag') & SOCKET.many && { many: true }) };
}
const sameValue = (a: SocketValue, b: SocketValue): boolean => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === Math.fround(b[i] ?? 0)) : a === b);

/** The nodes and links of a tree. group: the one whose tree it is, which has its sockets by then, as have those that nodes in it show */
export function readTree(tree: Rec, { idOf, left, unknown }: Reading, group?: NodeGroup): NodeTree {
  const byRec = new Map<bigint, { node: ShaderNode; r: Rec; sockets: Map<bigint, string> }>();
  const nodes: ShaderNode[] = [];
  const active: Pick<NodeTree, 'activeNode' | 'activeTexture'> = { activeNode: null, activeTexture: null };
  const all = tree.list('nodes');
  const at = addresses(tree, 'nodes', all);
  const made = all.map((r) => {
    const idname = r.text('idname');
    const [inputs, outputs] = [r.list('inputs'), r.list('outputs')];
    const own = () => ({ inputs: inputs.map((s) => readSocket(s, idOf)), outputs: outputs.map((s) => readSocket(s, idOf)) });
    const known = NODE_TYPES[idname] !== undefined;
    const n = new ShaderNode(r.text('name'), idname, known ? undefined : { type: 'CUSTOM', name: idname, world: false, ...own(), props: {} });
    if (!known) {
      unknown.add(n);
      if (!group || group.idname !== GEOMETRY.idname) left.add(`nodes of the type ${idname}`);
    }
    n.group = group;
    n.location = [r.num('location'), r.num('location', 1)];
    n.label = r.text('label');
    n.width = r.num('width');
    n.uid = r.num('identifier');
    const flag = r.num('flag');
    n.select = (flag & NODE.selected) !== 0;
    n.hide = (flag & NODE.hidden) !== 0;
    n.mute = (flag & NODE.muted) !== 0;
    n.hasColor = (flag & NODE.colored) !== 0;
    if (n.hasColor) n.color = r.nums('color');
    if (flag & NODE.active) active.activeNode = n;
    if (flag & NODE.activeTexture && n.isTexture) active.activeTexture = n;
    const id = idOf(r.id('id'));
    const kind = nodeKind(idname);
    const storage = r.to('storage');
    if (kind) for (const [k, v] of getProps(storage ? [r, storage] : [r], kind.places, (x, field) => idOf(x.id(field)))) if (n.props.has(k) && v !== undefined) n.props.set(k, v);
    if (idname === INPUT_MENU && storage) n.props.set('value', storage.num('value'));
    if (id instanceof Image) n.props.set('image', id);
    if (id instanceof NodeGroup) n.props.set('node_tree', id);
    if (n.ramp && storage) n.ramp = readRamp(storage);
    if (n.mapping && storage) n.mapping = readMapping(storage, n.mapping);
    if (storage) readItems(storage, n);
    nodes.push(n);
    return { r, n, inputs, outputs, own, known, end: n.end ? storage?.num('output_node_id') : undefined };
  });
  for (const { n, end } of made) if (n.end) n.pair = nodes.find((x) => x.uid === end && x.idname === n.end);
  made.forEach(({ r, n, inputs, outputs, own, known }, i) => {
    const { idname } = n;
    // One whose items bpy cannot read
    const more = known && isOpen(n) && !sameSockets(n.kind, own());
    if (more) unknown.add(n);
    if (more || idname === 'NodeReroute' || otherTypes(n, inputs)) n.sockets = own();
    // Its settings may have given it others of the same name
    n.inputs.clear();
    n.fillInputs();
    const type = n.kind;
    const sockets = new Map<bigint, string>();
    for (const [field, list, values] of [['inputs', inputs, n.inputs], ['outputs', outputs, n.outputs]] as const) {
      const places = addresses(r, field, list);
      const byId = new Map(type[field].map((x) => [x.id, x]));
      list.forEach((s, k) => {
        const name = s.text('identifier');
        sockets.set(places[k] ?? 0n, name);
        const now = byId.get(name);
        const v = readValue(s, 'default_value', idOf);
        if (!now || v === undefined || (now.d === undefined && !(v instanceof ID))) return;
        if (field === 'inputs' || (HELD.has(idname) && now.d !== undefined && !sameValue(v, now.d))) values.set(name, v);
      });
    }
    byRec.set(at[i] ?? 0n, { node: n, r, sockets });
  });
  for (const { node, r } of byRec.values()) node.parent = byRec.get(r.pointer('parent'))?.node;
  for (const n of nodes) if (inCircle(n)) n.parent = undefined;
  const links = inOrder(tree.list('links')).flatMap((l): NodeLink[] => {
    const [from, to] = [byRec.get(l.pointer('fromnode')), byRec.get(l.pointer('tonode'))];
    const [fromSocket, toSocket] = [from?.sockets.get(l.pointer('fromsock')), to?.sockets.get(l.pointer('tosock'))];
    return from && to && fromSocket !== undefined && toSocket !== undefined ? [{ from: from.node, fromSocket, to: to.node, toSocket, ...(l.num('flag') & LINK.muted && { mute: true }) }] : [];
  });
  return { nodes, links, ...active };
}
/** Whether a type of node can be given more sockets than it has */
const isOpen = (n: ShaderNode): boolean => n.idname !== 'NodeGroupInput' && n.idname !== 'NodeGroupOutput' && [...n.kind.inputs, ...n.kind.outputs].some((s) => s.id === EXTEND);
/** Whether what a node is set to is nothing bpy knows the sockets of: Blender lets a Compare be set to what its menus do not have */
const otherTypes = (n: ShaderNode, inputs: Rec[]): boolean => {
  if (n.group && (n.idname === 'NodeGroupInput' || n.idname === 'NodeGroupOutput')) return false;
  const types = new Map(n.kind.inputs.map((s) => [s.id, s.t]));
  return inputs.some((s) => (types.get(s.text('identifier')) ?? 'CUSTOM') !== 'CUSTOM' && types.get(s.text('identifier')) !== socketType(s.num('type')));
};
const sameSockets = (a: Sockets, b: Sockets): boolean => {
  const all = ({ inputs, outputs }: Sockets) => [inputs, outputs].map((side) => side.flatMap((s) => (s.id === EXTEND ? [] : [`${s.id} ${s.t} ${s.n}`])).join('\n')).join('\n\n');
  return all(a) === all(b);
};

/** Gives the menus in a tree the names of their choices, once all trees are read: a menu of a group leads into it */
export function nameMenus(tree: NodeTree): void {
  for (const n of tree.nodes) {
    for (const s of n.kind.inputs) {
      const name = s.t === 'MENU' ? nameIn(menuAt(tree, n, s.id), n.inputs.get(s.id)) : undefined;
      if (name !== undefined) n.inputs.set(s.id, name);
    }
    if (n.idname === INPUT_MENU) n.props.set('value', nameIn(onward(tree, n), n.props.get('value')) ?? '');
  }
  if (tree instanceof NodeGroup) for (const s of tree.inputs) {
    const name = s.t === 'MENU' ? nameIn(menuOf(tree, s.id), s.d) : undefined;
    if (name !== undefined) s.d = name;
  }
}

/** Links, where those into one socket come in the order it takes them */
function inOrder(links: Rec[]): Rec[] {
  const into = new Map<bigint, Rec[]>();
  for (const l of links) into.set(l.pointer('tosock'), [...(into.get(l.pointer('tosock')) ?? []), l]);
  for (const same of into.values()) if (same.length > 1) same.sort((a, b) => a.num('multi_input_socket_index') - b.num('multi_input_socket_index'));
  return links.flatMap((l) => into.get(l.pointer('tosock'))?.shift() ?? []);
}
/** Whether a node's frames, one in the other, lead back to one of them */
function inCircle(n: ShaderNode): boolean {
  const met = new Set([n]);
  for (let p = n.parent; p; p = p.parent) {
    if (met.has(p)) return true;
    met.add(p);
  }
  return false;
}
/** What pointers to the members of a list hold */
const addresses = (r: Rec, list: string, members: Rec[]): bigint[] => [r.inner(list).pointer('first'), ...members.map((m) => m.pointer('next'))];

/** What a group is given and gives; its nodes come after, when all groups have theirs */
export function readGroup(r: Rec, g: NodeGroup, idOf: Reading['idOf']): void {
  const face = r.inner('tree_interface');
  g.idname = r.text('idname');
  g.next = face.num('next_uid');
  const offered = r.to('geometry_node_asset_traits')?.num('flag') ?? 0;
  g.isTool = (offered & GEOMETRY.tool) !== 0;
  g.isModifier = (offered & GEOMETRY.modifier) !== 0;
  const items = (holder: Rec, panel?: number): void => {
    for (const s of holder.each('items_array')) {
      if (s.has('socket_type')) g.sockets.push(readInterface(s, panel, idOf));
      else if (s.has('items_array')) {
        const id = s.num('identifier');
        g.panels.push({ id, name: s.line('name'), ...(panel !== undefined && { panel }), description: s.line('description'), closed: getProps([s], rnaPlaces('Panel')).get('default_closed') === true });
        items(s, id);
      }
    }
  };
  items(face.inner('root_panel'));
}
function readInterface(s: Rec, panel: number | undefined, idOf: Reading['idOf']): GroupSocket {
  const c = s.line('socket_type');
  const t = socketKind(c).t;
  const d = readValue(s, 'socket_data', idOf);
  const data = s.to('socket_data');
  const props = new Map([...getProps([s], rnaPlaces('Interface'))].filter(([, v]) => v !== undefined));
  for (const [k, v] of [['description', s.line('description')], ['default_attribute_name', s.line('default_attribute_name')]] as const) if (v) props.set(k, v);
  if (data?.has('min')) props.set('min_value', data.num('min')).set('max_value', data.num('max'));
  return { n: s.line('name'), id: s.line('identifier'), t, out: (s.num('flag') & SOCKET.input) === 0, ...(d !== undefined && { d }), ...(socketClass({ t }) !== c && { c }), ...(panel !== undefined && { panel }), props };
}
