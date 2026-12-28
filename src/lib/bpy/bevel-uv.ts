// A bevel's UVs, as Blender gives them: each corner of a new face reads one face of the original, and where
// the faces around a vertex are joined in the UV map, the corners of a new vertex are evened out. The weights of
// its vertex groups come from one of the faces
import { groupOf, isOfColors, isOfVertices } from './carry';
import { isCarried, UvLayer } from './columns';
import { add, at, cross, dot, f32, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Sides } from './sides';

/** Where the UVs of a new face's corner come from */
export interface UvSource {
  /** The face of the original that is read */
  face: number;
  /** The edge, by its vertices, that the corner is moved onto; none: its own place, seen square to the face */
  onto?: [number, number] | undefined;
  /** Not evened out with the vertex's other corners */
  alone?: boolean;
  /** A place outside the face goes to its border, where what is read is no UV map */
  within?: boolean;
}

/** Of two faces beside a beveled edge, or three at a corner, the one its middle takes its UVs from comes first */
export function facesInOrder(me: MeshData, sides: Sides, editing: boolean): (a: number, b: number) => number {
  const middles = Array.from({ length: me.faceCount }, (_, f) => {
    const co = me.facePoints(f);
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
  for (const [e, ends] of sides.edges.ends.entries()) {
    const [a, b] = sides.facesOn(e);
    if (a === undefined || b === undefined || !mapJoined(me, a, b, ends, false)) continue;
    beside.set(a, [...(beside.get(a) ?? []), b]);
    beside.set(b, [...(beside.get(b) ?? []), a]);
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
  const chosen = (f: number) => Number(!editing || (me.select?.face[f] ?? true));
  return (a, b) => {
    const [ma = [], mb = []] = [middles[a], middles[b]];
    const axis = ma.findIndex((x, i) => x !== mb[i]);
    return chosen(b) - chosen(a) || at(island, a) - at(island, b) || at(me.materialIndex, a) - at(me.materialIndex, b) || (axis < 0 ? a - b : at(ma, axis) - at(mb, axis));
  };
}

const uvAt = (me: MeshData, layer: number, f: number, v: number): [number, number] => {
  const corner = me.cornerAt(f, v);
  const uv = me.uvLayers[layer]?.uv ?? [];
  return [at(uv, corner * 2), at(uv, corner * 2 + 1)];
};

/** Whether the UV map runs on from one face to the other at the vertices */
const uvJoined = (me: MeshData, layer: number, f: number, g: number, vertices: number[]) => vertices.every((v) => {
  const [a, b] = [uvAt(me, layer, f, v), uvAt(me, layer, g, v)];
  return Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4;
});

/** Whether the UV maps run on from one face to another at these vertices, as where there is none; and the colors of the corners, if asked */
export const mapJoined = (me: MeshData, f: number, g: number, vertices: number[], colors = true): boolean =>
  me.uvLayers.every((l, i) => (isCarried(l.name) && !(colors && isOfColors(l.name))) || uvJoined(me, i, f, g, vertices));

/**
 * Fills the new mesh's UV maps, and the layers that carry what its vertices have. rings: for each new vertex at a beveled one,
 * that vertex and the faces around it, each beside the next. kept: the new index of each vertex that stays. reads: the
 * face some new vertices take what they have from; the others take it as the last corner made of them reads. past: whether
 * a face is read past its border where the map runs on all around the vertex
 */
export function bevelUvs(me: MeshData, out: MeshData, sources: UvSource[][], rings: Map<number, { v: number; faces: number[] }>, kept: number[], reads: Map<number, number>, past = false): void {
  out.activeUv = me.activeUv;
  out.renderUv = Math.max(0, me.renderUv);
  const planes = new Map<number, Plane>();
  const plane = (f: number): Plane => {
    const have = planes.get(f) ?? planeOf(me, f);
    planes.set(f, have);
    return have;
  };
  const ofVertices = (from: UvLayer): UvLayer => {
    const group = groupOf(from.name) !== undefined;
    const w = new Map<number, [number, number]>();
    me.loopVert.forEach((v, l) => {
      const to = kept[v];
      if (to !== undefined) w.set(to, [at(from.uv, l * 2), at(from.uv, l * 2 + 1)]);
    });
    const read = new Map<number, UvSource>();
    for (let f = 0; f < out.faceCount; f++) {
      const vs = out.faceVerts(f);
      const made = vs.some((v) => rings.has(v));
      vs.forEach((v, i) => {
        const source = sources[f]?.[i];
        if (rings.has(v) && source) read.set(v, source);
        // A weight of 0 beside what is beveled takes the vertex out of the group
        else if (group && made && w.get(v)?.[0] === 0) w.set(v, [0, 0]);
      });
    }
    for (const [v, { face, onto }] of read) {
      const [x, y] = interpolateUv(me, plane(reads.get(v) ?? face), from.uv, out.vert(v), onto, true);
      // A weight under 0, from outside the face, is kept as 0
      w.set(v, group ? (Math.abs(x) > 1e-6 ? [Math.max(0, x), 1] : [0, 0]) : [x, y]);
    }
    return new UvLayer(from.name, Array.from(out.loopVert, (v) => w.get(v) ?? [0, 0]).flat());
  };
  out.uvLayers = me.uvLayers.map((from, layer) => {
    if (isOfVertices(from.name)) return ofVertices(from);
    const uv: number[] = [];
    const joins = !isCarried(from.name);
    const corners = new Map<number, { face: number; loop: number }[]>();
    // The faces around a vertex in groups that have it at one place of the UV map
    const groups = new Map<number, number[]>();
    const groupsOf = ({ v, faces }: { v: number; faces: number[] }): number[] => {
      const have = groups.get(v) ?? faces.map((f) => faces.findIndex((g) => uvJoined(me, layer, f, g, [v])));
      groups.set(v, have);
      return have;
    };
    for (let f = 0; f < out.faceCount; f++) {
      out.faceVerts(f).forEach((v, i) => {
        const source = sources[f]?.[i];
        if (!source) return;
        const ring = rings.get(v);
        if (joins && ring && !source.alone) corners.set(v, [...(corners.get(v) ?? []), { face: source.face, loop: uv.length / 2 }]);
        uv.push(...interpolateUv(me, plane(source.face), from.uv, out.vert(v), source.onto, joins ? past && ring && groupsOf(ring).every((g) => g === 0) : !source.within));
      });
    }
    for (const [vertex, list] of corners) {
      const ring = rings.get(vertex) ?? { v: 0, faces: [] };
      const group = groupsOf(ring);
      const setOf = (face: number) => at(group, ring.faces.indexOf(face));
      for (const g of new Set(list.map((x) => setOf(x.face)))) {
        const same = list.filter((x) => setOf(x.face) === g);
        for (const axis of [0, 1]) {
          const mean = f32(same.reduce((sum, x) => sum + at(uv, x.loop * 2 + axis), 0) / same.length);
          for (const x of same) uv[x.loop * 2 + axis] = mean;
        }
      }
    }
    return new UvLayer(from.name, uv);
  });
}

/** The area of a polygon seen square to a face, its points outside the face moved onto the border */
export function areaOn(me: MeshData, f: number, points: Vec3[]): number {
  const { places, normal: n } = planeOf(me, f);
  const from: Vec3 = [val(places, 0), val(places, 1), val(places, 2)];
  const on = points.map((p) => inFace(places, n, sub(p, scale(n, dot(sub(p, from), n)))));
  let sum = 0;
  on.forEach((p, i) => (sum += dot(cross(sub(p, from), sub(on[(i + 1) % on.length] ?? p, from)), n)));
  return Math.abs(sum) / 2;
}

/** What reads a layer of corners at a point of a face, seen square to it */
export function readingFace(me: MeshData, f: number): (uv: ArrayLike<number>, p: Vec3) => [number, number] {
  const plane = planeOf(me, f);
  return (uv, p) => interpolateUv(me, plane, uv, p, undefined, true);
}

/** at() for these arrays alone, which is far faster where it is called millions of times */
const val = (a: Float64Array, i: number): number => a[i] ?? 0;

/** A face to read UVs from: its corners' places in its plane one after the other, as a face with holes cut in it has thousands of them */
interface Plane {
  places: Float64Array;
  normal: Vec3;
  /** Its first corner in the mesh */
  first: number;
}
const planeOf = (me: MeshData, f: number): Plane => {
  const co = me.facePoints(f);
  const normal = me.faceNormal(f);
  const onPlane = (p: Vec3) => sub(p, scale(normal, dot(sub(p, co[0] ?? p), normal)));
  return { places: Float64Array.from(co.map(onPlane).flat()), normal, first: at(me.loopStart, f) };
};

/**
 * A point's UV in a face of the original mesh, by mean value coordinates in the face's plane. The point is first moved
 * onto the edge given, whose line may leave the face; without one, a point outside the face goes to its border, unless it is free
 */
function interpolateUv(me: MeshData, { places, normal: n, first }: Plane, uv: ArrayLike<number>, point: Vec3, onto: [number, number] | undefined, free = false): [number, number] {
  if (!uv.length) return [0, 0];
  let p = point;
  if (onto) {
    const from = me.vert(onto[0]);
    const along = sub(me.vert(onto[1]), from);
    p = add(from, scale(along, dot(sub(point, from), along) / dot(along, along)));
  }
  let q = sub(p, scale(n, dot(sub(p, [at(places, 0), at(places, 1), at(places, 2)]), n)));
  if (!onto && !free) q = inFace(places, n, q);
  const ws = meanValue(places, q, n);
  let u = 0, v = 0;
  for (let i = 0; i < ws.length; i++) {
    u += val(ws, i) * at(uv, (first + i) * 2);
    v += val(ws, i) * at(uv, (first + i) * 2 + 1);
  }
  return [f32(u), f32(v)];
}

/** The point, or the nearest one of the border when it is on the outer side of any edge's line */
function inFace(places: Float64Array, n: Vec3, q: Vec3): Vec3 {
  const [x, y, z] = q;
  let inside = true;
  let best = q;
  let bestD = Infinity;
  for (let i = 0; i < places.length; i += 3) {
    const j = i + 3 === places.length ? 0 : i + 3;
    const ax = val(places, i), ay = val(places, i + 1), az = val(places, i + 2);
    const bx = val(places, j) - ax, by = val(places, j + 1) - ay, bz = val(places, j + 2) - az;
    const px = x - ax, py = y - ay, pz = z - az;
    inside &&= (by * pz - bz * py) * n[0] + (bz * px - bx * pz) * n[1] + (bx * py - by * px) * n[2] >= -1e-9;
    const t = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / Math.max(1e-30, bx * bx + by * by + bz * bz)));
    const cx = ax + bx * t, cy = ay + by * t, cz = az + bz * t;
    const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz));
    if (d < bestD) {
      bestD = d;
      best = [cx, cy, cz];
    }
  }
  return inside ? q : best;
}

