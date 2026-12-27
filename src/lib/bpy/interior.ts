// Finds the walls inside a mesh, for mesh.select_interior_faces
import type { BMesh, BMEdge, BMFace } from './bmesh';
import { polygonArea } from './math';

/** The larger patches have to be larger by this for it to be plain which one is the wall */
const PLAINLY = 1.2;

/**
 * The faces to take away until no edge has more than two. Where more meet, they part the mesh into patches, and the
 * smallest goes first. Gives nothing where none is plainly the smallest: Blender weighs such patches in a way we do not know
 */
export function interiorFaces(bm: BMesh): BMFace[] | undefined {
  const left = new Set(bm.faces.all);
  const inside: BMFace[] = [];
  for (;;) {
    const around = new Map<BMEdge, BMFace[]>();
    for (const e of bm.edges.all) around.set(e, bm.facesOfEdge(e).filter((f) => left.has(f)));
    const crowded = (e: BMEdge): boolean => (around.get(e)?.length ?? 0) > 2;
    const patches: { faces: BMFace[]; area: number }[] = [];
    const seen = new Set<BMFace>();
    for (const start of left) {
      if (seen.has(start)) continue;
      const patch = [start];
      seen.add(start);
      for (const f of patch) {
        for (const e of bm.faceEdges(f)) {
          if (crowded(e)) continue;
          for (const n of around.get(e) ?? []) {
            if (seen.has(n)) continue;
            seen.add(n);
            patch.push(n);
          }
        }
      }
      if (patch.some((f) => bm.faceEdges(f).some(crowded))) patches.push({ faces: patch, area: patch.reduce((sum, f) => sum + polygonArea(f.verts.map((v) => v.co)), 0) });
    }
    if (!patches.length) return inside;
    const least = patches.reduce((a, b) => (b.area < a.area ? b : a));
    if (patches.filter((p) => p.area > least.area * PLAINLY).length < 2) return undefined;
    inside.push(...least.faces);
    for (const f of least.faces) left.delete(f);
  }
}
