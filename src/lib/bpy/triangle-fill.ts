// bmesh.ops.triangle_fill: fills outlines of edges with triangles; an outline inside another is a hole
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { joinFaces, runWith } from './edit';
import { fill, type Vec2 } from './fill';
import { cross32, dot32, f32v, normalize, sub, UP, type Vec3 } from './math';
import { flatten } from './polyfill';
import { unsupported } from './scene';

/**
 * Fills them as seen along normal; with none, along that of their own plane, and the faces run on from those beside
 * them. Dissolved, each part between the given edges is one face, a ring two. Gives the edges and faces made
 */
export function triangleFill(bm: BMesh, edges: BMEdge[], given: Vec3 | undefined, dissolve: boolean): { edges: BMEdge[]; faces: BMFace[] } {
  const beside = closed(edges);
  const verts = [...beside.keys()];
  if (verts.length < 3) return { edges: [], faces: [] };
  const flat = flatten(verts.map((v) => v.co), given ?? planeOf(edges));
  const places = new Map(verts.map((v, i) => [v, flat[i]]));
  const place = (v: BMVert): Vec2 => [...(places.get(v) ?? [0, 0])];
  const loops = outlines(beside, place);
  const own = loops.flat();
  const { points, tris } = fill(loops.map((l) => l.map(place)), [], true);
  if (points.length > own.length) throw unsupported('bmesh.ops.triangle_fill of edges that cross', 'Put a vertex where they cross first.');
  const corners = tris.map((t) => t.flatMap((i) => own[i] ?? []));

  // How many more of the faces beside run the same way along an edge than against it
  const against = given ? 0 : corners.reduce((sum, t) => sum + runWith(t), 0);
  const before = new Set(bm.edges.all);
  const faces = corners.map((t) => bm.newFace(against > 0 ? t.reverse() : t, false));
  const made = [...new Set(faces.flatMap((f) => bm.faceEdges(f)))].filter((e) => !before.has(e));
  if (dissolve) {
    const whole = new Set(faces);
    for (const e of made) {
      const sides = bm.facesOfEdge(e).filter((f) => whole.has(f));
      const one = joinFaces(bm, sides);
      if (!one) continue;
      for (const f of sides) whole.delete(f);
      whole.add(one);
    }
    return { edges: made.filter((e) => e.alive), faces: [...whole] };
  }
  return { edges: made, faces };
}

/** What lies beside each vertex along these edges, without the edges that end nowhere: they go round nothing */
function closed(edges: BMEdge[]): Map<BMVert, Set<BMVert>> {
  const beside = new Map<BMVert, Set<BMVert>>();
  for (const e of edges) for (const v of [e.v1, e.v2]) beside.set(v, (beside.get(v) ?? new Set()).add(e.other(v)));
  const ends = [...beside.keys()];
  for (const v of ends) {
    const next = beside.get(v);
    if (!next || next.size > 1) continue;
    beside.delete(v);
    for (const w of next) {
      beside.get(w)?.delete(v);
      ends.push(w);
    }
  }
  return beside;
}

/**
 * The normal of the plane they lie in: that of the largest corner, on the side from which its shorter edge turns
 * counter-clockwise to the longer one, and of equal ones the first (from 8 vertices on Blender takes another of them, by
 * its system's sort). A vertex where not just two of them meet has no corner; where all are such it is world Z
 */
function planeOf(edges: BMEdge[]): Vec3 {
  const given = new Set(edges);
  const corners = [...new Set(edges.flatMap((e) => [e.v1, e.v2]))].map((v) => {
    const [a, b, more] = [...v.edges].filter((e) => given.has(e)).map((e) => f32v(sub(e.other(v).co, v.co)));
    if (!a || !b || more) return { normal: UP, size: -1 };
    const normal = dot32(a, a) <= dot32(b, b) ? cross32(a, b) : cross32(b, a);
    return { normal, size: dot32(normal, normal) };
  });
  return normalize(corners.reduce((a, b) => (b.size > a.size ? b : a)).normal);
}

/** Around each connected part the way round its outside, counter-clockwise, and each edge within it there and back */
function outlines(beside: Map<BMVert, Set<BMVert>>, place: (v: BMVert) => Vec2): BMVert[][] {
  const loops: BMVert[][] = [];
  const left = new Set(beside.keys());
  for (const start of left) {
    const part = new Set([start]);
    for (const v of part) for (const w of beside.get(v) ?? []) part.add(w);
    for (const v of part) left.delete(v);
    // From the lowest vertex, coming from below, always along the edge that turns off to the outside most
    let v = [...part].reduce((a, b) => (place(b)[1] < place(a)[1] ? b : a));
    let back = -Math.PI / 2;
    let from: BMVert | undefined;
    const run = new Set<string>();
    const loop: BMVert[] = [];
    for (;;) {
      const [x, y] = place(v);
      const ways = [...(beside.get(v) ?? [])].map((w) => {
        const way = Math.atan2(place(w)[1] - y, place(w)[0] - x);
        return { w, way, turn: w === from ? 2 * Math.PI : way > back ? way - back : way - back + 2 * Math.PI };
      });
      const next = ways.reduce((a, b) => (b.turn < a.turn ? b : a));
      const key = `${v.slot},${next.w.slot}`;
      if (run.has(key)) break;
      run.add(key);
      loop.push(v);
      back = next.way > 0 ? next.way - Math.PI : next.way + Math.PI;
      from = v;
      v = next.w;
    }
    loops.push(loop);
    for (const a of part) for (const b of beside.get(a) ?? []) if (a.slot < b.slot && !run.has(`${a.slot},${b.slot}`) && !run.has(`${b.slot},${a.slot}`)) loops.push([a, b]);
  }
  return loops;
}
