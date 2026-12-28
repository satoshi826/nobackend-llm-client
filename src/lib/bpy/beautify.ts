// bmesh.ops.beautify_fill: the edges between two triangles turned to the other diagonal where that is better
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { angle32, polygonNormal } from './math';
import { Heap } from './heap';
import { edgeGain } from './polyfill';

export type BeautifyMethod = 'AREA' | 'ANGLE';

type Four = [BMVert, BMVert, BMVert, BMVert];

/** What is gained when the edge b-d of the triangles (a, b, d) and (b, c, d) becomes a-c: more even triangles, or a smaller angle between them */
function gain(method: BeautifyMethod, [a, b, c, d]: Four): number {
  if (method === 'AREA') return edgeGain(a.co, b.co, c.co, d.co, true);
  // For faces in one plane the last bit decides, so each normal is taken at the corner where Blender's fits: the second given
  const between = (...sides: [BMVert, BMVert, BMVert][]): number => {
    const [m, n] = sides.map((side) => polygonNormal(side.map((v) => v.co)));
    return m && n ? angle32(m, n) : 0;
  };
  return between([d, a, b], [d, b, c]) - between([c, a, b], [c, d, a]);
}

/**
 * Turns those of the edges that gain by it, the one that gains most first, until none does. `may` says which vertices
 * a turned edge may join; `linked` gives the faces from the one made first on. Gives the edges and faces made
 */
export function beautifyFill(bm: BMesh, edges: BMEdge[], method: BeautifyMethod, may: (a: BMVert, c: BMVert) => boolean = () => true, linked: readonly BMFace[] = bm.faces.all): { edges: BMEdge[]; faces: BMFace[] } {
  const age = new Map(linked.map((f, i) => [f, i]));
  let made = linked.length;
  const faces = new Set<BMFace>();
  const turned = new Set<BMEdge>();
  const sides = (e: BMEdge) => bm.facesOfEdge(e).sort((x, y) => (age.get(x) ?? -1) - (age.get(y) ?? -1));
  /** The corners around an edge: the third of the older face, the edge's end there, the third of the newer, the other end */
  const around = (e: BMEdge): Four | undefined => {
    const [f, g, more] = sides(e);
    if (!f || !g || more || f.verts.length !== 3 || g.verts.length !== 3) return undefined;
    const third = (x: BMFace) => x.verts.findIndex((v) => v !== e.v1 && v !== e.v2);
    const [i, j] = [third(f), third(g)];
    const [a, b, d, c] = [f.verts[i], f.verts[(i + 1) % 3], f.verts[(i + 2) % 3], g.verts[j]];
    return a && b && c && d && a !== c && g.verts[(j + 1) % 3] === d ? [a, b, c, d] : undefined;
  };
  const waiting = new Heap<BMEdge>();
  const cost = (e: BMEdge): number => {
    const four = around(e);
    return four && may(four[0], four[2]) && !bm.edgeBetween(four[0], four[2]) ? -gain(method, four) : 0;
  };
  // One that gains nothing stays out: among as good ones it would change which comes first
  const wait = (e: BMEdge, now: number): void => {
    if (now >= 0) waiting.delete(e);
    else if (!waiting.update(e, () => now)) waiting.add(e, now);
  };
  const free = new Set(edges);
  for (const e of edges) wait(e, cost(e));
  // Every turn gains, so this ends; the bound is for rounding
  for (let turn = 0; turn < edges.length * edges.length; turn++) {
    const { first: best } = waiting;
    const four = best && around(best.of);
    if (!best || !four) break;
    const [a, b, c, d] = four;
    const old = sides(best.of);
    const [like] = old;
    const uv = new Map(old.flatMap((f) => f.verts.map((v, i) => [v, bm.cornerLayers.map((l) => f.uv.get(l)?.slice(i * 2, i * 2 + 2) ?? [0, 0])] as const)));
    waiting.delete(best.of);
    free.delete(best.of);
    turned.delete(best.of);
    // The two become one face, which is split again: the first takes a new slot, the second one that was left
    const triangle = (verts: BMVert[]): BMFace => {
      const f = bm.newFace(verts, false, true);
      if (like) bm.copyTo(f, like);
      bm.cornerLayers.forEach((l, k) => f.uv.set(l, verts.flatMap((v) => uv.get(v)?.[k] ?? [0, 0])));
      faces.add(f);
      age.set(f, made++);
      return f;
    };
    for (const f of old) faces.delete(f);
    triangle([c, d, a]);
    for (const f of [...old].reverse()) bm.killFace(f);
    bm.killLooseEdge(best.of);
    triangle([b, c, a]);
    const e = bm.edgeBetween(a, c);
    if (e) {
      turned.add(e);
      free.add(e);
    }
    for (const x of [bm.edgeBetween(d, a), bm.edgeBetween(a, b), bm.edgeBetween(b, c), bm.edgeBetween(c, d)]) if (x && free.has(x)) wait(x, cost(x));
  }
  return { edges: [...turned], faces: [...faces] };
}
