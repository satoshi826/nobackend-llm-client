// The nodes that change how a mesh's elements hang together and leave its shape: faces turned over, taken apart at
// their edges, cut into triangles
import { at, length, sub, type Vec3 } from '../../math';
import { edgeKey, MeshData } from '../../mesh';
import { splitNgon, splitsFromFirst, type NgonMethod, type QuadMethod } from '../../triangulate';
import { ctxOf, pick } from '../field';
import type { NodeCall, NodeFn } from '../node';
import type { Geo, GeoMesh } from '../set';
import { Remade } from './remade';
import { everywhere } from './util';

/** A node that makes a mesh from a mesh, inside instances too; the other parts stay */
export const meshNode = (c: NodeCall, input: string, change: (mesh: GeoMesh) => GeoMesh): Geo => everywhere(c, c.geo(input), (g) => (g.mesh?.me.vertCount ? g.with({ mesh: change(g.mesh) }) : g));
export const cornersOf = (me: MeshData, f: number): number[] => Array.from({ length: at(me.loopTotal, f) }, (_, i) => at(me.loopStart, f) + i);

/** Flip Faces: a face keeps its first corner, and the others run the other way */
function flipped(c: NodeCall, mesh: GeoMesh): GeoMesh {
  const { me } = mesh;
  const sel = c.field('Selection').at(ctxOf({ k: 'MESH', mesh }, 'FACE'));
  const out = new Remade(mesh);
  out.keepVerts();
  out.keepEdges();
  for (let f = 0; f < me.faceCount; f++) {
    const [first, ...rest] = cornersOf(me, f);
    const corners = first === undefined ? [] : [first, ...(pick(sel, f) ? rest.reverse() : rest)];
    out.face(corners.map((l) => at(me.loopVert, l)), corners, f);
  }
  return out.done();
}

/**
 * Split Edges: at the ends of the selected edges, the faces that hang together over edges not selected keep a vertex to
 * themselves, and so does each selected edge without a face. The last of the faces keeps the old vertex, the others get
 * new ones, which come after the old
 */
function split(c: NodeCall, mesh: GeoMesh): GeoMesh {
  const { me } = mesh;
  const v = c.field('Selection').at(ctxOf({ k: 'MESH', mesh }, 'EDGE'));
  const sel = (e: number) => pick(v, e) !== 0;
  const edgeCount = me.edges.length / 2;
  const facesAt = me.facesByEdge();
  const loose = Array.from({ length: me.vertCount }, (): number[] => []);
  const cut = new Uint8Array(me.vertCount);
  const edgeOf = new Map<number, number>();
  for (let e = 0; e < edgeCount; e++) {
    const [a, b] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    edgeOf.set(edgeKey(a, b), e);
    if (sel(e)) cut[a] = cut[b] = 1;
    if (!facesAt[e]?.length) for (const x of [a, b]) loose[x]?.push(e);
  }
  const out = new Remade(mesh);
  out.keepVerts();
  const corner = Int32Array.from(me.loopVert);
  const ends = Int32Array.from(me.edges);
  const faceOf = me.loopFaces();
  const cornersAt = Array.from({ length: me.vertCount }, (): number[] => []);
  me.loopVert.forEach((x, l) => cornersAt[x]?.push(l));
  for (let x = 0; x < me.vertCount; x++) {
    if (!cut[x]) continue;
    // The corners in groups: from each on, over the edges at the vertex that hold
    const left = new Set(cornersAt[x]);
    const fans: number[][] = [];
    for (const first of left) {
      const fan = [first];
      left.delete(first);
      for (const l of fan) {
        const s = at(me.loopStart, at(faceOf, l));
        const n = at(me.loopTotal, at(faceOf, l));
        for (const step of [n - 1, 1]) {
          const e = edgeOf.get(edgeKey(x, at(me.loopVert, s + ((l - s + step) % n)))) ?? -1;
          if (sel(e)) continue;
          for (const m of left) if (facesAt[e]?.includes(at(faceOf, m))) {
            left.delete(m);
            fan.push(m);
          }
        }
      }
      fans.push(fan);
    }
    const wires = loose[x] ?? [];
    const free = wires.filter(sel);
    // Edges without a face that are not selected keep the old vertex with the last of the faces
    if (fans.length) fans.pop();
    else if (free.length === wires.length) free.pop();
    for (const fan of fans) {
      const made = out.vert([x, 1]);
      for (const l of fan) corner[l] = made;
    }
    for (const e of free) ends[at(me.edges, e * 2) === x ? e * 2 : e * 2 + 1] = out.vert([x, 1]);
  }
  // An edge between faces that came apart is there for each of them, the first in its old place
  const others: [number, number, number][] = [];
  for (let e = 0; e < edgeCount; e++) {
    const faces = facesAt[e] ?? [];
    const pairs = new Map(faces.map((f): [number, [number, number]] => {
      const own = cornersOf(me, f);
      const now = [e * 2, e * 2 + 1].map((k) => at(corner, own.find((l) => at(me.loopVert, l) === at(me.edges, k)) ?? 0));
      return [edgeKey(at(now, 0), at(now, 1)), [Math.min(...now), Math.max(...now)]];
    }));
    const [first = [at(ends, e * 2), at(ends, e * 2 + 1)] as const, ...rest] = pairs.values();
    out.edge(first[0], first[1], [e, 1]);
    for (const [a, b] of rest) others.push([a, b, e]);
  }
  for (const [a, b, e] of others) out.edge(a, b, [e, 1]);
  for (let f = 0; f < me.faceCount; f++) {
    const own = cornersOf(me, f);
    out.face(own.map((l) => at(corner, l)), own, f);
  }
  return out.done();
}

