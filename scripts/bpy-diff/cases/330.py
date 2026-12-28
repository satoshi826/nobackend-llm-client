# bmesh.ops that make, merge and part vertices: create_vert, find_doubles, pointmerge, collapse, split, extrude_vert_indiv
import math

import bmesh
import bpy
from mathutils import Vector

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
count = 0


def net(n=5):
    """A hilly grid with UVs, its lists of elements ready"""
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=1, calc_uvs=True)
    uv = bm.loops.layers.uv.verify()
    for v in bm.verts:
        v.co += Vector((0.06 * math.sin(v.index * 2.1), 0.05 * math.cos(v.index * 1.7), 0.2 * math.sin(v.index)))
    for f in bm.faces:
        for c in f.loops:
            c[uv].uv = (c.vert.co.x * 0.4 + 0.5, c.vert.co.y * 0.4 + 0.5)
    bm.normal_update()
    for seq in (bm.verts, bm.edges, bm.faces):
        seq.ensure_lookup_table()
    return bm


def put(name, bm):
    """The bmesh as an object of its own, in a row"""
    global count
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location = (3 * (count % 4), 3 * (count // 4), 0)
    bpy.context.scene.collection.objects.link(o)
    count += 1


for name, args in (("Doubles", {}), ("Kept", {"keep_verts": True}), ("Linked", {"use_connected": True})):
    bm = net()
    if "keep_verts" in args:
        args = {"keep_verts": [bm.verts[i] for i in (3, 14, 22, 30)]}
    r = bmesh.ops.find_doubles(bm, verts=bm.verts[:], dist=0.38, **args)
    bmesh.ops.weld_verts(bm, targetmap=r["targetmap"])
    put(name, bm)

bm = net()
bmesh.ops.pointmerge(bm, verts=[bm.verts[i] for i in (7, 8, 13, 14)], merge_co=(0, 0, 1))
put("Peak", bm)

for uvs in (False, True):
    bm = net()
    bmesh.ops.collapse(bm, edges=[bm.edges[i] for i in (5, 6, 20, 31, 40, 41)], uvs=uvs)
    put("Collapsed" + str(uvs), bm)

bm = net()
r = bmesh.ops.split(bm, geom=[bm.faces[i] for i in (6, 7, 11, 12)])
for v in r["geom"]:
    if isinstance(v, bmesh.types.BMVert):
        v.co.z += 0.6
put("Split", bm)

bm = net()
row = [bm.verts[i] for i in range(6)]
new = bmesh.ops.extrude_vert_indiv(bm, verts=row)["verts"]
tip = bmesh.ops.create_vert(bm, co=(0, -2, 1))["vert"][0]
for v in new:
    v.co.z += 0.7
for i in range(5):
    bm.faces.new((row[i + 1], row[i], new[i], new[i + 1]))
    bm.faces.new((new[i + 1], new[i], tip))
put("Fringe", bm)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-330.glb")
