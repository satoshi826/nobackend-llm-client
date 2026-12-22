# Vertices picked by index: a UV sphere's, and those left after remove_doubles, stand in Blender's order.
import os
import random

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(7)
for i, (u, v, r) in enumerate([(32, 16, 1), (3, 4, 1), (4, 7, 0.5), (12, 6, 2), (24, 12, 0.3), (7, 5, 1)]):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=u, ring_count=v, radius=r, location=(i * 3, 0, 0))
    for vert in bpy.context.object.data.vertices:
        if vert.index % 5 == 0:
            vert.co *= 1.2
for i in range(6):
    bm = bmesh.new()
    for x in range(5):
        for y in range(4):
            corners = ((x, y), (x + 1, y), (x + 1, y + 1), (x, y + 1))
            bm.faces.new([bm.verts.new((a + R.uniform(-0.05, 0.05), b + R.uniform(-0.05, 0.05), 0)) for a, b in corners])
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.08)
    bm.verts.ensure_lookup_table()
    bm.verts.new((0, 0, 1))
    for n, vert in enumerate(bm.verts):
        vert.co.z = n * 0.01
    me = bpy.data.meshes.new(f"Net{i}")
    bm.to_mesh(me)
    ob = bpy.data.objects.new(f"Net{i}", me)
    ob.location = (i * 3, 4, 0)
    bpy.context.collection.objects.link(ob)
bpy.ops.export_scene.gltf(filepath=out + "order.glb")
