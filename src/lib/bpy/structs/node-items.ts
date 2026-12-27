// The items a node holds of its own (capture_items, enum_items, repeat_items), and the nodes that begin a zone with the one that ends it
import { missing } from '../rna';
import { BpyError, ShaderNode, type NodeTree, type SocketType } from '../scene';
import { ITEM_KINDS, ITEM_LISTS, itemKind, itemName, linkedName, listFor, newItem, typesOf, type ItemKind, type NodeItem, type NodeItems } from '../node-items';
import { ASSIGN, bool, enumOf, int, pyType, refOf, str } from '../values';
import { itemOf, places, type Method, type Place, type Prop, type Props, type Struct } from './struct';

/** Every type of socket Blender has, in the order it lists them */
const SOCKET_TYPES = ['FLOAT', 'INT', 'BOOLEAN', 'VECTOR', 'RGBA', 'ROTATION', 'MATRIX', 'STRING', 'MENU', 'SHADER', 'OBJECT', 'IMAGE', 'GEOMETRY', 'COLLECTION', 'TEXTURE', 'MATERIAL', 'BUNDLE', 'CLOSURE', 'FONT', 'SCENE', 'TEXT', 'MASK', 'SOUND', 'INT_VECTOR'];

/** Takes the values and links of sockets that nodes have no more */
export function refit(tree: NodeTree, nodes: ReadonlySet<ShaderNode>): void {
  for (const n of nodes) n.fit();
  tree.links = tree.links.filter((l) => !(nodes.has(l.from) && !l.from.kind.outputs.some((s) => s.id === l.fromSocket)) && !(nodes.has(l.to) && !l.to.kind.inputs.some((s) => s.id === l.toSocket)));
}
/** What a change to the items of a node does to it and to the one its zone begins with */
function change(p: Place, o: ShaderNode, run: () => void): void {
  const tree = p.s.blend.trees().find((t) => t.nodes.includes(o));
  const nodes = new Set(tree?.nodes.filter((n) => n === o || n.pair === o));
  const before = [...nodes].map((n) => [n, new Map(n.kind.inputs.map((s) => [s.id, s.t]))] as const);
  run();
  // A socket of another type starts anew
  for (const [n, had] of before) for (const s of n.kind.inputs) if (had.get(s.id) !== s.t) n.inputs.delete(s.id);
  if (tree) refit(tree, nodes);
}

interface Held {
  item: NodeItem;
  kind: ItemKind;
  list: NodeItems;
}
/** The item a reference names: j is the place of its list among all there are */
function held(o: ShaderNode, { i = 0, j = 0 }: { i?: number; j?: number }): Held {
  const name = ITEM_LISTS[j] ?? '';
  const [kind, list] = [itemKind(o.idname, name), o.items?.get(name)];
  const item = list?.all[i];
  if (!kind || !list || !item) throw new BpyError('ReferenceError', `StructRNA of type ${kind?.class ?? 'NodeItem'} has been removed`);
  return { item, kind, list };
}
const only = (has: (k: ItemKind) => boolean, prop: Prop<ShaderNode>): Prop<ShaderNode> => {
  const check = (o: ShaderNode, p: Place) => {
    const { kind } = held(o, p);
    if (!has(kind)) throw missing(kind.class, p.name);
  };
  return { get: (o, p) => (check(o, p), prop.get(o, p)), ...(prop.set && { set: (o, v, p) => (check(o, p), prop.set?.(o, v, p)) }) };
};
const typeProp = (name: string): Prop<ShaderNode> => only((k) => k.type === name, {
  get: (o, p) => { const { item, kind } = held(o, p); return typesOf(kind).get(item.type)?.as; },
  set: (o, v, p) => {
    const { item, kind } = held(o, p);
    const types = [...typesOf(kind)];
    const as = enumOf(v, types.map(([, t]) => t.as), ASSIGN);
    change(p, o, () => (item.type = types.find(([, t]) => t.as === as)?.[0] ?? item.type));
  }
});
/** What an item says besides its name and type */
const said: Props<ShaderNode> = Object.fromEntries([...new Set(ITEM_KINDS.flatMap((k) => Object.keys(k.props ?? {})))].map((k): [string, Prop<ShaderNode>] => [k, only((kind) => kind.props?.[k] !== undefined, {
  get: (o, p) => held(o, p).item.props.get(k),
  set: (o, v, p) => {
    const { item, kind } = held(o, p);
    const { t, of } = kind.props?.[k] ?? { t: '' };
    item.props.set(k, of ? enumOf(v, Object.keys(of), ASSIGN) : t === 'boolean' ? bool(v, p.what, p.float) : str(v, p.what));
  }
})]));

export const NodeItemStruct = {
  type: (o, { i, j }) => held(o, { i, j }).kind.class,
  props: {
    ...said,
    ...Object.fromEntries([...new Set(ITEM_KINDS.flatMap((k) => k.type ?? []))].map((k) => [k, typeProp(k)])),
    name: only((k) => k.apart !== undefined, {
      get: (o, p) => held(o, p).item.name,
      set: (o, v, p) => {
        const { item, kind, list } = held(o, p);
        const was = item.name;
        const name = itemName(kind, list, str(v, p.what), item);
        change(p, o, () => (item.name = name));
        // The menu goes on choosing it
        if (o.idname === 'GeometryNodeMenuSwitch' && o.inputs.get('Menu') === was) o.inputs.set('Menu', name);
      }
    }),
    identifier: only((k) => k.apart === undefined, { get: (o, p) => held(o, p).item.id })
  }
} satisfies Struct<ShaderNode>;

