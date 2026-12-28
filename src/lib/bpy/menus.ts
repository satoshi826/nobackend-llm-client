// The choices of menu sockets. A menu holds the number of its choice, as in Blender and its files: an item renamed is
// chosen by its new name, and a number whose item is gone chooses nothing. The names come from where the menu leads: a
// Menu Switch, or a node of a type that has choices
import { holderOf, NODE_MENUS } from './node-items';
import { NodeGroup, type NodeTree, type ShaderNode } from './scene';

/** The number of each choice, by its name */
export type Menu = ReadonlyMap<string, number>;
/** The choices found, by what gives them: a Menu Switch, or the input of a type of node */
type Found = Map<unknown, Menu>;
/** What several give is no menu, as in Blender: not even that of two Menu Switches alike */
const one = (found: Found): Menu | undefined => (found.size === 1 ? [...found.values()][0] : undefined);

/** The choices of an input of a node */
export const menuAt = (tree: NodeTree, node: ShaderNode, id: string): Menu | undefined => one(at(tree, node, id));
/** Those of what an output of a node goes into, or any of them */
export const onward = (tree: NodeTree, from: ShaderNode, socket?: string): Menu | undefined => one(after(tree, from, socket));
/** Those of what a group is given, or gives (out) */
export const menuOf = (group: NodeGroup, id: string, out = false): Menu | undefined => {
  if (!out) return one(within(group, id));
  const link = group.links.find((l) => l.to.idname === 'NodeGroupOutput' && l.toSocket === id);
  return link && onward(group, link.from, link.fromSocket);
};

/** The numbers a node's own menu takes: those of a Menu Switch are its items */
function ownMenu(node: ShaderNode, id: string): [unknown, Menu] | undefined {
  const items = id === 'Menu' ? node.items?.get('enum_items') : undefined;
  if (items) return [node, new Map(items.all.map((x) => [x.name, x.id]))];
  const own = NODE_MENUS[node.idname]?.[id];
  return own && [own, new Map(Object.entries(own))];
}
/** Goes on from one input. seen: those that led here */
function at(tree: NodeTree, node: ShaderNode, id: string, found: Found = new Map(), seen = new Set<string>()): Found {
  const own = ownMenu(node, id);
  if (own) return found.set(...own);
  const shown = node.props.get('node_tree');
  if (shown instanceof NodeGroup) return within(shown, id, found, seen);
  const key = `${node.group?.name}\n${node.name}\n${id}`;
  if (seen.has(key) || !node.kind.inputs.some((s) => s.id === id && s.t === 'MENU')) return found;
  // What goes into a zone, or out of it, goes on under its name; any other node gives any of its menus on
  const zone = node.end !== undefined || holderOf(node.idname)?.begin !== undefined;
  return after(tree, node, zone ? id : undefined, found, seen.add(key));
}
function within(group: NodeGroup, id: string, found: Found = new Map(), seen = new Set<string>()): Found {
  const key = `${group.name}\n${id}`;
  if (!seen.has(key)) for (const n of group.nodes) if (n.idname === 'NodeGroupInput') after(group, n, id, found, seen.add(key));
  return found;
}
function after(tree: NodeTree, from: ShaderNode, socket: string | undefined, found: Found = new Map(), seen = new Set<string>()): Found {
  for (const l of tree.links) if (l.from === from && (socket === undefined || l.fromSocket === socket)) at(tree, l.to, l.toSocket, found, seen);
  return found;
}

/** What a number is called; nothing where no choice has it */
export const nameIn = (menu: Menu | undefined, v: unknown): string => [...(menu ?? [])].find(([, n]) => n === v)?.[0] ?? '';
/** The number a modifier starts with: what its group says where that is a choice, or number 0, or the first there is */
export const startIn = (menu: Menu | undefined, v: unknown): number => {
  const numbers = [...(menu?.values() ?? [])];
  return numbers.find((n) => n === v) ?? (numbers.includes(0) ? 0 : (numbers[0] ?? 0));
};
