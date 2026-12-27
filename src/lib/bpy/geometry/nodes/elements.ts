// The nodes that make several of an element, or one of several: Duplicate Elements, Merge by Distance
import { UvLayer } from '../../columns';
import { add, at, length, scale, sub } from '../../math';
import { edgeKey, MeshData } from '../../mesh';
import { unsupported } from '../../scene';
import { nearX, weld } from '../../weld';
import { attributeField, ctxOf, pick } from '../field';
import { Mix, type Share } from '../curve-eval';
import { hash2 } from '../hash';
import type { NodeCall, NodeFn, Out } from '../node';
import { adapted } from '../ops';
import { Cloud, Curves, domainsOf, Geo, GeoMesh, Instances, type Attrs, type Comp, type Domain } from '../set';
import { cornersOf } from './mesh-ops';
import { anyOf, Remade } from './remade';
import { changed, everywhere, taken } from './util';

/** The attributes with those of other domains brought to one; UV maps and ids go */
const broughtTo = (me: MeshData, attrs: Attrs, to: Domain, from: Domain[]): Attrs => new Map([...attrs].filter(([name, a]) => (name === 'id' ? a.domain === 'POINT' : a.as !== 'FLOAT2' || a.domain !== 'CORNER')).map(([name, a]) => [name, from.includes(a.domain) ? { ...a, domain: to, a: adapted(me, a, to) } : a]));
const withIds = (made: Attrs, from: Attrs, ids: number[]): Attrs => new Map([...made, ...[...taken(from, 'POINT', ids)].filter(([name]) => name === 'id')]);
/** The attributes of copies with the number of each copy among its element's; ids are made anew for all but the first, and only points keep them */
function copied(attrs: Attrs, copies: Map<Domain, number[]>, name: string, domain: Domain): Attrs {
  const { a: ids, domain: on } = attrs.get('id') ?? {};
  const out: Attrs = new Map([...attrs].filter(([k]) => k !== 'id'));
  const n = copies.get('POINT');
  if (ids && on === 'POINT' && n) out.set('id', { t: 'INT', domain: 'POINT', a: Int32Array.from(ids, (id, i) => (at(n, i) ? hash2(id, at(n, i)) : id)) });
  out.set(name, { t: 'INT', domain, a: Int32Array.from(copies.get(domain) ?? []) });
  return out;
}
/** Which element each copy is of, and which of its copies it is; ids: whose id it gets. As in Blender 5.3, copied points get those of the first points, not of the selected ones */
function amounts(c: NodeCall, comp: Comp, domain: Domain): { of: number[]; nth: number[]; ids: number[] } {
  const ctx = ctxOf(comp, domain);
  const [sel, amount] = [c.field('Selection').at(ctx), c.field('Amount').at(ctx)];
  const [of, nth, ids]: [number[], number[], number[]] = [[], [], []];
  let turn = 0;
  for (let i = 0; i < ctx.n; i++) {
    if (!pick(sel, i)) continue;
    for (let k = 0; k < pick(amount, i); k++) {
      of.push(i);
      nth.push(k);
      ids.push(turn);
    }
    turn++;
  }
  return { of, nth, ids };
}

/** A mesh of some of its vertices, edges or faces in the order given, each with vertices of its own. attrs: its attributes, where what is left has no place for some */
export function meshPieces(mesh: GeoMesh, domain: Domain, of: number[], attrs = mesh.attrs): GeoMesh {
  const { me } = mesh;
  if (domain === 'POINT' || domain === 'EDGE') {
    const bare = new MeshData();
    Object.assign(bare, { co: me.co, edges: domain === 'EDGE' ? me.edges : [], sharpEdge: domain === 'EDGE' ? me.sharpEdge : [], slots: me.slots });
    const out = new Remade(new GeoMesh(bare, attrs));
    for (const x of of) {
      if (domain === 'POINT') out.vert([x, 1]);
      else out.edge(out.vert([at(me.edges, x * 2), 1]), out.vert([at(me.edges, x * 2 + 1), 1]), [x, 1]);
    }
    return out.done();
  }
  const edges = new Map(Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e]));
  const out = new Remade(new GeoMesh(me, attrs));
  for (const f of of) {
    const own = cornersOf(me, f);
    const old = own.map((l) => at(me.loopVert, l));
    const verts = old.map((v) => out.vert([v, 1]));
    verts.forEach((v, k) => out.edge(v, at(verts, (k + 1) % verts.length), [edges.get(edgeKey(at(old, k), at(old, (k + 1) % old.length))) ?? 0, 1]));
    out.face(verts, own, f);
  }
  return out.done();
}
/** Without faces, or without edges, what they had goes to what is left */
function meshCopies(c: NodeCall, mesh: GeoMesh, domain: Domain, name: string): GeoMesh {
  const { me } = mesh;
  const { of, nth, ids } = amounts(c, { k: 'MESH', mesh }, domain);
  const made = meshPieces(mesh, domain, of, domain === 'FACE' ? mesh.attrs : broughtTo(me, mesh.attrs, domain, domain === 'EDGE' ? ['FACE', 'CORNER'] : ['EDGE', 'FACE', 'CORNER']));
  const points = nth.flatMap((n, i) => Array.from({ length: domain === 'POINT' ? 1 : domain === 'EDGE' ? 2 : at(me.loopTotal, at(of, i)) }, () => n));
  return new GeoMesh(made.me, copied(domain === 'POINT' ? withIds(made.attrs, mesh.attrs, ids) : made.attrs, new Map([['POINT', points], [domain, nth]]), name, domain));
}

