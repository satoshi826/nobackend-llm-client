// bmesh.ops.holes_fill: faces over the holes in a mesh, as Blender 5.3 makes them
import { recalcFaceNormals, type BMEdge, type BMesh, type BMFace, type BMVert } from './bmesh';
import { copyUvs } from './edit';
import { Heap } from './heap';
import { dot, length, polygonNormal, sub } from './math';

/** From here to 1, as the cosine between them, a face lies flat on one beside it */
const FOLDED = 1e-6;

/**
 * A face over each closed loop of open edges, the shortest first, shaded and colored as the faces beside it and run on
 * from them. An edge no face is on takes one on each side. Loops of more than `sides` edges stay open (0: none).
 * Which loops become faces first in nets of such edges is our own choice
 */
export function fillHoles(bm: BMesh, edges: BMEdge[], sides: number, look?: { material: number; smooth: boolean }): BMFace[] {
  const marked = new Set(edges);
  const made = new Set<BMFace>();
  const order = new Map(bm.edges.all.map((e, i) => [e, i]));
  const open = (e: BMEdge) => marked.has(e) && bm.facesOfEdge(e).length < 2;
  const longest = Math.max(...[...edges].map((e) => length(sub(e.v1.co, e.v2.co))));
  const waiting = new Heap<BMEdge>();
  const loops = new Map<BMEdge, BMVert[]>();
  const wait = (e: BMEdge): void => {
    const loop = open(e) ? shortestLoop(bm, e, open) : undefined;
    waiting.delete(e);
    if (!loop || (sides && loop.length > sides)) return;
    loops.set(e, loop);
    // Fewer edges first, then the shorter way round, then in the order of the mesh
    const around = loop.reduce((sum, v, i) => sum + length(sub(v.co, loop[(i + 1) % loop.length]?.co ?? v.co)), 0) / loop.length / longest;
    waiting.add(e, loop.length + (Math.round(around * 1000) + (order.get(e) ?? 0) / order.size) / 1002);
  };
  for (const e of bm.edges.all) if (open(e)) wait(e);
  for (let first = waiting.first; first; { first } = waiting) {
    const e = first.of;
    const loop = loops.get(e) ?? [];
    const around = loop.map((v, i) => bm.edgeBetween(v, loop[(i + 1) % loop.length] ?? v)).filter((x) => x !== undefined);
    if (bm.faceWithVerts(loop) || !around.every(open)) {
      wait(e);
      continue;
    }
    const beside = new Set(around.flatMap((x) => bm.facesOfEdge(x)));
    const normal = polygonNormal(loop.map((v) => v.co));
    // The outside of a net in one plane is filled too, as in Blender, but not that of a net so small that all its faces are at the outside
    if (around.every((x) => bm.facesOfEdge(x).length) && beside.size === made.size && [...beside].every((f) => made.has(f) && Math.abs(dot(f.normal, normal)) > 1 - FOLDED)) {
      for (const x of around) waiting.delete(x);
      continue;
    }
    const f = bm.newFace(loop, false, true);
    // As the face across the first of its edges in the mesh that has one, better one of before
    const across = around.sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0)).flatMap((x) => bm.facesOfEdge(x).filter((g) => g !== f).map((g) => ({ x, g })));
    const like = across.find(({ g }) => !made.has(g)) ?? across[0];
    if (like) {
      if (runs(f, like.x) === runs(like.g, like.x)) bm.reverseFace(f);
      bm.copyTo(f, like.g);
    }
    if (look?.material) f.materialIndex = look.material;
    if (look?.smooth) f.smooth = true;
    copyUvs(bm, f);
    f.normal = bm.calcNormal(f);
    made.add(f);
    for (const x of around) wait(x);
  }
  // A net that is closed now has its faces look outwards
  const shell = closedParts(bm, made);
  if (shell.length) recalcFaceNormals(bm, shell);
  return bm.faces.all.filter((f) => made.has(f));
}

/** The faces of these whose whole connected part is of these and has no open edge */
function closedParts(bm: BMesh, faces: Set<BMFace>): BMFace[] {
  const left = new Set(faces);
  return [...faces].flatMap((start) => {
    if (!left.has(start)) return [];
    const part = new Set([start]);
    let closed = true;
    for (const f of part) for (const e of bm.faceEdges(f)) {
      const beside = bm.facesOfEdge(e);
      closed &&= beside.length === 2;
      for (const g of beside) if (faces.has(g)) part.add(g); else closed = false;
    }
    for (const f of part) left.delete(f);
    return closed ? [...part] : [];
  });
}

/** Whether a face runs along its edge from the edge's first vertex to its second */
function runs(f: BMFace, e: BMEdge): boolean {
  return f.verts[(f.verts.indexOf(e.v1) + 1) % f.verts.length] === e.v2;
}

/** The fewest open edges that lead from one end of an edge to the other and are no face yet, found from both ends at once: the loop's vertices */
function shortestLoop(bm: BMesh, e: BMEdge, open: (e: BMEdge) => boolean): BMVert[] | undefined {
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
      } else if (there.root !== here.root) {
        const loop = [...back(next.v2).reverse(), ...back(next.v1)];
        if (!bm.faceWithVerts(loop)) return loop;
      }
    }
  }
  return undefined;
}
