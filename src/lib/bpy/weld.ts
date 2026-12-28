// Merging vertices as Blender's weld does (the Mirror and Array modifiers' merge, the Weld modifier): each vertex
// mapped to one it merges into (a lower index, mapped to itself) is removed, the rest keep their order; edges that
// collapse or repeat an earlier one go, corners of a face that come together become one with the mean of their UVs, and a
// face with fewer than three corners left, or with the same vertices as an earlier face, goes
import { isOfVertices } from './carry';
import { UvLayer } from './columns';
import { at, UP, type Vec3 } from './math';
import { MeshData } from './mesh';
import { EdgeMap } from './rows';

/**
 * For finding the vertices near a point: gives those from `first` to `end` whose X lies within dist of a given one, in
 * no order (the caller measures the distance)
 */
export function nearX(me: MeshData, dist: number, first = 0, end = me.vertCount): (x: number) => number[] {
  const x = (v: number) => at(me.co, v * 3);
  const sorted = Array.from({ length: end - first }, (_, i) => first + i).sort((a, b) => x(a) - x(b));
  // A little over, so that rounding leaves no vertex out
  const reach = dist * (1 + 1e-6);
  return (px) => {
    let lo = 0;
    for (let hi = sorted.length; lo < hi; ) {
      const mid = (lo + hi) >> 1;
      if (x(at(sorted, mid)) < px - reach) lo = mid + 1;
      else hi = mid;
    }
    let last = lo;
    while (last < sorted.length && x(at(sorted, last)) <= px + reach) last++;
    return sorted.slice(lo, last);
  };
}

/** mixed: edges that become one have the mean of what they had, where otherwise the first one's stays */
export function weld(me: MeshData, map: number[], mixed = false): MeshData {
  const root = (v: number): number => {
    let r = v;
    while (at(map, r) !== r) r = at(map, r);
    return r;
  };
  const newIndex: number[] = [];
  const out = new MeshData();
  for (let v = 0; v < me.vertCount; v++) {
    if (root(v) === v) {
      newIndex[v] = out.vertCount;
      out.keepVert(me, v);
    }
  }
  const idx = (v: number) => at(newIndex, root(v));
  const same = new EdgeMap<number[]>();
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = idx(at(me.edges, e * 2));
    const b = idx(at(me.edges, e * 2 + 1));
    if (a === b) continue;
    const have = same.get(a, b);
    if (have) have.push(e);
    else same.set(a, b, [e]);
  }
  for (const [first = 0, ...more] of same.values) out.addEdge(idx(at(me.edges, first * 2)), idx(at(me.edges, first * 2 + 1)), mixed ? me.markOfAll([first, ...more]) : me.markOf(first));
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name));
  out.activeUv = me.activeUv;
  out.renderUv = me.renderUv;
  const faces = new Set<string>();
  const own = me.hasCustomNormals ? me.cornerNormals() : undefined;
  // A vertex that others merge into keeps what it has: on one of its corners, or by itself when it is on no face
  const kept = me.uvLayers.map((l) => isOfVertices(l.name));
  const alone = me.uvLayers.map((l, i) => (kept[i] ? me.attributes.find((a) => a.domain === 'POINT' && a.name === l.name)?.v : undefined));
  const cornerOf = new Int32Array(kept.includes(true) ? me.vertCount : 0).fill(-1);
  if (cornerOf.length) me.loopVert.forEach((v, l) => (cornerOf[v] = l));
  const valuesAt = (i: number, l: number): [ArrayLike<number>, number] => {
    const uv = me.uvLayers[i]?.uv ?? [];
    if (!kept[i]) return [uv, l];
    const v = root(at(me.loopVert, l));
    const own = at(cornerOf, v);
    return own < 0 ? [alone[i] ?? [], v] : [uv, own];
  };
  const normals: Vec3[] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const s = at(me.loopStart, f);
    const n = at(me.loopTotal, f);
    // The corners that become one, by where they end up
    const corners: { v: number; from: number[] }[] = [];
    for (let i = 0; i < n; i++) {
      const v = idx(at(me.loopVert, s + i));
      const last = corners.at(-1);
      if (last?.v === v) last.from.push(s + i);
      else corners.push({ v, from: [s + i] });
    }
    while (corners.length > 1 && corners[0]?.v === corners.at(-1)?.v) corners[0]?.from.push(...(corners.pop()?.from ?? []));
    if (corners.length < 3) continue;
    const vs = corners.map((c) => c.v);
    const k = [...vs].sort((x, y) => x - y).join(',');
    if (faces.has(k)) continue;
    faces.add(k);
    out.addFace(vs, me.sharpFace[f], me.materialIndex[f]);
    out.uvLayers.forEach((l, i) =>
      l.add(
        ...corners.flatMap(({ from }) => {
          const values = from.map((c) => valuesAt(i, c));
          return [0, 1].map((axis) => values.reduce((sum, [v, x]) => sum + at(v, x * 2 + axis), 0) / from.length);
        })
      )
    );
    if (own) normals.push(...corners.map(({ from: [c = 0] }) => own[c] ?? UP));
  }
  if (own) out.setNormals(normals);
  return out;
}
