// Meshes: their elements, UV maps, color attributes and vertex groups
import type { Session } from '../api';
import { curvesOf, partsOf, shapePath } from '../animation';
import { keptColor, newColors, toSrgb } from '../colors';
import { at, f32, polygonArea, polygonCenter, polygonNormal, type Vec3 } from '../math';
import { MeshData, type VertexGroup } from '../mesh';
import { missing } from '../rna';
import { BpyError, copyInto, cut, Material, numbered, unsupported, type Mesh } from '../scene';
import type { ShapeKey } from '../shapes';
import { ASSIGN, bool, decimal, enumOf, floats, int, mathValue, matrix, num, pyType, refOf, str, vec3 } from '../values';
import { deleteKeys, insertKeys } from './animation';
import { materials } from './material';
import { always, datablock, fixed, flag, float, index, itemOf, nothing, objects, ofItem, onlyAs, places, text, uv, type List, type Place, type Prop, type Struct } from './struct';

/** A name for a new UV map or color attribute: one is an attribute of the mesh as the other is */
const attributeName = (data: MeshData, name: string): string => numbered(name || 'Attribute', (n) => [...data.colors, ...data.uvLayers].some((c) => c.name === n));

const skinRadius = (v: number[]): [number, number] => [f32(Math.max(0, at(v, 0))), f32(Math.max(0, at(v, 1)))];
const attributeColor = (srgb: boolean): Prop<Mesh> => ({
  get: (o, p) => p.bound('Floats', (o.data.colors[p.j]?.v.slice(p.i * 4, p.i * 4 + 4) ?? []).map((x, i) => (srgb && i < 3 ? f32(toSrgb(x)) : x))),
  set: (o, v, p) => {
    const c = o.data.colors[p.j];
    if (c) keptColor(c.type, floats(v, 4, ASSIGN), srgb).forEach((x, i) => (c.v[p.i * 4 + i] = x));
  }
});
/** Vertices, edges, polygons or loops of a mesh, with foreach_get and foreach_set on their columns */
const elements = (p: Place, o: Mesh, name: keyof typeof COLUMNS, size: number, t: string, ops: List['ops'] = {}): List => {
  const columns: Record<string, Column | undefined> = COLUMNS[name];
  return places(p, size, o, t, {
    ops: {
      foreach_get: (a) => {
        const attr = str(a[0], 'attr');
        const c = columns[attr];
        if (!c) throw unsupported(`${name}.foreach_get("${attr}")`, `Supported: ${Object.keys(columns).join(', ')}.`);
        return c.get(o.data, p.s);
      },
      foreach_set: (a) => {
        const attr = str(a[0], 'attr');
        if (!Array.isArray(a[1])) throw new BpyError('TypeError', 'foreach_set(attr, seq): expected a sequence');
        const values = a[1].map((x) => num(x, attr));
        const c = columns[attr];
        if (!c?.set) throw unsupported(`${name}.foreach_set("${attr}")`, `Supported: ${Object.entries(columns).flatMap(([k, x]) => (x && 'set' in x ? [k] : [])).join(', ') || 'none'}. Use from_pydata to make faces.`);
        c.set(o.data, values);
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
    return layer?.uv ?? [];
  };
  return {
    size: o.data.loopCount,
    item: (i) => p.s.ref(o, type, i, p.i),
    ops: {
      foreach_get: (a) => uvs(a[0]),
      foreach_set: (a) => {
        const v = Array.isArray(a[1]) ? a[1].map((x) => f32(num(x, name))) : [];
        if (v.length !== uvs(a[0]).length) throw new BpyError('RuntimeError', 'internal error setting the array');
        if (layer) layer.uv = v;
      }
    }
  };
};
/** The UVs a face of so many corners has in a mesh's first map: a quad on the whole image, a triangle on half, others in its circle */
const wholeImage = (n: number): number[] =>
  n < 5 ? [0, 0, 1, 0, 1, 1, 0, 1].slice(0, n * 2) : Array.from({ length: n }, (_, i) => (2 * Math.PI * i) / n).flatMap((t) => [f32(0.5 + Math.sin(t) / 2), f32(0.5 + Math.cos(t) / 2)]);
/** A vertex group as its reference names it: by its id in the mesh */
export const groupAt = (o: Mesh, id: number): VertexGroup => {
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
    return key.co;
  };
  return {
    size: key.co.length / 3,
    item: (i) => p.s.ref(o, 'ShapeKeyPoint', i, key.id),
    ops: {
      foreach_get: (a) => places(a[0]),
      foreach_set: (a) => (key.co = floats(a[1], places(a[0]).length, 'foreach_set(attr, seq)'))
    }
  };
};

/** How much a vertex belongs to a group, as Blender keeps it */
const weightOf = (x: number): number => f32(Math.min(1, Math.max(0, x)));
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

const vertexNormal: Prop<Mesh> = { get: (o, p) => mathValue('Vector', (p.s.workedOut(o.data, 'vertexNormals')[p.i] ?? [0, 0, 0]).map(f32)) };
const cornerNormal: Prop<Mesh> = { get: (o, p) => mathValue('Vector', (p.s.workedOut(o.data, 'cornerNormals')[p.i] ?? [0, 0, 0]).map(f32)) };
/** A face's normal, up for one without area */
const normalOf = (me: MeshData, f: number): Vec3 => {
  const n = me.faceNormal(f).map(f32);
  return n.some(Boolean) ? [at(n, 0), at(n, 1), at(n, 2)] : [0, 0, 1];
};
const faceNormal: Prop<Mesh> = { get: (o, p) => mathValue('Vector', normalOf(o.data, p.i)) };

const triangleFace = (o: Mesh, p: Place): number => at(p.s.workedOut(o.data, 'triangles')[p.i] ?? [], 0);
const triangleLoops = (o: Mesh, p: Place): number[] => (p.s.workedOut(o.data, 'triangles')[p.i] ?? []).slice(1);
const trianglePoints = (o: Mesh, p: Place): Vec3[] => triangleLoops(o, p).map((l) => o.data.vert(at(o.data.loopVert, l)));

/** select of a mesh's vertex, edge or face */
function selected(kind: 'vert' | 'edge' | 'face'): Prop<Mesh> {
  return {
    get: (o, p) => o.data.select?.[kind][p.i] ?? true,
    set: (o, v, p) => {
      const d = o.data;
      const all = (n: number) => Array.from({ length: n }, () => true);
      d.select ??= { vert: all(d.vertCount), edge: all(d.edges.length / 2), face: all(d.faceCount) };
      d.select[kind][p.i] = bool(v, p.what, p.float);
    }
  };
}

interface Column {
  get(me: MeshData, s: Session): number[] | boolean[];
  set?(me: MeshData, v: number[]): void;
}
/** What foreach_get and foreach_set reach of a mesh */
const faces = (me: MeshData): number[] => me.materialIndex.map((_, f) => f);

const worked = (kind: Parameters<Session['workedOut']>[1], from = 0): Column => ({ get: (me, s) => s.workedOut(me, kind).flatMap((v) => v.slice(from)).map(f32) });
const faceNormals: Column = { get: (me) => faces(me).flatMap((f) => normalOf(me, f)) };
const COLUMNS = {
  vertices: {
    index: { get: (me) => Array.from({ length: me.vertCount }, (_, i) => i) },
    normal: worked('vertexNormals'),
    co: {
      get: (me) => me.co,
      set: (me, v) => (me.co = v.map(f32))
    }
  },
  edges: {
    index: { get: (me) => me.sharpEdge.map((_, i) => i) },
    vertices: {
      get: (me) => me.edges,
      set: (me, v) => {
        me.edges = v.map(Math.trunc);
        while (me.sharpEdge.length < me.edges.length / 2) me.sharpEdge.push(false);
      }
    }
  },
  polygons: {
    index: { get: faces },
    normal: faceNormals,
    center: { get: (me) => faces(me).flatMap((f) => me.faceCenter(f)).map(f32) },
    area: { get: (me) => faces(me).map((f) => f32(polygonArea(me.facePoints(f)))) },
    use_smooth: {
      get: (me) => me.sharpFace.map((x) => !x),
      set: (me, v) => (me.sharpFace = v.map((x) => !x))
    },
    material_index: {
      get: (me) => me.materialIndex,
      set: (me, v) => (me.materialIndex = v.map(Math.trunc))
    },
    loop_start: { get: (me) => me.loopStart },
    loop_total: { get: (me) => me.loopTotal },
    vertices: { get: (me) => me.loopVert }
  },
  loops: { vertex_index: { get: (me) => me.loopVert }, edge_index: worked('cornerEdges'), normal: worked('cornerNormals') },
  loop_triangles: {
    loops: worked('triangles', 1),
    vertices: { get: (me, s) => worked('triangles', 1).get(me, s).map((l) => at(me.loopVert, Number(l))) },
    polygon_index: { get: (me, s) => s.workedOut(me, 'triangles').map((t) => at(t, 0)) },
    material_index: { get: (me, s) => s.workedOut(me, 'triangles').map((t) => at(me.materialIndex, at(t, 0))) }
  },
  vertex_normals: { vector: worked('vertexNormals') },
  corner_normals: { vector: worked('cornerNormals') },
  polygon_normals: { vector: worked('faceNormals') }
} satisfies Record<string, Record<string, Column>>;

/** Mesh.from_pydata, as Blender's Python does it: vertices, edges, faces, then the edges the faces need */
function fromPydata(me: MeshData, verts: unknown, edges: unknown, faces: unknown, shadeFlat: boolean): void {
  const list = (v: unknown, what: string): unknown[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new BpyError('TypeError', `from_pydata(): ${what} must be a sequence`);
    return v;
  };
  const [vs, es, fs] = [list(verts, 'vertices'), list(edges, 'edges'), list(faces, 'faces')];
  for (const v of vs) me.co.push(...vec3(v, ASSIGN));
  for (const e of es) {
    if (!Array.isArray(e) || e.length !== 2) throw new BpyError('ValueError', 'from_pydata(): each edge must be two indices');
    me.edges.push(int(e[0], 'edges'), int(e[1], 'edges'));
    me.sharpEdge.push(false);
  }
  me.addFaces(
    fs.map((f) => {
      if (!Array.isArray(f)) throw new BpyError('TypeError', 'from_pydata(): each face must be a sequence of indices');
      return f.map((x) => int(x, 'faces'));
    })
  );
  if (shadeFlat) me.sharpFace = me.sharpFace.map(() => true);
  me.fitAttributes();
  if (fs.length) me.calcEdges();
}

function validate(me: MeshData): boolean {
  const bad = (v: number) => v < 0 || v >= me.vertCount;
  if (me.loopVert.some(bad) || me.edges.some(bad)) throw unsupported('Mesh.validate() on a mesh with indices out of range', 'Fix the indices given to from_pydata.');
  return false;
}

export const meshStructs = {
  Mesh: datablock<Mesh>((b, name) => b.newMesh(name), {
    props: {
      is_editmode: always(false),
      shape_keys: { get: (o, p) => (o.data.shapes.length ? p.s.ref(o, 'Key') : null) },
      has_custom_normals: { get: (o) => o.data.customNormals.length > 0 },
      remesh_voxel_size: ofItem((o: Mesh) => o.remesh, float('size', 0)),
      use_remesh_preserve_volume: ofItem((o: Mesh) => o.remesh, flag('volume')),
      use_remesh_preserve_attributes: ofItem((o: Mesh) => o.remesh, flag('attributes')),
      remesh_mode: onlyAs('mesh.remesh_mode', 'VOXEL', "Leave it 'VOXEL'."),
      remesh_voxel_adaptivity: onlyAs('mesh.remesh_voxel_adaptivity', 0, 'Leave it 0; a larger remesh_voxel_size gives fewer faces.'),
      use_remesh_fix_poles: onlyAs('mesh.use_remesh_fix_poles', false, 'Leave it off.')
    },
    methods: {
      from_pydata: (o, a, kw) => {
        const [verts = kw.vertices, edges = kw.edges, faces = kw.faces, shadeFlat = kw.shade_flat ?? true] = a;
        fromPydata(o.data, verts, edges, faces, bool(shadeFlat, 'shade_flat'));
      },
      update: (o, a, kw) => {
        if (bool(a[0] ?? kw.calc_edges ?? false, 'calc_edges')) o.data.calcEdges();
      },
      validate: (o) => validate(o.data),
      copy: (o, _a, _kw, p) => {
        const me = copyInto(o, p.s.blend.newMesh(o.name));
        p.s.blend.nameKeys(me);
        return p.s.id(me);
      },
      transform: (o, a, kw) => o.data.transform(matrix(a[0] ?? kw.matrix, 'matrix'), bool(a[1] ?? kw.shape_keys ?? false, 'shape_keys')),
      shade_smooth: (o) => {
        o.data.sharpFace = o.data.sharpFace.map(() => false);
      },
      set_sharp_from_angle: (o, a, kw) => {
        if (a.length) throw new BpyError('TypeError', 'Mesh.set_sharp_from_angle(): required parameter "angle" to be a keyword argument!');
        o.data.sharpenByAngle(f32(num(kw.angle ?? Math.PI, 'angle')));
      },
      shade_flat: (o) => {
        o.data.sharpFace = o.data.sharpFace.map(() => true);
      },
      clear_geometry: (o) => {
        o.data = new MeshData();
      },
      calc_loop_triangles: nothing
    },
    lists: {
      vertices: (o, p) =>
        elements(p, o, 'vertices', o.data.vertCount, 'MeshVertex', {
          add: (a) => {
            for (let i = int(a[0], 'count'); i > 0; i--) o.data.co.push(0, 0, 0);
            o.data.fitAttributes();
          }
        }),
      edges: (o, p) =>
        elements(p, o, 'edges', o.data.edges.length / 2, 'MeshEdge', {
          add: (a) => {
            for (let i = int(a[0], 'count'); i > 0; i--) {
              o.data.edges.push(0, 0);
              o.data.sharpEdge.push(false);
            }
          }
        }),
      polygons: (o, p) => elements(p, o, 'polygons', o.data.faceCount, 'MeshPolygon'),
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
              const name = attributeName(data, typeof a[0] === 'string' ? a[0] : 'UVMap');
              const src = data.uvLayers[data.activeUv];
              const filled = bool(a[1] ?? true, 'do_init');
              data.uvLayers.push({ name, uv: !filled ? Array.from({ length: data.loopCount * 2 }, () => 0) : src ? [...src.uv] : data.loopTotal.flatMap(wholeImage) });
              if (data.uvLayers.length === 1) data.activeUv = 0;
              return p.s.ref(o, 'MeshUVLoopLayer', data.uvLayers.length - 1);
            },
            active: () => (data.uvLayers.length ? p.s.ref(o, 'MeshUVLoopLayer', data.activeUv) : null),
            remove: (_a, raw) => {
              const i = itemOf(raw[0], 'MeshUVLoopLayer');
              if (i < 0 || i >= data.uvLayers.length) throw new BpyError('ValueError', 'Unable to remove UV layer');
              data.uvLayers.splice(i, 1);
              if (data.activeUv >= i && data.activeUv > 0) data.activeUv--;
            }
          }
        });
      },
      skin_vertices: (o, p) => places(p, o.data.skin ? 1 : 0, o, 'MeshSkinVertexLayer', { key: () => 'skin_modifier_radius' }),
      color_attributes: (o, p) => {
        const { data } = o;
        const ref = (i: number) => (i < data.colors.length ? p.s.ref(o, 'ColorAttribute', i) : null);
        return places(p, data.colors.length, o, 'ColorAttribute', {
          key: (i) => data.colors[i]?.name ?? '',
          ops: {
            new: (a) => {
              for (const [i, name] of ['name', 'type', 'domain'].entries()) if (a[i] === undefined || a[i] === null) throw new BpyError('TypeError', `AttributeGroupMesh.new(): required parameter "${name}" not specified`);
              const type = str(a[1], 'type');
              const domain = str(a[2], 'domain');
              if (type !== 'FLOAT_COLOR' && type !== 'BYTE_COLOR') throw unsupported(`color_attributes.new(type='${type}')`, "Use type='FLOAT_COLOR' or 'BYTE_COLOR'.");
              if (domain !== 'POINT' && domain !== 'CORNER') throw unsupported(`color_attributes.new(domain='${domain}')`, "Use domain='POINT' or 'CORNER'.");
              data.colors.push(newColors(data, attributeName(data, str(a[0], 'name')), type, domain));
              return ref(data.colors.length - 1);
            },
            remove: (_a, raw) => {
              const i = itemOf(raw[0], 'ColorAttribute');
              if (i < 0 || i >= data.colors.length) throw new BpyError('RuntimeError', 'Error: Attribute not found in this group');
              data.colors.splice(i, 1);
              for (const k of ['activeColor', 'renderColor'] as const) if (data[k] >= i && data[k] > 0) data[k]--;
            },
            active_color: () => ref(data.activeColor),
            active_color_index: () => (data.colors.length ? data.activeColor : -1),
            active_color_name: () => data.colors[data.activeColor]?.name ?? '',
            render_color_index: () => (data.colors.length ? data.renderColor : -1),
            default_color_name: () => data.colors[data.renderColor]?.name ?? '',
            set: (a, raw) => {
              const name = str(a[0], 'name');
              const i = name === 'active_color' ? itemOf(raw[1], 'ColorAttribute') : name.endsWith('_name') ? data.colors.findIndex((c) => c.name === a[1]) : int(a[1], name);
              if (i < 0 || i >= data.colors.length) return;
              if (name.startsWith('active')) data.activeColor = i;
              else data.renderColor = i;
            }
          }
        });
      },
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
      animation_data: { get: (o, p) => (o.animation ? p.s.ref(o, 'AnimData') : null) }
    },
    methods: {
      animation_data_create: (o, _a, _kw, p) => {
        o.animation ??= { action: null, slot: 0 };
        return p.s.ref(o, 'AnimData');
      },
      animation_data_clear: (o) => {
        o.animation = null;
      },
      keyframe_insert: (o, a, kw, p) => insertKeys(p, o, a, kw),
      keyframe_delete: (o, a, kw, p) => deleteKeys(p, o, a, kw)
    },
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
          for (const c of curvesOf(o)) {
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
    methods: {
      keyframe_insert: (o, a, kw, p) => insertKeys(p, o, a, kw, shapePath(shapeAt(o, p.i).name)),
      keyframe_delete: (o, a, kw, p) => deleteKeys(p, o, a, kw, shapePath(shapeAt(o, p.i).name))
    },
    lists: { data: shapePoints, points: shapePoints }
  } satisfies Struct<Mesh>,

  ShapeKeyPoint: {
    props: {
      co: {
        get: (o, p) => p.bound('Vector', shapeAt(o, p.j).co.slice(p.i * 3, p.i * 3 + 3)),
        set: (o, v, p) => {
          const { co } = shapeAt(o, p.j);
          vec3(v, ASSIGN).forEach((x, k) => (co[p.i * 3 + k] = x));
        }
      }
    }
  } satisfies Struct<Mesh>,

  MeshVertex: {
    props: {
      co: { get: (o, p) => p.bound('Vector', o.data.vert(p.i)), set: (o, v, p) => o.data.setVert(p.i, vec3(v, ASSIGN)) },
      index,
      normal: vertexNormal,
      select: selected('vert'),
      hide: onlyAs('hide', false, 'Delete the elements instead (bmesh.ops.delete).')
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
  } satisfies Struct<Mesh>,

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
      lock_weight: fixed(false, bool)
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
  } satisfies Struct<Mesh>,

  MeshEdge: {
    props: {
      index,
      vertices: { get: (o, p) => mathValue('Array', edgeVerts(o, p)) },
      key: { get: (o, p) => edgeVerts(o, p).sort((a, b) => a - b) },
      use_edge_sharp: {
        get: (o, p) => !!o.data.sharpEdge[p.i],
        set: (o, v, p) => (o.data.sharpEdge[p.i] = bool(v, p.what, p.float))
      },
      select: selected('edge')
    }
  } satisfies Struct<Mesh>,

  MeshPolygon: {
    props: {
      index,
      vertices: {
        get: (o, p) => mathValue('Array', o.data.faceVerts(p.i)),
        set: (o, v, p) => {
          const start = at(o.data.loopStart, p.i);
          if (Array.isArray(v)) v.forEach((x, k) => (o.data.loopVert[start + k] = int(x, 'vertices')));
        }
      },
      loop_start: { get: (o, p) => at(o.data.loopStart, p.i) },
      loop_total: { get: (o, p) => at(o.data.loopTotal, p.i) },
      loop_indices: { get: (o, p) => Array.from({ length: at(o.data.loopTotal, p.i) }, (_, k) => at(o.data.loopStart, p.i) + k) },
      use_smooth: {
        get: (o, p) => !o.data.sharpFace[p.i],
        set: (o, v, p) => (o.data.sharpFace[p.i] = !bool(v, p.what, p.float))
      },
      material_index: {
        get: (o, p) => at(o.data.materialIndex, p.i),
        set: (o, v, p) => (o.data.materialIndex[p.i] = Math.max(0, Math.min(32766, int(v, p.what, p.float))))
      },
      normal: faceNormal,
      edge_keys: { get: (o, p) => o.data.faceVerts(p.i).map((v, i, vs) => [v, at(vs, (i + 1) % vs.length)].sort((a, b) => a - b)) },
      center: { get: (o, p) => mathValue('Vector', o.data.faceCenter(p.i).map(f32)) },
      area: { get: (o, p) => f32(polygonArea(o.data.facePoints(p.i))) },
      select: selected('face'),
      hide: onlyAs('hide', false, 'Delete the elements instead (bmesh.ops.delete).')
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
  MeshPolygonNormal: { type: () => 'MeshNormalValue', props: { vector: { get: (o, p) => mathValue('Vector', p.s.workedOut(o.data, 'faceNormals')[p.i] ?? [0, 0, 1]) } } } satisfies Struct<Mesh>,

  MeshLoopTriangle: {
    props: {
      index,
      vertices: { get: (o, p) => mathValue('Array', triangleLoops(o, p).map((l) => at(o.data.loopVert, l))) },
      loops: { get: (o, p) => mathValue('Array', triangleLoops(o, p)) },
      polygon_index: { get: triangleFace },
      material_index: { get: (o, p) => at(o.data.materialIndex, triangleFace(o, p)) },
      use_smooth: { get: (o, p) => !o.data.sharpFace[triangleFace(o, p)] },
      normal: { get: (o, p) => mathValue('Vector', polygonNormal(trianglePoints(o, p)).map(f32)) },
      center: { get: (o, p) => mathValue('Vector', polygonCenter(trianglePoints(o, p)).map(f32)) },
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
          if (l) l.name = str(v, p.what);
        }
      },
      active: {
        get: (o, p) => o.data.activeUv === p.i,
        set: (o, v, p) => {
          if (bool(v, p.what, p.float)) o.data.activeUv = p.i;
        }
      },
      active_render: { get: (_o, p) => p.i === 0 }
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
