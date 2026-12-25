# bmesh.ops.bisect_plane on part of a mesh, through vertices with and without a distance, and over marked edges
import math

import bmesh
import bpy
from mathutils import Euler

bpy.ops.wm.read_factory_settings(use_empty=True)
count = 0
out = []


def cut(name, bm, pick=lambda x: True, **options):
    global count
    geom = [x for x in bm.verts[:] + bm.edges[:] + bm.faces[:] if pick(x)]
    made = bmesh.ops.bisect_plane(bm, geom=geom, **options)
    out.append((name, len(made["geom_cut"]), len(made["geom"]), len(bm.verts), len(bm.edges), len(bm.faces), sum(e.seam for e in bm.edges), sum(not e.smooth for e in bm.edges)))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location = (3 * (count % 5), 3 * (count // 5), 0)
    bpy.context.collection.objects.link(o)
    count += 1


def middle(x):
    points = [x.co] if isinstance(x, bmesh.types.BMVert) else [v.co for v in x.verts]
    return sum((p.x for p in points)) / len(points)


def ball(turn=0.3):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=1, calc_uvs=True)
    bmesh.ops.rotate(bm, verts=bm.verts[:], cent=(0, 0, 0), matrix=Euler((turn, turn / 2, 0)).to_matrix())
    return bm


cut("Part", ball(), lambda x: middle(x) > 0.1, plane_co=(0, 0, 0.2), plane_no=(0, 0.2, 1))
cut("Part cleared", ball(), lambda x: middle(x) > 0.1, plane_co=(0, 0, 0.2), plane_no=(0, 0.2, 1), clear_outer=True)
cut("Faces only", ball(), lambda x: isinstance(x, bmesh.types.BMFace), plane_co=(0, 0, 0), plane_no=(0, 0, 1))

for dist in (0, 1e-4, 0.25):
    for snap in (False, True):
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=6, y_segments=4, size=1)
        for v in bm.verts:
            v.co.z = 0.1 * math.sin(3 * v.co.x)
        cut(f"Grid {dist} {snap}", bm, dist=dist, use_snap_center=snap, plane_co=(0, 0, 0), plane_no=(1, 0, 0), clear_inner=True)

bm = ball(0.5)
for e in bm.edges:
    x, y, z = (e.verts[0].co + e.verts[1].co) / 2
    e.seam, e.smooth = x + y > 0.2, y - z < 0.1
cut("Marked", bm, plane_co=(0.1, 0, 0), plane_no=(1, 0.5, 0.2))

bpy.context.scene["out"] = [repr(x) for x in out]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-131.glb", export_extras=True)
