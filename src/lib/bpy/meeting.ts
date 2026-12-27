// How faces meet at an edge or around a vertex
import type { BMEdge, BMVert } from './bmesh';
import { add, cross, dot, length, sub, type Vec3 } from './math';

/** Whether the faces around a vertex make one fan, closed or open, and no edge there is without one */
export function isManifold(v: BMVert): boolean {
  const { bm } = v;
  if (!v.edges.length || v.edges.some((e) => ![1, 2].includes(bm.facesOfEdge(e).length))) return false;
  const reached = new Set(v.faces.slice(0, 1));
  for (const f of reached) for (const e of v.edges) {
    const beside = bm.facesOfEdge(e);
    if (beside.includes(f)) for (const g of beside) reached.add(g);
  }
  return reached.size === v.faces.length;
}

/** The angle between two normals as Blender works it out, whatever their lengths */
export function between(a: Vec3, b: Vec3): number {
  const half = (v: Vec3) => 2 * Math.asin(Math.min(1, length(v) / 2));
  return dot(a, b) >= 0 ? half(sub(a, b)) : Math.PI - half(add(a, b));
}
/** Which way the two faces of an edge meet: more than 0 outward, less than 0 inward; none of an edge without two faces */
export function bend(e: BMEdge): number | undefined {
  const [a, b, ...more] = e.bm.loopsOfEdge(e);
  const [from, to] = [a?.face.verts[a.i], a?.face.verts[(a.i + 1) % a.face.verts.length]];
  if (!a || !b || more.length || !from || !to) return undefined;
  return dot(cross(a.face.normal, b.face.normal), sub(to.co, from.co));
}
/** The angle between an edge's two faces; signed, it is less than 0 where they meet inward */
export const faceAngle = (e: BMEdge, signed = false): number | undefined => {
  const way = bend(e);
  const [a, b] = e.bm.loopsOfEdge(e);
  if (way === undefined || !a || !b) return undefined;
  const angle = between(a.face.normal, b.face.normal);
  return signed && way < 0 ? -angle : angle;
};