/** How much of each corner is in a point of the face's plane: written out, as a large face is gone round once for each of its corners */
export function meanValue(places: Float64Array, [px, py, pz]: Vec3, [nx, ny, nz]: Vec3): Float64Array {
  const k = places.length / 3;
  const out = new Float64Array(k);
  const r = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    const x = val(places, i * 3) - px, y = val(places, i * 3 + 1) - py, z = val(places, i * 3 + 2) - pz;
    r[i] = Math.sqrt(x * x + y * y + z * z);
    // At a corner, as near as 32 bits have it, the point is that corner's alone
    if (val(r, i) < 1e-6) return out.fill(0).fill(1, i, i + 1);
  }
  const tanHalf = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    const j = ((i + 1) % k) * 3;
    const ax = val(places, i * 3) - px, ay = val(places, i * 3 + 1) - py, az = val(places, i * 3 + 2) - pz;
    const bx = val(places, j) - px, by = val(places, j + 1) - py, bz = val(places, j + 2) - pz;
    const sn = (ay * bz - az * by) * nx + (az * bx - ax * bz) * ny + (ax * by - ay * bx) * nz;
    tanHalf[i] = Math.tan(Math.atan2(sn, ax * bx + ay * by + az * bz) / 2);
  }
  let sum = 0;
  for (let i = 0; i < k; i++) {
    out[i] = (val(tanHalf, (i + k - 1) % k) + val(tanHalf, i)) / val(r, i);
    sum += val(out, i);
  }
  if (!Number.isFinite(sum) || Math.abs(sum) < 1e-12) return out.fill(0).fill(1, 0, 1);
  return out.map((x) => x / sum);
}
