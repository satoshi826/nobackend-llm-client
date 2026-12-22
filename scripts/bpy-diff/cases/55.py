# Rounded bevels at corners of any angles: prisms, wedges, leaning boxes and tetrahedra, with 2 to 8 segments.
import math
import os
import random

import bmesh
import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(3)


def add(bm, x, y, segments, modifier=False):
    if not modifier:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.1, segments=segments, affect="EDGES", profile=0.5)
    me = bpy.data.meshes.new("Part")
    bm.to_mesh(me)
    ob = bpy.data.objects.new("Part", me)
    ob.location = (x * 3, y * 3, 0)
    bpy.context.collection.objects.link(ob)
    if modifier:
        m = ob.modifiers.new("Bevel", "BEVEL")
        m.width, m.segments, m.limit_method = 0.08, segments, "ANGLE"


def prism(n, lean=0.0, top=1.0):
    bm = bmesh.new()
    rings = [[bm.verts.new((s * math.cos(i * math.tau / n) + z * lean, s * math.sin(i * math.tau / n), z)) for i in range(n)] for z, s in ((-0.5, 1), (0.5, top))]
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[1])
    for i in range(n):
        bm.faces.new((rings[0][i], rings[0][(i + 1) % n], rings[1][(i + 1) % n], rings[1][i]))
    bm.normal_update()
    return bm


for segments in range(2, 9):
    for y, (n, lean, top, modifier) in enumerate(((3, 0, 1, False), (6, 0, 1, True), (4, 0.9, 1, False), (5, 0.4, 0.6, False), (8, 0, 0.8, True), (12, 0, 1, False))):
        add(prism(n, lean, top), segments, y, segments, modifier)
    for y in range(4):
        bm = bmesh.new()
        ps = [Vector((0, 0, 0)), Vector((R.uniform(1, 2), R.uniform(-0.5, 0.5), 0)), Vector((R.uniform(-0.5, 0.5), R.uniform(1, 2), 0)), Vector((R.uniform(0, 0.5), R.uniform(0, 0.5), R.uniform(1, 2)))]
        vs = [bm.verts.new(p) for p in ps]
        for f in ((0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3)):
            bm.faces.new([vs[i] for i in f])
        bm.normal_update()
        add(bm, segments, 6 + y, segments)

bpy.ops.export_scene.gltf(filepath=out + "corners.glb", export_apply=True)
