// The nodes that look for a place on another geometry: the nearest of its points, edges or faces, what a ray hits, and
// where a place on a UV map is
import { add, at, identity, length, normalize, scale, sub, type Vec3 } from '../../math';
import type { Spot, TriTree } from '../../tri-tree';
import { constant, Field, pick, POSITION, valuesOn, type Ctx, type Vals } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { blank } from '../ops';
import { rowOf, type Comp, type GeoMesh, type Kind, type Row } from '../set';
import { FlatGrid } from './flat-grid';
import { dataKind } from './input';
import { nearestIn } from './nearest';
import { mixedAt, treeOf, trianglesOf, type Blend } from './surface';

/** What is found for each element from fields' values there. The outputs of a node are often read one after another at
 * the same places: the last answer is kept with what it was for */
function finder<T>(inputs: Field[], find: (i: number, vals: Vals[]) => T): (ctx: Ctx) => T[] {
  let last: { vals: Vals[]; all: T[] } | undefined;
  return (ctx) => {
    const vals = inputs.map((f) => f.at(ctx));
    if (last?.vals.every((v, k) => same(v.a, vals[k]?.a))) return last.all;
    const all = Array.from({ length: Math.max(...vals.map((v) => v.n)) }, (_, i) => find(i, vals));
    last = { vals, all };
    return all;
  };
}
const same = (a: Row, b: Row | undefined): boolean => a === b || (a.length === b?.length && a.every((x, i) => x === b[i]));
/** Something worked out once, when it is first asked for */
function lazy<T>(work: () => T): () => T {
  let made: { v: T } | undefined;
  return () => (made ??= { v: work() }).v;
}
const number = (v: Vals | undefined, i: number, k = 0): number => (v ? pick(v, i, k) : 0);
const place = (v: Vals | undefined, i: number): Vec3 => [number(v, i), number(v, i, 1), number(v, i, 2)];
/** Where a node looks from: a field linked to its input, or each element's own place */
const from = (c: NodeCall, id: string): Field => (c.linked(id) ? c.field(id) : POSITION);

/** An output with a value for each thing found; one that is the same everywhere stays so */
const given = <T>(t: Kind, found: (ctx: Ctx) => T[], put: (row: Row, i: number, one: T) => void): Field =>
  new Field(t, (ctx) => {
    const all = found(ctx);
    const a = rowOf(t, all.length);
    all.forEach((one, i) => put(a, i, one));
    return { t, n: all.length, a };
  });

/** The nearest of the triangles that have the group asked for */
type Search = (p: Vec3, group: number) => { spot: Spot; tree: TriTree; id: number } | undefined;
/** verts: three for each thing to look for; group: the group of the thing with a number */
function search(co: Row, verts: number[], group: (i: number) => number): Search {
  const sets = new Map<number, { ids: number[]; verts: number[] }>();
  for (let i = 0; i < verts.length / 3; i++) {
    const g = group(i);
    let set = sets.get(g);
    if (!set) sets.set(g, (set = { ids: [], verts: [] }));
    set.ids.push(i);
    set.verts.push(at(verts, i * 3), at(verts, i * 3 + 1), at(verts, i * 3 + 2));
  }
  const trees = new Map<number, TriTree>();
  return (p, g) => {
    const set = sets.get(g);
    if (!set) return undefined;
    let tree = trees.get(g);
    if (!tree) trees.set(g, (tree = treeOf(co, set.verts)));
    const spot = nearestIn(tree, p);
    return spot.tri < 0 ? undefined : { spot, tree, id: at(set.ids, spot.tri) };
  };
}

