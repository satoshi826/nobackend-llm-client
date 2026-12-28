// Meshes: their elements, UV maps, color attributes and vertex groups
import type { Session } from '../api';
import { everyCurve } from '../animation';
import { partsOf, shapePath } from '../held';
import { keptColor, toSrgb } from '../colors';
import { UvLayer, type Row } from '../columns';
import { at, f32, polygonArea, polygonCenter, polygonNormal, type Vec3, scale } from '../math';
import { MeshData, type VertexGroup, type Flags } from '../mesh';
import { giveNormals } from '../normals';
import { missing } from '../rna';
import { Edges } from '../rows';
import { BpyError, copyInto, cut, Material, numbered, unsupported, type Lattice, type Mesh } from '../scene';
import type { ShapeKey } from '../shapes';
import { ASSIGN, bool, decimal, enumOf, floats, fromBase64, int, matrix, num, pyType, refOf, sequence, str, vec3 } from '../values';
import { CREASE_EDGE, CREASE_VERT, removeAttribute } from '../attributes';
import { attributeList, attributeName, colorAttributes, creases, notEdited, removeUv } from './attribute';
import { materials } from './material';
import { always, animationData, datablock, flag, float, index, itemOf, nothing, objects, ofItem, onlyAs, places, text, uv, type List, type Place, type Prop, type Struct } from './struct';

export const skinRadius = (v: number[]): [number, number] => [f32(Math.max(0, at(v, 0))), f32(Math.max(0, at(v, 1)))];
const attributeColor = (srgb: boolean): Prop<Mesh> => ({
  get: (o, p) => p.bound('Floats', (o.data.colors[p.j]?.v.slice(p.i * 4, p.i * 4 + 4) ?? []).map((x, i) => (srgb && i < 3 ? f32(toSrgb(x)) : x))),
  set: (o, v, p) => {
    const c = o.data.colors[p.j];
    if (c) keptColor(c.type, floats(v, 4, ASSIGN), srgb).forEach((x, i) => (c.v[p.i * 4 + i] = x));
  }
});
/** Nothing is left for the core to set: Python has every column with numbers in it (loans.ts) */
const setNone = (seq: unknown): void => {
  if (!Array.isArray(seq)) throw new BpyError('TypeError', "couldn't access the py sequence");
  if (seq.length) throw new BpyError('RuntimeError', `internal error setting the array, size mismatch: ${seq.length} != 0`);
};
const KIND_OF: Partial<Record<keyof typeof COLUMNS, keyof Flags>> = { vertices: 'vert', edges: 'edge', polygons: 'face' };
/** What is selected or hidden of the elements, to write in too */
function flagsOf(me: MeshData, name: keyof typeof COLUMNS, attr: string): boolean[] | undefined {
  const kind = KIND_OF[name];
  if (!kind) return undefined;
  return attr === 'select' ? (me.select ??= me.flags(true))[kind] : attr === 'hide' ? (me.hide ??= me.flags(false))[kind] : undefined;
}
/** Vertices, edges, polygons or loops of a mesh, with foreach_get and foreach_set on their columns */
const elements = (p: Place, o: Mesh, name: keyof typeof COLUMNS, size: number, t: string, ops: List['ops'] = {}): List => {
  const columns: Record<string, Column | undefined> = COLUMNS[name];
  const settable: string[] = SETTABLE[name] ?? [];
  return places(p, size, o, t, {
    ops: {
      foreach_get: (a) => {
        const attr = str(a[0], 'attr');
        const flags = flagsOf(o.data, name, attr);
        if (flags) return [...flags];
        const c = columns[attr];
        if (!c) throw unsupported(`${name}.foreach_get("${attr}")`, `Supported: ${[...Object.keys(columns), ...(KIND_OF[name] ? ['select', 'hide'] : [])].join(', ')}.`);
        return [...c(o.data, p.s)];
      },
      foreach_set: (a) => {
        const attr = str(a[0], 'attr');
        const flags = flagsOf(o.data, name, attr);
        const { seam } = o.data;
        if (flags || (name === 'edges' && attr === 'use_seam')) {
          sequence(a[1], (flags ?? seam).length, attr).forEach((x, i) => {
            if (flags) flags[i] = bool(x, attr);
            else seam[i] = Number(bool(x, attr));
          });
          return;
        }
        if (!settable.includes(attr)) throw unsupported(`${name}.foreach_set("${attr}")`, `Supported: ${[...settable, ...(KIND_OF[name] ? ['select', 'hide'] : []), ...(name === 'edges' ? ['use_seam'] : [])].join(', ') || 'none'}. Use from_pydata to make faces.`);
        setNone(a[1]);
      },
      ...ops
    }
  });
};
/** The corners of a UV map, whose UVs the elements of a type have under a name */
const corners = (o: Mesh, p: Place, type: string, name: string): List => {
  const layer = o.data.uvLayers[p.i];
  const uvs = (a: unknown): number[] => {
    if (a !== name) throw missing(type, String(a));
    return [...(layer?.uv ?? [])];
  };
  return {
    size: o.data.loopCount,
    item: (i) => p.s.ref(o, type, i, p.i),
    ops: {
      foreach_get: (a) => uvs(a[0]),
      foreach_set: (a) => {
        uvs(a[0]);
        setNone(a[1]);
      }
    }
  };
};
/** The UVs a face of so many corners has in a mesh's first map: a quad on the whole image, a triangle on half, others in its circle */
const wholeImage = (n: number): number[] =>
  n < 5 ? [0, 0, 1, 0, 1, 1, 0, 1].slice(0, n * 2) : Array.from({ length: n }, (_, i) => (2 * Math.PI * i) / n).flatMap((t) => [f32(0.5 + Math.sin(t) / 2), f32(0.5 + Math.cos(t) / 2)]);
