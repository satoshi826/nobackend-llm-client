# recalc_face_normals: which way an island is turned, for open and closed meshes, at the origin and beside it
import math
import os
import random

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(4)


def add(verts, faces):
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in verts]
    fs = [bm.faces.new([vs[i] for i in f]) for f in faces]
    for f in R.sample(fs, len(fs) // 3):
        f.normal_flip()
    bmesh.ops.recalc_face_normals(bm, faces=fs)
    me = bpy.data.meshes.new("Turned")
    bm.to_mesh(me)
    bpy.context.collection.objects.link(bpy.data.objects.new("Turned", me))


for t in range(20):
    x, y, z = (R.uniform(-2, 2) * (t % 3) for _ in range(3))
    n = R.randint(4, 8)
    add([(x + R.uniform(-1, 1), y + R.uniform(-1, 1), z + R.uniform(-1, 1)) for _ in range(n)],
        [(i, i + 1, i + 2) if i % 2 == 0 else (i + 1, i, i + 2) for i in range(n - 2)])
    n = R.randint(2, 5)
    w = n + 1
    add([(x + i, y + j, z + R.uniform(-1, 1)) for j in range(w) for i in range(w)],
        [(j * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i) for j in range(n) for i in range(n)])
    n, rows = R.randint(3, 8), R.randint(2, 5)
    verts = []
    for r in range(rows):
        rad, cx, cy = R.uniform(0.2, 1.5), R.uniform(-0.5, 0.5), R.uniform(-0.5, 0.5)
        verts += [(x + cx + rad * math.cos(math.tau * i / n), y + cy + rad * math.sin(math.tau * i / n), z + r * 0.6) for i in range(n)]
    add(verts, [(r * n + i, r * n + (i + 1) % n, (r + 1) * n + (i + 1) % n, (r + 1) * n + i) for r in range(rows - 1) for i in range(n)]
        + [tuple(range(n))[::-1], tuple((rows - 1) * n + i for i in range(n))])
    # A leaf: a sheet whose ends come to a point, where many vertices lie at one place
    m = R.randint(3, 6)
    add([(x + i / 8, y + (j / m - 0.4) * math.sin(math.pi * i / 8) * 0.6, z + 0.3 * math.sin(math.pi * i / 8)) for i in range(9) for j in range(m + 1)],
        [(i * (m + 1) + j, i * (m + 1) + j + 1, (i + 1) * (m + 1) + j + 1, (i + 1) * (m + 1) + j) for i in range(8) for j in range(m)])

bpy.ops.export_scene.gltf(filepath=out + "recalc.glb")
