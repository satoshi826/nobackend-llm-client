# The Skin modifier: chains, a loop and a lone vertex, whose rings are Blender's, and branches, whose surface is close to it
import os

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def made(name, x, co, edges, radii, root=0, **settings):
    me = bpy.data.meshes.new(name)
    me.from_pydata(co, edges, [])
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    m = o.modifiers.new("Skin", "SKIN")
    for k, v in settings.items():
        setattr(m, k, v)
    for i, v in enumerate(me.skin_vertices[0].data):
        v.radius = (radii[i], radii[i]) if isinstance(radii[i], float) else radii[i]
        v.use_root = i == root
    return o


made("Bend", 0, [(0, 0, 0), (0, 0.1, 1), (0.6, 0, 1.6), (1.4, 0.3, 1.5)], [(0, 1), (1, 2), (2, 3)], [0.2, 0.15, (0.1, 0.2), 0.05])
made("Smooth", 3, [(0, 0, 0), (0.2, 0, 1), (0.2, 0.4, 2)], [(0, 1), (1, 2)], [0.2, 0.1, 0.12], use_smooth_shade=True)
made("Loop", 6, [(1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, -1, 0)], [(0, 1), (1, 2), (2, 3), (3, 0)], [0.15, 0.15, 0.15, 0.15])
made("Lone", 9, [(0, 0, 0)], [], [0.3])

# A figure of arms and legs, under a Subdivision Surface modifier, applied
co = [(0, 0, 1), (0, 0, 1.3), (0, 0, 1.6), (0.5, 0, 1.3), (0.9, 0, 1.1), (-0.5, 0, 1.3), (-0.9, 0, 1.1), (0.2, 0, 0.5), (0.2, 0, 0), (-0.2, 0, 0.5), (-0.2, 0, 0)]
edges = [(0, 1), (1, 2), (1, 3), (3, 4), (1, 5), (5, 6), (0, 7), (7, 8), (0, 9), (9, 10)]
o = made("Figure", 12, co, edges, [0.12] * 11)
s = o.modifiers.new("Subdivision", "SUBSURF")
s.levels = 1
s.render_levels = 1
bpy.context.view_layer.objects.active = o
bpy.ops.object.modifier_apply(modifier="Skin")
assert len(o.data.skin_vertices) == 0

# What the skin says of the vertices stays with them through bmesh
o = made("Edited", 15, [(0, 0, 0), (0, 0, 1)], [(0, 1)], [0.1, 0.2])
bm = bmesh.new()
bm.from_mesh(o.data)
bm.verts.ensure_lookup_table()
bm.verts[1].co.z = 1.5
bm.to_mesh(o.data)
o["radii"] = [round(x, 4) for v in o.data.skin_vertices[0].data for x in v.radius]

bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "69.glb", export_format="GLB", export_apply=True, export_extras=True)
