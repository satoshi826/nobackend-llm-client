// The bmesh module's mesh, for editing
import { BMEdge, BMesh, BMFace, BMVert, cornerSides, edgeWeightedCenter, faceArea, faceCenter, SELECT_MODES, type BMElem, type BMLoop, type SelectMode } from '../bmesh';
import { add, angle, at, cross, dot, f32, length, length32, normalize, sub, sub32, type Vec3 } from '../math';
import type { MeshData, VertexGroup } from '../mesh';
import { evaluatedMesh } from '../modifiers';
import { cutFace } from '../polyfill';
import { BpyError, Mesh, Obj, unsupported } from '../scene';
import { flushMode, flushSelect, setSelect } from '../select';
import { openedAt, settleShapes } from '../shapes';
import { ASSIGN, bool, decimal, int, mathValue, matrix, str, vec3 } from '../values';
import { deformMethods, layerMethods, skinMethods, valueMethods } from './bmesh-layers';
import { checkDepsgraph } from './object';
import { always, flag, integer, uv, vector, type Place, type Method, type Prop, type Props, type Struct } from './struct';

const bmSeq = (bm: BMesh, a: unknown[]) => {
  const seq = str(a[0], 'seq');
  return seq === 'verts' ? bm.verts : seq === 'edges' ? bm.edges : bm.faces;
};
const elems = (p: Place, list: readonly BMElem[]) => list.map((e) => p.s.elem(e));
const loops = (p: Place, list: BMLoop[]) => list.map(({ face, i }) => p.s.ref(face, 'BMLoop', i));
const elemProps = {
  index: integer('index'),
  select: { get: (o) => o.select, set: (o, v, p) => setSelect(o, bool(v, p.what, p.float)) },
  hide: flag('hide'),
  is_valid: { get: (o) => o.alive }
} satisfies Props<BMElem>;
const elemMethods = {
  select_set: (o, a, kw) => setSelect(o, bool(a[0] ?? kw.select, 'select'))
} satisfies Record<string, Method<BMElem>>;


/** Whether the faces around a vertex make one fan, closed or open, and no edge there is without one */
function isManifold(v: BMVert): boolean {
  const { bm } = v;
  if (!v.edges.length || v.edges.some((e) => ![1, 2].includes(bm.facesOfEdge(e).length))) return false;
  const reached = new Set(v.faces.slice(0, 1));
  for (const f of reached) for (const e of v.edges) {
    const beside = bm.facesOfEdge(e);
    if (beside.includes(f)) for (const g of beside) reached.add(g);
  }
  return reached.size === v.faces.length;
}

/** The angle between two normals as Blender works it out, whatever their lengths */
function between(a: Vec3, b: Vec3): number {
  const half = (v: Vec3) => 2 * Math.asin(Math.min(1, length(v) / 2));
  return dot(a, b) >= 0 ? half(sub(a, b)) : Math.PI - half(add(a, b));
}
/** Which way the two faces of an edge meet: more than 0 outward, less than 0 inward; none of an edge without two faces */
function bend(e: BMEdge): number | undefined {
  const [a, b, ...more] = e.bm.loopsOfEdge(e);
  const [from, to] = [a?.face.verts[a.i], a?.face.verts[(a.i + 1) % a.face.verts.length]];
  if (!a || !b || more.length || !from || !to) return undefined;
  return dot(cross(a.face.normal, b.face.normal), sub(to.co, from.co));
}
/** What a function gives that a fallback may stand in for: without one, it fails */
function orFallback(value: number | undefined, a: unknown[], error: string): unknown {
  if (value !== undefined) return decimal(f32(value));
  if (!a.length) throw new BpyError('ValueError', error);
  return a[0];
}
const faceAngle = (e: BMEdge, signed: boolean): number | undefined => {
  const way = bend(e);
  const [a, b] = e.bm.loopsOfEdge(e);
  if (way === undefined || !a || !b) return undefined;
  const angle = between(a.face.normal, b.face.normal);
  return signed && way < 0 ? -angle : angle;
};
/** The corner of a loop: its point and those before and after it */
function cornerOf(f: BMFace, i: number): [Vec3, Vec3, Vec3] {
  const co = (k: number): Vec3 => f.verts[(k + f.verts.length) % f.verts.length]?.co ?? [0, 0, 0];
  return [co(i - 1), co(i), co(i + 1)];
}
/** The loop k places on around its face */
const aside = (k: number): Prop<BMFace> => ({ get: (o, p) => p.s.ref(o, 'BMLoop', (p.i + k + o.verts.length) % o.verts.length) });
/** The loop k places on around its edge */
const around = (k: number): Prop<BMFace> => ({
  get: (o, p) => {
    const e = o.bm.faceEdges(o)[p.i];
    const all = e ? o.bm.loopsOfEdge(e) : [];
    return loops(p, all)[(all.findIndex((l) => l.face === o) + k + all.length) % all.length];
  }
});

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

