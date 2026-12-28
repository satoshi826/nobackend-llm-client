// bmesh.ops.find_doubles, pointmerge and collapse: which vertices become one, and where
import { weld, type BMEdge, type BMesh, type BMFace, type BMVert } from './bmesh';
import { connectedTargets, doubleTargets } from './doubles';
import { isOfColors } from './carry';
import { add, at, f32, f32v, scale, type Vec3 } from './math';

/**
 * Each vertex that has another within the distance, and the one it would merge into. The kept ones stay where they are.
 * connected: only vertices that others of the given ones within the distance link, by edges or across faces
 */
export function findDoubles(verts: BMVert[], dist: number, kept: Set<BMVert>, connected: boolean): [BMVert, BMVert][] {
  const places = verts.map((v) => v.co);
  const stays = new Set(verts.flatMap((v, i) => (kept.has(v) ? [i] : [])));
  const index = new Map(verts.map((v, i) => [v, i]));
  const beside = (i: number): number[] => {
    const v = verts[i];
    return v ? [...v.edges.map((e) => e.other(v)), ...v.faces.flatMap((f) => f.verts)].flatMap((w) => index.get(w) ?? []) : [];
  };
  const targets = connected ? connectedTargets(places, dist, stays, beside) : doubleTargets(places, dist, stays);
  return [...targets].flatMap(([i, j]): [BMVert, BMVert][] => {
    const [v, into] = [verts[i], verts[j]];
    return v && into ? [[v, into]] : [];
  });
}

/** All into the target, which stays where it is, or without one into the first of them, which goes to the place */
export function pointMerge(bm: BMesh, verts: BMVert[], co: Vec3, target: BMVert | undefined): void {
  const into = target ?? verts[0];
  if (!into) return;
  if (!target) into.co = f32v([...co]);
  weld(bm, new Map(verts.flatMap((v) => (v === into ? [] : [[v, into]]))));
}

/** Of the corners at some edges, those that hang together in a layer, as in a UV map, go to the middle of the space they take up there */
function gather(bm: BMesh, edges: BMEdge[], layer: string): void {
  const ends = new Set(edges.flatMap((e) => [e.v1, e.v2]));
  const spots = new Map<BMVert, Map<string, Spot>>();
  /** What the corners of a vertex have at one place */
  const spotOf = (f: BMFace, v: BMVert): Spot => {
    const i = f.verts.indexOf(v) * 2;
    const uv = f.uv.get(layer)?.slice(i, i + 2) ?? [0, 0];
    const own = spots.get(v) ?? new Map<string, Spot>();
    const spot = own.get(uv.join()) ?? { uv, corners: [], beside: new Set() };
    spots.set(v, own.set(uv.join(), spot));
    return spot;
  };
  for (const v of ends) for (const f of v.faces) spotOf(f, v).corners.push({ f, i: f.verts.indexOf(v) * 2 });
  for (const e of edges) for (const f of bm.facesOfEdge(e)) {
    const [a, b] = [spotOf(f, e.v1), spotOf(f, e.v2)];
    a.beside.add(b);
    b.beside.add(a);
  }
  const left = new Set([...spots.values()].flatMap((own) => [...own.values()]));
  for (const spot of left) {
    const group = new Set([spot]);
    for (const x of group) for (const y of x.beside) group.add(y);
    const middle = [0, 1].map((k) => {
      const all = [...group].map(({ uv }) => at(uv, k));
      return f32((Math.min(...all) + Math.max(...all)) / 2);
    });
    for (const x of group) {
      left.delete(x);
      for (const { f, i } of x.corners) f.uv.get(layer)?.splice(i, 2, ...middle);
    }
  }
}
interface Spot {
  uv: number[];
  corners: { f: BMFace; i: number }[];
  beside: Set<Spot>;
}

/** The vertices that edges link become one, in the mean of the edges' ends; with uvs their corners' UVs and colors do too */
export function collapseEdges(bm: BMesh, edges: BMEdge[], uvs: boolean): void {
  if (uvs) for (const layer of bm.cornerLayers) if (bm.uvLayers.includes(layer) || isOfColors(layer)) gather(bm, edges, layer);
  const left = new Set(edges.toSorted((a, b) => a.slot - b.slot));
  const target = new Map<BMVert, BMVert>();
  for (const start of left) {
    // Edge after edge, nearest first. A set gives what is added while it is gone through too
    const group = new Set([start]);
    for (const e of group) {
      left.delete(e);
      for (const v of [e.v1, e.v2]) for (const x of bm.edgesOfVert(v)) if (left.has(x)) group.add(x);
    }
    const ends = [...group].flatMap((e) => [e.v1, e.v2]);
    // The last one's first end stays, as in Blender
    const into = ends.at(-2);
    if (!into) continue;
    into.co = f32v(scale(ends.map((v) => v.co).reduce(add), 1 / ends.length));
    for (const v of ends) if (v !== into) target.set(v, into);
  }
  weld(bm, target);
}
