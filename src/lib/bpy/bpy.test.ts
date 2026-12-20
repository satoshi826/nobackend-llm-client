// bpy in Pyodide, against values read from Blender 5.3 (npm run bpy-diff compares whole scripts with Blender itself)
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, test } from 'vitest';
import { BPY_PATH, installBpy } from './index';

let py: PyodideAPI;

beforeAll(async () => {
  py = await loadPyodide();
  installBpy(py);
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
    bpy.context.active_object.modifiers.new("B", "BOOLEAN")
    result = "no error"
except NotImplementedError as e:
    result = str(e)`);
    expect(r).toMatch(/BOOLEAN.*not supported.*instead/);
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