function selectMode(v: unknown): SelectMode[] {
  const given = Array.isArray(v) ? v : [];
  const wrong: unknown = given.find((m) => !SELECT_MODES.some((x) => x === m));
  if (wrong !== undefined) throw new BpyError('ValueError', `bm.select_mode: '${str(wrong, 'bm.select_mode')}' not found in (['VERT', 'EDGE', 'FACE'])`);
  if (!given.length) throw new BpyError('TypeError', 'bm.select_mode: cannot assign an empty value');
  return SELECT_MODES.filter((m) => given.includes(m));
}

/** The vertex groups of a mesh a bmesh is written to: its own, by their order, and none for the weights of others */
function settledGroups(made: MeshData, own: VertexGroup[]): VertexGroup[] {
  const nobody = Array.from({ length: made.vertCount }, () => -1);
  const known = own.filter((g) => g.name !== undefined).map((g, i) => ({ ...g, w: made.groups[i]?.w ?? nobody.slice() }));
  const next = Math.max(0, ...known.map((g) => g.id)) + 1;
  const more = made.groups.slice(known.length).map(({ w }, i) => ({ id: next + i, w }));
  return [...known, ...more.slice(0, more.findLastIndex(({ w }) => w.some((x) => x >= 0)) + 1)];
}

export const bmeshStructs = {
  BMesh: {
    props: { is_wrapped: always(false), select_mode: { get: (o) => o.selectMode, set: (o, v) => (o.selectMode = selectMode(v)) } },
    methods: {
      free: (o) => {
        o.clear();
        o.freed = true;
      },
      to_mesh: (o, a, kw) => {
        const me = a[0] ?? kw.mesh;
        if (!(me instanceof Mesh)) throw new BpyError('TypeError', 'to_mesh(mesh): expected a Mesh');
        const { activeColor, renderColor, activeGroup } = me.data;
        const data = Object.assign(o.toMesh(), { activeColor, renderColor, activeGroup });
        data.groups = settledGroups(data, me.data.groups);
        settleShapes(data, me.data.shapes, o.openedAt);
        me.data = data;
      },
      from_mesh: (o, a, kw) => {
        const me = a[0] ?? kw.mesh;
        if (!(me instanceof Mesh)) throw new BpyError('TypeError', 'from_mesh(mesh): expected a Mesh');
        const key = bool(kw.use_shape_key ?? false, 'use_shape_key') ? me.data.shapes[int(kw.shape_key_index ?? 0, 'shape_key_index')] : undefined;
        o.openedAt = key?.name;
        o.fromMesh(openedAt(me.data, key));
      },
      from_object: (o, a, _kw, p) => {
        const obj = a[0];
        checkDepsgraph(p.s, a[1]);
        if (!(obj instanceof Obj) || !(obj.data instanceof Mesh)) throw new BpyError('TypeError', 'from_object(object, depsgraph): expected a mesh Object');
        o.fromMesh(evaluatedMesh(obj, obj.data));
      },
      normal_update: (o) => o.normalUpdate(),
      select_flush_mode: (o) => flushMode(o),
      select_flush: (o, a, kw) => flushSelect(o, bool(a[0] ?? kw.select, 'select')),
      clear: (o) => o.clear(),
      transform: (o, a, kw) => {
        if (a[1] ?? kw.filter) throw unsupported('BMesh.transform(filter=...)', 'Move some of the vertices with bmesh.ops.transform(bm, matrix=m, verts=verts).');
        o.transformVerts(matrix(a[0] ?? kw.matrix, 'matrix'), [...o.verts.all]);
      },
      copy: (o, _a, _kw, p) => {
        const c = new BMesh();
        c.fromMesh(o.toMesh());
        return p.s.ref(c, 'BMesh');
      },
      calc_loop_triangles: (o, _a, _kw, p) =>
        o.faces.all.flatMap((f) => {
          const corners = cutFace(f.verts.map((v) => v.co), () => o.calcNormal(f));
          return Array.from({ length: corners.length / 3 }, (_x, t) => corners.slice(t * 3, t * 3 + 3).map((i) => p.s.ref(f, 'BMLoop', i)));
        }),
      calc_volume: (o, a, kw) => decimal(bmVolume(o, bool(a[0] ?? kw.signed ?? false, 'signed'))),
      // The sequences bm.verts, bm.edges and bm.faces, named by the first argument
      seq_new: (o, a, _kw, p) => {
        const seq = str(a[0], 'seq');
        o.lookup.delete(seq);
        const made = (e: BMElem) => {
          o.copyTo(e, a[2]);
          return p.s.elem(e);
        };
        if (seq === 'verts') return made(o.newVert(a[1] === undefined || a[1] === null ? [0, 0, 0] : vec3(a[1], 'verts.new(co)')));
        const vs = Array.isArray(a[1]) ? a[1] : [];
        if (!vs.every((v): v is BMVert => v instanceof BMVert)) throw new BpyError('TypeError', `${seq}.new(verts): expected a sequence of BMVert`);
        // A script's new face has no normal until the normals are updated
        if (seq === 'faces') return made(Object.assign(o.newFace(vs), { normal: [0, 0, 0] }));
        const [v, w] = vs;
        if (vs.length !== 2 || !v || !w) throw new BpyError('ValueError', 'edges.new(): sequence must have 2 vertices');
        return made(o.newEdge(v, w));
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
      ...layerMethods
    }
  } satisfies Struct<BMesh>,

  BMVert: {
    props: {
      ...elemProps,
      co: vector('co'),
      normal: vector('normal'),
      is_boundary: { get: (o) => o.edges.some((e) => o.bm.facesOfEdge(e).length === 1) },
      is_wire: { get: (o) => o.edges.length > 0 && !o.faces.length },
      is_manifold: { get: (o) => isManifold(o) }
    },
    methods: {
      ...elemMethods,
      ...valueMethods,
      ...deformMethods,
      ...skinMethods,
      link_faces: (o, _a, _kw, p) => elems(p, o.bm.loopsOfVert(o).map((l) => l.face)),
      link_edges: (o, _a, _kw, p) => elems(p, o.bm.edgesOfVert(o)),
      link_loops: (o, _a, _kw, p) => loops(p, o.bm.loopsOfVert(o)),
      calc_edge_angle: (o, a) => {
        const [x, y, ...more] = o.edges.map((e) => sub(e.other(o).co, o.co));
        return orFallback(x && y && !more.length ? Math.PI - angle(x, y) : undefined, a, 'BMVert.calc_edge_angle(): vert must connect to exactly 2 edges');
      },
      // How far a vertex moves along its normal for its faces to move by 1: their mean by the angles there
      calc_shell_factor: (o) => {
        const parts = o.bm.loopsOfVert(o).map(({ face, i }) => [angle(...cornerSides(face, i)), 1 / Math.max(1e-8, Math.abs(dot(o.normal, face.normal)))]);
        const total = parts.reduce((sum, [a = 0]) => sum + a, 0);
        return decimal(total ? f32(parts.reduce((sum, [a = 0, d = 1]) => sum + a * d, 0) / total) : 1);
      },
      normal_update: (o) => o.bm.vertNormalUpdate(o),
      copy_from: (o, a) => o.bm.copyTo(o, a[0])
    }
  } satisfies Struct<BMVert>,

  BMEdge: {
    props: {
      ...elemProps,
      verts: { get: (o, p) => elems(p, [o.v1, o.v2]) },
      smooth: flag('smooth'),
      seam: flag('seam'),
      is_boundary: { get: (o) => o.bm.facesOfEdge(o).length === 1 },
      is_manifold: { get: (o) => o.bm.facesOfEdge(o).length === 2 },
      is_wire: { get: (o) => o.bm.facesOfEdge(o).length === 0 },
      is_convex: { get: (o) => (bend(o) ?? 1) > 0 },
      is_contiguous: {
        get: (o) => {
          const [a, b, ...more] = o.bm.loopsOfEdge(o);
          return !!a && !!b && !more.length && a.face.verts[a.i] !== b.face.verts[b.i];
        }
      }
    },
    methods: {
      ...elemMethods,
      link_faces: (o, _a, _kw, p) => elems(p, o.bm.loopsOfEdge(o).map((l) => l.face)),
      link_loops: (o, _a, _kw, p) => loops(p, o.bm.loopsOfEdge(o)),
      calc_face_angle: (o, a) => orFallback(faceAngle(o, false), a, "BMEdge.calc_face_angle(): edge doesn't use 2 faces"),
      calc_face_angle_signed: (o, a) => orFallback(faceAngle(o, true), a, "BMEdge.calc_face_angle_signed(): edge doesn't use 2 faces"),
      other_vert: (o, a, _kw, p) => (a[0] === o.v1 ? p.s.elem(o.v2) : a[0] === o.v2 ? p.s.elem(o.v1) : null),
      calc_length: (o) => decimal(length32(sub32(o.v1.co, o.v2.co)))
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
      ...elemMethods,
      ...valueMethods,
      edges: (o, _a, _kw, p) => elems(p, o.bm.faceEdges(o)),
      calc_center_median: (o) => mathValue('Vector', faceCenter(o).map(f32)),
      calc_center_median_weighted: (o) => mathValue('Vector', edgeWeightedCenter(o).map(f32)),
      calc_center_bounds: (o) =>
        mathValue(
          'Vector',
          [0, 1, 2].map((k) => {
            const xs = o.verts.map((v) => at(v.co, k));
            return f32((Math.min(...xs) + Math.max(...xs)) / 2);
          })
        ),
      calc_area: (o) => decimal(faceArea(o)),
      calc_perimeter: (o) => decimal(f32(o.verts.reduce((sum, _v, i) => sum + length(sub(cornerOf(o, i)[1], cornerOf(o, i)[2])), 0))),
      // Along the longest edge
      calc_tangent_edge: (o) => {
        const along = o.verts.map((_v, i) => sub(cornerOf(o, i)[1], cornerOf(o, i)[2]));
        return mathValue('Vector', normalize(along.reduce((a, b) => (length(b) > length(a) ? b : a))).map(f32));
      },
      normal_update: (o) => {
        o.normal = o.bm.calcNormal(o);
      },
      normal_flip: (o) => o.bm.reverseFace(o),
      copy_from: (o, a) => o.bm.copyTo(o, a[0])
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
      edge: {
        get: (o, p) => {
          const e = o.bm.faceEdges(o)[p.i];
          return e && p.s.elem(e);
        }
      },
      link_loop_next: aside(1),
      link_loop_prev: aside(-1),
      link_loop_radial_next: around(1),
      link_loop_radial_prev: around(-1),
      is_convex: {
        get: (o, p) => {
          const [before, own, after] = cornerOf(o, p.i);
          return dot(cross(sub(own, before), sub(after, own)), o.normal) > 0;
        }
      },
      index: { get: (o, p) => (o.loopStart < 0 ? -1 : o.loopStart + p.i) }
    },
    methods: {
      ...valueMethods,
      link_loops: (o, _a, _kw, p) => {
        const e = o.bm.faceEdges(o)[p.i];
        const all = e ? o.bm.loopsOfEdge(e) : [];
        const own = all.findIndex((l) => l.face === o);
        return loops(p, [...all.slice(own + 1), ...all.slice(0, own)]);
      },
      calc_angle: (o, _a, _kw, p) => decimal(f32(angle(...cornerSides(o, p.i))))
    }
  } satisfies Struct<BMFace>,

  BMLoopUV: { props: { uv: uv((o, j) => o.uv.get(o.bm.uvLayers[j] ?? '')) } } satisfies Struct<BMFace>
};
