// Dual Mesh: a vertex in the middle of each face, a face around each vertex, and an edge across each edge
import { add, at, scale, type Vec3 } from '../../math';
import { edgeKey, MeshData } from '../../mesh';
import { unsupported } from '../../scene';
import type { NodeFn } from '../node';
import { GeoMesh, type Attrs } from '../set';
import { cornersOf, meshNode } from './mesh-ops';
import { taken } from './util';

/** The edge from each corner to the next of its face */
function edgesOf(me: MeshData): number[] {
  const numbers = new Map(Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e]));
  return Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f)).flatMap((verts) => verts.map((v, i) => numbers.get(edgeKey(v, at(verts, (i + 1) % verts.length))) ?? 0));
}

/** The faces around a vertex, one after another */
interface Fan {
  /** Each face by its corner in front of the edge it is entered over: the vertex's own where the face runs the way the fan does */
  corners: number[];
  /** The edges crossed from each face to the next; those of a closed fan lead back to its first face */
  across: number[];
  /** The border edges of an open fan, at its first face and at its last */
  ends?: [number, number];
}

/** The fan at each vertex. None where the faces do not hang together in a single one, or an edge has more than two faces */
function fansOf(me: MeshData, edgeOf: number[]): (Fan | undefined)[] {
  const cornersAt = Array.from({ length: me.vertCount }, (): number[] => []);
  me.loopVert.forEach((v, l) => cornersAt[v]?.push(l));
  const before = Array.from({ length: me.faceCount }, (_, f) => cornersOf(me, f)).flatMap((all) => [...all.slice(-1), ...all.slice(0, -1)]);
  const next = (l: number): number => at(edgeOf, l);
  const prev = (l: number): number => at(edgeOf, at(before, l));
  const faces = me.facesByEdge().map((all) => all.length);
  const border = (e: number): boolean => at(faces, e) === 1;
  return cornersAt.map((own) => {
    // The way round is that of the first face. An open fan starts where that way leads in from the border, if it does anywhere
    const start = own.find((l) => border(next(l))) ?? own.find((l) => border(prev(l))) ?? own[0];
    if (start === undefined || own.some((l) => at(faces, next(l)) > 2 || at(faces, prev(l)) > 2)) return undefined;
    const from = !border(next(start)) && border(prev(start)) ? prev(start) : next(start);
    const fan: Fan = { corners: [], across: [] };
    let [l, e]: [number | undefined, number] = [start, from];
    do {
      const here: number = l;
      const along = next(here) === e;
      fan.corners.push(along ? here : at(before, here));
      e = along ? prev(here) : next(here);
      if (border(e)) {
        fan.ends = [from, e];
        break;
      }
      fan.across.push(e);
      l = own.find((x) => x !== here && (next(x) === e || prev(x) === e));
    } while (l !== undefined && l !== start);
    return fan.corners.length === own.length ? fan : undefined;
  });
}

/** The edges between two faces that become one new edge, like the first of them in the first face */
interface Joined {
  faces: [number, number];
  like?: number;
}
/** The edges at vertices that lie between two faces and touch no other: by each edge, all those of the same two faces together */
function joinedEdges(edgeOf: number[], faceOf: ArrayLike<number>, fans: (Fan | undefined)[]): Map<number, Joined> {
  const [byFaces, byEdge] = [new Map<number, Joined>(), new Map<number, Joined>()];
  for (const fan of fans) {
    if (!fan || fan.ends || fan.corners.length !== 2) continue;
    const [f = 0, g = 0] = fan.corners.map((l) => at(faceOf, l)).sort((a, b) => a - b);
    const all = byFaces.get(edgeKey(f, g)) ?? { faces: [f, g] };
    byFaces.set(edgeKey(f, g), all);
    for (const e of fan.across) byEdge.set(e, all);
  }
  for (const e of edgeOf) {
    const all = byEdge.get(e);
    if (all) all.like ??= e;
  }
  return byEdge;
}

