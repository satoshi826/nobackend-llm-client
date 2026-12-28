// Materials: their nodes, sockets and color ramps, with the images and textures
import { channelsOf, encodePicture, floatsOf, jpegQuality, readImage } from '../image-file';
import { at, f32, f32v } from '../math';
import { missing, titled } from '../rna';
import { writeExr } from '../pictures/write-exr';
import { BpyError, Collection, COLORSPACES, copyInto, ID, Image, leadsTo, linkedInput, Material, NODE_TYPES, NodeGroup, nodesOf, numbered, Obj, outputIn, ShaderNode, socketClass, unsupported, VectorFont, type GroupPanel, type GroupSocket, type NodeLink, type NodeTree, type RampStop, type SocketType, type SocketValue, toByte, type Surfaced, type Texture, type World } from '../scene';
import { menuAt, menuOf, nameIn, onward, type Menu } from '../menus';
import { fillInputs, inputsOf } from '../mod-nodes';
import { textureAt } from '../texture';
import { itemLists, linkedItem, NodeItemStruct, refit, zones } from './node-items';
import { argument, ASSIGN, bool, decimal, enumOf, floats, fromBase64, int, mathValue, num, pointer, pyType, refOf, sequence, str, toBase64, vec3, type Ref } from '../values';
import { always, animationData, choice, color, datablock, fixed, flag, float, ids, integer, itemOf, nothing, objects, ofKind, onlyAs, places, text, movable, type List, type Place, type Prop, type Props, type Struct } from './struct';

const TEXTURES = ['NONE', 'BLEND', 'CLOUDS', 'DISTORTED_NOISE', 'IMAGE', 'MAGIC', 'MARBLE', 'MUSGRAVE', 'NOISE', 'STUCCI', 'VORONOI', 'WOOD'];
export const textureType = (v: unknown, what: string): Texture['type'] => {
  const type = enumOf(v, TEXTURES, what);
  if (type === 'CLOUDS' || type === 'VORONOI') return type;
  throw unsupported(`A ${type} texture`, "Use 'CLOUDS' or 'VORONOI', or move the vertices yourself with mathutils.noise.");
};
const weight = (i: number): Prop<Texture> => ({ get: (o) => o.weights[i], set: (o, v, p) => (o.weights[i] = f32(Math.min(2, Math.max(-2, num(v, p.what))))) });
const textureClass = (o: Texture): string => `${titled(o.type)}Texture`;
const ofTexture = ofKind(textureClass);
/** The materials of a mesh, curve or metaball */
export const materials = (p: Place, o: Surfaced, ops: List['ops'] = {}): List =>
  ids(p, o.materials, {
    append: (a) => void o.materials.push(a[0] === null ? null : argument(a[0], Material, 'Material', 'IDMaterials.append()', 'material')),
    clear: () => {
      o.materials = [];
    },
    ...ops
  });
const socketRef = (p: Place, v: unknown): { node: ShaderNode; i: number; output: boolean } => {
  const r = refOf(v);
  const node = r?.t === 'NodeSocket' ? p.s.arg(v) : undefined;
  if (!r || !(node instanceof ShaderNode)) throw new BpyError('TypeError', 'NodeLinks.new(): error with argument 1, "input" - Function.input expected a NodeSocket type');
  return { node, i: r.i ?? 0, output: r.j === 1 };
};
const socket = (o: ShaderNode, { i = 0, j }: Pick<Ref, 'i' | 'j'>): SocketType | undefined => (j === 1 ? o.kind.outputs : o.kind.inputs)[i];
/** Nodes whose sockets are not found by their identifiers */
const BY_NAME = new Set(['ShaderNodeMix', 'ShaderNodeMapRange']);
const sockets = (p: Place, o: ShaderNode, list: SocketType[], j: number): List => ({ size: list.length, item: (i) => p.s.ref(o, 'NodeSocket', i, j), key: (i) => list[i]?.n ?? '', alias: (i) => (BY_NAME.has(o.idname) ? undefined : list[i]?.id), on: (i) => !!list[i] && o.isOn(list[i]) });
/** What has the tree a node is in */
const treeOf = (p: Place, n: ShaderNode): Material | World | NodeGroup | undefined => p.s.blend.trees().find((m) => m.nodes.includes(n));
/** The tree a node is in, as Python has it: a group, or the one of a material or world */
const treeData: Prop<ShaderNode> = {
  get: (o, p) => {
    const t = treeOf(p, o);
    return t instanceof NodeGroup ? p.s.id(t) : t ? p.s.ref(t, 'NodeTree') : null;
  }
};
const isLinked = (p: Place, n: ShaderNode, id: string, output: boolean): boolean => {
  const t = treeOf(p, n);
  return !!t && (output ? t.links.some((l) => l.from === n && l.fromSocket === id) : linkedInput(t, n, id));
};

const socketType = (k: SocketType | undefined): string => (k ? socketClass(k) : 'NodeSocket');
/** Its class without what a unit or a range adds to it */
const plainType = (k: Pick<SocketType, 't'>): string => socketClass({ t: k.t });

/** What a socket of an ID takes */
const POINTED = { OBJECT: Obj, MATERIAL: Material, IMAGE: Image, COLLECTION: Collection, FONT: VectorFont };
/** The number of a choice given by its name */
const choiceOf = (menu: Menu = new Map(), v: unknown): number => menu.get(enumOf(v, [...menu.keys()], ASSIGN)) ?? 0;
/** A value given to a socket, as the one it had is */
export const socketValue = (k: SocketType, old: SocketValue, v: unknown, p: Place, menu?: Menu): SocketValue => {
  if (old === null || old instanceof ID) {
    const [, kind] = Object.entries(POINTED).find(([t]) => t === k.t) ?? [];
    if (!kind) throw unsupported(`A value of a socket of the type ${plainType(k)}`, 'Leave it as it is.');
    return pointer<ID>(v, kind, k.t === 'FONT' ? 'VectorFont' : titled(k.t), p.what);
  }
  if (k.t === 'MENU') return choiceOf(menu, v);
  return Array.isArray(old) ? floats(v, old.length, ASSIGN).map((x) => (k.t === 'RGBA' ? Math.max(0, x) : x)) : typeof old === 'boolean' ? bool(v, p.what, p.float) : typeof old === 'string' ? str(v, p.what) : k.t === 'INT' ? int(v, p.what, p.float) : f32(num(v, p.what));
};
/** A socket's value as Python has it */
export const shownValue = (k: SocketType, v: SocketValue, p: Place, menu?: Menu): unknown =>
  v === null || v instanceof ID ? p.s.id(v) : Array.isArray(v) ? p.bound(k.t === 'ROTATION' ? 'Euler' : v.length === 3 && k.t !== 'RGBA' ? 'Vector' : 'Floats', v) : k.t === 'INT' ? v : k.t === 'MENU' ? nameIn(menu, v) : typeof v === 'number' ? decimal(v) : v;

/** A number kept between the least and the most a setting takes */
const within = ({ min = -Infinity, max = Infinity }: { min?: number; max?: number }, v: number): number => Math.min(max, Math.max(min, v));

