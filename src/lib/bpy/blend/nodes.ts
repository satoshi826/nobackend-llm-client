// The trees of shader nodes that materials, worlds and lights have, and groups of nodes
import { Image, NODE_TYPES, NodeGroup, ShaderNode, type ID, type NodeLink, type NodeTree, type SocketType, type SocketValue } from './core';
import type { Fields, Rec } from './rec';
import { getProps, nodeKind, rnaPlaces, setProps, socketKind } from './tables';
import type { BlendWriter } from './writer';

/** The class of a socket by its type */
const CLASSES: Record<string, string | undefined> = { VALUE: 'NodeSocketFloat', VECTOR: 'NodeSocketVector', RGBA: 'NodeSocketColor', SHADER: 'NodeSocketShader', INT: 'NodeSocketInt', ROTATION: 'NodeSocketRotation', STRING: 'NodeSocketString', BOOLEAN: 'NodeSocketBool' };
const SOCKET = { plain: 64, unavailable: 8, input: 1, output: 2, manyLinks: 4095 };
const LINK_VALID = 2;
const NODE = { selected: 1, active: 16, activeTexture: 16384 };
/** The largest number a float holds */
const WIDEST = (2 - 2 ** -23) * 2 ** 127;
/** An ID in another, as a material's tree is */
export const EMBEDDED = 1024;
const isGroup = (n: ShaderNode): boolean => n.idname === 'ShaderNodeGroup';

function valueOf(w: BlendWriter, idname: string, v: SocketValue | undefined): bigint {
  const { struct } = socketKind(idname);
  if (!struct) return 0n;
  if (idname === 'NodeSocketRotation') return w.data(struct, { value_euler: v });
  // Blender gives the range of a node's sockets again as it opens the file
  const range = struct.endsWith('Float') || struct.endsWith('Vector') ? { min: -WIDEST, max: WIDEST } : struct.endsWith('Int') ? { min: -0x80000000, max: 0x7fffffff } : {};
  return w.data(struct, { value: v, ...range, ...(struct.endsWith('Vector') && { dimensions: 3 }) });
}

export function writeTree(w: BlendWriter, { nodes, links, activeNode, activeTexture }: NodeTree, owner: ID, name: string): bigint {
  const socketAt = new Map<string, bigint>();
  const at = nodes.map((n) => w.of(n));
  const key = (n: ShaderNode, side: 'in' | 'out', id: string) => `${nodes.indexOf(n)} ${side} ${id}`;
  const linkAt = links.map(() => w.address());
  const recs = nodes.map((n, i) => {
    const sockets = (side: 'in' | 'out', list: SocketType[]): Fields => {
      const places = list.map((s) => {
        const a = w.address();
        socketAt.set(key(n, side, s.id), a);
        return a;
      });
      return w.listed('bNodeSocket', list.map((s): Fields => {
        const idname = CLASSES[s.t] ?? 'NodeSocketVirtual';
        const link = side === 'in' ? links.findIndex((l) => l.to === n && l.toSocket === s.id) : -1;
        return {
          identifier: s.id, name: s.n, type: socketKind(idname).type, idname, flag: SOCKET.plain | (n.isOn(s) ? 0 : SOCKET.unavailable), limit: side === 'in' ? 1 : SOCKET.manyLinks, in_out: side === 'in' ? SOCKET.input : SOCKET.output,
          default_value: valueOf(w, idname, side === 'in' ? n.inputs.get(s.id) : n.outputValue(s.id)), ...(link >= 0 && { link: linkAt[link] })
        };
      }), places);
    };
    const kind = nodeKind(n.idname);
    const group = n.props.get('node_tree');
    const id = n.props.get('image') ?? group;
    const storage = kind?.struct ? w.fill(w.one(kind.struct), kind.data) : undefined;
    const rec = w.fill(w.one('bNode', { inputs: sockets('in', n.kind.inputs), outputs: sockets('out', n.kind.outputs) }), kind?.own ?? {});
    const flag = (n.select ? NODE.selected : 0) | (n === activeNode ? NODE.active : 0) | (n === activeTexture ? NODE.activeTexture : 0);
    rec.set({ flag: (rec.num('flag') & ~(NODE.selected | NODE.active | NODE.activeTexture)) | flag, name: n.name, label: n.label, idname: n.idname, identifier: i + 1, ui_order: i, location: n.location, id: id instanceof Image || id instanceof NodeGroup ? w.of(id) : 0n });
    if (kind) setProps(storage ? [rec, storage] : [rec], kind.places, n.props);
    if (n.ramp && storage) {
      storage.set({ tot: n.ramp.stops.length, data: n.ramp.stops.map(({ position, color: [r, g, b, a] }) => ({ r, g, b, a, pos: position })) });
      setProps([storage], rnaPlaces('ColorRamp'), [['interpolation', n.ramp.interpolation], ['color_mode', n.ramp.colorMode]]);
    }
    if (storage) rec.set({ storage: w.data([storage]) });
    return rec;
  });
  return w.data('bNodeTree', {
    id: { name: `NT${name}`, flag: EMBEDDED },
    owner_id: w.of(owner),
    nodes: w.list(recs, at),
    links: w.listed('bNodeLink', links.map((l) => ({ fromnode: w.of(l.from), tonode: w.of(l.to), fromsock: socketAt.get(key(l.from, 'out', l.fromSocket)) ?? 0n, tosock: socketAt.get(key(l.to, 'in', l.toSocket)) ?? 0n, flag: LINK_VALID })), linkAt)
  });
}

