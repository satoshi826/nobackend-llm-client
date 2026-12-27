// bmesh.ops.triangulate, and how it and the Triangulate modifier split a quad
import type { BMEdge, BMesh, BMFace } from './bmesh';
import { at, length32, sub32, type Vec3 } from './math';
import { beautify, earClip, firstCornerSplits, flatten } from './polyfill';

/** The ways to split a quad, as bmesh.ops name them (the modifier's names: QUAD_METHODS) */
export type QuadMethod = 'BEAUTY' | 'FIXED' | 'ALTERNATE' | 'SHORT_EDGE' | 'LONG_EDGE';
export type NgonMethod = 'BEAUTY' | 'EAR_CLIP';

/** Whether a quad is split from its first corner; a tie splits it from its second */
export function splitsFromFirst(vs: Vec3[], normal: Vec3, method: QuadMethod): boolean {
  if (method === 'FIXED') return true;
  if (method === 'ALTERNATE') return false;
  if (method === 'BEAUTY') return firstCornerSplits(flatten(vs, normal));
  const [a, b, c, d] = vs;
  if (!a || !b || !c || !d) return true;
  const longer = length32(sub32(b, d)) - length32(sub32(a, c));
  return method === 'SHORT_EDGE' ? longer > 0 : longer < 0;
}

/** The corners of an n-gon's triangles, three by three */
export function splitNgon(vs: Vec3[], normal: Vec3, method: NgonMethod): number[] {
  const flat = flatten(vs, normal);
  const ears = earClip(flat);
  return method === 'BEAUTY' ? beautify(flat, ears) : ears;
}

/** Splits the faces: each keeps one of its triangles, the others are new; gives all of them, and the edges made */
export function triangulateFaces(bm: BMesh, faces: BMFace[], quad: QuadMethod, ngon: NgonMethod): { faces: BMFace[]; edges: BMEdge[] } {
  const had = new Set(bm.edges.all);
  const all = new Set(faces);
  for (const f of faces) {
    const n = f.verts.length;
    if (n < 4) continue;
    const vs = f.verts.map((v) => v.co);
    // A face whose normal was never computed is seen from below, as in Blender
    const normal: Vec3 = length32(f.normal) ? f.normal : [0, 0, -1];
    const corners = n > 4 ? splitNgon(vs, normal, ngon) : splitsFromFirst(vs, normal, quad) ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 1, 3, 0];
    const { verts, custom } = f;
    const uvs = [...f.uv];
    for (let t = 0; t < corners.length; t += 3) {
      const tri = corners.slice(t, t + 3);
      const own = tri.flatMap((c) => verts[c] ?? []);
      const keep = t + 3 === corners.length;
      const g = keep ? f : bm.newFace(own, false, true);
      if (keep) bm.setFaceVerts(f, own);
      g.smooth = f.smooth;
      g.materialIndex = f.materialIndex;
      g.select = f.select;
      for (const [name, uv] of uvs) g.uv.set(name, tri.flatMap((c) => [at(uv, c * 2), at(uv, c * 2 + 1)]));
      g.custom = custom && tri.flatMap((c) => custom.slice(c, c + 1));
      g.normal = bm.calcNormal(g);
      all.add(g);
    }
  }
  return { faces: bm.faces.all.filter((f) => all.has(f)), edges: bm.edges.all.filter((e) => !had.has(e)) };
}
