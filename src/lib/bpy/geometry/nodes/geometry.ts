// The nodes that join, move and change geometry as a whole, and keep values on it as attributes
import { at, eulerToMat, f32, mul, quatToMat, scaling, translation, type Mat4, type Quat, type Vec3 } from '../../math';
import { MeshData } from '../../mesh';
import { Material, unsupported, type SocketType } from '../../scene';
import { autoHandles, usedOnly } from '../curve-eval';
import { attributeField, constant, ctxOf, each, full, INDEX, pick, POSITION, selected } from '../field';
import { type NodeCall, type NodeFn, type Out } from '../node';
import { adapted, joinGeos, movedGeo, realized, withoutEmpty } from '../ops';
import { Cloud, Curves, domainsOf, Geo, GeoMesh, Instances, readAttr, sizeOf, writeAttr, type Comp, type Domain } from '../set';
import { instancesOf } from '../shown';
import { dataKind } from './input';
import { changed, everywhere, store, taken } from './util';

/** A matrix of a place, a rotation and a scale */
export function composed(t: Vec3, q: Quat, s: Vec3): Mat4 {
  return mul(mul(translation(t), quatToMat(q)), scaling(s));
}

const isDomain = (d: string): d is Domain => ['POINT', 'EDGE', 'FACE', 'CORNER', 'CURVE', 'INSTANCE'].includes(d);
const domainOf = (c: NodeCall, prop = 'domain'): Domain => {
  const d = c.prop(prop);
  return isDomain(d) ? d : 'POINT';
};
/** The domain of a part that a node's points are on */
export const pointsOf = (c: Comp): Domain => (c.k === 'INSTANCES' ? 'INSTANCE' : 'POINT');

/** A mesh with only some of its vertices, edges and faces, by flags; an edge or a face goes with any of its vertices */
export function meshPart(mesh: GeoMesh, keepVert: Uint8Array, keepEdge: Uint8Array, keepFace: Uint8Array): GeoMesh {
  const from = mesh.me;
  const verts: number[] = [];
  const newVert = new Int32Array(from.vertCount).fill(-1);
  for (let v = 0; v < from.vertCount; v++) if (keepVert[v]) newVert[v] = verts.push(v) - 1;
  const edges: number[] = [];
  for (let e = 0; e < from.edges.length / 2; e++) if (keepEdge[e] && at(newVert, at(from.edges, e * 2)) >= 0 && at(newVert, at(from.edges, e * 2 + 1)) >= 0) edges.push(e);
  const faces: number[] = [];
  const corners: number[] = [];
  for (let f = 0; f < from.faceCount; f++) {
    if (!keepFace[f]) continue;
    const s = at(from.loopStart, f);
    const n = at(from.loopTotal, f);
    let whole = true;
    for (let i = 0; i < n; i++) whole &&= at(newVert, at(from.loopVert, s + i)) >= 0;
    if (!whole) continue;
    faces.push(f);
    for (let i = 0; i < n; i++) corners.push(s + i);
  }
  const me = new MeshData();
  const co = new Float32Array(verts.length * 3);
  verts.forEach((v, i) => co.set(from.co.subarray(v * 3, v * 3 + 3), i * 3));
  me.co = co;
  me.edges = edges.flatMap((e) => [at(newVert, at(from.edges, e * 2)), at(newVert, at(from.edges, e * 2 + 1))]);
  me.sharpEdge = edges.map((e) => at(from.sharpEdge, e));
  let l = 0;
  me.loopStart = faces.map((f) => {
    const s = l;
    l += at(from.loopTotal, f);
    return s;
  });
  me.loopTotal = faces.map((f) => at(from.loopTotal, f));
  me.loopVert = corners.map((c) => at(newVert, at(from.loopVert, c)));
  me.materialIndex = faces.map((f) => at(from.materialIndex, f));
  me.sharpFace = faces.map((f) => at(from.sharpFace, f));
  me.slots = from.slots;
  return new GeoMesh(me, new Map([...taken(mesh.attrs, 'POINT', verts), ...taken(mesh.attrs, 'EDGE', edges), ...taken(mesh.attrs, 'FACE', faces), ...taken(mesh.attrs, 'CORNER', corners)]), mesh.each);
}

