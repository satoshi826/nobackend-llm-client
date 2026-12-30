// bpy in Pyodide, against values read from Blender 5.3 (npm run bpy-diff compares whole scripts with Blender itself)
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, test } from 'vitest';
import { BPY_PATH, installBpy } from './index';
import { fsOf } from '../../../sandbox/pyodide';
import interUrl from '../../../scripts/bpy-diff/inter.otf?url&inline';
import { loadParts } from '../../../scripts/bpy-diff/run';

const interFont = new Uint8Array(Buffer.from(interUrl.slice(interUrl.indexOf(',') + 1), 'base64'));
let py: PyodideAPI;

beforeAll(async () => {
  py = await loadPyodide();
  installBpy(py, await loadParts());
  py.runPython(`import sys\nsys.path.insert(0, '${BPY_PATH}')`);
}, 60_000);

/** Runs a script in a fresh session and returns what it printed as JSON */
function run(script: string): unknown {
  py.runPython(`
import sys
for m in [m for m in sys.modules if m.split('.')[0] in ('bpy', 'bmesh', 'mathutils', 'bpy_extras', '_bpy_rt', '_bpy_elements', '_bpy_idprop')]:
    del sys.modules[m]
`);
  const out: unknown = py.runPython(`import json\n${script}\njson.dumps(result)`);
  return typeof out === 'string' ? JSON.parse(out) : out;
}

const close = (a: number[], b: number[]): boolean => a.every((x, i) => Math.abs(x - (b[i] ?? NaN)) < 1e-4);

describe('bpy', () => {
  test('reports Blender 5.3 and starts with the factory scene', () => {
    expect(run(`import bpy\nresult = [list(bpy.app.version), sorted(o.name for o in bpy.data.objects), bpy.context.active_object.name]`)).toEqual([[5, 3, 0], ['Camera', 'Cube', 'Light'], 'Cube']);
  });

  test('a torus by its outer and inner radius has Blender\'s corners, UVs from half across the map on', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_torus_add(major_segments=10, minor_segments=3, mode="EXT_INT", abso_major_rad=2, abso_minor_rad=0.5, major_radius=9)
me = bpy.context.object.data
uv = me.uv_layers[0].data
result = [[round(x, 4) for x in me.vertices[1].co], list(me.polygons[2].vertices), [[round(x, 4) for x in uv[i].uv] for i in me.polygons[0].loop_indices]]`);
    expect(r).toEqual([[0.875, 0, 0.6495], [2, 5, 3, 0], [[0.6, 0.6667], [0.7, 0.6667], [0.7, 1], [0.6, 1]]]);
  });

  test('from_pydata adds the edges the faces lack after those given, each once, and leaves the mesh as it was when it fails', () => {
    const r = run(`import bpy
points = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)]
me = bpy.data.meshes.new("Lists")
said = []
for to, *given in ((me, points, [(3, 2), (2, 3)], [(0, 1, 2, 3)]), (me, points, [], []), (bpy.data.meshes.new("Other"), points, [], [(0, 1, 7)])):
    try:
        to.from_pydata(*given)
    except Exception as e:
        said.append(f"{type(e).__name__}: {e}")
result = [[list(e.vertices) for e in me.edges], [e.select for e in me.edges], me.edge_keys, me.polygons[0].edge_keys, len(me.vertices), said]`);
    expect(r).toEqual([
      [[3, 2], [0, 3], [0, 1], [1, 2]],
      [false, true, true, true],
      [[2, 3], [0, 3], [0, 1], [1, 2]],
      [[0, 1], [1, 2], [2, 3], [0, 3]],
      4,
      ['RuntimeError: internal error setting the array', 'NotImplementedError: Mesh.from_pydata() with the index of a vertex that is not there is not supported by this bpy (Blender 5.3 compatible). The mesh has 4 vertices.']
    ]);
  });

  test('read_factory_settings(use_empty=True) leaves nothing', () => {
    expect(run(`import bpy\nbpy.ops.wm.read_factory_settings(use_empty=True)\nresult = [len(bpy.data.objects), len(bpy.data.meshes), bpy.context.scene.world is None]`)).toEqual([0, 0, true]);
  });

  test('primitives have Blender counts', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
for op in (bpy.ops.mesh.primitive_cube_add, bpy.ops.mesh.primitive_cylinder_add, bpy.ops.mesh.primitive_uv_sphere_add, bpy.ops.mesh.primitive_torus_add, bpy.ops.mesh.primitive_cone_add, bpy.ops.mesh.primitive_plane_add):
    op()
    me = bpy.context.active_object.data
    out.append([len(me.vertices), len(me.edges), len(me.polygons)])
result = out`);
    expect(r).toEqual([
      [8, 12, 6],
      [64, 96, 34],
      [482, 992, 512],
      [576, 1152, 576],
      [33, 64, 33],
      [4, 4, 1]
    ]);
  });

  test('mathutils.noise gives Blender\'s functions with our own values', () => {
    const r = run(`import mathutils.noise as n
from mathutils import Vector
vals = [n.noise((i * 0.137, i * 0.291, i * 0.071)) for i in range(500)]
p = Vector((0.3, 0.7, 0.2))
d, pts = n.voronoi(p)
result = [min(vals) >= -1 and max(vals) <= 1 and max(vals) - min(vals) > 0.8, n.noise(p) == n.noise(p), n.noise((1, 2, 3)), d == sorted(d), len(pts), round(n.random_unit_vector().length, 6), isinstance(n.fractal(p, 1.0, 2.0, 4), float)]`);
    expect(r).toEqual([true, true, 0, true, 4, 1, true]);
  });

  test('mathutils.noise gives the same values from one version to the next, as floats', () => {
    const r = run(`import mathutils.noise as n
from math import nan
p = (1.3, -2.7, 40.1)
def tried(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {e}"
result = [
    [n.noise(p, noise_basis=b) for b in ("BLENDER", "PERLIN_ORIGINAL", "PERLIN_NEW", "VORONOI_F1", "VORONOI_F4", "VORONOI_CRACKLE", "CELLNOISE")],
    list(n.noise_vector(p)), n.turbulence(p, 3, True), list(n.turbulence_vector(p, 2, False)),
    n.fractal(p, 1, 2, 3.5), n.multi_fractal(p, 1, 2, 3), n.hetero_terrain(p, 1, 2, 3, 0.7), n.hybrid_multi_fractal(p, 1, 2, 3, 0.7, 1.8), n.ridged_multi_fractal(p, 1, 2, 3, 1.1, 2.3),
    n.variable_lacunarity(p, 0.4), n.voronoi(p, distance_metric="MANHATTAN")[0], n.cell(p), list(n.cell_vector(p)),
    type(n.noise((1, 2, 3))).__name__, tried(lambda: n.noise((nan, 0, 0))), tried(lambda: n.noise((1, 2))), tried(lambda: n.noise(p, noise_basis="NONE")),
]`);
    expect(r).toMatchInlineSnapshot(`
      [
        [
          0.3854153493033736,
          -0.10262198898416512,
          -0.4187480893812481,
          -0.21049755544538862,
          0.7640390897127547,
          0.9651280223286105,
          0.050980392156862786,
        ],
        [
          -0.16014741361141205,
          -0.3475567698478699,
          0.09143999963998795,
        ],
        0.25344129948277794,
        [
          -0.19268512725830078,
          -0.5016833543777466,
          0.07200607657432556,
        ],
        -0.07128275325557597,
        0.9470186602014697,
        0.9979442454687538,
        1.0558101870875403,
        1.6190627028180242,
        -0.03274979483058988,
        [
          0.6254901960784294,
          0.6764705882352977,
          1.0803921568627461,
          1.4803921568627456,
        ],
        0.050980392156862786,
        [
          0.5254902243614197,
          0.6117647290229797,
          0.1882352977991104,
        ],
        "float",
        "ValueError: noise(): no finite number comes of the position and the settings given",
        "ValueError: noise(): expected a 3D position, not 2 values",
        "ValueError: noise(): noise_basis must be one of BLENDER, PERLIN_ORIGINAL, PERLIN_NEW, VORONOI_F1, VORONOI_F2, VORONOI_F3, VORONOI_F4, VORONOI_F2F1, VORONOI_CRACKLE, CELLNOISE, not 'NONE'",
      ]
    `);
  });

  test('bmesh elements know what meets at them after edits', () => {
    const r = run(`import bpy, bmesh
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=1)
bm.faces.ensure_lookup_table()
top = bm.faces[5]
out = bmesh.ops.extrude_face_region(bm, geom=[top] + list(top.edges) + list(top.verts))
bmesh.ops.translate(bm, verts=[g for g in out['geom'] if isinstance(g, bmesh.types.BMVert)], vec=(0, 0, 0.1))
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[bm.faces[0], bm.faces[10]], context='FACES')
bm.verts.ensure_lookup_table()
bm.verts[3].co = bm.verts[2].co
bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=0.001)
faces, edges = list(bm.faces), list(bm.edges)
ends = lambda e: set(e.verts)
result = [len(bm.verts), len(edges), len(faces),
    all(set(v.link_faces) == {f for f in faces if v in f.verts} for v in bm.verts),
    all(list(v.link_edges) == [e for e in edges if v in e.verts] for v in bm.verts),
    all(set(e.link_faces) == {f for f in faces if any({f.verts[i - 1], v} == ends(e) for i, v in enumerate(f.verts))} for e in edges)]`);
    expect(r).toEqual([27, 45, 18, true, true, true]);
  });

  test('uv.smart_project lays every island in the unit square without overlap', () => {
    const r = run(`import bpy
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.uv.smart_project(island_margin=0.02)
bpy.ops.object.mode_set(mode='OBJECT')
me = bpy.context.active_object.data
uv = [tuple(d.uv) for d in me.uv_layers.active.data]
boxes = []
for poly in me.polygons:
    us = [uv[i] for i in poly.loop_indices]
    boxes.append((min(u for u, v in us), min(v for u, v in us), max(u for u, v in us), max(v for u, v in us)))
overlap = any(a[0] < b[2] - 1e-6 and b[0] < a[2] - 1e-6 and a[1] < b[3] - 1e-6 and b[1] < a[3] - 1e-6 for i, a in enumerate(boxes) for b in boxes[i + 1:])
area = sum((b[2] - b[0]) * (b[3] - b[1]) for b in boxes)
result = [all(0 <= c <= 1 for p in uv for c in p), overlap, area > 0.4]`);
    expect(r).toEqual([true, false, true]);
  });

  test('uv.smart_project packs a torus by the islands\' shapes: no two faces overlap, and over half the square is used', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_torus_add()
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.uv.smart_project()
bpy.ops.object.mode_set(mode='OBJECT')
me = bpy.context.active_object.data
uv = [tuple(d.uv) for d in me.uv_layers.active.data]
N = 256
seen = {}
overlap = 0
used = 0.0
for p in me.polygons:
    pts = [uv[i] for i in p.loop_indices]
    used += abs(sum(pts[i][0] * pts[i - 1][1] - pts[i - 1][0] * pts[i][1] for i in range(len(pts)))) / 2
    for t in range(1, len(pts) - 1):
        a, b, c = pts[0], pts[t], pts[t + 1]
        for y in range(int(min(a[1], b[1], c[1]) * N), int(max(a[1], b[1], c[1]) * N) + 1):
            for x in range(int(min(a[0], b[0], c[0]) * N), int(max(a[0], b[0], c[0]) * N) + 1):
                px, py = (x + 0.5) / N, (y + 0.5) / N
                d = [(q[0] - o[0]) * (py - o[1]) - (q[1] - o[1]) * (px - o[0]) for o, q in ((a, b), (b, c), (c, a))]
                if all(v > 1e-9 for v in d) or all(v < -1e-9 for v in d):
                    if seen.setdefault((x, y), p.index) != p.index:
                        overlap += 1
result = [overlap, used > 0.55, all(0 <= c <= 1 for q in uv for c in q)]`);
    expect(r).toEqual([0, true, true]);
  });

  test('bmesh.parts finds a side and its rim by name', () => {
    const r = run(`import bpy, bmesh
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
bmesh.ops.create_cone(bm, segments=8, radius1=0.5, radius2=0.5, depth=1, cap_ends=True)
top = bmesh.parts(bm, 'top')
result = [len(top), round(top[0].calc_center_median().z, 3), len(bmesh.parts(bm, 'top_rim')), len(bmesh.parts(bm, 'front'))]`);
    expect(r).toEqual([1, 1, 4, 1]);
  });

  test('export warns of shape problems and a Boolean that cuts nothing; a blender run ends with a summary', () => {
    const r = run(`import bpy, bmesh, io, contextlib, _bpy_rt
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0.98))
cube = bpy.context.active_object
bm = bmesh.new()
bm.from_mesh(cube.data)
bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
bm.to_mesh(cube.data)
bpy.ops.mesh.primitive_uv_sphere_add(location=(10, 0, 2))
cutter = bpy.context.active_object
bpy.ops.mesh.primitive_cube_add(location=(0, 5, 1))
m = bpy.context.active_object.modifiers.new('B', 'BOOLEAN')
m.object = cutter
bpy.ops.mesh.primitive_cube_add(size=3, location=(0, 0, 1.5))
m = bpy.context.active_object.modifiers.new('B', 'BOOLEAN')
m.object = cube
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    bpy.ops.export_scene.gltf(filepath='/tmp/w.glb', export_apply=True)
result = [buf.getvalue().splitlines(), _bpy_rt.call('scene_summary')]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      ['Warning: Cube sinks 0.02 below the ground (z = 0).', 'Warning: Cube: the faces point inward. bmesh.ops.recalc_face_normals or reverse_faces fixes them.', 'Warning: the Boolean on Cube.001 cuts nothing: the cutter does not reach the mesh.', "Warning: the Boolean on Cube.002 does not cut where the cutter's faces point inward. bmesh.ops.recalc_face_normals or reverse_faces turns them."],
      'Scene: 4 objects (Cube, Sphere, Cube.001, Cube.002); 530 faces, bounds (Z up) x -1.50..11.00 y -1.50..6.00 z -0.02..3.00; wrote /tmp/w.glb.'
    ]);
  });

  test('elements are numbered after a bmesh op, and an icosphere has the points of cut edges and its UVs', () => {
    const r = run(`import bpy, bmesh
bm = bmesh.new()
made = bm.verts.new((9, 9, 9))
before = made.index
bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
face = [v.index for v in list(bm.faces)[0].verts]
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=1)
me = bpy.context.object.data
result = [before, [v.index for v in bm.verts] == list(range(163)), face, len(bm.loops.layers.uv), [round(c, 4) for c in me.vertices[14].co], [round(c, 4) for c in me.uv_layers[0].data[1].uv]]`);
    expect(r).toEqual([-1, true, [1, 16, 15], 0, [-0.0776, -0.2389, -0.9679], [0.2045, 0.0394]]);
  });

  test('recalc_face_normals turns a valley down, and one far from the origin away from it, as Blender does', () => {
    const r = run(`import bpy, bmesh
def normal(z, h):
    bm = bmesh.new()
    v = [bm.verts.new(p) for p in ((-1, 0, z), (1, 0, z), (0, 1, z + h), (0, -1, z + h))]
    faces = [bm.faces.new((v[0], v[1], v[2])), bm.faces.new((v[1], v[0], v[3]))]
    bmesh.ops.recalc_face_normals(bm, faces=faces)
    bm.normal_update()
    return [round(f.normal.z, 2) for f in faces]
result = [normal(0, 0.5), normal(0, -0.5), normal(5, 0.5), normal(-5, 0.5)]`);
    expect(r).toEqual([[-0.89, -0.89], [0.89, 0.89], [0.89, 0.89], [-0.89, -0.89]]);
  });

  test('an edit mode operator that is not there names the bmesh.ops that does the same', () => {
    expect(() => run('import bpy\nbpy.ops.mesh.fill()')).toThrow('bmesh.ops.triangle_fill(bm, edges=');
    expect(() => run('import bpy\nbpy.ops.mesh.sort_elements()')).toThrow('Edit meshes with bmesh instead');
  });

  test('vertices moved and chosen at random are those Blender takes for the same seed', () => {
    const r = run(`import bpy, bmesh
def points(n):
    me = bpy.data.meshes.new('Points')
    me.from_pydata([(0, 0, 0)] * n, [], [])
    o = bpy.data.objects.new('Points', me)
    bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_mode(type='VERT')
    return bmesh.from_edit_mesh(me)
bm = points(2)
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.transform.vertex_random(offset=1, seed=0)
moved = [[round(c, 5) for c in v.co] for v in bm.verts]
bpy.ops.object.mode_set(mode='OBJECT')
bm = points(24)
bpy.ops.mesh.select_all(action='DESELECT')
bpy.ops.mesh.select_random(ratio=0.1, seed=1)
result = [moved, [v.index for v in bm.verts if v.select]]
bpy.ops.object.mode_set(mode='OBJECT')`);
    expect(r).toEqual([[[0.12165, 0.08422, 0.08538], [0.19182, -0.83833, 0.13458]], [3, 13]]);
  });

  test('a bevel ends beside its edge where another runs straight on from it, and takes the material of the face Blender does', () => {
    const r = run(`import bpy
me = bpy.data.meshes.new('Step')
top = [(0, 0, 1), (2, 0, 1), (2, -2, 1), (0, -2, 1), (4, 0, 1), (4, 2, 1), (0, 2, 1)]
rim = [0, 3, 2, 1, 4, 5, 6]
me.from_pydata(top + [(x, y, -1) for x, y, _ in top], [], [(0, 3, 2, 1), (6, 0, 1, 4, 5)] + [(rim[i], rim[i] + 7, rim[(i + 1) % 7] + 7, rim[(i + 1) % 7]) for i in range(7)] + [(13, 12, 11, 8, 9, 10, 7)])
o = bpy.data.objects.new('Step', me)
bpy.context.scene.collection.objects.link(o)
bpy.context.view_layer.objects.active = o
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_mode(type='EDGE')
bpy.ops.mesh.select_all(action='DESELECT')
bpy.ops.object.mode_set(mode='OBJECT')
for e in me.edges: e.select = set(e.vertices) == {0, 1}
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.bevel(offset=0.1, segments=1)
bpy.ops.object.mode_set(mode='OBJECT')
ends = sorted([round(c, 3) for c in v.co] for v in me.vertices if v.co.z > 0 and abs(v.co.y) < 0.2 and v.co.x < 3)
bpy.ops.mesh.primitive_cube_add()
cube = bpy.context.object
for i, p in enumerate(cube.data.polygons):
    cube.data.materials.append(bpy.data.materials.new('M'))
    p.material_index = i
b = cube.modifiers.new('Bevel', 'BEVEL')
bpy.ops.object.modifier_apply(modifier='Bevel')
result = [ends, [p.material_index for p in cube.data.polygons]]`);
    expect(r).toEqual([[[0, -0.1, 1], [0, 0, 0.9], [0, 0.1, 1], [2, -0.1, 1], [2, 0, 0.9], [2, 0.1, 1]], [0, 0, 0, 0, 2, 2, 1, 1, 0, 0, 0, 1, 1, 1, 2, 4, 5, 3, 3, 3, 4, 0, 3, 5, 1, 2]]);
  });

  test('a bevel of vertices cuts the corners of a path, and one where solids only touch is refused', () => {
    const r = run(`import bpy, bmesh
bm = bmesh.new()
vs = [bm.verts.new(c) for c in ((0, 0, 0), (1, 0, 0), (1, 1, 0))]
for a, b in zip(vs, vs[1:]): bm.edges.new((a, b))
bmesh.ops.bevel(bm, geom=[vs[1]], offset=0.25, segments=1, affect='VERTICES')
result = [sorted([round(c, 3) for c in v.co] for v in bm.verts), len(bm.edges)]
bm = bmesh.new()
for x in (0, 1): bmesh.ops.create_cube(bm, size=1, matrix=__import__('mathutils').Matrix.Translation((x, x, 0)))
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.001)
try: bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.1, affect='EDGES')
except NotImplementedError as e: result.append('three faces or more' in str(e))`);
    expect(r).toEqual([[[0, 0, 0], [0.75, 0, 0], [1, 0.25, 0], [1, 1, 0]], 3, true]);
  });

  test('what is set on mesh data in edit mode is told once as lost, and what a script reads or sets elsewhere is not', () => {
    const r = run(`import bpy, bmesh, io, contextlib
said = io.StringIO()
mode = lambda m: bpy.ops.object.mode_set(mode=m)
bpy.ops.wm.read_factory_settings()
with contextlib.redirect_stdout(said):
    me = bpy.context.object.data
    mode('EDIT')
    bpy.ops.mesh.select_all(action='DESELECT')
    bm = bmesh.from_edit_mesh(me)
    for v in bm.verts: v.co.z += 1
    bm.verts.ensure_lookup_table()
    bm.verts[0].select = True
    where = [v.co.x for v in me.vertices]
    mode('OBJECT')
    me.vertices[1].select = True
    me.vertices[1].co.x = 5
    quiet = said.getvalue()
    for _ in range(2):
        mode('EDIT')
        for p in me.polygons: p.select = False
        me.vertices[0].co.x = 9
        me.polygons[0].select = True
        mode('OBJECT')
result = [quiet, me.vertices[0].co.x, said.getvalue().splitlines()]`);
    expect(r).toEqual(['', 1, ['Warning: co and select set on the mesh data of "Cube" in edit mode are lost, as in Blender: edit mode works on a copy. Set them through bmesh.from_edit_mesh(mesh), or in object mode.']]);
  });

  test('the active face is one from the mesh to edit mode and back', () => {
    const r = run(`import bpy, bmesh
bpy.ops.mesh.primitive_cube_add()
me = bpy.context.object.data
me.polygons.active = 4
bpy.ops.object.mode_set(mode='EDIT')
bm = bmesh.from_edit_mesh(me)
result = [bm.faces.active.index]
bm.faces.ensure_lookup_table()
bm.faces.active = bm.faces[2]
bpy.ops.object.mode_set(mode='OBJECT')
result.append(me.polygons.active)`);
    expect(r).toEqual([4, 2]);
  });

  test('objects that share a mesh get their own, or take the materials of the active one', () => {
    const r = run(`import bpy
O = bpy.ops.object
O.select_all(action='DESELECT')
bpy.ops.mesh.primitive_plane_add()
a = bpy.context.object
b = a.copy()
bpy.context.scene.collection.objects.link(b)
b.select_set(True)
O.make_single_user(obdata=True)
red, blue = bpy.data.materials.new('Red'), bpy.data.materials.new('Blue')
a.data.materials.append(red)
O.make_links_data(type='MATERIAL')
result = [a.data == b.data, a.data.users, b.active_material.name]
red.user_remap(blue)
result += [a.active_material.name, red.users, blue.users]`);
    expect(r).toEqual([false, 1, 'Red', 'Blue', 0, 2]);
  });

  test('edit mode operators that dissolve, join, fill and cut what is selected, and number what they leave', () => {
    const r = run(`import bpy, bmesh
M = bpy.ops.mesh
def edited(kind, **kw):
    if bpy.context.mode != 'OBJECT': bpy.ops.object.mode_set(mode='OBJECT')
    getattr(M, f'primitive_{kind}_add')(**kw)
    bpy.ops.object.mode_set(mode='EDIT')
def counts():
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    assert [v.index for v in bm.verts] == list(range(len(bm.verts)))
    return [len(bm.verts), len(bm.edges), len(bm.faces)]
result = []
edited('grid', x_subdivisions=4, y_subdivisions=4); M.dissolve_limited(); result.append(counts())
edited('cube'); M.quads_convert_to_tris(); result.append(counts()); M.tris_convert_to_quads(); result.append(counts())
edited('cube'); M.merge(type='CENTER'); result.append(counts())
edited('circle', vertices=16); M.fill_grid(); result.append(counts())
edited('cylinder', vertices=8, end_fill_type='NOTHING')
bm = bmesh.from_edit_mesh(bpy.context.object.data)
M.select_mode(type='EDGE'); M.select_all(action='DESELECT')
for e in bm.edges: e.select_set(abs(e.verts[0].co.z - e.verts[1].co.z) > 1)
M.subdivide_edgering(number_cuts=3, interpolation='LINEAR', smoothness=0); result.append(counts())
bpy.ops.object.mode_set(mode='OBJECT')`);
    expect(r).toEqual([[4, 4, 1], [8, 18, 12], [8, 12, 6], [1, 0, 0], [25, 40, 16], [40, 72, 32]]);
  });

  test('bmesh.ops that make faces between edges: a bridge, a filled rim, a loop, and a mirrored half', () => {
    const r = run(`import bpy, bmesh, math
def ring(bm, n, z, r):
    v = [bm.verts.new((r * math.cos(6.28318530718 * i / n), r * math.sin(6.28318530718 * i / n), z)) for i in range(n)]
    return [bm.edges.new((v[i], v[(i + 1) % n])) for i in range(n)]
def shape(bm):
    bm.normal_update()
    return [len(bm.verts), len(bm.faces), sum(len(f.verts) == 3 for f in bm.faces), sum(e.is_boundary for e in bm.edges), sum(e.is_wire for e in bm.edges)]
bm = bmesh.new()
low, high = ring(bm, 12, 0, 1), ring(bm, 12, 1, 0.5)
result = [len(bmesh.ops.bridge_loops(bm, edges=low + high)["faces"])]
bmesh.ops.contextual_create(bm, geom=low)
bmesh.ops.grid_fill(bm, edges=high[:3] + high[6:9])
result += [shape(bm), round(bm.calc_volume(), 3)]
bm = bmesh.new()
bmesh.ops.bridge_loops(bm, edges=ring(bm, 12, 0, 1) + ring(bm, 5, 1, 0.5))
result.append(shape(bm))
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
bmesh.ops.translate(bm, verts=bm.verts, vec=(0.5, 0, 0))
bmesh.ops.symmetrize(bm, input=bm.verts[:] + bm.edges[:] + bm.faces[:], direction="X", dist=0.001)
result += [shape(bm), round(bm.calc_volume(), 3), bmesh.ops.smooth_vert(bm, verts=bm.verts, factor=0.5, use_axis_x=True)]`);
    expect(r).toEqual([12, [28, 22, 0, 0, 0], 1.75, [17, 17, 17, 17, 0], [12, 10, 0, 0, 0], 12, null]);
  });

  test('a cyclic beveled spline is a closed tube, also as a mesh made from the object', () => {
    const r = run(`import bpy
c = bpy.data.curves.new("Ring", "CURVE")
c.dimensions = "3D"
c.bevel_depth, c.bevel_resolution, c.use_fill_caps = 0.1, 0, True
s = c.splines.new("POLY")
s.points.add(3)
for p, co in zip(s.points, ((0, 0, 0), (2, 0, 0.3), (2, 2, 1), (0, 1.5, -0.4))):
    p.co = (*co, 1)
s.use_cyclic_u = True
me = bpy.data.meshes.new_from_object(bpy.data.objects.new("Ring", c))
result = [me.name, len(me.vertices), len(me.polygons), len(me.edges), [round(x, 3) for x in me.vertices[3].co]]`);
    expect(r).toEqual(['Ring', 16, 16, 32, [0.068, 0.073, 0.009]]);
  });

  test('a solid beveled all round has round corners: a box\'s are part of a sphere, others are as Blender\'s', () => {
    const r = run(`import bpy, bmesh
def corner(segments):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=4)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=1, segments=segments, affect="EDGES", profile=0.5)
    points = [v.co for v in bm.verts if min(v.co) > 0.9999]
    return [len(points), max(abs((p - type(p)((1, 1, 1))).length - 1) for p in points) < 1e-5, all(len(e.link_faces) == 2 for e in bm.edges)]
def prism(segments):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=5, radius1=1, radius2=1, depth=2)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.1, segments=segments, affect="EDGES", profile=0.5)
    near = [v.co for v in bm.verts if v.co.y > 0.8 and v.co.z > 0.8]
    return [len(bm.verts), [round(sum(p[i] for p in near), 2) for i in (1, 2)], all(len(e.link_faces) == 2 for e in bm.edges)]
result = [corner(2), corner(3), corner(4), corner(7), prism(3), prism(4)]`);
    expect(r).toEqual([[7, true, true], [12, true, true], [19, true, true], [48, true, true], [120, [11.21, 11.34], true], [190, [17.78, 17.99], true]]);
  });

  test('the UVs of a bevel come from the faces beside it, evened out where the map runs on', () => {
    const r = run(`import bpy, bmesh
from mathutils import Vector
def beveled(slope, joined, segments):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    uv = bm.loops.layers.uv.new("UVMap")
    for v in bm.verts:
        v.co.z += slope * v.co.x
    bm.normal_update()
    for f in bm.faces:
        side = joined and abs(f.normal.z) < 0.5
        for l in f.loops:
            x, y, z = l.vert.co
            l[uv].uv = (x + 2 * y if side else x + y / 2 + 9 * f.index, z)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.2, segments=segments, affect="EDGES", profile=0.5)
    def near(corners, place):
        f = min((f for f in bm.faces if len(f.verts) == corners), key=lambda f: (f.calc_center_median() - Vector(place)).length)
        return [[round(x, 2) for x in l[uv].uv] for l in sorted(f.loops, key=lambda l: (round(l.vert.co.z, 3), l.vert.co.x))]
    return [near(3, (1, 1, 1 + slope)), near(4, (1, 1, 0))]
result = [beveled(0, False, 1), beveled(0.5, False, 1), beveled(0.5, True, 1), beveled(0.5, True, 3)]`);
    expect(r).toEqual([
      [[[46.3, 1.0], [46.4, 1.0], [46.2, 1.0]], [[19.5, -0.8], [19.4, -0.8], [19.5, 0.8], [19.4, 0.8]]],
      [[[46.21, 1.36], [46.36, 1.48], [46.22, 1.41]], [[19.5, -0.38], [19.4, -0.3], [19.5, 1.18], [19.4, 1.3]]],
      [[[46.21, 1.36], [46.36, 1.48], [46.22, 1.41]], [[2.8, -0.38], [2.7, -0.3], [2.8, 1.18], [2.6, 1.3]]],
      [[[46.35, 1.43], [46.45, 1.5], [46.33, 1.44]], [[2.9, -0.44], [2.83, -0.42], [2.9, -0.34], [2.8, -0.31]]],
    ]);
  });

  test('a bevel on a sheet leaves its border edges and cuts the ends open, and its UVs stay in place at the end of an edge inside', () => {
    const r = run(`
import bpy, bmesh
def beveled(ends, **settings):
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, 0)) for y in range(4) for x in range(4)]
    uv = bm.loops.layers.uv.new("UVMap")
    for i in (0, 1, 2, 4, 5, 6, 8, 9, 10):
        for l in bm.faces.new((vs[i], vs[i + 1], vs[i + 5], vs[i + 4])).loops: l[uv].uv = l.vert.co.xy
    bm.verts.index_update()
    edges = [e for e in bm.edges if ends is None or {v.index for v in e.verts} in ends]
    bmesh.ops.bevel(bm, geom=edges, offset=0.25, affect="EDGES", profile=0.5, **settings)
    return [len(bm.verts), len(bm.faces), max((l[uv].uv - l.vert.co.xy).length for f in bm.faces for l in f.loops) < 1e-5]
def refused(**settings):
    try: beveled([{5, 9}, {5, 6}], **settings)
    except Exception as e: return str(e)[:60]
result = [beveled(None, segments=1), beveled([{0, 1}], segments=2), beveled([{5, 9}], segments=2), beveled([{1, 5}, {5, 9}, {9, 13}], segments=2), refused(offset_type="DEPTH")]`);
    expect(r).toEqual([[36, 25, true], [16, 9, true], [22, 15, true], [24, 15, true], expect.stringContaining('DEPTH')]);
  });

  test('the strips of a beveled rim share their points, also where an edge meets the rim, and its sharp edges stay sharp', () => {
    const r = run(`import bpy, bmesh
def rim(fan):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=fan, segments=7, radius1=1, radius2=1, depth=2)
    edges = [e for e in bm.edges if min(v.co.z for v in e.verts) > 0 and len([v for v in e.verts if v.co.length > 1.01]) == 2]
    edges[0].smooth = False
    bmesh.ops.bevel(bm, geom=edges, offset=0.1, segments=3, affect="EDGES", profile=0.5)
    return [len(edges), len(bm.verts), len(bm.faces), all(e.is_manifold for e in bm.edges), len([e for e in bm.edges if not e.smooth])]
result = [rim(False), rim(True)]`);
    expect(r).toEqual([[7, 35, 30, true, 2], [7, 37, 42, true, 2]]);
  });

  test('a Bevel too wide for the mesh is taken down to what fits, and its borders meet on the edges between', () => {
    const r = run(`import bpy
from math import radians
def beveled(**settings):
    m = bpy.context.object.modifiers.new("Bevel", "BEVEL")
    for k, v in settings.items():
        setattr(m, k, v)
    bpy.ops.object.modifier_apply(modifier=m.name)
    return bpy.context.object.data
bpy.ops.mesh.primitive_cube_add(size=2)
clamped = beveled(width=5, segments=1)
bpy.ops.mesh.primitive_cylinder_add(vertices=5, radius=1, depth=2, end_fill_type="TRIFAN")
fan = bpy.context.object.data
fan.vertices[0].co.x += 0.3
top = [v for v in beveled(width=0.1, segments=1, limit_method="ANGLE", angle_limit=radians(80)).vertices if v.co.z == -1]
result = [round(max(min(abs(c) for c in v.co) for v in clamped.vertices), 4), [round(v.co.xy.length, 3) for v in top]]`);
    expect(r).toEqual([0, [0.3, 0.885, 0.915, 0.904, 0.865, 0.853]]);
  });

  test('a beveled curve becomes Blender\'s tube: auto handles, rings turned with the least twist, caps', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
c = bpy.data.curves.new("C", 'CURVE')
c.dimensions = '3D'
c.bevel_depth = 0.1
c.bevel_resolution = 1
c.use_fill_caps = True
sp = c.splines.new('BEZIER')
sp.bezier_points.add(2)
for bp, p in zip(sp.bezier_points, [(0, 0, 0), (1, 0, 0.5), (2, 1, 0)]):
    bp.co = p
    bp.handle_left_type = bp.handle_right_type = 'AUTO'
sp.resolution_u = 2
o = bpy.data.objects.new("O", c)
bpy.context.collection.objects.link(o)
h = [round(x, 4) for x in sp.bezier_points[1].handle_left]
o.select_set(True)
bpy.context.view_layer.objects.active = o
bpy.ops.object.convert(target='MESH')
me = o.data
result = [h, o.type, len(me.vertices), [round(x, 4) for x in me.vertices[18].co], me.uv_layers.active.name]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([[0.5995, -0.171, 0.4708], 'MESH', 42, [0.4576, -0.0141, 0.3898], 'UVMap']);
  });

  test('a wrong argument name fails naming the one meant', () => {
    expect(() => run(`import bpy\nbpy.ops.mesh.primitive_cone_add(cap_ends=True)\nresult = 1`)).toThrow('Did you mean "end_fill_type"?');
    expect(() => run(`import bpy\nbpy.ops.export_scene.gltf(filepath='/tmp/w.glb', export_apply_modifiers=True)\nresult = 1`)).toThrow('Did you mean "export_apply"?');
  });

  test('a wrong argument fails before the operator acts, leaving the scene as it was', () => {
    const r = run(`import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
try:
    bpy.ops.mesh.primitive_cone_add(cap_ends=True)
except TypeError:
    out.append(len(bpy.data.objects))
bm = bmesh.new()
try:
    bmesh.ops.create_cube(bm, size=1, sise=2)
except TypeError as e:
    out.append(len(bm.verts))
    out.append('"size"' in str(e))
result = out`);
    expect(r).toEqual([0, 0, true]);
  });

  test('export warns of what the file will lack, and says nothing when all is well', () => {
    const r = run(`import bpy, io, contextlib
bpy.ops.wm.read_factory_settings(use_empty=True)
def export(**kw):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        bpy.ops.export_scene.gltf(filepath='/tmp/w.glb', **kw)
    return buf.getvalue().splitlines()
bpy.ops.mesh.primitive_cube_add()
bpy.context.active_object.data.materials.append(bpy.data.materials.new('M'))
bpy.context.active_object.modifiers.new('B', 'BEVEL')
bpy.ops.mesh.primitive_uv_sphere_add()
result = [export(), export(export_apply=True, export_materials='NONE')]
bpy.ops.wm.read_factory_settings()
result += [export(), export(export_cameras=True, export_lights=True)]
bpy.ops.wm.read_factory_settings(use_empty=True)
me = bpy.data.meshes.new('Plate')
me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0)], [], [(0, 1, 2)])
me.materials.append(None)
me.materials.append(bpy.data.materials.new('M'))
bpy.context.collection.objects.link(bpy.data.objects.new('Plate', me))
result.append(export())
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      ['Warning: the modifiers of Cube are not in the file. Pass export_apply=True to export them.', 'Warning: Sphere has no material and will show plain white.'],
      [],
      ['Warning: the camera Camera is not in the file. Pass export_cameras=True to export it.', 'Warning: the light Light is not in the file. Pass export_lights=True to export it.'],
      [],
      ['Warning: Plate: the faces use an empty material slot, not the slot that has a material. A Boolean gives a mesh without material an empty slot 0: append the material before it, or set data.materials[0].']
    ]);
  });

  test('Vector.to_track_quat matches Blender', () => {
    const r = run(`from mathutils import Vector\nv = Vector((1, 2, 3))\nresult = [list(v.to_track_quat('X', 'Y')), list(v.to_track_quat('X', 'Z')), list(v.to_track_quat('-X', 'Y'))]`);
    const want = [
      [0.37085, 0.70434, 0.06245, 0.60205],
      [0.76028, 0.23581, -0.38156, 0.46988],
      [0.06245, 0.60205, -0.37085, -0.70434]
    ];
    const got: unknown[] = Array.isArray(r) ? r : [];
    want.forEach((w, i) => {
      const q: unknown = got[i];
      expect(Array.isArray(q) && close(w, q.map(Number))).toBe(true);
    });
  });

  test('what is not supported fails at once, naming what to use', () => {
    const r = run(`import bpy
try:
    bpy.context.active_object.modifiers.new("D", "CLOTH")
    result = "no error"
except NotImplementedError as e:
    result = str(e)`);
    expect(r).toMatch(/CLOTH.*not supported/);
  });

  test('Remesh in BLOCKS makes steps of a shape, and leaves out its small parts', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=1, location=(3, 0, 0))
bpy.ops.mesh.primitive_cube_add(size=2)
o = bpy.context.object
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.join()
m = o.modifiers.new("", "REMESH")
m.mode, m.octree_depth = "BLOCKS", 4
def shape():
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    size = lambda k: round(max(v.co[k] for v in me.vertices) - min(v.co[k] for v in me.vertices), 3)
    return [len(me.vertices), len(me.polygons), size(0), size(2)]
large = shape()
m.use_remove_disconnected = False
result = [large, shape()]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([[296, 294, 2.188, 2.188], [364, 360, 4.688, 2.188]]);
  });

  test('Remesh fuses overlapping parts into one closed mesh of quads, one voxel apart as OpenVDB makes it', () => {
    const r = run(`import bpy, bmesh
from mathutils import Matrix
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1)
bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Translation((0.5, 0.5, 0.5)))
bpy.ops.wm.read_factory_settings()
bm.to_mesh(bpy.context.object.data)
def after(**settings):
    ob = bpy.context.object
    m = ob.modifiers.new("R", "REMESH")
    for k, v in settings.items():
        setattr(m, k, v)
    e = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    ob.modifiers.clear()
    faces = {}
    for p in e.polygons:
        for i, v in enumerate(p.vertices):
            k = tuple(sorted((v, p.vertices[i - 1])))
            faces[k] = faces.get(k, 0) + 1
    return [len(e.vertices), {len(p.vertices) for p in e.polygons} == {4}, set(faces.values()) == {2}, all(p.use_smooth for p in e.polygons), [round(c, 4) for v in list(e.vertices)[:2] for c in v.co]]
def error(**settings):
    try:
        after(**settings)
    except (NotImplementedError, RuntimeError) as e:
        bpy.context.object.modifiers.clear()
        return str(e)
result = [after(voxel_size=0.25), after(voxel_size=0.2, use_smooth_shade=True), after(voxel_size=0)[0], error(mode="SHARP", sharpness=0), error(adaptivity=0.1), error(voxel_size=0.0001)]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      [248, true, true, false, [-0.5, -0.5, -0.5, -0.5, -0.5, -0.375]],
      [314, true, true, true, [-0.4333, -0.4333, -0.4333, -0.45, -0.45, -0.3]],
      0,
      expect.stringMatching(/sharpness.*SMOOTH/),
      expect.stringMatching(/adaptivity.*larger voxel_size/),
      expect.stringMatching(/million/)
    ]);
  });

  test('voxel_remesh draws the new surface onto the old one and takes over what was on it, unless told not to', () => {
    const r = run(`import bpy
def cube(**settings):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.object
    me = o.data
    for name in "AB":
        me.materials.append(bpy.data.materials.new(name))
    for p in me.polygons:
        p.material_index = int(p.normal.z > 0.5)
    o.vertex_groups.new(name="Up").add([v.index for v in me.vertices if v.co.z > 0], 1, "REPLACE")
    paint = me.color_attributes.new("Paint", "BYTE_COLOR", "POINT")
    paint.data.foreach_set("color", [0.5, 0.25, 0, 1] * 8)
    me.remesh_voxel_size = 0.13
    for k, v in settings.items():
        setattr(me, k, v)
    done = bpy.ops.object.voxel_remesh()
    lifted = max(abs(max(abs(c) for c in v.co) - 0.5) for v in me.vertices)
    top = [p for p in me.polygons if p.material_index == 1]
    weights = [g.weight - (v.co.z + 0.5) for v in me.vertices for g in v.groups]
    return [list(done), round(lifted, 4), len(top) > 9 and all(p.normal.z > 0.5 for p in top), len(me.uv_layers), len({tuple(c.color) for c in paint_of(me)}), bool(weights) and max(map(abs, weights)) < 1e-4]
def paint_of(me):
    return me.color_attributes[0].data if me.color_attributes else []
def error(**settings):
    try:
        return cube(**settings)
    except (NotImplementedError, RuntimeError) as e:
        return str(e)
result = [cube(), cube(use_remesh_preserve_volume=False, use_remesh_preserve_attributes=False), error(remesh_voxel_size=0), error(remesh_voxel_adaptivity=0.1), error(use_remesh_fix_poles=True)]`);
    expect(r).toEqual([
      [['FINISHED'], 0, true, 1, 1, true],
      [['FINISHED'], expect.any(Number), false, 0, 0, false],
      'Error: Voxel remesher cannot run with a voxel size of 0.0',
      expect.stringMatching(/adaptivity.*larger remesh_voxel_size/),
      expect.stringMatching(/fix_poles/)
    ]);
  });

  test('the Skin modifier makes one closed surface around the edges, alike on both sides, and keeps its radii with the mesh', () => {
    const r = run(`import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
co = [(0, 0, 1), (0, 0, 1.3), (0, 0, 1.6), (0.5, 0, 1.3), (-0.5, 0, 1.3), (0.2, 0, 0.3), (-0.2, 0, 0.3)]
me = bpy.data.meshes.new("Figure")
me.from_pydata(co, [(0, 1), (1, 2), (1, 3), (1, 4), (0, 5), (0, 6)], [])
o = bpy.data.objects.new("Figure", me)
bpy.context.collection.objects.link(o)
o.modifiers.new("Skin", "SKIN")
for v in me.skin_vertices[0].data:
    v.radius = (0.1, 0.1)
def shape():
    bm = bmesh.new()
    bm.from_mesh(o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data)
    faces = {tuple(sorted(tuple(round(c, 3) + 0.0 for c in v.co) for v in f.verts)) for f in bm.faces}
    turned = {tuple(sorted((-x + 0.0, y, z) for x, y, z in f)) for f in faces}
    return [all(e.is_manifold for e in bm.edges), bm.calc_volume(signed=True) > 0.05, faces == turned]
def error(f):
    try:
        return f()
    except NotImplementedError as e:
        return str(e)
me.skin_vertices[0].data[0].use_root = False
no_root = error(shape)
me.skin_vertices[0].data[0].use_root = True
bpy.ops.wm.save_as_mainfile(filepath="/tmp/skin.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/skin.blend")
o = bpy.data.objects["Figure"]
me = o.data
radii = [round(x, 3) for v in me.skin_vertices[0].data for x in v.radius]
whole = shape()
o.modifiers.clear()
result = [set(radii) == {0.1}, whole, no_root, len(me.skin_vertices), error(bpy.ops.object.skin_root_mark)]`);
    expect(r).toEqual([true, [true, true, true], expect.stringMatching(/without a root.*use_root = True/), 0, expect.stringMatching(/skin_vertices/)]);
  });

  test('Displace moves vertices by a clouds texture, the same ones again from a saved file', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4)
