# The UVs of beveled edges: strips and corners read the faces beside them, by the order of the UV map's islands, and
# corners the map joins are evened out
import math
import os
import random

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(11)


def solid(sides, tilt):
    """A prism with a cut top and faces in any order, unwrapped as a strip of sides with some faces cut loose"""
    bm = bmesh.new()
    turns = [math.tau * (k + R.uniform(-0.2, 0.2)) / sides for k in range(sides)]
    slope = [R.uniform(-tilt, tilt) for _ in range(4)]
    low = [bm.verts.new((1.5 * math.cos(a), 1.5 * math.sin(a), slope[0] * math.cos(a) + slope[1] * math.sin(a) - 1)) for a in turns]
    high = [bm.verts.new((1.5 * math.cos(a), 1.5 * math.sin(a), slope[2] * math.cos(a) + slope[3] * math.sin(a) + 1)) for a in turns]
    loops = [[low[k], low[(k + 1) % sides], high[(k + 1) % sides], high[k]] for k in range(sides)] + [low[::-1], high]
    order = list(range(sides + 2))
    R.shuffle(order)
    uv = bm.loops.layers.uv.new("UVMap")
    for i in order:
        f = bm.faces.new(loops[i])
        loose = R.random() < 0.4
        for j, l in enumerate(f.loops):
            if i < sides:
                l[uv].uv = ((i + (j in (1, 2))) / sides + 2 * loose * i, (l.vert.co.z + 2) / 4)
            else:
                l[uv].uv = (l.vert.co.x / 4 + i, l.vert.co.y / 4 + 0.5)
    bm.normal_update()
    return bm


for i in range(40):
    whole = i % 2 == 0
    bm = solid(R.choice((3, 4, 5, 8)), 0.3 * (i % 4 > 0)) if whole else solid(8, 0.1)
    if i % 5 == 4:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.1, segments=1 + i % 6, affect="EDGES", profile=0.5)
    me = bpy.data.meshes.new("Solid")
    bm.to_mesh(me)
    ob = bpy.data.objects.new("Solid", me)
    ob.location = (i % 8 * 4, i // 8 * 4, 0)
    bpy.context.collection.objects.link(ob)
    if i % 5 != 4:
        m = ob.modifiers.new("Bevel", "BEVEL")
        m.width = 0.1
        m.segments = 1 + i % 6
        m.limit_method = "NONE" if whole else "ANGLE"
        m.angle_limit = math.radians(68)

bpy.ops.export_scene.gltf(filepath=out + "bevel_uv.glb", export_apply=True)
