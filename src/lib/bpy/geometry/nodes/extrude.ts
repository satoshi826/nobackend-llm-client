// Extrude Mesh. The new elements come after the old in the node's order, which bmesh's extrusions (extrude.ts) do not follow
import { add, at, scale, type Vec3 } from '../../math';
import { edgeKey, type MeshData } from '../../mesh';
import { attributeField, ctxOf, pick } from '../field';
import type { NodeCall, NodeFn } from '../node';
import type { Domain, GeoMesh } from '../set';
import { normals } from './input';
import { cornersOf, meshNode } from './mesh-ops';
import { Remade, type Mixed } from './remade';

interface Extruded {
  out: Remade;
  /** Which of the new mesh's elements are on top, and which at the sides */
  top: [Domain, number[]];
  side: [Domain, number[]];
  /** How far each of its vertices goes */
  moves: Map<number, Vec3>;
}

const mean = (of: number[]): Mixed => ({ of: of.map((x) => [x, 1 / of.length]), how: 'MEAN' });
const average = (of: Vec3[]): Vec3 => scale(of.reduce(add, [0, 0, 0]), 1 / of.length);
const ends = (me: MeshData, e: number): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
/** The selected elements of a domain, and how far each goes: along its normal where nothing says */
function read(c: NodeCall, mesh: GeoMesh, domain: Domain): { taken: number[]; move: (i: number) => Vec3 } {
  const ctx = ctxOf({ k: 'MESH', mesh }, domain);
  const [sel, by] = [c.field('Selection').at(ctx), c.field('Offset Scale').at(ctx)];
  const v = (c.linked('Offset') ? c.field('Offset') : normals(false)).at(ctx);
  return { taken: Array.from({ length: ctx.n }, (_, i) => i).filter((i) => pick(sel, i)), move: (i) => scale([pick(v, i, 0), pick(v, i, 1), pick(v, i, 2)], pick(by, i)) };
}
/** For each vertex, which of some edges it is an end of */
function around(me: MeshData, edges: Iterable<number>): number[][] {
  const out = Array.from({ length: me.vertCount }, (): number[] => []);
  for (const e of edges) for (const v of ends(me, e)) out[v]?.push(e);
  return out;
}
/** Whether a face goes from a to b */
function forward(me: MeshData, f: number, a: number, b: number): boolean {
  const verts = me.faceVerts(f);
  return verts.some((v, i) => v === a && at(verts, (i + 1) % verts.length) === b);
}
const cornerAt = (me: MeshData, f: number, v: number): number => cornersOf(me, f).find((l) => at(me.loopVert, l) === v) ?? 0;

function vertices(c: NodeCall, mesh: GeoMesh): Extruded {
  const { me } = mesh;
  const { taken, move } = read(c, mesh, 'POINT');
  const out = new Remade(mesh, true);
  out.keepVerts();
  out.keepEdges();
  const moves = new Map(taken.map((v) => [out.vert([v, 1]), move(v)]));
  const top = [...moves.keys()];
  const edges = around(me, Array.from({ length: me.edges.length / 2 }, (_, e) => e));
  const side = taken.map((v, i) => out.edgeOf(v, at(top, i), mean(edges[v] ?? [])));
  for (let f = 0; f < me.faceCount; f++) out.face(me.faceVerts(f), cornersOf(me, f), f);
  return { out, moves, top: ['POINT', top], side: ['EDGE', side] };
}

function edges(c: NodeCall, mesh: GeoMesh): Extruded {
  const { me } = mesh;
  const { taken, move } = read(c, mesh, 'EDGE');
  const out = new Remade(mesh, true);
  out.keepVerts();
  out.keepEdges();
  const moves = new Map<number, Vec3>();
  const beside = around(me, taken);
  const up = new Map(beside.flatMap((es, v): [number, number][] => (es.length ? [[v, out.vert([v, 1])]] : [])));
  for (const [v, u] of up) {
    moves.set(u, average((beside[v] ?? []).map(move)));
    out.edgeOf(v, u, mean(beside[v] ?? []));
  }
  const raised = (v: number): number => up.get(v) ?? v;
  const top = taken.map((e) => {
    const [a, b] = ends(me, e);
    return out.edge(raised(a), raised(b), [e, 1]);
  });
  for (let f = 0; f < me.faceCount; f++) out.face(me.faceVerts(f), cornersOf(me, f), f);
  const facesAt = me.facesByEdge();
  const side = taken.map((e) => {
    const [a, b] = ends(me, e);
    const faces = facesAt[e] ?? [];
    // Of an edge without a face the corners are like none
    const [l, m] = [a, b].map((v) => (faces.length ? mean(faces.map((f) => cornerAt(me, f, v))) : undefined));
    // It runs against a face that is alone on the edge
    const [only, more] = faces;
    return only === undefined || more !== undefined || forward(me, only, a, b) ? out.face([a, raised(a), raised(b), b], [l, l, m, m], mean(faces)) : out.face([a, b, raised(b), raised(a)], [l, m, m, l], mean(faces));
  });
  return { out, moves, top: ['EDGE', top], side: ['FACE', side] };
}