o = bpy.context.object
m = o.modifiers.new("Lumps", "DISPLACE")
m.texture = bpy.data.textures.new("Clay", "CLOUDS")
m.texture.noise_scale = 0.6
m.strength = 0.2
def radii():
    ob = bpy.data.objects["Icosphere"]
    return [round(v.co.length, 4) for v in ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices]
before = radii()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/clouds.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/clouds.blend")
result = [min(before) > 0.88, max(before) < 1.12, max(before) - min(before) > 0.08, radii() == before, bpy.data.textures["Clay"].users]`);
    expect(r).toEqual([true, true, true, true, 1]);
  });

  test('a height image and a gradient with colors move vertices, and a curve drawn by hand says how a hook fades, all of them again from saved files', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
im = bpy.data.images.new("Height", 2, 1)
im.pixels = [0.2, 0.2, 0.2, 1, 0.8, 0.8, 0.8, 1]
im.pack()
def line(name, x):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(a, 0, 0) for a in (-0.5, 0, 0.5)], [(0, 1), (1, 2)], [])
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location.x = x
    return o
def displaced(name, x, kind):
    m = line(name, x).modifiers.new("D", "DISPLACE")
    m.texture = bpy.data.textures.new(name, kind)
    m.direction, m.mid_level = "Z", 0
    return m.texture
displaced("Image", 0, "IMAGE").image = im
t = displaced("Ramp", 2, "BLEND")
none = t.color_ramp
t.use_color_ramp = True
t.color_ramp.elements[0].color = (0.9, 0.9, 0.9, 1)
h = line("Hook", 4)
e = bpy.data.objects.new("Empty", None)
bpy.context.collection.objects.link(e)
e.location = (4, 0, 0)
m = h.modifiers.new("H", "HOOK")
m.falloff_radius = 1
m.vertex_indices_set([0, 1, 2])
m.object = e
m.falloff_type = "CURVE"
m.falloff_curve.curves[0].points[0].location = (0, 0.6)
m.falloff_curve.curves[0].points[1].location = (1, 0.6)
m.falloff_curve.update()
e.location.z = 1
def heights():
    dg = bpy.context.evaluated_depsgraph_get()
    return {o.name: [round(v.co.z, 2) for v in o.evaluated_get(dg).data.vertices] for o in bpy.data.objects if o.type == "MESH"}
before = heights()
same = []
for path in ("/tmp/tex.blend", "/tmp/tex.glb"):
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    same.append(heights() == before)
same.append([bpy.data.images["Height"].users, bpy.data.textures["Ramp"].color_ramp.elements[0].color[0] > 0.8])
result = [none, before, same]`);
    expect(r).toEqual([null, { Image: [0.2, 0.5, 0.8], Ramp: [0.92, 0.95, 0.98], Hook: [0.6, 1, 0.6] }, [true, true, [1, true]]]);
  });

  test('a mesh a Remesh was applied to saves as .blend: what was selected stayed on it as attributes, twice', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add()
o = bpy.context.object
o.modifiers.new("R", "REMESH").voxel_size = 0.5
bpy.ops.object.modifier_apply(modifier="R")
result = [[a.name for a in o.data.attributes if "select" in a.name], str(bpy.ops.wm.save_as_mainfile(filepath="/tmp/remeshed.blend"))]`);
    expect(r).toEqual([[], "{'FINISHED'}"]);
  });

  test("a group's thickness makes glass solid in the file, the same one again from a saved file", () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
g = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
g.interface.new_socket("Thickness", in_out="INPUT", socket_type="NodeSocketFloat")
n = bpy.data.materials.new("Glass").node_tree.nodes.new("ShaderNodeGroup")
n.node_tree = g
n.inputs["Thickness"].default_value = 0.25
bpy.data.materials["Glass"].use_fake_user = g.use_fake_user = True
bpy.ops.wm.save_as_mainfile(filepath="/tmp/glass.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/glass.blend")
g = bpy.data.node_groups["glTF Material Output"]
n = bpy.data.materials["Glass"].node_tree.nodes["Group"]
def error(f):
    try:
        f()
    except NotImplementedError as e:
        return str(e)
result = [n.node_tree == g, g.users, n.inputs["Thickness"].default_value, repr(g), isinstance(g, bpy.types.ShaderNodeTree), error(lambda: bpy.data.node_groups.new("G", "CompositorNodeTree"))]
bpy.data.node_groups.remove(g)
result.append([n.node_tree, len(n.inputs)])`);
    expect(r).toEqual([true, 2, 0.25, "bpy.data.node_groups['glTF Material Output']", true, expect.stringMatching(/glTF holds nothing of it/), [null, 0]]);
  });

  test('a group of nodes has nodes, links and sockets that go out, which what shows it has, and a saved file too', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
D = bpy.data
g = D.node_groups.new("Rough", "ShaderNodeTree")
face = g.interface
panel = face.new_panel("Fine", description="Small things", default_closed=True)
scale = face.new_socket("Scale", in_out="INPUT", socket_type="NodeSocketFloat", parent=panel)
scale.subtype, scale.min_value, scale.default_value = "FACTOR", 0.5, 2
face.new_socket("Tint", in_out="INPUT", socket_type="NodeSocketColor")
face.new_socket("Out", in_out="OUTPUT", socket_type="NodeSocketFloat")
start, noise, bend, end, box = [g.nodes.new(n) for n in ("NodeGroupInput", "ShaderNodeTexNoise", "NodeReroute", "NodeGroupOutput", "NodeFrame")]
box.location = (10, 20)
noise.location = (100, 100)
noise.parent = box
g.links.new(start.outputs["Scale"], noise.inputs["Scale"])
g.links.new(noise.outputs[0], bend.inputs[0])
g.links.new(bend.outputs[0], end.inputs["Out"]).is_muted = True
noise.mute = True
outer = D.node_groups.new("Outer", "ShaderNodeTree")
within = outer.nodes.new("ShaderNodeGroup")
within.node_tree = g
self_shown = g.nodes.new("ShaderNodeGroup")
self_shown.node_tree = outer
m = D.materials.new("M")
n = m.node_tree.nodes.new("ShaderNodeGroup")
n.node_tree = g
m.node_tree.links.new(n.outputs["Out"], m.node_tree.nodes["Principled BSDF"].inputs["Roughness"])
n.inputs["Scale"].default_value = 7
D.materials["M"].use_fake_user = outer.use_fake_user = True
def said():
    g, m = D.node_groups["Rough"], D.materials["M"]
    n = m.node_tree.nodes["Group"]
    noise = g.nodes["Noise Texture"]
    s = g.interface.items_tree["Scale"]
    return [
        [(i.name, i.item_type, i.index, i.position, i.parent.name if i.parent else None) for i in g.interface.items_tree],
        [s.identifier, s.default_value, s.min_value, s.subtype, s.bl_socket_idname, s.in_out, g.interface.items_tree["Fine"].default_closed],
        [(x.name, x.bl_idname) for x in g.nodes["Group Input"].outputs], [(x.name, x.bl_idname) for x in g.nodes["Group Output"].inputs],
        [(l.from_node.name, l.from_socket.name, l.to_node.name, l.to_socket.name, l.is_muted) for l in g.links],
        [noise.parent.name, list(noise.location), noise.mute, g.nodes["Reroute"].socket_idname, g.nodes["Group"].node_tree],
        [n.inputs["Scale"].default_value, [l.from_socket.name for l in m.node_tree.links], g.users],
    ]
before = said()
result = [before]
for kind in ("glb", "blend"):
    bpy.ops.wm.save_as_mainfile(filepath=f"/tmp/groups.{kind}")
    bpy.ops.wm.open_mainfile(filepath=f"/tmp/groups.{kind}")
    result.append(said() == before)
g = D.node_groups["Rough"]
g.interface.remove(g.interface.items_tree["Out"])
g.interface.remove(g.interface.items_tree["Fine"])
result.append([[i.name for i in g.interface.items_tree], len(g.links), len(D.materials["M"].node_tree.links), len(D.materials["M"].node_tree.nodes["Group"].outputs)])`);
    expect(r).toEqual([[
      [['Out', 'SOCKET', 0, 0, null], ['Tint', 'SOCKET', 1, 1, null], ['Fine', 'PANEL', 2, 2, null], ['Scale', 'SOCKET', 3, 0, 'Fine']],
      ['Socket_1', 2, 0.5, 'FACTOR', 'NodeSocketFloatFactor', 'INPUT', true],
      [['Tint', 'NodeSocketColor'], ['Scale', 'NodeSocketFloatFactor'], ['', 'NodeSocketVirtual']], [['Out', 'NodeSocketFloat'], ['', 'NodeSocketVirtual']],
      [['Group Input', 'Scale', 'Noise Texture', 'Scale', false], ['Noise Texture', 'Factor', 'Reroute', 'Input', false], ['Reroute', 'Output', 'Group Output', 'Out', true]],
      ['Frame', [90, 80], true, 'NodeSocketFloat', null],
      [7, ['BSDF', 'Out'], 2]
    ], true, true, [['Tint', 'Scale'], 2, 1, 0]]);
  });

  test("a node's items, zones and menus fail in Blender's words, and a saved file keeps the zone", () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
g = bpy.data.node_groups.new("G", "GeometryNodeTree")
g.use_fake_user = True
start, other, end, closing, capture, pick, menu, bundle, text, value, chosen = [g.nodes.new(t) for t in ("GeometryNodeRepeatInput", "GeometryNodeRepeatInput", "GeometryNodeRepeatOutput", "NodeClosureOutput", "GeometryNodeCaptureAttribute", "GeometryNodeIndexSwitch", "GeometryNodeMenuSwitch", "NodeCombineBundle", "FunctionNodeFormatString", "ShaderNodeValue", "FunctionNodeInputMenu")]
def error(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {e}"
def put(o, k, v):
    return error(lambda: setattr(o, k, v))
paired = [start.paired_output, start.pair_with_output(output_node=end), start.paired_output == end]
pick.data_type = "MENU"
said = [
    error(lambda: other.pair_with_output(end)), error(lambda: other.pair_with_output(closing)), error(lambda: other.pair_with_output(None)), error(lambda: capture.repeat_items),
    error(lambda: end.repeat_items.new("SHADER", "a")), error(lambda: end.repeat_items.remove(capture.capture_items.new("INT", "kept"))),
    put(menu.inputs["Menu"], "default_value", "C"), put(pick.inputs[1], "default_value", "A"), put(chosen, "value", "A"),
]
end.repeat_items.new(name="Height", socket_type="FLOAT")
start.inputs["Height"].default_value = 3
made = g.links.new(value.outputs[0], bundle.inputs[-1], handle_dynamic_sockets=True)
made = [made.to_socket.name, made.is_valid, g.links.new(menu.outputs[0], text.inputs[-1], handle_dynamic_sockets=True), g.links.new(value.outputs[0], text.inputs[-1]).is_valid]
made += [g.links.new(value.outputs[0], text.inputs[-1], handle_dynamic_sockets=True).to_socket.name for _ in range(2)]
g.links.new(pick.outputs[0], menu.inputs["Menu"])
g.links.new(chosen.outputs[0], pick.inputs[1])
menus = [chosen.value, pick.inputs[2].default_value]
menu.inputs["Menu"].default_value = "B"
menu.enum_items["B"].name = "Second"
menus += [menu.inputs["Menu"].default_value, menu.enum_items.remove(menu.enum_items[1]), menu.inputs["Menu"].default_value]
turn = g.nodes.new("FunctionNodeInputRotation")
turn.rotation_euler = (0, 0, 1)
known = [turn.rotation_euler[:], isinstance(turn, bpy.types.FunctionNodeInputRotation), isinstance(menu, bpy.types.FunctionNodeInputRotation), [i.identifier for i in bpy.types.ShaderNodeMix.bl_rna.properties["factor_mode"].enum_items], turn.id_data == g, start.inputs[0].id_data == g]
end.name = "End"
bpy.ops.wm.save_as_mainfile(filepath="/tmp/zone.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/zone.blend")
g = bpy.data.node_groups["G"]
start, end, chosen_again = g.nodes["Repeat Input"], g.nodes["End"], g.nodes["Menu"]
again = [chosen_again.value, start.paired_output == end, [(i.name, i.socket_type) for i in end.repeat_items], start.inputs["Item_1"].default_value]
g.nodes.remove(end)
again += [start.paired_output, [s.name for s in start.inputs]]
result = [paired, said, made, menus, known, again]`);
    expect(r).toEqual([
      [null, true, true],
      [
        'RuntimeError: Error: The output node Repeat Output is already paired with Repeat Input',
        'RuntimeError: Error: Cannot pair zone input node Repeat Input.001 with Closure Output because it does not have the same zone type',
        'TypeError: GeometryNodeRepeatInput.pair_with_output(): error with argument 1, "output_node" -  Function.output_node expected a NodeInternal type, not NoneType',
        "AttributeError: 'GeometryNodeCaptureAttribute' object has no attribute 'repeat_items'",
        'RuntimeError: Error: Unable to create item with this socket type',
        'RuntimeError: Error: Unable to locate item in node',
        `TypeError: bpy_struct: item.attr = val: enum "C" not found in ('A', 'B')`,
        'TypeError: bpy_struct: item.attr = val: enum "A" not found in ()',
        'TypeError: bpy_struct: item.attr = val: enum "A" not found in ()'
      ],
      ['Value', true, null, false, 'v', 'w'],
      ['A', 'A', 'Second', null, ''],
      [[0, 0, 1], true, false, ['UNIFORM', 'NON_UNIFORM'], true, true],
      ['A', true, [['Geometry', 'GEOMETRY'], ['Height', 'FLOAT']], 3, null, ['Iterations', '']]
    ]);
  });

  test('a menu keeps its choice by number: renamed, moved, removed, or led to two switches', () => {
    const r = run(`import bpy
g = bpy.data.node_groups.new("G", "GeometryNodeTree")
g.interface.new_socket("Menu", in_out="INPUT", socket_type="NodeSocketMenu")
for kind, name in (("NodeGroupInput", "Given"), ("FunctionNodeInputMenu", "Chosen"), ("GeometryNodeMenuSwitch", "One"), ("GeometryNodeMenuSwitch", "Two")):
    g.nodes.new(kind).name = name
items = lambda: g.nodes["One"].enum_items
face = lambda: g.interface.items_tree["Menu"]
def link(a, b):
    g.links.new(g.nodes[a].outputs[0], g.nodes[b].inputs["Menu"])
def modifier(name):
    o = bpy.data.objects.new(name, bpy.data.meshes.new(name))
    o.modifiers.new("GN", "NODES").node_group = g
def names(*objects):
    return [face().default_value] + [bpy.data.objects[o].modifiers[0].properties.inputs.Socket_0.value for o in objects]
def error(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {e}"
unled = [face().default_value, g.nodes["Chosen"].value]
link("Given", "One")
face().default_value = "B"
modifier("First")
seen = [names("First")]
items()["B"].name = "Second"
items().move(1, 0)
face().default_value = "A"
seen.append(names("First"))
items().remove(items()["Second"])
items().new("Second")
seen.append(names("First"))
items().remove(items()["A"])
modifier("New")
seen.append(names("First", "New"))
link("Chosen", "One")
g.nodes["Chosen"].value = "Second"
link("Chosen", "Two")
both = [g.nodes["Chosen"].value, error(lambda: setattr(g.nodes["Chosen"], "value", "B"))]
g.links.remove(next(l for l in g.links if l.to_node.name == "Two"))
result = [unled, seen, both, g.nodes["Chosen"].value]`);
    expect(r).toEqual([
      ['', ''],
      [['B', 'B'], ['A', 'Second'], ['A', ''], ['', '', 'Second']],
      ['', 'TypeError: bpy_struct: item.attr = val: enum "B" not found in ()'],
      'Second'
    ]);
  });

  test('holes_fill closes each hole of up to so many sides, as the faces beside it run and look', () => {
    const r = run(`import bpy, bmesh
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
for f in bm.faces:
    f.material_index = 3
    f.smooth = True
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z > 0.5], context="FACES")
def fill(**kw):
    return [[[v.index for v in f.verts], f.material_index, f.smooth, round(f.normal.z)] for f in bmesh.ops.holes_fill(bm, edges=bm.edges, **kw)["faces"]]
result = [fill(sides=3), fill(), fill(), len(bm.faces)]`);
    expect(r).toEqual([[], [[[1, 5, 7, 3], 3, true, 1]], [], 6]);
  });

  test('Object.ray_cast meets the mesh as it is shown and as it is now, in the object\'s own space', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=2, location=(9, 9, 9))
