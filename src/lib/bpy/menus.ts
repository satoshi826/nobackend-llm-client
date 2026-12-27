// The choices of menu sockets: bpy has their names, a file has numbers. A menu of a group has the choices of the node it leads to
import MENUS from './node-menus.json';
import { NodeGroup, showsGroup, type NodeTree, type ShaderNode } from './scene';

/** The number of each choice of the menus a type of node has, by the identifiers of its inputs (scripts/bpy-diff/dna.py) */
const OF_NODES: Record<string, Record<string, Record<string, number>> | undefined> = MENUS;

/** The number of each choice */
export type Menu = ReadonlyMap<string, number>;

/** Those of an input of a node. seen: the sockets that led here */
export function menuAt(tree: NodeTree, node: ShaderNode, id: string, seen = new Set<unknown>()): Menu | undefined {
  const shown = node.props.get('node_tree');
  if (shown instanceof NodeGroup) return menuOf(shown, id, seen);
  // A Menu Switch has an input for each
  if (node.idname === 'GeometryNodeMenuSwitch' && id === 'Menu') return new Map(node.kind.inputs.flatMap((s): [string, number][] => (/^Item_\d+$/.test(s.id) ? [[s.n, Number(s.id.slice(5))]] : [])));
  const own = OF_NODES[node.idname]?.[id];
  if (own) return new Map(Object.entries(own));
  // What a closure is given is not known where it is worked out
  if (seen.has(node) || node.idname === 'NodeEvaluateClosure' || node.kind.inputs.find((s) => s.id === id)?.t !== 'MENU') return undefined;
  seen.add(node);
  // One passed on (a reroute, an Index Switch) has those of what comes after: in a zone under its own name, or after the zone
  const passed = node.kind.outputs.some((s) => s.id === id && s.t === 'MENU');
  return onward(tree, node, passed ? id : undefined, seen) ?? (node.pair && onward(tree, node.pair, id, seen));
}
/** Those of what a group is given */
export function menuOf(group: NodeGroup, id: string, seen = new Set<unknown>()): Menu | undefined {
  const key = `${group.name}/${id}`;
  if (seen.has(key)) return undefined;
  seen.add(key);
  for (const n of group.nodes) {
    const found = n.idname === 'NodeGroupInput' ? onward(group, n, id, seen) : undefined;
    if (found) return found;
  }
  return undefined;
}
/** Those of what an output of a node goes into, or any of them */
export function onward(tree: NodeTree, from: ShaderNode, socket?: string, seen = new Set<unknown>()): Menu | undefined {
  for (const l of tree.links) {
    if (l.from !== from || (socket !== undefined && l.fromSocket !== socket)) continue;
    const found = menuAt(tree, l.to, l.toSocket, seen);
    if (found) return found;
  }
  return undefined;
}

/** What a menu has chosen, or number 0 where nobody chose: nothing if no choice has it */
const zeroOr = (menu: Menu | undefined, v: unknown): string => (typeof v === 'string' && v ? v : (nameIn(menu, 0) ?? ''));
/** The same for a modifier, which starts with the first of its choices if none is number 0 */
export const firstOr = (menu: Menu | undefined, v: unknown): string => zeroOr(menu, v) || ([...(menu?.keys() ?? [])][0] ?? '');
/** Whether an input has choices of its own, or its group has: not those of what it leads to */
const hasOwn = (n: ShaderNode, id: string): boolean => showsGroup(n.idname) || (n.idname === 'GeometryNodeMenuSwitch' && id === 'Menu') || OF_NODES[n.idname]?.[id] !== undefined;
/** Gives the menus a new link leads to choices, and that have chosen none, number 0, as Blender does. Those of a group's node stay without */
export function startMenus(tree: NodeTree): void {
  for (const n of tree.nodes) {
    for (const s of n.kind.inputs) if (s.t === 'MENU' && n.idname !== 'NodeReroute' && !hasOwn(n, s.id)) n.inputs.set(s.id, zeroOr(menuAt(tree, n, s.id), n.inputs.get(s.id)));
    if (n.idname === 'FunctionNodeInputMenu') n.props.set('value', zeroOr(onward(tree, n), n.props.get('value')));
  }
}

export const nameIn = (menu: Menu | undefined, v: unknown): string | undefined => [...(menu ?? [])].find(([, n]) => n === v)?.[0];