/** A group of nodes, of which bpy has the inputs alone */
export function writeGroup(w: BlendWriter, g: NodeGroup, id: Fields): Rec {
  const items = g.sockets.map((s) => {
    const idname = CLASSES[s.t] ?? 'NodeSocketFloat';
    return w.data('bNodeTreeInterfaceSocket', { item: { item_type: 1 }, name: w.raw(s.n), socket_type: w.raw(idname), flag: SOCKET.input, identifier: w.raw(s.id), socket_data: valueOf(w, idname, s.d) });
  });
  return w.one('bNodeTree', { id, tree_interface: { root_panel: { items_array: w.pointers(items), items_num: items.length }, next_uid: g.next } });
}

// Reading ----------------------------------------------------------------------------------------------------------

function readValue(socket: Rec): SocketValue | undefined {
  const v = socket.to('default_value');
  if (!v) return undefined;
  if (v.has('value_euler')) return v.nums('value_euler');
  const f = v.struct.fields.get('value');
  if (!f) return undefined;
  if (f.type === 'char' && f.count > 1) return v.text('value');
  if (v.struct.name.endsWith('Vector')) return v.nums('value').slice(0, 3);
  return f.count > 1 ? v.nums('value') : v.struct.name.endsWith('Boolean') ? v.num('value') !== 0 : v.num('value');
}

/** The nodes and links of a tree; left takes the types of nodes bpy does not have */
export function readTree(tree: Rec, idOf: (r: Rec | undefined) => ID | null, left: Set<string>): NodeTree {
  const byRec = new Map<bigint, { node: ShaderNode; sockets: Map<bigint, string> }>();
  const nodes: ShaderNode[] = [];
  const active: Pick<NodeTree, 'activeNode' | 'activeTexture'> = { activeNode: null, activeTexture: null };
  const all = tree.list('nodes');
  const at = addresses(tree, 'nodes', all);
  all.forEach((r, i) => {
    const idname = r.text('idname');
    if (!NODE_TYPES[idname]) {
      left.add(`nodes of the type ${idname}`);
      return;
    }
    const n = new ShaderNode(r.text('name'), idname);
    n.location = [r.num('location'), r.num('location', 1)];
    n.label = r.text('label');
    const flag = r.num('flag');
    n.select = (flag & NODE.selected) !== 0;
    if (flag & NODE.active) active.activeNode = n;
    if (flag & NODE.activeTexture && n.isTexture) active.activeTexture = n;
    const id = idOf(r.id('id'));
    const kind = nodeKind(idname);
    const storage = r.to('storage');
    if (kind) for (const [k, v] of getProps(storage ? [r, storage] : [r], kind.places)) if (n.props.has(k) && v !== undefined) n.props.set(k, v);
    if (id instanceof Image) n.props.set('image', id);
    if (id instanceof NodeGroup && isGroup(n)) n.props.set('node_tree', id);
    if (n.ramp && storage) {
      const props = getProps([storage], rnaPlaces('ColorRamp'));
      n.ramp = {
        stops: Array.from({ length: storage.num('tot') }, (_, k) => storage.inner('data', k)).map((s) => ({ position: s.num('pos'), color: ['r', 'g', 'b', 'a'].map((c) => s.num(c)) })),
        interpolation: String(props.get('interpolation')),
        colorMode: String(props.get('color_mode'))
      };
    }
    const sockets = new Map<bigint, string>();
    for (const [field, values] of [['inputs', n.inputs], ['outputs', n.outputs]] as const) {
      const list = r.list(field);
      const places = addresses(r, field, list);
      list.forEach((s, k) => {
        const name = s.text('identifier');
        sockets.set(places[k] ?? 0n, name);
        const v = readValue(s);
        const known = (field === 'inputs' ? n.kind.inputs : n.kind.outputs).find((x) => x.id === name);
        if (known?.d === undefined || v === undefined) return;
        if (field === 'inputs' || (known.t !== 'SHADER' && !n.kind.inputs.length && JSON.stringify(v) !== JSON.stringify(Array.isArray(known.d) ? known.d.map(Math.fround) : known.d))) values.set(name, v);
      });
    }
    nodes.push(n);
    byRec.set(at[i] ?? 0n, { node: n, sockets });
  });
  const links = tree.list('links').flatMap((l): NodeLink[] => {
    const [from, to] = [byRec.get(l.pointer('fromnode')), byRec.get(l.pointer('tonode'))];
    const [fromSocket, toSocket] = [from?.sockets.get(l.pointer('fromsock')), to?.sockets.get(l.pointer('tosock'))];
    return from && to && fromSocket !== undefined && toSocket !== undefined ? [{ from: from.node, fromSocket, to: to.node, toSocket }] : [];
  });
  return { nodes, links, ...active };
}
/** What pointers to the members of a list hold */
const addresses = (r: Rec, list: string, members: Rec[]): bigint[] => [r.inner(list).pointer('first'), ...members.map((m) => m.pointer('next'))];

export function readGroup(r: Rec, g: NodeGroup): void {
  const face = r.inner('tree_interface');
  g.next = face.num('next_uid');
  g.sockets = face.inner('root_panel').each('items_array').filter((s) => s.has('socket_type') && s.num('flag') & SOCKET.input).map((s) => {
    const idname = s.line('socket_type');
    const value = s.to('socket_data');
    const d = value?.has('value') ? (value.nums('value').length > 1 ? value.nums('value').slice(0, idname.includes('Vector') ? 3 : 4) : value.num('value')) : undefined;
    return { n: s.line('name'), id: s.line('identifier'), t: Object.entries(CLASSES).find(([, c]) => c && idname.startsWith(c))?.[0] ?? 'VALUE', ...(d !== undefined && { d }) };
  });
}