o = bpy.context.object
def cast(*a, **kw):
    hit, where, normal, face = o.ray_cast(*a, **kw)
    return [hit, list(where), list(normal), face]
def error(f):
    try:
        f()
    except (TypeError, RuntimeError) as e:
        return str(e)
down = ((0.5, 0.25, 5), (0, 0, -2))
result = [cast(*down), cast(*down, distance=3.5), cast((0.5, 0.25, 0), (0, 0, 1))]
o.data.vertices[0].co.z -= 1
for v in o.data.vertices: v.co.z += 1
result.append(cast(*down)[1])
o.modifiers.new("Array", "ARRAY").relative_offset_displace = (0, 0, 1)
result += [cast(*down)[1][2] > 3, error(lambda: o.ray_cast((0, 0, 1))), error(lambda: bpy.data.objects.new("New", o.data).ray_cast(*down))]`);
    expect(r).toEqual([
      [true, [0.5, 0.25, 1], [0, 0, 1], 5], [false, [0, 0, 0], [0, 0, 0], -1], [true, [0.5, 0.25, 1], [0, 0, 1], 5], [0.5, 0.25, 2], true,
      'Object.ray_cast(): required parameter "direction" not specified', "Error: Object 'New' has no evaluated mesh data"
    ]);
  });

  test('a whole float comes back as a float, in custom properties of an opened file too', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
bpy.ops.mesh.primitive_cube_add(size=2)
o = bpy.context.object
o.name = "Box"
o["one"] = 1.0
o["count"] = 1
o["sizes"] = [1.0, 2.5]
o["both"] = {"a": 2.0, "b": 2}
o.keyframe_insert("location", frame=1)
bpy.ops.wm.save_as_mainfile(filepath="/tmp/whole.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/whole.blend")
o = bpy.data.objects["Box"]
co = [0] * 24
o.data.vertices.foreach_get("co", co)
result = str([o["one"], o["count"], o["sizes"].to_list(), o["both"].to_dict(), bpy.data.lights["Light"].energy, o.data.polygons[0].area, co[0], o.data.polygons[0].index, bpy.context.scene.frame_start, bpy.context.scene.frame_float])`);
    expect(r).toBe("[1.0, 1, [1.0, 2.5], {'a': 2.0, 'b': 2}, 1000.0, 4.0, -1.0, 0, 1, 1.0]");
  });

  test('Decimate leaves a closed surface with the share of triangles asked for', () => {
    const r = run(`import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_uv_sphere_add()
o = bpy.context.object
m = o.modifiers.new("Decimate", "DECIMATE")
def shape(ratio):
    m.ratio = ratio
    bm = bmesh.new()
    bm.from_mesh(o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data)
    return [sum(len(f.verts) - 2 for f in bm.faces), all(e.is_manifold for e in bm.edges), round(bm.calc_volume(), 1)]
result = [shape(1), shape(0.5), shape(0.1)]
m.decimate_type = "UNSUBDIV"
m.iterations = 2
result.append(shape(1))`);
    expect(r).toEqual([[960, true, 4.1], [480, true, 4.1], [96, true, 3.9], [256, true, 3.9]]);
  });

  test('a crease holds an edge or a vertex as it is under Subdivision Surface, goes with copies of the edge, and is kept in the main file', () => {
    const r = run(`import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add()
o = bpy.context.object
me = o.data
result = [me.edge_creases]
bm = bmesh.new()
bm.from_mesh(me)
layer = bm.edges.layers.float.new("crease_edge")
for e in bm.edges:
    e[layer] = 1 if all(v.co.z > 0 for v in e.verts) else 0
bm.to_mesh(me)
me.vertex_creases_ensure().data[0].value = 1
m = o.modifiers.new("S", "SUBSURF")
def shape():
    r = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    return [round(max(v.co.z for v in r.vertices), 3), round(min(v.co.z for v in r.vertices), 3), r.edge_creases and sum(d.value for d in r.edge_creases.data)]
result.append(shape())
bpy.ops.wm.save_mainfile(filepath="a.gltf")
bpy.ops.wm.open_mainfile(filepath="a.gltf")
o = bpy.data.objects["Cube"]
result.append(shape())
o.data.edge_creases_remove()
o.data.vertex_creases_remove()
result.append(shape())`);
    expect(r).toEqual([null, [1, -1, 8], [1, -1, 8], [0.84, -0.84, null]]);
  });

  test('Shrinkwrap moves vertices onto another object, and leaves them where there is nothing to move onto', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add()
target = bpy.context.object
bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 0, 3))
o = bpy.context.object
m = o.modifiers.new("S", "SHRINKWRAP")
def heights():
    r = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    return sorted({round(v.co.z + 3, 3) for v in r.vertices})
result = [heights()]
m.target = target
result.append(heights())
m.offset = 0.25
result.append(heights())
m.wrap_method = "PROJECT"
result.append(heights())
m.use_negative_direction = True
result.append(heights())
m.project_limit = 1
result.append(heights())
m.subsurf_levels = 2
result.append(heights())`);
    expect(r).toEqual([[3], [1], [1.25], [3], [1.25], [3], [3]]);
  });

  test('metaballs of one family melt into the mesh of the first, which the main file shows and converting makes, and an export says they are not in it', () => {
    const r = run(`import bpy, contextlib, io, json
bpy.ops.wm.read_factory_settings(use_empty=True)
for x in (0, 1):
    bpy.ops.object.metaball_add(radius=1, location=(x, 0, 0))
first, second = bpy.data.objects
second.data.resolution = 0.2
def shape(o):
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    n = len(e.to_mesh().vertices)
    e.to_mesh_clear()
    return [n, [round(x, 2) for x in o.dimensions]]
result = [round(first.data.resolution, 2), shape(first), shape(second), len(first.to_mesh().vertices)]
said = io.StringIO()
with contextlib.redirect_stdout(said):
    bpy.ops.export_scene.gltf(filepath="a.glb")