/** A setting of a node with several numbers, or several of its choices */
const several = (p: { t: string; items?: string[] }, n: number, v: unknown, what: string): unknown[] => {
  if (p.t === 'enum') {
    if (!Array.isArray(v)) throw new BpyError('TypeError', `${ASSIGN}, ${what.slice(ASSIGN.length + 1)} expected a set, not a ${pyType(v)}`);
    const chosen = v.map((x) => enumOf(x, p.items ?? [], ASSIGN));
    return (p.items ?? []).filter((x) => chosen.includes(x));
  }
  if (p.t !== 'int') return floats(v, n, ASSIGN);
  return sequence(v, n, ASSIGN).map((x) => {
    if (!Number.isInteger(x)) throw new BpyError('TypeError', `${ASSIGN} expected sequence items of type int, not ${pyType(x)}`);
    return int(x, what);
  });
};

/** The settings of every node type (shader-nodes.json): each node answers those of its own type */
const nodeSettings: Props<ShaderNode> = Object.fromEntries(
  [...new Set(Object.values(NODE_TYPES).flatMap((k) => Object.keys(k?.props ?? {})))].map((k): [string, Prop<ShaderNode>] => [
    k,
    {
      get: (o, p) => {
        if (!o.props.has(k)) throw missing(o.idname, k);
        const v = o.props.get(k);
        const t = o.kind.props[k]?.t;
        if (t === 'menu') return nameIn(menuGiven(p, o), v);
        if (Array.isArray(v)) return t === 'enum' ? v : p.bound(t === 'int' ? 'Array' : k === 'rotation_euler' ? 'Euler' : 'Floats', v.map(Number));
        return v instanceof ID ? p.s.id(v) : typeof v === 'number' ? (t === 'int' ? v : decimal(v)) : typeof v === 'string' || typeof v === 'boolean' ? v : null;
      },
      set: (o, v, place) => {
        const { what } = place;
        const p = o.kind.props[k];
        if (!p) throw missing(o.idname, k);
        const before = o.kind.inputs;
        const kind = { image: Image, material: Material, object: Obj, collection: Collection, font: VectorFont }[p.t];
        o.props.set(k, Array.isArray(p.d) ? several(p, p.d.length, v, what) : p.t === 'menu' ? choiceOf(menuGiven(place, o), v) : p.t === 'enum' ? enumOf(v, p.items ?? [], ASSIGN) : p.t === 'string' ? str(v, what) : kind ? pointer<ID>(v, kind, p.t === 'font' ? 'VectorFont' : titled(p.t), what) : p.t === 'boolean' ? bool(v, what) : p.t === 'int' ? within(p, int(v, what)) : within(p, f32(num(v, what))));
        // A setting that gives the node other sockets: those that are new start from their own values, as in Blender
        if (o.kind.forms) {
          for (const s of o.kind.inputs) if (!before.some((b) => b.id === s.id && b.t === s.t)) o.inputs.delete(s.id);
          o.fit();
        }
      }
    }
  ])
);

/** Blender keeps a color ramp's stops in order of position */
const sortStops = (stops: RampStop[]) => stops.sort((a, b) => a.position - b.position);

/** The color a ramp gives at a position, as a new stop there takes it */
function rampColor(stops: RampStop[], p: number): number[] {
  const after = stops.findIndex((x) => x.position >= p);
  const b = stops[after];
  const a = stops[after - 1];
  if (!b) return [...(stops.at(-1)?.color ?? [0, 0, 0, 1])];
  if (!a || b.position === a.position) return [...b.color];
  const t = (p - a.position) / (b.position - a.position);
  return a.color.map((c, k) => f32(c + ((b.color[k] ?? 0) - c) * t));
}