/** Curves made of some whole curves in the order given, or of curves of one point each */
export function curvePieces(curves: Curves, domain: 'POINT' | 'CURVE', of: number[]): Curves {
  const { offsets } = curves;
  const which: number[] = [];
  const ends = [0];
  for (const x of of) {
    for (let p = domain === 'POINT' ? x : at(offsets, x); p < (domain === 'POINT' ? x + 1 : at(offsets, x + 1)); p++) which.push(p);
    ends.push(which.length);
  }
  const curveOf = Array.from({ length: curves.curveCount }, (_, i) => Array.from({ length: at(offsets, i + 1) - at(offsets, i) }, () => i)).flat();
  return new Curves(Int32Array.from(ends), new Map([...taken(curves.attrs, 'POINT', which), ...taken(curves.attrs, 'CURVE', domain === 'POINT' ? of.map((p) => at(curveOf, p)) : of)]));
}
function curveCopies(c: NodeCall, curves: Curves, domain: 'POINT' | 'CURVE', name: string): Curves {
  const { of, nth, ids } = amounts(c, { k: 'CURVE', curves }, domain);
  const made = curvePieces(curves, domain, of);
  const { offsets, attrs } = made;
  const points = nth.flatMap((n, i) => Array.from({ length: at(offsets, i + 1) - at(offsets, i) }, () => n));
  made.attrs = copied(domain === 'POINT' ? withIds(attrs, curves.attrs, ids) : attrs, new Map([['POINT', points], [domain, nth]]), name, domain);
  return made;
}

function duplicated(c: NodeCall): Record<string, Out> {
  const setting = c.prop('domain');
  if (setting === 'LAYER') throw unsupported('Duplicate Elements of layers', 'Duplicate splines, points, edges, faces or instances.');
  const domain: Domain = setting === 'SPLINE' ? 'CURVE' : setting === 'EDGE' || setting === 'FACE' || setting === 'INSTANCE' ? setting : 'POINT';
  const name = c.anonymous();
  const geo = c.geo('Geometry');
  const copies = (g: Geo): Geo => {
    const out = domain === 'EDGE' ? g.with({}) : new Geo();
    for (const comp of g.comps) {
      if (!domainsOf(comp).includes(domain)) continue;
      if (comp.k === 'MESH') out.mesh = meshCopies(c, comp.mesh, domain, name);
      else if (comp.k === 'CURVE') out.curves = curveCopies(c, comp.curves, domain === 'POINT' ? 'POINT' : 'CURVE', name);
      else {
        const { of, nth, ids } = amounts(c, comp, domain);
        const from = comp.k === 'POINTCLOUD' ? comp.points.attrs : comp.instances.attrs;
        const attrs = copied(withIds(taken(from, domain, of), from, ids), new Map([[domain, nth]]), name, domain);
        if (comp.k === 'POINTCLOUD') out.points = new Cloud(of.length, attrs);
        else out.instances = new Instances(comp.instances.refs, of.length, attrs);
      }
    }
    return out;
  };
  return { Geometry: domain === 'INSTANCE' ? copies(geo) : everywhere(c, geo, copies), 'Duplicate Index': attributeField(name, 'INT') };
}

/** Which point each point goes to: the earliest one within the distance that has not gone itself; clear: whether another order would give the same */
function targets(me: MeshData, dist: number, takes: (v: number) => boolean): { map: number[]; clear: boolean } {
  const map = Array.from({ length: me.vertCount }, (_, i) => i);
  const around = nearX(me, dist);
  const near = (v: number): number[] => around(at(me.co, v * 3)).filter((u) => u !== v && takes(u) && length(sub(me.vert(v), me.vert(u))) <= dist);
  for (let v = 0; v < map.length; v++) if (map[v] === v && takes(v)) for (const u of near(v)) if (u > v && map[u] === u) map[u] = v;
  return { map, clear: map.every((to, v) => !takes(v) || near(v).every((u) => map[u] === to)) };
}
/** The numbers of the elements that go to the same place, by it */
function gathered(n: number, to: (i: number) => number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const have = out.get(to(i));
    if (have) have.push(i);
    else out.set(to(i), [i]);
  }
  return out;
}
const even = (of: number[]): Share[] => of.map((i): Share => [i, 1 / of.length]);

/** A face that comes back to a vertex, as the faces it falls into there: what is left when each ring that closes is taken off, then those rings */
function ringsOf(verts: number[]): number[][] {
  const rest: number[] = [];
  const closed: number[][] = [];
  for (const v of verts) {
    const back = rest.indexOf(v);
    if (back >= 0) closed.push(rest.splice(back));
    rest.push(v);
  }
  return [rest, ...closed];
}

