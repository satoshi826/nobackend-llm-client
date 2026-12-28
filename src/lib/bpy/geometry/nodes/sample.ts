// The nodes that read values elsewhere than on the element at hand: at another element, on another domain, on another
// geometry, or on all of them in a sum or a statistic
import { at, f32, identity, length, mul, sub, type Vec3 } from '../../math';
import { MeshData } from '../../mesh';
import { unsupported } from '../../scene';
import { TriTree } from '../../tri-tree';
import { constant, ctxOf, Field, full, pick, POSITION, valuesOn, type Ctx, type Vals } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { adapted, adaptedCurve, blank } from '../ops';
import { domainsOf, rowOf, sizeOf, WIDTH, type Comp, type Domain, type Geo, type Kind, type Row } from '../set';
import { dataKind } from './input';
import { nearestIn } from './nearest';

const DOMAINS: Domain[] = ['POINT', 'EDGE', 'FACE', 'CORNER', 'CURVE', 'INSTANCE'];
function domainOf(c: NodeCall): Domain {
  const d = DOMAINS.find((x) => x === c.prop('domain'));
  if (!d) throw unsupported(`The geometry node "${c.node.name}" with domain = '${c.prop('domain')}'`, `Use one of ${DOMAINS.join(', ')}.`);
  return d;
}

/** The part a node samples: the first that has elements on the domain */
const sampled = (g: Geo, domain: Domain): Comp | undefined => g.comps.find((c) => sizeOf(c, domain) > 0);

/** The values of a field at the elements an index field names; one that is not there gives zeros, a rotation too */
const picked = (t: Kind, index: Vals, from: Vals, count: number, clamp = false): Vals => {
  const w = WIDTH[t];
  const a = rowOf(t, index.n);
  for (let i = 0; i < index.n; i++) {
    const j = clamp ? Math.min(count - 1, Math.max(0, pick(index, i))) : pick(index, i);
    if (j >= 0 && j < count) for (let k = 0; k < w; k++) a[i * w + k] = pick(from, j, k);
  }
  return { t, n: index.n, a };
};

/** A field worked out on a domain of the part it is read on, then given to the domain it is read on */
const onDomain = (t: Kind, domain: Domain, work: (ctx: Ctx, comp: Comp) => Row): Field =>
  new Field(t, (ctx) => {
    const { comp } = ctx;
    ctx.missed ||= !comp;
    if (!comp || !domainsOf(comp).includes(domain)) return { t, n: 1, a: blank(t, 1) };
    const a = work(ctx.domain === domain ? ctx : ctxOf(comp, domain), comp);
    const attr = { t, domain, a };
    return { t, n: ctx.n, a: comp.k === 'MESH' ? adapted(comp.mesh.me, attr, ctx.domain) : comp.k === 'CURVE' ? adaptedCurve(comp.curves, attr, ctx.domain) : a };
  });

/** For each place, the number of the nearest element of a domain */
function nearest(comp: Comp, domain: Domain): (p: Vec3) => number {
  const tree = (me: MeshData, tris: number[][], of: (tri: number) => number = (t) => t): ((p: Vec3) => number) => {
    const all = new MeshData();
    all.co = me.co;
    for (const t of tris) all.addFace(t);
    const made = new TriTree(all);
    return (p) => of(nearestIn(made, p).tri);
  };
  // A point and an edge are triangles without a surface
  const points = (me: MeshData) => tree(me, Array.from({ length: me.vertCount }, (_, v) => [v, v, v]));
  if (comp.k !== 'MESH') {
    const me = new MeshData();
    me.co = comp.k === 'POINTCLOUD' ? (comp.points.attrs.get('position')?.a ?? []) : [];
    return points(me);
  }
  const { me } = comp.mesh;
  if (domain === 'POINT') return points(me);
  if (domain === 'EDGE') return tree(me, Array.from({ length: me.edges.length / 2 }, (_, e) => [at(me.edges, e * 2), at(me.edges, e * 2 + 1), at(me.edges, e * 2 + 1)]));
  const faces = new TriTree(me);
  const face = (p: Vec3): number => at(faces.faceOf, nearestIn(faces, p).tri);
  if (domain === 'FACE') return face;
  return (p) => {
    const f = face(p);
    const far = me.facePoints(f).map((co) => length(sub(p, co)));
    return at(me.loopStart, f) + far.indexOf(Math.min(...far));
  };
}

