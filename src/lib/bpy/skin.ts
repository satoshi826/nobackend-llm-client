// The Armature modifier: each vertex moves with the bones whose names its vertex groups have, as much with each as it
// belongs to its group, or with those whose envelopes it is in, and all of it as much as the modifier's own group says
import { restMatrix, type Bone } from './bones';
import { carried, inEnvelope } from './deform';
import { influence } from './influence';
import { add, at, invert, mul, scale, sub, transformPoint, type Vec3 } from './math';
import type { MeshData, VertexGroup } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Armature, Obj } from './scene';
import { atOnce, posedAt } from './stands';

/** The bones that move a mesh, each with its group */
export const skinBones = (me: MeshData, armature: Armature): { bone: Bone; group: VertexGroup }[] =>
  armature.bones.flatMap((bone) => (bone.deform ? me.groups.filter((g) => g.name === bone.name).map((group) => ({ bone, group })) : []));

/** A vertex whose weights come to no more than this together stays where it is */
const NO_WEIGHT = 0.0001;

export function deform(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const by = s.get('object');
  if (!(by instanceof Obj) || !(by.data instanceof Armature)) return me;
  const armature = by.data;
  // From the mesh's space to the armature's, and back
  const into = mul(invert(by.matrixWorld), o.matrixWorld);
  const back = invert(into);
  const byGroup = s.bool('use_vertex_groups') ? skinBones(me, armature) : [];
  const near = s.bool('use_bone_envelopes') ? armature.bones.filter((b) => b.deform) : [];
  const carriers = atOnce(() => new Map([...byGroup.map(({ bone }) => bone), ...near].map((bone) => {
    const rest = restMatrix(bone);
    return [bone, { rest: mul(back, rest), move: mul(mul(back, mul(posedAt(by, armature, bone), invert(rest))), into) }] as const;
  })));
  const share = influence(me.groups, s);
  // With use_multi_modifier it moves what an Armature modifier right before it was given, and mixes that with what that one made of it
  const given = s.bool('use_multi_modifier') && ctx.skinned?.out === me ? ctx.skinned.co : me.co.slice();
  ctx.skinned = { out: me, co: given };
  const keepsVolume = s.bool('use_deform_preserve_volume');
  for (let v = 0; v < me.vertCount; v++) {
    const p: Vec3 = [at(given, v * 3), at(given, v * 3 + 1), at(given, v * 3 + 2)];
    const here = byGroup.filter(({ group }) => at(group.w, v) > 0).map(({ bone, group }) => ({ bone, weight: at(group.w, v) }));
    // An envelope takes what no group does
    if (!here.length && near.length) {
      const q = transformPoint(into, p);
      here.push(...near.map((bone) => ({ bone, weight: inEnvelope(bone, q) * bone.envelopeWeight })));
    }
    if (here.reduce((n, { weight }) => n + weight, 0) <= NO_WEIGHT) continue;
    const m = carried(here.flatMap(({ bone, weight }) => {
      const c = carriers.get(bone);
      return c ? [{ ...c, weight }] : [];
    }), keepsVolume ? p : undefined);
    if (!m) continue;
    const to = transformPoint(m, p);
    const w = share(v);
    const was = me.vert(v);
    me.setVert(v, w === 1 ? to : add(was, scale(sub(to, was), w)));
  }
  return me;
}
