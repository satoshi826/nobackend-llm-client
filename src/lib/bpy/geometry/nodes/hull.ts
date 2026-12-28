// Convex Hull: bpy's hull (../../hull.ts) with its flat parts as one face each. Blender's hull is the same, its elements in
// another order, which comes from how it is found and cannot be told from outside
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from '../../math';
import { hullTriangles } from '../../hull';
import { MeshData } from '../../mesh';
import { Drawn } from '../curve-eval';
import type { NodeFn } from '../node';
import { blank } from '../ops';
import { Geo, GeoMesh, sizeOf } from '../set';
import { everywhere } from './util';

/** The hull's faces, all turned out; of points in a plane a face on each side, on a line the edge between its ends */
function hullOf(p: Vec3[]): number[][] {
  const [o] = p;
  if (!o) return [];
  const farthest = (d: (v: Vec3) => number): number => p.reduce((best, v, i) => (d(v) > d(p[best] ?? o) ? i : best), 0);
  const x = farthest((v) => length(sub(v, o)));
  const along = sub(p[x] ?? o, o);
  const size = length(along);
  if (!size) return [[0]];
  const y = farthest((v) => length(cross(along, sub(v, o))));
  const across = cross(along, sub(p[y] ?? o, o));
  if (length(across) <= 1e-7 * size * size) return [[x, farthest((v) => length(sub(v, p[x] ?? o)))]];
  const normal = normalize(across);
  if (p.every((v) => Math.abs(dot(normal, sub(v, o))) <= 1e-7 * size)) {
    // Points in a plane are the base of a hull with a point above them
    const base = joined([...p, add(o, scale(normal, size))], size).find((f) => !f.includes(p.length)) ?? [];
    return [base, [...base].reverse()];
  }
  return joined(p, size);
}

/** The hull with the triangles in one plane joined */
function joined(p: Vec3[], size: number): number[][] {
  const tris = hullTriangles(p) ?? [];
  const over = new Map(tris.flatMap((t, i) => t.map((a, k): [string, number] => [`${a},${t[(k + 1) % 3]}`, i])));
  const done = new Set<number>();
  return tris.flatMap((seed, first) => {
    if (done.has(first)) return [];
    const [a, b, c] = seed.map((v): Vec3 => p[v] ?? [0, 0, 0]);
    if (!a || !b || !c) return [];
    const n = normalize(cross(sub(b, a), sub(c, a)));
    const part = [first];
    done.add(first);
    const next = new Map<number, number>();
    for (const i of part) for (const [k, v] of (tris[i] ?? []).entries()) {
      const w = tris[i]?.[(k + 1) % 3] ?? v;
      const j = over.get(`${w},${v}`) ?? i;
      const flat = tris[j]?.every((q) => Math.abs(dot(n, sub(p[q] ?? a, a))) <= 1e-10 * size) ?? false;
      if (part.includes(j)) continue;
      if (!flat || done.has(j)) next.set(v, w);
      else {
        done.add(j);
        part.push(j);
      }
    }
    // An edge met before the triangle across it was taken is no rim
    const inner = new Set(part);
    for (const [v, w] of next) if (inner.has(over.get(`${w},${v}`) ?? -1)) next.delete(v);
    const [start] = next.keys();
    const loop: number[] = [];
    for (let v = start; v !== undefined && loop.length < next.size && (v !== start || !loop.length); v = next.get(v)) loop.push(v);
    return [loop];
  });
}

export const HULL_NODES: Record<string, NodeFn> = {
  GeometryNodeConvexHull: (c) => ({
    'Convex Hull': everywhere(c, c.geo('Geometry'), (g) => {
      const rows = [g.mesh?.me.co, g.points?.attrs.get('position')?.a, g.curves && new Drawn(g.curves).co];
      const p = rows.flatMap((co) => Array.from({ length: (co?.length ?? 0) / 3 }, (_, i): Vec3 => [co?.[i * 3] ?? 0, co?.[i * 3 + 1] ?? 0, co?.[i * 3 + 2] ?? 0]));
      if (!p.length) return new Geo();
      const faces = hullOf(p);
      const used = [...new Set(faces.flat())];
      const at = new Map(used.map((v, i) => [v, i]));
      const me = new MeshData();
      me.co = used.flatMap((v) => p[v] ?? []);
      for (const f of faces) if (f.length > 2) me.addFace(f.map((v) => at.get(v) ?? 0), true);
      if (used.length === 2) me.edges = [0, 1];
      me.calcEdges();
      const mesh = new GeoMesh(me);
      // The mesh's attributes are there with their start values; a color's is white
      for (const [name, a] of g.mesh?.attrs ?? []) {
        const n = sizeOf({ k: 'MESH', mesh }, a.domain);
        mesh.attrs.set(name, { ...a, a: a.t === 'RGBA' ? new Float32Array(n * 4).fill(1) : blank(a.t, n) });
      }
      return new Geo({ mesh });
    })
  })
};