result.append("Mball, Mball.001 are not in the file" in said.getvalue())
bpy.ops.wm.save_mainfile(filepath="a.gltf")
result.append([[n["name"], "mesh" in n] for n in json.load(open("a.gltf"))["nodes"]])
bpy.ops.wm.open_mainfile(filepath="a.gltf")
first, second = bpy.data.objects
result.append(shape(first))
second.data.elements[0].use_negative = True
result.append(shape(first))
second.select_set(True)
bpy.context.view_layer.objects.active = second
bpy.ops.object.convert(target="MESH")
result.append([[o.name, o.type, len(o.data.vertices)] for o in bpy.data.objects])`);
    const both = [256, [2.12, 1.12, 1.12]];
    expect(r).toEqual([0.2, both, [0, [0, 0, 0]], 0, true, [['Mball', true], ['Mball.001', false]], both, [136, [0.96, 1.12, 1.12]], [['Mball.002', 'MESH', 136]]]);
  });

  test('a vertex group says how much a modifier moves each vertex, and a name no group has leaves it whole', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add()
o = bpy.context.object
o.vertex_groups.new(name="G").add([1], 0.25, "REPLACE")
o.vertex_groups["G"].add([2], 1, "REPLACE")
result = []
for kind, settings in (("DISPLACE", {"strength": 2}), ("SOLIDIFY", {"thickness": 1, "offset": 1, "thickness_vertex_group": 0.5})):
    for group, invert in (("G", False), ("G", True), ("None", True)):
        m = o.modifiers.new("M", kind)
        for k, v in {**settings, "vertex_group": group, "invert_vertex_group": invert}.items():
            setattr(m, k, v)
        me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        result.append([round(v.co.z, 3) for v in me.vertices][:4])
        o.modifiers.remove(m)`);
    expect(r).toEqual([[0, 0.25, 1, 0], [1, 0.75, 0, 1], [1, 1, 1, 1], [0.5, 0.625, 1, 0.5], [1, 0.875, 0.5, 1], [1, 1, 1, 1]]);
  });

  test('a vertex group says which vertices weld, which edges bevel and which part a Decimate leaves alone', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
def made(kind, weights, **settings):
    o = bpy.context.object
    o.vertex_groups.clear()
    g = o.vertex_groups.new(name="G")
    for i, w in weights.items():
        g.add([i], w, "REPLACE")
    o.modifiers.clear()
    m = o.modifiers.new("M", kind)
    for k, v in {"vertex_group": "G", **settings}.items():
        setattr(m, k, v)
    return o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
bpy.ops.mesh.primitive_plane_add()
me = made("WELD", {0: 1, 1: 0.5}, merge_threshold=2.5)
result = [[(v.co[:], [g.weight for g in v.groups]) for v in me.vertices]]
bpy.ops.mesh.primitive_cube_add()
result += [len(made("BEVEL", {0: 1, 1: w}, limit_method="VGROUP").polygons) for w in (0.5, 0.49)]
bpy.ops.mesh.primitive_grid_add(x_subdivisions=8, y_subdivisions=8)
left = {v.index: 1 for v in bpy.context.object.data.vertices if v.co.x < 0}
me = made("DECIMATE", left, ratio=0.6)
result.append(sum(v.co.x >= 0 for v in me.vertices))`);
    expect(r).toEqual([[[[0, -1, 0], [0.75]], [[-1, 1, 0], []], [[1, 1, 0], []]], 7, 6, 45]);
  });

  test('shade_auto_smooth leaves a modifier that marks the edges, last on the stack, saved with the file and changed by the next call', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cylinder_add(vertices=24)
o = bpy.context.object
def sharp():
    ob = bpy.data.objects["Cylinder"]
    e = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    return [[m.name for m in ob.modifiers], sum(x.use_edge_sharp for x in e.edges), all(p.use_smooth for p in e.polygons)]
def error(f):
    try:
        f()
    except (NotImplementedError, RuntimeError) as e:
        return str(e)
bpy.ops.object.shade_auto_smooth()
o.modifiers.new("Array", "ARRAY")
first = sharp()
bpy.ops.object.shade_auto_smooth(angle=0.1)
bpy.ops.wm.save_as_mainfile(filepath="/tmp/auto.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/auto.blend")
m = bpy.data.objects["Cylinder"].modifiers[1]
result = [first, sharp(), error(lambda: m.properties), (lambda ms: [ms.new("G", "NODES").node_group, [x.name for x in ms], ms.remove(ms["G"])])(bpy.data.objects["Cylinder"].modifiers), bpy.ops.object.shade_flat() and sharp()]
bpy.ops.object.mode_set(mode="EDIT")
result.append(error(bpy.ops.object.shade_smooth))
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      [['Array', 'Smooth by Angle'], 96, true],
      [['Array', 'Smooth by Angle'], 144, true],
      expect.stringMatching(/shade_auto_smooth\(angle/),
      [null, ['Array', 'G', 'Smooth by Angle'], null],
      [['Array'], 0, false],
      'Operator bpy.ops.object.shade_smooth.poll() failed, context is incorrect'
    ]);
  });

  test('geometry nodes on a modifier scatter instances, which the glTF file has as nodes that share a mesh', () => {
    const r = run(`import bpy, json
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add(size=10)
ob = bpy.context.object
g = bpy.data.node_groups.new("Scatter", "GeometryNodeTree")
g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
density = g.interface.new_socket("Density", in_out="INPUT", socket_type="NodeSocketFloat")
density.default_value = 1.0
gin, gout = g.nodes.new("NodeGroupInput"), g.nodes.new("NodeGroupOutput")
scatter = g.nodes.new("GeometryNodeDistributePointsOnFaces")
cone = g.nodes.new("GeometryNodeMeshCone")
cone.inputs["Vertices"].default_value = 8
size = g.nodes.new("FunctionNodeRandomValue")
size.data_type = "FLOAT_VECTOR"
inst = g.nodes.new("GeometryNodeInstanceOnPoints")
join = g.nodes.new("GeometryNodeJoinGeometry")
link = g.links.new
link(gin.outputs["Geometry"], scatter.inputs["Mesh"])
link(gin.outputs["Density"], scatter.inputs["Density"])
link(scatter.outputs["Points"], inst.inputs["Points"])
link(cone.outputs["Mesh"], inst.inputs["Instance"])
link(size.outputs["Value"], inst.inputs["Scale"])
link(gin.outputs["Geometry"], join.inputs[0])
link(inst.outputs["Instances"], join.inputs[0])
link(join.outputs[0], gout.inputs[0])
mod = ob.modifiers.new("Scatter", "NODES")
mod.node_group = g
def shown():
    bpy.ops.export_scene.gltf(filepath="a.gltf", export_format="GLTF_SEPARATE", export_apply=True)
    d = json.load(open("a.gltf"))
    return [len(d["nodes"]), len(d["meshes"]), len(d["nodes"][0].get("children", [])), sorted(set(n["mesh"] for n in d["nodes"]))]
result = [mod.type, mod.node_group.name, size.outputs["Value"].type, len(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh().vertices), shown()]
value = mod.properties.inputs.Socket_2
result.append([value.value, value.type, value.name])
value.value = 0.5
result.append(shown())
for what in ('mod["Socket_2"] = 2.0', 'mod["Socket_2"]', 'mod.properties.inputs.Socket_9', 'value.value = "a"'):
    try:
        exec(what)
    except Exception as e:
        result.append([type(e).__name__, str(e)])
realize = g.nodes.new("GeometryNodeRealizeInstances")
link(join.outputs[0], realize.inputs[0])
link(realize.outputs[0], gout.inputs[0])
result.append(shown())
size.inputs["Max"].default_value = (2, 2, 2)
size.data_type = "FLOAT"
result.append(size.inputs["Max"].default_value)
# An input read from an attribute lifts each corner by its own height, and an output is kept as an attribute of the faces
lift = bpy.data.node_groups.new("Lift", "GeometryNodeTree")
for name, io, kind in (("Geometry", "INPUT", "Geometry"), ("Geometry", "OUTPUT", "Geometry"), ("Height", "INPUT", "Float"), ("Moved", "OUTPUT", "Vector")):
    lift.interface.new_socket(name, in_out=io, socket_type="NodeSocket" + kind)
lift.interface.items_tree["Moved"].attribute_domain = "FACE"
lin, lout, move, up = [lift.nodes.new(t) for t in ("NodeGroupInput", "NodeGroupOutput", "GeometryNodeSetPosition", "ShaderNodeCombineXYZ")]
for a, b in ((lin.outputs["Geometry"], move.inputs["Geometry"]), (lin.outputs["Height"], up.inputs["Z"]), (up.outputs[0], move.inputs["Offset"]), (move.outputs[0], lout.inputs["Geometry"]), (up.outputs[0], lout.inputs["Moved"])):
    lift.links.new(a, b)
bpy.ops.mesh.primitive_plane_add()
hill = bpy.context.object
for i, x in enumerate(hill.data.attributes.new("h", "FLOAT", "POINT").data):
    x.value = i + 1
lifted = hill.modifiers.new("Lift", "NODES")
lifted.node_group = lift
lifted.properties.inputs.Socket_2.type = "ATTRIBUTE"
lifted.properties.inputs.Socket_2.attribute_name = "h"
lifted.properties.outputs.Socket_3.attribute_name = "moved"
me = hill.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
result.append([[v.co.z for v in me.vertices], [list(x.vector) for x in me.attributes["moved"].data], lifted.properties.inputs.Socket_2.type])
# A bare curve comes to its nodes as a curve, a text as its mesh
tube = bpy.data.node_groups.new("Tube", "GeometryNodeTree")
tube.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
tube.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
tin, tout, sweep, profile = [tube.nodes.new(t) for t in ("NodeGroupInput", "NodeGroupOutput", "GeometryNodeCurveToMesh", "GeometryNodeCurvePrimitiveCircle")]
profile.inputs["Resolution"].default_value = 8
profile.inputs["Radius"].default_value = 0.1
for a, b in ((tin.outputs[0], sweep.inputs["Curve"]), (profile.outputs["Curve"], sweep.inputs["Profile Curve"]), (sweep.outputs[0], tout.inputs[0])):
    tube.links.new(a, b)
bpy.ops.curve.primitive_bezier_circle_add()
ring = bpy.context.object
ring.modifiers.new("Tube", "NODES").node_group = tube
bpy.ops.object.text_add()
word = bpy.context.object
raised = word.modifiers.new("Lift", "NODES")
raised.node_group = lift
raised.properties.inputs.Socket_2.value = 1.0
def made(o):
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    return [len(me.polygons), min(v.co.z for v in me.vertices)]
result.append([made(ring)[0], made(word)[1], len(word.to_mesh().polygons) == made(word)[0]])
bpy.context.view_layer.objects.active = ob
bpy.ops.node.new_geometry_nodes_modifier()
new = ob.modifiers[-1]
result.append([new.name, new.node_group.name, new.node_group.is_modifier, [n.name for n in new.node_group.nodes], [s.identifier for s in new.node_group.interface.items_tree], len(ob.modifiers)])`);
    expect(r).toEqual([
      'NODES', 'Scatter', 'VECTOR', 4, [101, 2, 100, [0, 1]],
      [1, 'VALUE', 'Density'],
      [51, 2, 50, [0, 1]],
      ['TypeError', 'bpy_struct[key] = val: id properties not supported for this type: the inputs of a Geometry Nodes modifier are modifier.properties.inputs.Socket_2.value'],
      ['TypeError', "this type doesn't support IDProperties: the inputs of a Geometry Nodes modifier are modifier.properties.inputs.Socket_2.value"],
      ['AttributeError', "'GeometryNodesInterfaceInputs' object has no attribute 'Socket_9'"],
      ['TypeError', 'bpy_struct: item.attr = val: Socket_2.value expected a float type, not str'],
      [1, 1, 0, [0]],
      1,
      [[1, 2, 3, 4], [[0, 0, 2.5]], 'ATTRIBUTE'],
      [384, 1, true],
      ['GeometryNodes', 'Geometry Nodes', true, ['Group Input', 'Group Output'], ['Socket_1', 'Socket_0'], 2]
    ]);
  });

  test('what a modifier gives its nodes reads as its type, and moves as it: a whole number from one to the next', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
g = bpy.data.node_groups.new("G", "GeometryNodeTree")
g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
for t, v in (("Float", 2), ("Int", 3), ("Bool", True), ("Vector", (1, 2, 3)), ("Color", (1, 0, 0, 1)), ("Rotation", (1, 0, 0)), ("String", "a"), ("Object", None)):
    s = g.interface.new_socket(t, in_out="INPUT", socket_type="NodeSocket" + t)
    if v is not None:
        s.default_value = v
o = bpy.context.object
mod = o.modifiers.new("N", "NODES")
mod.node_group = g
ids = {s.name: s.identifier for s in g.interface.items_tree if s.in_out == "INPUT"}
def value(name):
    return getattr(mod.properties.inputs, ids[name]).value
def said(v):
    return [type(x).__name__ + " " + str(x) for x in v] if hasattr(v, "__len__") and not isinstance(v, str) else type(v).__name__ + " " + str(v)
result = [said(value(n)) for n in list(ids)[1:]]
path = f'modifiers["N"].properties.inputs.{ids["Int"]}.value'
for frame, v in ((1, 2), (5, 6)):
    getattr(mod.properties.inputs, ids["Int"]).value = v
    o.keyframe_insert(path, frame=frame)
curve = o.animation_data.action.layers[0].strips[0].channelbags[0].fcurves[0]
result.append([k.interpolation for k in curve.keyframe_points])
for frame in (2, 3, 4):
    bpy.context.scene.frame_set(frame)
    result.append(said(value("Int")))
result.append(said(o.modifiers.new("W", "WEIGHTED_NORMAL").weight))
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      'float 2.0', 'int 3', 'bool True', ['float 1.0', 'float 2.0', 'float 3.0'], ['float 1.0', 'float 0.0', 'float 0.0', 'float 1.0'], ['float 1.0', 'float 0.0', 'float 0.0'], 'str a', 'NoneType None',
      ['LINEAR', 'LINEAR'], 'int 3', 'int 4', 'int 5', 'int 50'
    ]);
  });

  test('what a modifier gives its nodes is keyed and driven on the input itself, under its own path', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
g = bpy.data.node_groups.new("G", "GeometryNodeTree")
g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
for name, kind in (("F", "Float"), ("V", "Vector"), ("I", "Int"), ("B", "Bool")):
    g.interface.new_socket(name, in_out="INPUT", socket_type="NodeSocket" + kind)
ob = bpy.data.objects["Cube"]
ob.modifiers.new("Nodes", "NODES").node_group = g
at = lambda k: getattr(ob.modifiers["Nodes"].properties.inputs, "Socket_%d" % k)
result = [at(1).path_from_id(), at(1).path_from_id("value")]
result += [at(k).keyframe_insert("value", frame=3) for k in (1, 2, 3, 4)]
result += [at(2).keyframe_insert("value", index=1, frame=7), at(1).keyframe_delete("value", frame=3)]
d = at(1).driver_add("value")
result += [d.data_path, d.array_index]
a = ob.animation_data
result.append([[c.data_path, c.array_index, [p.co[0] for p in c.keyframe_points], c.keyframe_points[0].interpolation] for c in a.action.layers[0].strips[0].channelbag(a.action_slot).fcurves])
try:
    at(1).keyframe_insert("nothing")
except TypeError as e:
    result.append(str(e))`);
    const path = (k: number) => `modifiers["Nodes"].properties.inputs.Socket_${k}`;
    expect(r).toEqual([
      path(1), `${path(1)}.value`, true, true, true, true, true, true, `${path(1)}.value`, 0,
      [[`${path(2)}.value`, 0, [3], 'BEZIER'], [`${path(2)}.value`, 1, [3, 7], 'BEZIER'], [`${path(2)}.value`, 2, [3], 'BEZIER'], [`${path(3)}.value`, 0, [3], 'LINEAR'], [`${path(4)}.value`, 0, [3], 'CONSTANT']],
      'bpy_struct.keyframe_insert() property "nothing" not found'
    ]);
  });

  test('users are counted as in Blender: none by what only follows an object', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
D = bpy.data
cube = D.objects["Cube"]
def empty(name):
    return D.objects.new(name, None)
result = []
# What only follows an object is no user of it
followed = empty("Followed")
cube.parent = followed
cube.constraints.new("COPY_LOCATION").target = followed
cube.modifiers.new("M", "MIRROR").mirror_object = followed
bpy.context.scene.camera = followed
result.append(followed.users)
many = D.collections.new("Many")
cut = cube.modifiers.new("B", "BOOLEAN")
cut.operand_type = "COLLECTION"
cut.collection = many
result.append(many.users)
g = D.node_groups.new("G", "GeometryNodeTree")
g.nodes.new("GeometryNodeObjectInfo").inputs["Object"].default_value = followed
result.append(followed.users)
g.nodes.new("GeometryNodeInputObject").object = followed
g.nodes.new("GeometryNodeInputCollection").collection = many
result += [followed.users, many.users]
scene = bpy.context.scene
scene.collection.objects.link(cube)
result += [scene.world.users, cube.users, scene.users]
scene.world.use_fake_user = cube.use_fake_user = many.use_fake_user = True
result += [scene.world.users, cube.users, many.users]
result.append([m.users for m in (D.materials["Material"], D.meshes["Cube"], g)])
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([0, 1, 1, 1, 1, 1, 2, 1, 2, 3, 2, [1, 1, 0]]);
  });

  test('text is a mesh of its letters, laid out by its settings; a character its font lacks is told, and left out', () => {
    const r = run(`import bpy, contextlib, io
bpy.ops.wm.read_factory_settings(use_empty=True)
def text(body, **settings):
    cu = bpy.data.curves.new("Text", "FONT")
    cu.body = body
    for k, v in settings.items():
        setattr(cu, k, v)
    ob = bpy.data.objects.new("Text", cu)
    bpy.context.collection.objects.link(ob)
    return ob
def size(ob):
    return [round(c, 3) for c in ob.dimensions]
def error(f):
    try:
        f()
    except (AttributeError, NotImplementedError, RuntimeError, TypeError) as e:
        return str(e)
def told(f):
    said = io.StringIO()
    with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
        f()
        bpy.ops.export_scene.gltf(filepath="/tmp/told.glb")
    return said.getvalue()
plain = text("HI")
deep = text("HI", size=2, extrude=0.1, bevel_depth=0.01, bevel_resolution=2)
right = text("A\\nBC", align_x="RIGHT", align_y="CENTER")
result = [plain.type, isinstance(plain.data, bpy.types.Curve), size(plain), size(deep), size(right)]
bpy.context.view_layer.objects.active = deep
deep.select_set(True)
bpy.ops.object.convert(target="MESH")
result += [deep.type, len(deep.data.polygons)]
bpy.ops.mesh.primitive_cube_add(size=4)
cut = bpy.context.object.modifiers.new("Cut", "BOOLEAN")
cut.object = deep
deep.location.z = 2
result.append(len(bpy.context.object.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices) > 30)
line = bpy.data.curves.new("Line", "CURVE")
result += [told(lambda: setattr(plain.data, "body", "I\u65e5\u672cI")), size(plain), plain.data.body, error(lambda: line.body), error(lambda: bpy.data.fonts.load("/x.ttf")), error(lambda: setattr(line, "body", "x"))]
bpy.ops.wm.save_as_mainfile(filepath="/tmp/text.glb")
bpy.ops.wm.open_mainfile(filepath="/tmp/text.glb")
right = bpy.data.objects["Text.002"]
right.data.body += "D"
result.append([right.type, right.data.align_x, size(right)])
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      'FONT', true, [0.784, 0.682, 0], [1.587, 1.384, 0.22], [1.192, 1.691, 0],
      'MESH', 136, true,
      expect.stringMatching(/Text\b.*without them: 日 本\..*bpy\.data\.fonts\.load/), [0.339, 0.682, 0], 'I日本I', expect.stringMatching(/'Curve' object has no attribute 'body'/), "Error: Cannot read '/x.ttf': No such file or directory", expect.stringMatching(/'Curve' object has no attribute 'body'/),
      ['FONT', 'RIGHT', [1.868, 1.691, 0]]
    ]);
  });

  test('Data Transfer gives clothes the weights of what is under them, by the modifier and the operator', () => {
    const r = run(`import bpy
body = bpy.context.object
g = body.vertex_groups.new(name="Up")
g.add([v.index for v in body.data.vertices if v.co.z > 0], 1, "REPLACE")
def cloth():
    bpy.ops.mesh.primitive_plane_add(size=1, rotation=(1.5707963, 0, 0), location=(0, -1.2, 0))
    return bpy.context.object
weights = lambda me: [[(e.group, round(e.weight, 3)) for e in v.groups] for v in me.vertices]
a = cloth()
m = a.modifiers.new("Take", "DATA_TRANSFER")
m.object = body
m.use_vert_data = True
m.data_types_verts = {"VGROUP_WEIGHTS"}
m.vert_mapping = "POLYINTERP_NEAREST"
evaluated = lambda: a.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
result = [weights(evaluated())]
bpy.ops.object.datalayout_transfer(modifier="Take")
result += [[x.name for x in a.vertex_groups], weights(evaluated()), weights(a.data)]
b = cloth()
body.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.object.data_transfer(data_type="VGROUP_WEIGHTS", vert_mapping="NEAREST", layers_select_src="ALL", layers_select_dst="NAME")
result += [[x.name for x in b.vertex_groups], weights(b.data)]
bpy.ops.wm.read_factory_settings()`);
    const none = [[], [], [], []];
    expect(r).toEqual([none, ['Up'], [[[0, 0.25]], [[0, 0.25]], [[0, 0.75]], [[0, 0.75]]], none, ['Up'], [[], [], [[0, 1]], [[0, 1]]]]);
  });

  test('Corrective Smooth can be bound to the mesh as it is, and let go of again', () => {
    const r = run(`import bpy
o = bpy.context.object
twist = o.modifiers.new("", "SIMPLE_DEFORM")
twist.angle = 1
soft = o.modifiers.new("", "CORRECTIVE_SMOOTH")
soft.rest_source = "BIND"
def places():
    return [round(x, 4) for v in o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices for x in v.co]
twisted = places()
bpy.ops.object.correctivesmooth_bind(modifier=soft.name)
bound = soft.is_bind
result = [soft.name, twist.name, bound, places() == twisted]
twist.angle = 0
result.append(places() == twisted)
bpy.ops.object.correctivesmooth_bind(modifier=soft.name)
result += [soft.is_bind, places() == [round(x, 4) for v in o.data.vertices for x in v.co]]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual(['CorrectiveSmooth', 'SimpleDeform', true, true, false, false, true]);
  });

  test('a text has its own fonts, looks per character, boxes and a curve it follows, laid out as in Blender', () => {
    fsOf(py).writeFile('/tmp/inter.otf', interFont);
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
inter = bpy.data.fonts.load("/tmp/inter.otf")
def text(body, **settings):
    cu = bpy.data.curves.new("Text", "FONT")
    cu.font = inter
    cu.body = body
    for k, v in settings.items():
        setattr(cu, k, v)
    ob = bpy.data.objects.new("Text", cu)
    bpy.context.collection.objects.link(ob)
    return ob
def box(ob):
    bpy.context.view_layer.update()
    return [round(c, 3) + 0.0 for corner in (ob.bound_box[0], ob.bound_box[6]) for c in corner[:2]]
again = bpy.data.fonts.load(inter.filepath, check_existing=True)
result = [again == inter, inter.name, bpy.data.curves.new("T", "FONT").font.filepath]
node = bpy.data.node_groups.new("G", "GeometryNodeTree").nodes.new("GeometryNodeInputFont")
result += [node.font.filepath, inter.users]
node.font = inter
result.append(inter.users)
wrapped = text("one two three")
wrapped.data.text_boxes[0].width = 2.5
marked = text("ab")
marked.data.body_format[0].use_underline = True
marked.data.body_format[1].material_index = 1
result += [box(wrapped), box(marked), [f.use_underline for f in marked.data.body_format]]
marked.data.body = "abc"
result.append([f.use_underline for f in marked.data.body_format])
way = bpy.data.curves.new("Way", "CURVE")
way.dimensions = "3D"
s = way.splines.new("POLY")
s.points.add(1)
s.points[1].co = (0, 4, 0, 1)
w = bpy.data.objects.new("Way", way)
bpy.context.collection.objects.link(w)
result.append(box(text("up", follow_curve=w)))
tight = text("far too long", overflow="SCALE")
tight.data.text_boxes[0].width = 2
tight.data.text_boxes[0].height = 1
result.append(box(tight))
bpy.ops.object.select_all(action="DESELECT")
marked.select_set(True)
bpy.context.view_layer.objects.active = marked
bpy.ops.object.convert(target="CURVE")
result.append([marked.type, len(marked.data.splines), marked.data.splines[0].bezier_points[0].handle_left_type])
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      true, 'Inter outlines Regular', '<builtin>', '<builtin>', 2, 3, [0.009, -2.011, 2.261, 0.518], [0, -0.1, 1.053, 0.682], [true, false], [false, false, false],
      [-0.518, 0.072, 0.191, 1.081], [0.005, -0.601, 1.436, 0.357], ['CURVE', 5, 'FREE']
    ]);
  });

  test('modifiers evaluate as in Blender: a Boolean cuts, modifier_apply bakes, evaluated_get reads the result', () => {
    const r = run(`import bpy
cube = bpy.data.objects["Cube"]
bpy.ops.mesh.primitive_cube_add(size=1, location=(1, 1, 1))
cutter = bpy.context.object
m = cube.modifiers.new("B", "BOOLEAN")
m.object = cutter
m.operation = "DIFFERENCE"
dg = bpy.context.evaluated_depsgraph_get()
before = len(cube.evaluated_get(dg).data.vertices)
mirror = cube.modifiers.new("M", "MIRROR")
mirror.use_axis[1] = True
bevel = cube.modifiers.new("Bv", "BEVEL")
try:
    bevel.vmesh_method = "CUTOFF"
except NotImplementedError as e:
    err = str(e)
bpy.context.view_layer.objects.active = cube
bpy.ops.object.modifier_apply(modifier="B")
result = [before, len(cube.data.vertices), [x.name for x in cube.modifiers], m.solver, list(mirror.use_axis), err[:39]]`);
    expect(r).toEqual([14, 14, ['M', 'Bv'], 'EXACT', [true, true, false], 'BevelModifier.vmesh_method other than "']);
  });

  test('a Boolean cuts meshes with openings, and makes one of a cutter whose parts run through each other', () => {
    const r = run(`import bpy
from mathutils import Matrix
def box(name, at, size, drop=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=at)
    o = bpy.context.object
    o.name = name
    o.data.transform(Matrix.Diagonal((*size, 1)))
    return o
def shape(o, cutter, how="DIFFERENCE"):
    m = o.modifiers.new("", "BOOLEAN")
    m.object, m.operation, m.solver = cutter, how, "EXACT"
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    o.modifiers.clear()
    return [len(me.vertices), len(me.polygons), round(sum(p.area for p in me.polygons), 3)]
bpy.ops.mesh.primitive_plane_add(size=4)
sheet = bpy.context.object
window = box("Window", (0.5, 0.2, 0.1), (1, 0.6, 1))
result = [shape(sheet, window), shape(sheet, window, "INTERSECT")]
import bmesh
room = box("Room", (0, 0, 0), (4, 3, 2))
bm = bmesh.new()
bm.from_mesh(room.data)
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z > 0.5], context="FACES_ONLY")
bm.to_mesh(room.data)
door = box("Door", (2, 0, -0.2), (0.5, 0.8, 1))
result.append(shape(room, door))
wall = box("Wall", (0, 0, 9), (4, 0.4, 3))
cross = box("Cross", (0, 0, 9), (2, 1, 0.4))
bar = box("Bar", (0, 0, 9), (0.4, 1.2, 2))
bpy.context.view_layer.objects.active = cross
cross.select_set(True)
bpy.ops.object.join()
result.append(shape(wall, cross))
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([[8, 2, 15.4], [4, 1, 0.6], [16, 11, 40.9], [32, 20, 29.92]]);
  });

  test('modifier_apply says so where it has nothing to work on, and applies one hidden in the viewport', () => {
    expect(run(`import bpy
O = bpy.ops.object
def said(f):
    try:
        return sorted(f())
    except RuntimeError as e:
        return str(e)
bpy.ops.mesh.primitive_cube_add()
cube = bpy.context.object
cube.modifiers.new("Cut", "BOOLEAN")
cube.modifiers.new("Round", "BEVEL").show_viewport = False
result = [said(lambda: O.modifier_apply(modifier="Cut")), said(lambda: O.modifier_apply(modifier="Round")), len(cube.data.vertices), len(cube.modifiers)]
bpy.context.view_layer.objects.active = None
result += [said(lambda: O.modifier_apply(modifier="Cut")), said(lambda: O.mode_set(mode="EDIT"))]`)).toEqual([
      'Error: Modifier is disabled, skipping apply',
      ['FINISHED'],
      24,
      1,
      'Operator bpy.ops.object.modifier_apply.poll() failed, context is incorrect',
      'Operator bpy.ops.object.mode_set.poll() Context missing active object',
    ]);
  });

  test('the operators of vertex groups say why they do nothing', () => {
    expect(run(`import bpy
O = bpy.ops.object
def said(op, **options):
    try:
        return sorted(getattr(O, "vertex_group_" + op)(**options))
    except (RuntimeError, NotImplementedError) as e:
        return str(e).split(".poll() ")[-1]
bpy.ops.mesh.primitive_cube_add()
cube = bpy.context.object
result = [said("assign"), said("remove")]
O.mode_set(mode="EDIT")
result += [said("assign"), said("remove_from"), said("select")]
O.vertex_group_add()
cube.vertex_groups[0].lock_weight = True
result += [said("assign"), said("remove_from"), said("remove", all_unlocked=True), len(cube.vertex_groups), said("remove"), len(cube.vertex_groups)]
O.mode_set(mode="OBJECT")
O.empty_add()
result.append(said("add"))
O.add(type="LATTICE")
result.append(said("add"))
bpy.context.view_layer.objects.active = None
result.append(said("add"))`)).toEqual([
      'failed, context is incorrect',
      'Object has no vertex groups',
      'Error: No active vertex group to operate on',
      ['CANCELLED'],
      ['FINISHED'],
      'The active vertex group is locked',
      'The active vertex group is locked',
      ['FINISHED'],
      1,
      ['FINISHED'],
      0,
      'Object type does not support vertex groups',
      expect.stringContaining('Give the groups to the meshes it bends'),
      'No active editable object'
    ]);
  });

  test('a mesh takes eight UV maps by the operator, and what has none has none to remove', () => {
    expect(run(`import bpy
M = bpy.ops.mesh
def said(f):
    try:
        return sorted(f())
    except RuntimeError as e:
        return str(e)
M.primitive_cube_add(calc_uvs=False)
maps = bpy.context.object.data.uv_layers
result = [maps.active_index, said(M.uv_texture_remove)] + [said(M.uv_texture_add) for i in range(9)] + [len(maps)]
bpy.ops.object.empty_add()
result.append(said(M.uv_texture_add))`)).toEqual([
      -1,
      'Operator bpy.ops.mesh.uv_texture_remove.poll() failed, context is incorrect',
      ...Array.from({ length: 8 }, () => ['FINISHED']),
      ['CANCELLED'],
      8,
      'Operator bpy.ops.mesh.uv_texture_add.poll() failed, context is incorrect'
    ]);
  });

  test('the toggle of pose mode and the selection of bones say what they need', () => {
    expect(run(`import bpy
O, P = bpy.ops.object, bpy.ops.pose
def said(f, **options):
    try:
        return sorted(f(**options))
    except (RuntimeError, TypeError) as e:
        return str(e)
bpy.ops.wm.read_factory_settings(use_empty=True)
result = [said(O.posemode_toggle)]
O.armature_add()
result += [said(P.select_all, action="SELECT"), bpy.context.selected_pose_bones]
bpy.context.object.hide_viewport = True
result.append(said(O.posemode_toggle))
bpy.context.object.hide_viewport = False
O.posemode_toggle()
result.append(said(P.select_all, action="ALL"))`)).toEqual([
      'Operator bpy.ops.object.posemode_toggle.poll() Context missing active object',
      'Operator bpy.ops.pose.select_all.poll() failed, context is incorrect',
      null,
      'Operator bpy.ops.object.posemode_toggle.poll() Cannot edit hidden object',
      expect.stringContaining(`enum "ALL" not found in ('TOGGLE', 'SELECT', 'DESELECT', 'INVERT')`)
    ]);
  });

  test('modifier_add, mode_set and join name what the active object takes, and refuse what only this bpy lacks', () => {
    expect(run(`import bpy
O = bpy.ops.object
def said(f, **options):
    try:
        return sorted(f(**options))
    except (RuntimeError, TypeError, NotImplementedError) as e:
        return f"{type(e).__name__}: {str(e)[:110]}"
result = []
for add in (O.empty_add, O.camera_add):
    add()
    result += [said(O.modifier_add, type="SUBSURF"), said(O.modifier_add), said(O.mode_set, mode="EDIT"), said(O.join)]
result.append(said(O.modifier_add, type="SUBSURF"))
bpy.ops.mesh.primitive_cube_add()
result += [said(O.join), said(O.mode_set, mode="POSE"), said(O.mode_set, mode="SCULPT"), said(O.modifier_add, type="CLOTH")]
O.empty_add()
result.append(said(O.modifier_add, type="NODES"))
for i in range(2):
    bpy.ops.curve.primitive_bezier_curve_add()
result.append(said(O.join))
O.select_all(action="SELECT")
result.append(said(O.join))`)).toEqual([
      `TypeError: Converting py args to operator properties: enum "SUBSURF" not found in ('NODES')`,
      ['CANCELLED'],
      `TypeError: Converting py args to operator properties: enum "EDIT" not found in ('OBJECT')`,
      'RuntimeError: Operator bpy.ops.object.join.poll() failed, context is incorrect',
      'TypeError: Converting py args to operator properties: enum "SUBSURF" not found in ()',
      ['CANCELLED'],
      `TypeError: Converting py args to operator properties: enum "EDIT" not found in ('OBJECT')`,
      'RuntimeError: Operator bpy.ops.object.join.poll() failed, context is incorrect',
      'TypeError: Converting py args to operator properties: enum "SUBSURF" not found in ()',
      ['CANCELLED'],
      expect.stringContaining(`enum "POSE" not found in ('OBJECT', 'EDIT', 'SCULPT',`),
      expect.stringContaining("NotImplementedError: object.mode_set(mode='SCULPT') is not supported"),
      expect.stringContaining("NotImplementedError: Modifier 'CLOTH' is not supported"),
      expect.stringContaining("NotImplementedError: Modifier 'NODES' on an object of type EMPTY is not supported"),
      ['FINISHED'],
      expect.stringContaining('NotImplementedError: Joining curves is not supported')
    ]);
  });

  test('a Boolean leaves a face with a hole in two parts around it', () => {
    expect(run(`import bpy
bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=1, depth=1)
nut = bpy.context.object
bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.5, depth=2)
m = nut.modifiers.new("Cut", "BOOLEAN")
m.object = bpy.context.object
got = nut.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
sides = [len(p.vertices) for p in got.polygons]
result = [len(sides), sides.count(4), sum(n for n in sides if n > 4)]`)).toEqual([22, 18, 44]);
  });

  test('a plate with four holes is beveled as wide as asked: no edge between the holes holds it back', () => {
    expect(run(`import bpy, math
bpy.ops.mesh.primitive_cube_add(size=1)
plate = bpy.context.object
plate.scale.y = 0.1
bpy.ops.object.transform_apply(scale=True)
for x in (-0.3, 0.3):
    for z in (-0.3, 0.3):
        bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.05, depth=1, location=(x, 0, z), rotation=(math.pi / 2, 0, 0))
        m = plate.modifiers.new("Hole", "BOOLEAN")
        m.object = bpy.context.object
m = plate.modifiers.new("Bevel", "BEVEL")
m.width, m.limit_method = 0.01, "ANGLE"
got = plate.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
result = round(0.5 - max(v.co.x for v in got.vertices if v.co.y < -0.04999), 4)`)).toBe(0.01);
  });

  test('the modules read only when a script uses them are found every way Python finds them', () => {
    expect(run(`import bpy, bmesh
from bmesh import utils
import bpy.props
from bpy.types import Object
result = [bmesh.utils is utils, bpy.app.version[0], isinstance(bpy.context.object, bpy.types.Object), bpy.types.Object is Object, hasattr(bpy, "nothing"), hasattr(bmesh, "nothing")]`)).toEqual([true, 5, true, true, false, false]);
  });

  test('a tube passes a point given twice once, keeps handles of uneven points short, and closes with triangles', () => {
    expect(run(`import bpy
c = bpy.data.curves.new("C", "CURVE")
c.dimensions, c.bevel_depth, c.bevel_resolution, c.use_fill_caps = "3D", 0.1, 0, True
s = c.splines.new("POLY")
s.points.add(3)
for p, x in zip(s.points, (0, 1, 1, 2)):
    p.co = (x, 0, 0, 1)
s = c.splines.new("BEZIER")
s.bezier_points.add(2)
for p, x in zip(s.bezier_points, (0, 10, 11)):
    p.co = (x, 0, 0)
    p.handle_left_type = p.handle_right_type = "AUTO"
o = bpy.data.objects.new("C", c)
bpy.context.collection.objects.link(o)
bpy.context.view_layer.update()
me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
result = [round(10 - s.bezier_points[1].handle_left.x, 3), [list(p.vertices) for p in me.polygons][:5], sum(v.co.x == 1 for v in me.vertices)]`)).toEqual([
      1.952, [[3, 1, 2], [3, 0, 1], [5, 7, 6], [4, 7, 5], [8, 12, 15, 11]], 4
    ]);
  });

  test('faces selected by themselves are what edit mode works on, as when mesh.subdivide cuts one side of a cube', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
me = bpy.context.object.data
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="DESELECT")
bpy.ops.object.mode_set(mode="OBJECT")
me.polygons[0].select = True
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.subdivide(number_cuts=2)
bpy.ops.object.mode_set(mode="OBJECT")
def error(**kw):
    try:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.subdivide(**kw)
    except NotImplementedError as e:
        return str(e)
result = [len(me.vertices), len(me.polygons), [p.index for p in me.polygons if p.select], sum(v.select for v in me.vertices), error(smoothness=1), error(quadcorner="FAN")]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([20, 14, [0, 6, 7, 8, 9, 10, 11, 12, 13], 16, expect.stringMatching(/smoothness=1/), expect.stringMatching(/STRAIGHT_CUT/)]);
  });

  test('a bmesh operator refuses an element that is twice in a list, or of another kind', () => {
    const r = run(`import bmesh
bm = bmesh.new()
a, b, c = [bm.verts.new(p) for p in ((0, 0, 0), (1, 0, 0), (0, 1, 0))]
f = bm.faces.new((a, b, c))
def refused(op, **kw):
    try:
        op(bm, **kw)
    except (TypeError, ValueError) as e:
        return type(e).__name__ + ' ' + str(e)
result = [refused(bmesh.ops.translate, verts=[a, b, a], vec=(1, 0, 0)), refused(bmesh.ops.delete, geom=[a, f, f], context='VERTS'), refused(bmesh.ops.triangulate, faces=[f, a])]`);
    expect(r).toEqual(['ValueError verts: found the same (BMVert) used multiple times', 'ValueError geom: found the same (BMVert/BMEdge/BMFace) used multiple times', "TypeError faces: expected (BMFace), not 'BMVert'"]);
  });
  test('bmesh operators that merge and part vertices give what Blender does, and select as it does', () => {
    const r = run(`import bmesh
def row(n=6):
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, 0)) for y in (0, 1) for x in range(n)]
    fs = [bm.faces.new((vs[i], vs[i + 1], vs[i + n + 1], vs[i + n])) for i in range(n - 1)]
    bm.verts.index_update()
    bm.edges.index_update()
    return bm, vs, fs
def found(**kw):
    bm, vs, fs = row()
    kw = {k: [vs[i] for i in x] if k == 'keep_verts' else x for k, x in kw.items()}
    return sorted([a.index, b.index] for a, b in bmesh.ops.find_doubles(bm, verts=vs[:6], **kw)['targetmap'].items())
def places(op, **kw):
    bm, vs, fs = row(3)
    vs[0].select = True
    op(bm, **{k: x(vs, fs) if callable(x) else x for k, x in kw.items()})
    return [[list(v.co) for v in bm.verts], len(bm.faces), [i for i, v in enumerate(bm.verts) if v.select]]
bm, vs, fs = row(3)
for v in vs[:3]:
    v.select = True
moved = bmesh.ops.translate(bm, verts=vs, vec=(1, 0, 0)), sum(e.select for e in bm.edges)
parted = bmesh.ops.split(bm, geom=[fs[0]])
result = [
    [found(dist=1.5, use_connected=True), found(dist=1.5, use_connected=True, keep_verts=[3]), found(dist=1.5, keep_verts=[1, 4])],
    places(bmesh.ops.pointmerge, verts=lambda vs, fs: [vs[1], vs[0]], merge_co=(5, 5, 5)),
    places(bmesh.ops.collapse, edges=lambda vs, fs: [e for e in fs[0].edges if e in fs[1].edges]),
    [moved[1], sum(e.select for e in bm.edges), len(bm.verts), len(parted['geom'])]]`);
    expect(r).toEqual([
      [[[1, 0], [3, 2], [5, 4]], [[1, 0], [2, 3], [4, 3]], [[0, 1], [2, 1], [3, 4], [5, 4]]],
      [[[5, 5, 5], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]], 2, [0]],
      [[[0, 0, 0], [1, 0.5, 0], [2, 0, 0], [0, 1, 0], [2, 1, 0]], 2, [0]],
      [0, 1, 8, 9]
    ]);
  });
  test('two vertices are joined straight across the faces between them, and by the operators of edit mode too', () => {
    const r = run(`import bpy, bmesh, math
def grid(n):
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, 0)) for y in range(n + 1) for x in range(n + 1)]
    for y in range(n):
        for x in range(n):
            i = y * (n + 1) + x
            bm.faces.new([vs[j] for j in (i, i + 1, i + n + 2, i + n + 1)])
    bm.normal_update()
    bm.faces.ensure_lookup_table()
    return bm, vs
def joined(ends, faces=(), verts=()):
    bm, vs = grid(3)
    r = bmesh.ops.connect_vert_pair(bm, verts=[vs[i] for i in ends], faces_exclude=[bm.faces[i] for i in faces], verts_exclude=[vs[i] for i in verts])
    bm.verts.index_update()
    return [sorted(sorted(v.index for v in e.verts) for e in r['edges']), [[round(c, 4) for c in v.co] for v in bm.verts][16:], len(bm.faces)]
def edited(op, ends, hide=()):
    bm, vs = grid(3)
    me = bpy.data.meshes.new('m')
    bm.to_mesh(me)
    o = bpy.data.objects.new('o', me)
    bpy.context.scene.collection.objects.link(o)
    for x in bpy.context.selected_objects:
        x.select_set(False)
    bpy.context.view_layer.objects.active = o
    for x in [*me.vertices, *me.edges, *me.polygons]:
        x.select = False
    for i in ends:
        me.vertices[i].select = True
    for i in hide:
        me.polygons[i].hide = True
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        r = list(op())
    except RuntimeError as e:
        r = str(e).strip()
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.data.objects.remove(o)
    return [r, len(me.polygons), [v.index for v in me.vertices if v.select]]
def eight():
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((math.sin(math.tau * (i + 0.3) / 8), math.sin(2 * math.tau * (i + 0.3) / 8), 0)) for i in range(8)])
    bm.normal_update()
    bmesh.ops.triangulate(bm, faces=bm.faces[:], ngon_method='BEAUTY')
    bm.verts.index_update()
    return sorted(sorted(v.index for v in f.verts) for f in bm.faces)
def excluded(i):
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in [(0, 0, 0), (1, 1, 0), (1, 0, 0), (0, 1, 0.5), (1, 0, 1), (0, 1, 1)]]
    fs = [bm.faces.new([vs[i] for i in f]) for f in [(0, 2, 1, 3), (0, 4, 1, 5)]]
    bm.normal_update()
    bmesh.ops.connect_verts(bm, verts=vs[:2], faces_exclude=[fs[i]])
    return [len(f.verts) for f in bm.faces]
path, plain = bpy.ops.mesh.vert_connect_path, bpy.ops.mesh.vert_connect
result = [[joined((0, 14)), joined((0, 15)), joined((0, 14), faces=(4,)), joined((0, 3), verts=(1,)), joined((0,))], [edited(plain, (0, 14)), edited(plain, (0, 14), (4,)), edited(path, (0, 14), (4,)), edited(path, (0, 14, 3))], eight(), [excluded(i) for i in (0, 1)]]`);
    const across = [[[0, 18], [14, 16], [16, 17], [17, 18]], [[1.3333, 2, 0], [1, 1.5, 0], [0.6667, 1, 0]], 13];
    const none = [[], [], 9];
    const edited = [[['FINISHED'], 13, [0, 14, 16, 17, 18]], [['CANCELLED'], 9, [0, 14]], ['Error: Could not connect vertices', 9, [0, 14]], ['Error: Invalid selection order', 9, [0, 3, 14]]];
    const eight = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 7], [4, 5, 6], [4, 6, 7]];
    expect(r).toEqual([[across, [[[0, 5], [5, 10], [10, 15]], [], 12], none, none, none], edited, eight, [[4, 4], [3, 4, 3]]]);
  });
  test('of several faces or edges that would do, the ones Blender takes are cut, turned and flipped, also in a tiny mesh', () => {
    const r = run(`import bpy, bmesh
def part(points, faces):
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in points]
    for f in faces:
        bm.faces.new([vs[i] for i in f])
    bm.normal_update()
    return bm, vs
def shape(bm):
    bm.verts.index_update()
    return [[v.index for v in f.verts] for f in bm.faces]
def connected(check):
    bm, vs = part([(0, 0, 0), (1, 1, 0), (1, 0, 0), (0, 1, 0.5), (1, 0, 1), (0, 1, 1)], [(0, 2, 1, 3), (0, 4, 1, 5)])
    bmesh.ops.connect_verts(bm, verts=vs[:2], check_degenerate=check)
    return [len(f.verts) for f in bm.faces]
def cut(size):
    bm, vs = part([(x * size, y * size, 0) for x, y in ((0, 0), (4, 0), (5, 3), (3, 5), (1, 4.5), (-1, 2))], [range(6)])
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    return sorted(sorted(f) for f in shape(bm))
def turned(size):
    bm, vs = part([(0, 0, 0), (size, 0, 0), (size * 1.5, size * 1.5, 0), (0, size, 0)], [(0, 1, 2), (0, 2, 3)])
    bmesh.ops.beautify_fill(bm, faces=bm.faces[:], edges=bm.edges[:], method="AREA")
    return sorted(sorted(f) for f in shape(bm))
def spun(flip):
    bm, vs = part([(1, 0, 0), (1, 0, 1)], [])
    bm.edges.new(vs)
    bmesh.ops.spin(bm, geom=vs + bm.edges[:], axis=(0, 0, 1), cent=(0, 0, 0), angle=1.5, steps=3, use_normal_flip=flip)
    bm.normal_update()
    return sorted(f.normal.dot(f.calc_center_median()) > 0 for f in bm.faces)
result = [[connected(c) for c in (False, True)], [cut(s) for s in (1, 1e-4, 1e-6)], [turned(s) for s in (1, 1e-4, 1e-6)], [spun(f) for f in (False, True)]]`);
    const hexagon = [[0, 1, 4], [0, 4, 5], [1, 2, 4], [2, 3, 4]];
    const even = [[0, 1, 3], [1, 2, 3]];
    expect(r).toEqual([
      // The flatter face is cut, and with check_degenerate the last that holds the cut
      [[3, 4, 3], [4, 3, 3]],
      // Triangles under about 1e-12 count as without area
      [hexagon, hexagon, [[0, 1, 5], [1, 2, 3], [1, 3, 4], [1, 4, 5]]],
      [even, even, [[0, 1, 2], [0, 2, 3]]],
      // use_normal_flip turns the walls of every step
      [[false, false, false], [true, true, true]]
    ]);
  });

  test('triangulate, subdivide_edges and convex_hull make Blender\'s faces in its order, and give back what it gives', () => {
    const r = run(`import bpy, bmesh
