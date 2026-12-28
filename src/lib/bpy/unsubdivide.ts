// bmesh.ops.unsubdivide: takes out every other vertex of a net of quads, step by step back to a coarser one
import type { BMesh, BMVert } from './bmesh';
import { faceSplit } from './bmesh-utils';
import { joinAcross, takeOut } from './dissolve';
import { joinFaces } from './edit';

export function unsubdivide(bm: BMesh, verts: BMVert[], steps: number): void {
  const given = new Set(verts);
  // Without steps Blender takes one
  for (let step = 0; step < Math.max(1, steps); step++) {
    const open = new Set(bm.verts.all.filter((v) => given.has(v) && regular(bm, v)));
    const going = new Set<BMVert>();
    // In each connected piece the first vertex stays, and those an odd number of edges from it go
    for (const first of open) {
      open.delete(first);
      for (let [ring, odd] = [[first], true]; ring.length; odd = !odd) {
        ring = ring.flatMap((v) => v.edges.map((e) => e.other(v)).filter((w) => open.delete(w)));
        if (odd) for (const v of ring) going.add(v);
      }
    }
    if (!going.size) return;
    for (const v of bm.verts.all.filter((x) => going.has(x))) takeAway(bm, v);
  }
}

/** Whether a vertex may go: three or four edges inside a net, two between the same two faces, or three at a side of the net */
function regular(bm: BMesh, v: BMVert): boolean {
  if (v.edges.length < 2 || v.edges.length > 4) return false;
  const faces = v.edges.map((e) => bm.facesOfEdge(e).length);
  const sides = faces.filter((n) => n === 1).length;
  return faces.every((n) => n === 1 || n === 2) && (sides === 0 || (sides === 2 && faces.length === 3));
}

/** One face between the neighbours of a vertex, in its place; what its faces have beyond them stays */
function takeAway(bm: BMesh, v: BMVert): void {
  // The ones before may have left it at a corner
  if (!regular(bm, v)) return;
  const beside = v.edges.map((e) => e.other(v));
  const there = beside.length > 2 ? bm.faceWithVerts(beside) : undefined;
  if (there && !there.verts.includes(v)) return;
  for (const { face, i } of v.edges.flatMap((e) => bm.loopsOfEdge(e).filter((l) => l.face.verts[l.i] === v))) {
    const [a, b] = [face.verts.at(i - 1), face.verts[(i + 1) % face.verts.length]];
    if (!a || !b || face.verts.length < 4) continue;
    const sides = v.edges.filter((e) => e.other(v) === a || e.other(v) === b);
    const had = bm.edgeBetween(a, b);
    faceSplit(face, a, b, [], true, undefined);
    const cut = bm.edgeBetween(a, b);
    if (!cut || had) continue;
    cut.seam = sides.some((e) => e.seam);
    cut.smooth = sides.some((e) => e.smooth);
  }
  const [first, ...rest] = v.edges;
  if (!first || rest.length !== 3) {
    for (const e of v.edges.toReversed()) if (v.edges.length > 2) joinAcross(bm, e, undefined);
    takeOut(bm, v);
    return;
  }
  // The first edge and the one across from it go last, with the vertex, and leave two halves
  const near = new Set(bm.facesOfEdge(first));
  const [half, kept] = rest.filter((e) => bm.facesOfEdge(e).some((f) => near.has(f)));
  const across = rest.find((e) => e !== half && e !== kept);
  if (!half || !kept || !across) return;
  // Where the new face starts, by what face is newest along the first edge and how it runs
  const [newest] = bm.loopsOfEdge(first);
  const begin = newest?.face.verts[newest.i] === v && bm.facesOfEdge(across).some((f) => f.age < newest.face.age) ? half.other(v) : across.other(v);
  const halves = [half, kept].flatMap((e) => joinAcross(bm, e, undefined) ?? []);
  const look = halves.at(-1);
  takeOut(bm, v);
  const whole = joinFaces(bm, halves);
  if (!whole || !look) return;
  [whole.smooth, whole.materialIndex] = [look.smooth, look.materialIndex];
  const turned = whole.verts.indexOf(begin);
  bm.setFaceVerts(whole, [...whole.verts.slice(turned), ...whole.verts.slice(0, turned)]);
  for (const [layer, uv] of whole.uv) whole.uv.set(layer, [...uv.slice(turned * 2), ...uv.slice(0, turned * 2)]);
}
