// bmesh.ops.bridge_loops: a band of faces between chains of edges, open ones or rings
import { beautifyFill } from './beautify';
import type { BMEdge, BMesh, BMFace, BMLoop, BMVert } from './bmesh';
import { weld } from './bmesh';
import { layersOf } from './carry';
import { add, at, cross, dot, f32, f32v, length, length32, newell, scale, sub, sub32, type Vec3 } from './math';
import { unsupported } from './scene';
import { triangulateFaces } from './triangulate';

interface Chain {
  verts: BMVert[];
  closed: boolean;
}

/**
 * The chains the edges make, in the order of the mesh. One starts at the second end of its first edge, and an open one
 * at the end of the chain on that side
 */
function chainsOf(edges: BMEdge[]): Chain[] {
  const at = new Map<BMVert, BMEdge[]>();
  for (const e of edges) for (const v of [e.v1, e.v2]) at.set(v, [...(at.get(v) ?? []), e]);
  const used = new Set<BMEdge>();
  /** From an edge's end on, to where the chain ends or the edge comes again */
  const walk = (first: BMEdge, start: BMVert): BMVert[] => {
    const verts = [start];
    for (let e: BMEdge | undefined = first, v = start; (e = at.get(v)?.find((x) => x !== e)) && !used.has(e); ) {
      used.add(e);
      v = e.other(v);
      verts.push(v);
    }
    return verts;
  };
  return edges.flatMap((e) => {
    if (used.has(e)) return [];
    used.add(e);
    const ahead = walk(e, e.v2);
    const back = walk(e, e.v1);
    const closed = ahead.length > 1 && ahead[ahead.length - 1] === e.v1;
    const verts = closed ? ahead : [...ahead.reverse(), ...back];
    return verts.some((v) => (at.get(v)?.length ?? 0) > 2) ? [] : [{ verts, closed }];
  });
}

/** The mean of the middles of its edges by their lengths, an open chain closed by one more */
function centerOf({ verts }: Chain): Vec3 {
  let [sum, total]: [Vec3, number] = [[0, 0, 0], 0];
  verts.forEach((v, i) => {
    const w = verts[(i + 1) % verts.length] ?? v;
    const l = length(sub(v.co, w.co));
    sum = add(sum, scale(add(v.co, w.co), l / 2));
    total += l;
  });
  return total ? f32v(scale(sum, 1 / total)) : (verts[0]?.co ?? [0, 0, 0]);
}
const least = <T>(of: T[], cost: (x: T) => number): T | undefined => {
  const costs = of.map((x) => f32(cost(x)));
  return of[costs.indexOf(Math.min(...costs))];
};

/** From the chain farthest from the middle of all to the nearest one left, and on from there */
function inTurn(chains: Chain[]): Chain[] {
  if (chains.length < 3) return chains;
  const centers = new Map(chains.map((c) => [c, centerOf(c)]));
  const center = (c: Chain | undefined): Vec3 => (c && centers.get(c)) ?? [0, 0, 0];
  const middle = scale([...centers.values()].reduce(add), 1 / chains.length);
  const left = new Set(chains);
  const out: Chain[] = [];
  for (let next = least(chains, (c) => -length(sub(center(c), middle))); next; ) {
    out.push(next);
    left.delete(next);
    const here = center(next);
    next = least([...left], (c) => length(sub(center(c), here)));
  }
  return out;
}

/** A list as long as another, its entries repeated evenly */
const stretch = (verts: BMVert[], n: number): BMVert[] => Array.from({ length: n }, (_, i) => verts[Math.ceil(((2 * i + 1) * verts.length) / (2 * n)) - 1]).flatMap((v) => v ?? []);