def part(points, faces):
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in points]
    for f in faces:
        bm.faces.new([vs[i] for i in f])
    bm.normal_update()
    return bm
def shape(bm):
    return [[v.index for v in f.verts] for f in bm.faces]
QUAD = [(0, 0, 0), (4, 0, 0), (4, 4, 0), (0, 4, 0)]
out = []
bm = part([(0, 0, 0), (4, 0, 0), (5, 3, 0), (2, 1, 0), (-1, 3, 0)], [(0, 1, 2, 3, 4)])
r = bmesh.ops.triangulate(bm, faces=bm.faces)
out.append([shape(bm), [[v.index for v in e.verts] for e in r["edges"]], len(r["faces"])])
bm = part(QUAD, [(0, 1, 2, 3)])
r = bmesh.ops.subdivide_edges(bm, edges=bm.edges, cuts=1, use_grid_fill=True)
out.append([shape(bm), [len(r[k]) for k in ("geom_inner", "geom_split", "geom")]])
bm = part(QUAD, [(0, 1, 2, 3)])
bm.edges.ensure_lookup_table()
r = bmesh.ops.subdivide_edges(bm, edges=bm.edges[:2], cuts=2)
out.append([shape(bm), [len(r[k]) for k in ("geom_inner", "geom_split", "geom")]])
bm = part([(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (0.1, 0.1, 0.1)], [])
r = bmesh.ops.convex_hull(bm, input=bm.verts)
out.append([sorted(sorted(f) for f in shape(bm)), [len(r[k]) for k in ("geom", "geom_interior", "geom_unused", "geom_holes")], [round(x, 3) for x in bm.faces[:][0].normal] != [0, 0, 0]])
result = out
`);
    expect(r).toEqual([
      [[[0, 1, 3], [1, 2, 3], [3, 4, 0]], [[3, 1], [0, 3]], 3],
      [[[8, 6, 2, 7], [4, 8, 7, 3], [0, 5, 8, 4], [5, 1, 6, 8]], [12, 12, 21]],
      [[[7, 1, 2, 3, 4], [0, 6, 5], [6, 7, 4, 5]], [6, 10, 13]],
      [[[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]], [14, 1, 1, 0], true]
    ]);
  });

  test('what is extruded in edit mode is what a script selected, and stays selected for the next move', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
o = bpy.context.object
for x in [*o.data.vertices, *o.data.edges]:
    x.select = False
for p in o.data.polygons:
    p.select = p.normal.z > 0.9
bpy.context.tool_settings.mesh_select_mode = (False, False, True)
bpy.ops.object.mode_set(mode="EDIT")
for _ in range(2):
    bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 1)})
bpy.ops.object.mode_set(mode="OBJECT")
me = o.data
result = [len(me.polygons), sorted(round(v.co.z, 4) for v in me.vertices if v.select)]
for kw in ({"TRANSFORM_OT_translate": {"values": (0, 0, 1)}},):
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        bpy.ops.mesh.extrude_region_move(**kw)
    except Exception as e:
        result.append(f"{type(e).__name__}: {e}")
    bpy.ops.object.mode_set(mode="OBJECT")
result.append(len(me.polygons))`);
    expect(r).toEqual([14, [3, 3, 3, 3], expect.stringMatching(/^TypeError: .*"values"/), 14]);
  });

  test('what edit mode selects goes by the mode, and fails where the two sides of a loop are alike', () => {
    const r = run(`import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
M = bpy.ops.mesh
out = []
def count():
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    return [sum(x.select for x in s) for s in (bm.verts, bm.edges, bm.faces)]
def error(f):
    try:
        f()
    except (RuntimeError, NotImplementedError) as e:
        return str(e)
M.primitive_cube_add()
bpy.ops.object.mode_set(mode="EDIT")
M.select_mode(type="FACE")
M.select_all(action="DESELECT")
bm = bmesh.from_edit_mesh(bpy.context.object.data)
for f in bm.faces:
    f.select_set(f.normal.z > 0.5)
out.append(error(M.select_non_manifold))
M.delete(type="FACE")
M.select_mode(type="VERT")
M.select_non_manifold()
out.append(count())
M.select_more()
out.append(count())
M.select_random(ratio=0.5)
M.select_all(action="DESELECT")
M.select_random(ratio=0.5, seed=3)
out.append(count()[0])
M.primitive_grid_add(x_subdivisions=2, y_subdivisions=2)
M.select_mode(type="EDGE")
M.select_all(action="DESELECT")
bm = bmesh.from_edit_mesh(bpy.context.object.data)
for e in bm.edges:
    e.select_set(len(e.link_faces) == 2 and abs(e.verts[0].co.x) < 0.01 and abs(e.verts[1].co.x) < 0.01 and e.verts[0].co.z == 0)
out.append(error(M.loop_to_region))
result = out`);
    expect(r).toEqual([expect.stringMatching(/vertex or edge selection mode is required/), [4, 4, 0], [8, 12, 5], 4, expect.stringMatching(/two sides of as many faces/)]);
  });

  test('edit mode works on what is selected, and objects are copied, taken apart, joined and given an origin, as in Blender', () => {
    const r = run(`import bpy, bmesh, math
bpy.ops.wm.read_factory_settings(use_empty=True)
O, M = bpy.ops.object, bpy.ops.mesh
out = []
M.primitive_cube_add(location=(2, 0, 0))
o = bpy.context.object
O.mode_set(mode="EDIT")
M.select_mode(type="FACE")
M.select_all(action="DESELECT")
bm = bmesh.from_edit_mesh(o.data)
for f in bm.faces:
    f.select_set(f.normal.z > 0.5)
bmesh.update_edit_mesh(o.data)
M.inset(thickness=0.4, depth=0.1)
out.append(len(o.data.polygons))
O.mode_set(mode="OBJECT")
out.append([len(o.data.polygons), [round(x, 3) for p in o.data.polygons if p.select for x in p.center], sum(v.select for v in o.data.vertices)])
O.mode_set(mode="EDIT")
bpy.ops.transform.translate(value=(0, 0, 1))
M.select_all(action="INVERT")
M.select_all(action="SELECT")
M.bevel(offset=0.05, segments=2)
O.mode_set(mode="OBJECT")
out.append([len(o.data.vertices), len(o.data.polygons), round(max(v.co.z for v in o.data.vertices), 3)])
O.origin_set(type="ORIGIN_GEOMETRY", center="BOUNDS")
out.append([[round(x, 3) for x in o.location], round(max(v.co.z for v in o.data.vertices), 3)])
O.duplicate_move(TRANSFORM_OT_translate={"value": (0, 4, 0)})
d = bpy.context.object
O.mode_set(mode="EDIT")
M.primitive_cube_add(size=1, location=(9, 9, 9))
M.separate(type="LOOSE")
O.mode_set(mode="OBJECT")
out.append(sorted([x.name, len(x.data.polygons), [round(c, 3) for c in x.location]] for x in bpy.data.objects))
O.select_all(action="DESELECT")
M.primitive_plane_add()
p = bpy.context.object
m = p.modifiers.new("s", "SOLIDIFY")
m.thickness = -0.1
O.modifier_apply(modifier="s")
out.append([[round(f.center.z, 3), round(f.normal.z)] for f in p.data.polygons if abs(f.normal.z) > 0.5])
p.data.materials.append(bpy.data.materials.new("A"))
M.primitive_cube_add()
q = bpy.context.object
p.select_set(True)
bpy.context.view_layer.objects.active = p
O.join()
out.append([[s.material and s.material.name for s in p.material_slots], [f.material_index for f in p.data.polygons]])
result = out`);
    expect(r).toEqual([
      6, [10, [0, 0, 1.1], 4], [92, 90, 2.1], [[2, 0, 0.55], 1.55],
      [['Cube', 90, [2, 0, 0.55]], ['Cube.001', 90, [2, 4, 0.55]], ['Cube.002', 6, [2, 4, 0.55]]],
      [[0.1, 1], [0, -1]],
      [['A', null], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]]
    ]);
  });

  test('Screw closes a cup on its axis and faces it out, and a Boolean brings the cutter\'s material or not', () => {
    const r = run(`import bpy, math
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
me = bpy.data.meshes.new("Cup")
me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 0, 1)], [(0, 1), (1, 2)], [])
cup = bpy.data.objects.new("Cup", me)
bpy.context.collection.objects.link(cup)
m = cup.modifiers.new("Screw", "SCREW")
m.steps = m.render_steps = 3
m.use_merge_vertices = m.use_normal_calculate = True
got = cup.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
out.append([len(got.vertices), [list(p.vertices) for p in got.polygons]])
for mode in ("TRANSFER", "INDEX"):
    cubes = []
    for at, name in ((0, "Own"), (1, "Tool")):
        bpy.ops.mesh.primitive_cube_add(location=(at, at, at))
        cubes.append(bpy.context.object)
        cubes[-1].data.materials.append(bpy.data.materials.new(name + mode))
    b = cubes[0].modifiers.new("Cut", "BOOLEAN")
    b.object, b.material_mode = cubes[1], mode
    bpy.context.view_layer.objects.active = cubes[0]
    bpy.ops.object.modifier_apply(modifier="Cut")
    out.append([[x.name for x in cubes[0].data.materials], sorted(p.material_index for p in cubes[0].data.polygons)])
result = out
`);
    expect(r).toEqual([
      [7, [[1, 0, 3], [3, 0, 5], [5, 0, 1], [2, 1, 3, 4], [4, 3, 5, 6], [6, 5, 1, 2]]],
      [['OwnTRANSFER', 'ToolTRANSFER'], [0, 0, 0, 0, 0, 0, 1, 1, 1]],
      [['OwnINDEX', 'ToolINDEX'], [0, 0, 0, 0, 0, 0, 0, 0, 0]]
    ]);
  });

  test('a UV sphere\'s vertices, and those remove_doubles leaves, are the ones Blender leaves, in its order', () => {
    const r = run(`
import bmesh
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=7, v_segments=4, radius=1)
sphere = [[round(x, 3) + 0.0 for x in v.co] for v in bm.verts]
bm = bmesh.new()
for p in ((0, 0, 0), (0.1, 0, 0), (-0.1, 0.05, 0), (5, 5, 5), (5, 5, 5), (0.2, 0, 0)):
    bm.verts.new(p)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.25)
result = [len(sphere), sphere[:3], sphere[-1], [[round(x, 3) for x in v.co] for v in bm.verts]]
`);
    expect(r).toEqual([23, [[0, 0, 1], [0, 0.707, 0.707], [0, 0.707, -0.707]], [0, 1, 0], [[0.1, 0, 0], [5, 5, 5]]]);
  });

  test("a small UV sphere's edges and faces come in Blender's order; that of a larger one's changes from run to run in Blender", () => {
    const r = run(`
import bmesh
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=3, v_segments=3, radius=1)
bm.verts.index_update()
result = [[[v.index for v in e.verts] for e in bm.edges], [[v.index for v in f.verts] for f in bm.faces]]`);
    expect(r).toEqual([
      [[0, 1], [2, 3], [3, 4], [0, 4], [5, 6], [4, 6], [3, 5], [5, 7], [2, 7], [7, 0], [4, 1], [7, 3], [2, 5], [6, 1], [6, 0]],
      [[1, 0, 4], [0, 7, 3, 4], [7, 2, 3], [1, 4, 6], [4, 3, 5, 6], [3, 2, 5], [1, 6, 0], [6, 5, 7, 0], [5, 2, 7]]
    ]);
  });

  test('a mirrored object joins with its faces and UVs as they are', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
bpy.ops.mesh.primitive_cube_add(location=(5, 0, 0))
other = bpy.context.object
faces = [list(p.vertices) for p in other.data.polygons]
uvs = [list(d.uv) for d in other.data.uv_layers[0].data]
other.scale.x = -1
cube.select_set(True)
bpy.context.view_layer.objects.active = cube
bpy.ops.object.join()
result = [[[v - 8 for v in p.vertices] for p in cube.data.polygons][6:] == faces, [list(d.uv) for d in cube.data.uv_layers[0].data][24:] == uvs]`);
    expect(r).toEqual([true, true]);
  });

  test('a copy has all of what it copies but its name and fake user, and shares nothing it can change', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
mat = cube.data.materials[0]
cube.delta_location = (1, 2, 3)
cube.rotation_axis_angle = (1, 0, 1, 0)
cube.display_type = "WIRE"
cube.use_fake_user = True
cube["tags"] = ["a"]
cube.modifiers.new("Array", "ARRAY").count = 3
mat.surface_render_method = "BLENDED"
c, m = cube.copy(), mat.copy()
c.modifiers[0].count = 5
m.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 1
unlinked = c.select_get()
bpy.context.collection.objects.link(c)
result = [c.name, list(c.delta_location), list(c.rotation_axis_angle), c.display_type, c.use_fake_user, c["tags"], c.data == cube.data, unlinked, c.select_get(),
    cube.modifiers[0].count, m.surface_render_method, len(m.node_tree.links), mat.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value]`);
    expect(r).toEqual(['Cube.001', [1, 2, 3], [1, 0, 1, 0], 'WIRE', false, ['a'], true, false, true, 3, 'BLENDED', 1, 0]);
  });

  test('errors name what Blender names: the type and property, the function and argument, the collection', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
def error(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {e.args[0]}"
result = [
    error(lambda: setattr(cube, "hide_render", "yes")),
    error(lambda: setattr(cube, "display_type", "X")),
    error(lambda: setattr(cube, "location", (1, 2))),
    error(lambda: setattr(bpy.data.lights[0], "shadow_soft_size", cube)),
    error(lambda: bpy.data.meshes.remove(cube)),
    error(lambda: 0 in cube.data.vertices),
    error(lambda: "" in cube.data.vertices),
    error(lambda: cube in bpy.data.objects),
    error(lambda: "Cube" in bpy.data.objects),
    error(lambda: ("Cube", None) in bpy.data.objects),
    error(lambda: cube.__setitem__("sizes", {"a": {(1, 2): 3}})),
]`);
    expect(r).toEqual([
      'TypeError: bpy_struct: item.attr = val: Object.hide_render expected True/False or 0/1, not str',
      `TypeError: bpy_struct: item.attr = val: enum "X" not found in ('BOUNDS', 'WIRE', 'SOLID', 'TEXTURED')`,
      'ValueError: bpy_struct: item.attr = val: sequences of dimension 0 should contain 3 items, not 2',
      'TypeError: bpy_struct: item.attr = val: PointLight.shadow_soft_size expected a float type, not Object',
      'TypeError: BlendDataMeshes.remove(): error with argument 1, "mesh" -  Function.mesh expected a Mesh type, not Object',
      'TypeError: bpy_prop_collection.__contains__: expected a string or a tuple of strings',
      'TypeError: bpy_prop_collection.__contains__: Mesh.vertices does not support string lookups',
      'TypeError: bpy_prop_collection.__contains__: expected a string or a tuple of strings',
      true,
      true,
      'KeyError: invalid id-property key, expected a string, not a tuple'
    ]);
  });

  test('bmesh operators that turn, flatten and fill give what Blender does', () => {
    expect(run(`import bpy, bmesh
def net(n):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=1)
    return bm
result = []
# The middle edge of two quads turned one way and the other
for ccw in (False, True):
    bm = net(2)
    e = [e for e in bm.edges if len(e.link_faces) == 2][:1]
    r = bmesh.ops.rotate_edges(bm, edges=e, use_ccw=ccw)
    result.append([[v.index for v in e.verts] for e in r['edges']])
# Two faces with two edges in common are left
bm = net(1)
bmesh.ops.subdivide_edges(bm, edges=bm.edges[:1], cuts=1)
bm.faces.ensure_lookup_table()
vs = bm.faces[0].verts[:]
bm.faces.new(vs[:3] + [bm.verts.new((3, 3, 1))])
r = bmesh.ops.rotate_edges(bm, edges=[e for e in bm.edges if len(e.link_faces) == 2][:1])
result.append(len(r['edges']))
# The normals the faces hold give the planes
bm = net(1)
bm.verts.ensure_lookup_table()
bm.verts[0].co.z = 1
bmesh.ops.planar_faces(bm, faces=bm.faces[:], iterations=1, factor=1)
result.append([round(v.co.z, 4) for v in bm.verts])
# A net in one plane has a face over its outside too, a closed one looks outwards
bm = net(3)
for f in bm.faces[:]:
    bm.faces.remove(f)
result.append(len(bmesh.ops.edgenet_fill(bm, edges=bm.edges[:])['faces']))
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
for f in bm.faces[:]:
    bm.faces.remove(f)
bmesh.ops.edgenet_fill(bm, edges=bm.edges[:], mat_nr=2, use_smooth=True)
result.append([bm.calc_volume(signed=True), {f.material_index for f in bm.faces} == {2}, all(f.smooth for f in bm.faces)])
# A square in a square is a hole, and as few faces as go round it are two
for whole in (False, True):
    bm = bmesh.new()
    for r in (2, 1):
        vs = [bm.verts.new((x * r, y * r, 0)) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        for i in range(4):
            bm.edges.new((vs[i - 1], vs[i]))
    bmesh.ops.triangle_fill(bm, edges=bm.edges[:], use_beauty=True, use_dissolve=whole, normal=(0, 0, -1))
    result.append([len(bm.faces), round(sum(f.calc_area() for f in bm.faces), 4), {round(f.normal.z) for f in bm.faces} == {-1}])
# Beams along one face of a cube, which stays or goes with what only it is on
for replace in (False, True):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    r = bmesh.ops.wireframe(bm, faces=bm.faces[:], thickness=0.2, use_replace=replace, use_crease=True, crease_weight=0.5)
    crease = bm.edges.layers.float.get('crease_edge')
    result.append([len(bm.verts), len(bm.faces), len(r['faces']), sum(e[crease] == 0.5 for e in bm.edges) if crease else 0])
# Which side of an outline is up, when nothing says it: its largest corner decides
sides = ''
for outline in ([(0, 0), (1, 0), (1, 2)], [(0, 0), (1, 0), (0.25, 0.5)], [(0, 0), (2, 0), (2, 1), (0, 1)], [(0, 0), (1, 0), (1, 3), (0, 3)]):
    for start in (0, 1):
        bm = bmesh.new()
        vs = [bm.verts.new((x, y, 0)) for x, y in outline]
        es = [bm.edges.new((v, vs[(k + 1) % len(vs)])) for k, v in enumerate(vs)]
        bmesh.ops.triangle_fill(bm, edges=es[start:] + es[:start])
        bm.normal_update()
        sides += ''.join({'+' if f.normal.z > 0 else '-' for f in bm.faces})
result.append(sides)
# With an open rim a vertex where two faces only touch has one point outside, by its first two open edges
bm = net(3)
bm.faces.ensure_lookup_table()
middle = bm.verts[:][5].co.copy()
bmesh.ops.wireframe(bm, faces=[bm.faces[1], bm.faces[3]], thickness=0.2, use_boundary=True, use_even_offset=True, use_replace=False)
result.append([len(bm.verts), len(bm.faces), [[round(c, 3) for c in v.co[:2]] for v in bm.verts[:][16:] if abs(v.co.z) < 1e-6 and (v.co - middle).length < 0.3]])`)).toEqual([[[5, 0]], [[3, 2]], 0, [0.2639, 0.2639, 0.2639, 0.2639], 10, [expect.closeTo(8), true, true], [8, 12, true], [2, 12, true], [48, 54, 48, 48], [40, 48, 48, 48], '+--+-++-', [45, 41, [[-0.433, -0.433], [-0.233, -0.433], [-0.433, -0.233]]]]);
  });

  test('triangle_fill refuses edges that cross, also an inner one', () => {
    expect(() => run(`import bmesh
bm = bmesh.new()
vs = [bm.verts.new((x, y, 0)) for x, y in ((3.125, 1.5625), (2.625, 1.9375), (1.6875, 3.1875), (0.8125, 2.625), (0.5625, 3.125), (-1.6875, -3.125), (0.4375, -3.3125), (2.8125, -0.25))]
es = [bm.edges.new((vs[a], vs[b])) for a, b in ((3, 4), (2, 1), (4, 5), (3, 2), (7, 6), (5, 6), (0, 4), (1, 0), (7, 0))]
bmesh.ops.triangle_fill(bm, edges=es, normal=(0, 0, 1))`)).toThrow('edges that cross');
  });

  test('bmesh operators that put rings of edges in, take vertices out and lay strips beside edges give what Blender does', () => {
    expect(run(`import bpy, bmesh
def net(n):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=1)
    return bm
def counts(bm):
    return [len(bm.verts), len(bm.edges), len(bm.faces)]
result = []
# Every edge between two sides cut twice; the faces that come of it are given
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
up = [e for e in bm.edges if e.verts[0].co.z != e.verts[1].co.z]
r = bmesh.ops.subdivide_edgering(bm, edges=up, cuts=2)
result.append([len(r['faces']), counts(bm), sorted({round(v.co.z, 3) for v in bm.verts})])
# No step is as one, and a sphere of triangles stays
for steps in (0, 1, 2):
    bm = net(4)
    bmesh.ops.unsubdivide(bm, verts=bm.verts[:], iterations=steps)
    result.append(counts(bm))
result.append([sorted(round(c, 2) for c in v.co[:2]) for v in bm.verts][:3])
bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
bmesh.ops.unsubdivide(bm, verts=bm.verts[:], iterations=2)
result.append(counts(bm))
# A seam at a vertex that goes is a seam of the edges cut beside it
bm = net(2)
bm.verts.ensure_lookup_table()
bm.edges.get((bm.verts[4], bm.verts[1])).seam = True
bmesh.ops.unsubdivide(bm, verts=[bm.verts[4], bm.verts[1]], iterations=1)
result.append(sorted(sorted(v.index for v in e.verts) for e in bm.edges if e.seam))
# A strip on each side of a line, around its ends too if asked; faces with all edges given stay whole
for caps in (False, True):
    bm = net(4)
    line = [e for e in bm.edges if all(abs(v.co.x) < .01 and abs(v.co.y) < .6 for v in e.verts)]
    r = bmesh.ops.offset_edgeloops(bm, edges=line, use_cap_endpoint=caps)
    result.append([len(line), len(r['edges']), counts(bm), sorted(len(f.verts) for f in bm.faces)])
bm = net(2)
r = bmesh.ops.offset_edgeloops(bm, edges=bm.edges[:])
result.append([len(r['edges']), counts(bm)])`)).toEqual([[12, [16, 28, 14], [-1.0, -0.333, 0.333, 1.0]], [16, 28, 13], [16, 28, 13], [14, 25, 12], [[-1.0, -1.0], [-1.0, -0.5], [-1.0, 0.5]], [42, 120, 80], [[1, 3], [1, 4]], [2, 4, [31, 50, 20], [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5]], [2, 8, [33, 56, 24], [3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5]], [0, [9, 12, 4]]]);
  });

  test('a name of Blender\'s that is missing here says so and what to use, any other fails as in Blender', () => {
    const r = run(`import bpy, bmesh
def error(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {e.args[0]}"
cube = bpy.data.objects["Cube"]
result = [
    error(lambda: cube.particle_systems),
    error(lambda: cube.constraint),
    error(lambda: bpy.data.speakers),
    error(lambda: bpy.ops.object.origin_clear()),
    error(lambda: bpy.ops.object.origin_wipe()),
    error(lambda: bmesh.ops.create_monkey(bmesh.new())),
    error(lambda: bmesh.ops.wires(bmesh.new())),
    error(lambda: cube.modifiers.new("a", "CLOTH")),
    error(lambda: cube.modifiers.new("a", "CLOTHES")),
    error(lambda: cube.data.vertices.foo),
]`);
    const lacks = /^NotImplementedError: .* is not supported by this bpy/;
    expect(r).toEqual([
      expect.stringMatching(/^NotImplementedError: Object\.particle_systems is not supported .*linked copies/),
      `AttributeError: 'Object' object has no attribute 'constraint'`,
      expect.stringMatching(lacks),
      expect.stringMatching(lacks),
      expect.stringMatching(/^AttributeError: /),
      expect.stringMatching(lacks),
      expect.stringMatching(/^AttributeError: /),
      expect.stringMatching(lacks),
      expect.stringMatching(/^TypeError: ObjectModifiers\.new\(\): error with argument 2, "type" -  enum "CLOTHES" not found/),
      'AttributeError: bpy_prop_collection: attribute "foo" not found'
    ]);
  });

  test('a keyword the operator does not have is a TypeError, as in Blender', () => {
    expect(run(`import bpy\ntry:\n    bpy.ops.mesh.primitive_cube_add(nonsense=1)\n    result = ''\nexcept TypeError as e:\n    result = str(e)`)).toMatch(/keyword "nonsense" unrecognized/);
  });

  test('an n-gon is cut as Blender cuts it, and the glTF file is written', () => {
    const r = run(`import bpy, math, json
bpy.ops.wm.read_factory_settings(use_empty=True)
me = bpy.data.meshes.new("Oct")
me.from_pydata([(math.cos(i * math.pi / 4), math.sin(i * math.pi / 4), 0) for i in range(8)], [], [list(range(8))])
bpy.context.collection.objects.link(bpy.data.objects.new("Oct", me))
bpy.ops.export_scene.gltf(filepath="/tmp/oct.gltf", export_format="GLTF_SEPARATE")
g = json.load(open("/tmp/oct.gltf"))
result = [g["asset"]["generator"].startswith("Khronos"), [n["name"] for n in g["nodes"]], g["accessors"][g["meshes"][0]["primitives"][0]["indices"]]["count"]]`);
    expect(r).toEqual([true, ['Oct'], 18]);
  });

  test('GLTF_EMBEDDED writes one .gltf with its buffer inline, and an option not done here is named, not refused', () => {
    const r = run(`import bpy, json, os, io, contextlib
bpy.ops.wm.read_factory_settings()
out = io.StringIO()
with contextlib.redirect_stdout(out):
    bpy.ops.export_scene.gltf(filepath="/tmp/emb", export_format="GLTF_EMBEDDED", export_apply=True, export_cameras=True, export_draco_mesh_compression_enable=True, export_animations=False)
g = json.load(open("/tmp/emb.gltf"))
result = [g["buffers"][0]["uri"][:37], os.path.exists("/tmp/emb.bin"), "cameras" in g, "export_draco_mesh_compression_enable=true" in out.getvalue()]
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual(['data:application/octet-stream;base64,', false, true, true]);
  });
});