const QUADS: Record<string, QuadMethod | undefined> = { Beauty: 'BEAUTY', Fixed: 'FIXED', 'Fixed Alternate': 'ALTERNATE', 'Shortest Diagonal': 'SHORT_EDGE', 'Longest Diagonal': 'LONG_EDGE' };
const NGONS: Record<string, NgonMethod | undefined> = { Beauty: 'BEAUTY', Clip: 'EAR_CLIP' };

/** Whether a quad is split from its first corner. Of two equal diagonals the node takes the second for the longest too, unlike the modifier */
function fromFirst(points: Vec3[], normal: Vec3, method: QuadMethod): boolean {
  const [a, b, c, d] = points;
  if (method === 'LONG_EDGE' && a && b && c && d) return length(sub(a, c)) > length(sub(b, d));
  return splitsFromFirst(points, normal, method);
}

/** Triangulate: the triangles of the selected n-gons, then those of the quads, then the faces that stay */
function triangulated(c: NodeCall, mesh: GeoMesh): GeoMesh {
  const { me } = mesh;
  const sel = c.field('Selection').at(ctxOf({ k: 'MESH', mesh }, 'FACE'));
  const quad = QUADS[c.text('Quad Method')] ?? 'SHORT_EDGE';
  const ngon = NGONS[c.text('N-gon Method')] ?? 'BEAUTY';
  const sides = (f: number) => at(me.loopTotal, f);
  const all = Array.from({ length: me.faceCount }, (_, f) => f);
  const cut = all.filter((f) => pick(sel, f) && sides(f) > 3);
  if (!cut.length) return mesh;
  const tris = [...cut.filter((f) => sides(f) > 4), ...cut.filter((f) => sides(f) === 4)].flatMap((f) => {
    const points = me.facePoints(f);
    const normal = me.faceNormal(f);
    const corners = sides(f) > 4 ? splitNgon(points, normal, ngon) : fromFirst(points, normal, quad) ? [2, 0, 1, 0, 2, 3] : [1, 3, 0, 3, 1, 2];
    return Array.from({ length: corners.length / 3 }, (_, i) => ({ f, own: corners.slice(i * 3, i * 3 + 3).map((k) => at(me.loopStart, f) + k) }));
  });
  const gone = new Set(cut);
  const faces = [...tris, ...all.filter((f) => !gone.has(f)).map((f) => ({ f, own: cornersOf(me, f) }))];
  const out = new Remade(mesh);
  out.keepVerts();
  out.keepEdges();
  const have = new MeshData();
  have.edges = me.edges;
  have.addFaces(faces.map(({ own }) => own.map((l) => at(me.loopVert, l))));
  have.calcEdges();
  for (let e = me.edges.length / 2; e < have.edges.length / 2; e++) out.edge(at(have.edges, e * 2), at(have.edges, e * 2 + 1));
  for (const { f, own } of faces) out.face(own.map((l) => at(me.loopVert, l)), own, f);
  return out.done();
}

export const MESH_OPS: Record<string, NodeFn> = {
  GeometryNodeFlipFaces: (c) => ({ Mesh: meshNode(c, 'Mesh', (m) => flipped(c, m)) }),
  GeometryNodeSplitEdges: (c) => ({ Mesh: meshNode(c, 'Mesh', (m) => split(c, m)) }),
  GeometryNodeTriangulate: (c) => ({ Mesh: meshNode(c, 'Mesh', (m) => triangulated(c, m)) })
};