/** The geometry with only the selected elements of a domain, or only the others. mode: whether vertices and edges go
 * too (ALL), stay (ONLY_FACE), or only vertices stay (EDGE_FACE) */
function separated(c: NodeCall, domain: Domain, invert: boolean, mode: string): Geo {
  const sel = c.field('Selection');
  const part = (g: Geo): Geo => {
    const out = g.with({});
    for (const comp of g.comps) {
      // A part without the domain is kept whole
      if (!domainsOf(comp).includes(domain)) continue;
      const v = sel.at(ctxOf(comp, domain));
      const keep = Uint8Array.from({ length: sizeOf(comp, domain) }, (_, i) => Number((pick(v, i) !== 0) !== invert));
      const which = Array.from(keep.keys()).filter((i) => keep[i]);
      if (comp.k === 'POINTCLOUD') out.points = new Cloud(which.length, taken(comp.points.attrs, 'POINT', which));
      else if (comp.k === 'INSTANCES') out.instances = new Instances(comp.instances.refs, which.length, taken(comp.instances.attrs, 'INSTANCE', which));
      else if (comp.k === 'CURVE') out.curves = curvesPart(comp.curves, keep, domain);
      else out.mesh = meshKept(comp.mesh, keep, domain, mode);
    }
    return out;
  };
  const left = (g: Geo): Geo => withoutEmpty(part(g));
  return domain === 'INSTANCE' ? left(c.geo('Geometry')) : everywhere(c, c.geo('Geometry'), left);
}

/** A mesh with the elements of a domain that are flagged, without those that need one that is gone */
function meshKept(mesh: GeoMesh, keep: Uint8Array, domain: Domain, mode: string): GeoMesh {
  const { me } = mesh;
  const all = (n: number) => new Uint8Array(n).fill(1);
  const on = (d: Domain): Uint8Array => Uint8Array.from(adapted(me, { t: 'BOOLEAN', domain, a: keep }, d));
  // An edge or a face goes with any of its vertices, a face with any of its edges; a vertex or an edge stays with any
  // face or edge that uses it
  const f = domain === 'FACE' ? keep : on('FACE');
  const e = mode === 'ONLY_FACE' ? all(me.edges.length / 2) : domain === 'EDGE' ? keep : on('EDGE');
  const v = mode !== 'ALL' ? all(me.vertCount) : domain === 'POINT' ? keep : on('POINT');
  return meshPart(mesh, v, e, f);
}

/** Curves with only some points or some whole curves */
function curvesPart(curves: Curves, keep: Uint8Array, domain: Domain): Curves {
  const points: number[] = [];
  const kept: number[] = [];
  const offsets = [0];
  for (let i = 0; i < curves.curveCount; i++) {
    if (domain === 'CURVE' && !keep[i]) continue;
    const before = points.length;
    for (let p = at(curves.offsets, i); p < at(curves.offsets, i + 1); p++) if (domain === 'CURVE' || keep[p]) points.push(p);
    if (points.length === before) continue;
    kept.push(i);
    offsets.push(points.length);
  }
  return usedOnly(new Curves(Int32Array.from(offsets), new Map([...taken(curves.attrs, 'POINT', points), ...taken(curves.attrs, 'CURVE', kept)])));
}

function setPosition(c: NodeCall): Geo {
  const sel = c.field('Selection');
  const offset = c.field('Offset');
  const position = c.linked('Position') ? c.field('Position') : POSITION;
  return changed(c.geo('Geometry'), (comp) => {
    const d = pointsOf(comp);
    const ctx = ctxOf(comp, d);
    const n = ctx.n;
    const [s, p, o] = [sel.at(ctx), position.at(ctx), offset.at(ctx)];
    const out = new Float32Array(full(POSITION.at(ctx), n));
    if (out.length !== n * 3) return;
    for (let i = 0; i < n; i++) if (pick(s, i)) for (let k = 0; k < 3; k++) out[i * 3 + k] = pick(p, i, k) + pick(o, i, k);
    if (comp.k === 'INSTANCES') {
      const t = Float32Array.from(comp.instances.transforms);
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) t[i * 16 + k * 4 + 3] = at(out, i * 3 + k);
      writeAttr(comp, 'instance_transform', { t: 'MATRIX', domain: 'INSTANCE', a: t });
    } else {
      // A Bézier's free and aligned handles move with their points; automatic ones are worked out again
      const before = comp.k === 'CURVE' ? readAttr(comp, 'position') : undefined;
      for (const name of before ? ['handle_left', 'handle_right'] : []) {
        const h = readAttr(comp, name);
        if (h && before) writeAttr(comp, name, { ...h, a: Float32Array.from(h.a, (x, i) => x + at(out, i) - at(before.a, i)) });
      }
      writeAttr(comp, 'position', { t: 'VECTOR', domain: 'POINT', a: out });
      if (comp.k === 'CURVE') autoHandles(comp.curves);
    }
  });
}