/** What a new socket of a group holds, by its class: those of every group, those of shader nodes', and those of geometry nodes' */
const GROUP_SOCKETS: Record<string, Pick<SocketType, 't' | 'd'> & { only?: string }> = {
  NodeSocketFloat: { t: 'VALUE', d: 0 },
  NodeSocketInt: { t: 'INT', d: 0 },
  NodeSocketBool: { t: 'BOOLEAN', d: false },
  NodeSocketVector: { t: 'VECTOR', d: [0, 0, 0] },
  NodeSocketColor: { t: 'RGBA', d: [0, 0, 0, 1] },
  NodeSocketString: { t: 'STRING', d: '' },
  NodeSocketMenu: { t: 'MENU', d: -1 },
  NodeSocketBundle: { t: 'BUNDLE' },
  NodeSocketClosure: { t: 'CLOSURE' },
  NodeSocketShader: { t: 'SHADER', only: 'ShaderNodeTree' },
  ...Object.fromEntries((['ROTATION', 'MATRIX', 'GEOMETRY', 'OBJECT', 'COLLECTION', 'IMAGE', 'MATERIAL', 'FONT', 'SOUND'] as const).map((t) => [socketClass({ t }), { t, only: 'GeometryNodeTree', ...(t === 'ROTATION' ? { d: [0, 0, 0] } : t !== 'MATRIX' && t !== 'GEOMETRY' && { d: null }) }]))
};
const socketsOf = (g: NodeGroup): string[] => Object.entries(GROUP_SOCKETS).flatMap(([k, { only }]) => (only === undefined || only === g.idname ? [k] : []));
/** The kinds of a socket that hold a number in a unit or a range: Blender's name of each is in the name of the class */
const SUBTYPES: Record<string, string[] | undefined> = {
  VALUE: ['NONE', 'PIXEL', 'PERCENTAGE', 'FACTOR', 'MASS', 'ANGLE', 'TIME', 'TIME_ABSOLUTE', 'DISTANCE', 'WAVELENGTH', 'COLOR_TEMPERATURE', 'FREQUENCY'],
  INT: ['NONE', 'PIXEL', 'PERCENTAGE', 'FACTOR'],
  VECTOR: ['NONE', 'PERCENTAGE', 'FACTOR', 'TRANSLATION', 'DIRECTION', 'VELOCITY', 'ACCELERATION', 'EULER', 'XYZ'],
  STRING: ['NONE', 'FILE_PATH']
};
const camel = (x: string): string => (x === 'XYZ' ? x : x.split('_').map(titled).join(''));
const subtypeOf = (k: SocketType): string => SUBTYPES[k.t]?.find((x) => x !== 'NONE' && socketClass(k).replace(/\dD$/, '') === plainType(k) + camel(x)) ?? 'NONE';
const sizeOf = (k: SocketType): number => (Array.isArray(k.d) ? k.d.length : 0);
/** Gives a group's socket the class of a unit and a number of dimensions */
function reclass(s: GroupSocket, subtype: string, size: number): void {
  const name = plainType(s) + (subtype === 'NONE' ? '' : camel(subtype)) + (s.t === 'VECTOR' && size !== 3 ? `${size}D` : '');
  if (name === plainType(s)) delete s.c;
  else s.c = name;
}
const groupOf = (p: Place, x: GroupSocket | GroupPanel): NodeGroup | undefined => p.s.blend.node_groups.find((g) => g.items().includes(x));
const faceRef = (p: Place, x: GroupSocket | GroupPanel) => ('t' in x ? p.s.ref(x, 'NodeTreeInterfaceSocket') : p.s.ref(x, 'NodeTreeInterfacePanel'));
const faceList = (p: Place, items: (GroupSocket | GroupPanel)[]): List => ({
  size: items.length,
  item: (i) => {
    const x = items[i];
    return x && faceRef(p, x);
  },
  key: (i) => {
    const x = items[i];
    return x ? ('t' in x ? x.n : x.name) : '';
  }
});
const modifiersOf = (p: Place, g: NodeGroup) => p.s.blend.objects.flatMap((o) => o.modifiers.filter((m) => m.settings.get('node_group') === g));
/** Gives what shows a group the sockets it has now */
function fit(p: Place, g: NodeGroup): void {
  p.s.blend.fit(g);
  for (const { settings } of modifiersOf(p, g)) fillInputs(settings);
}
/** After a socket got another type, what shows it starts with its value again */
function restart(p: Place, s: GroupSocket): void {
  const g = groupOf(p, s);
  if (!g) return;
  for (const t of p.s.blend.trees()) for (const n of t.nodes) if (n.props.get('node_tree') === g || n.group === g) for (const values of [n.inputs, n.outputs]) values.delete(s.id);
  // A number stays one
  for (const { settings } of modifiersOf(p, g)) {
    const inputs = inputsOf(settings);
    const v = inputs.get(s.id);
    if (typeof v === 'number' && typeof s.d === 'number') inputs.set(s.id, s.t === 'VALUE' ? v : Math.trunc(v));
    else inputs.delete(s.id);
    settings.set('inputs', inputs);
  }
  fit(p, g);
}
/** An item of a group's interface that one of its functions is given */
function faceItem(g: NodeGroup, v: unknown, fn: string, arg = 'item', n = 1): GroupSocket | GroupPanel {
  const item = g.items().find((x) => x === v);
  if (item) return item;
  throw new BpyError('TypeError', `NodeTreeInterface.${fn}(): error with argument ${n}, "${arg}" -  Function.${arg} ${v === null ? "does not support a 'None' assignment NodeTreeInterfaceItem type" : `expected a NodeTreeInterfaceItem type, not ${pyType(v)}`}`);
}
const panelItem = (g: NodeGroup, v: unknown, fn: string): GroupPanel | undefined => {
  if (v === null || v === undefined) return undefined;
  const item = faceItem(g, v, fn, 'parent', 2);
  if ('t' in item) throw new BpyError('TypeError', `NodeTreeInterface.${fn}(): error with argument 2, "parent" -  Function.parent expected a NodeTreeInterfacePanel type, not ${pyType(v)}`);
  return item;
};
/** Puts an item at a place among those its panel holds */
function place(g: NodeGroup, x: GroupSocket | GroupPanel, panel: number | undefined, to: number): void {
  // Before the item that is there now
  const was = x.panel === panel ? g.itemsIn(panel).indexOf(x) : Infinity;
  if (panel === undefined) delete x.panel;
  else x.panel = panel;
  const others = g.itemsIn(panel).filter((y) => y !== x);
  others.splice(Math.max(0, to > was ? to - 1 : to), 0, x);
  const move = <T extends object>(list: T[]): T[] => [...list.filter((y) => !others.some((z) => z === y)), ...others.flatMap((y) => list.filter((z) => z === y))];
  g.sockets = move(g.sockets);
  g.panels = move(g.panels);
  g.arrange();
}
/** Takes an item out, or a panel with all it holds */
function takeOut(g: NodeGroup, x: GroupSocket | GroupPanel): void {
  const gone = new Set<unknown>([x, ...('t' in x ? [] : g.items(x.id))]);
  g.sockets = g.sockets.filter((y) => !gone.has(y));
  g.panels = g.panels.filter((y) => !gone.has(y));
}
const NEW_SOCKET = (arg: string): string => `NodeTreeInterface.new_socket(): error with keyword argument "${arg}" - `;
/** The choices of a menu: of a node, or of what a group is given */
const menuFor = (p: Place, n: ShaderNode, { t, id }: Pick<SocketType, 't' | 'id'>, output = p.j === 1): Menu | undefined => {
  const tree = t === 'MENU' ? treeOf(p, n) : undefined;
  if (output && n.group && n.idname === 'NodeGroupInput') return menuOf(n.group, id);
  return tree && (output ? onward(tree, n, id) : menuAt(tree, n, id));
};
/** Those of an Input Menu node */
const menuGiven = (p: Place, n: ShaderNode): Menu | undefined => menuFor(p, n, { t: 'MENU', id: 'Menu' }, true);
const menuIn = (p: Place, s: GroupSocket): Menu | undefined => {
  const group = s.t === 'MENU' ? groupOf(p, s) : undefined;
  return group && menuOf(group, s.id, s.out);
};
/** What every item of a group's interface has */
const faceProps: Props<GroupSocket | GroupPanel> = {
  id_data: { get: (x, p) => p.s.id(groupOf(p, x) ?? null) },
  index: { get: (x, p) => groupOf(p, x)?.items().indexOf(x) ?? -1 },
  position: { get: (x, p) => groupOf(p, x)?.itemsIn(x.panel).indexOf(x) ?? -1 },
  parent: { get: (x, p) => { const parent = groupOf(p, x)?.panels.find((y) => y.id === x.panel); return parent ? faceRef(p, parent) : null; } }
};
/** What is kept of a socket of a group besides its value: Blender's names, and what each is when nobody said */
const kept = (k: string, start: unknown, check: (v: unknown, p: Place) => unknown): Prop<GroupSocket> => ({ get: (o) => o.props.get(k) ?? start, set: (o, v, p) => void o.props.set(k, check(v, p)) });
const isKept = (v: unknown, p: Place) => bool(v, p.what, p.float);
const ofGeometry = (prop: Prop<NodeGroup>): Prop<NodeGroup> => ({
  get: (o, p) => {
    if (o.idname !== 'GeometryNodeTree') throw missing(o.idname, p.name);
    return prop.get(o, p);
  },
  set: (o, v, p) => {
    if (o.idname !== 'GeometryNodeTree') throw missing(o.idname, p.name);
    prop.set?.(o, v, p);
  }
});
const line = (v: unknown, p: Place) => str(v, p.what);
const limit = (k: 'min_value' | 'max_value', sign: number): Prop<GroupSocket> => ({
  get: (o) => {
    if (o.t !== 'VALUE' && o.t !== 'INT' && o.t !== 'VECTOR') throw missing(`NodeTreeInterfaceSocket${plainType(o).slice(10)}`, k);
    const v = o.props.get(k);
    return typeof v === 'number' ? (o.t === 'INT' ? v : decimal(v)) : o.t === 'INT' ? (sign < 0 ? -0x80000000 : 0x7fffffff) : sign * 3.4028234663852886e38;
  },
  set: (o, v, p) => void o.props.set(k, o.t === 'INT' ? int(v, p.what, p.float) : f32(num(v, p.what)))
});

