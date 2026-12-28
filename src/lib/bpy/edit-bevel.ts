// Bevel on the edges and the vertices of a bmesh
import { bevel, type Mark } from './bevel';
import { bevelVertices } from './bevel-vertex';
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { carry } from './carry';
import { f32 } from './math';

export interface Bevel {
  /** What the width measures: OFFSET, WIDTH, DEPTH or PERCENT */
  kind: string;
  profile: number;
  slide: boolean;
  clamp: boolean;
  /** The marks that go on across the ends of strips */
  across: Mark[];
  /** -1 for that of the faces beside */
  material: number;
}

/** Bevels edges, and gives the faces it made and what those are made of. The mesh is made anew: elements held from before are gone */
export function bevelEdges(bm: BMesh, edges: BMEdge[], offset: number, segments: number, { kind, profile, slide, clamp, across, material }: Bevel): { faces: BMFace[]; edges: BMEdge[]; verts: BMVert[] } {
  if (!edges.length || offset <= 0) return { faces: [], edges: [], verts: [] };
  const { me: before, restore } = carry(bm.toMesh());
  const untouched = bm.verts.size - new Set(edges.flatMap((e) => [e.v1, e.v2])).size;
  const r = bevel(before, edges.map((e) => e.index), offset, segments, { kind, profile: f32(profile), slide, clamp, across, material, editing: true });
  bm.clear();
  bm.fromMesh(restore(r.mesh));
  const faces = r.newFaces.map((i) => bm.faces.all[i]).filter((f): f is BMFace => f !== undefined);
  return { faces, edges: [...new Set(faces.flatMap((f) => bm.faceEdges(f)))], verts: bm.verts.all.slice(untouched) };
}

/** Bevels vertices, and gives those it made, with the faces and edges in place of each. The mesh is made anew */
export function bevelVerts(bm: BMesh, verts: BMVert[], offset: number, segments: number, { kind, profile, clamp, material }: Bevel): { faces: BMFace[]; edges: BMEdge[]; verts: BMVert[] } {
  if (!verts.length || offset <= 0) return { faces: [], edges: [], verts: [] };
  const { me: before, restore } = carry(bm.toMesh());
  const { mesh, from } = bevelVertices(before, verts.map((v) => v.index), offset, segments, { percent: kind === 'PERCENT', profile: f32(profile), clamp, material, editing: true });
  bm.clear();
  bm.fromMesh(restore(mesh));
  const together = (of: BMVert[]) => of.every((v) => from.has(v.index) && from.get(v.index) === from.get(of[0]?.index ?? -1));
  return { faces: bm.faces.all.filter((f) => together(f.verts)), edges: bm.edges.all.filter((e) => together([e.v1, e.v2])), verts: bm.verts.all.filter((v) => from.has(v.index)) };
}
