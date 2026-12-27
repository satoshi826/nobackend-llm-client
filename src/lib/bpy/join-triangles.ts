// bmesh.ops.join_triangles: pairs of triangles made quads, the best ones first
import type { BMEdge, BMesh, BMFace } from './bmesh';
import { uvApart } from './dissolve-limit';
import { joinFaces } from './edit';
import { Heap } from './heap';
import { angle, cross, f32, length, normalize, sub, type Vec3 } from './math';
import { between } from './meeting';

export interface Joining {
  /** How far the two triangles may be turned from each other, and the quad's corners from right angles */
  face: number;
  shape: number;
  /** What they must have in common */
  alike: Set<'MATERIAL' | 'SEAM' | 'SHARP' | 'UV'>;
}

const corner = (q: Vec3[], i: number): Vec3 => q[(i + 4) % 4] ?? [0, 0, 0];
const triangle = (q: Vec3[], i: number): Vec3 => cross(sub(corner(q, i + 1), corner(q, i)), sub(corner(q, i + 2), corner(q, i)));

/**
 * How far a quad is from a flat square, found from what Blender joins first: by the angles of its corners, the bend along both of
 * its diagonals, and how its area changes from one diagonal to the other
 */
function flaw(q: Vec3[], turns: number[]): number {
  const [a, b, c, d] = [0, 2, 1, 3].map((i) => triangle(q, i));
  if (!a || !b || !c || !d) return Infinity;
  const areas = [length(a) + length(b), length(c) + length(d)];
  const bent = between(normalize(a), normalize(b)) + between(normalize(c), normalize(d));
  return f32((turns.reduce((x, y) => x + y, 0) + bent) / (2 * Math.PI) + 1 - Math.min(...areas) / (Math.max(...areas) || 1));
}

/** Gives the quads made */
export function joinTriangles(bm: BMesh, faces: BMFace[], { face, shape, alike }: Joining): BMFace[] {
  const own = new Set(faces.filter((f) => f.verts.length === 3));
  const waiting = new Heap<BMEdge>();
  for (const e of bm.edges.all) {
    const [one, two, more] = bm.loopsOfEdge(e);
    if (!one || !two || more || !own.has(one.face) || !own.has(two.face) || between(one.face.normal, two.face.normal) > face) continue;
    if ((alike.has('SEAM') && e.seam) || (alike.has('SHARP') && !e.smooth) || (alike.has('MATERIAL') && one.face.materialIndex !== two.face.materialIndex) || (alike.has('UV') && uvApart(bm, e, one.face, two.face))) continue;
    const [a, b] = [one, two].map((l) => l.face.verts[(l.i + 2) % 3]);
    const [c, d] = [one.face.verts[one.i], one.face.verts[(one.i + 1) % 3]];
    if (!a || !b || !c || !d || a === b) continue;
    const q = [c.co, b.co, d.co, a.co];
    const turns = q.map((p, i) => Math.abs(angle(sub(corner(q, i - 1), p), sub(corner(q, i + 1), p)) - Math.PI / 2));
    if (Math.max(...turns) <= shape) waiting.add(e, flaw(q, turns));
  }
  const quads: BMFace[] = [];
  for (let best = waiting.first; best; best = waiting.first) {
    const pair = bm.facesOfEdge(best.of);
    waiting.delete(best.of);
    if (!pair.every((f) => own.has(f) && f.alive) || bm.faceWithVerts([...new Set(pair.flatMap((f) => f.verts))])) continue;
    // The one put at the edge last gives the quad its first corner
    const put = best.of.v1.faces;
    const quad = joinFaces(bm, pair.sort((f, g) => put.indexOf(g) - put.indexOf(f)));
    if (quad) quads.push(quad);
  }
  return quads;
}
