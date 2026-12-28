// bmesh.ops.join_triangles: pairs of triangles made quads, the best ones first
import type { BMEdge, BMesh, BMFace } from './bmesh';
import { uvApart } from './dissolve-limit';
import { joinFaces } from './edit';
import { Heap } from './heap';
import { angle, cross, dot32, f32, length, sub, type Vec3 } from './math';

export interface Joining {
  /** How far the two triangles may be turned from each other, and the quad's corners from right angles */
  face: number;
  shape: number;
  /** What they must have in common */
  alike: Set<'MATERIAL' | 'SEAM' | 'SHARP' | 'UV'>;
}

const corner = (q: Vec3[], i: number): Vec3 => q[(i + 4) % 4] ?? [0, 0, 0];
/**
 * What makes a quad worse than a square, for the pair with the least to be joined first: how far its corners turn from
 * right angles, all four added up, how far it bends across its diagonals, on average, and what share of its area is
 * missing where it is hollow. Measured with 4000 pairs that share a triangle, by which of the two was joined: against the
 * turns, bends count 1.99 to 2.007 times and areas 6.15 to 6.35 times
 */
const BENT = 2;
const HOLLOW = 6.25;

/** The two halves of a quad cut from corner to corner, in both ways: how far they bend from each other, and their area, doubled */
const cutsOf = (q: Vec3[]): { bend: number; area: number }[] =>
  [0, 1].map((k) => {
    const [from, to] = [corner(q, k), corner(q, k + 2)];
    const halves = [k + 1, k + 3].map((i) => cross(sub(to, from), sub(corner(q, i), from)));
    const [one = from, two = from] = halves;
    return { bend: Math.PI - angle(one, two), area: length(one) + length(two) };
  });

function flaw(turns: number[], cuts: { bend: number; area: number }[]): number {
  const [less = 0, more = 0] = cuts.map((c) => c.area).sort((a, b) => a - b);
  const turned = turns.reduce((a, b) => a + b, 0);
  const bent = cuts.reduce((a, c) => a + c.bend, 0) / cuts.length;
  // One without any area counts as hollow as can be
  return turned + BENT * bent + HOLLOW * (more ? 1 - less / more : 1);
}

/** Gives the quads made */
export function joinTriangles(bm: BMesh, faces: BMFace[], { face, shape, alike }: Joining): BMFace[] {
  const own = new Set(faces.filter((f) => f.verts.length === 3));
  const waiting = new Heap<BMEdge>();
  const level = f32(Math.cos(Math.min(f32(face), Math.PI)));
  for (const e of bm.edges.all) {
    const [one, two, more] = bm.loopsOfEdge(e);
    if (!one || !two || more || !own.has(one.face) || !own.has(two.face) || dot32(one.face.normal, two.face.normal) < level) continue;
    if ((alike.has('SEAM') && e.seam) || (alike.has('SHARP') && !e.smooth) || (alike.has('MATERIAL') && one.face.materialIndex !== two.face.materialIndex) || (alike.has('UV') && uvApart(bm, e, one.face, two.face))) continue;
    const [a, b] = [one, two].map((l) => l.face.verts[(l.i + 2) % 3]);
    const [c, d] = [one.face.verts[one.i], one.face.verts[(one.i + 1) % 3]];
    if (!a || !b || !c || !d || a === b) continue;
    const q = [c.co, b.co, d.co, a.co];
    const turns = q.map((p, i) => Math.abs(angle(sub(corner(q, i - 1), p), sub(corner(q, i + 1), p)) - Math.PI / 2));
    const cuts = cutsOf(q);
    // A hollow quad, and one folded by more than a right angle, is as far from a square as can be
    const off = cuts.some((c) => c.bend > Math.PI / 2) ? Math.PI : Math.max(...turns);
    if (f32(off) <= f32(shape)) waiting.add(e, flaw(turns, cuts));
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
