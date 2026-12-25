// The Mirror modifier: for each axis in turn (X, Y, Z), the mesh so far gets a mirrored copy about the object's
// origin, its faces reversed (first corner kept); with merge, a copied vertex nearer its original than the threshold
// merges into it. What belongs to the bones of one side belongs to those of the other in the copy
import { groupLayer, groupOf } from './carry';
import { at, f32, scaling, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { weld } from './weld';

/** The name of the other side: Arm.R of Arm.L, leg_l of leg_r, HandRight of HandLeft; the name itself when it has no side */
export function otherSide(name: string): string {
  const [, stem = name, number = ''] = /^(.*?)(\.\d+)?$/.exec(name) ?? [];
  const flip = (side: string): string => {
    const other = side.toLowerCase().startsWith('l') ? (side.length > 1 ? 'right' : 'r') : side.length > 1 ? 'left' : 'l';
    return side === side.toLowerCase() ? other : side === side.toUpperCase() ? other.toUpperCase() : other.charAt(0).toUpperCase() + other.slice(1);
  };
  for (const side of [/(?<=.[. _-])[LlRr]$/, /^[LlRr](?=[. _-])/, /^(?:left|Left|LEFT|right|Right|RIGHT)(?=.)|(?<=.)(?:left|Left|LEFT|right|Right|RIGHT)$/]) if (side.test(stem)) return stem.replace(side, flip) + number;
  return name;
}

export function mirror(me: MeshData, s: Settings): MeshData {
  let out = me;
  const axes = s.bools('use_axis');
  const merge = s.bool('use_mirror_merge');
  const thr = s.num('merge_threshold');
  const names = new Set(me.uvLayers.map((l) => l.name));
  const mirrored = (layer: string): string => {
    const name = groupOf(layer);
    const other = name === undefined ? layer : groupLayer({ id: 0, name: otherSide(name) });
    return names.has(other) ? other : layer;
  };
  for (let axis = 0; axis < 3; axis++) {
    if (!axes[axis]) continue;
    const n = out.vertCount;
    const copy = out.copy();
    copy.flipFaces();
    if (s.bool('use_mirror_vertex_groups')) for (const l of copy.uvLayers) l.name = mirrored(l.name);
    const k: Vec3 = [1, 1, 1];
    k[axis] = -1;
    const next = out.copy();
    next.append(copy, scaling(k), Array.from({ length: 32767 }, (_, i) => i));
    if (merge) {
      const map = Array.from({ length: next.vertCount }, (_, i) => i);
      for (let v = 0; v < n; v++) if (Math.abs(f32(2 * at(out.co, v * 3 + axis))) < thr) {
        map[n + v] = v;
        next.co[v * 3 + axis] = 0;
      }
      out = weld(next, map);
    } else out = next;
  }
  return out;
}
