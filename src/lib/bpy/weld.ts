// Merging vertices as Blender's weld does (the Mirror and Array modifiers' merge, the Weld modifier): each vertex
// mapped to one it merges into (a lower index, mapped to itself) is removed, the rest keep their order; edges that
// collapse or repeat an earlier one go, faces lose corners that repeat the one before, and a face with fewer than
// three corners left, or with the same vertices as an earlier face, goes
import { at } from './math';
import { MeshData } from './mesh';

export function weld(me: MeshData, map: number[]): MeshData {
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
      out.co.push(at(me.co, v * 3), at(me.co, v * 3 + 1), at(me.co, v * 3 + 2));
    }
  }
  const idx = (v: number) => at(newIndex, root(v));
  const key = (a: number, b: number) => (a < b ? a * 0x100000 + b : b * 0x100000 + a);
  const seen = new Set<number>();
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = idx(at(me.edges, e * 2));
    const b = idx(at(me.edges, e * 2 + 1));
    if (a === b || seen.has(key(a, b))) continue;
    seen.add(key(a, b));
    out.edges.push(a, b);
    out.sharpEdge.push(me.sharpEdge[e] ?? false);
  }
  out.uvLayers = me.uvLayers.map((l) => ({ name: l.name, uv: [] }));
  out.activeUv = me.activeUv;
  const faces = new Set<string>();
  const normals = me.customNormals.length === me.loopCount * 3 && me.loopCount > 0;
  for (let f = 0; f < me.faceCount; f++) {
    const s = at(me.loopStart, f);
    const n = at(me.loopTotal, f);
    const corners: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = idx(at(me.loopVert, s + i));
      const prev = corners.length ? at(me.loopVert, at(corners, corners.length - 1)) : -1;
      if (corners.length && idx(prev) === v) continue;
      corners.push(s + i);
    }
    while (corners.length > 1 && idx(at(me.loopVert, at(corners, 0))) === idx(at(me.loopVert, at(corners, corners.length - 1)))) corners.pop();
    if (corners.length < 3) continue;
    const vs = corners.map((l) => idx(at(me.loopVert, l)));
    const k = [...vs].sort((x, y) => x - y).join(',');
    if (faces.has(k)) continue;
    faces.add(k);
    out.loopStart.push(out.loopVert.length);
    out.loopTotal.push(vs.length);
    out.loopVert.push(...vs);
    out.sharpFace.push(me.sharpFace[f] ?? false);
    out.materialIndex.push(me.materialIndex[f] ?? 0);
    me.uvLayers.forEach((l, i) => out.uvLayers[i]?.uv.push(...corners.flatMap((c) => [at(l.uv, c * 2), at(l.uv, c * 2 + 1)])));
    if (normals) out.customNormals.push(...corners.flatMap((c) => me.customNormals.slice(c * 3, c * 3 + 3)));
  }
  return out;
}
