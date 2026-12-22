// A bevel's UVs, as Blender gives them: each corner of a new face reads one face of the original, and where
// the faces around a vertex are joined in the UV map, the corners of a new vertex are evened out
import { add, at, cross, dot, f32, length, scale, sub, type Vec3 } from './math';
import { edgeEnds, type MeshData } from './mesh';

/** Where the UVs of a new face's corner come from */
export interface UvSource {
  /** The face of the original that is read */
  face: number;
  /** The edge, by its vertices, that the corner is moved onto; none: its own place, seen square to the face */
  onto?: [number, number] | undefined;
}

/** Of two faces beside a beveled edge, or three at a corner, the one its middle takes its UVs from comes first */
export function facesInOrder(me: MeshData, edgeFaces: Map<number, { f: number }[]>): (a: number, b: number) => number {
  const middles = Array.from({ length: me.faceCount }, (_, f) => {
    const co = me.faceVerts(f).map((v) => me.vert(v));
    return [2, 0, 1].map((axis) => {
      const values = co.map((p) => p[axis] ?? 0);
      return f32((Math.min(...values) + Math.max(...values)) / 2);
    });
  });
  const height = (f: number) => middles[f]?.[0] ?? 0;
  let low = 0, high = 0;
  for (let f = 1; f < me.faceCount; f++) {
    if (height(f) < height(low)) low = f;
    if (height(f) > height(high)) high = f;
  }
  // The islands of the UV map, numbered by their first faces; then the lowest face's takes the number of the second
  // face's, and the highest face's the first number
  const island: number[] = [];
  const beside = new Map<number, number[]>();
  for (const [key, faces] of edgeFaces) {
    const [a, b] = faces;
    if (!a || !b || !uvJoined(me, me.activeUv, a.f, b.f, edgeEnds(key))) continue;
    beside.set(a.f, [...(beside.get(a.f) ?? []), b.f]);
    beside.set(b.f, [...(beside.get(b.f) ?? []), a.f]);
  }
  let count = 0;
  for (let f = 0; f < me.faceCount; f++) {
    if (island[f] !== undefined) continue;
    const todo = [f];
    island[f] = count;
    for (let x = todo.pop(); x !== undefined; x = todo.pop()) for (const y of beside.get(x) ?? []) {
      if (island[y] !== undefined) continue;
      island[y] = count;
      todo.push(y);
    }
    count++;
  }
  const lowest = at(island, low);
  const highest = at(island, high);
  const swap = (one: number, two: number) => island.forEach((x, f) => {
    if (x === one) island[f] = two;
    else if (x === two) island[f] = one;
  });
  if (lowest !== highest) swap(lowest, island[1] ?? 0);
  swap(highest, 0);
  return (a, b) => {
    const [ma = [], mb = []] = [middles[a], middles[b]];
    const axis = ma.findIndex((x, i) => x !== mb[i]);
    return at(island, a) - at(island, b) || (axis < 0 ? a - b : at(ma, axis) - at(mb, axis));
  };
}

const uvAt = (me: MeshData, layer: number, f: number, v: number): [number, number] => {
  const corner = at(me.loopStart, f) + me.faceVerts(f).indexOf(v);
  const uv = me.uvLayers[layer]?.uv ?? [];
  return [at(uv, corner * 2), at(uv, corner * 2 + 1)];
};

/** Whether the UV map runs on from one face to the other at the vertices */
export const uvJoined = (me: MeshData, layer: number, f: number, g: number, vertices: number[]) => vertices.every((v) => {
  const [a, b] = [uvAt(me, layer, f, v), uvAt(me, layer, g, v)];
  return Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4;
});

/**
 * Fills the new mesh's UV maps. rings: for each new vertex at a beveled one, that vertex and the faces around it, each
 * beside the next
 */
