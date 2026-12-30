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
  /** A place outside the face is read as the face's map goes on there */
  beyond?: boolean;
}

/**
 * Of two faces beside a beveled edge, or three at a corner, the one its middle takes its UVs from comes first, where
 * the UV map does not run on between them. On a mesh that is edited, a selected face comes before one that is not.
 * Then, as Blender is measured to choose: within one piece of the map the face with the lower material, then the one
 * whose middle lies lower (in z, then x, then y). Between two pieces the piece that stands first: they stand in the
 * order of their first faces, but the piece of the mesh's lowest face has changed places with the piece of face 1
 * (unless it holds the highest face as well), and then the piece of its highest face with the piece of face 0. A
 * face's middle is that of the box around it
 */
export function facesInOrder(me: MeshData, sides: Sides, editing: boolean): (a: number, b: number) => number {
  const left = (f: number): number => (editing && me.select && !me.select.face[f] ? 1 : 0);
  // The pieces: faces that the map runs on between, found the first time two faces are asked for
  let piece: Int32Array | undefined;
  const pieceOf = (f: number): number => {
    piece ??= piecesOf(me, sides);
    let root = f;
    while (piece[root] !== root) root = piece[root] ?? root;
    return root;
  };
  // The middle of the box around the face: Blender is measured to go by it, not by the mean of the corners
  const middles = new Map<number, Vec3>();
  const middle = (f: number): Vec3 => {
    let m = middles.get(f);
    if (!m) {
      const points = me.facePoints(f);
      const along = (k: number) => (Math.min(...points.map((q) => at(q, k))) + Math.max(...points.map((q) => at(q, k)))) / 2;
      m = [along(0), along(1), along(2)];
      middles.set(f, m);
    }
    return m;
  };
  const lower = (a: number, b: number): number => {
    const [p, q] = [middle(a), middle(b)];
    return p[2] - q[2] || p[0] - q[0] || p[1] - q[1];
  };
  // The pieces' places: in the order of their first faces; then the piece of the mesh's lowest face changes places
  // with the piece of face 1 (not when it holds the highest face too), and the piece of its highest face with the
  // piece of face 0, both by where they stood
  let place: Map<number, number> | undefined;
  const placeOf = (f: number): number => {
    if (!place) {
      const pieces: number[] = [];
      let [lowest, highest] = [0, 0];
      for (let g = 0; g < me.faceCount; g++) {
        if (pieceOf(g) === g) pieces.push(g);
        if (at(middle(g), 2) < at(middle(lowest), 2)) lowest = g;
        if (at(middle(g), 2) > at(middle(highest), 2)) highest = g;
      }
      const at0 = new Map(pieces.map((root, i) => [root, i]));
      const swap = (f: number, g: number) => {
        const [i, j] = [at0.get(pieceOf(f)) ?? 0, at0.get(pieceOf(g)) ?? 0];
        [pieces[i], pieces[j]] = [at(pieces, j), at(pieces, i)];
      };
      if (me.faceCount > 1 && pieceOf(lowest) !== pieceOf(highest)) swap(1, lowest);
      swap(0, highest);
      place = new Map(pieces.map((root, i) => [root, i]));
    }
    return place.get(pieceOf(f)) ?? 0;
  };
  return (a, b) => {
    if (a === b || left(a) !== left(b)) return left(a) - left(b);
    if (pieceOf(a) === pieceOf(b)) return (me.materialIndex[a] ?? 0) - (me.materialIndex[b] ?? 0) || lower(a, b) || a - b;
    return placeOf(a) - placeOf(b);
  };
}

/** For each face a face of its piece of the UV map, towards the one that stands for the piece */
function piecesOf(me: MeshData, sides: Sides): Int32Array {
  const piece = Int32Array.from({ length: me.faceCount }, (_, f) => f);
  const root = (f: number): number => {
    while (piece[f] !== f) f = piece[f] = piece[piece[f] ?? f] ?? f;
    return f;
  };
  for (let e = 0; e < sides.count; e++) {
    const [l, k] = [sides.first[e] ?? -1, sides.second[e] ?? -1];
    if (l < 0 || k < 0) continue;
    const [f, g] = [sides.faceOf[l] ?? 0, sides.faceOf[k] ?? 0];
    const [rf, rg] = [root(f), root(g)];
    if (rf === rg) continue;
    const start = at(me.loopStart, f);
    const next = l + 1 === start + at(me.loopTotal, f) ? start : l + 1;
    if (mapJoined(me, f, g, [at(me.loopVert, l), at(me.loopVert, next)], false)) piece[Math.max(rf, rg)] = Math.min(rf, rg);
  }
  return piece;
}