describe('pictures from files', () => {
  // A PNG of two by two in RGB, a JPEG and a WebP cut after the headers that say their sizes
  const setup = `import bpy, base64, json, struct, zlib, hashlib
bpy.ops.wm.read_factory_settings(use_empty=True)
part = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
png = b"\\x89PNG\\r\\n\\x1a\\n" + part(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0)) + part(b"IDAT", zlib.compress(bytes([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 51, 102, 153]))) + part(b"IEND", b"")
jpeg = bytes([255, 216, 255, 224, 0, 4, 0, 0, 255, 196, 0, 4, 0, 0, 255, 194, 0, 11, 8, 0, 48, 0, 64, 1, 1, 17, 0, 255, 217])
webp = b"RIFF" + struct.pack("<I", 22) + b"WEBPVP8X" + struct.pack("<IB3x", 10, 16) + bytes([63, 0, 0, 47, 0, 0]) + b"\\0" * 4
for name, data in (("a.png", png), ("b.jpg", jpeg), ("c.webp", webp), ("d.txt", b"no picture")):
    open("/tmp/" + name, "wb").write(data)
def use(image, target="Base Color"):
    mat = bpy.data.materials.new(image.name)
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    mat.node_tree.links.new(tex.outputs[0], mat.node_tree.nodes["Principled BSDF"].inputs[target])
    bpy.ops.mesh.primitive_plane_add()
    bpy.context.object.data.materials.append(mat)
def pictures(path):
    data = open(path, "rb").read()
    n = struct.unpack("<I", data[12:16])[0]
    g, rest = json.loads(data[20:20 + n]), data[28 + n:]
    views = [g["bufferViews"][i["bufferView"]] for i in g["images"]]
    return g, [rest[v.get("byteOffset", 0):][:v["byteLength"]] for v in views]
def failure(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {str(e)}"
`;

  test('have the size and pixels of the file, and go into the glTF as they are', () => {
    const r = run(`${setup}
images = [bpy.data.images.load("/tmp/" + n) for n in ("a.png", "b.jpg", "c.webp")]
twice = bpy.data.images.load("/tmp/a.png")
other = png.replace(b"IEND", b"IEND\\0")
open("/tmp/a.png", "wb").write(other)
rewritten = bpy.data.images.load("/tmp/a.png")
for image in (*images, twice, rewritten):
    use(image)
bpy.ops.export_scene.gltf(filepath="/tmp/pictures.glb")
g, files = pictures("/tmp/pictures.glb")
result = [[[i.name, *i.size, i.depth, i.file_format] for i in images], twice.name, bpy.data.images.load("/tmp/a.png", check_existing=True) == images[0], [round(x * 255) for x in images[0].pixels], files == [png, jpeg, webp, other], [[i["name"], i["mimeType"]] for i in g["images"]], g["extensionsRequired"]]`);
    expect(r).toEqual([
      [['a.png', 2, 2, 24, 'PNG'], ['b.jpg', 64, 48, 24, 'JPEG'], ['c.webp', 64, 48, 32, 'WEBP']],
      'a.png.001',
      true,
      [0, 0, 255, 255, 51, 102, 153, 255, 255, 0, 0, 255, 0, 255, 0, 255],
      true,
      [['a', 'image/png'], ['b', 'image/jpeg'], ['c', 'image/webp'], ['a', 'image/png']],
      ['EXT_texture_webp']
    ]);
  });

  test('keep changed pixels, and come back with the main file', () => {
    const r = run(`${setup}
kept, changed = bpy.data.images.load("/tmp/a.png"), bpy.data.images.load("/tmp/a.png")
changed.pixels[0:4] = (1, 1, 1, 1)
for image in (kept, changed):
    use(image)
def state():
    return [[i.name, i.filepath, i.is_dirty, *i.size, [round(x * 255) for x in i.pixels]] for i in bpy.data.images]
bpy.ops.export_scene.gltf(filepath="/tmp/pictures.glb")
g, files = pictures("/tmp/pictures.glb")
before = state()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/pictured.glb")
bpy.ops.wm.open_mainfile(filepath="/tmp/pictured.glb")
again = state()
bpy.ops.export_scene.gltf(filepath="/tmp/pictures2.glb")
bpy.data.images[0].name = "x"
beside = bpy.data.images.load("//a.png")
result = [before[1][5][:8], [f == png for f in files], [[*i[:2], *i[3:]] for i in again] == [[*i[:2], *i[3:]] for i in before], pictures("/tmp/pictures2.glb")[1] == files, [beside.filepath, beside.size[0]]]`);
    expect(r).toEqual([[255, 255, 255, 255, 51, 102, 153, 255], [true, false], true, true, ['//a.png', 2]]);
  });

  test('that cannot be read say so', () => {
    const r = run(`${setup}
load = bpy.data.images.load
result = [failure(f) for f in (load, lambda: load(3), lambda: load("/tmp/none.png"), lambda: load("/tmp/d.txt"), lambda: load("/tmp/b.jpg").pixels[0])]`);
    expect(r).toEqual([
      'TypeError: BlendDataImages.load(): required parameter "filepath" not specified',
      'TypeError: BlendDataImages.load(): error with argument 1, "filepath" -  Function.filepath expected a string type, not int',
      "RuntimeError: Error: Cannot read '/tmp/none.png': No such file or directory",
      expect.stringMatching(/^NotImplementedError: Reading \/tmp\/d\.txt, which is no picture this bpy reads,.*Pillow/s),
      expect.stringMatching(/^NotImplementedError: Reading the pixels of a JPEG image.*Pillow/s)
    ]);
  });
});

describe('baking', () => {
  // A cube whose material has a ramp over noise, and an image to bake it into; what a glTF holds of it, and what was printed while it was written
  const setup = `import bpy, io, contextlib, hashlib, json, struct
bpy.ops.wm.read_factory_settings()
bpy.context.scene.render.engine = "CYCLES"
cube = bpy.context.object
mat = bpy.data.materials.new("Rock")
cube.data.materials.clear()
cube.data.materials.append(mat)
nt = mat.node_tree
noise, ramp = nt.nodes.new("ShaderNodeTexNoise"), nt.nodes.new("ShaderNodeValToRGB")
ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[0].color = 0.4, (0.2, 0.05, 0.0, 1)
ramp.color_ramp.elements[1].position, ramp.color_ramp.elements[1].color = 0.6, (0.8, 0.6, 0.0, 1)
color = nt.nodes["Principled BSDF"].inputs["Base Color"]
nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
nt.links.new(ramp.outputs["Color"], color)
tex = nt.nodes.new("ShaderNodeTexImage")
tex.image = bpy.data.images.new("Rock", 64, 64)
nt.nodes.active = tex
def bake(**options):
    return bpy.ops.object.bake(**{"type": "DIFFUSE", "pass_filter": {"COLOR"}, "margin": 16, **options})
def link():
    nt.links.new(tex.outputs["Color"], color)
def export(**options):
    said = io.StringIO()
    with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
        bpy.ops.export_scene.gltf(filepath="/tmp/rock.glb", export_cameras=True, export_lights=True, **options)
    return pictures("/tmp/rock.glb"), said.getvalue()
def pictures(path):
    data = open(path, "rb").read()
    n = struct.unpack("<I", data[12:16])[0]
    g, rest = json.loads(data[20:20 + n]), data[28 + n:]
    views = [g["bufferViews"][i["bufferView"]] for i in g.get("images", [])]
    return g, [(i["name"], i["mimeType"], rest[v.get("byteOffset", 0):][:v["byteLength"]]) for i, v in zip(g.get("images", []), views)]
`;

  test('draws the ramp over the noise into the picture that the glTF then has', () => {
    const r = run(`${setup}
done = bake()
link()
(g, files), said = export()
open("/tmp/rock.png", "wb").write(files[0][2])
p = bpy.data.images.load("/tmp/rock.png").pixels[:]
red, green, blue = p[0::4], p[1::4], p[2::4]
shown = [r for r in red if r > 0.4]
result = [sorted(done), [f[:2] for f in files], g["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"], round(min(shown), 2), round(max(shown), 2), len({round(r, 2) for r in shown}) > 20, max(blue), min(g - r for r, g in zip(red, green)) < -0.2]`);
    expect(r).toEqual([['FINISHED'], [['Rock', 'image/png']], { index: 0 }, 0.47, 0.89, true, 0, true]);
  });

  test('is what the export asks for while nodes draw what the glTF cannot hold, and no more once the image is linked', () => {
    const r = run(`${setup}
(_, none), before = export()
bake()
unlinked = export()[1]
link()
result = [none, before, unlinked == before, export()[1]]`);
    expect(r).toEqual([[], expect.stringMatching(/^Warning: .*glTF has images only: Rock \(Color Ramp, Noise Texture\)\. Bake it: .*bpy\.ops\.object\.bake\(/m), true, '']);
  });

  test('is asked for when the nodes that draw are in a group, and the shaders a glTF cannot hold are named', () => {
    const r = run(`${setup}
def asked(kind, mute=False):
    m = bpy.data.materials["Rock"]
    t = m.node_tree
    t.nodes.clear()
    g = bpy.data.node_groups.new("Look", "ShaderNodeTree")
    g.interface.new_socket("Shader", in_out="OUTPUT", socket_type="NodeSocketShader")
    p, noise, out = (g.nodes.new(k) for k in ("ShaderNode" + kind, "ShaderNodeTexNoise", "NodeGroupOutput"))
    g.links.new(noise.outputs["Color"], p.inputs[0])
    g.links.new(p.outputs[0], out.inputs[0])
    noise.mute = mute
    n = t.nodes.new("ShaderNodeGroup")
    n.node_tree = g
    t.links.new(n.outputs[0], t.nodes.new("ShaderNodeOutputMaterial").inputs[0])
    return export()[1]
result = [asked("BsdfPrincipled"), asked("BsdfPrincipled", mute=True), asked("BsdfGlossy", mute=True)]`);
    expect(r).toEqual([expect.stringMatching(/images only: Rock \(Noise Texture\)/), '', expect.stringMatching(/^Warning: these shaders are not in the file.* Rock \(Glossy BSDF\)\. Make the surface/)]);
  });

  test('comes back with the main file, which holds the picture once', () => {
    const r = run(`${setup}
bake()
link()
def state():
    i = bpy.data.images["Rock"]
    return [i.size[:], hashlib.sha256(repr(i.pixels[:]).encode()).hexdigest()]
before = state()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/rock-main.glb")
g, files = pictures("/tmp/rock-main.glb")
kept = g["extras"]["bpy"]["data"]["images"][0]
bpy.ops.wm.open_mainfile(filepath="/tmp/rock-main.glb")
nodes = bpy.data.materials["Rock"].node_tree.nodes
result = [state() == before, nodes.active.name, len(files), [k for k in ("pixels", "packed") if k in kept], "bytes" in kept["file"]]`);
    expect(r).toEqual([true, 'Image Texture', 1, [], false]);
  });

  test('refuses what needs light, saying what to use, and leaves the image as it was', () => {
    const r = run(`${setup}
def failure(**options):
    try:
        return bpy.ops.object.bake(**options)
    except Exception as e:
        return f"{type(e).__name__}: {e}"
result = [failure(**o) for o in ({"type": "AO"}, {"type": "COMBINED"}, {}, {"type": "DIFFUSE"})] + [tex.image.is_dirty]`);
    const material: unknown = expect.stringMatching(/^NotImplementedError: .*Bake the material: 'DIFFUSE' with pass_filter=\{'COLOR'\}/s);
    expect(r).toEqual([material, material, material, expect.stringMatching(/^NotImplementedError: .*pass_filter=\{'COLOR'\}/s), false]);
  });

  test('draws the shape of the other selected objects into the normals and the colors of the active one', () => {
    const r = run(`${setup}
mat.node_tree.links.remove(color.links[0])
color.default_value = (0, 0, 1, 1)
ball = bpy.data.objects.new("Ball", bpy.data.meshes.new("Ball"))
import bmesh
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=0.5)
for f in bm.faces:
    f.smooth = True
bm.to_mesh(ball.data)
bpy.context.collection.objects.link(ball)
red = bpy.data.materials.new("Red")
red.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (1, 0, 0, 1)
ball.data.materials.append(red)
bpy.ops.mesh.primitive_plane_add()
flat = bpy.context.object
flat.data.materials.append(mat)
ball.select_set(True)
def look(**options):
    tex.image = bpy.data.images.new("Low", 32, 32)
    tex.image.colorspace_settings.name = "Non-Color"
    bake(use_selected_to_active=True, cage_extrusion=1, margin=0, **options)
    p = tex.image.pixels[:]
    return [[round(x, 1) for x in p[(y * 32 + x) * 4:][:4]] for x, y in ((0, 0), (16, 16), (21, 16), (10, 16))]
result = [look(type="NORMAL"), look(), look(max_ray_distance=0.2)]`);
    const [flat, none] = [[0.5, 0.5, 1, 1], [0, 0, 0, 0]];
    expect(r).toEqual([[flat, [0.5, 0.5, 1, 1], [0.8, 0.5, 0.9, 1], [0.2, 0.5, 0.9, 1]], [none, ...Array.from({ length: 3 }, () => [1, 0, 0, 1])], [none, none, none, none]]);
  });

  test('is a JPEG with export_image_format=\'JPEG\' only where no alpha is used', () => {
    const r = run(`${setup}
bake()
link()
clear = bpy.data.images.new("Clear", 8, 8, alpha=True)
clear.pixels = [0.5, 0.5, 0.5, 0.25] * 64
leaf = bpy.data.materials.new("Leaf")
n = leaf.node_tree.nodes.new("ShaderNodeTexImage")
n.image = clear
for out, into in (("Color", "Base Color"), ("Alpha", "Alpha")):
    leaf.node_tree.links.new(n.outputs[out], leaf.node_tree.nodes["Principled BSDF"].inputs[into])
bpy.ops.mesh.primitive_plane_add()
bpy.context.object.data.materials.append(leaf)
result = [[[*f[:2], f[2][:3].hex()] for f in export(**o)[0][1]] for o in ({}, {"export_image_format": "JPEG"})]`);
    const [png, jpeg] = [['image/png', '89504e'], ['image/jpeg', 'ffd8ff']];
    expect(r).toEqual([[['Rock', ...png], ['Clear', ...png]], [['Rock', ...jpeg], ['Clear', ...png]]]);
  });

  test('gives the same bytes each time', () => {
    const script = `${setup}
bake()
bake(type="NORMAL", use_clear=False)
link()
result = [hashlib.sha256(f[2]).hexdigest() for f in export()[0][1]] + [hashlib.sha256(open("/tmp/rock.glb", "rb").read()).hexdigest()]`;
    const first = run(script);
    expect(first).toHaveLength(2);
    expect(run(script)).toEqual(first);
  });
});

describe('the main file', () => {
  const setup = `import bpy, json, math
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
cube["part"] = "body"
cube.rotation_mode = "XZY"
cube.rotation_euler = (0.1, 0.2, 0.3)
mat = bpy.data.materials["Material"]
mat.node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value = 0.25
bpy.ops.mesh.primitive_cylinder_add(vertices=8, location=(2, 0, 0))
cyl = bpy.context.active_object
cyl.parent = cube
area = bpy.data.objects.new("Area", bpy.data.lights.new("Area", "AREA"))
area.data.size = 2.5
bpy.context.collection.objects.link(area)
`;
  const state = `
def state():
    o = {x.name: [x.type, x.parent.name if x.parent else None, [round(v, 4) for v in x.matrix_world.translation], x.rotation_mode, [round(v, 4) for v in x.rotation_euler], dict(x.items()) if x.type == "MESH" else None] for x in bpy.data.objects}
    me = {m.name: [len(m.vertices), len(m.polygons), sorted(len(p.vertices) for p in m.polygons)[-1]] for m in bpy.data.meshes}
    return [o, me, round(bpy.data.materials["Material"].node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value, 4), bpy.data.lights["Area"].type, round(bpy.data.lights["Area"].size, 4), bpy.context.active_object.name, sorted(x.name for x in bpy.context.selected_objects), bpy.context.scene.world.name]
`;

  test('keeps drivers, which look at objects, shape keys and the nodes of a material, and leaves alone what one moves by an expression that is no arithmetic', () => {
    const r = run(`import bpy, io, contextlib
bpy.ops.wm.read_factory_settings()
cube, light = bpy.data.objects["Cube"], bpy.data.objects["Light"]
cube.shape_key_add(name="Basis")
cube.shape_key_add(name="Up").value = 0.25
rough = cube.active_material.node_tree.nodes["Principled BSDF"].inputs["Roughness"]
def drive(of, path, index, expression, id_type, of_id, at):
    d = of.driver_add(path, index).driver
    d.expression = expression
    v = d.variables.new()
    v.targets[0].id_type, v.targets[0].id, v.targets[0].data_path = id_type, of_id, at
drive(light, "location", 0, "var * 8", "KEY", cube.data.shape_keys, 'key_blocks["Up"].value')
drive(light, "location", 1, "var + 1", "NODETREE", cube.active_material.node_tree, 'nodes["Principled BSDF"].inputs["Roughness"].default_value')
drive(rough, "default_value", -1, "var / 10", "OBJECT", light, "location.x")
light.location.z = 7
drive(light, "location", 2, "noise.noise((var, 0, 0))", "OBJECT", cube, "location.x")
said = io.StringIO()
with contextlib.redirect_stdout(said):
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
def state():
    bpy.context.view_layer.update()
    o = bpy.data.objects["Light"]
    return [[round(x, 4) for x in o.location], [(c.data_path, c.array_index, c.driver.expression, [t.id_type for v in c.driver.variables for t in v.targets], getattr(c.driver.variables[0].targets[0].id, 'name', None)) for c in o.animation_data.drivers]]
before = state()
for path in ("/tmp/driven.glb", "/tmp/driven.blend"):
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    assert state() == before, (path, state(), before)
result = [before[0], [x[3:] for x in before[1]], said.getvalue()]`);
    expect(r).toEqual([[2, 1.2, 7], [[['KEY'], 'Key'], [['NODETREE'], 'Shader Nodetree'], [['OBJECT'], 'Cube']], expect.stringContaining('is not worked out by this bpy, and what it moves stays as it is: "noise.noise((var, 0, 0))"')]);
  });

  test('says what drivers move that stands still in a glTF', () => {
    const r = run(`import bpy, io, contextlib
bpy.ops.wm.read_factory_settings()
cube, light = bpy.data.objects["Cube"], bpy.data.objects["Light"]
cube.shape_key_add(name="Basis")
up = cube.shape_key_add(name="Up")
for f in (0, 10):
    cube.location.x = f
    cube.keyframe_insert("location", index=0, frame=f)
for of, path, i, expression in ((light, "location", 1, "var"), (up, "value", -1, "var / 10"), (cube.active_material, "metallic", -1, "frame / 10"), (light.data, "energy", -1, "50")):
    d = of.driver_add(path, i).driver
    d.expression = expression
    v = d.variables.new()
    v.targets[0].id, v.targets[0].data_path = (cube if expression != "50" else bpy.data.objects["Camera"]), "location.x"
said = io.StringIO()
with contextlib.redirect_stdout(said):
    bpy.ops.export_scene.gltf(filepath="/tmp/a.glb", export_lights=True, export_cameras=True)
result = said.getvalue().splitlines()`);
    expect(r).toEqual([
      'Warning: what moves in Material (metallic) stands still in the file, as in Blender: glTF holds the movement of objects, bones and shape keys only.',
      "Warning: Light follows what moves by constraints or drivers, but has no key of its own and does not move in the file, as in Blender. Pass export_animation_mode='SCENE', or key it too.",
      "Warning: drivers move the shape keys of Cube, but not in the file, as in Blender: they have no keys, and their object is no child of an armature that has. Pass export_animation_mode='SCENE', or key them too."
    ]);
  });

  test('keeps the keys of materials, their nodes, lights and modifiers, whose movement the export says is not in the glTF', () => {
    const r = run(`import bpy, io, contextlib
bpy.ops.wm.read_factory_settings()
cube, light = bpy.data.objects["Cube"], bpy.data.objects["Light"]
material = cube.active_material
rough = material.node_tree.nodes["Principled BSDF"].inputs["Roughness"]
bevel = cube.modifiers.new("Round", "BEVEL")
def keys(of, path, *values):
    for i, v in enumerate(values):
        setattr(of, path, v)
        of.keyframe_insert(path, frame=1 + 10 * i)
keys(rough, "default_value", 0, 1)
keys(material, "metallic", 0.5, 0.5)
keys(light.data, "energy", 10, 30)
keys(bevel, "segments", 1, 5)
keys(bevel, "show_viewport", True, False)
def state():
    out = []
    for f in (1, 6, 10, 11):
        bpy.context.scene.frame_set(f)
        m, l, c = bpy.data.materials["Material"], bpy.data.lights["Light"], bpy.data.objects["Cube"].modifiers["Round"]
        out.append((round(m.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value, 4), round(l.energy, 4), c.segments, c.show_viewport))
    return out
before = state()
for path in ("/tmp/moves.glb", "/tmp/moves.blend"):
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    assert state() == before, (path, state())
said = io.StringIO()
with contextlib.redirect_stdout(said):
    bpy.ops.export_scene.gltf(filepath="/tmp/moves_out.glb", export_apply=True, export_cameras=True, export_lights=True)
result = [said.getvalue().split(" stands")[0], before, bpy.data.materials["Material"].node_tree.animation_data.action_slot.identifier]`);
    expect(r).toEqual(['Warning: what moves in Cube (modifiers["Round"].segments, modifiers["Round"].show_viewport); Light (energy); the nodes of Material (nodes["Principled BSDF"].inputs[2].default_value)', [[0, 10, 1, true], [0.5, 20, 3, true], [0.972, 29.44, 5, true], [1, 30, 5, false]], 'NTShader Nodetree']);
  });

  test('of before F-curves had modifiers and handles of all kinds opens with its cycles and automatic keys', () => {
    const r = run(`import bpy, json, struct
bpy.ops.wm.read_factory_settings(use_empty=True)
o = bpy.data.objects.new("Empty", None)
bpy.context.collection.objects.link(o)
for f in (1, 11):
    o.location.x = f
    o.keyframe_insert("location", index=0, frame=f)
bpy.ops.wm.save_as_mainfile(filepath="/tmp/old.glb")
raw = open("/tmp/old.glb", "rb").read()
size = struct.unpack("<I", raw[12:16])[0]
g = json.loads(raw[20:20 + size])
curve = g["extras"]["bpy"]["data"]["actions"][0]["slots"][0]["curves"][0]
curve["cycles"] = {"before": "NONE", "after": "MIRROR", "timesBefore": 0, "timesAfter": 2}
curve["keys"][1]["free"] = True
text = json.dumps(g).encode()
text += b" " * (-len(text) % 4)
with open("/tmp/old.glb", "wb") as f:
    f.write(raw[:8] + struct.pack("<I", len(raw) - size + len(text)) + struct.pack("<I", len(text)) + raw[16:20] + text + raw[20 + size:])
bpy.ops.wm.open_mainfile(filepath="/tmp/old.glb")
c = bpy.data.actions[0].layers[0].strips[0].channelbags[0].fcurves[0]
result = [[(m.type, m.mode_before, m.mode_after, m.cycles_after) for m in c.modifiers], [k.handle_right_type for k in c.keyframe_points]]`);
    expect(r).toEqual([[['CYCLES', 'NONE', 'MIRROR', 2]], ['AUTO_CLAMPED', 'AUTO']]);
  });

  test('opens as it was saved, as .gltf and as .glb', () => {
    for (const ext of ['gltf', 'glb']) {
      const r = run(`${setup}${state}
before = state()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/main.${ext}")
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.open_mainfile(filepath="/tmp/main.${ext}")
result = [before == state(), state(), bpy.data.filepath]`);
      const got: unknown[] = Array.isArray(r) ? r : [];
      const [same, after, path] = got;
      expect(after).toBeTruthy();
      expect(same).toBe(true);
      expect(path).toBe(`/tmp/main.${ext}`);
    }
  });

  test('takes the transforms another tool changed in the plain glTF, and keeps the rest', () => {
    const r = run(`${setup}${state}
bpy.ops.wm.save_as_mainfile(filepath="/tmp/edited.gltf")
before = state()
g = json.load(open("/tmp/edited.gltf"))
for n in g["nodes"]:
    if n["name"] == "Cube":
        n["translation"] = [1.0, 2.0, -3.0]
json.dump(g, open("/tmp/edited.gltf", "w"))
bpy.ops.wm.open_mainfile(filepath="/tmp/edited.gltf")
after = state()
cube = bpy.data.objects["Cube"]
result = [[round(v, 4) for v in cube.location], cube.rotation_mode, [round(v, 4) for v in cube.rotation_euler], after[1] == before[1], after[0]["Light"] == before[0]["Light"], [round(v, 4) for v in bpy.data.objects["Cylinder"].matrix_world.translation]]`);
    expect(r).toEqual([[1, 3, 2], 'XZY', [0.1, 0.2, 0.3], true, true, expect.any(Array)]);
  });

  test('takes the camera, light, look and visibility another tool changed, into the nodes that are there; what it added beside, with a name taken too', () => {
    const r = run(`${setup}
tree = mat.node_tree
bsdf = tree.nodes["Principled BSDF"]
noise = tree.nodes.new("ShaderNodeTexNoise")
tree.links.new(noise.outputs[0], bsdf.inputs["Roughness"])
bpy.context.scene["mood"] = "calm"
bpy.ops.wm.save_as_mainfile(filepath="/tmp/changed.gltf")
g = json.load(open("/tmp/changed.gltf"))
named = lambda kind, name: next(x for x in g[kind] if x["name"] == name)
named("cameras", "Camera")["perspective"]["yfov"] = 1
named("cameras", "Camera")["extras"] = {"fStop": 2, "focusDistance": 4}
light = next(x for x in g["extensions"]["KHR_lights_punctual"]["lights"] if x["name"] == "Light")
light["intensity"] *= 2
named("nodes", "Cylinder").setdefault("extensions", {})["KHR_node_visibility"] = {"visible": False}
named("materials", "Material")["pbrMetallicRoughness"].update(baseColorFactor=[1, 0, 0, 1])
named("materials", "Material")["pbrMetallicRoughness"].pop("metallicFactor", None)
g["scenes"][0]["extras"]["render"] = {"samples": 32}
del g["scenes"][0]["extras"]["mood"]
g["materials"].append({"name": "Material", "pbrMetallicRoughness": {"baseColorFactor": [0, 1, 0, 1]}})
g["meshes"].append({"name": "Cube", "primitives": [{**g["meshes"][0]["primitives"][0], "material": len(g["materials"]) - 1}]})
g["nodes"].append({"name": "Cube", "mesh": len(g["meshes"]) - 1, "translation": [0, 1, 0]})
g["scenes"][0]["nodes"].append(len(g["nodes"]) - 1)
json.dump(g, open("/tmp/changed.gltf", "w"))
bpy.ops.wm.open_mainfile(filepath="/tmp/changed.gltf")
D, s = bpy.data, bpy.context.scene
cam, bsdf = D.cameras["Camera"], D.materials["Material"].node_tree.nodes["Principled BSDF"]
r = lambda v: [round(x, 3) for x in v]
result = [cam.dof.use_dof, cam.dof.aperture_fstop, cam.dof.focus_distance, round(D.lights["Light"].energy), D.objects["Cylinder"].hide_render, r(bsdf.inputs["Base Color"].default_value), bsdf.inputs["Metallic"].default_value, bsdf.inputs["Roughness"].is_linked, round(bsdf.inputs["Coat Weight"].default_value, 3),
    s["render"].to_dict(), "mood" in s, [o.name for o in D.objects if o.name.startswith("Cube")], r(D.objects["Cube.001"].location), r(D.objects["Cube.001"].active_material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value)]`);
    expect(r).toEqual([true, 2, 4, 2000, true, [1, 0, 0, 1], 1, true, 0.25, { samples: 32 }, false, ['Cube', 'Cube.001'], [0, 0, 1], [0, 1, 0, 1]]);
  });

  test('lights keep their energies through the main file and through a plain glTF, in units a viewer without exposure can show', () => {
    const r = run(`import bpy, json
bpy.ops.wm.read_factory_settings(use_empty=True)
for kind in ("SUN", "POINT", "SPOT"):
    light = bpy.data.lights.new(kind, kind)
    light.energy = 3
    bpy.context.collection.objects.link(bpy.data.objects.new(kind, light))
bpy.ops.wm.save_as_mainfile(filepath="/tmp/lit.gltf")
bpy.ops.export_scene.gltf(filepath="/tmp/plain_lit.gltf", export_format="GLTF_SEPARATE", export_lights=True)
def intensities(path):
    return [round(l["intensity"], 4) for l in json.load(open(path))["extensions"]["KHR_lights_punctual"]["lights"]]
result = [intensities("/tmp/lit.gltf"), intensities("/tmp/plain_lit.gltf")]
bpy.ops.wm.open_mainfile(filepath="/tmp/lit.gltf")
result.append([l.energy for l in bpy.data.lights])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath="/tmp/plain_lit.gltf")
result.append([l.energy for l in bpy.data.lights])`);
    expect(r).toEqual([[0.2387, 0.2387, 3], [0.2387, 0.2387, 3], [3, 3, 3], [3, 3, 3]]);
  });

  test('bpy_extras.anim_utils finds the F-curves of a slot; the other helpers are refused by name', () => {
    const r = run(`import bpy
from bpy_extras import anim_utils
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
cube.keyframe_insert("location", frame=1)
anim = cube.animation_data
bag = anim_utils.action_get_channelbag_for_slot(anim.action, anim.action_slot)
def error(code):
    try:
        exec(code)
    except NotImplementedError as e:
        return str(e)
result = [len(bag.fcurves), error("from bpy_extras import object_utils"), error("anim_utils.bake_action")]`);
    expect(r).toEqual([3, expect.stringMatching(/bpy_extras.object_utils is not supported/), expect.stringMatching(/keyframe_insert/)]);
  });

  test('color attributes and images show in the glTF, and come back with the main file', () => {
    const r = run(`import bpy, json, struct
bpy.ops.wm.read_factory_settings(use_empty=True)
me = bpy.data.meshes.new("M")
me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0)], [], [(0, 1, 2)])
me.uv_layers.new(name="UV")
for name, kind, domain in (("Tint", "FLOAT_COLOR", "POINT"), ("Bytes", "BYTE_COLOR", "CORNER")):
    me.color_attributes.new(name, kind, domain).data[1].color = (0.2, 0.4, 0.6, 1)
me.color_attributes.render_color_index = 1
img = bpy.data.images.new("Pic", 2, 1, alpha=True)
img.pixels = [1, 0, 0, 1, 0, 1, 0, 0.5]
img.pack()
mat = bpy.data.materials.new("Mat")
tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
tex.image = img
color = mat.node_tree.nodes.new("ShaderNodeVertexColor")
color.layer_name = "Tint"
mix = mat.node_tree.nodes.new("ShaderNodeMix")
mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
mix.inputs[0].default_value = 1
link = mat.node_tree.links.new
link(color.outputs[0], mix.inputs[6])
link(tex.outputs[0], mix.inputs[7])
link(mix.outputs[2], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
me.materials.append(mat)
bpy.context.collection.objects.link(bpy.data.objects.new("O", me))
def state():
    me, img = bpy.data.meshes["M"], bpy.data.images["Pic"]
    node = next(n for n in bpy.data.materials["Mat"].node_tree.nodes if n.type == "TEX_IMAGE")
    return [[(c.name, c.data_type, c.domain, [tuple(d.color) for d in c.data]) for c in me.color_attributes], me.color_attributes.render_color_index, img.pixels[:], img.packed_file.size > 0, node.image == img]
before = state()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/shown.gltf")
g = json.load(open("/tmp/shown.gltf"))
bpy.ops.wm.open_mainfile(filepath="/tmp/shown.gltf")
attributes = g["meshes"][0]["primitives"][0]["attributes"]
result = [before == state(), sorted(attributes), [g["accessors"][attributes[k]]["componentType"] for k in ("COLOR_0", "COLOR_1")], g["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"], g["images"][0]["name"]]`);
    expect(r).toEqual([true, ['COLOR_0', 'COLOR_1', 'NORMAL', 'POSITION', 'TEXCOORD_0'], [5126, 5123], { index: 0 }, 'Pic']);
  });

  test('keyed objects are sampled into the glTF, stand at the current frame after, and come back with the main file', () => {
    const r = run(`import bpy, json
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 10
o = bpy.data.objects.new("O", None)
scene.collection.objects.link(o)
for frame, x in ((0, 0), (2, 1), (4, 4)):
    o.location.x = x
    o.keyframe_insert("location", frame=frame)
fcurves = o.animation_data.action.layers[0].strips[0].channelbags[0].fcurves
fcurves.find("location").keyframe_points[1].interpolation = "LINEAR"
fcurves[0].modifiers.new("CYCLES").mode_after = "MIRROR"
scene.frame_set(3)
o.location.x = 9
def state():
    a = o.animation_data
    c = a.action.layers[0].strips[0].channelbag(a.action_slot).fcurves[0]
    return [o.location[:], a.action.name, a.action_slot.identifier, [(k.co[:], k.interpolation) for k in c.keyframe_points], c.modifiers[0].mode_after, scene.render.fps, scene.frame_current]
before = state()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/moving.gltf")
kept = before == state()
bpy.ops.wm.open_mainfile(filepath="/tmp/moving.gltf")
scene, o = bpy.context.scene, bpy.data.objects["O"]
opened = before == state()
bpy.ops.export_scene.gltf(filepath="/tmp/moved.gltf", export_format="GLTF_SEPARATE")
g = json.load(open("/tmp/moved.gltf"))
a = g["animations"][0]
result = [kept, opened, o.location.x, a["name"], [c["target"] for c in a["channels"]], g["accessors"][a["samplers"][0]["input"]]["max"], "translation" in g["nodes"][0]]`);
    expect(r).toEqual([true, true, 2.5, 'OAction', [{ node: 0, path: 'translation' }], [Math.fround(0.4)], false]);
  });

  test('a key that cannot be set says why, as Blender does or by what to use', () => {
    const r = run(`import bpy
def failure(f):
    try:
        f()
    except Exception as e:
        return f"{type(e).__name__}: {str(e)[:90]}"
bpy.ops.wm.read_factory_settings()
o = bpy.data.objects["Cube"]
o.keyframe_insert("location", frame=1)
o.keyframe_insert("location", frame=5)
curve = o.animation_data.action.layers[0].strips[0].channelbags[0].fcurves[0]
curve.keyframe_points[0].co.y = 3
result = [failure(f) for f in (lambda: o.keyframe_insert("location.x"), lambda: o.keyframe_insert("nothing"), lambda: o.keyframe_insert("name"), lambda: o.keyframe_insert("location", index=3), lambda: o.active_material.keyframe_insert("surface_render_method"), lambda: bpy.context.scene.frame_set(1), lambda: o.animation_data.action.fcurves)]`);
    expect(r).toEqual([
      'ValueError: bpy_struct.keyframe_insert() path includes index, must be a separate argument',
      'TypeError: bpy_struct.keyframe_insert() property "nothing" not found',
      'TypeError: bpy_struct.keyframe_insert() property "name" not animatable',
      'TypeError: bpy_struct.keyframe_insert() index out of range "location", given 3, array length is 3',
      expect.stringContaining('NotImplementedError: Keying surface_render_method is not supported'),
      expect.stringContaining('NotImplementedError: Moving the keys of an F-curve without updating it'),
      "AttributeError: 'Action' object has no attribute 'fcurves'"
    ]);
  });

  test('shape keys come back with the main file, whose morph targets are what the modifiers, vertex groups and relative keys make of them', () => {
    const r = run(`import bpy, json, os
bpy.ops.wm.read_factory_settings()
o = bpy.context.object
o.data.materials.clear()
def key(name, x, **kw):
    k = o.shape_key_add(name=name, from_mix=False)
    for p in k.data:
        p.co.x += x
    for n, v in kw.items():
        setattr(k, n, v)
    return k
o.shape_key_add(name="Basis")
half = o.vertex_groups.new(name="Half")
half.add(range(8), 0.5, "REPLACE")
wide = key("Wide", 1, value=0.25)
key("More", 3, vertex_group="Half", value=0, slider_min=-2)
key("On", 2, relative_key=wide, value=0)
o.modifiers.new("Solidify", "SOLIDIFY").thickness = 0.1
for f, v in ((1, 0), (5, 1)):
    wide.value = v
    wide.keyframe_insert("value", frame=f)
bpy.context.scene.frame_set(2)
def state():
    sk = o.data.shape_keys
    slot = sk.animation_data.action_slot.identifier
    return [sk.name, slot, [[k.name, k.value, k.slider_min, k.vertex_group, k.relative_key.name, k.data[0].co[:]] for k in sk.key_blocks]]
before = state()
bpy.ops.wm.save_as_mainfile(filepath="/tmp/shapes.gltf")
g = json.load(open("/tmp/shapes.gltf"))
mesh = next(m for m in g["meshes"] if m["name"] == "Cube")
most = [g["accessors"][t["POSITION"]]["max"][0] for t in mesh["primitives"][0]["targets"]]
bpy.ops.wm.open_mainfile(filepath="/tmp/shapes.gltf")
o = bpy.context.object
opened = state() == before
o.modifiers.clear()
o.modifiers.new("Weld", "WELD").merge_threshold = 1
for k in o.data.shape_keys.key_blocks[1:]:
    for p in k.data:
        p.co.x *= 0.2
bpy.ops.wm.save_as_mainfile(filepath="/tmp/shapes.gltf")
g = json.load(open("/tmp/shapes.gltf"))
result = [opened, mesh["extras"]["targetNames"], mesh["weights"], most, [c["target"]["path"] for c in g["animations"][0]["channels"]] if "animations" in g else None, "targets" in next(m for m in g["meshes"] if m["name"] == "Cube")["primitives"][0]]`);
    expect(r).toEqual([true, ['Wide', 'More', 'On'], [expect.closeTo(0.15625, 4), 0, 0], [1, 1.5, 1], null, false]);
  });

  test('custom normals and attributes come back with the main file, and the modifiers have them', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
me = bpy.context.object.data
me.shade_smooth()
me.normals_split_custom_set_from_vertices([(0, 0, 1)] * 8)
a = me.attributes.new("height", "FLOAT", "POINT")
a.data.foreach_set("value", [i * 0.5 for i in range(8)])
me.attributes.new("kind", "INT", "FACE").data[2].value = 7
me.attributes.new("wet", "BOOLEAN", "CORNER").data[5].value = True
bpy.ops.wm.save_as_mainfile(filepath="/tmp/attributes.gltf")
bpy.ops.wm.open_mainfile(filepath="/tmp/attributes.gltf")
o = bpy.context.object
me = o.data
def state(me):
    return [me.has_custom_normals, sorted({tuple(round(x, 3) for x in n.vector) for n in me.corner_normals}), [x.value for x in me.attributes["height"].data], [x.value for x in me.attributes["kind"].data], [i for i, x in enumerate(me.attributes["wet"].data) if x.value]]
opened = state(me)
o.modifiers.new("Array", "ARRAY").count = 2
result = [opened, state(o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data)]`);
    const heights = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
    expect(r).toEqual([
      [true, [[0, 0, 1]], heights, [0, 0, 7, 0, 0, 0], [5]],
      [true, [[0, 0, 1]], [...heights, ...heights], [0, 0, 7, 0, 0, 0, 0, 0, 7, 0, 0, 0], [5, 29]]
    ]);
  });

  test('attributes this bpy does not carry are refused by name', () => {
    const r = run(`import bpy
A = bpy.context.object.data.attributes
result = []
for what in (lambda: A.new("a", "QUATERNION", "POINT"), lambda: A.new("a", "FLOAT_COLOR", "FACE"), lambda: A.new("bevel_weight_edge", "FLOAT", "EDGE"), lambda: A.new("a", "FLOAT", "CURVE"), lambda: A.remove(A["position"])):
    try:
        what()
        result.append(None)
    except Exception as e:
        result.append(f"{type(e).__name__}: {e}")`);
    expect(r).toEqual([
      expect.stringMatching(/^NotImplementedError: .*QUATERNION/),
      expect.stringMatching(/^NotImplementedError: /),
      expect.stringMatching(/^NotImplementedError: .*bevel_weight_edge/),
      expect.stringMatching(/^RuntimeError: .*domain not supported/),
      expect.stringMatching(/^RuntimeError: .*required and cannot be removed/)
    ]);
  });

  test('shape keys go on moving under modifiers in a glTF where each keeps the faces, and what they lose is said', () => {
    const said: string[] = [];
    py.setStdout({ batched: (line) => said.push(line) });
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
o = bpy.context.object
for name in ("Basis", "Up"):
    o.shape_key_add(name=name).vertex_group = "Top"
bpy.ops.export_scene.gltf(filepath="/tmp/a.glb")
up = o.data.shape_keys.key_blocks["Up"]
up.vertex_group = ""
up.value = 0.5
for p in up.data:
    p.co.z = max(p.co.z, 0.999)
def targets():
    bpy.ops.export_scene.gltf(filepath="/tmp/a.glb", export_apply=True)
    raw = open("/tmp/a.glb", "rb").read()
    mesh = json.loads(raw[20:20 + int.from_bytes(raw[12:16], "little")])["meshes"][0]
    return [mesh.get("weights"), len(mesh["primitives"][0].get("targets", []))]
o.modifiers.new("Subdivision", "SUBSURF")
result = [targets()]
o.modifiers.new("Weld", "WELD").merge_threshold = 0.1
result.append(targets())`);
    py.setStdout({});
    expect(r).toEqual([[[0.5], 1], [null, 0]]);
    expect(said.filter((l) => l.includes('shape keys'))).toEqual([
      expect.stringContaining('the shape keys of Cube are in the file without their vertex_group and relative_key'),
      expect.stringContaining('the shape keys of Cube do not move in the file: the modifiers make other faces from some of them')
    ]);
  });

  test('an image that would come out other than in Blender says so', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
def failure(f):
    try:
        f()
    except Exception as e:
        return f"{type(e).__name__}: {str(e)[:75]}"
img = bpy.data.images.new("I", 2, 1)
def short():
    img.pixels = [1, 2, 3]
def resize():
    img.pixels[0:4] = [1]
result = [failure(f) for f in (short, resize, lambda: img.pixels.foreach_set([0]), lambda: bpy.data.images.load("/x.png"), lambda: bpy.data.images.new("X"))]`);
    expect(r).toEqual([
      'ValueError: bpy_struct: item.attr = val: Image.pixels: array length cannot be changed t',
      "TypeError: bpy_prop_array[slice] = value: re-sizing bpy_struct arrays isn't supported",
      'TypeError: expected sequence size 8, got 1',
      "RuntimeError: Error: Cannot read '/x.png': No such file or directory",
      'TypeError: BlendDataImages.new(): required parameter "width" not specified'
    ]);
  });

  // A rig of two bones that move a tube, the upper one keyed
  const RIG = `import bpy, json, math
bpy.ops.wm.read_factory_settings(use_empty=True)
rig = bpy.data.objects.new("Rig", bpy.data.armatures.new("Bones"))
bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
low, up = (rig.data.edit_bones.new(n) for n in ("Low", "Up"))
low.tail, up.tail = (0, 0, 1), (0, 0, 2)
up.parent, up.use_connect = low, True
bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.2, depth=2, location=(0, 0, 1))
tube = bpy.context.object
tube.name = "Tube"
rig.select_set(True)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.parent_set(type="ARMATURE_AUTO")
rig.data.bones.active = rig.data.bones["Up"]
bend = rig.pose.bones["Up"]
bend.rotation_mode = "XYZ"
def key():
    for frame, angle in ((1, 0), (11, 1)):
        bend.rotation_euler.x = angle
        bend.keyframe_insert("rotation_euler", frame=frame)
`;
  const FAILURE = `def failure(f):
    try:
        f()
    except Exception as e:
        return f"{type(e).__name__}: {str(e)[:150]}"
`;

  test('a posed armature and what it moves come back with the main file, and go on being changed', () => {
    const r = run(`${RIG}
key()
ring = bpy.data.objects.new("Ring", None)
bpy.context.collection.objects.link(ring)
ring.parent, ring.parent_type, ring.parent_bone = rig, "BONE", "Up"
bpy.context.scene.frame_set(6)
def state():
    rig, tube = bpy.data.objects["Rig"], bpy.data.objects["Tube"]
    bend = rig.pose.bones["Up"]
    ends = [round(x, 4) for x in (*bend.tail, *bpy.data.objects["Ring"].matrix_world.translation, *tube.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices[1].co)]
    return [rig.data.name, [(b.name, b.head_local[:], b.use_connect) for b in rig.data.bones], bend.rotation_mode, ends, tube.modifiers[0].object.name, [g.name for g in tube.vertex_groups], [(g.group, g.weight) for v in tube.data.vertices for g in v.groups], tube.vertex_groups.active.name, rig.data.bones.active.name, rig.mode]
before = state()
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.wm.save_as_mainfile(filepath="/tmp/rig.glb")
mode = rig.mode
bpy.ops.wm.open_mainfile(filepath="/tmp/rig.glb")
same = before == state()
rig, tube = bpy.data.objects["Rig"], bpy.data.objects["Tube"]
bpy.ops.object.mode_set(mode="EDIT")
tip = rig.data.edit_bones.new("Tip")
tip.head, tip.tail, tip.parent = (0, 0, 2), (0, 0, 2.5), rig.data.edit_bones["Up"]
bpy.ops.object.mode_set(mode="OBJECT")
tube.vertex_groups.new(name="Tip").add([1], 0.5, "REPLACE")
lean = (0, -math.sin(0.5), 1 + math.cos(0.5))
result = [all(abs(x - y) < 1e-4 for x, y in zip(before[3], lean)), mode, same, [b.name for b in rig.pose.bones], tube.data.vertices[1].groups[-1].weight]`);
    expect(r).toEqual([true, 'EDIT', true, ['Low', 'Up', 'Tip'], 0.5]);
  });

  test('the pictures of an imported glTF are in the saved file once, and what another tool does to its materials is taken', () => {
    const r = run(`
import base64, bpy, json, struct, zlib
def png(seed):
    rows = b"".join(b"\\0" + bytes([seed, x * 60, y * 60]) * 1 + bytes([y, x, seed]) for x, y in ((0, 1), (1, 0)))
    part = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return b"\\x89PNG\\r\\n\\x1a\\n" + part(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0)) + part(b"IDAT", zlib.compress(rows)) + part(b"IEND", b"")