/** keep: vertices on a border get a face too, closed off by the middles of their border edges and the vertex itself */
function dual({ me, attrs }: GeoMesh, keep: boolean): GeoMesh {
  const edgeOf = edgesOf(me);
  const fans = fansOf(me, edgeOf);
  const faceOf = me.loopFaces();
  const out = { co: Array<number>(), edges: Array<number>(), starts: Array<number>(), loops: Array<number>() };
  // What the attributes of each new element come from: a vertex has those of a face, a face those of a vertex
  const like = { vert: Array<number>(), edge: Array<number>(), face: Array<number>(), corner: Array<number>() };

  const vert = (face: number, of: Vec3[]): number => {
    out.co.push(...scale(of.reduce(add), 1 / of.length));
    return like.vert.push(face) - 1;
  };
  for (let f = 0; f < me.faceCount; f++) vert(f, me.faceVerts(f).map((v) => me.vert(v)));
  const [middles, corners] = [new Map<number, number>(), new Map<number, number>()];
  if (keep) {
    me.facesByEdge().forEach(([f, more], e) => {
      if (f !== undefined && more === undefined) middles.set(e, vert(f, [me.vert(at(me.edges, e * 2)), me.vert(at(me.edges, e * 2 + 1))]));
    });
    // Blender leaves the values of a middle that no face comes to unset: whatever was in memory
    const met = new Set(fans.flatMap((fan) => fan?.ends ?? []));
    if ([...middles.keys()].some((e) => !met.has(e)) && [...attrs.values()].some((a) => a.domain === 'FACE')) throw unsupported('Dual Mesh with Keep Boundaries of a mesh with values on its faces and a border edge that has other faces at both of its ends', 'Remove the values with Remove Named Attribute before it, or turn Keep Boundaries off.');
    fans.forEach((fan, v) => fan?.ends && corners.set(v, vert(at(faceOf, fan.corners.at(-1) ?? 0), [me.vert(v)])));
  }

  const joined = joinedEdges(edgeOf, faceOf, fans);
  const made = new Set<string>();
  /** The new edge between two new vertices that crosses an old one, or is half of it */
  const edge = (a: number, b: number, old: number): void => {
    const from = joined.get(old)?.like ?? old;
    // It is met from both sides. Two faces with other edges in common have a new one for each
    const key = `${from} ${edgeKey(a, b)}`;
    if (made.has(key)) return;
    made.add(key);
    out.edges.push(a, b);
    like.edge.push(from);
  };
  // A vertex between two faces has no face around it, only the edge between them, and these edges come first
  for (const [e, { faces: [f, g] }] of joined) edge(f, g, e);
  const face = (v: number, verts: number[], across: number[], from: number[]): void => {
    out.starts.push(out.loops.length);
    out.loops.push(...verts);
    like.face.push(v);
    like.corner.push(...from);
    verts.forEach((a, i) => edge(a, at(verts, (i + 1) % verts.length), at(across, i)));
  };
  fans.forEach((fan, v) => {
    if (!fan) return;
    const faces = fan.corners.map((l) => at(faceOf, l));
    if (!fan.ends) {
      if (faces.length > 2) face(v, faces, fan.across, fan.corners);
      return;
    }
    const [first, last] = fan.ends;
    const [a, b, c] = [middles.get(last), corners.get(v), middles.get(first)];
    if (a === undefined || b === undefined || c === undefined) return;
    const [start, end] = [at(fan.corners, 0), at(fan.corners, fan.corners.length - 1)];
    face(v, [...faces, a, b, c], [...fan.across, last, last, first, first], [...fan.corners, end, start, start]);
  });

  const now = new MeshData();
  now.co = out.co;
  now.edges = out.edges;
  now.sharpEdge = like.edge.map((e) => at(me.sharpEdge, e));
  now.loopStart = out.starts;
  now.loopTotal = out.starts.map((s, f) => (out.starts[f + 1] ?? out.loops.length) - s);
  now.loopVert = out.loops;
  // Every face is flat, and the materials are gone
  now.sharpFace = out.starts.map(() => 1);
  now.materialIndex = out.starts.map(() => 0);
  now.slots = [];
  const kept: Attrs = new Map([...taken(attrs, 'FACE', like.vert, 'POINT'), ...taken(attrs, 'EDGE', like.edge), ...taken(attrs, 'POINT', like.face, 'FACE'), ...taken(attrs, 'CORNER', like.corner)]);
  // Only vertices are in vertex groups: on faces their weights are plain numbers
  for (const [name, a] of kept) if (a.as === 'GROUP') kept.set(name, { t: a.t, domain: a.domain, a: a.a });
  return new GeoMesh(now, kept);
}

export const DUAL_NODES: Record<string, NodeFn> = {
  GeometryNodeDualMesh: (c) => {
    const keep = c.bool('Keep Boundaries');
    return { 'Dual Mesh': meshNode(c, 'Mesh', (mesh) => dual(mesh, keep)) };
  }
};
