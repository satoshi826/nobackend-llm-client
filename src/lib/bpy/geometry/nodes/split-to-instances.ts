// Split to Instances: the elements of each group as a geometry of their own, shown by an instance
import { at } from '../../math';
import { edgeKey, MeshData } from '../../mesh';
import { usedOnly } from '../curve-eval';
import { attributeField, ctxOf, pick } from '../field';
import type { NodeCall, NodeFn, Out } from '../node';
import { Cloud, Curves, domainsOf, Geo, GeoMesh, Instances, type Comp, type Domain } from '../set';
import { instancesOf } from '../shown';
import { curvePieces } from './elements';
import { domainOf, taken } from './util';

/** The groups in the order Blender has them, which is that of the slots of its hash table: at most half full, and a
 * group whose slot is taken goes on to others by a rule that all 64 bits of its number go into */
function inSlots(groups: Iterable<number>): number[] {
  const free = (n: number): (number | undefined)[] => Array.from({ length: n }, () => undefined);
  let slots = free(8);
  const put = (g: number): void => {
    let slot = g;
    let rest = BigInt.asUintN(64, BigInt(g));
    while (slots[slot & (slots.length - 1)] !== undefined) {
      rest >>= 5n;
      slot = (Math.imul(slot, 5) + 1 + Number(rest & 0xffffffffn)) | 0;
    }
    slots[slot & (slots.length - 1)] = g;
  };
  const all = (): number[] => slots.filter((g) => g !== undefined);
  let n = 0;
  for (const g of groups) {
    if (++n * 2 > slots.length) {
      const had = all();
      slots = free(slots.length * 2);
      had.forEach(put);
    }
    put(g);
  }
  return all();
}

type Groups = Map<number, number[]>;
function add(groups: Groups, g: number, element: number): void {
  const own = groups.get(g);
  if (own) own.push(element);
  else groups.set(g, [element]);
}
/** The selected elements of a part, by their group */
function groupsOf(c: NodeCall, comp: Comp, domain: Domain): Groups {
  const ctx = ctxOf(comp, domain);
  const [sel, group] = [c.field('Selection').at(ctx), c.field('Group ID').at(ctx)];
  const out: Groups = new Map();
  for (let i = 0; i < ctx.n; i++) if (pick(sel, i)) add(out, pick(group, i), i);
  return out;
}

/** Some of a mesh's vertices, edges and faces, whose own vertices are among them */
function meshOf({ me: from, attrs, each }: GeoMesh, verts: number[], edges: number[], faces: number[]): GeoMesh {
  const now = new Map(verts.map((v, i) => [v, i]));
  const place = (v: number): number => now.get(v) ?? 0;
  const corners = faces.flatMap((f) => Array.from({ length: at(from.loopTotal, f) }, (_, i) => at(from.loopStart, f) + i));
  const me = new MeshData();
  me.co = verts.flatMap((v) => from.vert(v));
  me.edges = edges.flatMap((e) => [place(at(from.edges, e * 2)), place(at(from.edges, e * 2 + 1))]);
  me.sharpEdge = edges.map((e) => at(from.sharpEdge, e));
  let start = 0;
  me.loopStart = faces.map((f) => (start += at(from.loopTotal, f)) - at(from.loopTotal, f));
  me.loopTotal = faces.map((f) => at(from.loopTotal, f));
  me.loopVert = corners.map((l) => place(at(from.loopVert, l)));
  me.materialIndex = faces.map((f) => at(from.materialIndex, f));
  me.sharpFace = faces.map((f) => at(from.sharpFace, f));
  me.slots = from.slots;
  return new GeoMesh(me, new Map([...taken(attrs, 'POINT', verts), ...taken(attrs, 'EDGE', edges), ...taken(attrs, 'FACE', faces), ...taken(attrs, 'CORNER', corners)]), each);
}
/** The mesh of each group: with its elements goes what they are made of, and what is made of them alone */
function meshes(mesh: GeoMesh, domain: Domain, groups: Groups): (g: number) => GeoMesh {
  const { me } = mesh;
  const vertsOf = (e: number): number[] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
  const byVerts = new Map(Array.from({ length: me.edges.length / 2 }, (_, e) => [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e]));
  const edgesOf = (f: number): number[] => me.faceVerts(f).map((v, i, all) => byVerts.get(edgeKey(v, at(all, (i + 1) % all.length))) ?? 0);
  const groupOf = new Map([...groups].flatMap(([g, own]) => own.map((i) => [i, g] as const)));
  /** The elements all of whose parts are in one group, by it */
  const whole = (n: number, parts: (i: number) => number[]): Groups => {
    const out: Groups = new Map();
    for (let i = 0; i < n; i++) {
      const [first, ...rest] = parts(i).map((p) => groupOf.get(p));
      if (first !== undefined && rest.every((g) => g === first)) add(out, first, i);
    }
    return out;
  };
  const parts = (all: number[], of: (i: number) => number[]): number[] => [...new Set(all.flatMap(of))].sort((a, b) => a - b);
  const edges = domain === 'POINT' ? whole(me.edges.length / 2, vertsOf) : groups;
  const faces = domain === 'FACE' ? groups : whole(me.faceCount, domain === 'POINT' ? (f) => me.faceVerts(f) : edgesOf);
  return (g) => {
    const [own = [], f = [], e = []] = [groups.get(g), faces.get(g), edges.get(g)];
    if (domain === 'POINT') return meshOf(mesh, own, e, f);
    return domain === 'EDGE' ? meshOf(mesh, parts(own, vertsOf), own, f) : meshOf(mesh, parts(own, (x) => me.faceVerts(x)), parts(own, edgesOf), own);
  };
}

