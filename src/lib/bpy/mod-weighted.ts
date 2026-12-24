// The Weighted Normal modifier: each corner takes the mean of the faces around its vertex, the larger ones counting more
import { add, at, cornerWeight, dot, f32, normalize, polygonArea, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { cornerFans, around } from './normals';

interface Part {
  normal: Vec3;
  /** What the face counts by: its area, its angle here or both together */
  size: number;
  influence: number;
}

/** How many times less each size counts than the next larger one, from the setting; with 1 and 100 only the smallest or the largest count */
const step = (weight: number): number => (weight > 52 ? (weight - 50) / 2 : weight / 50);

/** The mean of faces around a vertex. Sizes within the threshold of the largest of them count as one */
function weighted(parts: Part[], weight: number, threshold: number): Vec3 {
  const most = Math.max(...parts.map((p) => p.influence));
  const sorted = parts.filter((p) => p.influence === most).sort((a, b) => b.size - a.size);
  let rank = 0;
  let from = sorted[0]?.size ?? 0;
  const ranked = sorted.map((p) => {
    if (from - p.size > threshold) {
      rank++;
      from = p.size;
    }
    return { p, rank };
  });
  const last = rank;
  const counted = weight === 100 ? ranked.filter((x) => x.rank === 0) : weight === 1 ? ranked.filter((x) => x.rank === last) : ranked;
  return normalize(counted.map((x) => scale(x.p.normal, x.p.size / step(weight) ** x.rank)).reduce<Vec3>(add, [0, 0, 0]));
}

export function weightedNormal(me: MeshData, s: Settings): MeshData {
  const mode = s.str('mode');
  const sides = around(me);
  const faces = me.loopTotal.flatMap((n, f) => Array.from({ length: n }, () => f));
  const normals = me.faceNormals();
  const areas = normals.map((_, f) => f32(polygonArea(me.facePoints(f))));
  const influences = s.bool('use_face_influence') ? me.attributes.find((a) => a.name === '__mod_weightednormals_faceweight' && a.type === 'INT' && a.domain === 'FACE')?.v : undefined;
  const place = (l: number): Vec3 => me.vert(at(me.loopVert, l));
  const part = (l: number): Part => {
    const f = at(faces, l);
    const v = place(l);
    const angle = mode === 'FACE_AREA' ? 1 : cornerWeight(sub(place(at(sides.prev, l)), v), sub(place(at(sides.next, l)), v));
    return { normal: normals[f] ?? [0, 0, 1], size: mode === 'CORNER_ANGLE' ? angle : at(areas, f) * angle, influence: influences ? at(influences, f) : 0 };
  };
  const group = me.groups.find((g) => g.name === s.str('vertex_group'));
  const takes = (v: number): boolean => !group || at(group.w, v) >= 0 !== s.bool('invert_vertex_group');
  // The corners that share a normal: with the sharp edges kept, those up to them
  const shared = new Map<number, number[]>();
  if (!s.bool('keep_sharp')) me.loopVert.forEach((v, l) => shared.set(v, [...(shared.get(v) ?? []), l]));
  const sets = s.bool('keep_sharp') ? cornerFans(me, sides.next).map((fan) => fan.loops) : [...shared.values()];
  const out = me.cornerNormals();
  for (const loops of sets) {
    if (!takes(at(me.loopVert, at(loops, 0)))) continue;
    const n = weighted(loops.map(part), s.num('weight'), s.num('thresh'));
    if (dot(n, n)) for (const l of loops) out[l] = n;
  }
  me.setNormals(out);
  return me;
}