const activate = (o: ShaderNode, kind: ItemKind, i: number): void => {
  if (kind.active) o.props.set(kind.active, i);
};
/** Adds an item at the end of a list of a node */
function addItem(p: Place, o: ShaderNode, kind: ItemKind, list: NodeItems, type: string, wanted: string): void {
  const item = newItem(kind, list.count.next, itemName(kind, list, wanted, undefined, type), type);
  change(p, o, () => {
    list.count.next++;
    list.all.push(item);
  });
  activate(o, kind, list.all.length - 1);
}
/** The socket a link to the empty one of a node with items makes. Nothing: the node takes none of that type */
export function linkedItem(p: Place, node: ShaderNode, side: 'inputs' | 'outputs', empty: SocketType, like: SocketType): string | undefined {
  const owner = node.items ? node : node.pair;
  const to = owner && listFor(owner.idname, owner !== node, side, empty.id, like.t);
  const [kind, list] = to ? [itemKind(owner.idname, to.list), owner.items?.get(to.list)] : [];
  if (!to || !kind || !list) return undefined;
  const had = new Set(node.kind[side].map((s) => s.id));
  addItem(p, owner, kind, list, to.type, linkedName(kind, list, like.n));
  return node.kind[side].find((s) => !had.has(s.id))?.id;
}

/** The lists of items, each of the nodes that have it */
export const itemLists: NonNullable<Struct<ShaderNode>['lists']> = Object.fromEntries(ITEM_LISTS.map((name, j) => [name, (o, p) => {
  const [kind, list] = [itemKind(o.idname, name), o.items?.get(name)];
  if (!kind || !list) return undefined;
  const fn = (op: string) => `${kind.of}.${op}()`;
  return places(p, list.all.length, o, 'NodeItem', {
    item: (i) => p.s.ref(o, 'NodeItem', i, j),
    ...(kind.apart !== undefined && { key: (i) => list.all[i]?.name ?? '' }),
    ops: {
      new: (a) => {
        // The types of a Rasterize Points are given to its items afterwards
        const typed = kind.type !== undefined && kind.type !== 'type';
        const args = [...(typed ? ['socket_type'] : []), ...(kind.apart === undefined ? [] : ['name'])];
        const missed = args.find((_, i) => a[i] === undefined);
        if (missed) throw new BpyError('TypeError', `${fn('new')}: required parameter "${missed}" not specified`);
        const what = (i: number) => `${fn('new')}: error with argument ${i + 1}, "${args[i]}" - `;
        const type = typed ? enumOf(a[0], SOCKET_TYPES, what(0)) : ([...typesOf(kind).keys()][0] ?? '');
        if (typed && !typesOf(kind).has(type)) throw new BpyError('RuntimeError', 'Error: Unable to create item with this socket type');
        const n = args.length - 1;
        const name = n < 0 ? '' : a[n];
        if (typeof name !== 'string') throw new BpyError('TypeError', `${what(n)} Function.name expected a string type, not ${pyType(name)}`);
        addItem(p, o, kind, list, type, name);
        return p.s.ref(o, 'NodeItem', list.all.length - 1, j);
      },
      remove: (_a, raw) => {
        const i = itemOf(raw[0], 'NodeItem');
        const mine = p.s.arg(raw[0]) === o && refOf(raw[0])?.j === j;
        const item = mine ? list.all[i] : undefined;
        if (!item) throw new BpyError('RuntimeError', 'Error: Unable to locate item in node');
        change(p, o, () => void list.all.splice(i, 1));
        const now = kind.active ? o.props.get(kind.active) : undefined;
        if (typeof now === 'number') activate(o, kind, Math.max(0, Math.min(now, list.all.length - 1)));
        // A menu whose choice is gone has none
        if (o.idname === 'GeometryNodeMenuSwitch' && o.inputs.get('Menu') === item.name) o.inputs.set('Menu', '');
      },
      clear: () => {
        change(p, o, () => (list.all = []));
        activate(o, kind, 0);
        if (o.idname === 'GeometryNodeMenuSwitch') o.inputs.set('Menu', '');
      },
      move: (a) => {
        const [from, to] = [int(a[0], `${fn('move')}: from_index`), int(a[1], `${fn('move')}: to_index`)];
        const n = list.all.length;
        if (from < 0 || from >= n || to < 0 || to >= n) return;
        list.all.splice(to, 0, ...list.all.splice(from, 1));
      }
    }
  });
}]));

/** What a node that begins a zone says of the one that ends it */
export const zones = {
  props: {
    paired_output: {
      get: (o, p) => {
        if (!o.end) throw missing(o.idname, 'paired_output');
        return o.pair ? p.s.ref(o.pair, 'ShaderNode') : null;
      }
    }
  } satisfies Props<ShaderNode>,
  methods: {
    pair_with_output: (o, [given], kw, p) => {
      if (!o.end) throw missing(o.idname, 'pair_with_output');
      const fn = `${o.idname}.pair_with_output()`;
      const v = given === undefined ? kw.output_node : given;
      if (v === undefined) throw new BpyError('TypeError', `${fn}: required parameter "output_node" not specified`);
      if (!(v instanceof ShaderNode)) throw new BpyError('TypeError', `${fn}: error with argument 1, "output_node" -  Function.output_node expected a NodeInternal type, not ${pyType(v)}`);
      const tree = p.s.blend.trees().find((t) => t.nodes.includes(o));
      if (v.idname !== o.end || !tree?.nodes.includes(v)) throw new BpyError('RuntimeError', `Error: Cannot pair zone input node ${o.name} with ${v.name} because it does not have the same zone type`);
      const other = tree.nodes.find((n) => n !== o && n.pair === v);
      if (other) throw new BpyError('RuntimeError', `Error: The output node ${v.name} is already paired with ${other.name}`);
      o.pair = v;
      refit(tree, new Set([o]));
      return true;
    }
  } satisfies Record<string, Method<ShaderNode>>
};
