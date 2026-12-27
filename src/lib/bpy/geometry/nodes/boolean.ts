// Mesh Boolean: the Boolean modifier's work (mod-boolean.ts) on several meshes, with the values of every attribute. The
// result is the same shape as Blender's, its elements in another order and faces with holes cut open in other places. The
// exact solver's Self Intersection and Hole Tolerant change nothing for the closed meshes it takes here
import { UvLayer } from '../../columns';
import { at, cross, dot, f32, length, sub, type Vec3 } from '../../math';
import { edgeKey, type MeshData } from '../../mesh';
import { combined } from '../../mod-boolean';
import { unsupported, type Material } from '../../scene';
import type { Share } from '../curve-eval';
import { attributeField, flag } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { joinMeshes, realized, taken } from '../ops';
import { Geo, GeoMesh, Instances } from '../set';
import { cornersOf } from './mesh-ops';
import { flush, overlapping } from './overlap';
import { Remade } from './remade';

const FROM = '\0face';

/** The share each corner of a flat face has in a point on it (mean value coordinates) */
function sharesOf(corners: Vec3[], p: Vec3, size: number): number[] {
  const to = corners.map((c) => sub(c, p));
  const next = (i: number): number => (i + 1) % corners.length;
  const none = corners.map(() => 0);
  const near = 1e-6 * size;
  const on = to.findIndex((v) => length(v) <= near);
  if (on >= 0) return none.with(on, 1);
  // On an edge its two ends have it all
  for (const [i, v] of to.entries()) {
    const j = next(i);
    const [w, side] = [to[j] ?? v, sub(corners[j] ?? p, corners[i] ?? p)];
    if (dot(v, w) < 0 && length(cross(v, w)) <= near * length(side)) return none.with(i, length(w) / length(side)).with(j, length(v) / length(side));
  }
  const half = to.map((v, i) => {
    const w = to[next(i)] ?? v;
    return length(cross(v, w)) / (length(v) * length(w) + dot(v, w));
  });
  const parts = to.map((v, i) => ((half.at(i - 1) ?? 0) + at(half, i)) / length(v));
  const sum = parts.reduce((x, y) => x + y, 0);
  return parts.map((x) => x / sum);
}

/** The edge of a mesh's face that both points lie on */
function edgeUnder(me: MeshData, f: number, edges: Map<number, number>, a: Vec3, b: Vec3): number | undefined {
  const verts = me.faceVerts(f);
  for (const [i, v] of verts.entries()) {
    const w = at(verts, (i + 1) % verts.length);
    const [from, along] = [me.vert(v), sub(me.vert(w), me.vert(v))];
    const size = length(along);
    if ([a, b].every((p) => length(cross(sub(p, from), along)) <= 1e-6 * size * size && dot(sub(p, from), along) >= -1e-6 * size * size && dot(sub(p, from), along) <= (1 + 1e-6) * size * size)) return edges.get(edgeKey(v, w));
  }
  return undefined;
}

/** Every mesh in a geometry: an instance counts as one of its own */
function meshesOf(c: NodeCall, g: Geo): GeoMesh[] {
  const own = g.mesh ? [g.mesh] : [];
  const inst = g.instances;
  if (!inst) return own;
  return [...own, ...Array.from({ length: inst.n }, (_, i) => {
    const one = realized(new Geo({ instances: new Instances(inst.refs, 1, taken(inst.attrs, 'INSTANCE', [i])) }), (r) => c.shown(r), [1]);
    // Making it real joins its material slots, which a Boolean does itself
    const ref = inst.refs[at(inst.index, i)];
    const shown = ref && c.shown(ref).mesh?.me;
    if (shown && one.mesh) Object.assign(one.mesh.me, { materialIndex: shown.materialIndex, slots: shown.slots });
    return one;
  }).flatMap((one) => meshesOf(c, one))];
}

/** The result with the materials of all the meshes. Blender's list leaves out empty slots but where a first mesh is cut, and only the fast solver counts without them */
function painted(mesh: GeoMesh, meshes: GeoMesh[], facesBefore: number[], faceOf: number[] | undefined, operation: string, solver: string): GeoMesh {
  const slotsOf = ({ me }: GeoMesh): (Material | null)[] => (me.slots?.length ? me.slots : [null]);
  const wide = [...new Set(meshes.flatMap(slotsOf))];
  const slots = operation === 'DIFFERENCE' ? wide : wide.filter((x) => x);
  const { me } = mesh;
  me.slots = slots;
  // A mesh left alone keeps its numbers
  if (!faceOf) me.materialIndex = meshes[0]?.me.materialIndex ?? me.materialIndex;
  else me.materialIndex = Int32Array.from(faceOf, (f) => {
    const i = facesBefore.findLastIndex((n) => n <= f);
    const src = meshes[i];
    if (!src) return 0;
    const own = at(src.me.materialIndex, f - at(facesBefore, i));
    const mat = slotsOf(src)[own];
    if (mat === undefined) return solver === 'FLOAT' ? own : 0;
    return Math.max(0, (solver === 'FLOAT' ? slots : wide).indexOf(mat));
  });
  return mesh;
}

