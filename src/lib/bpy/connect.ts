// bmesh.ops.connect_verts: a face is split between each two of the given vertices that follow each other around it
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { faceSplit } from './bmesh-utils';
import { cross, dot, length, newell, sub, unit32, type Vec3 } from './math';
import { flushMode } from './select';

type Pair = readonly [BMVert, BMVert];

/** Gives the new edges, and those of the faces that were there between two of the vertices. onlyInside: no split that leaves its face or crosses its outline */
export function connectVerts(bm: BMesh, verts: BMVert[], exclude: Set<BMFace>, onlyInside: boolean): BMEdge[] {
  const given = new Set(verts);
  const made = new Set<BMEdge>();
  const doubled = new Set<BMFace>();
  const joined = ([a, b]: Pair): boolean => a.edges.some((e) => e.other(a) === b && made.has(e));
  const faces = new Set(verts.flatMap((v) => bm.loopsOfVert(v).map((l) => l.face)));
  for (const f of [...faces].reverse()) {
    if (exclude.has(f)) continue;
    const ends = runEnds(f, given);
    // What one face joined no other does, except that the round is closed again wherever something of it is open
    const open = ends.slice(1).flatMap((b, i): Pair[] => (ends[i] ? [[ends[i], b]] : [])).filter((pair) => apart(f, pair) && !joined(pair));
    const [first, last] = [ends[0], ends.at(-1)];
    if (first && last && ends.length > 2 && open.length) open.push([first, last]);
    const cuts = open.filter((pair) => flattest(pair) === f && (!onlyInside || inside(f, pair)));
    const parts = [f];
    for (const pair of cuts) {
      const part = parts.find((g) => apart(g, pair));
      if (!part) continue;
      const [a, b] = pair;
      const { face } = faceSplit(part, a, b, [], true, undefined);
      face.select = f.select;
      face.hide = f.hide;
      parts.push(face);
      for (const g of [part, face]) if (bm.facesOfVert(a).some((x) => x !== g && sameVerts(x, g))) doubled.add(g);
      const e = bm.edgeBetween(a, b);
      if (e) made.add(e);
    }
  }
  // A part over the vertices another face has goes, though it may have been cut further since
  for (const f of doubled) bm.killFace(f);
  flushMode(bm);
  return bm.edges.all.filter((e) => given.has(e.v1) && given.has(e.v2) && bm.facesOfEdge(e).length > 0);
}

/** The given vertices of a face, of a run of neighbours only its ends */
function runEnds({ verts }: BMFace, given: Set<BMVert>): BMVert[] {
  const isGiven = (i: number) => verts.slice(i % verts.length, (i % verts.length) + 1).some((v) => given.has(v));
  return verts.filter((_, i) => isGiven(i) && !(isGiven(i + verts.length - 1) && isGiven(i + 1)));
}

const sameVerts = (f: BMFace, g: BMFace): boolean => f.verts.length === g.verts.length && f.verts.every((v) => g.verts.includes(v));

/** Whether a face has both vertices and they are not next to each other in it */
const apart = ({ verts }: BMFace, [a, b]: Pair): boolean => {
  const [i, j] = [verts.indexOf(a), verts.indexOf(b)];
  return i >= 0 && j >= 0 && ![0, 1, verts.length - 1].includes(Math.abs(i - j));
};

/** Of the faces that a cut between two vertices could go through, the one it folds least; the first where that is even */
function flattest(pair: Pair): BMFace | undefined {
  const [a, b] = pair;
  let best: { f: BMFace; along: number } | undefined;
  for (const { face: f } of a.bm.loopsOfVert(a)) {
    if (!apart(f, pair)) continue;
    const [from, to] = [f.verts.indexOf(a), f.verts.indexOf(b)];
    const round = [...f.verts, ...f.verts].map((v) => v.co);
    const [one, two] = from < to ? [round.slice(from, to + 1), round.slice(to, from + f.verts.length + 1)] : [round.slice(from, to + f.verts.length + 1), round.slice(to, from + 1)];
    const along = dot(unit32(newell(one)), unit32(newell(two)));
    if (!best || along > best.along) best = { f, along };
  }
  return best?.f;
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
