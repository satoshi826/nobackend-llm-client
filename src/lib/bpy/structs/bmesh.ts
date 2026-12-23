// The bmesh module's mesh, for editing
import { BMEdge, BMesh, BMFace, BMVert, faceArea, faceCenter, type BMElem } from '../bmesh';
import { add, at, f32, length, normalize, sub, type Vec3 } from '../math';
import { evaluatedMesh } from '../modifiers';
import { BpyError, Mesh, Obj } from '../scene';
import { ASSIGN, bool, decimal, int, mathValue, str, vec3 } from '../values';
import { checkDepsgraph } from './object';
import { always, flag, free, index, integer, nothing, uv, vector, type Place, type Props, type Struct } from './struct';

const bmSeq = (bm: BMesh, a: unknown[]) => {
  const seq = str(a[0], 'seq');
  return seq === 'verts' ? bm.verts : seq === 'edges' ? bm.edges : bm.faces;
};
const elems = (p: Place, list: readonly BMElem[]) => list.map((e) => p.s.elem(e));
const elemProps = {
  index: integer('index'),
  select: flag('select'),
  hide: flag('hide'),
  is_valid: { get: (o) => o.alive }
} satisfies Props<BMElem>;

function bmUv(f: BMFace, layer: string): number[] {
  let uv = f.uv.get(layer);
  if (!uv) {
    uv = Array.from({ length: f.verts.length * 2 }, () => 0);
    f.uv.set(layer, uv);
  }
  return uv;
}

/** The sum of the normals of the faces around a vertex, as they were last computed */
function bmVertNormal(v: BMVert): number[] {
  return normalize(v.bm.facesOfVert(v).reduce<Vec3>((n, f) => add(n, f.normal), [0, 0, 0])).map(f32);
}