const uvAt = (me: MeshData, layer: number, f: number, v: number): [number, number] => {
  const corner = me.cornerAt(f, v);
  const uv = me.uvLayers[layer]?.uv ?? [];
  return [at(uv, corner * 2), at(uv, corner * 2 + 1)];
};

/**
 * How near the UVs of two faces at a vertex are for the map to run on between the faces: the square of their distance
 * under this. Blender is measured to change there (0.00315 runs on, 0.00317 does not; along both axes 0.00223 and 0.00224)
 */
const UV_NEAR = 1e-5;
/** How near they are for the corners of a new vertex to be evened out: under this along each axis (0.000099 is, 0.000101 is not) */
const UV_SAME = 1e-4;
const uvApart = (me: MeshData, layer: number, f: number, g: number, v: number): [number, number] => {
  const [a, b] = [uvAt(me, layer, f, v), uvAt(me, layer, g, v)];
  return [Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
};
/** Whether the UV map runs on from one face to the other at the vertices */
const uvJoined = (me: MeshData, layer: number, f: number, g: number, vertices: number[]) => vertices.every((v) => {
  const [du, dv] = uvApart(me, layer, f, g, v);
  return du * du + dv * dv < UV_NEAR;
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
    let have = planes.get(f);
    if (!have) planes.set(f, (have = planeOf(me, f)));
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
    // In 32 bits, as they are read and evened out
    const uv = new Float32Array(out.loopCount * 2);
    const joins = !isCarried(from.name);
    // The corners to even out, by their vertex, and the face each reads
    const corners = new Map<number, number[]>();
    const reader = new Int32Array(out.loopCount);
    // The faces around a vertex in groups that have it at one place of the UV map, and whether all are one group
    const groups = new Map<number, { of: number[]; one: boolean }>();
    const groupsOf = ({ v, faces }: { v: number; faces: number[] }): { of: number[]; one: boolean } => {
      let have = groups.get(v);
      if (!have) {
        const of = faces.map((f) => faces.findIndex((g) => uvApart(me, layer, f, g, v).every((d) => d < UV_SAME)));
        groups.set(v, (have = { of, one: of.every((g) => g === 0) }));
      }
      return have;
    };
    for (let f = 0; f < out.faceCount; f++) {
      const start = at(out.loopStart, f);
      out.faceVerts(f).forEach((v, i) => {
        const source = sources[f]?.[i];
        if (!source) return;
        const loop = start + i;
        const ring = rings.get(v);
        if (joins && ring && !source.alone) {
          const list = corners.get(v);
          if (list) list.push(loop);
          else corners.set(v, [loop]);
          reader[loop] = source.face;
        }
        const read = interpolateUv(me, plane(source.face), from.uv, out.vert(v), source.onto, joins ? source.beyond || (past && ring && groupsOf(ring).one) : !source.within);
        uv[loop * 2] = read[0];
        uv[loop * 2 + 1] = read[1];
      });
    }
    const even = (loops: number[]) => {
      for (const axis of [0, 1]) {
        let sum = 0;
        for (const l of loops) sum += at(uv, l * 2 + axis);
        for (const l of loops) uv[l * 2 + axis] = sum / loops.length;
      }
    };
    for (const [vertex, loops] of corners) {
      const ring = rings.get(vertex) ?? { v: 0, faces: [] };
      const { of, one } = groupsOf(ring);
      if (one) {
        even(loops);
        continue;
      }
      const setOf = (l: number) => at(of, ring.faces.indexOf(at(reader, l)));
      for (const g of new Set(loops.map(setOf))) even(loops.filter((l) => setOf(l) === g));
    }
    return new UvLayer(from.name, uv);
  });
}

/** The area of a polygon seen square to a face, its points outside the face moved onto the border */
export function areaOn(me: MeshData, f: number, points: Vec3[]): number {
  const { places, normal: n } = planeOf(me, f);
  const from: Vec3 = [val(places, 0), val(places, 1), val(places, 2)];
  const on = points.map((p) => {
    const q = sub(p, scale(n, dot(sub(p, from), n)));
    return isInside(places, n, q) ? q : onBorder(places, q);
  });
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
  /** The same where they are, as the face need not be flat */
  corners: Float64Array;
  normal: Vec3;
  /** Its first corner in the mesh */
  first: number;
}
const planeOf = (me: MeshData, f: number): Plane => {
  const co = me.facePoints(f);
  const normal = me.faceNormal(f);
  const onPlane = (p: Vec3) => sub(p, scale(normal, dot(sub(p, co[0] ?? p), normal)));
  return { places: Float64Array.from(co.map(onPlane).flat()), corners: Float64Array.from(co.flat()), normal, first: at(me.loopStart, f) };
};

