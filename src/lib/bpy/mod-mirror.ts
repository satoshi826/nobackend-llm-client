// The Mirror modifier: for each axis in turn (X, Y, Z), the mesh so far is cut by the mirror plane where asked, and gets
// a mirrored copy, its faces reversed (first corner kept); with merge, a copied vertex nearer its original than the
// threshold merges with it halfway. The planes are those of the object's own origin, or of another object. What
// belongs to the bones of one side belongs to those of the other in the copy
import { bisectPlane } from './bisect';
import { BMesh } from './bmesh';
import { groupLayer, groupOf, isOfVertices } from './carry';
import { isCarried } from './columns';
import { at, f32, identity, invert, mul, normalize, scaling, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { Obj } from './scene';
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

/** The mesh with what is on one side of a plane cut away */
function bisected(me: MeshData, co: Vec3, no: Vec3, dist: number, flip: boolean): MeshData {
  const bm = new BMesh();
  bm.fromMesh(me);
  bisectPlane(bm, [...bm.verts.all, ...bm.edges.all, ...bm.faces.all], co, no, dist, !flip, flip, true);
  return Object.assign(bm.toMesh(), { activeUv: me.activeUv, renderUv: me.renderUv, select: undefined });
}

/** A UV map's numbers in the copy: flipped about the middle of the square where asked, and moved */
function mirrorUvs(copy: MeshData, s: Settings): void {
  const flips = [s.bool('use_mirror_u'), s.bool('use_mirror_v')];
  const about = [s.num('mirror_offset_u'), s.num('mirror_offset_v')];
  const moved = [s.num('offset_u'), s.num('offset_v')];
  if (!flips.some(Boolean) && !moved.some(Boolean)) return;
  for (const { name, uv } of copy.uvLayers) if (!isCarried(name)) for (let i = 0; i < uv.length; i++) {
    const x = at(uv, i);
    uv[i] = f32((flips[i % 2] ? f32(f32(1 - x) + at(about, i % 2)) : x) + at(moved, i % 2));
  }
}

/**
 * A vertex and its image that merge have the mean of what they had, one that is not in a group a weight of 0 there: both
 * get it on their corners, and the merge keeps it
 */
function meanValues(me: MeshData, pairs: [number, number][]): void {
  for (const { name, uv } of me.uvLayers) {
    if (!isOfVertices(name)) continue;
    // What each vertex has in the layer; of a group, the weight and whether it is in it
    const held = new Map(Array.from(me.loopVert, (v, l): [number, number] => [v, l]));
    const of = (v: number, i: number) => at(uv, (held.get(v) ?? -1) * 2 + i);
    const mean = new Map(pairs.flatMap(([a, b]) => {
      const m: [number, number] = [(of(a, 0) + of(b, 0)) / 2, groupOf(name) === undefined ? (of(a, 1) + of(b, 1)) / 2 : Math.max(of(a, 1), of(b, 1))];
      return [[a, m], [b, m]];
    }));
    me.loopVert.forEach((v, l) => {
      const m = mean.get(v);
      if (m) uv.set(m, l * 2);
    });
  }
}

export function mirror(me: MeshData, s: Settings, _ctx: unknown, o: Obj): MeshData {
  let out = me;
  const axes = s.bools('use_axis');
  const bisect = s.bools('use_bisect_axis');
  const flip = s.bools('use_bisect_flip_axis');
  const merge = s.bool('use_mirror_merge');
  const thr = s.num('merge_threshold');
  const other = s.get('mirror_object');
  // Where the mirror's planes are, in the object's space
  const frame: Mat4 = other instanceof Obj ? mul(invert(o.matrixWorld), other.matrixWorld) : identity();
  const back = invert(frame);
  const names = new Set(me.uvLayers.map((l) => l.name));
  const mirrored = (layer: string): string => {
    const name = groupOf(layer);
    const side = name === undefined ? layer : groupLayer({ id: 0, name: otherSide(name) });
    return names.has(side) ? side : layer;
  };
  for (let axis = 0; axis < 3; axis++) {
    if (!axes[axis]) continue;
    if (bisect[axis]) {
      const row: Vec3 = [at(back, axis * 4), at(back, axis * 4 + 1), at(back, axis * 4 + 2)];
      out = bisected(out, [at(frame, 3), at(frame, 7), at(frame, 11)], normalize(row), s.num('bisect_threshold'), flip[axis] === true);
    }
    const n = out.vertCount;
    const copy = out.copy();
    copy.flipFaces();
    if (s.bool('use_mirror_vertex_groups')) for (const l of copy.uvLayers) l.name = mirrored(l.name);
    mirrorUvs(copy, s);
    const k: Vec3 = [1, 1, 1];
    k[axis] = -1;
    const next = out.copy();
    next.append(copy, mul(frame, mul(scaling(k), back)));
    if (merge) {
      const map = Array.from({ length: next.vertCount }, (_, i) => i);
      const pairs: [number, number][] = [];
      for (let v = 0; v < n; v++) {
        const p = next.vert(v);
        const q = next.vert(n + v);
        if (f32(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])) >= thr) continue;
        map[n + v] = v;
        pairs.push([v, n + v]);
        next.setVert(v, [f32((p[0] + q[0]) / 2), f32((p[1] + q[1]) / 2), f32((p[2] + q[2]) / 2)]);
      }
      meanValues(next, pairs);
      out = weld(next, map);
    } else out = next;
  }
  return out;
}
