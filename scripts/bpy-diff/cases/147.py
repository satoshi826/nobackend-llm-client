# Vertex groups that say where Weld, Displace, Simple Deform and Smooth act, one alone and several in a row
import math

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def made(name, *modifiers, apply=False):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=5, y_subdivisions=4, location=(3 * len(out), 0, 0))
    o = bpy.context.object
    o.name = name
    n = len(o.data.vertices)
    for v in o.data.vertices:
        v.co.z = 0.3 * math.sin(v.index * 1.7)
    for group, weights in {"Part": {i: (i % 5) / 4 for i in range(n) if i % 4}, "Zero": {i: 0 for i in range(n)}, "Empty": {}}.items():
        g = o.vertex_groups.new(name=group)
        for i, w in weights.items():
            g.add([i], w, "REPLACE")
    for kind, settings in modifiers:
        m = o.modifiers.new(kind, kind)
        for k, v in settings.items():
            setattr(m, k, v)
        if apply:
            bpy.ops.object.modifier_apply(modifier=m.name)
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append(repr([name, [[[round(x, 3) + 0.0 for x in v.co], sorted([g.group, round(g.weight, 3)] for g in v.groups)] for v in me.vertices]]))


KINDS = [
    ("WELD", {"merge_threshold": 0.6}), ("DISPLACE", {"strength": 0.7, "mid_level": 0.2}), ("DISPLACE", {"strength": 0.7, "direction": "X"}),
    ("SMOOTH", {"factor": 0.8, "iterations": 3, "use_x": False}),
    *(("SIMPLE_DEFORM", {"deform_method": method, "deform_axis": axis, "limits": (0.1, 0.8)}) for method, axis in (("TWIST", "X"), ("BEND", "Z"), ("TAPER", "Y"), ("STRETCH", "X"))),
]
for i, (kind, settings) in enumerate(KINDS):
    for group in ("Part", "Zero", "Empty", "None", ""):
        for invert in (False, True):
            made(f"{kind}{i}{group}{invert}", (kind, {**settings, "vertex_group": group, "invert_vertex_group": invert}))

weld, displace, _, smooth, twist, *_ = [(kind, {**settings, "vertex_group": "Part"}) for kind, settings in KINDS]
array = ("ARRAY", {"count": 2, "use_merge_vertices": True, "merge_threshold": 0.3, "relative_offset_displace": (0.9, 0, 0)})
for apply in (False, True):
    made(f"Weld first {apply}", weld, displace, apply=apply)
    made(f"Weld last {apply}", displace, weld, smooth, apply=apply)
    made(f"Array {apply}", array, displace, twist, apply=apply)

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-147.glb", export_extras=True, export_apply=True)
