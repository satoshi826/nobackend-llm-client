// Sort Elements: the elements of a domain put in another order, with all that belongs to them
import { at } from '../../math';
import { ctxOf, pick, type Vals } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { attrsOf, Cloud, Curves, domainsOf, Instances, type Comp, type Domain, type Geo } from '../set';
import { Remade } from './remade';
import { domainOf, everywhere, taken } from './util';

/** Which old element comes at each place: the selected ones by their group, then their weight, in the places they had together */
function orderOf(c: NodeCall, comp: Comp, domain: Domain): number[] {
  const ctx = ctxOf(comp, domain);
  return sortedPlaces(ctx.n, c.field('Selection').at(ctx), c.field('Group ID').at(ctx), c.field('Sort Weight').at(ctx));
}
export function sortedPlaces(n: number, sel: Vals, group: Vals, weight: Vals): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  const places = order.filter((i) => pick(sel, i));
  const sorted = places.toSorted((a, b) => pick(group, a) - pick(group, b) || pick(weight, a) - pick(weight, b));
  places.forEach((place, k) => (order[place] = at(sorted, k)));
  return order;
}

function reordered(comp: Comp, domain: Domain, order: number[]): Parameters<Geo['with']>[0] {
  if (comp.k === 'POINTCLOUD') return { points: new Cloud(comp.points.n, taken(comp.points.attrs, domain, order)) };
  if (comp.k === 'INSTANCES') return { instances: new Instances(comp.instances.refs, comp.instances.n, taken(comp.instances.attrs, domain, order)) };
  if (comp.k === 'CURVE') {
    const { offsets } = comp.curves;
    const points = order.flatMap((i) => Array.from({ length: at(offsets, i + 1) - at(offsets, i) }, (_, k) => at(offsets, i) + k));
    let end = 0;
    const ends = order.map((i) => (end += at(offsets, i + 1) - at(offsets, i)));
    return { curves: new Curves(Int32Array.from([0, ...ends]), new Map([...taken(attrsOf(comp), 'CURVE', order), ...taken(attrsOf(comp), 'POINT', points)])) };
  }
  const { me } = comp.mesh;
  const out = new Remade(comp.mesh);
  const now = new Int32Array(me.vertCount);
  if (domain === 'POINT') order.forEach((v) => (now[v] = out.vert([v, 1])));
  else out.keepVerts();
  const place = (v: number): number => (domain === 'POINT' ? at(now, v) : v);
  const inOrder = (d: Domain, n: number): number[] => (d === domain ? order : Array.from({ length: n }, (_, i) => i));
  for (const e of inOrder('EDGE', me.edges.length / 2)) out.edge(place(at(me.edges, e * 2)), place(at(me.edges, e * 2 + 1)), [e, 1]);
  for (const f of inOrder('FACE', me.faceCount)) out.face(me.faceVerts(f).map(place), Array.from({ length: at(me.loopTotal, f) }, (_, i) => at(me.loopStart, f) + i), f);
  return { mesh: out.done() };
}

export const SORT_NODES: Record<string, NodeFn> = {
  GeometryNodeSortElements: (c) => {
    const domain = domainOf(c);
    const sorted = (g: Geo): Geo => {
      let out = g;
      for (const comp of g.comps) {
        // The points of a curve keep their order, as in Blender
        if (!domainsOf(comp).includes(domain) || (comp.k === 'CURVE' && domain === 'POINT')) continue;
        out = out.with(reordered(comp, domain, orderOf(c, comp, domain)));
      }
      return out;
    };
    return { Geometry: () => (domain === 'INSTANCE' ? sorted(c.geo('Geometry')) : everywhere(c, c.geo('Geometry'), sorted)) };
  }
};