/** How many more of the faces along a chain run its way than against it */
function facesAlong(bm: BMesh, verts: BMVert[], closed: boolean): number {
  let votes = 0;
  verts.forEach((v, i) => {
    const w = verts[(i + 1) % verts.length];
    const e = w && (closed || i < verts.length - 1) ? bm.edgeBetween(v, w) : undefined;
    const [l] = e ? bm.loopsOfEdge(e) : [];
    if (l) votes += l.face.verts[l.i] === v ? 1 : -1;
  });
  return votes;
}

/**
 * The vertices of two chains by pairs. Both run the same way as seen along the line between them, and so that the faces
 * between them go on from those that are there; of two rings the second starts where the pairs are nearest
 */
function pairsOf(bm: BMesh, a: Chain, b: Chain, twist: number): [BMVert, BMVert][] {
  const between = sub(centerOf(b), centerOf(a));
  let [one, two] = [a.verts, b.verts];
  const reversed = (l: BMVert[]) => [...l].reverse();
  const closed = a.closed && b.closed;
  if (closed) {
    const along = (l: BMVert[]) => dot(newell(l.map((v) => v.co)), between);
    if (along(one) >= 0) one = reversed(one);
    if (along(two) >= 0) two = reversed(two);
  } else {
    const side = (l: BMVert[]) => cross(sub(l[l.length - 1]?.co ?? [0, 0, 0], l[0]?.co ?? [0, 0, 0]), between);
    if (dot(side(one), side(two)) < 0) two = reversed(two);
  }
  // The faces run along the second chain and back along the first
  if (facesAlong(bm, two, b.closed) > facesAlong(bm, one, a.closed)) [one, two] = [reversed(one), reversed(two)];
  const n = Math.max(one.length, two.length);
  [one, two] = [stretch(one, n), stretch(two, n)];
  const pairs = (by: number) => one.flatMap((v, i): [BMVert, BMVert][] => [[v, two[(i + by) % n] ?? v]]);
  if (!closed) return pairs(0);
  const turn = least([...one.keys()], (by) => pairs(by).reduce((sum, [v, w]) => f32(sum + length32(sub32(v.co, w.co))), 0)) ?? 0;
  return pairs((((turn - (twist && twist + 1)) % n) + n) % n);
}

/**
 * The corners of faces that are there from which a new face's two corners at v and w, on one side of it, take their UVs and
 * the rest: those of the face on the edge, else one at each vertex, of which one on no face takes the other's
 */
function corners(bm: BMesh, v: BMVert, w: BMVert): [BMLoop | undefined, BMLoop | undefined] {
  const e = v === w ? undefined : bm.edgeBetween(v, w);
  const [beside] = e ? bm.loopsOfEdge(e) : [];
  if (beside) {
    const next = { face: beside.face, i: (beside.i + 1) % beside.face.verts.length };
    return beside.face.verts[beside.i] === v ? [beside, next] : [next, beside];
  }
  const own = (x: BMVert): BMLoop | undefined => bm.loopsOfVert(x)[0];
  return [own(v) ?? own(w), own(w) ?? own(v)];
}

function band(bm: BMesh, pairs: [BMVert, BMVert][], closed: boolean): BMFace[] {
  return pairs.flatMap(([a, b], i) => {
    const [c, d] = pairs[(i + 1) % pairs.length] ?? [a, b];
    if (!closed && i === pairs.length - 1) return [];
    const [la, lc] = corners(bm, a, c);
    const [lb, ld] = corners(bm, b, d);
    const around = new Map([[b, lb], [d, ld], [c, lc], [a, la]]);
    const verts = [...around.keys()];
    if (verts.length < 3) return [];
    const have = bm.faceWithVerts(verts);
    if (have) return [have];
    for (const [v, w] of [[a, b], [d, c]] as const) bm.newEdge(v, w, false);
    const f = bm.newFace(verts, false, true);
    const like = la ?? lb;
    if (like) bm.copyTo(f, like.face);
    for (const name of bm.cornerLayers) {
      const own = f.uv.get(name) ?? [];
      f.uv.set(name, verts.flatMap((v, k) => {
        const l = around.get(v);
        const uv = l?.face.uv.get(name);
        return l && uv ? [at(uv, l.i * 2), at(uv, l.i * 2 + 1)] : [at(own, k * 2), at(own, k * 2 + 1)];
      }));
    }
    return [f];
  });
}

