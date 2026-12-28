// The geometry of a For Each zone: each element of a part as a geometry of its own, and what the rounds make as one, with
// the attributes of the element each was made for
import { at } from '../math';
import { MeshData } from '../mesh';
import { attrOn, ctxOf, selected, type Field } from './field';
import type { NodeCall } from './node';
import { curvePieces, meshPieces } from './nodes/elements';
import { adapted, joinGeos } from './ops';
import { attrsOf, Bundle, Cloud, Curves, domainsOf, Geo, GeoMesh, Instances, rowOf, sizeOf, WIDTH, writeAttr, type Attr, type Attrs, type Comp, type Domain, type Kind } from './set';
import { changed, everywhere, store } from './nodes/util';

/** The attributes Blender has a meaning for, by the part that has them: only there, on one domain and of one kind */
const OWN: Record<Comp['k'], Record<string, readonly [Domain, Kind] | undefined>> = {
  MESH: { position: ['POINT', 'VECTOR'], id: ['POINT', 'INT'], sharp_edge: ['EDGE', 'BOOLEAN'], sharp_face: ['FACE', 'BOOLEAN'], material_index: ['FACE', 'INT'] },
  POINTCLOUD: { position: ['POINT', 'VECTOR'], id: ['POINT', 'INT'], radius: ['POINT', 'VALUE'] },
  CURVE: {
    position: ['POINT', 'VECTOR'], radius: ['POINT', 'VALUE'], tilt: ['POINT', 'VALUE'], handle_left: ['POINT', 'VECTOR'], handle_right: ['POINT', 'VECTOR'], id: ['POINT', 'INT'], handle_type_left: ['POINT', 'INT'], handle_type_right: ['POINT', 'INT'], nurbs_weight: ['POINT', 'VALUE'], custom_normal: ['POINT', 'VECTOR'],
    curve_type: ['CURVE', 'INT'], cyclic: ['CURVE', 'BOOLEAN'], resolution: ['CURVE', 'INT'], nurbs_order: ['CURVE', 'INT'], knots_mode: ['CURVE', 'INT'], normal_mode: ['CURVE', 'INT']
  },
  INSTANCES: { id: ['INSTANCE', 'INT'], instance_transform: ['INSTANCE', 'MATRIX'], '.reference_index': ['INSTANCE', 'INT'] }
};
/** Where a part has what stands for the whole of it */
const WHOLE: Record<Comp['k'], Domain> = { MESH: 'POINT', POINTCLOUD: 'POINT', CURVE: 'CURVE', INSTANCES: 'INSTANCE' };

/** The selected elements of one part */
export class Elements {
  readonly comp: Comp;
  readonly domain: Domain;
  /** Their numbers in the part */
  readonly which: number[];
  /** All of them as one geometry, in which each has a stretch of its own */
  private apart?: Comp;
  /** What each gives to all that is made for it, on the domain of the elements */
  private gives?: [string, Attr][];
  constructor(comp: Comp, domain: Domain, selection: Field) {
    this.comp = comp;
    this.domain = domain;
    this.which = selected(selection, comp, domain);
  }

  private pieces(): Comp {
    const { comp, domain, which } = this;
    if (comp.k === 'CURVE') return { k: 'CURVE', curves: curvePieces(comp.curves, domain === 'POINT' ? 'POINT' : 'CURVE', which) };
    if (comp.k !== 'MESH') return comp;
    const { me, attrs } = comp.mesh;
    // Without faces what their corners had goes to the vertices
    const to = (d: Domain): Domain => (domain === 'POINT' || (domain === 'EDGE' && d === 'CORNER') ? 'POINT' : domain === 'EDGE' && d === 'FACE' ? 'EDGE' : d);
    return { k: 'MESH', mesh: meshPieces(comp.mesh, domain, which, domain === 'FACE' ? attrs : new Map([...attrs].map(([name, a]) => [name, to(a.domain) === a.domain ? a : { ...a, domain: to(a.domain), a: adapted(me, a, to(a.domain)) }]))) };
  }
  /** One of them as a geometry, by its place among them */
  geometry(i: number): Geo {
    const all = (this.apart ??= this.pieces());
    const stretch = (from: Partial<Record<Domain, [number, number]>>): Attrs => new Map([...attrsOf(all)].flatMap(([name, a]) => {
      const [start, n] = from[a.domain] ?? [0, 0];
      return from[a.domain] ? [[name, { ...a, a: a.a.subarray(start * WIDTH[a.t], (start + n) * WIDTH[a.t]) }] as const] : [];
    }));
    const p = at(this.which, i);
    if (all.k === 'POINTCLOUD') return new Geo({ points: new Cloud(1, stretch({ POINT: [p, 1] })) });
    if (all.k === 'INSTANCES') {
      const ref = all.instances.refs[at(all.instances.index, p)];
      return new Geo({ instances: new Instances(ref ? [ref] : [], 1, new Map([...stretch({ INSTANCE: [p, 1] }), ['.reference_index', { t: 'INT', domain: 'INSTANCE', a: new Int32Array(1) }]])) });
    }
    if (all.k === 'CURVE') {
      const [from, to] = [at(all.curves.offsets, i), at(all.curves.offsets, i + 1)];
      return new Geo({ curves: new Curves(Int32Array.of(0, to - from), stretch({ POINT: [from, to - from], CURVE: [i, 1] })) });
    }
    const { me } = all.mesh;
    const face = this.domain === 'FACE';
    const [from, n] = face ? [at(me.loopStart, i), at(me.loopTotal, i)] : this.domain === 'EDGE' ? [i * 2, 2] : [i, 1];
    const [edge, edges] = face ? [from, n] : [i, this.domain === 'EDGE' ? 1 : 0];
    const out = new MeshData();
    out.co = me.co.subarray(from * 3, (from + n) * 3);
    out.edges = me.edges.subarray(edge * 2, (edge + edges) * 2).map((v) => v - from);
    out.sharpEdge = me.sharpEdge.subarray(edge, edge + edges);
    if (face) {
      out.loopStart = [0];
      out.loopTotal = [n];
      out.loopVert = me.loopVert.subarray(from, from + n).map((v) => v - from);
      out.sharpFace = me.sharpFace.subarray(i, i + 1);
      out.materialIndex = me.materialIndex.subarray(i, i + 1);
    }
    out.slots = me.slots;
    return new Geo({ mesh: new GeoMesh(out, stretch({ POINT: [from, n], EDGE: [edge, edges], FACE: [i, 1], CORNER: [from, n] })) });
  }

