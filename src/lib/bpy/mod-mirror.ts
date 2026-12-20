// The Mirror modifier: for each axis in turn (X, Y, Z), the mesh so far gets a mirrored copy about the object's
// origin, its faces reversed (first corner kept); with merge, a copied vertex nearer its original than the threshold
// merges into it
import { at, f32, scaling, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { weld } from './weld';

export function mirror(me: MeshData, s: Settings): MeshData {
  let out = me;
  const axes = s.bools('use_axis');
  const merge = s.bool('use_mirror_merge');
  const thr = s.num('merge_threshold');
  for (let axis = 0; axis < 3; axis++) {
    if (!axes[axis]) continue;
    const n = out.vertCount;
    const copy = out.copy();
    copy.flipFaces();
    const k: Vec3 = [1, 1, 1];
    k[axis] = -1;
    const next = out.copy();
    next.append(copy, scaling(k), Array.from({ length: 32767 }, (_, i) => i));
    if (merge) {
      const map = Array.from({ length: next.vertCount }, (_, i) => i);
      for (let v = 0; v < n; v++) if (Math.abs(f32(2 * at(out.co, v * 3 + axis))) < thr) map[n + v] = v;
      out = weld(next, map);
    } else out = next;
  }
  return out;
}