/** Gives a mesh, and what is edited of it, one more UV map: as the active one is, or, when not filled, all at 0 */
export function addUv({ data, edit }: Mesh, asked: string, filled: boolean): void {
  const name = attributeName(data, asked);
  const src = data.uvLayers[data.activeUv];
  data.uvLayers.push(new UvLayer(name, !filled ? new Float32Array(data.loopCount * 2) : (src?.uv ?? [...data.loopTotal].flatMap(wholeImage))));
  if (data.uvLayers.length === 1) [data.activeUv, data.renderUv] = [0, -1];
  if (data.renderUv < 0) data.renderUv = data.uvLayers.length - 1;
  edit?.uvLayers.push(name);
  for (const f of edit?.faces.all ?? []) f.uv.set(name, (filled && src && f.uv.get(src.name)?.slice()) || wholeImage(f.verts.length).map((x) => (filled ? x : 0)));
}
/** A vertex group as its reference names it: by its id in the mesh */
export const groupAt = (o: Mesh | Lattice, id: number): VertexGroup => {
  const group = o.data.groups.find((g) => g.id === id);
  if (!group) throw new BpyError('ReferenceError', 'StructRNA of type VertexGroup has been removed');
  return group;
};

/** A shape key as its reference names it: by its id in the mesh */
export const shapeAt = (o: Mesh, id: number): ShapeKey => {
  const key = o.data.shapes.find((k) => k.id === id);
  if (!key) throw new BpyError('ReferenceError', 'StructRNA of type ShapeKey has been removed');
  return key;
};
const shapeProp = (prop: Prop<ShapeKey>): Prop<Mesh> => ofItem((o, p) => shapeAt(o, p.i), prop);
/** A number of a shape key that its value stays between */
const slider = (key: 'sliderMin' | 'sliderMax'): Prop<Mesh> =>
  shapeProp({
    get: (k) => k[key],
    set: (k, v, p) => {
      const x = Math.min(10, Math.max(-10, num(v, p.what)));
      k[key] = f32(key === 'sliderMin' ? Math.min(x, k.sliderMax - 0.001) : Math.max(x, k.sliderMin + 0.001));
      k.value = Math.min(k.sliderMax, Math.max(k.sliderMin, k.value));
    }
  });
const shapePoints = (o: Mesh, p: Place): List => {
  const key = shapeAt(o, p.i);
  const places = (a: unknown): number[] => {
    if (a !== 'co') throw missing('ShapeKeyPoint', String(a));
    return [...key.co];
  };
  return {
    size: key.co.length / 3,
    item: (i) => p.s.ref(o, 'ShapeKeyPoint', i, key.id),
    ops: {
      foreach_get: (a) => places(a[0]),
      foreach_set: (a) => key.co.set(floats(a[1], places(a[0]).length, 'foreach_set(attr, seq)'))
    }
  };
};

/** How much a vertex belongs to a group, as Blender keeps it */
export const weightOf = (x: number): number => f32(Math.min(1, Math.max(0, x)));
/** The vertices a vertex group's function is given */
function indices(v: unknown, fn: string): number[] {
  if (v === undefined) throw new BpyError('TypeError', `${fn}: required parameter "index" not specified`);
  if (!Array.isArray(v)) throw new BpyError('TypeError', `${fn}: error with argument 1, "index" -  expected a sequence of vertex indices, not ${pyType(v)}`);
  return v.map((x) => {
    if (typeof x === 'number' && Number.isInteger(x)) return x;
    throw new BpyError('TypeError', `${fn}: error with argument 1, "index" -  expected sequence items of type int, not ${pyType(x)}`);
  });
}

const edgeVerts = (o: Mesh, p: Place): number[] => [at(o.data.edges, p.i * 2), at(o.data.edges, p.i * 2 + 1)];

const vertexNormal: Prop<Mesh> = { get: (o, p) => p.bound('Vector', (p.s.vertexNormal(o.data, p.i) ?? [0, 0, 0]).map(f32)) };
const cornerNormal: Prop<Mesh> = { get: (o, p) => p.bound('Vector', (p.s.workedOut(o.data, 'cornerNormals')[p.i] ?? [0, 0, 0]).map(f32)) };
/** A face's normal, up for one without area */
const normalOf = (me: MeshData, f: number): Vec3 => {
  const n = me.faceNormal(f).map(f32);
  return n.some(Boolean) ? [at(n, 0), at(n, 1), at(n, 2)] : [0, 0, 1];
};
const faceNormal: Prop<Mesh> = { get: (o, p) => p.bound('Vector', normalOf(o.data, p.i)) };

const triangleFace = (o: Mesh, p: Place): number => at(p.s.workedOut(o.data, 'triangles')[p.i] ?? [], 0);
const triangleLoops = (o: Mesh, p: Place): number[] => (p.s.workedOut(o.data, 'triangles')[p.i] ?? []).slice(1);
const trianglePoints = (o: Mesh, p: Place): Vec3[] => triangleLoops(o, p).map((l) => o.data.vert(at(o.data.loopVert, l)));

