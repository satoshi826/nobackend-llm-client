// The Armature modifier: each vertex moves with the bones whose names its vertex groups have, as much with each as it
// belongs to its group
import { restMatrix, type Bone } from './bones';
import { at, invert, mul, transformPoint, type Vec3 } from './math';
import type { MeshData, VertexGroup } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Armature, Obj } from './scene';
import { atOnce, posedAt } from './stands';

/** The bones that move a mesh, each with its group */
export const skinBones = (me: MeshData, armature: Armature): { bone: Bone; group: VertexGroup }[] =>
  armature.bones.flatMap((bone) => (bone.deform ? me.groups.filter((g) => g.name === bone.name).map((group) => ({ bone, group })) : []));

export function deform(me: MeshData, s: Settings, _ctx: EvalContext, o: Obj): MeshData {
  const by = s.get('object');
  if (!(by instanceof Obj) || !(by.data instanceof Armature) || !s.bool('use_vertex_groups')) return me;
  const armature = by.data;
  // From the mesh's space to the armature's, and back
  const into = mul(invert(by.matrixWorld), o.matrixWorld);
  const back = invert(into);
  const moves = atOnce(() => skinBones(me, armature).map(({ bone, group }) => ({ w: group.w, m: mul(mul(back, mul(posedAt(by, armature, bone), invert(restMatrix(bone)))), into) })));
  for (let v = 0; v < me.vertCount; v++) {
    const here = moves.filter(({ w }) => at(w, v) > 0);
    const total = here.reduce((n, { w }) => n + at(w, v), 0);
    if (total <= 1e-4) continue;
    const p = me.vert(v);
    const to: Vec3 = [0, 0, 0];
    for (const { w, m } of here) transformPoint(m, p).forEach((x, i) => (to[i] = at(to, i) + (x * at(w, v)) / total));
    me.setVert(v, to);
  }
  return me;
}
