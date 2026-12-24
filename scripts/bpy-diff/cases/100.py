import json
import math
import os

import bpy
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(v):
    # Blender keeps a custom normal in 32 bits, some 0.003 degrees off
    return [round(x, 2) + 0.0 for x in v]


def report(name, me):
    out.append([name, me.has_custom_normals, me.normals_domain, sorted(tuple(sorted(e.vertices)) for e in me.edges if e.use_edge_sharp), [r(n.vector) for n in me.corner_normals][:24], [r(v.normal) for v in me.vertices][:8]])


def cube(name, x, smooth=True):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, 0, 0))
    o = bpy.context.object
    o.name = name
    if smooth:
        o.data.shade_smooth()
    return o


# A tree's crown: every corner looks away from the middle of the crown
o = cube("Crown", 0)
o.data.normals_split_custom_set([(Vector(o.data.vertices[l.vertex_index].co) + Vector((0, 0, 1))).normalized() for l in o.data.loops])
report("crown", o.data)
o = cube("Vertices", 2)
o.data.normals_split_custom_set_from_vertices([(0, 0, 1)] * 8)
report("vertices", o.data)
# One normal for each face: the edges between them become sharp
o = cube("Faces", 4)
o.data.normals_split_custom_set([tuple(p.normal) for p in o.data.polygons for _ in p.loop_indices])
report("faces", o.data)
# Zeros leave the corner what it had
o = cube("Zeros", 6)
o.data.normals_split_custom_set([(0, 0, 1) if l.vertex_index % 2 else (0, 0, 0) for l in o.data.loops])
report("zeros", o.data)
o = cube("Flat", 8, smooth=False)
o.data.normals_split_custom_set([(0, 0, 1)] * 24)
report("flat", o.data)
# They turn with the surface
o = cube("Turned", 10)
o.data.normals_split_custom_set([(1, 1, 1)] * 24)
o.data.transform(Matrix.Rotation(math.radians(40), 4, "Z") @ Matrix.Diagonal((1, 1.5, 1, 1)))
report("turned", o.data)
o = cube("Through", 12)
o.data.normals_split_custom_set([(0, 0, 1)] * 24)
o.modifiers.new("Array", "ARRAY").relative_offset_displace = (0, 1.5, 0)
o.modifiers.new("Displace", "DISPLACE").strength = 0.1
for bad in ([(0, 0, 1)] * 3, [1, 2, 3], [(0, 1)] * 24):
    try:
        o.data.normals_split_custom_set(bad)
    except Exception as e:
        out.append([type(e).__name__, str(e).strip()])
o = cube("Taken", 14)
o.data.normals_split_custom_set([(0, 0, 1)] * 24)
o.data.attributes.remove(o.data.attributes["custom_normal"])
report("taken", o.data)

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "100.glb", export_format="GLB", export_extras=True)