/** select of a mesh's vertex, edge or face */
const selected = (kind: 'vert' | 'edge' | 'face'): Prop<Mesh> => ({
  get: (o, p) => o.data.select?.[kind][p.i] ?? true,
  set: (o, v, p) => ((o.data.select ??= o.data.flags(true))[kind][p.i] = bool(v, p.what, p.float))
});
/** hide of one: what it hides with it in edit mode it hides only there */
const hidden = (kind: 'vert' | 'edge' | 'face'): Prop<Mesh> => ({
  get: (o, p) => o.data.hide?.[kind][p.i] ?? false,
  set: (o, v, p) => ((o.data.hide ??= o.data.flags(false))[kind][p.i] = bool(v, p.what, p.float))
});

type Column = (me: MeshData, s: Session) => Row;
const faces = (me: MeshData): number[] => Array.from({ length: me.faceCount }, (_, f) => f);
const counting = (n: number): Int32Array => Int32Array.from({ length: n }, (_, i) => i);
/** What is worked out for each element, one after the other */
const row = (list: number[][], width: number): Float32Array => {
  const out = new Float32Array(list.length * width);
  list.forEach((v, i) => out.set(v, i * width));
  return out;
};
const normals =
  (kind: 'vertexNormals' | 'cornerNormals' | 'faceNormals'): Column =>
  (me, s) =>
    row(s.workedOut(me, kind), 3);
/** One number, or three, of each triangle: the face, then three corners */
const ofTriangles =
  (take: (t: number[], me: MeshData) => number | number[]): Column =>
  (me, s) =>
    Int32Array.from(s.workedOut(me, 'triangles').flatMap((t) => take(t, me)));
/** What foreach_get reaches of a mesh, and foreach_set */
const COLUMNS = {
  vertices: { index: (me) => counting(me.vertCount), normal: normals('vertexNormals'), co: (me) => me.co },
  edges: { index: (me) => counting(me.sharpEdge.length), vertices: (me) => me.edges, use_edge_sharp: (me) => me.sharpEdge, use_seam: (me) => me.seam },
  polygons: {
    index: (me) => counting(me.faceCount),
    normal: (me) => row(faces(me).map((f) => normalOf(me, f)), 3),
    center: (me) => row(faces(me).map((f) => me.faceCenter(f)), 3),
    area: (me) => Float32Array.from(faces(me), (f) => polygonArea(me.facePoints(f))),
    use_smooth: (me) => me.sharpFace.map((x) => 1 - x),
    material_index: (me) => me.materialIndex,
    loop_start: (me) => me.loopStart,
    loop_total: (me) => me.loopTotal,
    vertices: (me) => me.loopVert
  },
  loops: { vertex_index: (me) => me.loopVert, edge_index: (me, s) => Int32Array.from(s.workedOut(me, 'cornerEdges').flat()), normal: normals('cornerNormals') },
  loop_triangles: {
    loops: ofTriangles((t) => t.slice(1)),
    vertices: ofTriangles((t, me) => t.slice(1).map((l) => at(me.loopVert, l))),
    polygon_index: ofTriangles((t) => at(t, 0)),
    material_index: ofTriangles((t, me) => at(me.materialIndex, at(t, 0)))
  },
  vertex_normals: { vector: normals('vertexNormals') },
  corner_normals: { vector: normals('cornerNormals') },
  polygon_normals: { vector: normals('faceNormals') }
} satisfies Record<string, Record<string, Column>>;
/** An attribute of all elements of a kind, for foreach_get */
export const meshColumn = (me: MeshData, kind: string, attr: string, s: Session): Row | undefined => {
  const kinds: Record<string, Record<string, Column | undefined> | undefined> = COLUMNS;
  return kinds[kind]?.[attr]?.(me, s);
};
const SETTABLE: Partial<Record<keyof typeof COLUMNS, string[]>> = { vertices: ['co'], edges: ['vertices', 'use_edge_sharp'], polygons: ['use_smooth', 'material_index'], loops: ['vertex_index'] };

/**
 * Mesh.from_pydata: how many vertices, edges and faces are given, then in 32 bits the places of the vertices, the ends of
 * the edges, how many corners each face has, and those. All of a kind are set at once, those the mesh had too, so it must
 * have none of a kind that is given. Only the places may be too many numbers, and the last are left out
 */
function fromPydata({ data: me, edit }: Mesh, given: unknown[], flat: boolean): void {
  const row = (i: number): ArrayBuffer => fromBase64(str(given[i], 'from_pydata()')).buffer;
  const [points = 0, edges = 0, faces = 0] = new Int32Array(row(0));
  const co = new Float32Array(row(1));
  const [ends, sizes, corners] = [new Int32Array(row(2)), new Int32Array(row(3)), new Int32Array(row(4))];
  if (edit) throw new BpyError('RuntimeError', 'Error: Cannot add vertices in edit mode');
  const count = me.vertCount + points;
  if ((points && co.length < count * 3) || (edges && ends.length !== me.edges.length + edges * 2) || (faces && me.faceCount)) throw new BpyError('RuntimeError', 'internal error setting the array');
  const absent = (v: number): boolean => v < 0 || v >= count;
  if (ends.some(absent) || corners.some(absent)) throw unsupported('Mesh.from_pydata() with the index of a vertex that is not there', `The mesh has ${count} vertices.`);
  if (sizes.some((n) => n < 3)) throw unsupported('Mesh.from_pydata() with a face of fewer than 3 vertices', 'Give two vertices as an edge.');
  if (points) me.co = co.slice(0, count * 3);
  if (edges) me.edges = ends;
  let start = 0;
  me.addFaces(Array.from(sizes, (n) => corners.subarray(start, (start += n))));
  if (faces) workOutEdges(me);
  if (flat) me.sharpFace.fill(1);
}

/** Worked out in Python, since a script asks it of tens of thousands: here for the errors that say what a type has */
const inPython: Prop<Mesh> = { get: nothing };