/** Makes the reroutes after a node, one after the other, what goes into them */
function passOn(t: NodeTree, from: ShaderNode, met = new Set([from])): void {
  for (const l of t.links) {
    if (l.from !== from || l.to.idname !== 'NodeReroute' || met.has(l.to)) continue;
    met.add(l.to);
    const out = from.kind.outputs.find((s) => s.id === l.fromSocket);
    if (!out || out.t === 'CUSTOM') continue;
    l.to.carry(out);
    passOn(t, l.to, met);
  }
}
/** The place of a node in the whole tree: its own is told from the frame it is in */
const placeOf = (n: ShaderNode): [number, number] => {
  const [x, y] = n.parent ? placeOf(n.parent) : [0, 0];
  return [n.location[0] + x, n.location[1] + y];
};
/** Puts a node in a frame, or in none, where it stands */
function frame(n: ShaderNode, parent: ShaderNode | undefined): void {
  const [x, y] = placeOf(n);
  const [px, py] = parent ? placeOf(parent) : [0, 0];
  n.parent = parent;
  n.location = [f32(x - px), f32(y - py)];
}
/** Adds a socket to a group, which what shows the group has when it is fitted */
function newSocket(g: NodeGroup, n: string, type: string, out: boolean): GroupSocket {
  const { t, d } = GROUP_SOCKETS[type] ?? { t: 'VALUE' };
  const made: GroupSocket = { n, id: `Socket_${g.next++}`, t, ...(d !== undefined && { d: Array.isArray(d) ? [...d] : d }), out, props: new Map() };
  g.sockets.push(made);
  return made;
}
/** The socket a link to the empty one of a Group Input or a Group Output makes */
function extended(p: Place, g: NodeGroup, like: SocketType, out: boolean, value?: SocketValue): string {
  const made = newSocket(g, like.n, plainType(like), out);
  if (value !== undefined) made.d = Array.isArray(value) ? [...value] : value;
  g.arrange();
  fit(p, g);
  return made.id;
}

const treeLists: NonNullable<Struct<Material | World | NodeGroup>['lists']> = {
  nodes: (o, p) => {
    const ref = (n: ShaderNode) => p.s.ref(n, 'ShaderNode');
    return objects(o.nodes, ref, (n) => n.name, {
      new: (a) => {
        const asked = str(a[0], 'type');
        // The name it had before Blender 4
        const type = asked === 'ShaderNodeBsdfGlossy' ? 'ShaderNodeBsdfAnisotropic' : asked;
        const geometry = o instanceof NodeGroup && o.idname === 'GeometryNodeTree';
        if (type.startsWith('GeometryNode') && !geometry) throw new BpyError('RuntimeError', `Error: Cannot add node of type ${type} to node tree '${o.name}'\n  Not a geometry node tree`);
        const kind = NODE_TYPES[type];
        if (!kind) throw new BpyError('RuntimeError', `Error: Node type ${type} undefined`);
        const n = new ShaderNode(numbered(kind.name, (x) => o.nodes.some((y) => y.name === x)), type);
        if (o instanceof NodeGroup) {
          n.group = o;
          n.fillInputs();
        }
        // Only a new node's own: a font socket of a group or of a Switch starts with none
        if (type === 'GeometryNodeStringToCurves') n.inputs.set('Font', p.s.blend.plainFont());
        if (type === 'GeometryNodeInputFont') n.props.set('font', p.s.blend.plainFont());
        o.nodes.push(n);
        return ref(n);
      },
      active: () => (o.activeNode && o.nodes.includes(o.activeNode) ? ref(o.activeNode) : null),
      set: (a) => {
        const node = a[1];
        if (node !== null && !(node instanceof ShaderNode)) throw new BpyError('TypeError', `${ASSIGN} Nodes.active expected a Node type, not ${pyType(node)}`);
        if (node && !o.nodes.includes(node)) throw new BpyError('RuntimeError', `Error: Node '${node.name}' not found in node tree`);
        o.activeNode = node;
        if (node) node.select = true;
        if (node?.isTexture) o.activeTexture = node;
      },
      remove: (a) => {
        const n = a[0];
        if (!o.nodes.some((x) => x === n)) throw new BpyError('RuntimeError', 'Error: Unable to locate node in node tree');
        o.nodes = o.nodes.filter((x) => x !== n);
        o.links = o.links.filter((l) => l.from !== n && l.to !== n);
        for (const x of o.nodes) if (x.parent === n) frame(x, undefined);
        const begin = o.nodes.find((x) => x.pair === n);
        if (begin) {
          begin.pair = undefined;
          refit(o, new Set([begin]));
        }
      },
      clear: () => {
        o.nodes = [];
        o.links = [];
      }
    });
  },
  links: (o, p) => {
    const ref = (l: NodeLink) => p.s.ref(l, 'NodeLink');
    return objects(o.links, ref, undefined, {
      new: (args, raw) => {
        const [a, b] = [socketRef(p, raw[0]), socketRef(p, raw[1])];
        // Either order works, as in Blender: the output feeds the input
        const [from, to] = a.output ? [a, b] : [b, a];
        if (!from.output || to.output || !o.nodes.includes(from.node) || !o.nodes.includes(to.node)) throw new BpyError('RuntimeError', 'Error: Same input/output direction of sockets');
        const [source, target] = [from.node.kind.outputs[from.i], to.node.kind.inputs[to.i]];
        if (!source || !target) throw new BpyError('RuntimeError', 'Error: Same input/output direction of sockets');
        const link: NodeLink = { from: from.node, fromSocket: source.id, to: to.node, toSocket: target.id };
        if (args[3] === true && (source.t === 'CUSTOM') !== (target.t === 'CUSTOM')) {
          const [node, side, empty, like] = source.t === 'CUSTOM' ? [from.node, 'outputs' as const, source, target] : [to.node, 'inputs' as const, target, source];
          let id: string | undefined = empty.id;
          if (node.items || node.pair) id = linkedItem(p, node, side, empty, like);
          else if (o instanceof NodeGroup && node.idname.startsWith('NodeGroup')) id = extended(p, o, like, side === 'inputs', side === 'outputs' ? to.node.inputs.get(target.id) : from.node.outputValue(source.id));
          if (id === undefined) return null;
          link[side === 'outputs' ? 'fromSocket' : 'toSocket'] = id;
        }
        // An input takes one link, unless it is one for many: a new one replaces it
        o.links = [...o.links.filter((l) => !(l.to === link.to && l.toSocket === link.toSocket && (!target.many || (l.from === link.from && l.fromSocket === link.fromSocket)))), link];
        if (source.t !== 'CUSTOM') {
          if (link.to.idname === 'NodeReroute') passOn(o, link.from);
          // One with nothing before it is what comes after it
          else if (link.from.idname === 'NodeReroute' && target.t !== 'CUSTOM' && !o.links.some((l) => l.to === link.from)) link.from.carry(target);
        }
        return ref(link);
      },
      remove: (a) => {
        o.links = o.links.filter((x) => x !== a[0]);
      },
      clear: () => {
        o.links = [];
      }
    });
  }
};