  /** What was made for one of them with the attributes it has: those of what was made stay */
  given(i: number, made: Geo): Geo {
    const { comp, domain } = this;
    const ctx = ctxOf(comp, domain);
    this.gives ??= [...attrsOf(comp).keys()].flatMap((name) => {
      const a = attrOn(ctx, name);
      return a ? [[name, a]] : [];
    });
    const out = new Geo({
      mesh: made.mesh && new GeoMesh(made.mesh.me, new Map(made.mesh.attrs), made.mesh.each),
      points: made.points && new Cloud(made.points.n, new Map(made.points.attrs)),
      curves: made.curves && new Curves(made.curves.offsets.slice(), new Map(made.curves.attrs)),
      instances: made.instances && new Instances(made.instances.refs, made.instances.n, new Map(made.instances.attrs)),
      bundle: made.bundle
    });
    const p = at(this.which, i);
    for (const to of out.comps) {
      const [attrs, on] = [attrsOf(to), WHOLE[to.k]];
      const n = sizeOf(to, on);
      for (const [name, { t, a, as }] of n ? this.gives : []) {
        const own = OWN[to.k][name];
        // The curves of a round take an id each, though the ids of curves are on their points
        if (attrs.has(name) || (own ? name !== 'id' && (own[0] !== on || own[1] !== t) : OWN[comp.k][name])) continue;
        const [w, row] = [WIDTH[t], rowOf(t, n)];
        for (let k = 0; k < row.length; k++) row[k] = at(a, p * w + (k % w));
        attrs.set(name, { t, domain: on, a: row, ...(as && as !== 'GROUP' && { as }) });
      }
    }
    return out;
  }
}

/** The elements of a geometry on a domain, part by part */
export const elementsOf = (g: Geo, domain: Domain, selection: Field): Elements[] => g.comps.flatMap((comp) => (domainsOf(comp).includes(domain) ? [new Elements(comp, domain, selection)] : []));

/** The geometry the elements are of, with values as attributes on them: all zeros on those not selected. of: the value of
 * the first of a part, the second, and so on */
export function withValues(g: Geo, all: Elements[], values: { name: string; t: Kind; of: (i: number) => ArrayLike<number> }[]): Geo {
  const rest = [...all];
  return changed(g, (comp) => {
    const from = rest[0] && domainsOf(comp).includes(rest[0].domain) ? rest.shift() : undefined;
    if (!from) return;
    for (const { name, t, of } of values) {
      const row = rowOf(t, sizeOf(comp, from.domain));
      from.which.forEach((p, i) => row.set(of(i), p * WIDTH[t]));
      writeAttr(comp, name, { t, domain: from.domain, a: row });
    }
  });
}

/** What the rounds made as one geometry. fields: those stored on what each made, once it has what its element gives */
export function together(all: { part: Elements; i: number; made: Geo; fields: { name: string; t: Kind; domain: unknown; v: Field }[] }[], shown: NodeCall['shown'], given: Bundle = new Bundle()): Geo {
  const made = all.map(({ part, i, made: g, fields }) => {
    const out = part.given(i, g);
    if (!fields.length) return out;
    const kept = (own: Geo, on: typeof fields): Geo => changed(own, (comp) => {
      for (const { name, t, domain, v } of on) for (const d of domainsOf(comp)) if (d === domain) store(comp, name, t, d, v);
    });
    // Those on instances are of its own ones; the others go to what they show too
    const inside = fields.filter((f) => f.domain !== 'INSTANCE');
    const top = kept(out, fields);
    return top.instances && inside.length ? top.with({ instances: everywhere({ shown }, new Geo({ instances: top.instances }), (x) => kept(x, inside)).instances }) : top;
  });
  // Of the items of a name, the first round's stays
  const bundles = made.flatMap((g) => (g.bundle ? [g.bundle] : [])).reverse();
  return joinGeos(made).with({ bundle: new Bundle(new Map([given, ...bundles].flatMap((b) => [...b.items]))) });
}
