// bmesh.ops.symmetrize: what lies on one side of a plane through the origin is cut off there, and the rest mirrored over it
import { bisectPlane, inOrder } from './bisect';
import { BMEdge, weld, type BMElem, type BMesh, type BMVert } from './bmesh';
import { duplicate } from './extrude';
import type { Vec3 } from './math';
import { flushMode } from './select';

/** The direction names the side that stays. Gives what stays, and its copies but for the edges and faces that reach the plane */
export function symmetrize(bm: BMesh, input: BMElem[], direction: '-X' | '-Y' | '-Z' | 'X' | 'Y' | 'Z', dist: number): BMElem[] {
  const axis = ['X', 'Y', 'Z'].findIndex((a) => direction.endsWith(a));
  const away: Vec3 = [0, 0, 0];
  away[axis] = direction.startsWith('-') ? 1 : -1;
  const { cut, geom } = bisectPlane(bm, input, [0, 0, 0], away, dist, false, true, true);
  const plane = new Set(cut);
  const copies = duplicate(bm, geom);
  const own = new Map<BMVert, BMVert>();
  for (const [v, n] of copies.verts) {
    if (!v.faces.length) bm.copyTo(n, v);
    // Subtracted, since Blender leaves a 0 as it is where a minus would give −0
    n.co[axis] = 0 - (n.co[axis] ?? 0);
    if (plane.has(v)) own.set(n, v);
  }
  for (const f of copies.faces.values()) bm.reverseFace(f);
  const apart = [...copies.edges.values(), ...copies.faces.values()].filter((x) => !(x instanceof BMEdge ? [x.v1, x.v2] : x.verts).some((v) => own.has(v)));
  const joined = [...copies.edges].flatMap(([e, n]) => (own.has(n.v1) || own.has(n.v2) ? [{ e, a: own.get(n.v1) ?? n.v1, b: own.get(n.v2) ?? n.v2 }] : []));
  weld(bm, own);
  for (const { e, a, b } of joined) {
    const n = bm.edgeBetween(a, b);
    if (n) bm.copyTo(n, e);
  }
  flushMode(bm);
  return inOrder(bm, [...geom, ...copies.verts.values(), ...apart]);
}