function bmVolume(bm: BMesh, signed: boolean): number {
  let v = 0;
  for (const f of bm.faces.all) {
    const [a, ...rest] = f.verts.map((x) => x.co);
    if (!a) continue;
    for (let i = 0; i + 1 < rest.length; i++) {
      const b = rest[i] ?? a;
      const c = rest[i + 1] ?? a;
      v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return signed ? v : Math.abs(v);
}

export const bmeshStructs = {
  BMesh: {
    props: { is_wrapped: always(false), select_mode: always(['VERT']) },
    methods: {
      free: (o) => {
        o.clear();
        o.freed = true;
      },
      to_mesh: (o, a, kw) => {
        const me = a[0] ?? kw.mesh;
        if (!(me instanceof Mesh)) throw new BpyError('TypeError', 'to_mesh(mesh): expected a Mesh');
        const { activeColor, renderColor } = me.data;
        me.data = Object.assign(o.toMesh(), { activeColor, renderColor });
      },
      from_mesh: (o, a, kw) => {
        const me = a[0] ?? kw.mesh;
        if (!(me instanceof Mesh)) throw new BpyError('TypeError', 'from_mesh(mesh): expected a Mesh');
        o.fromMesh(me.data);
      },
      from_object: (o, a, _kw, p) => {
        const obj = a[0];
        checkDepsgraph(p.s, a[1]);
        if (!(obj instanceof Obj) || !(obj.data instanceof Mesh)) throw new BpyError('TypeError', 'from_object(object, depsgraph): expected a mesh Object');
        o.fromMesh(evaluatedMesh(obj, obj.data));
      },
      normal_update: (o) => o.normalUpdate(),
      clear: (o) => o.clear(),
      copy: (o, _a, _kw, p) => {
        const c = new BMesh();
        c.fromMesh(o.toMesh());
        return p.s.ref(c, 'BMesh');
      },
      calc_volume: (o, a, kw) => decimal(bmVolume(o, bool(a[0] ?? kw.signed ?? false, 'signed'))),
      // The sequences bm.verts, bm.edges and bm.faces, named by the first argument
      seq_new: (o, a, _kw, p) => {
        const seq = str(a[0], 'seq');
        o.lookup.delete(seq);
        if (seq === 'verts') return p.s.elem(o.newVert(a[1] === undefined || a[1] === null ? [0, 0, 0] : vec3(a[1], 'verts.new(co)')));
        const vs = Array.isArray(a[1]) ? a[1] : [];
        if (!vs.every((v): v is BMVert => v instanceof BMVert)) throw new BpyError('TypeError', `${seq}.new(verts): expected a sequence of BMVert`);
        // A script's new face has no normal until the normals are updated
        if (seq === 'faces') return p.s.elem(Object.assign(o.newFace(vs), { normal: [0, 0, 0] }));
        const [v, w] = vs;
        if (vs.length !== 2 || !v || !w) throw new BpyError('ValueError', 'edges.new(): sequence must have 2 vertices');
        return p.s.elem(o.newEdge(v, w));
      },
      seq_len: (o, a) => bmSeq(o, a).size,
      seq_item: (o, a, _kw, p) => {
        const { all } = bmSeq(o, a);
        if (!o.lookup.has(str(a[0], 'seq'))) throw new BpyError('IndexError', `BMElemSeq[index]: outdated internal index table, run ensure_lookup_table() first`);
        const i = int(a[1], 'index');
        const e = all[i < 0 ? all.length + i : i];
        if (!e) throw new BpyError('IndexError', `BMElemSeq[index]: index ${i} out of range`);
        return p.s.elem(e);
      },
      seq_all: (o, a, _kw, p) => elems(p, bmSeq(o, a).all),
      seq_lookup: (o, a) => void o.lookup.add(str(a[0], 'seq')),
      seq_index_update: (o, a) => bmSeq(o, a).all.forEach((e, i) => (e.index = i)),
      seq_remove: (o, a) => {
        const e = a[1];
        if (e instanceof BMFace) o.killFace(e);
        else if (e instanceof BMEdge) o.killEdge(e);
        else if (e instanceof BMVert) o.killVert(e);
        o.lookup.clear();
      },
      seq_get: (o, a, _kw, p) => {
        const vs = Array.isArray(a[1]) ? a[1].filter((x): x is BMVert => x instanceof BMVert) : [];
        const [v, w] = vs;
        const hit = a[0] === 'faces' ? o.faceWithVerts(vs) : vs.length === 2 && v && w ? o.edgeBetween(v, w) : undefined;
        return hit ? p.s.elem(hit) : a[2];
      },
      uv_layers: (o) => o.uvLayers,
      uv_layer_new: (o, a) => {
        const name = free(typeof a[0] === 'string' ? a[0] : 'UVMap', (n) => o.uvLayers.includes(n), 'UVMap');
        for (const f of o.faces.all) bmUv(f, name);
        return o.uvLayers.push(name) - 1;
      }
    }
  } satisfies Struct<BMesh>,

  BMVert: {
    props: { ...elemProps, co: vector('co'), normal: { get: (o) => mathValue('Vector', bmVertNormal(o)) } },
    methods: { link_faces: (o, _a, _kw, p) => elems(p, o.bm.facesOfVert(o)), link_edges: (o, _a, _kw, p) => elems(p, o.bm.edgesOfVert(o)), copy_from: nothing }
  } satisfies Struct<BMVert>,

  BMEdge: {
    props: {
      ...elemProps,
      verts: { get: (o, p) => elems(p, [o.v1, o.v2]) },
      smooth: flag('smooth'),
      seam: flag('seam'),
      is_boundary: { get: (o) => o.bm.facesOfEdge(o).length === 1 },
      is_manifold: { get: (o) => o.bm.facesOfEdge(o).length === 2 },
      is_wire: { get: (o) => o.bm.facesOfEdge(o).length === 0 }
    },
    methods: {
      link_faces: (o, _a, _kw, p) => elems(p, o.bm.facesOfEdge(o)),
      other_vert: (o, a, _kw, p) => (a[0] === o.v1 ? p.s.elem(o.v2) : a[0] === o.v2 ? p.s.elem(o.v1) : null),
      calc_length: (o) => decimal(length(sub(o.v1.co, o.v2.co)))
    }
  } satisfies Struct<BMEdge>,

  BMFace: {
    props: {
      ...elemProps,
      verts: { get: (o, p) => elems(p, o.verts) },
      normal: {
        get: (o, p) => p.bound('Vector', o.normal.map(f32)),
        set: (o, v) => (o.normal = vec3(v, ASSIGN))
      },
      smooth: flag('smooth'),
      material_index: integer('materialIndex')
    },
    methods: {
      edges: (o, _a, _kw, p) => elems(p, o.bm.faceEdges(o)),
      calc_center_median: (o) => mathValue('Vector', faceCenter(o).map(f32)),
      calc_center_bounds: (o) =>
        mathValue(
          'Vector',
          [0, 1, 2].map((k) => {
            const xs = o.verts.map((v) => at(v.co, k));
            return f32((Math.min(...xs) + Math.max(...xs)) / 2);
          })
        ),
      calc_area: (o) => decimal(faceArea(o)),
      normal_update: (o) => {
        o.normal = o.bm.calcNormal(o);
      },
      normal_flip: (o) => o.bm.reverseFace(o),
      copy_from: nothing
    }
  } satisfies Struct<BMFace>,

  BMLoop: {
    props: {
      vert: {
        get: (o, p) => {
          const v = o.verts[p.i] ?? o.verts[0];
          return v && p.s.elem(v);
        }
      },
      face: { get: (o, p) => p.s.elem(o) },
      index
    }
  } satisfies Struct<BMFace>,

  BMLoopUV: { props: { uv: uv((o, j) => bmUv(o, o.bm.uvLayers[j] ?? 'UVMap')) } } satisfies Struct<BMFace>
};