/** A mesh with each vertex moved into the one it goes to: each of what is left has the mean of what went into it */
export function merged(mesh: GeoMesh, map: number[]): GeoMesh {
  const { me } = mesh;
  const sets = gathered(me.vertCount, (v) => at(map, v));
  const now = new Map([...sets.keys()].sort((a, b) => a - b).map((v, i): [number, number] => [v, i]));
  const place = (v: number): number => now.get(at(map, v)) ?? 0;
  const out = new Remade(mesh, true);
  for (const v of now.keys()) out.vert(...even(sets.get(v) ?? []));
  // What is left of the edges and faces is for weld to say; a layer of the corners tells which face each was
  const bare = me.copy();
  bare.uvLayers = [new UvLayer('\0face', Array.from(me.loopFaces(), (f) => [f, 0]).flat())];
  const left = weld(bare, map);
  const edges = gathered(me.edges.length / 2, (e) => edgeKey(place(at(me.edges, e * 2)), place(at(me.edges, e * 2 + 1))));
  for (let e = 0; e < left.edges.length; e += 2) {
    const [a, b] = [at(left.edges, e), at(left.edges, e + 1)];
    out.edge(a, b, ...even(edges.get(edgeKey(a, b)) ?? []));
  }
  const rings = Array.from({ length: left.faceCount }, (_, f) => {
    const [rest = [], ...closed] = ringsOf(left.faceVerts(f));
    return { from: Math.round(at(left.uvLayers[0]?.uv ?? [], at(left.loopStart, f) * 2)), rest, closed };
  });
  const faces = [...rings.map((r) => ({ verts: r.rest, from: r.from })), ...rings.flatMap((r) => r.closed.map((verts) => ({ verts, from: r.from })))];
  for (const { verts, from } of faces) {
    if (verts.length < 3) continue;
    const own = cornersOf(me, from);
    out.face(verts, verts.map((v) => even(own.filter((l) => place(at(me.loopVert, l)) === v))), from);
  }
  return out.done();
}

function mergeByDistance(c: NodeCall): Geo {
  const dist = c.num('Distance');
  const connected = c.text('Mode') === 'Connected';
  return everywhere(c, c.geo('Geometry'), (g) => changed(g, (comp) => {
    const sel = c.field('Selection').at(ctxOf(comp, 'POINT'));
    const takes = (v: number) => pick(sel, v) !== 0;
    if (comp.k === 'MESH') {
      const map = connected ? joined(comp.mesh.me, dist, takes) : targets(comp.mesh.me, dist, takes).map;
      if (map.some((to, v) => to !== v)) Object.assign(comp.mesh, merged(comp.mesh, map));
    } else if (comp.k === 'POINTCLOUD' && !connected) {
      const places = new MeshData();
      places.co = comp.points.attrs.get('position')?.a ?? [];
      const { map, clear } = targets(places, dist, takes);
      const all = map.map((_, v) => v);
      // Of more than 32 points Blender takes others first, in an order that cannot be seen from outside
      if (!clear && all.filter(takes).length > 32) throw unsupported('Merge by Distance of points that are each near some but not all of the others', 'Put Points to Vertices before it and Mesh to Points after it.');
      // The points not selected come first
      const sets = [...gathered(comp.points.n, (v) => at(map, v))].sort(([p], [q]) => Number(takes(p)) - Number(takes(q)) || p - q);
      const mix = new Mix();
      for (const [, of] of sets) mix.add(...even(of));
      Object.assign(comp.points, new Cloud(mix.n, new Map([...comp.points.attrs].map(([name, a]) => [name, a.t === 'BOOLEAN' ? { ...a, a: anyOf(mix, a) } : mix.of(a)]))));
    }
  }, ['MESH', 'POINTCLOUD']));
}

/** The same along the edges, one after another: what hangs together at both ends becomes one where their middles are no further apart than the distance */
function joined(me: MeshData, dist: number, takes: (v: number) => boolean): number[] {
  const map = Array.from({ length: me.vertCount }, (_, i) => i);
  const sets = map.map((v) => ({ middle: me.vert(v), n: 1 }));
  const root = (v: number): number => (map[v] === v ? v : root(at(map, v)));
  for (let e = 0; e < me.edges.length; e += 2) {
    const [a, b] = [at(me.edges, e), at(me.edges, e + 1)];
    const [p, q] = [Math.min(root(a), root(b)), Math.max(root(a), root(b))];
    const [to, from] = [sets[p], sets[q]];
    if (p === q || !to || !from || !takes(a) || !takes(b) || length(sub(to.middle, from.middle)) > dist) continue;
    to.n += from.n;
    to.middle = add(to.middle, scale(sub(from.middle, to.middle), from.n / to.n));
    map[q] = p;
  }
  return map.map((_, v) => root(v));
}

export const ELEMENT_NODES: Record<string, NodeFn> = {
  GeometryNodeDuplicateElements: duplicated,
  GeometryNodeMergeByDistance: (c) => ({ Geometry: mergeByDistance(c) })
};
