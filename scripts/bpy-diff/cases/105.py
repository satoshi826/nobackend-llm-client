import json
import math
import os

import bpy
from mathutils import Matrix

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(v):
    return [round(x, 4) + 0.0 for x in v]


# The edges marked sharp stay sharp through the modifiers
for i, (kind, settings) in enumerate((("TRIANGULATE", {}), ("SUBSURF", {"levels": 1}), ("SUBSURF", {"levels": 2, "subdivision_type": "SIMPLE"}), ("EDGE_SPLIT", {"use_edge_angle": False}), ("SOLIDIFY", {"thickness": 0.1}))):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(i * 2, 0, 0))
    o = bpy.context.object
    o.name = f"{kind} {i}"
    o.data.shade_smooth()
    for e in o.data.edges:
        e.use_edge_sharp = e.index in (0, 1, 2, 5)
    m = o.modifiers.new("m", kind)
    for k, v in settings.items():
        setattr(m, k, v)
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append([o.name, len(e.edges), sum(1 for x in e.edges if x.use_edge_sharp), sorted([r(e.vertices[l.vertex_index].co), r(e.corner_normals[l.index].vector)] for l in e.loops)])
# A part taken from under a stretched parent, keeping its place, turns as Blender turns it
parent = bpy.data.objects.new("Parent", None)
bpy.context.collection.objects.link(parent)
parent.scale = (1, 3, 1)
for i, mode in enumerate(("XYZ", "ZYX", "QUATERNION")):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(i * 2, 1, 0), rotation=(0.2, 0.1, 0.6))
    o = bpy.context.object
    o.name = mode
    o.rotation_mode = mode
    o.parent = parent
    bpy.context.view_layer.update()
    world = o.matrix_world.copy()
    o.parent = None
    o.matrix_world = world
    bpy.context.view_layer.update()
    out.append([mode, r(o.location), r(o.rotation_euler), r(o.rotation_quaternion), r(o.scale)])
o = bpy.data.objects.new("Sheared", None)
bpy.context.collection.objects.link(o)
o.matrix_world = Matrix(((1, 0.5, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1)))
out.append([r(o.rotation_euler), r(o.scale)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "105.glb", export_format="GLB", export_extras=True)