export function bevelUvs(me: MeshData, out: MeshData, sources: UvSource[][], rings: Map<number, { v: number; faces: number[]; ring: number[] }>): void {
  out.activeUv = me.activeUv;
  out.uvLayers = me.uvLayers.map((from, layer) => {
    const uv: number[] = [];
    const corners = new Map<number, { face: number; loop: number }[]>();
    for (let f = 0; f < out.faceCount; f++) {
      out.faceVerts(f).forEach((v, i) => {
        const source = sources[f]?.[i];
        if (!source) return;
        if (rings.has(v)) corners.set(v, [...(corners.get(v) ?? []), { face: source.face, loop: uv.length / 2 }]);
        uv.push(...interpolateUv(me, source.face, from.uv, out.vert(v), source.onto));
      });
    }
    for (const [vertex, list] of corners) {
      const { v, faces, ring } = rings.get(vertex) ?? { v: 0, faces: [], ring: [] };
      // The faces around the vertex in groups that the UV map joins
      const group = faces.map((_, i) => i);
      faces.forEach((f, i) => {
        const j = (i + 1) % faces.length;
        if (!uvJoined(me, layer, f, at(faces, j), [v, at(ring, j)])) return;
        const [a, b] = [at(group, i), at(group, j)];
        group.forEach((x, k) => {
          if (x === b) group[k] = a;
        });
      });
      const groupOf = (face: number) => at(group, faces.indexOf(face));
      for (const g of new Set(list.map((x) => groupOf(x.face)))) {
        const same = list.filter((x) => groupOf(x.face) === g);
        for (const axis of [0, 1]) {
          const mean = f32(same.reduce((sum, x) => sum + at(uv, x.loop * 2 + axis), 0) / same.length);
          for (const x of same) uv[x.loop * 2 + axis] = mean;
        }
      }
    }
    return { name: from.name, uv };
  });
}

/**
 * A point's UV in a face of the original mesh, by mean value coordinates in the face's plane. The point is first moved
 * onto the edge given, whose line may leave the face; without one, a point outside the face goes to its border
 */
function interpolateUv(me: MeshData, f: number, uv: number[], point: Vec3, onto: [number, number] | undefined): [number, number] {
  if (!uv.length) return [0, 0];
  const vs = me.faceVerts(f).map((v) => me.vert(v));
  const s = at(me.loopStart, f);
  const n = me.faceNormal(f);
  let p = point;
  if (onto) {
    const from = me.vert(onto[0]);
    const along = sub(me.vert(onto[1]), from);
    p = add(from, scale(along, dot(sub(point, from), along) / dot(along, along)));
  }
  let q = sub(p, scale(n, dot(sub(p, vs[0] ?? p), n)));
  const inside = vs.every((a, i) => dot(cross(sub(vs[(i + 1) % vs.length] ?? a, a), sub(q, a)), n) >= -1e-9);
  if (!onto && !inside) {
    let best = q;
    let bestD = Infinity;
    vs.forEach((a, i) => {
      const b = vs[(i + 1) % vs.length] ?? a;
      const ab = sub(b, a);
      const t = Math.max(0, Math.min(1, dot(sub(q, a), ab) / Math.max(1e-30, dot(ab, ab))));
      const c = add(a, scale(ab, t));
      const d = length(sub(q, c));
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    });
    q = best;
  }
  const ws = meanValue(vs, q, n);
  let u = 0, v = 0;
  ws.forEach((w, i) => {
    u += w * at(uv, (s + i) * 2);
    v += w * at(uv, (s + i) * 2 + 1);
  });
  return [f32(u), f32(v)];
}

function meanValue(vs: Vec3[], p: Vec3, n: Vec3): number[] {
  const k = vs.length;
  const d = vs.map((v) => sub(v, p));
  const r = d.map(length);
  const hit = r.findIndex((x) => x < 1e-9);
  if (hit >= 0) return vs.map((_, i) => (i === hit ? 1 : 0));
  const tanHalf = d.map((di, i) => {
    const dj = d[(i + 1) % k] ?? di;
    const c = cross(di, dj);
    const sn = dot(c, n);
    const cs = dot(di, dj);
    const a = Math.atan2(sn, cs);
    return Math.tan(a / 2);
  });
  const w = vs.map((_, i) => (at(tanHalf, (i + k - 1) % k) + at(tanHalf, i)) / at(r, i));
  const sum = w.reduce((x, y) => x + y, 0);
  if (!Number.isFinite(sum) || Math.abs(sum) < 1e-12) return vs.map((_, i) => (i === 0 ? 1 : 0));
  return w.map((x) => x / sum);
}