/** Each face by itself: it goes up on vertices of its own, with walls to where it was */
function facesAlone(c: NodeCall, mesh: GeoMesh): Extruded {
  const { me } = mesh;
  const { taken, move } = read(c, mesh, 'FACE');
  const out = new Remade(mesh, true);
  out.keepVerts();
  out.keepEdges();
  const moves = new Map<number, Vec3>();
  const edgeOf = new Map(Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [edgeKey(...ends(me, e)), e]));
  const parts = taken.map((f) => {
    const verts = me.faceVerts(f);
    const up = verts.map((v) => out.vert([v, 1]));
    for (const u of up) moves.set(u, move(f));
    const next = (i: number): number => (i + 1) % verts.length;
    return { f, verts, up, next, sides: verts.map((v, i) => edgeOf.get(edgeKey(v, at(verts, next(i)))) ?? 0) };
  });
  for (const { verts, up, sides } of parts) verts.forEach((v, i) => out.edgeOf(v, at(up, i), mean([sides.at(i - 1) ?? 0, at(sides, i)])));
  for (const { up, sides, next } of parts) up.forEach((u, i) => out.edge(u, at(up, next(i)), [at(sides, i), 1]));
  const raised = new Map(parts.map(({ f, up }) => [f, up]));
  for (let f = 0; f < me.faceCount; f++) out.face(raised.get(f) ?? me.faceVerts(f), cornersOf(me, f), f);
  const side = parts.flatMap(({ f, verts, up, next }) => verts.map((v, i) => {
    const [l, m] = [at(me.loopStart, f) + i, at(me.loopStart, f) + next(i)];
    return out.face([at(up, next(i)), at(up, i), v, at(verts, next(i))], [m, l, l, m], f);
  }));
  return { out, moves, top: ['FACE', taken], side: ['FACE', side] };
}

/** The faces as one piece: walls go up along the edges with one of them on it, and what lies within goes up as it is */
function facesTogether(c: NodeCall, mesh: GeoMesh): Extruded {
  const { me } = mesh;
  const { taken, move } = read(c, mesh, 'FACE');
  const chosen = new Set(taken);
  const out = new Remade(mesh, true);
  out.keepVerts();
  const facesAt = me.facesByEdge().map((fs) => fs.filter((f) => chosen.has(f)));
  const rim = facesAt.flatMap((fs, e) => (fs.length === 1 ? [e] : []));
  const up = new Map<number, number>();
  for (const e of rim) for (const v of ends(me, e)) if (!up.has(v)) up.set(v, out.vert([v, 1]));
  const raised = (v: number): number => up.get(v) ?? v;
  const facesOf = new Map<number, number[]>();
  for (const f of taken) for (const v of me.faceVerts(f)) facesOf.set(v, [...(facesOf.get(v) ?? []), f]);
  const moves = new Map([...facesOf].map(([v, fs]) => [raised(v), average(fs.map(move))]));
  for (let e = 0; e < me.edges.length / 2; e++) {
    const [a, b] = ends(me, e);
    if ((facesAt[e]?.length ?? 0) > 1) out.edge(raised(a), raised(b), [e, 1]);
    else out.edge(a, b, [e, 1]);
  }
  const rims = around(me, rim);
  for (const [v, u] of up) out.edgeOf(v, u, mean(rims[v] ?? []));
  for (const e of rim) {
    const [a, b] = ends(me, e);
    out.edge(raised(a), raised(b), [e, 1]);
  }
  for (let f = 0; f < me.faceCount; f++) out.face(chosen.has(f) ? me.faceVerts(f).map(raised) : me.faceVerts(f), cornersOf(me, f), f);
  const side = rim.map((e) => {
    const [a, b] = ends(me, e);
    const f = facesAt[e]?.[0] ?? 0;
    const [l, m] = [cornerAt(me, f, a), cornerAt(me, f, b)];
    return forward(me, f, a, b) ? out.face([raised(a), a, b, raised(b)], [l, l, m, m], f) : out.face([raised(a), raised(b), b, a], [l, m, m, l], f);
  });
  return { out, moves, top: ['FACE', taken], side: ['FACE', side] };
}

export const EXTRUDE_NODES: Record<string, NodeFn> = {
  GeometryNodeExtrudeMesh: (c) => {
    const mode = c.prop('mode');
    const work = mode === 'VERTICES' ? vertices : mode === 'EDGES' ? edges : c.bool('Individual') ? facesAlone : facesTogether;
    const names = { top: c.anonymous(), side: c.anonymous() };
    const Mesh = meshNode(c, 'Mesh', (mesh) => {
      const made = work(c, mesh);
      const g = made.out.done();
      const co = Float32Array.from(g.me.co);
      for (const [v, by] of made.moves) co.set(add(g.me.vert(v), by), v * 3);
      g.me.co = co;
      for (const k of ['top', 'side'] as const) {
        const [domain, which] = made[k];
        const a = new Uint8Array(domain === 'POINT' ? g.me.vertCount : domain === 'EDGE' ? g.me.edges.length / 2 : g.me.faceCount);
        for (const i of which) a[i] = 1;
        g.attrs.set(names[k], { t: 'BOOLEAN', domain, a });
      }
      return g;
    });
    return { Mesh, Top: attributeField(names.top, 'BOOLEAN'), Side: attributeField(names.side, 'BOOLEAN') };
  }
};