/**
 * A point's UV in a face of the original mesh, by mean value coordinates in the face's plane. The point is first moved
 * onto the edge given, no farther than its ends; without one, a point outside the face goes to its border, unless it is free
 */
function interpolateUv(me: MeshData, { places, corners, normal: n, first }: Plane, uv: ArrayLike<number>, point: Vec3, onto: [number, number] | undefined, free = false): [number, number] {
  if (!uv.length) return [0, 0];
  let p = point;
  if (onto) {
    const from = me.vert(onto[0]);
    const along = sub(me.vert(onto[1]), from);
    p = add(from, scale(along, Math.min(1, Math.max(0, dot(sub(point, from), along) / dot(along, along)))));
  }
  const square = (a: Vec3): Vec3 => sub(a, scale(n, dot(sub(a, [at(places, 0), at(places, 1), at(places, 2)]), n)));
  let q = square(p);
  // The nearest point of the border itself, which need not lie in the plane
  if (!onto && !free && !isInside(places, n, q)) q = square(onBorder(corners, p));
  const ws = meanValue(places, q, n);
  let u = 0, v = 0;
  for (let i = 0; i < ws.length; i++) {
    u += val(ws, i) * at(uv, (first + i) * 2);
    v += val(ws, i) * at(uv, (first + i) * 2 + 1);
  }
  return [f32(u), f32(v)];
}

/** Whether a point of the face's plane is on the outer side of no edge's line */
function isInside(places: Float64Array, n: Vec3, [x, y, z]: Vec3): boolean {
  for (let i = 0; i < places.length; i += 3) {
    const j = i + 3 === places.length ? 0 : i + 3;
    const ax = val(places, i), ay = val(places, i + 1), az = val(places, i + 2);
    const bx = val(places, j) - ax, by = val(places, j + 1) - ay, bz = val(places, j + 2) - az;
    const px = x - ax, py = y - ay, pz = z - az;
    if ((by * pz - bz * py) * n[0] + (bz * px - bx * pz) * n[1] + (bx * py - by * px) * n[2] < -1e-9) return false;
  }
  return true;
}

/** The point of a face's border that is nearest to a point */
function onBorder(corners: Float64Array, [x, y, z]: Vec3): Vec3 {
  let best: Vec3 = [x, y, z];
  let bestD = Infinity;
  for (let i = 0; i < corners.length; i += 3) {
    const j = i + 3 === corners.length ? 0 : i + 3;
    const ax = val(corners, i), ay = val(corners, i + 1), az = val(corners, i + 2);
    const bx = val(corners, j) - ax, by = val(corners, j + 1) - ay, bz = val(corners, j + 2) - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by + (z - az) * bz) / Math.max(1e-30, bx * bx + by * by + bz * bz)));
    const cx = ax + bx * t, cy = ay + by * t, cz = az + bz * t;
    const d = (x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz);
    if (d < bestD) {
      bestD = d;
      best = [cx, cy, cz];
    }
  }
  return best;
}

/** For meanValue: how far each corner is, and the tangent of half the angle to the next. Made once, as making them for each point takes longer than the sums */
let [far, tanHalf] = [new Float64Array(16), new Float64Array(16)];
/** How much of each corner is in a point of the face's plane: written out, as a large face is gone round once for each of its corners */
export function meanValue(places: Float64Array, [px, py, pz]: Vec3, [nx, ny, nz]: Vec3): Float64Array {
  const k = places.length / 3;
  const out = new Float64Array(k);
  if (far.length < k) [far, tanHalf] = [new Float64Array(k * 2), new Float64Array(k * 2)];
  const r = far;
  for (let i = 0; i < k; i++) {
    const x = val(places, i * 3) - px, y = val(places, i * 3 + 1) - py, z = val(places, i * 3 + 2) - pz;
    r[i] = Math.sqrt(x * x + y * y + z * z);
    // At a corner, as near as 32 bits have it, the point is that corner's alone
    if (val(r, i) < 1e-6) return out.fill(0).fill(1, i, i + 1);
  }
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
  for (let i = 0; i < k; i++) out[i] = val(out, i) / sum;
  return out;
}
