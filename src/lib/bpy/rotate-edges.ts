// bmesh.ops.rotate_edges: an edge between two faces turned within the outline they have together
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { faceSplit } from './bmesh-utils';
import { joinFaces } from './edit';
import { Heap } from './heap';
import { cross, dot, length32, normalize, sub, type Vec3 } from './math';

/** The cosine between a new edge and the one after it from which a face is too thin: Blender still turns at 0.9989 and no longer at 0.9990 */
const SLIVER = 0.999;

/** Moves each end of the edges to the next corner of the outline, one way round or the other. Gives the new edges */
export function rotateEdges(bm: BMesh, edges: BMEdge[], ccw: boolean): BMEdge[] {
  // One alone is always turned
  const careful = edges.length > 1;
  const left = new Set(edges.filter((e) => bm.facesOfEdge(e).length === 2));
  /** The faces of an edge that others of the edges are on */
  const shared = (e: BMEdge): number => bm.facesOfEdge(e).filter((f) => bm.faceEdges(f).some((x) => x !== e && left.has(x))).length;
  if (![...left].some(shared)) return edges.flatMap((e) => rotate(bm, e, ccw, careful) ?? []);

  // From the outside in, the longest first: a turn brings forward the edges around it that had others on both sides
  const made: BMEdge[] = [];
  const [next, outer, inner] = [new Heap<BMEdge>(), new Heap<BMEdge>(), new Heap<BMEdge>()];
  const put = (heap: Heap<BMEdge>, e: BMEdge): void => heap.add(e, -length32(sub(e.v1.co, e.v2.co)));
  for (const e of left) put(shared(e) > 1 ? inner : outer, e);
  for (;;) {
    const from = [next, outer, inner].find((heap) => heap.first);
    const e = from?.first?.of;
    if (!from || !e) return made;
    from.delete(e);
    const turned = rotate(bm, e, ccw, careful);
    if (!turned) continue;
    made.push(turned);
    left.delete(e);
    for (const x of bm.facesOfEdge(turned).flatMap((f) => bm.faceEdges(f))) {
      if (!left.has(x) || next.has(x) || outer.has(x)) continue;
      // Also one that could not be turned before
      inner.delete(x);
      put(from === inner ? inner : next, x);
    }
  }
}

/** The edge turned, unless it has no two faces, these share another one, the vertices have an edge already or, with careful, a face would turn over or be a sliver there */
function rotate(bm: BMesh, e: BMEdge, ccw: boolean, careful: boolean): BMEdge | undefined {
  const [one, two, ...more] = ccw ? bm.loopsOfEdge(e).toReversed() : bm.loopsOfEdge(e);
  if (!one || !two || more.length) return undefined;
  // Faces with more than this edge in common have no one outline to turn it in
  const beside = new Set(bm.faceEdges(two.face));
  if (bm.faceEdges(one.face).some((x) => x !== e && beside.has(x))) return undefined;
  // Of a face, its corners from the end of the edge that moves on: that end, where it goes and what comes after
  const along = ({ face, i }: typeof one): (BMVert | undefined)[] => [0, 1, 2].map((k) => face.verts.at(ccw ? (i + 1 + k) % face.verts.length : i - k));
  const [p, a, beyondA] = along(one);
  const [q, b, beyondB] = along(two);
  if (!p || !q || !a || !b || !beyondA || !beyondB || a === b || bm.edgeBetween(a, b)) return undefined;
  const across = (x: BMVert, y: BMVert, z: BMVert): Vec3 => cross(sub(y.co, x.co), sub(z.co, x.co));
  const way = (x: BMVert, y: BMVert): Vec3 => normalize(sub(y.co, x.co));
  if (careful && (dot(across(p, q, a), across(a, b, beyondA)) < 0 || dot(across(q, p, b), across(b, a, beyondB)) < 0)) return undefined;
  if (careful && Math.max(dot(way(a, b), way(a, beyondA)), dot(way(b, a), way(b, beyondB))) > SLIVER) return undefined;
  const start = one.face.verts[one.i ? 0 : 1];
  const looks = { material: one.face.materialIndex, kept: two.face.smooth, cut: one.face.smooth };
  const made = bm.newEdge(a, b);
  bm.copyTo(made, e);
  const joined = joinFaces(bm, bm.loopsOfEdge(e).map((l) => l.face));
  if (joined && start) {
    startAt(bm, joined, start);
    joined.materialIndex = looks.material;
    const { face } = faceSplit(joined, a, b, [], true, undefined);
    // Both have the first one's material, but each stays as smooth as it was
    joined.smooth = looks.kept;
    face.smooth = looks.cut;
  }
  return made;
}

/** Turns the corners of a face so that they begin at a vertex */
function startAt(bm: BMesh, f: BMFace, v: BMVert): void {
  const i = f.verts.indexOf(v);
  const turned = <T>(list: T[], width: number): T[] => [...list.slice(i * width), ...list.slice(0, i * width)];
  for (const [layer, uv] of f.uv) f.uv.set(layer, turned(uv, 2));
  bm.setFaceVerts(f, turned(f.verts, 1));
}
