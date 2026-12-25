// The vertex group a modifier's settings name: it acts on each vertex as much as the vertex belongs to it. A name no
// group has counts for nothing, and the modifier acts on the whole mesh
import { at } from './math';
import type { VertexGroup } from './mesh';
import type { Settings } from './modifiers';
import { unsupported } from './scene';

export function groupNamed(groups: VertexGroup[], s: Settings, setting = 'vertex_group'): VertexGroup | undefined {
  const group = groups.find((g) => g.name === s.str(setting));
  if (group?.partial) throw unsupported(`${setting} '${group.name}' after a modifier on a mesh with vertices of the group on no face`, 'Put this modifier first, or keep the loose vertices and edges in an object of their own.');
  return group;
}

/** How much of each vertex a modifier moves, from 0 to 1; a vertex outside the group belongs to it by 0 */
export function influence(groups: VertexGroup[], s: Settings): (v: number) => number {
  const group = groupNamed(groups, s);
  if (!group) return () => 1;
  const inverted = s.bool('invert_vertex_group');
  return (v) => {
    const w = Math.max(0, at(group.w, v));
    return inverted ? 1 - w : w;
  };
}

/** Whether a modifier takes a vertex: any weight counts, or none at all where the group is inverted */
export function taken(groups: VertexGroup[], s: Settings): (v: number) => boolean {
  const group = groupNamed(groups, s);
  if (!group) return () => true;
  const inverted = s.bool('invert_vertex_group');
  return (v) => at(group.w, v) > 0 !== inverted;
}