/** Changes the parts of the node's geometry, and of what its instances show */
const within = (c: NodeCall, change: (comp: Comp) => void, kinds?: Comp['k'][]): Geo => everywhere(c, c.geo('Geometry'), (g) => changed(g, change, kinds));
/** Changes the parts that have a domain: instances of their own domain only at the top */
const onDomain = (c: NodeCall, domain: Domain, change: (comp: Comp) => void): Geo => {
  const some = (comp: Comp): void => (domainsOf(comp).includes(domain) ? change(comp) : undefined);
  return domain === 'INSTANCE' ? changed(c.geo('Geometry'), some) : within(c, some);
};

export const GEOMETRY_NODES: Record<string, NodeFn> = {
  GeometryNodeJoinGeometry: (c) => ({ Geometry: () => joinGeos(c.geos('Geometry')) }),
  GeometryNodeTransform: (c) => ({
    Geometry: () => {
      const m = c.text('Mode') === 'Matrix' ? c.values('Transform') : mul(mul(translation(c.vec('Translation')), eulerToMat(c.vec('Rotation'))), scaling(c.vec('Scale'))).map(f32);
      return movedGeo(c.geo('Geometry'), m);
    }
  }),
  GeometryNodeSetPosition: (c) => ({ Geometry: () => setPosition(c) }),
  GeometryNodeRealizeInstances: (c) => ({
    Geometry: () => {
      const g = c.geo('Geometry');
      if (!g.instances) return g;
      // Measured: Preserve Normals leaves a mesh without custom normals as it is without
      const custom = (x: Geo): boolean => !!x.mesh?.me.hasCustomNormals || !!x.instances?.refs.some((r) => custom(c.shown(r)));
      if (c.bool('Preserve Normals') && custom(g)) throw unsupported('The geometry node Realize Instances with Preserve Normals, on a mesh with custom normals', 'Leave it off.');
      const ctx = ctxOf({ k: 'INSTANCES', instances: g.instances }, 'INSTANCE');
      const [sel, all, depth] = [c.field('Selection').at(ctx), c.field('Realize All').at(ctx), c.field('Depth').at(ctx)];
      return realized(g, (r) => c.shown(r), Array.from({ length: ctx.n }, (_, i) => (!pick(sel, i) ? 0 : pick(all, i) ? Infinity : pick(depth, i))), c.on('realize_to_point_domain'));
    }
  }),
  GeometryNodeSetMaterial: (c) => ({
    Geometry: () => {
      const m = c.thing('Material');
      const material = m instanceof Material ? m : null;
      const sel = c.field('Selection');
      return within(
        c,
        (comp) => {
          if (comp.k !== 'MESH') return;
          const me = comp.mesh.me;
          const which = selected(sel, comp, 'FACE');
          // The faces of a mesh without slots have no material: they keep none, in a slot of its own
          const slots = me.slots?.length || !me.faceCount ? [...(me.slots ?? [])] : [null];
          let slot = slots.indexOf(material);
          if (slot < 0) slot = slots.push(material) - 1;
          me.slots = slots;
          const index = me.materialIndex.slice();
          for (const f of which) index[f] = slot;
          writeAttr(comp, 'material_index', { t: 'INT', domain: 'FACE', a: index, ...(which.length < me.faceCount && { each: true }) });
        },
        ['MESH']
      );
    }
  }),
  GeometryNodeSetShadeSmooth: (c) => ({
    Geometry: () => {
      const edge = c.prop('domain') === 'EDGE';
      const smooth = c.field('Shade Smooth');
      return within(c, (comp) => store(comp, edge ? 'sharp_edge' : 'sharp_face', 'BOOLEAN', edge ? 'EDGE' : 'FACE', each('BOOLEAN', [smooth], (get, put) => put(0, Number(!get(0)))), c.field('Selection')), ['MESH']);
    }
  }),
  GeometryNodeSetID: (c) => ({ Geometry: () => changed(c.geo('Geometry'), (comp) => store(comp, 'id', 'INT', pointsOf(comp), c.linked('ID') ? c.field('ID') : INDEX, c.field('Selection'))) }),
  GeometryNodeSetPointRadius: (c) => ({ Points: () => everywhere(c, c.geo('Points'), (g) => changed(g, (comp) => store(comp, 'radius', 'VALUE', 'POINT', c.field('Radius'), c.field('Selection')), ['POINTCLOUD'])) }),
  GeometryNodeStoreNamedAttribute: (c) => ({
    Geometry: () => {
      const name = c.text('Name');
      const domain = domainOf(c);
      const type = c.prop('data_type');
      if (!name) return c.geo('Geometry');
      const as = type === 'FLOAT2' || type === 'INT8' || type === 'BYTE_COLOR' ? type : undefined;
      // Of a list Blender 5.3 stores zeros: as floats, but for the types that no socket has
      const list = c.zeros('Value');
      const kind = list && !as ? 'VALUE' : dataKind(type);
      return onDomain(c, domain, (comp) => store(comp, name, kind, domain, list ?? c.field('Value', kind), c.field('Selection'), as));
    }
  }),
  GeometryNodeCaptureAttribute: (c) => {
    const domain = domainOf(c);
    const own = (sockets: SocketType[]): SocketType[] => sockets.filter((s) => s.id !== 'Geometry' && s.id !== '__extend__');
    const items = own(c.node.kind.inputs);
    const names = items.map(() => c.anonymous());
    let made: Geo | undefined;
    const geometry = (): Geo =>
      (made ??= onDomain(c, domain, (comp) => {
        items.forEach((s, i) => {
          const f = c.field(s.id);
          store(comp, names[i] ?? '', f.t, domain, f, c.field('Selection'));
        });
      }));
    const out: Record<string, Out> = { Geometry: geometry };
    own(c.node.kind.outputs).forEach((o, i) => (out[o.id] = attributeField(names[i] ?? '', dataKind(o.t))));
    return out;
  },
  GeometryNodeSeparateGeometry: (c) => ({
    Selection: () => separated(c, domainOf(c), false, 'ALL'),
    Inverted: () => separated(c, domainOf(c), true, 'ALL')
  }),
  GeometryNodeDeleteGeometry: (c) => ({ Geometry: () => separated(c, domainOf(c), true, c.prop('mode')) }),
  GeometryNodeSeparateComponents: (c) => {
    const g = (): Geo => c.geo('Geometry');
    return { Mesh: () => new Geo({ mesh: g().mesh }), Curve: () => new Geo({ curves: g().curves }), 'Point Cloud': () => new Geo({ points: g().points }), Instances: () => new Geo({ instances: g().instances }), 'Grease Pencil': new Geo(), Volume: new Geo() };
  },
  GeometryNodeGeometryToInstance: (c) => ({
    Instances: () => {
      const all = c.geos('Geometry');
      const transforms = new Float32Array(all.length * 16);
      all.forEach((_, i) => transforms.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], i * 16));
      return new Geo({ instances: instancesOf(all.map((geometry) => ({ geometry })), Int32Array.from(all, (_, i) => i), transforms) });
    }
  }),
  GeometryNodeAttributeDomainSize: (c) => {
    const kind = c.prop('component');
    const size = (d: Domain) => (): ReturnType<typeof constant> => {
      const comp = c.geo('Geometry').comps.find((x) => x.k === kind);
      return constant('INT', [comp ? sizeOf(comp, d) : 0]);
    };
    return { 'Point Count': size('POINT'), 'Edge Count': size('EDGE'), 'Face Count': size('FACE'), 'Face Corner Count': size('CORNER'), 'Spline Count': size('CURVE'), 'Instance Count': size('INSTANCE'), 'Layer Count': constant('INT', [0]) };
  },
  GeometryNodeViewer: () => ({})
};

