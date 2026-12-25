// The nodes that join, move and change geometry as a whole, and keep values on it as attributes
import { at, eulerToMat, f32, mul, quatToMat, scaling, translation, type Mat4, type Quat, type Vec3 } from '../../math';
import { edgeKey, MeshData } from '../../mesh';
import { Material } from '../../scene';
import { autoHandles } from '../curve-eval';
import { attributeField, constant, ctxOf, each, full, pick, POSITION, selected } from '../field';
import type { NodeCall, NodeFn, Out } from '../node';
import { adapted, joinGeos, movedGeo, realized } from '../ops';
import { Cloud, Curves, domainsOf, Geo, GeoMesh, Instances, readAttr, sizeOf, writeAttr, type Comp, type Domain } from '../set';
import { instancesOf } from '../shown';
import { dataKind } from './input';
import { changed, store, taken } from './util';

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
  return new GeoMesh(me, new Map([...taken(mesh.attrs, 'POINT', verts), ...taken(mesh.attrs, 'EDGE', edges), ...taken(mesh.attrs, 'FACE', faces), ...taken(mesh.attrs, 'CORNER', corners)]));
}

/** The geometry with only the selected elements of a domain, or only the others */
function separated(g: Geo, c: NodeCall, domain: Domain, invert: boolean, mode: string): Geo {
  const sel = c.field('Selection');
  const flags = (comp: Comp, d: Domain): Uint8Array => {
    const v = sel.at(ctxOf(comp, d));
    return Uint8Array.from({ length: sizeOf(comp, d) }, (_, i) => Number((pick(v, i) !== 0) !== invert));
  };
  const out = new Geo();
  for (const comp of g.comps) {
    if (!domainsOf(comp).includes(domain)) {
      // A part without the domain is kept whole in what stays, and is not in what is taken out
      if (invert) Object.assign(out, comp.k === 'MESH' ? { mesh: comp.mesh } : comp.k === 'POINTCLOUD' ? { points: comp.points } : comp.k === 'CURVE' ? { curves: comp.curves } : { instances: comp.instances });
      continue;
    }
    const keep = flags(comp, domain);
    const which = Array.from(keep.keys()).filter((i) => keep[i]);
    if (comp.k === 'POINTCLOUD') out.points = new Cloud(which.length, taken(comp.points.attrs, 'POINT', which));
    else if (comp.k === 'INSTANCES') out.instances = new Instances(comp.instances.refs, which.length, taken(comp.instances.attrs, 'INSTANCE', which));
    else if (comp.k === 'CURVE') out.curves = curvesPart(comp.curves, keep, domain);
    else {
      const me = comp.mesh.me;
      const all = (n: number) => new Uint8Array(n).fill(1);
      let v: Uint8Array = all(me.vertCount);
      let e: Uint8Array = all(me.edges.length / 2);
      let f: Uint8Array = all(me.faceCount);
      if (domain === 'POINT') v = keep;
      else if (domain === 'EDGE') {
        e = keep;
        // A face goes with any of its edges; a vertex stays while an edge that stays uses it
        f = Uint8Array.from(adapted(me, { t: 'BOOLEAN', domain: 'EDGE', a: keep }, 'FACE'));
        if (mode === 'ALL') {
          v = new Uint8Array(me.vertCount);
          for (let i = 0; i < keep.length; i++) if (keep[i]) v[at(me.edges, i * 2)] = v[at(me.edges, i * 2 + 1)] = 1;
        }
      } else if (domain === 'FACE') {
        f = keep;
        if (mode === 'ALL') {
          // Vertices and edges stay while a face that stays uses them
          v = new Uint8Array(me.vertCount);
          for (let i = 0; i < me.faceCount; i++) if (keep[i]) for (const x of me.faceVerts(i)) v[x] = 1;
          e = Uint8Array.from({ length: me.edges.length / 2 }, (_, i) => Number(v[at(me.edges, i * 2)] && v[at(me.edges, i * 2 + 1)] && edgeUsed(me, keep).has(i)));
        } else if (mode === 'EDGE_FACE') {
          e = Uint8Array.from({ length: me.edges.length / 2 }, (_, i) => Number(edgeUsed(me, keep).has(i)));
        }
      }
      out.mesh = meshPart(comp.mesh, v, e, f);
    }
  }
  return out;
}
const used = new WeakMap<Uint8Array, Set<number>>();
/** The edges that the kept faces use */
function edgeUsed(me: MeshData, keepFace: Uint8Array): Set<number> {
  const have = used.get(keepFace);
  if (have) return have;
  const byKey = new Map<number, number>();
  for (let e = 0; e < me.edges.length / 2; e++) byKey.set(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e);
  const out = new Set<number>();
  for (let f = 0; f < me.faceCount; f++) {
    if (!keepFace[f]) continue;
    const vs = me.faceVerts(f);
    vs.forEach((v, i) => {
      const e = byKey.get(edgeKey(v, at(vs, (i + 1) % vs.length)));
      if (e !== undefined) out.add(e);
    });
  }
  used.set(keepFace, out);
  return out;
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
  return new Curves(Int32Array.from(offsets), new Map([...taken(curves.attrs, 'POINT', points), ...taken(curves.attrs, 'CURVE', kept)]));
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

export const GEOMETRY_NODES: Record<string, NodeFn> = {
  GeometryNodeJoinGeometry: (c) => ({ Geometry: () => joinGeos(c.geos('Geometry')) }),
  GeometryNodeTransform: (c) => ({
    Geometry: () => {
      const m = c.prop('mode') === 'MATRIX' ? c.values('Transform') : mul(mul(translation(c.vec('Translation')), eulerToMat(c.vec('Rotation'))), scaling(c.vec('Scale'))).map(f32);
      return movedGeo(c.geo('Geometry'), m);
    }
  }),
  GeometryNodeSetPosition: (c) => ({ Geometry: () => setPosition(c) }),
  GeometryNodeRealizeInstances: (c) => ({ Geometry: () => realized(c.geo('Geometry'), (r) => c.shown(r)) }),
  GeometryNodeSetMaterial: (c) => ({
    Geometry: () => {
      const m = c.thing('Material');
      const material = m instanceof Material ? m : null;
      const sel = c.field('Selection');
      return changed(
        c.geo('Geometry'),
        (comp) => {
          if (comp.k !== 'MESH') return;
          const me = comp.mesh.me;
          const which = selected(sel, comp, 'FACE');
          // Every face: the material is the mesh's only one
          if (which.length === me.faceCount) {
            me.slots = [material];
            me.materialIndex = new Int32Array(me.faceCount);
            return;
          }
          const slots = [...(me.slots ?? [])];
          let slot = slots.indexOf(material);
          if (slot < 0) slot = slots.push(material) - 1;
          me.slots = slots;
          const index = me.materialIndex.slice();
          for (const f of which) index[f] = slot;
          me.materialIndex = index;
        },
        ['MESH']
      );
    }
  }),
  GeometryNodeSetShadeSmooth: (c) => ({
    Geometry: () => {
      const edge = c.prop('domain') === 'EDGE';
      const smooth = c.field('Shade Smooth');
      return changed(c.geo('Geometry'), (comp) => store(comp, edge ? 'sharp_edge' : 'sharp_face', 'BOOLEAN', edge ? 'EDGE' : 'FACE', each('BOOLEAN', [smooth], (get, put) => put(0, Number(!get(0)))), c.field('Selection')), ['MESH']);
    }
  }),
  GeometryNodeSetID: (c) => ({ Geometry: () => changed(c.geo('Geometry'), (comp) => store(comp, 'id', 'INT', pointsOf(comp), c.field('ID'), c.field('Selection'))) }),
  GeometryNodeSetPointRadius: (c) => ({ Points: () => changed(c.geo('Points'), (comp) => store(comp, 'radius', 'VALUE', 'POINT', c.field('Radius'), c.field('Selection')), ['POINTCLOUD']) }),
  GeometryNodeStoreNamedAttribute: (c) => ({
    Geometry: () => {
      const name = c.text('Name');
      const domain = domainOf(c);
      const type = c.prop('data_type');
      if (!name) return c.geo('Geometry');
      return changed(c.geo('Geometry'), (comp) => {
        if (domainsOf(comp).includes(domain)) store(comp, name, dataKind(type), domain, c.field('Value', dataKind(type)), c.field('Selection'), type === 'FLOAT2' ? 'FLOAT2' : type === 'INT8' ? 'INT8' : type === 'BYTE_COLOR' ? 'BYTE_COLOR' : undefined);
      });
    }
  }),
  GeometryNodeCaptureAttribute: (c) => {
    const domain = domainOf(c);
    const items = c.node.kind.inputs.filter((s) => s.t !== 'GEOMETRY' && s.id !== '__extend__');
    const names = items.map(() => c.anonymous());
    let made: Geo | undefined;
    const geometry = (): Geo =>
      (made ??= changed(c.geo('Geometry'), (comp) => {
        if (!domainsOf(comp).includes(domain)) return;
        items.forEach((s, i) => {
          const f = c.field(s.id);
          store(comp, names[i] ?? '', f.t, domain, f);
        });
      }));
    const out: Record<string, Out> = { Geometry: geometry };
    items.forEach((s, i) => {
      const o = c.node.kind.outputs.find((x) => x.id === s.id) ?? c.node.kind.outputs[i + 1];
      if (o) out[o.id] = attributeField(names[i] ?? '', dataKind(o.t));
    });
    return out;
  },
  GeometryNodeSeparateGeometry: (c) => ({
    Selection: () => separated(c.geo('Geometry'), c, domainOf(c), false, 'ALL'),
    Inverted: () => separated(c.geo('Geometry'), c, domainOf(c), true, 'ALL')
  }),
  GeometryNodeDeleteGeometry: (c) => ({ Geometry: () => separated(c.geo('Geometry'), c, domainOf(c), true, c.prop('mode')) }),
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

