# The Screw modifier: merged vertices, the calculated order of the profile, half turns and rising ones
import math
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
GOBLET = [(0, 0), (0.9, 0), (0.9, 0.1), (0.15, 0.2), (0.12, 1), (0.8, 1.4), (0.95, 2), (0.9, 2), (0.7, 1.45), (0, 1.1)]
TUBE = [(1, 0), (1.3, 0), (1.3, 1), (1, 1)]
BOWL = [(0.004, 0), (0.7, 0.2), (1.1, 0.8)]


def turned(name, points, x, y, close=False, back=False, **kw):
    n = len(points)
    pts = points[::-1] if back else points
    me = bpy.data.meshes.new(name)
    me.from_pydata([(r, 0, z) for r, z in pts], [(i, i + 1) for i in range(n - 1)] + ([(n - 1, 0)] if close else []), [])
    o = bpy.data.objects.new(name, me)
    o.location = (x * 4, y * 4, 0)
    bpy.context.collection.objects.link(o)
    m = o.modifiers.new("Screw", "SCREW")
    m.steps = m.render_steps = 12
    for k, v in kw.items():
        setattr(m, k, v)


for x, (points, close) in enumerate(((GOBLET, False), (TUBE, True), (BOWL, False), (TUBE, False))):
    for y, kw in enumerate((
        {"use_merge_vertices": True, "use_normal_calculate": True},
        {"use_merge_vertices": True, "use_normal_calculate": True, "use_normal_flip": True},
        {"use_merge_vertices": True, "angle": -math.pi},
        {"use_normal_calculate": True, "angle": -math.pi / 2, "use_smooth_shade": False},
        {"use_merge_vertices": True, "use_normal_calculate": True, "screw_offset": 0.5, "iterations": 2},
        {"use_merge_vertices": True, "use_normal_calculate": True, "merge_threshold": 0.01, "angle": math.pi, "iterations": 2},
    )):
        turned("Turned", points, x * 2, y, close, **kw)
        turned("Back", points, x * 2 + 1, y, close, True, **kw)
bpy.ops.export_scene.gltf(filepath=out + "screw.glb", export_apply=True)
