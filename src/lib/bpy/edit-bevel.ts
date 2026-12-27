// Bevel on the edges of a bmesh
import { bevel } from './bevel';
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { carry } from './carry';
import { f32 } from './math';

export interface Bevel {
  profile: number;
  slide: boolean;
  clamp: boolean;
  /** -1 for that of the faces beside */
  material: number;
}

/** Bevels edges, and gives the faces it made and what those are made of. The mesh is made anew: elements held from before are gone */
export function bevelEdges(bm: BMesh, edges: BMEdge[], offset: number, segments: number, { profile, slide, clamp, material }: Bevel): { faces: BMFace[]; edges: BMEdge[]; verts: BMVert[] } {
  if (!edges.length || offset <= 0) return { faces: [], edges: [], verts: [] };
  const { me: before, restore } = carry(bm.toMesh());
  const untouched = bm.verts.size - new Set(edges.flatMap((e) => [e.v1, e.v2])).size;
  const r = bevel(before, edges.map((e) => e.index), offset, segments, { profile: f32(profile) === f32(0.5) ? 0.5 : profile, slide, clamp, material });
  bm.clear();
  bm.fromMesh(restore(r.mesh));
  const faces = r.newFaces.map((i) => bm.faces.all[i]).filter((f): f is BMFace => f !== undefined);
  return { faces, edges: [...new Set(faces.flatMap((f) => bm.faceEdges(f)))], verts: bm.verts.all.slice(untouched) };
}