/** Mesh.update(calc_edges=True). When that changes which edges there are, those that were there are no longer selected, and the new ones are */
function workOutEdges(me: MeshData): void {
  const had = me.edges.length / 2;
  const added = me.calcEdges();
  const own = me.edges.length / 2 - added;
  if (own === had && !added) return;
  if (own || me.select) me.select = { ...(me.select ?? me.flags(true)), edge: Array.from({ length: own + added }, (_, e) => e >= own) };
}

/** Mesh.normals_split_custom_set and the one that takes a normal for each vertex */
function setNormals(me: MeshData, given: unknown, fn: string, of: 'loops' | 'vertices'): void {
  const what = `Mesh.${fn}(): error with argument 1, "normals" - `;
  if (!Array.isArray(given)) throw new BpyError('TypeError', what);
  const normals = given.map((n) => {
    if (!Array.isArray(n)) throw new BpyError('TypeError', `${what} expected a sequence of float, not ${pyType(n)}`);
    if (n.length !== 3) throw new BpyError('ValueError', `${what} sequences of dimension 1 should contain 3 items, not ${n.length}`);
    return vec3(n, what);
  });
  const count = of === 'loops' ? me.loopCount : me.vertCount;
  if (normals.length !== count) throw new BpyError('RuntimeError', `Error: Number of custom normals is not number of ${of} (${normals.length.toFixed(6)} / ${count})`);
  giveNormals(me, of === 'loops' ? normals : Array.from(me.loopVert, (v) => normals[v] ?? [0, 0, 0]));
}

/** Mesh.validate(): of faces that are the same one stays, the first, as of edges; those with a vertex twice go, and the edges faces lack are added. Whether that changed anything */
function validate(me: MeshData): boolean {
  const bad = (v: number) => v < 0 || v >= me.vertCount;
  if (me.loopVert.some(bad) || me.edges.some(bad)) throw unsupported('Mesh.validate() on a mesh with indices out of range', 'Fix the indices given to from_pydata.');
  // The same corners one after the other, from any of them on and either way round, are the same face
  const seen = new Set<string>();
  const faces = Array.from({ length: me.faceCount }, (_, f) => f).filter((f) => {
    const vs = me.faceVerts(f);
    const i = vs.indexOf(Math.min(...vs));
    const round = [...vs.slice(i), ...vs.slice(0, i)];
    const [, next = 0] = round;
    if (new Set(vs).size < vs.length) return false;
    const key = (next < at(round, round.length - 1) ? round : [at(round, 0), ...round.slice(1).reverse()]).join(' ');
    return !seen.has(key) && seen.add(key);
  });
  const pairs = new Edges(me.edges.length / 2);
  const edges = Array.from({ length: me.edges.length / 2 }, (_, e) => e).filter((e) => {
    const [a, b, { count }] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1), pairs];
    return a !== b && pairs.of(a, b) === count;
  });
  const whole = faces.length === me.faceCount && edges.length === me.edges.length / 2;
  if (faces.length < me.faceCount) me.leaveFaces(faces);
  if (edges.length < me.edges.length / 2) me.leaveEdges(edges);
  return me.calcEdges() > 0 || !whole;
}

