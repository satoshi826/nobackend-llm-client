# Bevels along a line that other edges meet: rims of irregular and leaning prisms, with and without edges across the
# top, and rings of quads.
import math
import os
import random

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(6)


def add(bm, x, y):
    me = bpy.data.meshes.new("Part")
    bm.to_mesh(me)
    ob = bpy.data.objects.new("Part", me)
    ob.location = (x * 4, y * 4, 0)
    bpy.context.collection.objects.link(ob)
    return ob


for i in range(24):
    n, fan = R.choice((3, 4, 5, 7)), i % 3
    turns = [(k + R.uniform(-0.3, 0.3)) * math.tau / n for k in range(n)]
    grow, dx, dy = R.uniform(0.7, 1.3), R.uniform(-0.5, 0.5), R.uniform(-0.5, 0.5)
    bm = bmesh.new()
    top = [bm.verts.new((math.cos(a), math.sin(a), 1)) for a in turns]
    low = [bm.verts.new((grow * math.cos(a) + dx, grow * math.sin(a) + dy, -1)) for a in turns]
    if fan:
        tip = bm.verts.new((R.uniform(-0.3, 0.3), R.uniform(-0.3, 0.3), 1 if fan == 1 else 1.4))
        for k in range(n):
            bm.faces.new((tip, top[k], top[(k + 1) % n]))
    else:
        bm.faces.new(top)
    bm.faces.new(low[::-1])
    for k in range(n):
        bm.faces.new((top[k], low[k], low[(k + 1) % n], top[(k + 1) % n]))
    bm.normal_update()
    rim = [bm.edges.get((top[k], top[(k + 1) % n])) for k in range(n)]
    bmesh.ops.bevel(bm, geom=rim, offset=0.1, segments=1 + i % 4, affect="EDGES", profile=0.5)
    add(bm, i % 6, i // 6)

for i, (n, segments) in enumerate(((8, 1), (24, 2), (48, 3))):
    bm = bmesh.new()
    rings = [[bm.verts.new((r * math.cos(k * math.tau / n), r * math.sin(k * math.tau / n), z)) for k in range(n)] for r, z in ((1, -0.3), (1.5, -0.3), (1.5, 0.3), (1, 0.3))]
    for a, b in zip(rings, rings[1:] + rings[:1]):
        for k in range(n):
            bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m = add(bm, i, 5).modifiers.new("Bevel", "BEVEL")
    m.width, m.segments, m.limit_method, m.angle_limit = 0.05, segments, "ANGLE", math.radians(50)

# Three beveled edges and a fourth, not beveled, at one vertex: boxes and wedges with a cut across a side
for i in range(12):
    bm = bmesh.new()
    skew = [R.uniform(-0.3, 0.3) for _ in range(4)] if i % 3 else [0, 0, 0, 0]
    low = [bm.verts.new((x, y, 0)) for x, y in ((0, 0), (1, 0), (2, 0), (2, 2), (0, 2))]
    top = [bm.verts.new((v.co.x + skew[0], v.co.y * (1 + skew[1]) + skew[2], 1.5 + v.co.x * skew[3])) for v in low]
    bm.faces.new(low[::-1])
    bm.faces.new((top[0], top[1], top[4]))
    bm.faces.new((top[1], top[2], top[3], top[4]))
    for k in range(5):
        bm.faces.new((low[k], low[(k + 1) % 5], top[(k + 1) % 5], top[k]))
    bm.normal_update()
    edges = [e for e in bm.edges if set(e.verts) != {top[1], top[4]} and set(e.verts) != {low[1], top[1]} and set(e.verts) != {low[1], low[4]}]
    for e in bm.edges:
        e.smooth = R.random() < 0.6
    bmesh.ops.bevel(bm, geom=edges, offset=0.1, segments=1 + i % 5, affect="EDGES", profile=0.5)
    ob = add(bm, i, 7)
    for p in ob.data.polygons:
        p.use_smooth = True

bpy.ops.export_scene.gltf(filepath=out + "rims.glb", export_apply=True)