uri = lambda b, kind: "data:%s;base64,%s" % (kind, base64.b64encode(b).decode())
corners = struct.pack("<9f6f", 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1)
json.dump({
    "asset": {"version": "2.0"}, "scenes": [{"nodes": [0]}], "nodes": [{"name": "N", "mesh": 0}],
    "meshes": [{"name": "Me", "primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "material": 0}]}],
    "materials": [{"name": "Wood", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "baseColorFactor": [1, 0.5, 0.25, 1]}}],
    "textures": [{"source": 0}, {"source": 1}], "images": [{"name": "grain", "uri": uri(png(9), "image/png")}, {"uri": "gone.png"}],
    "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"}, {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2"}],
    "bufferViews": [{"buffer": 0, "byteLength": 36}, {"buffer": 0, "byteOffset": 36, "byteLength": 24}], "buffers": [{"byteLength": 60, "uri": uri(corners, "application/octet-stream")}]
}, open("/tmp/wood.gltf", "w"))
bpy.ops.wm.open_mainfile(filepath="/tmp/wood.gltf")
bpy.ops.wm.save_as_mainfile(filepath="/tmp/wood_scene.gltf")
g = json.load(open("/tmp/wood_scene.gltf"))
result = ['"bytes"' in json.dumps(g["extras"]["bpy"]["data"]["images"])]
def state():
    m = bpy.data.materials["Wood"]
    mix = m.node_tree.nodes["Mix"]
    return [[i.name for i in bpy.data.images], bpy.data.images["grain"].packed_file.size == len(png(9)), [x.name for x in bpy.data.materials], len(m.node_tree.nodes), [round(x, 4) for x in mix.inputs[7].default_value]]
def again(change):
    change(g)
    json.dump(g, open("/tmp/wood_scene.gltf", "w"))
    bpy.ops.wm.open_mainfile(filepath="/tmp/wood_scene.gltf")
    result.append(state())
again(lambda g: None)
again(lambda g: g["materials"][0]["pbrMetallicRoughness"].update(baseColorFactor=[0, 1, 0, 1]))
def second(g):
    g["nodes"].append({"name": "Copy", "mesh": 0})
    g["scenes"][0]["nodes"].append(len(g["nodes"]) - 1)
again(second)
result.append([o.data.materials[0].name for o in bpy.data.objects])
`);
    const wood = (factor: number[]) => [['grain'], true, ['Wood'], 4, factor];
    expect(r).toEqual([false, wood([1, 0.5, 0.25, 1]), wood([0, 1, 0, 1]), wood([0, 1, 0, 1]), ['Wood', 'Wood']]);
  });

  test('the rig of an imported glTF moves its mesh as before, comes back with the main file, and one that another tool adds is imported', () => {
    const r = run(`${RIG}
def state():
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    out = []
    for o in sorted(bpy.data.objects, key=lambda o: o.name):
        if o.type == "ARMATURE":
            out.append([o.name, [[b.name, b.parent.name if b.parent else None, *(round(x, 3) + 0.0 for x in b.tail)] for b in o.pose.bones]])
        elif o.type == "MESH":
            me = o.evaluated_get(deps).to_mesh()
            out.append([o.name, o.parent.name, [g.name for g in o.vertex_groups], sorted({tuple(round(x, 2) + 0.0 for x in o.matrix_world @ v.co) for v in me.vertices})])
    return out
rig.pose.bones["Up"].rotation_mode = "XYZ"
rig.pose.bones["Up"].rotation_euler = (0, 0, 0.5)
before = state()
bpy.ops.export_scene.gltf(filepath="/tmp/rig.gltf", export_format="GLTF_EMBEDDED", export_rest_position_armature=False)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath="/tmp/rig.gltf")
result = [state() == before]
bpy.ops.wm.save_as_mainfile(filepath="/tmp/rig_scene.gltf")
bpy.ops.wm.open_mainfile(filepath="/tmp/rig_scene.gltf")
result.append(state() == before)
g, more = json.load(open("/tmp/rig_scene.gltf")), json.load(open("/tmp/rig.gltf"))
first = {k: len(g[k]) for k in ("nodes", "meshes", "accessors", "bufferViews", "buffers")}
for n in more["nodes"]:
    n["name"] = "New" + n["name"]
    n.update({"children": [c + first["nodes"] for c in n["children"]]} if "children" in n else {}, **({"mesh": n["mesh"] + first["meshes"], "skin": 1} if "mesh" in n else {}))
for m in more["meshes"]:
    m["name"] = "New" + m["name"]
    for p in m["primitives"]:
        p.pop("material", None)
        p.update(indices=p["indices"] + first["accessors"], attributes={k: a + first["accessors"] for k, a in p["attributes"].items()})
for s in more["skins"]:
    s.update(name="NewSkin", joints=[j + first["nodes"] for j in s["joints"]], inverseBindMatrices=s["inverseBindMatrices"] + first["accessors"])
for a in more["accessors"]:
    a["bufferView"] += first["bufferViews"]
for v in more["bufferViews"]:
    v["buffer"] += first["buffers"]
g["scenes"][0]["nodes"] += [i + first["nodes"] for i in more["scenes"][0]["nodes"]]
for k in (*first, "skins"):
    g[k] += more[k]
json.dump(g, open("/tmp/rig_scene.gltf", "w"))
bpy.ops.wm.open_mainfile(filepath="/tmp/rig_scene.gltf")
after = state()
result += [[x for x in after if not x[0].startswith("New")] == before, json.loads(json.dumps([x for x in after if x[0].startswith("New")]).replace("New", "")) == json.loads(json.dumps(before))]`);
    expect(r).toEqual([true, true, true, true]);
  });

  test('a tree of a mesh is as the mesh was when it was made, and answers for thousands of points', () => {
    const r = run(`import bpy
from mathutils.bvhtree import BVHTree
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=48)
me = bpy.context.object.data
tree = BVHTree.FromObject(bpy.context.object, bpy.context.evaluated_depsgraph_get())
for v in me.vertices:
    v.co = tree.find_nearest(v.co * 2)[0] * 3
far = [round(v.co.length, 4) for v in me.vertices]
at, normal, face, distance = tree.ray_cast((0.1, 0.05, 5), (0, 0, -1))
result = [min(far), max(far), round(distance, 2), normal.z > 0.99, face >= 0, tree.find_nearest((0, 0, 3), 1), BVHTree.FromPolygons([], []).ray_cast((0, 0, 0), (0, 0, 1))]`);
    expect(r).toEqual([3, 3, 4.01, true, true, [null, null, null, null], [null, null, null, null]]);
  });

  test('the clips of a glTF are opened, saved and written again, each with what it moves', () => {
    const r = run(`${RIG}
key()
wave = rig.animation_data.action
wave.name = "Wave"
nod = bpy.data.actions.new("Nod")
rig.animation_data.action = nod
bend.keyframe_insert("rotation_euler", frame=3)
box = bpy.data.objects.new("Box", None)
bpy.context.collection.objects.link(box)
box.keyframe_insert("location", frame=1)
box.location.x = 2
box.keyframe_insert("location", frame=5)
bpy.ops.export_scene.gltf(filepath="/tmp/clips.gltf", export_format="GLTF_EMBEDDED")
clips = lambda path: [[a["name"], len(a["channels"]), len({s["input"] for s in a["samplers"]})] for a in json.load(open(path))["animations"]]
result = [clips("/tmp/clips.gltf")]
bpy.ops.wm.open_mainfile(filepath="/tmp/clips.gltf")
for path in ("/tmp/clips_scene.gltf", "/tmp/clips_again.gltf"):
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    result.append([[o.name, o.animation_data.action and o.animation_data.action.name, [[t.name, t.mute, t.strips[0].action.name] for t in o.animation_data.nla_tracks]] for o in bpy.data.objects if o.animation_data])
    bpy.ops.export_scene.gltf(filepath="/tmp/clips.gltf", export_format="GLTF_EMBEDDED")
    result.append(clips("/tmp/clips.gltf"))
walk = bpy.data.objects["Rig"].animation_data
walk.nla_tracks.remove(walk.nla_tracks["Wave"])
bpy.data.actions.remove(bpy.data.actions["Wave"])
bpy.ops.export_scene.gltf(filepath="/tmp/clips.gltf", export_format="GLTF_EMBEDDED")
result.append(clips("/tmp/clips.gltf"))`);
    const first = [['BoxAction', 1, 1], ['Nod', 6, 1], ['Wave', 6, 2]];
    const moves = [['Box', 'BoxAction', [['BoxAction', true, 'BoxAction']]], ['Rig', null, [['Wave', true, 'Wave'], ['Nod', true, 'Nod']]]];
    expect(r).toEqual([first, moves, first, moves, first, [['BoxAction', 1, 1], ['Nod', 6, 1]]]);
  });

  test('a bone another tool moved in the plain glTF is posed there', () => {
    const r = run(`${RIG}
bpy.ops.wm.save_as_mainfile(filepath="/tmp/bones.gltf")
g = json.load(open("/tmp/bones.gltf"))
node = next(n for n in g["nodes"] if n["name"] == "Low")
node["rotation"] = [0, 0, math.sin(math.pi / 4), math.cos(math.pi / 4)]
json.dump(g, open("/tmp/bones.gltf", "w"))
bpy.ops.wm.open_mainfile(filepath="/tmp/bones.gltf")
rig = bpy.data.objects["Rig"]
result = [[round(x, 4) + 0.0 for x in v] for v in (rig.pose.bones["Up"].tail, rig.data.bones["Up"].tail_local, bpy.data.objects["Tube"].location)]`);
    expect(r).toEqual([[-2, 0, 0], [0, 0, 2], [0, 0, 1]]);
  });

  test('a mirrored mesh that bones move faces out, and what hangs on it stands where it does in the scene', () => {
    const r = run(`${RIG}
tube.scale.x = -1
bpy.ops.object.select_all(action="DESELECT")
mark = bpy.data.objects.new("Mark", None)
bpy.context.collection.objects.link(mark)
mark.parent = tube
mark.location = (1, 0, 0)
bpy.ops.export_scene.gltf(filepath="/tmp/flipped.gltf", export_format="GLTF_SEPARATE")
import struct
g = json.load(open("/tmp/flipped.gltf"))
data = open("/tmp/" + g["buffers"][0]["uri"], "rb").read()
def read(i, kind, width):
    a = g["accessors"][i]
    v = g["bufferViews"][a["bufferView"]]
    flat = struct.unpack_from("<%d%s" % (a["count"] * width, kind), data, v.get("byteOffset", 0))
    return [flat[k:k + width] for k in range(0, len(flat), width)]
p = g["meshes"][0]["primitives"][0]
co, no, ix = read(p["attributes"]["POSITION"], "f", 3), read(p["attributes"]["NORMAL"], "f", 3), [i for i, in read(p["indices"], "H", 1)]
def out(t):
    a, b, c = (co[i] for i in t)
    e, f = [x - y for x, y in zip(b, a)], [x - y for x, y in zip(c, a)]
    n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]]
    middle = [sum(co[i][k] for i in t) / 3 - (0, 1, 0)[k] for k in range(3)]
    return sum(x * y for x, y in zip(n, no[t[0]])) > 0 and sum(x * y for x, y in zip(n, middle)) > 0
result = [all(out(ix[k:k + 3]) for k in range(0, len(ix), 3)), next(n for n in g["nodes"] if n["name"] == "Mark").get("translation")]`);
    expect(r).toEqual([true, [-1, 1, expect.closeTo(0)]]);
  });

  test('export warns of what bones do that the file will lack', () => {
    const r = run(`import contextlib, io
${RIG}
def printed(**kw):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        bpy.ops.export_scene.gltf(filepath="/tmp/warned.glb", **kw)
    return [l for l in out.getvalue().splitlines() if "Warning" in l]
result = [printed()]
bend.rotation_euler.x = 1
result += [printed(), printed(export_rest_position_armature=False)]
key()
bpy.context.scene.frame_set(11)
posed = dict(export_animations=False, export_rest_position_armature=False)
result += [printed(export_animations=False), printed(**posed), printed(**posed, export_current_frame=True)]
tube.keyframe_insert("location", frame=1)
result.append(printed())
tube.animation_data_clear()
tube.vertex_groups.clear()
result.append(printed())
tube.select_set(True)
rig.select_set(False)
result.append(printed(use_selection=True))`);
    expect(r).toEqual([
      [],
      [expect.stringContaining('the pose of Rig is not in the file')],
      [],
      [expect.stringContaining('pass export_rest_position_armature=False and export_current_frame=True')],
      [expect.stringContaining('the file has Rig as at frame 0, not as at the current frame 11')],
      [],
      [expect.stringContaining('the animation of Tube is not in the file')],
      [expect.stringContaining('Rig does not move Tube: it has no vertex group with the name of a bone')],
      [expect.stringContaining('Tube is in the file without Rig')]
    ]);
  });

  test('bones and vertex groups fail as in Blender, and what is left out names what to use', () => {
    const r = run(`${RIG}
${FAILURE}
group = tube.vertex_groups["Up"]
gone = tube.vertex_groups.new(name="Gone")
tube.vertex_groups.remove(gone)
bones = rig.data.edit_bones
bpy.ops.object.mode_set(mode="EDIT")
old = bones["Low"]
bpy.ops.object.mode_set(mode="OBJECT")
result = [failure(f) for f in (
    lambda: bones.new("B"), lambda: old.head, lambda: bones["Low"], lambda: tube.vertex_groups.new("x"), lambda: rig.vertex_groups.new(name="x"),
    lambda: group.add([0], 1), lambda: group.add([0], 1, "SET"), lambda: gone.name, lambda: setattr(rig, "parent_type", "BONE"), lambda: setattr(tube, "parent_type", "ARMATURE"),
    lambda: setattr(rig.data.bones["Low"], "head", (0, 0, 0)), lambda: setattr(rig.data.bones["Low"], "bbone_segments", 4), lambda: bpy.ops.object.parent_set(type="ARMATURE_ENVELOPE"),
    lambda: bend.keyframe_insert("rotation"), lambda: bpy.ops.pose.armature_apply())]
