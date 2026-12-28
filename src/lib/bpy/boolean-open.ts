// A Boolean of meshes that are not closed: Manifold cuts them with a tent over each opening, and the pieces between the
// real cuts are taken or left by whether the other mesh is around them, as Blender does
import { add, at, cross, dot, length, polygonNormal, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { EdgeMap, Edges } from './rows';
import type { TriTree } from './tri-tree';

/** What closes an opening: a point out over the middle of its rim, and triangles from there to the rim's edges */
export interface Lid {
  top: Vec3;
  tris: number[];
}
/** joined: the vertex that stands for each at its place. height: of the point, against the size of the rim; no round one by itself, so that a tent's sides run along nothing */
export function lidsOf(m: MeshData, tris: number[], joined: (v: number) => number, height = 0.7321): Lid[] {
  const size = m.vertCount;
  const open = new Map<number, [number, number]>();
  for (let i = 0; i < tris.length; i++) {
    const [v, w] = [at(tris, i), at(tris, i % 3 === 2 ? i - 2 : i + 1)];
    const [a, b] = [joined(v), joined(w)];
    if (!open.delete(b * size + a)) open.set(a * size + b, [v, w]);
  }
  // From each rim vertex the edges that go on, the other way round than the faces have them
  const from = new Map<number, [number, number][]>();
  for (const [v, w] of open.values()) from.set(joined(w), [...(from.get(joined(w)) ?? []), [w, v]]);
  const lids: Lid[] = [];
  for (const [start, edges] of from) while (edges.length) {
    const rim: [number, number][] = [];
    for (let v = start, e = edges.pop(); e; e = v === start ? undefined : from.get(v)?.pop()) {
      rim.push(e);
      v = joined(e[1]);
    }
    const points = rim.map(([v]) => m.vert(v));
    const middle = scale(points.reduce(add), 1 / points.length);
    const reach = height * points.reduce((r, p) => Math.max(r, length(sub(p, middle))), 0);
    lids.push({ top: add(middle, scale(polygonNormal(points), reach)), tris: rim.flatMap(([v, w]) => [v, w, size + lids.length]) });
  }
  return lids;
}

/** Triangles with the face each is of */
export interface Cut {
  numTri: number;
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  faceID: Uint32Array;
}
/** Whether a face is of the first mesh or, 1, another, and how it faces; none for one of a lid */
type Owner = (id: number) => { mesh: number; normal: Vec3 } | undefined;

/**
 * The result, from all pieces of both meshes: outside, those of their union, and inside, those of what they share.
 * real: the first mesh and the others. idle: whether nothing was cut. split: whether what is partly inside had to go one way
 */
export function openResult(outside: Cut, inside: Cut, op: string, ownerOf: Owner, real: [TriTree[], TriTree[]]): { cut: Cut; idle: boolean; split: boolean } {
  const co: number[] = [];
  const places = new Map<string, number>();
  const tris: { v: [number, number, number]; id: number; mesh: number; normal: Vec3 }[] = [];
  // The edges where the two meshes cut each other
  const seams = new Edges();
  for (const cut of [outside, inside]) {
    const vert = Array.from({ length: cut.vertProperties.length / 3 }, (_, v) => {
      const p = [...cut.vertProperties.subarray(v * 3, v * 3 + 3)];
      const place = p.join();
      const known = places.get(place) ?? places.size;
      if (known === places.size) {
        places.set(place, known);
        co.push(...p);
      }
      return known;
    });
    const beside = new EdgeMap<number>();
    for (let t = 0; t < cut.numTri; t++) {
      const id = at(cut.faceID, t);
      const [a, b, c] = [0, 1, 2].map((i) => at(vert, at(cut.triVerts, t * 3 + i)));
      if (a === undefined || b === undefined || c === undefined) continue;
      const owner = ownerOf(id);
      const mesh = owner?.mesh ?? -1;
      for (const [v, w] of [[a, b], [b, c], [c, a]] as const) {
        const other = beside.get(v, w);
        if (other === undefined) beside.set(v, w, mesh);
        else if (mesh >= 0 && other >= 0 && other !== mesh) seams.of(v, w);
      }
      if (owner) tris.push({ v: [a, b, c], id, ...owner });
    }
  }
  const vert = (v: number): Vec3 => [at(co, v * 3), at(co, v * 3 + 1), at(co, v * 3 + 2)];
  // The pieces of each mesh that only edges other than those cuts part
  const part = tris.map((_, i) => i);
  const partOf = (i: number): number => {
    let p = i;
    while (at(part, p) !== p) p = part[p] = at(part, at(part, p));
    return p;
  };
  // By the mesh the triangle is of
  const across = [new EdgeMap<number>(), new EdgeMap<number>()];
  tris.forEach(({ v: [a, b, c], mesh }, i) => {
    for (const [v, w] of [[a, b], [b, c], [c, a]] as const) {
      if (seams.has(v, w)) continue;
      const other = across[mesh]?.get(v, w);
      if (other === undefined) across[mesh]?.set(v, w, i);
      else part[partOf(i)] = partOf(other);
    }
  });
  // Whole pieces stay or go, by where most of their area is
  const pieces = new Map<number, number[]>();
  tris.forEach((_, i) => {
    const piece = pieces.get(partOf(i));
    if (piece) piece.push(i);
    else pieces.set(partOf(i), [i]);
  });
  let split = false;
  const kept = [...pieces.values()].flatMap((of) => {
    const mesh = tris[at(of, 0)]?.mesh ?? 0;
    const within = op === 'INTERSECT' || (op === 'DIFFERENCE' && mesh > 0);
    let [all, right] = [0, 0];
    for (let k = 0; k < of.length; k += Math.ceil(of.length / SAMPLES)) {
      const [a, b, c] = (tris[at(of, k)]?.v ?? [0, 0, 0]).map(vert);
      if (!a || !b || !c) continue;
      const size = length(cross(sub(b, a), sub(c, a)));
      const seen = Math.max(...(real[1 - mesh] ?? []).map((tree) => fromBehind(tree, scale(add(add(a, b), c), 1 / 3))));
      all += size;
      if (within ? seen >= INSIDE : seen < 1) right += size;
    }
    split ||= right > 0 && right < all;
    return right > all / 2 ? of : [];
  }).sort((i, j) => i - j).flatMap((i) => tris[i] ?? []);
  const triVerts = kept.flatMap(({ v: [a, b, c], mesh, normal }) => {
    const facing = dot(cross(sub(vert(b), vert(a)), sub(vert(c), vert(a))), normal) >= 0;
    return facing === (op === 'DIFFERENCE' && mesh > 0) ? [a, c, b] : [a, b, c];
  });
  return { split, idle: !seams.count, cut: { numTri: kept.length, vertProperties: Float32Array.from(co), triVerts: Uint32Array.from(triVerts), faceID: Uint32Array.from(kept, (t) => t.id) } };
}

/** At how many of its triangles a piece is asked where it is */
const SAMPLES = 50;
/** The six ways along the axes, aslant as Blender's are, so that none runs along a face or an edge */
const WAYS = [1, -1].flatMap((s): Vec3[] => [[s, s * 0.05, s * 0.01], [s * 0.01, s, s * 0.05], [s * 0.05, s * 0.01, s]]);
/** On how many of the ways the first face met is seen from behind. A mesh that may have openings has a point inside from half of them on, and one outside where there is none, as in Blender: what is neither goes in every operation */
function fromBehind(tree: TriTree, p: Vec3): number {
  return WAYS.filter((way) => {
    const { tri } = tree.ahead(p, way, Infinity);
    return tri >= 0 && dot(tree.normal(tri), way) > 0;
  }).length;
}
const INSIDE = WAYS.length / 2;
