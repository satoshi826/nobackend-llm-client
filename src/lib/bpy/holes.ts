// bmesh.ops.holes_fill: faces over the holes in a mesh, as Blender 5.3 makes them
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { copyUvs } from './edit';

/**
 * A face over each closed loop of open edges of up to `sides` edges (0: any), shaded and colored as the faces beside
 * it. An edge no face is on may take one on each side. In nets of such edges, which loops become faces is our own choice
 */
export function fillHoles(bm: BMesh, edges: BMEdge[], sides: number): BMFace[] {
  const marked = new Set(edges);
  const made = new Set<BMFace>();
  const open = (e: BMEdge) => marked.has(e) && bm.facesOfEdge(e).length < 2;
  const all = bm.edges.all.filter(open);
  // Those no face is on come first, once for each side
  const wires = all.filter((e) => !bm.facesOfEdge(e).length);
  for (const e of [...wires, ...wires, ...all]) {
    const loop = open(e) ? shortestLoop(e, open) : undefined;
    if (!loop || (sides && loop.length > sides) || bm.faceWithVerts(loop)) continue;
    const f = bm.newFace(loop, false, true);
    // As the first face beside it, back from where the loop closes
    for (const x of bm.faceEdges(f).reverse()) {
      const beside = bm.facesOfEdge(x).find((g) => g !== f && !made.has(g));
      if (!beside) continue;
      if (runs(f, x) === runs(beside, x)) bm.reverseFace(f);
      f.materialIndex = beside.materialIndex;
      f.smooth = beside.smooth;
      break;
    }
    copyUvs(bm, f);
    f.normal = bm.calcNormal(f);
    made.add(f);
  }
  return bm.faces.all.filter((f) => made.has(f));
}

/** Whether a face runs along its edge from the edge's first vertex to its second */
function runs(f: BMFace, e: BMEdge): boolean {
  return f.verts[(f.verts.indexOf(e.v1) + 1) % f.verts.length] === e.v2;
}

/** The fewest open edges that lead from one end of an edge to the other, found from both ends at once: the loop's vertices */
function shortestLoop(e: BMEdge, open: (e: BMEdge) => boolean): BMVert[] | undefined {
  const from = new Map<BMVert, { root: BMVert; by: BMEdge }>([[e.v2, { root: e.v2, by: e }], [e.v1, { root: e.v1, by: e }]]);
  const back = (v: BMVert): BMVert[] => {
    const path = [v];
    for (let at = v; at !== e.v1 && at !== e.v2; path.push(at)) at = from.get(at)?.by.other(at) ?? e.v1;
    return path;
  };
  const queue = [e.v2, e.v1];
  for (const v of queue) {
    const here = from.get(v);
    if (!here) continue;
    for (const next of v.edges) {
      if (next === here.by || next === e || !open(next)) continue;
      const w = next.other(v);
      const there = from.get(w);
      if (!there) {
        from.set(w, { root: here.root, by: next });
        queue.push(w);
      } else if (there.root !== here.root) return [...back(next.v2).reverse(), ...back(next.v1)];
    }
  }
  return undefined;
}