export const materialStructs = {
  Material: movable<Material>((b, name) => b.newMaterial(name), {
    props: {
      use_nodes: fixed(true, bool),
      node_tree: { get: (o, p) => p.s.ref(o, 'NodeTree') },
      diffuse_color: color('diffuseColor', 4),
      metallic: float('metallic', 0, 1),
      roughness: float('roughness', 0, 1),
      use_backface_culling: flag('useBackfaceCulling'),
      // Kept by Blender for old scripts: another way to say surface_render_method
      blend_method: {
        get: (o) => (o.surfaceRenderMethod === 'BLENDED' ? 'BLEND' : 'HASHED'),
        set: (o, v) => (o.surfaceRenderMethod = enumOf(v, ['OPAQUE', 'CLIP', 'HASHED', 'BLEND'], ASSIGN) === 'BLEND' ? 'BLENDED' : 'DITHERED')
      },
      surface_render_method: choice('surfaceRenderMethod', ['DITHERED', 'BLENDED'])
    }
  }),

  NodeTree: {
    type: () => 'ShaderNodeTree',
    props: { name: { get: (o) => o.nodesName }, id_type: always('NODETREE'), type: always('SHADER'), animation_data: { get: (o, p) => animationData.prop.get(nodesOf(o), p) } },
    methods: {
      animation_data_create: (o, a, kw, p) => animationData.methods.animation_data_create(nodesOf(o), a, kw, p),
      animation_data_clear: (o) => {
        o.nodeAnimation = null;
      }
    },
    lists: treeLists
  } satisfies Struct<Material | World>,

  NodeGroup: movable<NodeGroup>((b, name) => b.newNodeGroup(name), {
    type: (o) => o.idname,
    props: {
      type: { get: (o) => (o.idname === 'GeometryNodeTree' ? 'GEOMETRY' : 'SHADER') },
      bl_idname: { get: (o) => o.idname },
      is_modifier: ofGeometry(flag('isModifier')),
      is_tool: ofGeometry(flag('isTool')),
      interface: { get: (o, p) => p.s.ref(o, 'NodeTreeInterface') }
    },
    lists: treeLists
  }),

  NodeTreeInterface: {
    props: { id_data: { get: (o, p) => p.s.id(o) } },
    methods: {
      new_socket: (o, a, kw, p) => {
        const asked = a[0] ?? kw.name;
        if (asked === undefined) throw new BpyError('TypeError', 'NodeTreeInterface.new_socket(): required parameter "name" not specified');
        const out = enumOf(kw.in_out ?? 'INPUT', ['INPUT', 'OUTPUT'], NEW_SOCKET('in_out')) === 'OUTPUT';
        const made = newSocket(o, str(asked, 'name'), enumOf(kw.socket_type ?? 'NodeSocketFloat', socketsOf(o), NEW_SOCKET('socket_type')), out);
        const description = kw.description === undefined ? '' : str(kw.description, 'description');
        if (description) made.props.set('description', description);
        const parent = panelItem(o, kw.parent, 'new_socket');
        if (parent) made.panel = parent.id;
        o.arrange();
        fit(p, o);
        return faceRef(p, made);
      },
      new_panel: (o, a, kw, p) => {
        const asked = a[0] ?? kw.name;
        if (asked === undefined) throw new BpyError('TypeError', 'NodeTreeInterface.new_panel(): required parameter "name" not specified');
        const panel: GroupPanel = { id: o.next++, name: str(asked, 'name'), description: kw.description === undefined ? '' : str(kw.description, 'description'), closed: kw.default_closed === true };
        o.panels.push(panel);
        o.arrange();
        return faceRef(p, panel);
      },
      copy: (o, a, _kw, p) => {
        const item = faceItem(o, a[0], 'copy');
        if (!('t' in item)) throw unsupported('NodeTreeInterface.copy() of a panel', 'Copy what it holds, one after the other.');
        const { props, ...rest } = item;
        const copy: GroupSocket = { ...rest, id: `Socket_${o.next++}`, props: new Map(props) };
        o.sockets.splice(o.sockets.indexOf(item) + 1, 0, copy);
        o.arrange();
        fit(p, o);
        return faceRef(p, copy);
      },
      remove: (o, a, kw, p) => {
        const item = faceItem(o, a[0] ?? kw.item ?? null, 'remove');
        if (!('t' in item) && kw.move_content_to_parent !== false) for (const x of o.itemsIn(item.id)) x.panel = item.panel;
        takeOut(o, item);
        o.arrange();
        fit(p, o);
      },
      move: (o, a, kw, p) => {
        const item = faceItem(o, a[0], 'move');
        place(o, item, item.panel, int(a[1] ?? kw.to_position, 'to_position'));
        fit(p, o);
      },
      move_to_parent: (o, a, kw, p) => {
        const item = faceItem(o, a[0], 'move_to_parent');
        const parent = panelItem(o, a[1] ?? kw.parent, 'move_to_parent');
        // Nothing happens to a panel put in itself or in one it holds, as in Blender
        if (parent && !('t' in item) && (parent === item || o.items(item.id).includes(parent))) return;
        place(o, item, parent?.id, int(a[2] ?? kw.to_position, 'to_position'));
        fit(p, o);
      },
      clear: (o, _a, _kw, p) => {
        o.sockets = [];
        o.panels = [];
        fit(p, o);
      }
    },
    lists: { items_tree: (o, p) => faceList(p, o.items()) }
  } satisfies Struct<NodeGroup>,

  NodeTreeInterfaceSocket: {
    type: (o) => `NodeTreeInterfaceSocket${plainType(o).slice(10)}`,
    props: {
      ...faceProps,
      name: {
        get: (o) => o.n,
        set: (o, v, p) => (o.n = str(v, p.what))
      },
      identifier: { get: (o) => o.id },
      item_type: always('SOCKET'),
      in_out: { get: (o) => (o.out ? 'OUTPUT' : 'INPUT') },
      socket_type: {
        get: (o) => plainType(o),
        set: (o, v, p) => {
          const g = groupOf(p, o);
          if (!g) return;
          const { t, d } = GROUP_SOCKETS[enumOf(v, socketsOf(g), ASSIGN)] ?? { t: o.t };
          delete o.c;
          Object.assign(o, { t, d: Array.isArray(d) ? [...d] : d });
          restart(p, o);
        }
      },
      bl_socket_idname: { get: (o) => socketClass(o) },
      subtype: {
        get: (o) => {
          if (!SUBTYPES[o.t]) throw missing(`NodeTreeInterfaceSocket${plainType(o).slice(10)}`, 'subtype');
          return subtypeOf(o);
        },
        set: (o, v) => reclass(o, enumOf(v, SUBTYPES[o.t] ?? [], ASSIGN), sizeOf(o))
      },
      dimensions: {
        get: (o) => {
          if (o.t !== 'VECTOR') throw missing(`NodeTreeInterfaceSocket${plainType(o).slice(10)}`, 'dimensions');
          return sizeOf(o);
        },
        set: (o, v, p) => {
          const size = Math.min(4, Math.max(2, int(v, p.what, p.float)));
          const subtype = subtypeOf(o);
          o.d = Array.from({ length: size }, (_, i) => (Array.isArray(o.d) ? (o.d[i] ?? 0) : 0));
          reclass(o, subtype, size);
          restart(p, o);
        }
      },
      default_value: {
        get: (o, p) => {
          if (o.d === undefined) throw missing(`NodeTreeInterfaceSocket${plainType(o).slice(10)}`, p.name);
          // Of one with two numbers Blender shows three
          return shownValue(o, Array.isArray(o.d) && o.d.length === 2 ? [...o.d, 0] : o.d, p, menuIn(p, o));
        },
        set: (o, v, p) => {
          if (o.d === undefined) throw missing(`NodeTreeInterfaceSocket${plainType(o).slice(10)}`, p.name);
          o.d = Array.isArray(o.d) && o.d.length === 2 ? floats(v, 3, ASSIGN).slice(0, 2) : socketValue(o, o.d, v, p, menuIn(p, o));
        }
      },
      // Limits of a slider in Blender's window: a script's own value may pass them
      min_value: limit('min_value', -1),
      max_value: limit('max_value', 1),
      description: kept('description', '', line),
      default_attribute_name: kept('default_attribute_name', '', line),
      hide_value: kept('hide_value', false, isKept),
      hide_in_modifier: kept('hide_in_modifier', false, isKept),
      force_non_field: kept('force_non_field', false, isKept),
      attribute_domain: kept('attribute_domain', 'POINT', (v) => enumOf(v, ['POINT', 'EDGE', 'FACE', 'CORNER', 'CURVE', 'INSTANCE', 'LAYER'], ASSIGN)),
      default_input: kept('default_input', 'VALUE', (v) => enumOf(v, ['VALUE', 'INDEX', 'ID_OR_INDEX', 'NORMAL', 'POSITION', 'INSTANCE_TRANSFORM', 'HANDLE_LEFT', 'HANDLE_RIGHT', 'SCENE_FRAME', 'UNIFORM_IMAGE_COORDINATES', 'SELF_OBJECT'], ASSIGN)),
      structure_type: kept('structure_type', 'AUTO', (v) => enumOf(v, ['AUTO', 'DYNAMIC', 'FIELD', 'GRID', 'LIST', 'SINGLE'], ASSIGN))
    }
  } satisfies Struct<GroupSocket>,

  NodeTreeInterfacePanel: {
    props: {
      ...faceProps,
      name: text('name'),
      description: text('description'),
      default_closed: flag('closed'),
      item_type: always('PANEL')
    },
    lists: { interface_items: (o, p) => faceList(p, groupOf(p, o)?.itemsIn(o.id) ?? []) }
  } satisfies Struct<GroupPanel>,

  ShaderNode: {
    type: (o) => o.idname,
    props: {
      name: { get: (o) => o.name, set: (o, v, p) => (o.name = numbered(str(v, p.what), (n) => treeOf(p, o)?.nodes.some((x) => x !== o && x.name === n) ?? false)) },
      label: text('label'),
      select: flag('select'),
      bl_idname: { get: (o) => o.idname },
      type: { get: (o) => o.kind.type },
      mute: flag('mute'),
      hide: flag('hide'),
      width: { get: (o) => o.width ?? (o.idname === 'NodeFrame' ? 160 : 140), set: (o, v, p) => (o.width = f32(num(v, p.what))) },
      use_custom_color: flag('hasColor'),
      color: { get: (o, p) => p.bound('Color', o.color ?? f32v([0.608, 0.608, 0.608])), set: (o, v) => (o.color = floats(v, 3, ASSIGN).map((x) => Math.min(1, Math.max(0, x)))) },
      parent: {
        get: (o, p) => (o.parent ? p.s.ref(o.parent, 'ShaderNode') : null),
        set: (o, v, p) => {
          if (v !== null && !(v instanceof ShaderNode)) throw new BpyError('TypeError', `${p.what} expected a Node type, not ${pyType(v)}`);
          // What is no frame, or is in this one, is passed over, as in Blender
          for (let x = v; x; x = x.parent ?? null) if (x === o) return;
          if (v === null || (v.idname === 'NodeFrame' && treeOf(p, v) === treeOf(p, o))) frame(o, v ?? undefined);
        }
      },
      location_absolute: {
        get: (o, p) => p.bound('Vector', placeOf(o)),
        set: (o, v) => {
          const a = floats(v, 2, ASSIGN);
          const [x, y] = o.parent ? placeOf(o.parent) : [0, 0];
          o.location = [f32(at(a, 0) - x), f32(at(a, 1) - y)];
        }
      },
      socket_idname: {
        get: (o) => {
          if (o.idname !== 'NodeReroute') throw missing(o.idname, 'socket_idname');
          return socketType(o.kind.inputs[0]);
        },
        set: (o, v, p) => {
          if (o.idname !== 'NodeReroute') throw missing(o.idname, 'socket_idname');
          const made = GROUP_SOCKETS[str(v, p.what)];
          if (!made) throw unsupported(`socket_idname = ${JSON.stringify(v)}`, `Use one of ${Object.keys(GROUP_SOCKETS).join(', ')}.`);
          o.carry({ n: '', id: '', t: made.t, d: made.d });
          const t = treeOf(p, o);
          if (t) passOn(t, o);
        }
      },
      location: {
        get: (o, p) => p.bound('Vector', o.location),
        set: (o, v) => {
          const a = floats(v, 2, ASSIGN);
          o.location = [at(a, 0), at(a, 1)];
        }
      },
      color_ramp: {
        get: (o, p) => {
          if (!o.ramp) throw missing(o.idname, 'color_ramp');
          return p.s.ref(o, 'ColorRamp');
        }
      },
      mapping: {
        get: (o, p) => {
          if (!o.mapping) throw missing(o.idname, 'mapping');
          return p.s.ref(o, 'CurveMapping');
        }
      },
      node_tree: {
        get: (o, p) => {
          const group = o.props.get('node_tree');
          if (group === undefined) throw missing(o.idname, 'node_tree');
          return p.s.id(group instanceof NodeGroup ? group : null);
        },
        set: (o, v, p) => {
          if (!o.props.has('node_tree')) throw missing(o.idname, 'node_tree');
          const group = pointer(v, NodeGroup, 'NodeTree', p.what);
          // One of another kind, or one that shows the group this is in, is not taken: Blender leaves none
          const fits = !group || (group.idname === (o.idname === 'GeometryNodeGroup' ? 'GeometryNodeTree' : 'ShaderNodeTree') && !(o.group && leadsTo(group, o.group)));
          o.props.set('node_tree', fits ? group : null);
          if (group && !fits) p.s.messages.push(`Warning: ${o.name}.node_tree = ... left it with none, as in Blender: "${group.name}" is ${group.idname === 'GeometryNodeTree' && o.idname !== 'GeometryNodeGroup' ? 'a group of geometry nodes' : 'the group it is in, or shows it'}.`);
          const tree = treeOf(p, o);
          if (tree) refit(tree, new Set([o]));
          else o.fit();
        }
      },
      id_data: treeData,
      ...zones.props,
      ...nodeSettings,
      // Of a tree's outputs of a type one is in use: the first, until another is made active
      is_active_output: {
        get: (o, p) => {
          if (!o.props.has('is_active_output')) throw missing(o.idname, 'is_active_output');
          return outputIn(treeOf(p, o)?.nodes ?? [], o.idname) === o;
        },
        set: (o, v, p) => {
          if (!o.props.has('is_active_output')) throw missing(o.idname, 'is_active_output');
          const on = bool(v, p.what);
          if (on) for (const n of treeOf(p, o)?.nodes ?? []) if (n.idname === o.idname) n.props.set('is_active_output', false);
          o.props.set('is_active_output', on);
        }
      }
    },
    methods: zones.methods,
    lists: { ...itemLists, inputs: (o, p) => sockets(p, o, o.kind.inputs, 0), outputs: (o, p) => sockets(p, o, o.kind.outputs, 1) }
  } satisfies Struct<ShaderNode>,

  NodeItem: NodeItemStruct,

  NodeSocket: {
    type: (o, p) => socketType(socket(o, p)),
    props: {
      name: { get: (o, p) => socket(o, p)?.n ?? '' },
      identifier: { get: (o, p) => socket(o, p)?.id ?? '' },
      enabled: {
        get: (o, p) => {
          const k = socket(o, p);
          return k !== undefined && o.isOn(k);
        }
      },
      bl_idname: { get: (o, p) => socketType(socket(o, p)) },
      is_output: { get: (_o, p) => p.j === 1 },
      is_multi_input: { get: (o, p) => socket(o, p)?.many === true },
      links: {
        get: (o, p) => {
          const id = socket(o, p)?.id;
          return (treeOf(p, o)?.links ?? []).filter((l) => (p.j === 1 ? l.from === o && l.fromSocket === id : l.to === o && l.toSocket === id)).map((l) => p.s.ref(l, 'NodeLink'));
        }
      },
      is_linked: { get: (o, p) => isLinked(p, o, socket(o, p)?.id ?? '', p.j === 1) },
      type: { get: (o, p) => socket(o, p)?.t ?? '' },
      node: { get: (o, p) => p.s.ref(o, 'ShaderNode') },
      id_data: treeData,
      default_value: {
        get: (o, p) => {
          const k = socket(o, p);
          if (k?.d === undefined) throw missing(socketType(k), p.name);
          const v = p.j === 1 ? o.outputValue(k.id) : o.inputs.get(k.id);
          if (v === undefined) throw missing(socketType(k), p.name);
          return shownValue(k, v, p, menuFor(p, o, k));
        },
        set: (o, v, p) => {
          const k = socket(o, p);
          if (!k) return;
          const old = p.j === 1 ? o.outputValue(k.id) : o.inputs.get(k.id);
          if (old === undefined) throw missing(socketType(k), p.name);
          (p.j === 1 ? o.outputs : o.inputs).set(k.id, socketValue(k, old, v, p, menuFor(p, o, k)));
        }
      }
    }
  } satisfies Struct<ShaderNode>,

  NodeLink: {
    props: {
      id_data: { get: (o, p) => treeData.get(o.to, p) },
      from_node: { get: (o, p) => p.s.ref(o.from, 'ShaderNode') },
      to_node: { get: (o, p) => p.s.ref(o.to, 'ShaderNode') },
      from_socket: { get: (o, p) => p.s.ref(o.from, 'NodeSocket', o.from.kind.outputs.findIndex((x) => x.id === o.fromSocket), 1) },
      to_socket: { get: (o, p) => p.s.ref(o.to, 'NodeSocket', o.to.kind.inputs.findIndex((x) => x.id === o.toSocket), 0) },
      is_valid: {
        get: (o) => {
          const [from, to] = [o.from.kind.outputs.find((s) => s.id === o.fromSocket)?.t, o.to.kind.inputs.find((s) => s.id === o.toSocket)?.t];
          return ![o.fromSocket, o.toSocket].some((id) => id.startsWith('__extend__')) && (from === 'MENU') === (to === 'MENU');
        }
      },
      is_muted: { get: (o) => o.mute === true, set: (o, v, p) => (o.mute = bool(v, p.what, p.float)) }
    }
  } satisfies Struct<NodeLink>,

  ColorRamp: {
    props: {
      interpolation: {
        get: (o) => o.ramp?.interpolation,
        set: (o, v) => {
          if (o.ramp) o.ramp.interpolation = enumOf(v, ['EASE', 'CARDINAL', 'LINEAR', 'B_SPLINE', 'CONSTANT'], ASSIGN);
        }
      },
      color_mode: {
        get: (o) => o.ramp?.colorMode,
        set: (o, v) => {
          if (o.ramp) o.ramp.colorMode = enumOf(v, ['RGB', 'HSV', 'HSL'], ASSIGN);
        }
      }
    },
    lists: {
      elements: (o, p) => {
        const stops = o.ramp?.stops;
        if (!stops) return undefined;
        return places(p, stops.length, o, 'ColorRampElement', {
          ops: {
            new: (a) => {
              if (stops.length >= 32) throw new BpyError('RuntimeError', 'Error: Unable to add element to colorband (limit 32)');
              const position = f32(num(a[0], 'position'));
              const stop = { position, color: rampColor(stops, position) };
              stops.push(stop);
              sortStops(stops);
              return p.s.ref(o, 'ColorRampElement', stops.indexOf(stop));
            },
            remove: (_a, raw) => {
              const i = itemOf(raw[0], 'ColorRampElement');
              if (stops.length <= 1) throw new BpyError('RuntimeError', 'Error: Unable to remove last element from colorband');
              if (i < 0 || i >= stops.length) throw new BpyError('ValueError', 'Element not found in element collection or last element');
              stops.splice(i, 1);
            }
          }
        });
      }
    }
  } satisfies Struct<ShaderNode>,

  ColorRampElement: {
    props: {
      position: {
        get: (o, p) => o.ramp?.stops[p.i]?.position ?? 0,
        set: (o, v, p) => {
          // They are put in order when the next one is made
          const stop = o.ramp?.stops[p.i];
          if (stop) stop.position = f32(Math.min(1, Math.max(0, num(v, p.what))));
        }
      },
      color: {
        get: (o, p) => p.bound('Floats', o.ramp?.stops[p.i]?.color ?? [0, 0, 0, 1]),
        set: (o, v, p) => {
          const stop = o.ramp?.stops[p.i];
          if (stop) stop.color = floats(v, 4, ASSIGN);
        }
      },
      alpha: {
        get: (o, p) => o.ramp?.stops[p.i]?.color[3] ?? 1,
        set: (o, v, p) => {
          const stop = o.ramp?.stops[p.i];
          if (stop) stop.color[3] = f32(num(v, p.what));
        }
      }
    }
  } satisfies Struct<ShaderNode>,

  Image: datablock<Image>((b, name) => b.newImage(name), {
    props: {
      size: { get: (o, p) => p.bound('Array', [o.width, o.height]) },
      channels: always(4),
      depth: { get: (o) => o.file?.depth ?? (o.alpha ? 32 : 24) * (o.float ? 4 : 1) },
      is_float: { get: (o) => o.float || (o.file?.depth ?? 0) > 32 },
      ...Object.fromEntries(['filepath', 'filepath_raw'].map((k): [string, Prop<Image>] => [k, {
        get: (o) => o.path,
        set: (o, v, p) => {
          if (o.file) throw unsupported(`image.${k} = '${str(v, ASSIGN)}' of an image that has a file`, 'Read another picture with bpy.data.images.load(path); save this one elsewhere with image.save(filepath=path).');
          o.path = str(v, ASSIGN);
          if (k === 'filepath_raw') return;
          if (o.dirty) p.s.messages.push(`Warning: image.filepath = ... emptied "${o.name}", as in Blender: what was baked or drawn in it is gone. Set image.filepath_raw before image.save().`);
          o.reload();
        }
      }])),
      has_data: always(true),
      is_dirty: { get: (o) => o.dirty },
      source: { get: (o) => (o.packed || o.file ? 'FILE' : 'GENERATED') },
      type: { get: (o) => (o.packed || o.file ? 'IMAGE' : 'UV_TEST') },
      file_format: {
        get: (o) => o.format ?? o.file?.format ?? 'PNG',
        set: (o, v) => {
          const f = str(v, ASSIGN);
          if (f === o.file?.format) o.format = undefined;
          else if (f !== 'PNG' && f !== 'JPEG') throw unsupported(`image.file_format = '${f}'`, "Use 'PNG' or 'JPEG'.");
          else o.format = f;
        }
      },
      alpha_mode: {
        get: (o) => o.alphaMode,
        set: (o, v) => {
          if (v !== 'STRAIGHT' && v !== 'CHANNEL_PACKED') throw unsupported(`image.alpha_mode = ${JSON.stringify(v)}`, "Leave it 'STRAIGHT'.");
          o.alphaMode = v;
          if (o.packed || o.file) o.reload();
        }
      },
      colorspace_settings: { get: (o, p) => p.s.ref(o, 'ColorManagedInputColorspaceSettings') },
      packed_file: { get: (o, p) => (o.packed || o.held ? p.s.ref(o, 'PackedFile') : null) }
    },
    methods: {
      copy: (o, _a, _kw, p) => {
        const copy = copyInto(o, p.s.blend.newImage(o.name));
        copy.reload();
        return p.s.id(copy);
      },
      pack: (o) => {
        if (o.unchanged) {
          o.held = true;
          return;
        }
        delete o.file;
        o.held = false;
        o.packed = o.alpha ? o.pixels.slice() : o.pixels.map((x, i) => (i % 4 === 3 ? (o.float ? 1 : 255) : x));
        o.dirty = false;
      },
      update: nothing,
      // The pixels as bytes, whose floats Python has as an array
      pixels_get: (o) => toBase64(new Uint8Array(floatsOf(o).buffer)),
      pixels_set: (o, a) => {
        const v = new Float32Array(fromBase64(str(a[0], 'pixels')).buffer);
        // A large image has millions: a loop is several times faster than Uint8Array.from
        const bytes = new Uint8Array(o.float ? 0 : v.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = toByte(v[i] ?? 0);
        o.pixels = o.float ? v : bytes;
        o.dirty = true;
      },
      save: (o, _a, { filepath, quality, save_copy }, { s }) => {
        const path = filepath === undefined ? o.path : str(filepath, 'filepath');
        if (!path) throw new BpyError('RuntimeError', `Error: Image '${o.name}' could not be saved to ''`);
        const format = o.format ?? o.file?.format ?? 'PNG';
        const { unchanged } = o;
        if (unchanged?.format !== format && format !== 'PNG' && format !== 'JPEG' && format !== 'OPEN_EXR') throw unsupported(`Saving changed pixels as ${format}`, "Set image.file_format = 'PNG' and save to a path that ends so.");
        const bytes = unchanged?.format === format ? unchanged.bytes : format === 'OPEN_EXR' ? writeExr({ width: o.width, height: o.height, alpha: o.alpha, pixels: floatsOf(o) }) : encodePicture(o.width, o.height, channelsOf(o), format === 'JPEG' ? { quality: jpegQuality(quality === undefined ? 0 : int(quality, 'quality')) } : undefined).bytes;
        s.write([{ path: path.startsWith('//') ? s.mainfile.replace(/[^/]*$/, '') + path.slice(2) : path, bytes }]);
        if (save_copy === true) return;
        o.file = readImage(bytes)?.file;
        o.dirty = false;
      },
      ...Object.fromEntries(['save_render', 'reload', 'scale'].map((k) => [k, () => {
        throw unsupported(`Image.${k}()`, k === 'scale' ? 'Make the image at the size it needs.' : k === 'reload' ? 'Read the picture again with bpy.data.images.load(path).' : 'Use image.save(filepath=path).');
      }]))
    }
  }),

  ColorManagedInputColorspaceSettings: {
    props: {
      name: {
        get: (o) => o.colorspace,
        set: (o, v) => {
          const space = COLORSPACES.find((x) => x === v);
          if (!space) throw unsupported(`colorspace_settings.name = ${JSON.stringify(v)}`, "Use 'sRGB' for colors and 'Non-Color' for data.");
          o.colorspace = space;
          o.reload();
        }
      }
    }
  } satisfies Struct<Image>,

  PackedFile: { props: { size: { get: (o) => (o instanceof VectorFont ? o.bytes : o.held ? o.file?.bytes : o.packed)?.length ?? 0 } } } satisfies Struct<Image | VectorFont>,

  Texture: movable<Texture>((b, name) => b.newTexture(name), {
    type: textureClass,
    props: {
      type: { get: (o) => o.type, set: (o, v) => (o.type = textureType(v, ASSIGN)) },
      noise_scale: float('noiseScale', 0.0001),
      intensity: float('intensity', 0, 2),
      contrast: float('contrast', 0, 5),
      use_clamp: onlyAs('Texture.use_clamp', false, 'Leave it off.'),
      use_color_ramp: onlyAs('Texture.use_color_ramp', false, 'Leave it off, and change strength and mid_level of the modifier.'),
      noise_depth: ofTexture(integer('noiseDepth', 0, 30)),
      noise_type: ofTexture(choice('noiseType', ['SOFT_NOISE', 'HARD_NOISE'])),
      noise_basis: ofTexture(onlyAs('CloudsTexture.noise_basis', 'BLENDER_ORIGINAL', 'Leave it as it is.')),
      cloud_type: ofTexture(onlyAs('CloudsTexture.cloud_type', 'GRAYSCALE', 'Leave it as it is.')),
      weight_1: ofTexture(weight(0)),
      weight_2: ofTexture(weight(1)),
      weight_3: ofTexture(weight(2)),
      weight_4: ofTexture(weight(3)),
      noise_intensity: ofTexture(float('noiseIntensity', 0.01, 10)),
      distance_metric: ofTexture(onlyAs('VoronoiTexture.distance_metric', 'DISTANCE', 'Leave it as it is.')),
      color_mode: ofTexture(onlyAs('VoronoiTexture.color_mode', 'INTENSITY', 'Leave it as it is.'))
    },
    methods: {
      evaluate: (o, a, kw) => {
        const v = f32(textureAt(o, vec3(a[0] ?? kw.value, 'Texture.evaluate()')));
        return mathValue('Vector', [0, 0, 0, v]);
      },
    }
  })
};
