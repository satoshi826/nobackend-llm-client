// bpy.ops.mesh.subdivide_edgering: rings of quads cut across, from one of the edges between them to the next. What is
// made comes in Blender's order
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { cutEdge, joinTo } from './subdivide';

/** Cuts the rings of quads that lie between edges, each edge from its second end on */
export function subdivideRings(bm: BMesh, edges: BMEdge[], cuts: number): void {
  const given = new Set(edges);
  const crossed = (f: BMFace) => bm.faceEdges(f).filter((e) => given.has(e));
  const across = (e: BMEdge): { f: BMFace; to: BMEdge }[] =>
    bm.facesOfEdge(e).flatMap((f) => {
      const [x, y, more] = f.verts.length === 4 ? crossed(f) : [];
      const to = x === e ? y : x;
      return x && y && to && !more && ![x.v1, x.v2].some((v) => v === y.v1 || v === y.v2) ? [{ f, to }] : [];
    });
  const walk = (from: BMEdge, next: BMEdge | undefined): BMEdge[] => {
    const out: BMEdge[] = [];
    for (let [was, e] = [from, next]; e && e !== from; [was, e] = [e, across(e).find(({ to }) => to !== was)?.to]) out.push(e);
    return out;
  };
  const done = new Set<BMEdge>();
  // The first edge along a ring says which way it runs. One that closes begins at that edge's second end
  for (const side of bm.edges.all) {
    const [first, next] = given.has(side) ? [] : [side.v2, side.v1].map((v) => bm.edgesOfVert(v).find((e) => given.has(e) && across(e).some(({ f, to }) => [to.v1, to.v2].includes(side.other(v)) && bm.faceEdges(f).includes(side))));
    if (!first || !next || done.has(first)) continue;
    const ahead = walk(next, first);
    const behind = across(next).filter(({ to }) => to !== first).flatMap(({ to }) => walk(next, to)).filter((e) => !ahead.includes(e));
    const ring = [...behind.reverse(), next, ...ahead];
    if (across(next).some(({ to }) => to !== first && ahead.includes(to))) ring.push(...ring.splice(0, 1));
    for (const e of ring) done.add(e);
    // Each of its faces, from the later one of its two edges on, before the cuts are in its outline
    const faces = ring.flatMap((e, i) => across(e).flatMap(({ f, to }) => (ring.indexOf(to) < i ? [{ f, corners: [...f.verts], edges: bm.faceEdges(f) }] : [])));
    const cut = new Map(ring.map((e) => [e, { from: e.v2, verts: cutEdge(bm, e, cuts, e.v2).verts }]));
    const inward = (e: BMEdge | undefined, end: BMVert | undefined): BMVert[] => {
      const { from, verts = [] } = (e && cut.get(e)) ?? {};
      return from === end ? verts : [...verts].reverse();
    };
    // The face keeps what lies on its first edge that stays whole
    for (const { corners, edges: sides } of faces) {
      const i = sides.findIndex((e) => !cut.has(e));
      const [near, far] = [inward(sides[(i + 3) % 4], corners[i]), inward(sides[(i + 1) % 4], corners[(i + 1) % 4])];
      near.forEach((v, k) => joinTo(bm, v, far[k]));
    }
  }
}