bpy.context.view_layer.objects.active = tube
result.append(failure(lambda: bpy.ops.object.mode_set(mode="POSE")))
result.append(tube.pose)
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([
      "RuntimeError: Error: Armature 'Bones' not in edit mode, cannot add an editbone",
      'ReferenceError: StructRNA of type EditBone has been removed',
      expect.stringMatching(/^KeyError: .*Low/),
      'TypeError: VertexGroups.new(): required parameter "name" to be a keyword argument!',
      "RuntimeError: Error: VertexGroups.new() is not supported for 'Armature' objects",
      'TypeError: VertexGroup.add(): required parameter "type" not specified',
      'TypeError: VertexGroup.add(): error with argument 3, "type" -  enum "SET" not found in (\'REPLACE\', \'ADD\', \'SUBTRACT\')',
      'ReferenceError: StructRNA of type VertexGroup has been removed',
      expect.stringContaining('enum "BONE" not found in (\'OBJECT\')'),
      expect.stringContaining('Armature modifier'),
      expect.stringMatching(/^AttributeError: .*"head".* read-only/),
      expect.stringContaining('Make a chain of bones'),
      expect.stringContaining("NotImplementedError"),
      'TypeError: bpy_struct.keyframe_insert() property "rotation" not found',
      expect.stringContaining('Set the pose on the bones'),
      expect.stringContaining('enum "POSE" not found'),
      null
    ]);
  });

  test('importing a glTF says what it leaves out, and refuses a compressed one', () => {
    const r = run(`
import bpy, contextlib, io, json
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
cube.data.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
cube.keyframe_insert("location", frame=1)
cube.location.x = 2
cube.keyframe_insert("location", frame=9)
bpy.ops.export_scene.gltf(filepath="/tmp/rich.gltf", export_format="GLTF_SEPARATE", export_vertex_color="ACTIVE")
result = []
for packed in (False, True):
    d = json.load(open("/tmp/rich.gltf"))
    d["animations"][0]["channels"].append({"sampler": 0, "target": {"path": "pointer"}})
    if packed:
        d["extensionsRequired"] = ["KHR_draco_mesh_compression"]
    json.dump(d, open("/tmp/rich.gltf", "w"))
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        try:
            bpy.ops.import_scene.gltf(filepath="/tmp/rich.gltf")
        except NotImplementedError as e:
            print(e)
    result.append(out.getvalue())
`);
    expect(r).toEqual([
      expect.stringContaining('without its animations of what is no place and no shape key.'),
      expect.stringContaining('does not read KHR_draco_mesh_compression')
    ]);
  });

  test('a glTF without bpy data is imported', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
bpy.context.scene["made by"] = "hand"
bpy.ops.export_scene.gltf(filepath="/tmp/plain.glb", export_extras=True)
bpy.ops.wm.open_mainfile(filepath="/tmp/plain.glb")
me = bpy.data.objects["Cube"].data
result = [sorted(o.name for o in bpy.data.objects), len(me.vertices), len(me.polygons), bpy.data.objects["Cube"].rotation_mode, bpy.context.scene["made by"]]`);
    expect(r).toEqual([['Cube'], 24, 12, 'QUATERNION', 'hand']);
  });

  test('elements read and set in loops stay right when lists outgrow the shared array, the memory grows and vertices move between readings', () => {
    const r = run(`import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_grid_add(x_subdivisions=50, y_subdivisions=50)
me = bpy.context.object.data
bm = bmesh.new()
bm.from_mesh(me)
many = [len(list(bm.verts)), len(list(bm.faces)), bm.verts[:][-1].index]
held = bytearray(80_000_000)
me.vertices[7].co = (1, 2, 3)
grown = [list(me.vertices[7].co), [v.index for v in list(bm.faces)[0].verts]]
before = me.vertices[60].normal
for v in me.vertices:
    v.co += v.normal * 0.1
    v.co.z += 0.05 * v.co.x
alone = [c for v in me.vertices for c in v.normal]
me.update()
whole = [0.0] * len(alone)
me.vertices.foreach_get("normal", whole)
gone = me.vertices[3]
bpy.context.object.data = bpy.data.meshes.new("other")
bpy.data.meshes.remove(me)
try:
    gone.co
    lost = "nothing"
except ReferenceError as e:
    lost = str(e)
bm.verts.ensure_lookup_table()
a, b = bm.verts[0].co, bm.verts[60].co
rare = max(abs(x) for x in a.lerp(b, 0.5) * 2 - a - b) < 1e-6
every = [v.co for k in range(4) for v in bm.verts]
a.x = 77
held = [every[0].x, every[2601 * 3].x, every[60] == b]
result = [held, rare, many, grown, max(abs(a - b) for a, b in zip(alone, whole)) < 1e-6, lost]`);
    expect(r).toEqual([[77, 77, true], true, [2601, 2500, 2600], [[1, 2, 3], [0, 1, 52, 51]], true, 'StructRNA of type MeshVertex has been removed']);
  });
});

describe('constraints', () => {
  const SCENE = `import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
def add(name, data=None, at=(0, 0, 0)):
    o = bpy.data.objects.new(name, data); bpy.context.collection.objects.link(o); o.location = at
    return o
rig = add('Rig', bpy.data.armatures.new('Rig'))
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
parent = None
for name, head, tail in (('Thigh', (0, 0, 1), (0, -0.05, 0.5)), ('Shin', (0, -0.05, 0.5), (0, 0, 0))):
    b = rig.data.edit_bones.new(name); b.head, b.tail, b.parent = head, tail, parent; parent = b
bpy.ops.object.mode_set(mode='OBJECT')
goal, knee, box, eye = add('Goal', at=(0, 0.2, 0.3)), add('Knee', at=(0, -2, 0.5)), add('Box', at=(1, 1, 1)), add('Eye')
shin = rig.pose.bones['Shin']
ik = shin.constraints.new('IK')
ik.target, ik.chain_count, ik.pole_target, ik.pole_angle = goal, 2, knee, -1.5708
hold = box.constraints.new('CHILD_OF')
hold.target, hold.subtarget = rig, 'Shin'
look = eye.constraints.new('TRACK_TO')
look.target = box
r = lambda v: [round(x, 3) + 0.0 for x in v]
def state():
    bpy.context.view_layer.update()
    rig, box, eye = (bpy.data.objects[n] for n in ('Rig', 'Box', 'Eye'))
    return [r(rig.pose.bones['Shin'].head), r(rig.pose.bones['Shin'].tail), r(box.matrix_world.translation), r(eye.matrix_world.to_quaternion()),
            [[c.name, c.type, c.influence] for c in [*rig.pose.bones['Shin'].constraints, *box.constraints, *eye.constraints]]]`;

  test('inverse kinematics, Child Of and Track To stand as in Blender, and so in a saved scene', () => {
    const r = run(`${SCENE}
result = [state()]
ik.influence = 0.5
result.append(state())
bpy.ops.wm.save_as_mainfile(filepath='/tmp/constraints.gltf')
bpy.ops.wm.open_mainfile(filepath='/tmp/constraints.gltf')
result.append(state())`);
    const names = (much: number) => [['IK', 'IK', much], ['Child Of', 'CHILD_OF', 1], ['Track To', 'TRACK_TO', 1]];
    const half = [[0, -0.144, 0.519], [0, 0.127, 0.095], [1, 1.157, 0.358], [0.582, 0.734, -0.273, -0.217], names(0.5)];
    expect(r).toEqual([[[0, -0.233, 0.555], [0, 0.2, 0.3], [1, 1, 1], [0.425, 0.82, -0.34, -0.176], names(1)], half, half]);
  });

  test('the bones of an Armature constraint carry an object as much as each counts, also in a saved scene', () => {
    const r = run(`${SCENE}
import contextlib, io
box.constraints.remove(hold)
c = box.constraints.new('ARMATURE')
for bone, weight in (('Thigh', 1), ('Shin', 3)):
    t = c.targets.new()
    t.target, t.subtarget, t.weight = rig, bone, weight
c.targets[0].target = eye
c.targets[0].weight = 0.5
c.targets[0].driver_add('weight').driver.expression = '1'
rig.data.bones['Shin'].name = 'Calf'
def carried():
    bpy.context.view_layer.update()
    c = bpy.data.objects['Box'].constraints[0]
    return [r(bpy.data.objects['Box'].matrix_world.translation), c.is_valid, [[t.target.name, t.subtarget, round(t.weight, 3)] for t in c.targets], bpy.data.objects['Box'].animation_data.drivers[0].data_path]
result = [carried()]
for path in ('/tmp/carried.gltf', '/tmp/carried.blend'):
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    result.append(carried())
c = bpy.data.objects['Box'].constraints[0]
d = bpy.data.objects['Box'].constraints.copy(c)
c.targets.remove(c.targets[0])
result += [len(c.targets), len(d.targets)]`);
    const now = [[1, 0.455, 1.162], true, [['Rig', 'Thigh', 1], ['Rig', 'Calf', 1]], 'constraints["Armature"].targets[0].weight'];
    expect(r).toEqual([now, now, now, 1, 2]);
  });

  test('what is left out names what to use, and what has gone says so', () => {
    const r = run(`${SCENE}
def error(f):
    try:
        return f()
    except Exception as e:
        return f"{type(e).__name__}: {e.args[0]}"
ball = add('Ball', bpy.data.meshes.new('Ball'))
ball.vertex_groups.new(name='Top')
hold.target = ball
result = [
    error(lambda: box.constraints.new('GEOMETRY_ATTRIBUTE')),
    error(lambda: box.constraints.new('IK')),
    error(lambda: setattr(hold, 'subtarget', 'Top')),
]
shin.constraints.remove(ik)
result += [error(lambda: ik.influence), len(shin.constraints)]`);
    expect(r).toEqual([
      expect.stringMatching(/^NotImplementedError: Constraint 'GEOMETRY_ATTRIBUTE' is not supported .*COPY_LOCATION/),
      expect.stringMatching(/^NotImplementedError: An 'IK' constraint on an object .*pose\.bones/),
      expect.stringMatching(/^NotImplementedError: .*vertex group.*Add an empty/),
      'ReferenceError: StructRNA of type KinematicConstraint has been removed',
      0
    ]);
  });

  test('nla.bake says what it does not take, and that there is nothing to bake', () => {
    expect(run(`import bpy
def said(**options):
    try:
        return sorted(bpy.ops.nla.bake(**options))
    except (RuntimeError, TypeError, ValueError, NotImplementedError) as e:
        return f"{type(e).__name__}: {e}"
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.object.empty_add()
result = [
    said(),
    said(bake_types={"OBJECT"}, frame_start=5, frame_end=1),
    said(bake_types={"OBJECT"}, clean_curves=True),
    said(bake_types={"MESH"}),
    said(bake_types="OBJECT"),
    len(bpy.data.actions),
]`)).toEqual([
      ['CANCELLED'],
      'RuntimeError: Error: nla.bake has no frame from frame_start=5 to frame_end=1',
      expect.stringMatching(/^NotImplementedError: nla\.bake\(clean_curves=true\) is not supported/),
      "ValueError: Converting py args to operator properties:: 'MESH' not found in ('POSE', 'OBJECT')",
      'TypeError: Converting py args to operator properties:, NLA_OT_bake.bake_types expected a set, not a str',
      0
    ]);
  });

  test('an export says what follows by constraints and so stays still in it', () => {
    const r = run(`${SCENE}
import contextlib, io
goal.keyframe_insert('location', frame=1)
goal.location.y = 0.5
goal.keyframe_insert('location', frame=5)
result = []
for mode in 'ACTIONS', 'SCENE':
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        bpy.ops.export_scene.gltf(filepath='/tmp/follow.gltf', export_format='GLTF_SEPARATE', export_animation_mode=mode)
    moved = json.load(open('/tmp/follow.gltf'))
    result.append(["follow what moves by constraints" in said.getvalue(), sorted({moved['nodes'][c['target']['node']]['name'] for a in moved['animations'] for c in a['channels']})])`);
    expect(r).toEqual([[true, ['Goal']], [false, ['Box', 'Eye', 'Goal', 'Shin', 'Thigh']]]);
  });
});

describe('files', () => {
  const START = `import bpy, os, signal, shutil, sys
shutil.rmtree('/tmp/keep', ignore_errors=True)
os.mkdir('/tmp/keep')
def held():
    return {n: open('/tmp/keep/' + n, 'rb').read() for n in sorted(os.listdir('/tmp/keep'))}
def save():
    bpy.ops.wm.save_as_mainfile(filepath='/tmp/keep/s.gltf')
bpy.ops.wm.read_factory_settings()
save()
old = held()
bpy.ops.mesh.primitive_uv_sphere_add()
save()
new = held()
`;

  test('a save stopped at any point leaves the files of the last one or those of the new one, whole', () => {
    const r = run(`${START}
import _bpy_rt
seen = {}
stop = 0
while True:
    for n, data in old.items():
        open('/tmp/keep/' + n, 'wb').write(data)
    left = [stop]
    def trace(frame, event, arg):
        if frame.f_code.co_filename != _bpy_rt.__file__ or frame.f_code.co_name not in ('flush', '_put'):
            return None
        if event == 'line':
            if left[0] == 0:
                signal.raise_signal(signal.SIGINT)
            left[0] -= 1
        return trace
    stopped = False
    sys.settrace(trace)
    try:
        save()
    except KeyboardInterrupt:
        stopped = True
    sys.settrace(None)
    now = held()
    kind = 'old' if now == old else 'new' if now == new else sorted(now)
    seen[str(kind)] = seen.get(str(kind), 0) + 1
    if not stopped:
        break
    stop += 1
result = [sorted(seen), seen['old'] > 2, seen['new'] > 9, signal.getsignal(signal.SIGINT) is signal.default_int_handler]`);
    expect(r).toEqual([['new', 'old'], true, true, true]);
  });

  test('a save that fails at any file leaves those of the last one, and says that the changes are not saved', () => {
    const r = run(`${START}
import _bpy_rt
result = []
for at in range(2):
    for n, data in old.items():
        open('/tmp/keep/' + n, 'wb').write(data)
    bpy.context.object.location.x += 1
    count = [0]
    def failing(*a):
        count[0] += 1
        if count[0] == at + 1:
            raise OSError(28, 'No space left on device')
        return open(*a)
    _bpy_rt.open = failing
    try:
        save()
        said = None
    except OSError as e:
        said = str(e)
    del _bpy_rt.open
    result.append([said, held() == old, bpy.data.is_dirty])
os.mkdir('/tmp/keep/d.bin')
for path in '/tmp/none/s.gltf', '/tmp/keep/d.gltf':
    try:
        bpy.ops.wm.save_as_mainfile(filepath=path)
    except OSError as e:
        result.append([type(e).__name__, e.filename, sorted(os.listdir('/tmp/keep'))])`);
    const files = ['d.bin', 's.bin', 's.gltf'];
    expect(r).toEqual([
      ["[Errno 28] No space left on device: '/tmp/keep/s.gltf'", true, true],
      ["[Errno 28] No space left on device: '/tmp/keep/s.bin'", true, true],
      ['FileNotFoundError', '/tmp/none/s.gltf', files],
      ['IsADirectoryError', '/tmp/keep/d.bin', files]
    ]);
  });
});

describe('what the host gives', () => {
  test('is told what may take long, with the script\'s own line, and how much the files may hold', async () => {
    const said: (string | undefined)[] = [];
    const own = await loadPyodide();
    installBpy(own, { doing: (what) => said.push(what), writeMax: 9000 });
    own.runPython(`import sys\nsys.path.insert(0, '${BPY_PATH}')`);
    const script = (text: string): unknown => own.runPython(`exec(compile(${JSON.stringify(text)}, '/user/a.py', 'exec'), globals())\nresult`);
    script(`import bpy
def subdivide(o, n):
    o.modifiers.new('S', 'SUBSURF').levels = n
    bpy.ops.object.modifier_apply(modifier='S')
subdivide(bpy.context.object, 1)
result = None`);
    expect(said).toEqual([
      'bpy.ops.object.modifier_apply(), called at line 4 of /user/a.py',
      'bpy.ops.object.modifier_apply(): the modifier "S" of "Cube", called at line 4 of /user/a.py',
      'bpy.ops.object.modifier_apply(), called at line 4 of /user/a.py',
      undefined
    ]);
    const refused = script(`import os
def export(name):
    try:
        bpy.ops.export_scene.gltf(filepath='/tmp/' + name)
        return os.path.getsize('/tmp/' + name) < 9000
    except RuntimeError as e:
        return str(e) + str(os.path.exists('/tmp/' + name))
result = '; '.join(map(str, [export('a.glb'), export('a.glb'), export('b.glb')]))`);
    expect(refused).toMatch(/^True; True; Error: Cannot write "\/tmp\/b\.glb": b\.glb 0 MB, with 0 MB written before; the files one command line writes may hold 0 MB together\. Nothing was written\. Make the scene lighter: .*False$/);
  });


  test('a path of edges becomes a curve and a pipe, and a closed mesh stays a mesh', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
me = bpy.data.meshes.new("Path")
me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0)], [(0, 1), (1, 2)], [])
ob = bpy.data.objects.new("Pipe", me)
bpy.context.scene.collection.objects.link(ob)
bpy.context.view_layer.objects.active = ob
ob.select_set(True)
bpy.ops.object.convert(target="CURVE")
spline = ob.data.splines[0]
result = [ob.type, ob.data.name, spline.type, spline.use_cyclic_u, [tuple(p.co)[:3] for p in spline.points]]
ob.data.bevel_depth = 0.1
bpy.ops.object.convert(target="MESH")
result += [ob.type, len(ob.data.polygons) > 0]
bpy.ops.mesh.primitive_cube_add()
bpy.ops.object.convert(target="CURVE")
result.append(bpy.context.object.type)`);
    expect(r).toEqual(['CURVE', 'Pipe', 'POLY', false, [[0, 0, 0], [1, 0, 0], [1, 1, 0]], 'MESH', true, 'MESH']);
  });

  test('dissolve_degenerate joins the ends of short edges, and a corner with the edge it lies on', () => {
    const r = run(`import bpy, bmesh
def left(verts, faces):
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in verts]
    for f in faces:
        bm.faces.new([vs[i] for i in f])
    bmesh.ops.dissolve_degenerate(bm, dist=0.05, edges=bm.edges)
    bm.verts.index_update()
    return [[[round(c, 3) for c in v.co] for v in bm.verts], [[v.index for v in f.verts] for f in bm.faces]]
result = [left([(0, 0, 0), (1, 0, 0), (1, 0.01, 0), (0, 1, 0)], [(0, 1, 2, 3)]),
    left([(0, 0, 0), (2, 0, 0), (1, 0.01, 0), (1, 1, 0)], [(0, 1, 2), (1, 3, 2)])]`);
    expect(r).toEqual([
      [[[0, 0, 0], [1, 0.005, 0], [0, 1, 0]], [[0, 1, 2]]],
      [[[0, 0, 0], [2, 0, 0], [1, 0.005, 0], [1, 1, 0]], [[1, 3, 2]]]
    ]);
  });

  test('seams stay with the mesh, and unwrap rolls the pieces between them out flat, each at its true size', () => {
    const r = run(`import bpy, contextlib, io
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cylinder_add(vertices=16)
me = bpy.context.object.data
def cut(back):
    for e in me.edges:
        a, b = (me.vertices[v].co for v in e.vertices)
        e.use_seam = a.z == b.z or (back and a.y > 0.999 and b.y > 0.999)
def unwrap():
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = [d.uv for d in me.uv_layers.active.data]
    def sides(p):
        ls = list(p.loop_indices)
        return [(uv[a] - uv[b]).length / (me.vertices[me.loops[a].vertex_index].co - me.vertices[me.loops[b].vertex_index].co).length for a, b in zip(ls, ls[1:] + ls[:1])]
    scales = [x for p in me.polygons for x in sides(p)]
    return [sum(e.use_seam for e in me.edges), round(max(scales) / min(scales), 3), min(min(c) for c in uv) >= 0, max(max(c) for c in uv) <= 1]
cut(True)
result = [unwrap()]
cut(False)
said = io.StringIO()
with contextlib.redirect_stdout(said):
    result.append(unwrap()[:1])
result.append(said.getvalue())`);
    expect(r).toEqual([[33, 1, true, true], [32], expect.stringMatching(/^Warning: uv\.unwrap cut 1 piece that does not lie flat into patches\./)]);
  });

  test('seams go through modifiers, geometry nodes and the main file as the edges do', () => {
    const r = run(`import bpy
bpy.ops.mesh.primitive_grid_add(x_subdivisions=2, y_subdivisions=2, size=2)
ob = bpy.context.object
for e in ob.data.edges:
    e.use_seam = all(abs(ob.data.vertices[v].co.x) < 1e-4 for v in e.vertices)
group = bpy.data.node_groups.new("Same", "GeometryNodeTree")
group.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
group.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
group.links.new(group.nodes.new("NodeGroupInput").outputs[0], group.nodes.new("NodeGroupOutput").inputs[0])
seams = lambda: sum(e.use_seam for e in bpy.context.object.data.edges)
result = [seams()]
for t, kw in (("NODES", {"node_group": group}), ("SUBSURF", {"levels": 1}), ("ARRAY", {"count": 3})):
    m = ob.modifiers.new(t, t)
    for k, v in kw.items():
        setattr(m, k, v)
    bpy.ops.object.modifier_apply(modifier=t)
    result.append(seams())
bpy.ops.wm.save_as_mainfile(filepath="/tmp/seams.blend")
bpy.ops.wm.open_mainfile(filepath="/tmp/seams.blend")
result.append(seams())
result.append("uv_seam" in bpy.context.object.data.attributes)
bpy.context.object.data.attributes.remove(bpy.context.object.data.attributes["uv_seam"])
result.append(seams())`);
    expect(r).toEqual([2, 2, 4, 12, 12, true, 0]);
  });

  test('what is hidden in edit mode is not selected or edited, and stays hidden until it is revealed', () => {
    const r = run(`import bpy
bpy.ops.mesh.primitive_grid_add(x_subdivisions=2, y_subdivisions=1, size=2)
me = bpy.context.object.data
me.polygons.foreach_set("select", [True, False])
me.edges.foreach_set("select", [False] * 7)
me.vertices.foreach_set("select", [False] * 6)
hidden = lambda: [[x.index for x in s if x.hide] for s in (me.vertices, me.edges, me.polygons)]
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.hide()
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.transform.translate(value=(0, 0, 1))
bpy.ops.object.mode_set(mode="OBJECT")
result = [hidden(), [v.co.z for v in me.vertices]]
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.reveal(select=False)
bpy.ops.object.mode_set(mode="OBJECT")
result.append([hidden(), sum(p.select for p in me.polygons)])`);
    expect(r).toEqual([[[0, 1, 3, 4], [0, 1, 2, 3, 4, 6], [0, 1]], [0, 0, 1, 0, 0, 1], [[[], [], []], 0]]);
  });

  test('what objects show beside themselves is in the main file, and no object of its own when it opens again', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
kit = bpy.data.collections.new("Kit")
scene.collection.children.link(kit)
cube = bpy.data.objects.new("Brick", bpy.data.meshes.new("Brick"))
cube.data.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
kit.objects.link(cube)
kit.instance_offset = (0, 0, 1)
for i in range(3):
    obj = bpy.data.objects.new(f"Shows{i}", None)
    obj.instance_type = "COLLECTION"
    obj.instance_collection = kit
    obj.location.x = i * 2
    scene.collection.objects.link(obj)
bpy.context.view_layer.layer_collection.children["Kit"].exclude = True
try:
    cube.instance_collection = kit
except RuntimeError as e:
    refused = "is in it" in str(e)
bpy.ops.wm.save_as_mainfile(filepath="/tmp/kit.glb")
bpy.ops.wm.open_mainfile(filepath="/tmp/kit.glb")
kept = [sorted(o.name for o in bpy.data.objects), [tuple(o.location) for o in bpy.data.objects if o.instance_collection], bpy.data.collections["Kit"].instance_offset[:],
    bpy.context.view_layer.layer_collection.children["Kit"].exclude, bpy.data.objects["Brick"].visible_get(), bpy.data.collections["Kit"].users]
bpy.ops.export_scene.gltf(filepath="/tmp/shows.glb")
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath="/tmp/shows.glb")
result = [refused, *kept, len([o for o in bpy.data.objects if o.type == "MESH"]), len(bpy.data.meshes)]`);
    expect(r).toEqual([true, ['Brick', 'Shows0', 'Shows1', 'Shows2'], [[0, 0, 0], [2, 0, 0], [4, 0, 0]], [0, 0, 1], true, false, 4, 4, 1]);
  });

  test('the curves of a node say what is wrong as Blender does', () => {
    expect(run(`import bpy
t = bpy.data.materials.new("Curves").node_tree
m = t.nodes.new("ShaderNodeFloatCurve").mapping
other = t.nodes.new("ShaderNodeVectorCurve").mapping
curve = m.curves[0]
out = []
def fails(f):
    try:
        f()
        out.append("no error")
    except Exception as e:
        out.append(f"{type(e).__name__}: {str(e).strip()}")
fails(lambda: curve.points.new("a", 1))
fails(lambda: curve.points.new(0.5))
fails(lambda: curve.points.remove(curve.points[0]))
fails(lambda: curve.points.remove(None))
fails(lambda: curve.points.remove(1))
fails(lambda: setattr(curve.points[0], "handle_type", "FREE"))
fails(lambda: setattr(curve.points[0], "location", (0, 0, 0)))
fails(lambda: setattr(m, "extend", "LINEAR"))
fails(lambda: setattr(m, "use_clip", 0.5))
fails(lambda: setattr(m, "clip_min_x", "a"))
fails(lambda: setattr(m, "curves", []))
fails(lambda: m.evaluate(0.3))
fails(lambda: m.evaluate(curve))
fails(lambda: m.evaluate(position=0.3))
fails(lambda: m.evaluate(None, 0.3))
fails(lambda: m.evaluate(other.curves[0], 0.3))
fails(lambda: curve.evaluate(0.3))
fails(lambda: m.curves[1])
fails(lambda: curve.points.clear())
fails(lambda: setattr(t.nodes["Float Curve"], "mapping", m))
fails(lambda: t.nodes.new("ShaderNodeTexNoise").mapping)
result = out`)).toEqual([
      'TypeError: CurveMapPoints.new(): error with argument 1, "position" -  Function.position expected a float type, not str',
      'TypeError: CurveMapPoints.new(): required parameter "value" not specified',
      'RuntimeError: Error: Unable to remove curve point',
      'TypeError: CurveMapPoints.remove(): error with argument 1, "point" -  Function.point does not support a \'None\' assignment CurveMapPoint type',
      'TypeError: CurveMapPoints.remove(): error with argument 1, "point" -  Function.point expected a CurveMapPoint type, not int',
      'TypeError: bpy_struct: item.attr = val: enum "FREE" not found in (\'AUTO\', \'AUTO_CLAMPED\', \'VECTOR\')',
      'ValueError: bpy_struct: item.attr = val: sequences of dimension 0 should contain 2 items, not 3',
      'TypeError: bpy_struct: item.attr = val: enum "LINEAR" not found in (\'HORIZONTAL\', \'EXTRAPOLATED\')',
      'TypeError: bpy_struct: item.attr = val: CurveMapping.use_clip expected True/False or 0/1, not float',
      'TypeError: bpy_struct: item.attr = val: CurveMapping.clip_min_x expected a float type, not str',
      'AttributeError: bpy_struct: attribute "curves" from "CurveMapping" is read-only',
      'TypeError: CurveMapping.evaluate(): error with argument 1, "curve" -  Function.curve expected a CurveMap type, not float',
      'TypeError: CurveMapping.evaluate(): required parameter "position" not specified',
      'TypeError: CurveMapping.evaluate(): required parameter "curve" not specified',
      'TypeError: CurveMapping.evaluate(): error with argument 1, "curve" -  Function.curve does not support a \'None\' assignment CurveMap type',
      'RuntimeError: Error: CurveMapping does not own CurveMap',
      'AttributeError: \'CurveMap\' object has no attribute \'evaluate\'',
      'IndexError: bpy_prop_collection[index]: index 1 out of range, size 1',
      'AttributeError: bpy_prop_collection: attribute "clear" not found',
      'AttributeError: bpy_struct: attribute "mapping" from "ShaderNodeFloatCurve" is read-only',
      'AttributeError: \'ShaderNodeTexNoise\' object has no attribute \'mapping\''
    ]);
  });
});
