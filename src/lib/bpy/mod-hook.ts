// The Hook modifier, as Blender 5.3 computes it: the vertices it names, or those of its group, follow another object or
// a bone of it from where that stood when it was given (matrix_inverse)
import { posedAt } from './stands';
import { falloffOf } from './falloff';
import { groupNamed, influence } from './influence';
import { add, at, identity, invert, length, mul, scale, sub, transformDir, transformPoint, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Armature, Obj } from './scene';

/** Where a hook's target is in the world: a bone of an armature when subtarget names one */
export function targetPlace(target: Obj, subtarget: unknown): Mat4 {
  const a = target.data instanceof Armature ? target.data : undefined;
  const bone = a?.bones.find((b) => b.name === subtarget);
  return a && bone ? mul(target.matrixWorld, posedAt(target, a, bone)) : target.matrixWorld;
}

/** A target just given: the mesh stays where it is until the target moves */
export function resetHook(o: Obj, settings: Map<string, unknown>): void {
  const target = settings.get('object');
  if (target instanceof Obj) settings.set('matrix_inverse', mul(invert(targetPlace(target, settings.get('subtarget'))), o.matrixWorld).map(Math.fround));
}

/** The matrix a hook keeps, and the vertices it names */
export const hookMatrix = (v: unknown): Mat4 => (Array.isArray(v) ? v.map(Number) : identity());
export const hookVertices = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number) : []);

export function hook(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const target = s.get('object');
  const named = hookVertices(s.get('vertex_indices'));
  // Without indices and without a group it moves nothing
  if (!(target instanceof Obj) || (!named.length && !groupNamed(me.groups, s))) return me;
  const move = mul(invert(o.matrixWorld), mul(targetPlace(target, s.get('subtarget')), hookMatrix(s.get('matrix_inverse'))));
  const center: Vec3 = [at(s.nums('center'), 0), at(s.nums('center'), 1), at(s.nums('center'), 2)];
  const falloff = falloffOf(s);
  const radius = s.num('falloff_radius');
  const uniform = s.bool('use_falloff_uniform');
  const share = influence(me.groups, s);
  const out = me.copy();
  for (const v of named.length ? named : Array.from({ length: me.vertCount }, (_, i) => i)) {
    if (v >= me.vertCount) continue;
    const p = me.vert(v);
    let f = s.num('strength') * share(v);
    if (falloff && radius > 0) {
      const from = sub(p, center);
      // Uniform: as far as it is in the world's sizes, not the object's own
      const far = length(uniform ? transformDir(o.matrixWorld, from) : from);
      // What lies at the center goes all the way, whatever the falloff
      if (far) f *= far > radius ? 0 : falloff(1 - far / radius);
    }
    if (f) out.setVert(v, add(p, scale(sub(transformPoint(move, p), p), f)));
  }
  return out;
}
