# bmesh.ops.triangulate, subdivide_edges and convex_hull, and the Triangulate modifier's BEAUTY
import math
import os
import random

import bmesh
import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(9)


def add(bm, x, y=0):
    me = bpy.data.meshes.new("Part")
    bm.to_mesh(me)
    o = bpy.data.objects.new("Part", me)
    o.location = (x * 4, y * 4, 0)
    bpy.context.collection.objects.link(o)
    return o


def ring(n, uneven=0.3):
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    f = bm.faces.new([bm.verts.new(((1 + R.uniform(-uneven, uneven)) * math.cos(i * math.tau / n), (1 + R.uniform(-uneven, uneven)) * math.sin(i * math.tau / n), 0)) for i in range(n)])
    for loop in f.loops:
        loop[uv].uv = loop.vert.co.xy
    bm.normal_update()
    return bm


for i, n in enumerate((4, 5, 6, 7, 9, 12)):
    for j, kw in enumerate(({}, {"quad_method": "SHORT_EDGE", "ngon_method": "EAR_CLIP"}, {"quad_method": "LONG_EDGE"}, {"quad_method": "FIXED"}, {"quad_method": "ALTERNATE"})):
        bm = ring(n)
        bmesh.ops.triangulate(bm, faces=bm.faces, **kw)
        add(bm, i, j)
    o = add(ring(n), i, 5)
    m = o.modifiers.new("Tri", "TRIANGULATE")
    m.quad_method = "BEAUTY"

for i, (n, k) in enumerate(((3, 1), (3, 2), (3, 3), (4, 1), (4, 2), (4, 3), (4, 4), (5, 2), (6, 6))):
    for j, (cuts, fill) in enumerate(((1, True), (2, True), (3, False))):
        bm = ring(n)
        bm.edges.ensure_lookup_table()
        got = bmesh.ops.subdivide_edges(bm, edges=bm.edges[:k], cuts=cuts, use_grid_fill=fill)
        for x in got["geom_inner"]:
            if isinstance(x, bmesh.types.BMVert):
                x.co += Vector((R.uniform(-0.1, 0.1), R.uniform(-0.1, 0.1), R.uniform(-0.1, 0.1)))
        add(bm, i, -1 - j)

for size in (1, 2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges, cuts=size, use_grid_fill=True)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    add(bm, 10, size)

for i in range(4):
    bm = bmesh.new()
    for _ in range(12 + i * 8):
        bm.verts.new((R.gauss(0, 1), R.gauss(0, 1), R.gauss(0, 1)))
    got = bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.delete(bm, geom=got["geom_unused"], context="VERTS")
    add(bm, 11, i)
bpy.ops.export_scene.gltf(filepath=out + "tri.glb", export_apply=True)
