// bmesh.ops.dissolve_degenerate: short edges go, and so do the parts of faces that are thinner than the distance
import { faceSplit } from './bmesh-utils';
import { weld, type BMEdge, type BMesh, type BMFace, type BMVert } from './bmesh';
import { add, f32v, length, scale, sub, type Vec3 } from './math';
import { cutEdge } from './subdivide';

export function dissolveDegenerate(bm: BMesh, edges: BMEdge[], dist: number): void {
  const short = (e: BMEdge): boolean => length(sub(e.v1.co, e.v2.co)) < dist;
  collapse(bm, edges.filter(short));
  // The edges made anew as vertices became one are not among those given: Blender leaves what is thin along them
  const own = new Set(edges.filter((e) => e.alive));
  const across = new Set<BMEdge>();
  // A face's corner is looked at with the edge that follows it
  for (const e of own) for (const { face, i } of bm.loopsOfEdge(e).sort((a, b) => a.face.slot - b.face.slot)) {
    const edge = cutSpike(bm, face, i, dist, own);
    if (edge) across.add(edge);
  }
  collapse(bm, [...across].filter(short));
}

/** Where the two edges from a face's corner run within the distance of each other: cuts the longer one as far out as the shorter one ends, and the face between the two places. Gives the edge between them */
function cutSpike(bm: BMesh, f: BMFace, i: number, dist: number, own: Set<BMEdge>): BMEdge | undefined {
  const [before, v, after] = [f.verts.at(i - 1), f.verts[i], f.verts[(i + 1) % f.verts.length]];
  if (!before || !v || !after) return undefined;
  const [e1, e2] = [bm.edgeBetween(before, v), bm.edgeBetween(v, after)];
  if (!e1 || !e2 || !own.has(e1) || !own.has(e2)) return undefined;
  const [d1, d2] = [sub(before.co, v.co), sub(after.co, v.co)];
  const cutsFirst = length(d1) > length(d2);
  const [near, far] = cutsFirst ? [d2, d1] : [d1, d2];
  const place = scale(far, length(near) / length(far));
  if (length(near) < dist || length(sub(place, near)) >= dist) return undefined;
  const cut = length(sub(place, far)) < dist ? undefined : cutEdge(bm, cutsFirst ? e1 : e2, 1, v).verts[0];
  if (cut) cut.co = f32v(add(v.co, place));
  const [from, to] = cutsFirst ? [cut ?? before, after] : [before, cut ?? after];
  if (!bm.edgeBetween(from, to)) faceSplit(f, from, to, [], true, undefined);
  return bm.edgeBetween(from, to);
}

/** Edges that touch become one vertex at the mean of their ends: the first end of the last edge reached from the first of them */
export function collapse(bm: BMesh, edges: BMEdge[]): void {
  const left = new Set(edges);
  const into = new Map<BMVert, BMVert>();
  for (const first of edges) {
    if (!left.has(first)) continue;
    const group = new Set<BMEdge>();
    const verts = new Set([first.v1]);
    for (const v of verts) for (const e of v.edges) {
      if (!left.delete(e)) continue;
      group.add(e);
      verts.add(e.v1).add(e.v2);
    }
    const ends = [...group].flatMap((e): Vec3[] => [e.v1.co, e.v2.co]);
    const stays = [...group].at(-1)?.v1 ?? first.v1;
    stays.co = f32v(scale(ends.reduce(add), 1 / ends.length));
    for (const v of verts) if (v !== stays) into.set(v, stays);
  }
  weld(bm, into);
}
