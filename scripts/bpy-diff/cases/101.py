import json
import math
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(v):
    return [round(x, 3) + 0.0 for x in v]


def box(name, x, **settings):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, 0, 0))
    o = bpy.context.object
    o.name = name
    o.scale = (1, 0.6, 0.3)
    bpy.ops.object.transform_apply(scale=True)
    o.data.shade_smooth()
    if settings.pop("bevel", True):
        b = o.modifiers.new("Bevel", "BEVEL")
        b.width, b.segments = 0.05, settings.pop("segments", 2)
    m = o.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
    for k, v in settings.items():
        setattr(m, k, v)
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append([name, m.name, e.has_custom_normals, len(e.loops), sum(1 for x in e.edges if x.use_edge_sharp), [r(n.vector) for n in e.corner_normals][:24]])
    return o


box("Default", 0)
box("Sharp", 1.5, keep_sharp=True)
box("One segment", 3, segments=1)
box("Angle", 4.5, mode="CORNER_ANGLE")
box("Both", 6, mode="FACE_AREA_WITH_ANGLE", weight=70)
box("Largest", 7.5, weight=100)
box("Smallest", 9, weight=1)
box("Near", 10.5, thresh=0.2)
o = box("Plain", 12, bevel=False)
o = box("Edges", 13.5, bevel=False, keep_sharp=True)
for e in o.data.edges:
    e.use_edge_sharp = abs(o.data.vertices[e.vertices[0]].co.z - o.data.vertices[e.vertices[1]].co.z) < 0.01 and o.data.vertices[e.vertices[0]].co.z > 0
o = box("Group", 15, bevel=False)
g = o.vertex_groups.new(name="Top")
g.add([v.index for v in o.data.vertices if v.co.z > 0], 1.0, "REPLACE")
o.modifiers[-1].vertex_group = "Top"
o = box("Strength", 16.5, bevel=False, use_face_influence=True)
a = o.data.attributes.new("__mod_weightednormals_faceweight", "INT", "FACE")
for p in o.data.polygons:
    a.data[p.index].value = 1 if p.normal.z > 0.5 else 0
o = box("Applied", 18)
bpy.ops.object.modifier_apply(modifier="Bevel")
bpy.ops.object.modifier_apply(modifier="WeightedNormal")
out.append([o.data.has_custom_normals, len(o.data.polygons)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "101.glb", export_format="GLB", export_extras=True)
