// The Array modifier with a fixed count: copies of the mesh, each moved by the offset from the one before (the
// relative offset in units of the mesh's bounding box, plus the constant offset); with merge, a vertex of a copy
// nearer than the threshold to a vertex of the copy before merges into the nearest
import { at, f32, translation, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { nearX, weld } from './weld';

export function array(me: MeshData, s: Settings): MeshData {
  const count = Math.max(1, Math.round(s.num('count')));
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < me.vertCount; v++) for (let i = 0; i < 3; i++) {
    lo[i] = Math.min(at(lo, i), at(me.co, v * 3 + i));
    hi[i] = Math.max(at(hi, i), at(me.co, v * 3 + i));
  }
  const offset: Vec3 = [0, 0, 0];
  const rel = s.nums('relative_offset_displace');
  const con = s.nums('constant_offset_displace');
  for (let i = 0; i < 3; i++) {
    if (s.bool('use_relative_offset') && me.vertCount) offset[i] = at(offset, i) + at(rel, i) * (at(hi, i) - at(lo, i));
    if (s.bool('use_constant_offset')) offset[i] = at(offset, i) + at(con, i);
  }
  const out = me.copy();
  const ident = Array.from({ length: 32767 }, (_, i) => i);
  for (let k = 1; k < count; k++) out.append(me, translation([f32(offset[0] * k), f32(offset[1] * k), f32(offset[2] * k)]), ident);
  if (!s.bool('use_merge_vertices') || count < 2) return out;
  const n = me.vertCount;
  const thr = s.num('merge_threshold');
  const map = Array.from({ length: out.vertCount }, (_, i) => i);
  for (let k = 1; k < count; k++) {
    const near = nearX(out, thr, (k - 1) * n, k * n);
    for (let v = 0; v < n; v++) {
      const p = out.vert(k * n + v);
      let best = -1;
      let bestD = thr;
      // The nearest; of those as near, the first
      for (const u of near(p[0])) {
        const q = out.vert(u);
        const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < bestD || (d === bestD && best >= 0 && u < best)) {
          bestD = d;
          best = u;
        }
      }
      if (best >= 0) map[k * n + v] = best;
    }
  }
  return weld(out, map);
}
