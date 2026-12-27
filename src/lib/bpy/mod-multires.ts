// The Multiresolution modifier of a mesh nothing was sculpted on, where Blender 5.3 shows a Subdivision Surface
import type { MeshData } from './mesh';
import { subsurf } from './mod-subsurf';
import type { EvalContext, Settings } from './modifiers';
import type { Obj } from './scene';

export function multires(me: MeshData, s: Settings, ctx: EvalContext, o: Obj, given: MeshData): MeshData {
  // It has no levels past those it was subdivided to
  const levels = Math.min(s.num('levels'), s.num('total_levels'));
  return subsurf(me, s.with({ levels, use_limit_surface: true, subdivision_type: 'CATMULL_CLARK' }), ctx, o, given);
}
