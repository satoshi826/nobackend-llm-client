// The nodes that say something of a mesh's elements: islands, angles, areas, neighbours
import { angle32, at, dot, eulerToQuat, polygonArea, sub, UP } from '../../math';
import type { MeshData } from '../../mesh';
import { triangulate } from '../../polyfill';
import { constant, ctxOf, pick, reading, type Ctx, type Field } from '../field';
import type { NodeFn } from '../node';
import { adapted } from '../ops';
import { rowOf, WIDTH, type Domain, type Kind } from '../set';

/** Values that belong to a domain of a mesh, on whichever domain they are read; only: zeros on every other */
const ofMesh = (t: Kind, domain: Domain, work: (me: MeshData, ctx: Ctx) => ArrayLike<number>, only = false): Field =>
  reading(t, ({ comp, domain: to }) => {
    if (comp?.k !== 'MESH' || (only && to !== domain)) return undefined;
    const { me } = comp.mesh;
    const values = work(me, ctxOf(comp, domain));
    const a = rowOf(t, values.length / WIDTH[t]);
    a.set(values);
    return adapted(me, { t, domain, a }, to);
  });

/** The first vertex of the island each vertex is in: those joined by edges are in one */
function islands(me: MeshData): Int32Array {
  const first = Int32Array.from({ length: me.vertCount }, (_, v) => v);
  const root = (v: number): number => {
    while (at(first, v) !== v) v = first[v] = at(first, at(first, v));
    return v;
  };
  for (let e = 0; e < me.edges.length; e += 2) {
    const [a, b] = [root(at(me.edges, e)), root(at(me.edges, e + 1))];
    first[Math.max(a, b)] = Math.min(a, b);
  }
  return first.map((_, v) => root(v));
}

/** The vertex across from an edge, in the triangle a face has there */
function acrossFrom(me: MeshData, f: number, a: number, b: number): number | undefined {
  const corners = triangulate(me, f).map((l) => at(me.loopVert, l));
  for (let i = 0; i < corners.length; i += 3) {
    const tri = corners.slice(i, i + 3);
    if (tri.includes(a) && tri.includes(b)) return tri.find((v) => v !== a && v !== b);
  }
  return undefined;
}

/** The angle between the two faces at each edge, and with a sign, minus where they fold inwards; 0 where there are not two */
function angles(me: MeshData, signed: boolean): number[] {
  const normals = me.faceNormalsAlone();
  return me.facesByEdge().map(([f, g, ...more], e) => {
    if (f === undefined || g === undefined || more.length) return 0;
    const [n, m] = [normals[f] ?? UP, normals[g] ?? UP];
    const angle = angle32(n, m);
    if (!signed) return angle;
    // They fold inwards where the second face's triangle at the edge rises from the middle of the first, or lies level with it
    const across = acrossFrom(me, g, at(me.edges, e * 2), at(me.edges, e * 2 + 1));
    return across !== undefined && dot(n, sub(me.vert(across), me.faceCenter(f))) >= 0 ? 0 - angle : angle;
  });
}

/** How many of the elements each of n has among the numbers given */
function counted(n: number, all: Iterable<number>): Int32Array {
  const out = new Int32Array(n);
  for (const i of all) out[i] = at(out, i) + 1;
  return out;
}

export const MESH_FIELDS: Record<string, NodeFn> = {
  GeometryNodeInputMeshIsland: () => ({
    'Island Index': ofMesh('INT', 'POINT', (me) => {
      const numbers = new Map<number, number>();
      return islands(me).map((v) => {
        const have = numbers.get(v) ?? numbers.size;
        numbers.set(v, have);
        return have;
      });
    }),
    'Island Count': ofMesh('INT', 'POINT', (me) => {
      const all = islands(me);
      return new Int32Array(all.length).fill(new Set(all).size);
    })
  }),
  GeometryNodeInputMeshEdgeVertices: () => {
    const end = (k: number): Field => ofMesh('INT', 'EDGE', (me) => me.edges.filter((_, i) => i % 2 === k), true);
    const place = (k: number): Field => ofMesh('VECTOR', 'EDGE', (me) => Array.from({ length: me.edges.length / 2 }, (_, e) => me.vert(at(me.edges, e * 2 + k))).flat());
    return { 'Vertex Index 1': end(0), 'Vertex Index 2': end(1), 'Position 1': place(0), 'Position 2': place(1) };
  },
  GeometryNodeInputMeshEdgeAngle: () => ({ 'Unsigned Angle': ofMesh('VALUE', 'EDGE', (me) => angles(me, false)), 'Signed Angle': ofMesh('VALUE', 'EDGE', (me) => angles(me, true)) }),
  GeometryNodeInputMeshEdgeNeighbors: () => ({ 'Face Count': ofMesh('INT', 'EDGE', (me) => me.facesByEdge().map((f) => f.length)) }),
  GeometryNodeInputMeshFaceArea: () => ({ Area: ofMesh('VALUE', 'FACE', (me) => Array.from({ length: me.faceCount }, (_, f) => polygonArea(me.facePoints(f)))) }),
  GeometryNodeInputMeshFaceNeighbors: () => ({
    'Vertex Count': ofMesh('INT', 'FACE', (me) => me.loopTotal),
    'Face Count': ofMesh('INT', 'FACE', (me) => {
      const out = new Int32Array(me.faceCount);
      for (const faces of me.facesByEdge()) for (const f of faces) out[f] = at(out, f) + faces.length - 1;
      return out;
    })
  }),
  GeometryNodeInputMeshVertexNeighbors: () => ({ 'Vertex Count': ofMesh('INT', 'POINT', (me) => counted(me.vertCount, me.edges), true), 'Face Count': ofMesh('INT', 'POINT', (me) => counted(me.vertCount, me.loopVert), true) }),
  GeometryNodeInputMeshFaceIsPlanar: (c) => {
    const limit = c.field('Threshold');
    return {
      Planar: ofMesh('BOOLEAN', 'FACE', (me, ctx) => {
        const limits = limit.at(ctx);
        return Array.from({ length: me.faceCount }, (_, f) => {
          const n = me.faceNormal(f);
          const heights = me.facePoints(f).map((p) => dot(n, p));
          // The corners may be the threshold away from one another in all, half of it to either side
          return Number(heights.length === 3 || 2 * (Math.max(...heights) - Math.min(...heights)) < pick(limits, f));
        });
      })
    };
  },
  GeometryNodeInputEdgeSmooth: () => ({ Smooth: reading('BOOLEAN', ({ comp, domain, n }) => (comp?.k === 'MESH' ? adapted(comp.mesh.me, { t: 'BOOLEAN', domain: 'EDGE', a: comp.mesh.me.sharpEdge }, domain) : new Uint8Array(n)).map((x) => Number(!x))) }),
  FunctionNodeInputRotation: (c) => {
    const v = c.node.props.get('rotation_euler');
    const [x = 0, y = 0, z = 0] = Array.isArray(v) ? v.map(Number) : [];
    return { Rotation: constant('ROTATION', eulerToQuat([x, y, z])) };
  },
  FunctionNodeInputMenu: (c) => ({ Menu: constant('MENU', [Number(c.node.props.get('value'))]) })
};