export const BOOLEAN_NODES: Record<string, NodeFn> = {
  GeometryNodeMeshBoolean: (c) => {
    const [operation, solver] = [c.prop('operation'), c.prop('solver')];
    const cut = c.anonymous();
    const work = (): Geo => {
      // Blender takes no instances in Mesh 1, and cuts the second mesh where there is no first
      const meshes = [...(operation === 'DIFFERENCE' ? [c.geo('Mesh 1').mesh ?? new GeoMesh()] : []), ...c.geos('Mesh 2').flatMap((g) => meshesOf(c, g))].filter((m) => m.me.faceCount);
      if (solver === 'FLOAT' && meshes.some(({ me }) => new Set(me.loopVert).size < me.vertCount)) throw unsupported('Mesh Boolean of a mesh with vertices or edges outside its faces', "Delete them, or set the node's solver to 'EXACT', which drops them.");
      if (meshes.some(({ me }) => overlapping(me, solver === 'EXACT'))) throw unsupported("Mesh Boolean of a mesh whose own parts run into each other, or touch with the solver 'EXACT'", 'Link each part into Mesh 2 by itself, or use instances, which count as meshes of their own.');
      // Blender's fast solver leaves faces over or out there
      if (solver === 'FLOAT' && flush(meshes.map((m) => m.me))) throw unsupported("Mesh Boolean with the solver 'FLOAT' where a face of one mesh lies on a face of another", "Move or scale one of them a little so that they cross, or set the node's solver to 'EXACT'.");
      const all = joinMeshes(meshes.map((mesh) => ({ mesh })));
      const facesBefore = meshes.map((_, i) => meshes.slice(0, i).reduce((n, m) => n + m.me.faceCount, 0));
      if (meshes.length < 2) return new Geo({ mesh: painted(all, meshes, facesBefore, undefined, operation, solver) });
      // Each mesh by itself, its faces numbered as among all
      const parts = meshes.map(({ me }, i) => {
        const part = new GeoMesh(me).copy().me;
        part.uvLayers = [new UvLayer(FROM, Array.from(me.loopFaces()).flatMap((f) => [f + at(facesBefore, i), 0]))];
        return part;
      });
      const [first, ...others] = parts;
      if (!first) return new Geo();
      const how = { operation, transfer: false, simple: solver === 'MANIFOLD', slots: [] };
      // What all of them share, where the modifier has what the first shares with any other
      const made = operation === 'INTERSECT' ? others.reduce((x, y) => (x.faceCount ? combined(x, [y], how) : x), first) : combined(first, others, how);
      const from = made.uvLayers.find((l) => l.name === FROM)?.uv ?? [];
      const faceOf = Array.from(made.loopStart, (l) => Math.round(at(from, l * 2)));
      const { me } = all;
      const size = Math.max(...Array.from(me.co, Math.abs));
      const place = (v: Vec3): string => v.map(f32).join();
      const old = new Map(Array.from({ length: me.vertCount }, (_, v): [string, number] => [place(me.vert(v)), v]));
      const oldEdges = new Map(Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e]));
      // The fast solver gives the corners of a face it cuts values only where a mesh has a UV map
      const bare = solver === 'FLOAT' && ![...all.attrs.values()].some((a) => a.domain === 'CORNER' && a.as === 'FLOAT2');
      const vertsBefore = meshes.map((_, i) => meshes.slice(0, i).reduce((n, m) => n + m.me.vertCount, 0));
      const out = new Remade(all);
      for (let v = 0; v < made.vertCount; v++) {
        const was = old.get(place(made.vert(v)));
        // Blender's exact solver reads the values of the first mesh at the numbers of a later mesh's vertices
        const read = was === undefined || solver !== 'EXACT' ? was : was - at(vertsBefore, vertsBefore.findLastIndex((n) => n <= was));
        out.vert(...(read === undefined ? [] : [[read, 1] as const]));
      }
      const facesAt = made.facesByEdge();
      const meshOf = (f: number): number => facesBefore.findLastIndex((n) => n <= f);
      const crossing = new Uint8Array(made.edges.length / 2);
      for (let e = 0; e < made.edges.length / 2; e++) {
        const [a, b] = [at(made.edges, e * 2), at(made.edges, e * 2 + 1)];
        const faces = (facesAt[e] ?? []).map((f) => at(faceOf, f));
        // The Manifold solver knows an old edge only by an end it still has
        const known = solver !== 'MANIFOLD' || [a, b].some((v) => old.has(place(made.vert(v))));
        const under = known ? faces.flatMap((f) => edgeUnder(me, f, oldEdges, made.vert(a), made.vert(b)) ?? []) : [];
        out.edge(a, b, ...under.slice(0, 1).map((x): Share => [x, 1]));
        crossing[e] = Number(new Set(faces.map(meshOf)).size > 1);
      }
      for (let f = 0; f < made.faceCount; f++) {
        const src = at(faceOf, f);
        const corners = cornersOf(me, src);
        const places = corners.map((l) => me.vert(at(me.loopVert, l)));
        const verts = made.faceVerts(f);
        const whole = verts.length === corners.length && verts.every((v) => places.some((p) => place(p) === place(made.vert(v))));
        out.face(verts, verts.map((v): Share[] => {
          if (bare && !whole) return [];
          return sharesOf(places, made.vert(v), size).flatMap((w, i): Share[] => (w ? [[at(corners, i), w]] : []));
        }), src);
      }
      const mesh = out.done();
      mesh.me.co = made.co;
      mesh.attrs.set(cut, { t: 'BOOLEAN', domain: 'EDGE', a: crossing });
      return new Geo({ mesh: painted(mesh, meshes, facesBefore, faceOf, operation, solver) });
    };
    return { Mesh: work(), 'Intersecting Edges': solver === 'FLOAT' ? flag(false) : attributeField(cut, 'BOOLEAN') };
  }
};
