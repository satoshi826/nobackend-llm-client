# The Bevel modifier where widths give way: borders that slide along the edges between, a width too wide for the mesh,
# and corners between edges in and edges out
import math
import os
import random

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(9)


def part(bm, i, **settings):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new("Part")
    bm.to_mesh(me)
    for p in me.polygons:
        p.use_smooth = True
    ob = bpy.data.objects.new("Part", me)
    ob.location = (i % 8 * 6, i // 8 * 6, 0)
    bpy.context.collection.objects.link(ob)
    m = ob.modifiers.new("Bevel", "BEVEL")
    for k, v in settings.items():
        setattr(m, k, v)
    if m.width > 1:
        # A width that just fits leaves faces with no area, whose normals are rounding alone
        ob.modifiers.new("Weld", "WELD").merge_threshold = 0.001


def prism(outer, inner=None):
    """An outline drawn up from 0 to 1, with a hole of as many points or closed"""
    bm = bmesh.new()
    loops = [[bm.verts.new((*p, z)) for p in line] for z in (0, 1) for line in ([outer, inner] if inner else [outer])]
    n = len(outer)
    for k in range(n):
        j = (k + 1) % n
        if inner:
            a, b, c, d = loops
            for one, two in ((a, b), (b, d), (d, c), (c, a)):
                bm.faces.new((one[k], one[j], two[j], two[k]))
        else:
            bm.faces.new((loops[0][k], loops[0][j], loops[1][j], loops[1][k]))
    if not inner:
        bm.faces.new(loops[0])
        bm.faces.new(loops[1])
    return bm


for i in range(24):
    n, wide = R.choice((5, 6, 8, 12)), (0.05, 0.5)[i % 2]
    turns = [(k + R.uniform(-0.2, 0.2)) * math.tau / n for k in range(n)]
    outer = [(r * math.cos(a), r * math.sin(a)) for a in turns for r in [2 + R.uniform(-wide, wide)]]
    inner = [(math.cos(a + 0.1 * (k % 2)), math.sin(a + 0.1 * (k % 2))) for k, a in enumerate(turns)]
    part(prism(outer, inner), i, width=(0.05, 0.05, 9)[i % 3], segments=1 + i // 3 % 4, limit_method="ANGLE", angle_limit=math.radians(50), loop_slide=i % 5 != 4)
for i in range(24, 40):
    a, b, c = R.uniform(-0.9, 0.9), R.uniform(-0.3, 0.3), R.uniform(0.5, 2)
    part(prism([(0, 0), (c, a), (2, 2), (-2, 2), (-2, -2), (b, -2)]), i, width=(0.1, 5)[i % 2], segments=1 + i // 2 % 6)
# Sides that meet at the limit itself stay as they are
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=1, radius2=1, depth=2)
part(bm, 40, width=0.1, segments=2, limit_method="ANGLE")

bpy.ops.export_scene.gltf(filepath=out + "slides.glb", export_apply=True)
