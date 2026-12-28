// bmesh.ops.offset_edgeloops: a strip without width on both sides of edges, for a script to slide apart afterwards
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { edgeSplit, faceSplit } from './bmesh-utils';
import { takeOut } from './dissolve';
import { add, f32v, sub } from './math';

/** Gives the edges beside the given ones; `caps` runs them around the ends of a line too */
export function offsetEdges(bm: BMesh, given: BMEdge[], caps: boolean): BMEdge[] {
  const marked = new Set(given);
  // Every other edge at their vertices is cut there, right beside the vertex; its near part, for each vertex
  const near = new Map<BMVert, Set<BMEdge>>();
  const far = new Map<BMEdge, BMEdge>();
  const ends = [...new Set(given.flatMap((e) => [e.v1, e.v2]))];
  // One with no other edge gives its place in the row to the last, as in Blender
  for (let i = 0; i < ends.length; i++) if (ends[i]?.edges.every((e) => marked.has(e))) ends.splice(i, 1, ...ends.splice(-1));
  for (const v of ends) near.set(v, new Set(v.edges.filter((e) => !marked.has(e))));
  for (const [v, edges] of near) {
    const parts = new Set<BMEdge>();
    for (const e of edges) {
      // Cut from its other end already, this end is with the part made then
      const part = far.get(e) ?? e;
      const away = part.other(v);
      const { edge, vert } = edgeSplit(part, away, 1);
      vert.co = f32v(add(away.co, f32v(sub(v.co, away.co))));
      far.set(e, edge);
      parts.add(part);
    }
    near.set(v, parts);
  }
  const around = (v: BMVert): boolean => caps || v.edges.filter((e) => marked.has(e)).length > 1;
  const made = new Set<BMEdge>();
  for (const [v, edges] of near)
    // From its second edge round, as Blender numbers the faces
    for (const e of [...v.edges.slice(1), ...v.edges.slice(0, 1)].filter((x) => edges.has(x)))
      for (const { face, i } of bm.loopsOfEdge(e)) if (face.verts[i] === v) for (const cut of cutBeside(bm, face, i, marked, around(v))) made.add(cut);
  for (const [v, edges] of near) if (!around(v)) for (const e of edges) if (e.other(v).edges.length === 2) takeOut(bm, e.other(v));
  return [...made];
}

/** Cuts a face from where it comes to the given edges that end at a corner to where it leaves that; around a corner without one too, if asked */
function cutBeside(bm: BMesh, face: BMFace, i: number, marked: Set<BMEdge>, around: boolean): BMEdge[] {
  const at = (back: number): BMVert | undefined => face.verts.at(i - back);
  let back = 0;
  for (let e = edgeOf(bm, at(0), at(1)); e && marked.has(e); e = edgeOf(bm, at(back), at(back + 1))) back++;
  const [start, end] = [at(back + 1), face.verts[(i + 1) % face.verts.length]];
  if (!start || !end || (!back && !around)) return [];
  const between = Array.from({ length: back + 1 }, (_, k) => at(back - k)).slice(1, -1).filter((v) => !!v);
  const { face: rest, corner } = faceSplit(face, start, end, between.map((v) => [...v.co]), true, undefined);
  const beside = (k: number): BMVert | undefined => rest.verts[(corner + k) % rest.verts.length];
  return Array.from({ length: between.length + 1 }, (_, k) => edgeOf(bm, beside(k), beside(k + 1))).filter((e) => !!e);
}

const edgeOf = (bm: BMesh, a: BMVert | undefined, b: BMVert | undefined): BMEdge | undefined => a && b && bm.edgeBetween(a, b);
