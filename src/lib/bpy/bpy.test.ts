// bpy in Pyodide, against values read from Blender 5.3 (npm run bpy-diff compares whole scripts with Blender itself)
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, test } from 'vitest';
import { BPY_PATH, installBpy } from './index';
import { loadManifold } from '../../../scripts/bpy-diff/run';

let py: PyodideAPI;

beforeAll(async () => {
  py = await loadPyodide();
  installBpy(py, await loadManifold());
  py.runPython(`import sys\nsys.path.insert(0, '${BPY_PATH}')`);
}, 60_000);

/** Runs a script in a fresh session and returns what it printed as JSON */
function run(script: string): unknown {
  py.runPython(`
import sys
for m in [m for m in sys.modules if m.split('.')[0] in ('bpy', 'bmesh', 'mathutils', '_bpy_rt')]:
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

  test('a wrong argument name fails naming the one meant', () => {
    expect(() => run(`import bpy\nbpy.ops.mesh.primitive_cone_add(cap_ends=True)\nresult = 1`)).toThrow('Did you mean "end_fill_type"?');
    expect(() => run(`import bpy\nbpy.ops.export_scene.gltf(filepath='/tmp/w.glb', export_apply_modifiers=True)\nresult = 1`)).toThrow('Did you mean "export_apply"?');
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
bpy.ops.wm.read_factory_settings()`);
    expect(r).toEqual([['Warning: the modifiers of Cube are not in the file. Pass export_apply=True to export them.', 'Warning: Sphere has no material and will show plain white.'], []]);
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
    bpy.context.active_object.modifiers.new("R", "REMESH")
    result = "no error"
except NotImplementedError as e:
    result = str(e)`);
    expect(r).toMatch(/REMESH.*not supported/);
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
    bevel.profile = 0.3
except NotImplementedError as e:
    err = str(e)
bpy.context.view_layer.objects.active = cube
bpy.ops.object.modifier_apply(modifier="B")
result = [before, len(cube.data.vertices), [x.name for x in cube.modifiers], m.solver, list(mirror.use_axis), err[:39]]`);
    expect(r).toEqual([14, 14, ['M', 'Bv'], 'EXACT', [true, true, false], 'BevelModifier.profile other than 0.5 is']);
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

  test('a glTF without bpy data is imported', () => {
    const r = run(`import bpy
bpy.ops.wm.read_factory_settings()
bpy.ops.export_scene.gltf(filepath="/tmp/plain.glb")
bpy.ops.wm.open_mainfile(filepath="/tmp/plain.glb")
me = bpy.data.objects["Cube"].data
result = [sorted(o.name for o in bpy.data.objects), len(me.vertices), len(me.polygons), bpy.data.objects["Cube"].rotation_mode]`);
    expect(r).toEqual([['Cube'], 24, 12, 'QUATERNION']);
  });
});