/** A mesh's triangles and a value on its corners, for a value at places between them */
function surface(c: NodeCall, mesh: GeoMesh, id: string, t: Kind) {
  const { corners, faces } = trianglesOf(mesh.me);
  const blend = (tri: number, parts: Vec3): Blend => ({ corners: [at(corners, tri * 3), at(corners, tri * 3 + 1), at(corners, tri * 3 + 2)], parts });
  const values = lazy(() => valuesOn(c.field(id, t), { k: 'MESH', mesh }, 'CORNER'));
  const mixed = (found: (ctx: Ctx) => Blend[]): Field =>
    new Field(t, (ctx) => {
      const all = found(ctx);
      return { t, n: all.length, a: mixedAt(values(), all) };
    });
  return { corners, faces, blend, mixed, verts: corners.map((l) => at(mesh.me.loopVert, l)) };
}
/** What the outputs of a node give where there are no faces to look at */
function nothing(c: NodeCall): Record<string, Field> {
  return Object.fromEntries(c.node.kind.outputs.map((o) => {
    const t = dataKind(o.t);
    return [o.id, constant(t, t === 'MATRIX' ? identity() : blank(t, 1))];
  }));
}
const valid = (found: (ctx: Ctx) => unknown[]): Field => given('BOOLEAN', found, (row, i, one) => (row[i] = Number(one !== undefined)));

function proximity(c: NodeCall): ReturnType<NodeFn> {
  const target = c.prop('target_element');
  const domain = target === 'POINTS' ? 'POINT' : target === 'EDGES' ? 'EDGE' : 'FACE';
  const ids = c.field('Group ID');
  const searches = lazy((): Search[] =>
    c.geo('Target').comps.flatMap((comp: Comp) => {
      if (comp.k === 'POINTCLOUD' && domain === 'POINT') {
        const group = valuesOn(ids, comp, 'POINT');
        return [search(comp.points.attrs.get('position')?.a ?? rowOf('VECTOR', 0), Array.from({ length: comp.points.n * 3 }, (_, i) => Math.floor(i / 3)), (i) => pick(group, i))];
      }
      if (comp.k !== 'MESH') return [];
      const { me } = comp.mesh;
      const group = valuesOn(ids, comp, domain);
      if (domain === 'FACE') {
        const { corners, faces } = trianglesOf(me);
        return [search(me.co, corners.map((l) => at(me.loopVert, l)), (i) => pick(group, at(faces, i)))];
      }
      const verts = domain === 'POINT' ? Array.from({ length: me.vertCount * 3 }, (_, i) => Math.floor(i / 3)) : Array.from({ length: me.edges.length / 2 }, (_, e) => [at(me.edges, e * 2), at(me.edges, e * 2 + 1), at(me.edges, e * 2 + 1)]).flat();
      return [search(me.co, verts, (i) => pick(group, i))];
    })
  );
  const found = finder([from(c, 'Source Position'), c.field('Sample Group ID')], (i, [p, g]) => {
    const [best] = searches().flatMap((s) => s(place(p, i), number(g, i)) ?? []).sort((a, b) => a.spot.far - b.spot.far);
    return best && { far: best.spot.far, point: best.tree.point(best.spot.tri, best.spot.parts) };
  });
  return { Position: given('VECTOR', found, (row, i, one) => row.set(one?.point ?? [], i * 3)), Distance: given('VALUE', found, (row, i, one) => (row[i] = one?.far ?? 0)), 'Is Valid': valid(found) };
}

function nearestSurface(c: NodeCall): ReturnType<NodeFn> {
  const t = dataKind(c.prop('data_type'));
  const { mesh } = c.geo('Mesh');
  if (!mesh?.me.faceCount) return nothing(c);
  const all = surface(c, mesh, 'Value', t);
  const find = lazy(() => {
    const group = valuesOn(c.field('Group ID'), { k: 'MESH', mesh }, 'FACE');
    return search(mesh.me.co, all.verts, (i) => pick(group, at(all.faces, i)));
  });
  const found = finder([from(c, 'Sample Position'), c.field('Sample Group ID')], (i, [p, g]): Blend => {
    const one = find()(place(p, i), number(g, i));
    return one && all.blend(one.id, one.spot.parts);
  });
  return { Value: all.mixed(found), 'Is Valid': valid(found) };
}

