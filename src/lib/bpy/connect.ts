// bmesh.ops.connect_verts: a face is split between each two of the given vertices that follow each other around it
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { faceSplit } from './bmesh-utils';
import { angle, cross, dot, length, polygonNormal, sub, type Vec3 } from './math';
import { flushMode } from './select';

type Pair = readonly [BMVert, BMVert];

/** Gives the new edges, and those of the faces that were there between two of the vertices. onlyInside: no split that leaves its face or crosses its outline */
export function connectVerts(bm: BMesh, verts: BMVert[], exclude: Set<BMFace>, onlyInside: boolean): BMEdge[] {
  const given = new Set(verts);
  // The face met last is cut first, as the numbers of the new faces and edges show
  const met = [...new Set(verts.flatMap((v) => bm.loopsOfVert(v).map((l) => l.face)))].reverse();
  const cuts = met.map((f) => ({ f, pairs: cutsOf(f, given).filter((p) => !onlyInside || (!exclude.has(f) && inside(f, p))) }));
  // One face for two vertices, as the edge between them is there for the others: the one that bends least at it, and of
  // equal ones the first met, or with onlyInside the last met that holds it. Without onlyInside an excluded face counts
  // too: where it bends least, no face is cut
  const best = new Map<BMVert, Map<BMVert, { f: BMFace; bend: number }>>();
  const bestOf = ([a, b]: Pair) => best.get(a)?.get(b) ?? best.get(b)?.get(a);
  for (const { f, pairs } of cuts) {
    for (const pair of pairs) {
      const [a, b] = pair;
      const known = bestOf(pair);
      const bend = onlyInside ? 0 : bendAt(f, pair);
      if (!known) best.set(a, (best.get(a) ?? new Map<BMVert, { f: BMFace; bend: number }>()).set(b, { f, bend }));
      else if (!onlyInside && bend <= known.bend) Object.assign(known, { f, bend });
    }
  }
  for (const { f, pairs } of cuts) {
    if (exclude.has(f)) continue;
    const parts = [f];
    for (const pair of pairs) {
      const [a, b] = pair;
      const part = bestOf(pair)?.f === f && parts.find((x) => x.verts.includes(a) && x.verts.includes(b));
      if (part) parts.push(faceSplit(part, a, b, [], true, undefined).face);
    }
  }
  flushMode(bm);
  return bm.edges.all.filter((e) => given.has(e.v1) && given.has(e.v2) && bm.facesOfEdge(e).length);
}

/** Between which corners a face is cut: the given ones as they follow each other, of several side by side only the two ends */
function cutsOf({ verts }: BMFace, given: Set<BMVert>): Pair[] {
  const n = verts.length;
  const isGiven = verts.map((v) => given.has(v));
  const ends = verts.flatMap((v, i) => (isGiven[i] && !(isGiven.at(i - 1) && isGiven[(i + 1) % n]) ? [{ v, i }] : []));
  // From each to the one after it, and from the first to the last
  const pairs = ends.map((to, k) => ({ from: ends[k - 1], to })).slice(1);
  if (ends.length > 2) pairs.push(...ends.slice(-1).map((to) => ({ from: ends[0], to })));
  return pairs.flatMap(({ from, to }): Pair[] => (from && to.i - from.i > 1 && to.i - from.i < n - 1 ? [[from.v, to.v]] : []));
}

/** The angle between the two parts of a face cut between two of its vertices */
function bendAt({ verts }: BMFace, [a, b]: Pair): number {
  const [i, j] = [verts.indexOf(a), verts.indexOf(b)].sort((x, y) => x - y);
  const [one, two] = [verts.slice(i, (j ?? 0) + 1), [...verts.slice(j), ...verts.slice(0, (i ?? 0) + 1)]].map((part) => polygonNormal(part.map((v) => v.co)));
  return one && two ? angle(one, two) : 0;
}

/** Whether the line between two vertices of a face stays in it; it may touch the outline and run along it */
function inside(f: BMFace, [a, b]: Pair): boolean {
  const normal = f.bm.calcNormal(f);
  /** On which side of the line from p to q another point lies: 1 for the left, 0 for on it */
  const side = (p: Vec3, q: Vec3, r: Vec3): number => {
    const [u, w] = [sub(q, p), sub(r, p)];
    const x = dot(cross(u, w), normal);
    return Math.abs(x) <= 1e-6 * length(u) * length(w) ? 0 : Math.sign(x);
  };
  const n = f.verts.length;
  const co = (i: number): Vec3 => f.verts[(i + n) % n]?.co ?? a.co;
  const into = (from: BMVert, to: BMVert): boolean => {
    const i = f.verts.indexOf(from);
    const [after, before] = [side(from.co, co(i + 1), to.co) >= 0, side(from.co, to.co, co(i - 1)) >= 0];
    return side(co(i - 1), from.co, co(i + 1)) > 0 ? after && before : after || before;
  };
  const crosses = f.verts.some((v, i) => side(a.co, b.co, v.co) * side(a.co, b.co, co(i + 1)) < 0 && side(v.co, co(i + 1), a.co) * side(v.co, co(i + 1), b.co) < 0);
  return !crosses && into(a, b) && into(b, a);
}
