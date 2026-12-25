# Vertex groups that say where a Solidify is thick and which edges a Bevel takes, and the weights both leave. A Bevel of
# Blender's leaves some weights under 0, which are 0 here
import math

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def shape(kind, bend=0, **options):
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(**options)
    o = bpy.context.object
    for v in o.data.vertices:
        v.co.z += bend * math.sin(v.index * 1.7)
    n = len(o.data.vertices)
    for name, weights in {
        "Part": {i: (i % 5) / 4 for i in range(n) if i % 4},
        "Half": {i: 0.5 for i in range(n)},
        "Even": {i: 1 for i in range(0, n, 2)},
        "Empty": {},
    }.items():
        group = o.vertex_groups.new(name=name)
        for i, w in weights.items():
            group.add([i], w, "REPLACE")
    return o


def made(name, o):
    o.name = name
    o.location.x = 4 * len(out)
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append(repr([name, sorted([[round(x, 3) + 0.0 for x in v.co], sorted([g.group, max(0, round(g.weight, 3))] for g in v.groups)] for v in me.vertices)]))


for i, settings in enumerate((
    {"vertex_group": "Part"}, {"vertex_group": "Part", "invert_vertex_group": True}, {"vertex_group": "Part", "thickness_vertex_group": 0.3},
    {"vertex_group": "Empty"}, {"vertex_group": "Empty", "invert_vertex_group": True}, {"vertex_group": "None", "thickness_vertex_group": 0.3},
    {"vertex_group": "Part", "use_even_offset": True}, {"shell_vertex_group": "Half", "rim_vertex_group": "Even"}, {"rim_vertex_group": "Empty", "use_rim": False},
)):
    o = shape("grid", 0.3, x_subdivisions=4, y_subdivisions=3)
    m = o.modifiers.new("Solidify", "SOLIDIFY")
    m.thickness, m.offset = 0.4, -0.3
    for k, v in settings.items():
        setattr(m, k, v)
    made(f"Solid{i}", o)

for i, (kind, options, settings) in enumerate((
    ("cube", {}, {"vertex_group": "Half"}), ("cube", {}, {"vertex_group": "Even"}), ("cube", {}, {"vertex_group": "Part", "segments": 3}),
    ("cube", {}, {"vertex_group": "Part", "invert_vertex_group": True}), ("cube", {}, {"vertex_group": "Empty"}), ("cube", {}, {"vertex_group": "None"}),
    ("cylinder", {"vertices": 6}, {"vertex_group": "Even", "segments": 2}), ("cylinder", {"vertices": 6}, {"vertex_group": "Part", "invert_vertex_group": True}),
    ("ico_sphere", {"subdivisions": 1}, {"vertex_group": "Part"}),
)):
    o = shape(kind, **options)
    if kind == "ico_sphere":
        o.data.uv_layers.remove(o.data.uv_layers[0])
    m = o.modifiers.new("Bevel", "BEVEL")
    m.limit_method, m.width = "VGROUP", 0.1
    for k, v in settings.items():
        setattr(m, k, v)
    made(f"Bevel{i}", o)

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-152.glb", export_extras=True, export_apply=True)
