// The vertex groups of a mesh as they are changed: those the mesh has, and in edit mode the weights beside them
import type { BMVert } from './bmesh';
import { groupLayer } from './carry';
import type { VertexGroup } from './mesh';
import type { Mesh } from './scene';

/** The weight a vertex that is being edited has in the group of an index; undefined when it is not in it */
export function weightIn(v: BMVert, i: number): number | undefined {
  const g = v.bm.carried.groups[i];
  const [w = 0, isIn = 0] = g ? v.bm.ofVert(v, { name: groupLayer(g), domain: 'POINT', start: () => [0, 0] }) : [];
  return isIn > 0 ? w : undefined;
}

/** Puts a vertex that is being edited in the group of an index, which the mesh may not have yet, or takes it out of it */
export function weigh(v: BMVert, i: number, weight?: number): void {
  const { bm } = v;
  const { groups } = bm.carried;
  while (weight !== undefined && groups.length <= i) {
    const g = { id: Math.max(0, ...groups.map((x) => x.id)) + 1 };
    groups.push(g);
    bm.begin([groupLayer(g)]);
  }
  bm.weighted ||= weight !== undefined;
  const g = groups[i];
  if (g) bm.setOfVert(v, groupLayer(g), weight === undefined ? [0, 0] : [weight, 1]);
}

export const namedGroups = ({ data }: Mesh): VertexGroup[] => data.groups.filter((g) => g.name !== undefined);

/** Takes a group away with its weights; of the active one, the group before it becomes that */
export function removeGroup(me: Mesh, gone: VertexGroup): void {
  const { data, edit } = me;
  const i = data.groups.indexOf(gone);
  data.groups.splice(i, 1);
  const left = namedGroups(me);
  if (data.activeGroup === gone.id) data.activeGroup = left[Math.max(0, i - 1)]?.id ?? 0;
  // What is left once none has a name are weights of no group
  if (!left.length) data.groups = [];
  const [edited] = edit?.carried.groups.splice(i, 1) ?? [];
  if (!edit || !edited) return;
  for (const f of edit.faces.all) f.uv.delete(groupLayer(edited));
  for (const v of edit.verts.all) v.held?.delete(groupLayer(edited));
}