/** The sums of a field over the elements before each, with and without its own, and over all; each group by itself */
function sums(c: NodeCall): Record<string, Field> {
  const type = c.prop('data_type');
  const t = type === 'TRANSFORM' ? 'MATRIX' : dataKind(type);
  const w = WIDTH[t];
  const domain = domainOf(c);
  const [value, group] = [c.field('Value'), c.field('Group Index')];
  const zero = Array.from(type === 'TRANSFORM' ? identity() : rowOf(t, 1));
  const plus = (a: number[], b: number[]): number[] => (type === 'TRANSFORM' ? mul(a, b).map(f32) : a.map((x, k) => (t === 'INT' ? (x + at(b, k)) | 0 : f32(x + at(b, k)))));
  const run = (which: 'Leading' | 'Trailing' | 'Total'): Field =>
    onDomain(t, domain, (ctx) => {
      const [v, g] = [value.at(ctx), group.at(ctx)];
      const now = new Map<number, number[]>();
      const a = rowOf(t, ctx.n);
      for (let i = 0; i < ctx.n; i++) {
        const before = now.get(pick(g, i)) ?? zero;
        const after = plus(before, Array.from({ length: w }, (_, k) => pick(v, i, k)));
        now.set(pick(g, i), after);
        a.set(which === 'Leading' ? after : before, i * w);
      }
      if (which === 'Total') for (let i = 0; i < ctx.n; i++) a.set(now.get(pick(g, i)) ?? zero, i * w);
      return a;
    });
  return { Leading: run('Leading'), Trailing: run('Trailing'), Total: run('Total') };
}

/** What a statistic says of a row of numbers in order of size */
const STATISTICS: Record<string, (x: number[], mean: number) => number> = {
  Mean: (_, mean) => mean,
  Median: (x) => (at(x, Math.floor((x.length - 1) / 2)) + at(x, Math.floor(x.length / 2))) / 2,
  Sum: (x) => x.reduce((a, b) => a + b, 0),
  Min: (x) => at(x, 0),
  Max: (x) => at(x, x.length - 1),
  Range: (x) => at(x, x.length - 1) - at(x, 0),
  'Standard Deviation': (x, mean) => Math.sqrt(variance(x, mean)),
  Variance: (x, mean) => variance(x, mean)
};
const variance = (x: number[], mean: number): number => x.reduce((a, b) => a + (b - mean) ** 2, 0) / x.length;

function statistics(c: NodeCall): ReturnType<NodeFn> {
  const t = dataKind(c.prop('data_type'));
  const domain = domainOf(c);
  let made: number[][] | undefined;
  // The selected values of every part together, in order of size, for each number of a value
  const columns = (): number[][] =>
    (made ??= Array.from({ length: WIDTH[t] }, (_, k) =>
      c.geo('Geometry').comps.flatMap((comp) => {
        const ctx = ctxOf(comp, domain);
        const [sel, v] = [c.field('Selection').at(ctx), c.field('Attribute').at(ctx)];
        return Array.from({ length: ctx.n }, (_, i) => i).filter((i) => pick(sel, i)).map((i) => pick(v, i, k));
      }).sort((a, b) => a - b)
    ));
  return Object.fromEntries(Object.entries(STATISTICS).map(([name, of]) => [name, () => constant(t, columns().map((x) => (x.length ? of(x, x.reduce((a, b) => a + b, 0) / x.length) : 0)))]));
}

export const SAMPLE_NODES: Record<string, NodeFn> = {
  GeometryNodeSampleIndex: (c) => {
    const domain = domainOf(c);
    const t = dataKind(c.prop('data_type'));
    const [value, index, clamp] = [c.field('Value'), c.field('Index'), c.on('clamp')];
    return {
      Value: () => {
        const comp = sampled(c.geo('Geometry'), domain);
        if (!comp) return constant(t, t === 'MATRIX' ? identity() : blank(t, 1));
        if (c.zeros('Value')) return constant(t, rowOf(t, 1));
        const from = valuesOn(value, comp, domain);
        const at = (ctx: Ctx): Vals => picked(t, index.at(ctx), from, sizeOf(comp, domain), clamp);
        return index.single ? constant(t, picked(t, index.single, from, sizeOf(comp, domain), clamp).a) : new Field(t, at);
      }
    };
  },
  GeometryNodeSampleNearest: (c) => {
    const domain = domainOf(c);
    const place = c.linked('Sample Position') ? c.field('Sample Position') : POSITION;
    return {
      Index: () => {
        const comp = c.geo('Geometry').comps.find((x) => (x.k === 'MESH' || x.k === 'POINTCLOUD') && sizeOf(x, domain) > 0);
        if (!comp) return constant('INT', [0]);
        const find = nearest(comp, domain);
        return new Field('INT', (ctx) => {
          const p = place.at(ctx);
          return { t: 'INT', n: p.n, a: Int32Array.from({ length: p.n }, (_, i) => find([pick(p, i), pick(p, i, 1), pick(p, i, 2)])) };
        });
      }
    };
  },
  GeometryNodeFieldAtIndex: (c) => {
    const domain = domainOf(c);
    const t = dataKind(c.prop('data_type'));
    const [value, index] = [c.field('Value'), c.field('Index')];
    return {
      Value: new Field(t, (ctx) => {
        const { comp } = ctx;
        ctx.missed ||= !comp;
        if (!comp || !domainsOf(comp).includes(domain)) return { t, n: 1, a: rowOf(t, 1) };
        return picked(t, index.at(ctx), valuesOn(value, comp, domain), sizeOf(comp, domain));
      })
    };
  },
  GeometryNodeFieldOnDomain: (c) => {
    const value = c.field('Value');
    return { Value: onDomain(value.t, domainOf(c), (ctx) => full(value.at(ctx), ctx.n)) };
  },
  GeometryNodeAccumulateField: sums,
  GeometryNodeAttributeStatistic: statistics
};