export const meshStructs = {
  Mesh: datablock<Mesh>((b, name) => b.newMesh(name), {
    props: {
      is_editmode: { get: (o) => o.edit !== null },
      edge_keys: inPython,
      shape_keys: { get: (o, p) => (o.data.shapes.length ? p.s.ref(o, 'Key') : null) },
      has_custom_normals: { get: (o) => o.data.hasCustomNormals },
      normals_domain: { get: ({ data }) => (data.hasCustomNormals || new Set(data.sharpFace).size > 1 || (!data.sharpFace[0] && data.sharpEdge.some(Boolean)) ? 'CORNER' : data.sharpFace[0] ? 'FACE' : 'POINT') },
      edge_creases: { get: (o, p) => creases(o, p, CREASE_EDGE) },
      vertex_creases: { get: (o, p) => creases(o, p, CREASE_VERT) },
      remesh_voxel_size: ofItem((o: Mesh) => o.remesh, float('size', 0)),
      use_remesh_preserve_volume: ofItem((o: Mesh) => o.remesh, flag('volume')),
      use_remesh_preserve_attributes: ofItem((o: Mesh) => o.remesh, flag('attributes')),
      remesh_mode: onlyAs('mesh.remesh_mode', 'VOXEL', "Leave it 'VOXEL'."),
      remesh_voxel_adaptivity: onlyAs('mesh.remesh_voxel_adaptivity', 0, 'Leave it 0; a larger remesh_voxel_size gives fewer faces.'),
      use_remesh_fix_poles: onlyAs('mesh.use_remesh_fix_poles', false, 'Leave it off.')
    },
    methods: {
      edge_creases_ensure: (o, _a, _kw, p) => creases(o, p, CREASE_EDGE, true),
      vertex_creases_ensure: (o, _a, _kw, p) => creases(o, p, CREASE_VERT, true),
      edge_creases_remove: ({ data }) => removeAttribute(data, CREASE_EDGE),
      vertex_creases_remove: ({ data }) => removeAttribute(data, CREASE_VERT),
      from_pydata: (o, [flat, ...given]) => fromPydata(o, given, flat === true),
      update: (o, a, kw) => {
        if (bool(a[0] ?? kw.calc_edges ?? false, 'calc_edges')) workOutEdges(o.data);
      },
      validate: (o) => validate(o.data),
      copy: (o, _a, _kw, p) => {
        const me = copyInto(o, p.s.blend.newMesh(o.name));
        p.s.blend.nameKeys(me);
        return p.s.id(me);
      },
      normals_split_custom_set: (o, a, kw) => setNormals(o.data, a[0] ?? kw.normals, 'normals_split_custom_set', 'loops'),
      normals_split_custom_set_from_vertices: (o, a, kw) => setNormals(o.data, a[0] ?? kw.normals, 'normals_split_custom_set_from_vertices', 'vertices'),
      transform: (o, a, kw) => o.data.transform(matrix(a[0] ?? kw.matrix, 'matrix'), bool(a[1] ?? kw.shape_keys ?? false, 'shape_keys')),
      shade_smooth: (o) => {
        o.data.sharpFace.fill(0);
      },
      set_sharp_from_angle: (o, a, kw) => {
        if (a.length) throw new BpyError('TypeError', 'Mesh.set_sharp_from_angle(): required parameter "angle" to be a keyword argument!');
        o.data.sharpenByAngle(f32(num(kw.angle ?? Math.PI, 'angle')));
      },
      shade_flat: (o) => {
        o.data.sharpFace.fill(1);
      },
      clear_geometry: (o) => {
        o.data = new MeshData();
      },
      calc_loop_triangles: nothing,
      flip_normals: ({ data }) => {
        data.flipFaces();
        // The normals a script gave stay on the side the faces now show
        if (data.hasCustomNormals) data.setNormals(data.cornerNormals().map((n) => scale(n, -1)));
      }
    },
    lists: {
      vertices: (o, p) =>
        elements(p, o, 'vertices', o.data.vertCount, 'MeshVertex', {
          add: (a) => {
            o.data.columns.co.fit((o.data.vertCount + int(a[0], 'count')) * 3);
            o.data.fitAttributes();
          }
        }),
      edges: (o, p) =>
        elements(p, o, 'edges', o.data.edges.length / 2, 'MeshEdge', {
          add: (a) => {
            for (let i = int(a[0], 'count'); i > 0; i--) o.data.addEdge(0, 0);
          }
        }),
      polygons: (o, p) => elements(p, o, 'polygons', o.data.faceCount, 'MeshPolygon', {
          active: () => o.data.activeFace,
          set: (a) => {
            o.data.activeFace = int(a[1], 'MeshPolygons.active');
          }
        }),
      loops: (o, p) => elements(p, o, 'loops', o.data.loopCount, 'MeshLoop'),
      loop_triangles: (o, p) => elements(p, o, 'loop_triangles', p.s.workedOut(o.data, 'triangles').length, 'MeshLoopTriangle'),
      vertex_normals: (o, p) => elements(p, o, 'vertex_normals', o.data.vertCount, 'MeshVertexNormal'),
      corner_normals: (o, p) => elements(p, o, 'corner_normals', o.data.loopCount, 'MeshCornerNormal'),
      polygon_normals: (o, p) => elements(p, o, 'polygon_normals', o.data.faceCount, 'MeshPolygonNormal'),
      uv_layers: (o, p) => {
        const { data } = o;
        return places(p, data.uvLayers.length, o, 'MeshUVLoopLayer', {
          key: (i) => data.uvLayers[i]?.name ?? '',
          ops: {
            new: (a) => {
              addUv(o, typeof a[0] === 'string' ? a[0] : 'UVMap', bool(a[1] ?? true, 'do_init'));
              return p.s.ref(o, 'MeshUVLoopLayer', data.uvLayers.length - 1);
            },
            active: () => (data.uvLayers[data.activeUv] ? p.s.ref(o, 'MeshUVLoopLayer', data.activeUv) : null),
            active_index: () => (data.uvLayers.length ? data.activeUv : -1),
            set: (a, raw) => {
              const last = data.uvLayers.length - 1;
              if (a[0] === 'active_index') {
                const i = int(a[1], 'UVLoopLayers.active_index');
                data.activeUv = i < 0 ? last : Math.min(i, last);
              } else {
                data.activeUv = itemOf(raw[1], 'MeshUVLoopLayer');
                if (data.activeUv < 0 && raw[1] !== null) throw new BpyError('TypeError', `BPy_PropertyRNA - Attribute (setattr): UVLoopLayers.active expected a MeshUVLoopLayer type, not ${pyType(raw[1])}`);
              }
            },
            remove: (_a, raw) => {
              notEdited(o, 'Removing a UV layer');
              const i = itemOf(raw[0], 'MeshUVLoopLayer');
              if (i < 0 || i >= data.uvLayers.length) throw new BpyError('ValueError', 'Unable to remove UV layer');
              removeUv(o, i);
            }
          }
        });
      },
      skin_vertices: (o, p) => places(p, o.data.skin ? 1 : 0, o, 'MeshSkinVertexLayer', { key: () => 'skin_modifier_radius' }),
      color_attributes: colorAttributes,
      attributes: attributeList,
      materials: (o, p) =>
        materials(p, o, {
          pop: (a) => p.s.id(o.materials.splice(a[0] === undefined ? o.materials.length - 1 : int(a[0], 'index'), 1)[0] ?? null),
          setitem: (a) => {
            const i = int(a[0], 'index');
            if (i < 0 || i >= o.materials.length) throw new BpyError('IndexError', `bpy_prop_collection[index] = value: index ${i} out of range`);
            const m = a[1];
            if (m !== null && !(m instanceof Material)) throw new BpyError('TypeError', `bpy_prop_collection[key] = value: invalid, expected a StructRNA type or None, not a ${pyType(m)}`);
            o.materials[i] = m;
          }
        })
    }
  }),

  Key: {
    props: {
      name: { get: (o) => o.keyName, set: (o, v, p) => p.s.blend.nameKeys(o, cut(str(v, p.what), 255)) },
      user: { get: (o, p) => p.s.id(o) },
      users: always(1),
      id_type: always('KEY'),
      reference_key: { get: (o, p) => p.s.ref(o, 'ShapeKey', o.data.shapes[0]?.id) },
      use_relative: onlyAs('shape_keys.use_relative', true, 'Leave it on, and key the value of each shape key.'),
      animation_data: animationData.prop
    },
    methods: animationData.methods,
    lists: { key_blocks: (o, p) => objects(o.data.shapes, (k) => p.s.ref(o, 'ShapeKey', k.id), (k) => k.name, {}) }
  } satisfies Struct<Mesh>,

  ShapeKey: {
    props: {
      name: {
        get: (o, p) => shapeAt(o, p.i).name,
        set: (o, v, p) => {
          const key = shapeAt(o, p.i);
          const was = key.name;
          key.name = numbered(cut(str(v, p.what), 63), (n) => o.data.shapes.some((k) => k !== key && k.name === n));
          for (const c of everyCurve(o)) {
            const { shape, prop } = partsOf(c.path);
            if (shape === was) c.path = `${shapePath(key.name)}.${prop}`;
          }
        }
      },
      value: shapeProp({ get: (k) => k.value, set: (k, v, p) => (k.value = f32(Math.min(k.sliderMax, Math.max(k.sliderMin, num(v, p.what))))) }),
      slider_min: slider('sliderMin'),
      slider_max: slider('sliderMax'),
      mute: shapeProp(flag('mute')),
      lock_shape: shapeProp(flag('lockShape')),
      vertex_group: shapeProp(text('vertexGroup')),
      relative_key: {
        get: (o, p) => p.s.ref(o, 'ShapeKey', shapeAt(o, p.i).relative),
        set: (o, v, p) => {
          const r = refOf(p.raw);
          if (r?.t !== 'ShapeKey') throw new BpyError('TypeError', `${p.what} expected a ShapeKey type, not ${pyType(p.raw)}`);
          if (v !== o) throw new BpyError('RuntimeError', `${p.what}: the key is of another mesh`);
          shapeAt(o, p.i).relative = shapeAt(o, r.i ?? 0).id;
        }
      },
      interpolation: onlyAs('shape_key.interpolation', 'KEY_LINEAR', 'Leave it out.')
    },
    lists: { data: shapePoints, points: shapePoints }
  } satisfies Struct<Mesh>,

  ShapeKeyPoint: {
    props: {
      co: {
        get: (o, p) => p.bound('Vector', [...shapeAt(o, p.j).co.subarray(p.i * 3, p.i * 3 + 3)]),
        set: (o, v, p) => {
          const { co } = shapeAt(o, p.j);
          vec3(v, ASSIGN).forEach((x, k) => (co[p.i * 3 + k] = x));
        }
      }
    }
  } satisfies Struct<Mesh>,

  MeshVertex: {
    props: {
      co: { get: (o, p) => p.bound('Vector', o.data.vert(p.i)), set: (o, v, p) => o.data.setVert(p.i, vec3(v, ASSIGN)), moves: true },
      index,
      normal: vertexNormal,
      select: selected('vert'),
      hide: hidden('vert')
    },
    lists: { groups: (o, p) => objects(o.data.groups.filter((g) => at(g.w, p.i) >= 0), (g) => p.s.ref(o, 'VertexGroupElement', p.i, g.id), undefined, {}) }
  } satisfies Struct<Mesh>,

  VertexGroupElement: {
    props: {
      group: { get: (o, p) => o.data.groups.indexOf(groupAt(o, p.j)) },
      weight: {
        get: (o, p) => at(groupAt(o, p.j).w, p.i),
        set: (o, v, p) => (groupAt(o, p.j).w[p.i] = weightOf(num(v, p.what)))
      }
    }
  } satisfies Struct<Mesh | Lattice>,

  VertexGroup: {
    props: {
      name: {
        get: (o, p) => groupAt(o, p.i).name,
        set: (o, v, p) => {
          const g = groupAt(o, p.i);
          g.name = numbered(cut(str(v, p.what), 63), (n) => o.data.groups.some((x) => x !== g && x.name === n));
        }
      },
      index: { get: (o, p) => o.data.groups.indexOf(groupAt(o, p.i)) },
      lock_weight: { get: (o, p) => groupAt(o, p.i).locked === true, set: (o, v, p) => (groupAt(o, p.i).locked = bool(v, p.what, p.float)) }
    },
    methods: {
      weight: (o, a, kw, p) => {
        const w = groupAt(o, p.i).w[int(a[0] ?? kw.index, 'index')] ?? -1;
        if (w < 0) throw new BpyError('RuntimeError', 'Error: Vertex not in group');
        return decimal(w);
      },
      add: (o, a, kw, p) => {
        const { w } = groupAt(o, p.i);
        const [index = kw.index, weight = kw.weight, type = kw.type] = a;
        const fn = 'VertexGroup.add()';
        const vertices = indices(index, fn);
        for (const [name, v] of [['weight', weight], ['type', type]] as const) if (v === undefined) throw new BpyError('TypeError', `${fn}: required parameter "${name}" not specified`);
        const how = enumOf(type, ['REPLACE', 'ADD', 'SUBTRACT'], `${fn}: error with argument 3, "type" - `);
        const n = weightOf(num(weight, `${fn}: error with argument 2, "weight" -  Function.weight`));
        for (const v of vertices) {
          const was = w[v];
          // A vertex that is not there is passed over, and one not in the group has nothing taken from it
          if (was === undefined || (was < 0 && how === 'SUBTRACT')) continue;
          w[v] = how === 'REPLACE' || was < 0 ? n : weightOf(how === 'ADD' ? was + n : was - n);
        }
      },
      remove: (o, a, kw, p) => {
        const { w } = groupAt(o, p.i);
        for (const v of indices(a[0] ?? kw.index, 'VertexGroup.remove()')) if (w[v] !== undefined) w[v] = -1;
      }
    }
  } satisfies Struct<Mesh | Lattice>,

  MeshEdge: {
    props: {
      index,
      vertices: {
        get: (o, p) => p.bound('Array', edgeVerts(o, p)),
        set: (o, v, p) => sequence(v, 2, p.what).forEach((x, k) => (o.data.edges[p.i * 2 + k] = int(x, p.what)))
      },
      key: inPython,
      use_edge_sharp: {
        get: (o, p) => !!o.data.sharpEdge[p.i],
        set: (o, v, p) => (o.data.sharpEdge[p.i] = Number(bool(v, p.what, p.float)))
      },
      use_seam: {
        get: (o, p) => !!o.data.seam[p.i],
        set: (o, v, p) => (o.data.seam[p.i] = Number(bool(v, p.what, p.float)))
      },
      select: selected('edge'),
      hide: hidden('edge')
    }
  } satisfies Struct<Mesh>,

  MeshPolygon: {
    props: {
      index,
      vertices: {
        get: (o, p) => p.bound('Array', o.data.faceVerts(p.i)),
        set: (o, v, p) => {
          const start = at(o.data.loopStart, p.i);
          const n = at(o.data.loopTotal, p.i);
          if (Array.isArray(v) && v.length !== n) throw new BpyError('ValueError', `${p.what}: array length cannot be changed to ${v.length} (expected ${n})`);
          sequence(v, n, p.what).forEach((x, k) => (o.data.loopVert[start + k] = int(x, p.what)));
        }
      },
      loop_start: { get: (o, p) => at(o.data.loopStart, p.i) },
      loop_total: { get: (o, p) => at(o.data.loopTotal, p.i) },
      loop_indices: inPython,
      edge_keys: inPython,
      use_smooth: {
        get: (o, p) => !o.data.sharpFace[p.i],
        set: (o, v, p) => (o.data.sharpFace[p.i] = Number(!bool(v, p.what, p.float)))
      },
      material_index: {
        get: (o, p) => at(o.data.materialIndex, p.i),
        set: (o, v, p) => (o.data.materialIndex[p.i] = Math.max(0, int(v, p.what, p.float)))
      },
      normal: faceNormal,
      center: { get: (o, p) => p.bound('Vector', o.data.faceCenter(p.i).map(f32)) },
      area: { get: (o, p) => f32(polygonArea(o.data.facePoints(p.i))) },
      select: selected('face'),
      hide: hidden('face')
    }
  } satisfies Struct<Mesh>,

  MeshLoop: {
    props: {
      index,
      vertex_index: {
        get: (o, p) => at(o.data.loopVert, p.i),
        set: (o, v, p) => (o.data.loopVert[p.i] = int(v, p.what, p.float))
      },
      edge_index: { get: (o, p) => at(p.s.workedOut(o.data, 'cornerEdges')[p.i] ?? [], 0) },
      normal: cornerNormal
    }
  } satisfies Struct<Mesh>,

  MeshVertexNormal: { type: () => 'MeshNormalValue', props: { vector: vertexNormal } } satisfies Struct<Mesh>,
  MeshCornerNormal: { type: () => 'MeshNormalValue', props: { vector: cornerNormal } } satisfies Struct<Mesh>,
  MeshPolygonNormal: { type: () => 'MeshNormalValue', props: { vector: { get: (o, p) => p.bound('Vector', p.s.workedOut(o.data, 'faceNormals')[p.i] ?? [0, 0, 1]) } } } satisfies Struct<Mesh>,

  MeshLoopTriangle: {
    props: {
      index,
      vertices: { get: (o, p) => p.bound('Array', triangleLoops(o, p).map((l) => at(o.data.loopVert, l))) },
      loops: { get: (o, p) => p.bound('Array', triangleLoops(o, p)) },
      polygon_index: { get: triangleFace },
      material_index: { get: (o, p) => at(o.data.materialIndex, triangleFace(o, p)) },
      use_smooth: { get: (o, p) => !o.data.sharpFace[triangleFace(o, p)] },
      normal: { get: (o, p) => p.bound('Vector', polygonNormal(trianglePoints(o, p)).map(f32)) },
      edge_keys: inPython,
      center: { get: (o, p) => p.bound('Vector', polygonCenter(trianglePoints(o, p)).map(f32)) },
      area: { get: (o, p) => f32(polygonArea(trianglePoints(o, p))) },
      split_normals: { get: (o, p) => triangleLoops(o, p).map((l) => (p.s.workedOut(o.data, 'cornerNormals')[l] ?? [0, 0, 0]).map(f32)) }
    }
  } satisfies Struct<Mesh>,

  MeshUVLoopLayer: {
    props: {
      name: {
        get: (o, p) => o.data.uvLayers[p.i]?.name ?? '',
        set: (o, v, p) => {
          const l = o.data.uvLayers[p.i];
          if (!l) return;
          const was = l.name;
          l.name = str(v, p.what);
          const { edit } = o;
          if (!edit?.uvLayers.includes(was)) return;
          edit.uvLayers = edit.uvLayers.map((name) => (name === was ? l.name : name));
          for (const f of edit.faces.all) f.uv.set(l.name, f.uv.get(was) ?? []);
        }
      },
      active: {
        get: (o, p) => o.data.activeUv === p.i,
        set: (o, v, p) => {
          if (bool(v, p.what, p.float)) o.data.activeUv = p.i;
        }
      },
      active_render: {
        get: (o, p) => o.data.renderUv === p.i,
        set: (o, v, p) => {
          if (bool(v, p.what, p.float)) o.data.renderUv = p.i;
        }
      },
      active_clone: { get: () => false }
    },
    lists: {
      data: (o, p) => corners(o, p, 'MeshUVLoop', 'uv'),
      uv: (o, p) => corners(o, p, 'Float2AttributeValue', 'vector')
    }
  } satisfies Struct<Mesh>,

  MeshUVLoop: { props: { uv: uv((o, j) => o.data.uvLayers[j]?.uv) } } satisfies Struct<Mesh>,
  Float2AttributeValue: { props: { vector: uv((o, j) => o.data.uvLayers[j]?.uv) } } satisfies Struct<Mesh>,

  MeshSkinVertexLayer: {
    props: { name: { get: () => 'skin_modifier_radius' } },
    lists: {
      data: (o, p) => {
        o.data.fitAttributes();
        const skin = o.data.skin ?? [];
        return places(p, skin.length, o, 'MeshSkinVertex', {
          ops: {
            foreach_get: (a) => {
              const attr = str(a[0], 'attr');
              if (attr === 'radius') return skin.flatMap((v) => v.radius);
              if (attr === 'use_root') return skin.map((v) => v.root);
              throw unsupported(`skin_vertices[0].data.foreach_get("${attr}")`, 'Supported: radius, use_root.');
            },
            foreach_set: (a) => {
              const attr = str(a[0], 'attr');
              if (attr !== 'radius' && attr !== 'use_root') throw unsupported(`skin_vertices[0].data.foreach_set("${attr}")`, 'Supported: radius, use_root.');
              const n = attr === 'radius' ? 2 : 1;
              const values = Array.isArray(a[1]) ? a[1].map((x) => (typeof x === 'boolean' ? Number(x) : num(x, attr))) : [];
              if (values.length !== skin.length * n) throw new BpyError('RuntimeError', 'internal error setting the array');
              skin.forEach((v, i) => {
                if (n === 2) v.radius = skinRadius(values.slice(i * 2));
                else v.root = values[i] !== 0;
              });
            }
          }
        });
      }
    }
  } satisfies Struct<Mesh>,

  MeshSkinVertex: {
    props: {
      radius: {
        get: (o, p) => p.bound('Floats', o.data.skin?.[p.i]?.radius ?? [0, 0]),
        set: (o, v, p) => {
          const x = o.data.skin?.[p.i];
          if (x) x.radius = skinRadius(floats(v, 2, ASSIGN));
        }
      },
      use_root: {
        get: (o, p) => o.data.skin?.[p.i]?.root ?? false,
        set: (o, v, p) => {
          const x = o.data.skin?.[p.i];
          if (x) x.root = bool(v, p.what, p.float);
        }
      },
      use_loose: onlyAs('use_loose of a skin vertex', false, 'Leave it off.')
    }
  } satisfies Struct<Mesh>,

  ColorAttribute: {
    type: (o, { i = 0 }) => (o.data.colors[i]?.type === 'BYTE_COLOR' ? 'ByteColorAttribute' : 'FloatColorAttribute'),
    props: {
      name: {
        get: (o, p) => o.data.colors[p.i]?.name ?? '',
        set: (o, v, p) => {
          const c = o.data.colors[p.i];
          if (c) c.name = str(v, p.what);
        }
      },
      data_type: { get: (o, p) => o.data.colors[p.i]?.type },
      is_internal: always(false),
      is_required: always(false),
      domain: { get: (o, p) => o.data.colors[p.i]?.domain }
    },
    lists: {
      data: (o, p) => {
        const c = o.data.colors[p.i];
        if (!c) return undefined;
        const srgbOf = (a: unknown): boolean => {
          if (a !== 'color' && a !== 'color_srgb') throw missing('FloatColorAttributeValue', String(a));
          return a === 'color_srgb';
        };
        return {
          size: c.v.length / 4,
          item: (i) => p.s.ref(o, 'ColorAttributeValue', i, p.i),
          ops: {
            foreach_get: (a) => (srgbOf(a[0]) ? c.v.map((x, i) => (i % 4 === 3 ? x : f32(toSrgb(x)))) : c.v),
            foreach_set: (a) => {
              const srgb = srgbOf(a[0]);
              const v = Array.isArray(a[1]) ? a[1].map((x) => num(x, 'color')) : [];
              if (v.length !== c.v.length) throw new BpyError('RuntimeError', 'internal error setting the array');
              c.v = Array.from({ length: v.length / 4 }, (_, i) => keptColor(c.type, v.slice(i * 4, i * 4 + 4), srgb)).flat();
            }
          }
        };
      }
    }
  } satisfies Struct<Mesh>,

  ColorAttributeValue: {
    type: (o, { j = 0 }) => (o.data.colors[j]?.type === 'BYTE_COLOR' ? 'ByteColorAttributeValue' : 'FloatColorAttributeValue'),
    props: { color: attributeColor(false), color_srgb: attributeColor(true) }
  } satisfies Struct<Mesh>
};