/** Cuts the band between chains of unequal lengths into triangles, its edges across turned to where it bends least */
function evenOut(bm: BMesh, band: BMFace[], a: Chain, pairs: [BMVert, BMVert][]): BMFace[] {
  const had = new Set(bm.faces.all);
  const cut = new Set(band.filter((f) => f.verts.length === 4));
  const { faces, edges } = triangulateFaces(bm, band, 'BEAUTY', 'BEAUTY');
  const fresh = faces.filter((f) => !had.has(f));
  const across = pairs.flatMap(([v, w]) => bm.edgeBetween(v, w) ?? []);
  const one = new Set(a.verts);
  // The edges know the halves of those that were cut last, of each the one it kept after the new one
  const linked = [...band.filter((f) => !cut.has(f)), ...[...cut].flatMap((f, i) => [...fresh.slice(i, i + 1), f])];
  const { faces: turned } = beautifyFill(bm, [...new Set([...across, ...edges])], 'ANGLE', (v, w) => one.has(v) !== one.has(w), linked);
  return [...faces, ...turned].filter((f) => f.alive);
}

export function bridgeLoops(bm: BMesh, edges: BMEdge[], o: { pairs: boolean; cyclic: boolean; merge?: number; twist: number }): { faces: BMFace[]; edges: BMEdge[] } {
  const had = new Set(bm.edges.all);
  const chains = chainsOf([...edges].sort((a, b) => a.slot - b.slot));
  const none = { faces: [], edges: [] };
  if (chains.length < 2) return none;
  if (o.pairs && chains.length % 2) return none;
  if (o.pairs && chains.length > 2) throw unsupported('bmesh.ops.bridge_loops(use_pairs=True) with more than two loops', 'Call it once for each pair, with the edges of these two loops.');
  if (o.merge !== undefined && new Set(chains.map((c) => c.verts.length)).size > 1) return none;
  const order = inTurn(chains);
  const steps = order.slice(1).flatMap((b, i) => order.slice(i, i + 1).map((a): [Chain, Chain] => [a, b]));
  const [first, last] = [order[0], order[order.length - 1]];
  if (o.cyclic && order.length > 2 && o.merge === undefined && first && last) steps.push([last, first]);
  const faces = new Set<BMFace>();
  for (const step of steps) {
    const [a, b] = step[0].verts.length < step[1].verts.length ? [step[1], step[0]] : step;
    const closed = a.closed && b.closed;
    const pairs = pairsOf(bm, a, b, o.twist);
    const { merge } = o;
    if (merge !== undefined) {
      for (const [v, w] of pairs) {
        w.co = f32v(add(scale(v.co, 1 - merge), scale(w.co, merge)));
        for (const l of layersOf(bm.carried).filter((x) => x.domain === 'POINT')) {
          const [from, to] = [bm.ofVert(v, l), bm.ofVert(w, l)];
          bm.setOfVert(w, l.name, to.map((x, i) => at(from, i) * (1 - merge) + x * merge));
        }
      }
      weld(bm, new Map(pairs));
      continue;
    }
    // The next step goes on from the chain as it lies here
    if (a.verts.length === b.verts.length) b.verts = pairs.map(([, w]) => w);
    const made = band(bm, pairs, closed);
    if (a.verts.length === b.verts.length) for (const f of made) faces.add(f);
    else for (const f of evenOut(bm, made, a, pairs)) faces.add(f);
  }
  return { faces: bm.faces.all.filter((f) => faces.has(f)), edges: o.merge === undefined ? bm.edges.all.filter((e) => !had.has(e)) : [] };
}
