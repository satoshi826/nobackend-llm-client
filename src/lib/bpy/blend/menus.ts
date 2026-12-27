// The choices of menu sockets: bpy has their names, a file has numbers. A menu of a group has the choices of the node it leads to
import { NodeGroup, type NodeTree, type ShaderNode } from './core';
import { menusOf } from './tables';

/** The number of each choice */
type Menu = ReadonlyMap<string, number>;

/** Those of an input of a node. seen: the sockets that led here */
export function menuAt(tree: NodeTree, node: ShaderNode, id: string, seen = new Set<unknown>()): Menu | undefined {
  if (node.idname === 'NodeReroute') {
    if (seen.has(node)) return undefined;
    seen.add(node);
    return onward(tree, node, undefined, seen);
  }
  const shown = node.props.get('node_tree');
  if (shown instanceof NodeGroup) return menuOf(shown, id, seen);
  // A Menu Switch has an input for each
  if (node.idname === 'GeometryNodeMenuSwitch' && id === 'Menu') return new Map(node.kind.inputs.flatMap((s): [string, number][] => (/^Item_\d+$/.test(s.id) ? [[s.n, Number(s.id.slice(5))]] : [])));
  return menusOf(node.idname)?.get(id);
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
function onward(tree: NodeTree, from: ShaderNode, socket: string | undefined, seen: Set<unknown>): Menu | undefined {
  for (const l of tree.links) {
    if (l.from !== from || (socket !== undefined && l.fromSocket !== socket)) continue;
    const found = menuAt(tree, l.to, l.toSocket, seen);
    if (found) return found;
  }
  return undefined;
}

export const nameIn = (menu: Menu | undefined, v: unknown): string | undefined => [...(menu ?? [])].find(([, n]) => n === v)?.[0];