function uvSurface(c: NodeCall): ReturnType<NodeFn> {
  const t = dataKind(c.prop('data_type'));
  const { mesh } = c.geo('Mesh');
  if (!mesh?.me.faceCount) return nothing(c);
  const all = surface(c, mesh, 'Value', t);
  const grid = lazy(() => {
    const uv = valuesOn(c.field('Source UV Map'), { k: 'MESH', mesh }, 'CORNER');
    return new FlatGrid(Float32Array.from({ length: all.corners.length * 2 }, (_, i) => pick(uv, at(all.corners, i >> 1), i % 2)));
  });
  const found = finder([c.field('Sample UV')], (i, [p]): Blend => {
    const [u, v] = place(p, i);
    const one = grid().find(u, v);
    return one && all.blend(one.tri, one.parts);
  });
  return { Value: all.mixed(found), 'Is Valid': valid(found) };
}

/** Thrown for a value Blender never makes: the geometry of the modifier that asks for it, by whatever way, is empty */
export class NeverMade extends Error {}

function raycast(c: NodeCall): ReturnType<NodeFn> {
  const t = dataKind(c.prop('data_type'));
  const { mesh } = c.geo('Target Geometry');
  if (!mesh?.me.faceCount) return nothing(c);
  const all = surface(c, mesh, 'Attribute', t);
  const tree = lazy(() => treeOf(mesh.me.co, all.verts));
  // Blender does not see a ray that runs along an axis in the far side of the box around the faces, but where these are
  // so few that it looks at each
  const high = lazy(() => [0, 1, 2].map((k) => all.verts.reduce((most, v) => Math.max(most, at(mesh.me.co, v * 3 + k)), -Infinity)));
  const beside = (p: Vec3, way: Vec3): boolean => all.faces.length > 4 && way.some((x, k) => x === 0 && at(p, k) >= at(high(), k));
  const how = c.text('Interpolation');
  const nearest = how === 'Nearest';
  const found = finder([from(c, 'Source Position'), c.field('Ray Direction'), c.field('Ray Length')], (i, [p, d, l]) => {
    const [start, way, reach] = [place(p, i), normalize(place(d, i)), number(l, i)];
    const { tri, far } = tree().ahead(start, way, reach);
    if (tri < 0 || (far > 0 && beside(start, way))) return { reach, hit: undefined };
    const point = add(start, scale(way, far));
    const parts: Vec3 = [0, 0, 0];
    tree().nearestOn(tri, point, parts);
    const away = tree().corners(tri).map((co) => length(sub(co, point)));
    const most = away.indexOf(Math.min(...away));
    return { reach, hit: { point, far, normal: tree().normal(tri), blend: all.blend(tri, nearest ? [Number(most === 0), Number(most === 1), Number(most === 2)] : parts) } };
  });
  const hits = (ctx: Ctx) => found(ctx).map((f) => f.hit);
  return {
    'Is Hit': valid(hits),
    'Hit Position': given('VECTOR', hits, (row, i, one) => row.set(one?.point ?? [], i * 3)),
    'Hit Normal': given('VECTOR', hits, (row, i, one) => row.set(one?.normal ?? [], i * 3)),
    'Hit Distance': given('VALUE', found, (row, i, { hit, reach }) => (row[i] = hit?.far ?? reach)),
    Attribute: () => {
      if (!how) throw new NeverMade();
      return all.mixed((ctx) => hits(ctx).map((h) => h?.blend));
    }
  };
}

export const NEAR_NODES: Record<string, NodeFn> = {
  GeometryNodeProximity: proximity,
  GeometryNodeSampleNearestSurface: nearestSurface,
  GeometryNodeSampleUVSurface: uvSurface,
  GeometryNodeRaycast: raycast
};