/** The curves some points are on, with only those points */
function curvesOf(curves: Curves, points: number[]): Curves {
  const { offsets, attrs } = curves;
  const [on, starts]: [number[], number[]] = [[], []];
  let i = 0;
  points.forEach((p, k) => {
    while (p >= at(offsets, i + 1)) i++;
    if (on.at(-1) === i) return;
    on.push(i);
    starts.push(k);
  });
  return new Curves(Int32Array.from([...starts, points.length]), new Map([...taken(attrs, 'POINT', points), ...taken(attrs, 'CURVE', on)]));
}

/** Puts the elements of a group, as a part like the one they are of, on a geometry */
function pieces(comp: Comp, domain: Domain, groups: Groups): (g: number, to: Geo) => void {
  const mesh = comp.k === 'MESH' ? meshes(comp.mesh, domain, groups) : undefined;
  return (g, to) => {
    const own = groups.get(g);
    if (!own) return;
    if (comp.k === 'MESH') to.mesh = mesh?.(g);
    else if (comp.k === 'CURVE') to.curves = usedOnly(domain === 'CURVE' ? curvePieces(comp.curves, domain, own) : curvesOf(comp.curves, own));
    else if (comp.k === 'POINTCLOUD') to.points = new Cloud(own.length, taken(comp.points.attrs, domain, own));
    else to.instances = new Instances(comp.instances.refs, own.length, taken(comp.instances.attrs, domain, own));
  };
}

function split(c: NodeCall, name: string): Geo {
  const g = c.geo('Geometry');
  const domain = domainOf(c);
  // A part without the domain goes, and so do the elements not selected
  const parts = g.comps.filter((comp) => domainsOf(comp).includes(domain)).map((comp) => {
    const groups = groupsOf(c, comp, domain);
    return { groups, put: pieces(comp, domain, groups) };
  });
  const order = inSlots(new Set(parts.flatMap(({ groups }) => [...groups.keys()])));
  if (!order.length) return new Geo({ bundle: g.bundle });
  const refs = order.map((id) => {
    const geometry = new Geo();
    for (const { put } of parts) put(id, geometry);
    return { geometry };
  });
  const instances = instancesOf(refs, Int32Array.from(order, (_, i) => i), Float32Array.from({ length: order.length * 16 }, (_, k) => Number((k % 16) % 5 === 0)));
  instances.attrs.set(name, { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(order) });
  return new Geo({ instances, bundle: g.bundle });
}

export const SPLIT_TO_INSTANCES: Record<string, NodeFn> = {
  GeometryNodeSplitToInstances: (c): Record<string, Out> => {
    const name = c.anonymous();
    return { Instances: () => split(c, name), 'Group ID': attributeField(name, 'INT') };
  }
};
